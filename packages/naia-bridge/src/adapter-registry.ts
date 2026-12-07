import fs from "node:fs/promises";
import path from "node:path";
import { type FindExecutableOptions, findExecutableInPath } from "./adapters.js";

export const ADAPTER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export type CliStdinMode = "text" | "ndjson" | "none";
export type CliOutputFormat = "text" | "jsonl";

export interface CliInvocationRequest {
	model?: string;
	sessionId?: string;
	autoApprove?: boolean;
}

export interface CliAgentAdapterCapabilities {
	streaming?: boolean;
	resume?: boolean;
	mcp?: boolean;
}

export interface CliAgentAdapter {
	readonly id: string;
	readonly label: string;
	readonly command: string;
	readonly args: readonly string[];
	readonly stdinMode: CliStdinMode;
	readonly outputFormat: CliOutputFormat;
	readonly envAllow?: readonly string[];
	readonly builtin?: boolean;
	readonly capabilities?: CliAgentAdapterCapabilities;
	detectBinary(options?: FindExecutableOptions): Promise<string | null>;
	buildInvocation(
		req: CliInvocationRequest,
		options?: { allowAutoApprove?: boolean },
	): string[];
	encodeStdin(prompt: string): string;
	extractSessionId?(line: string): string | null;
}

export interface DeclarativeCliAdapterConfig {
	id: string;
	label?: string;
	displayName?: string;
	command?: string;
	binary?: string;
	args?: string[];
	argsTemplate?: string[];
	resumeArgs?: string[];
	stdinMode?: CliStdinMode;
	inputMode?: "stdin-text" | "stdin-ndjson" | "none";
	outputFormat?: CliOutputFormat;
	outputMode?: CliOutputFormat;
	envAllow?: string[];
	sessionIdFields?: string[];
}

export interface DetectedCliAdapterDescriptor {
	id: string;
	label: string;
	kind: "cli";
	available: boolean;
	command: string;
	stdinMode: CliStdinMode;
	outputFormat: CliOutputFormat;
	builtin: boolean;
}

export function validateAdapterId(id: string): boolean {
	return typeof id === "string" && ADAPTER_ID_RE.test(id);
}

async function resolveCommandBinary(
	command: string,
	options?: FindExecutableOptions,
): Promise<string | null> {
	if (!command || CONTROL_CHAR_RE.test(command)) return null;
	if (command.includes("/") || command.includes("\\") || path.isAbsolute(command)) {
		try {
			const stat = await fs.stat(command);
			if (!stat.isFile()) return null;
			const platform = options?.platform ?? process.platform;
			await fs.access(
				command,
				platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK,
			);
			return command;
		} catch {
			return null;
		}
	}
	return findExecutableInPath(command, options);
}

function defaultExtractSessionId(
	line: string,
	fields: readonly string[] = ["session_id", "sessionId", "thread_id", "conversation_id"],
): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return null;
	try {
		const parsed = JSON.parse(trimmed) as Record<string, unknown>;
		for (const field of fields) {
			const val = parsed[field];
			if (typeof val === "string" && val.trim().length > 0) {
				return val.trim();
			}
		}
	} catch {
		// not JSON
	}
	return null;
}

function encodePromptForMode(prompt: string, mode: CliStdinMode): string {
	if (mode === "none") return "";
	if (mode === "ndjson") {
		return `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;
	}
	return prompt;
}

export function createDeclarativeCliAdapter(
	config: DeclarativeCliAdapterConfig,
): CliAgentAdapter {
	const id = typeof config.id === "string" ? config.id.trim() : "";
	if (!validateAdapterId(id)) {
		throw new Error(`Invalid CLI adapter id: '${id}'`);
	}
	const command = (config.command ?? config.binary ?? "").trim();
	if (!command || CONTROL_CHAR_RE.test(command)) {
		throw new Error(`Invalid command for CLI adapter '${id}'`);
	}
	const rawArgs = config.args ?? config.argsTemplate ?? [];
	if (!Array.isArray(rawArgs) || rawArgs.some((a) => typeof a !== "string" || CONTROL_CHAR_RE.test(a))) {
		throw new Error(`Invalid args for CLI adapter '${id}'`);
	}
	const rawResumeArgs = config.resumeArgs;
	if (
		rawResumeArgs !== undefined &&
		(!Array.isArray(rawResumeArgs) ||
			rawResumeArgs.some((a) => typeof a !== "string" || CONTROL_CHAR_RE.test(a)))
	) {
		throw new Error(`Invalid resumeArgs for CLI adapter '${id}'`);
	}
	const envAllow = Array.isArray(config.envAllow)
		? config.envAllow.filter((k): k is string => typeof k === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
		: undefined;

	const stdinMode: CliStdinMode =
		config.stdinMode ??
		(config.inputMode === "stdin-ndjson"
			? "ndjson"
			: config.inputMode === "none"
				? "none"
				: "text");
	const outputFormat: CliOutputFormat = config.outputFormat ?? config.outputMode ?? "text";
	const label = (config.label ?? config.displayName ?? id).trim() || id;
	const baseArgs = [...rawArgs];
	const resumeArgs = rawResumeArgs ? [...rawResumeArgs] : undefined;
	const sessionIdFields = config.sessionIdFields;

	return {
		id,
		label,
		command,
		args: baseArgs,
		stdinMode,
		outputFormat,
		envAllow,
		builtin: false,
		capabilities: {
			streaming: true,
			resume: Boolean(resumeArgs),
			mcp: false,
		},
		detectBinary: (options) => resolveCommandBinary(command, options),
		buildInvocation: (req) => {
			const template = req.sessionId && resumeArgs ? resumeArgs : baseArgs;
			return template.map((arg) =>
				arg
					.replace(/\{\{model\}\}/g, req.model ?? "")
					.replace(/\{\{sessionId\}\}/g, req.sessionId ?? ""),
			);
		},
		encodeStdin: (prompt) => encodePromptForMode(prompt, stdinMode),
		extractSessionId: (line) => defaultExtractSessionId(line, sessionIdFields),
	};
}

export function createBuiltinCliPresets(): CliAgentAdapter[] {
	const agy: CliAgentAdapter = {
		id: "agy",
		label: "Antigravity CLI",
		command: "agy",
		args: [],
		stdinMode: "text",
		outputFormat: "text",
		builtin: true,
		capabilities: { streaming: true, resume: true, mcp: true },
		detectBinary: (opts) => resolveCommandBinary("agy", opts),
		buildInvocation: (req) => {
			const argv: string[] = [];
			if (req.model) argv.push("--model", req.model);
			if (req.sessionId) argv.push("--resume", req.sessionId);
			return argv;
		},
		encodeStdin: (prompt) => prompt,
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	const claude: CliAgentAdapter = {
		id: "claude",
		label: "Claude Code CLI",
		command: "claude",
		args: ["-p", "--output-format", "text"],
		stdinMode: "text",
		outputFormat: "text",
		builtin: true,
		capabilities: { streaming: true, resume: true, mcp: true },
		detectBinary: (opts) => resolveCommandBinary("claude", opts),
		buildInvocation: (req, options = {}) => {
			const argv = ["-p", "--output-format", "text"];
			if (req.autoApprove && options.allowAutoApprove) {
				argv.push("--dangerously-skip-permissions");
			}
			if (req.sessionId) argv.push("--resume", req.sessionId);
			if (req.model) argv.push("--model", req.model);
			return argv;
		},
		encodeStdin: (prompt) => prompt,
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	const codex: CliAgentAdapter = {
		id: "codex",
		label: "Codex CLI",
		command: "codex",
		args: ["exec"],
		stdinMode: "text",
		outputFormat: "text",
		builtin: true,
		capabilities: { streaming: true, resume: true, mcp: true },
		detectBinary: (opts) => resolveCommandBinary("codex", opts),
		buildInvocation: (req, options = {}) => {
			const argv = ["exec"];
			if (req.autoApprove && options.allowAutoApprove) {
				argv.push("--full-auto");
			}
			if (req.model) argv.push("--model", req.model);
			return argv;
		},
		encodeStdin: (prompt) => prompt,
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	const gemini: CliAgentAdapter = {
		id: "gemini",
		label: "Gemini CLI",
		command: "gemini",
		args: [],
		stdinMode: "text",
		outputFormat: "text",
		builtin: true,
		capabilities: { streaming: true, resume: true, mcp: false },
		detectBinary: (opts) => resolveCommandBinary("gemini", opts),
		buildInvocation: (req) => {
			const argv: string[] = [];
			if (req.model) argv.push("--model", req.model);
			return argv;
		},
		encodeStdin: (prompt) => prompt,
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	return [agy, claude, codex, gemini];
}

export interface CliAdapterRegistryOptions {
	includeBuiltins?: boolean;
}

export class CliAdapterRegistry {
	private readonly adapters = new Map<string, CliAgentAdapter>();

	constructor(options: CliAdapterRegistryOptions = {}) {
		if (options.includeBuiltins !== false) {
			for (const preset of createBuiltinCliPresets()) {
				this.adapters.set(preset.id, preset);
			}
		}
	}

	register(adapter: CliAgentAdapter): void {
		if (!validateAdapterId(adapter.id)) {
			throw new Error(`Invalid CLI adapter id: '${adapter.id}'`);
		}
		this.adapters.set(adapter.id, adapter);
	}

	unregister(id: string): boolean {
		return this.adapters.delete(id);
	}

	get(id: string): CliAgentAdapter | undefined {
		return this.adapters.get(id);
	}

	resolveAdapter(id: string): CliAgentAdapter | undefined {
		return this.adapters.get(id);
	}

	has(id: string): boolean {
		return this.adapters.has(id);
	}

	list(): CliAgentAdapter[] {
		return [...this.adapters.values()];
	}

	async loadFromFile(
		filePath: string,
	): Promise<{ loaded: string[]; errors: string[] }> {
		const loaded: string[] = [];
		const errors: string[] = [];
		let raw: string;
		try {
			raw = await fs.readFile(filePath, "utf8");
		} catch (err: unknown) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				return { loaded, errors };
			}
			errors.push(
				`Failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
			return { loaded, errors };
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (err) {
			errors.push(
				`Invalid JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
			return { loaded, errors };
		}

		const items: unknown[] = Array.isArray(parsed)
			? parsed
			: parsed && typeof parsed === "object" && Array.isArray((parsed as { adapters?: unknown }).adapters)
				? ((parsed as { adapters: unknown[] }).adapters)
				: [];

		for (const item of items) {
			if (!item || typeof item !== "object" || Array.isArray(item)) {
				errors.push("Skipped non-object adapter entry");
				continue;
			}
			try {
				const adapter = createDeclarativeCliAdapter(item as DeclarativeCliAdapterConfig);
				this.register(adapter);
				loaded.push(adapter.id);
			} catch (err) {
				errors.push(err instanceof Error ? err.message : String(err));
			}
		}

		return { loaded, errors };
	}

	async detectAll(options?: {
		resolveCliBin?: (id: string) => string | null;
		platform?: NodeJS.Platform;
		env?: NodeJS.ProcessEnv;
	}): Promise<DetectedCliAdapterDescriptor[]> {
		const findOpts: FindExecutableOptions = {
			platform: options?.platform,
			env: options?.env,
		};
		return Promise.all(
			this.list().map(async (adapter) => {
				const resolved = options?.resolveCliBin
					? options.resolveCliBin(adapter.id)
					: await adapter.detectBinary(findOpts);
				return {
					id: adapter.id,
					label: adapter.label,
					kind: "cli" as const,
					available: resolved !== null,
					command: adapter.command,
					stdinMode: adapter.stdinMode,
					outputFormat: adapter.outputFormat,
					builtin: adapter.builtin === true,
				};
			}),
		);
	}
}
