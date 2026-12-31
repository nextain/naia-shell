import fs from "node:fs/promises";
import path from "node:path";
import {
	type FindExecutableOptions,
	findExecutableInPath,
	validateSessionId,
} from "./adapters.js";
import {
	normalizeReasoningEffort,
	type ReasoningEffort,
} from "./master-state-contract.js";
import {
	AGY_FALLBACK_MODELS,
	CLAUDE_FALLBACK_MODELS,
	CODEX_FALLBACK_MODELS,
	GROK_FALLBACK_MODELS,
	MUSE_FALLBACK_MODELS,
} from "./model-defaults.js";

export const ADAPTER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export type CliStdinMode = "text" | "ndjson" | "none";
export type CliOutputFormat = "text" | "jsonl";

export interface CliInvocationRequest {
	model?: string;
	sessionId?: string;
	autoApprove?: boolean;
	reasoning_effort?: string;
	reasoningEffort?: ReasoningEffort;
}

export interface CliInvocationOptions {
	allowAutoApprove?: boolean;
	mcpConfigPath?: string;
	mcpServerCommand?: string;
	mcpServerArgs?: string[];
	/**
	 * Claude permission-prompt hook settings file (alpha-bridge-cli-approval-1211).
	 * When set, the claude adapter appends `--settings <path>` whose
	 * PreToolUse hooks route gated tools to the bridge approval card.
	 * Never combined with `--dangerously-skip-permissions`.
	 */
	permissionSettingsPath?: string;
	/**
	 * Visible-browser control (item 3). When true, the claude preset allows
	 * `mcp__naia__browser_open` through Claude's own `-p` permission flow and
	 * nudges the model toward it. The single approval gate stays inside
	 * naia-mcp (bridge approval card); the PreToolUse hook matchers are
	 * intentionally NOT extended, avoiding a double prompt.
	 */
	allowBrowser?: boolean;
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
	readonly defaultModel?: string;
	readonly models?: readonly string[];
	readonly supportedEfforts?: readonly ReasoningEffort[];
	readonly capabilities?: CliAgentAdapterCapabilities;
	/**
	 * For CLIs with no stdin prompt mode. ExecutionManager writes the prompt to
	 * a 0600 temp file in os.tmpdir(), appends `<flag> <path>` to argv and
	 * deletes the file when the turn ends. The prompt text never enters argv,
	 * so a prompt starting with `-` cannot be parsed as a CLI option.
	 */
	readonly promptFileFlag?: string;
	detectBinary(options?: FindExecutableOptions): Promise<string | null>;
	buildInvocation(
		req: CliInvocationRequest,
		options?: CliInvocationOptions,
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
	resumeArgsTemplate?: string[];
	stdinMode?: CliStdinMode;
	inputMode?: "stdin-text" | "stdin-ndjson" | "none";
	outputFormat?: CliOutputFormat;
	outputMode?: CliOutputFormat;
	envAllow?: string[];
	sessionIdFields?: string[];
	sessionIdJsonPath?: string;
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
	defaultModel?: string;
	models?: string[];
	supportedEfforts?: ReasoningEffort[];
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

function readNestedString(obj: Record<string, unknown>, dotPath: string): string | null {
	let current: unknown = obj;
	for (const segment of dotPath.split(".")) {
		if (
			!segment ||
			!current ||
			typeof current !== "object" ||
			Array.isArray(current) ||
			!Object.hasOwn(current, segment)
		) {
			return null;
		}
		current = (current as Record<string, unknown>)[segment];
	}
	return typeof current === "string" && current.trim().length > 0 ? current.trim() : null;
}

function normalizeValidSessionId(candidate: string | null): string | null {
	if (!candidate) return null;
	const trimmed = candidate.trim();
	return validateSessionId(trimmed) ? trimmed : null;
}

const MUSE_SESSION_UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `muse exec --json` records carry the session as `stream: { kind: "session", id }`. */
export function extractMuseSessionId(line: string): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return null;
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const stream = (parsed as Record<string, unknown>).stream;
			if (stream && typeof stream === "object" && !Array.isArray(stream)) {
				const record = stream as Record<string, unknown>;
				if (record.kind === "session" && typeof record.id === "string") {
					const valid = normalizeValidSessionId(record.id);
					if (valid) return valid;
				}
			}
		}
	} catch {
		return null;
	}
	return defaultExtractSessionId(line);
}

export function defaultExtractSessionId(
	line: string,
	fields: readonly string[] = [
		"session_id",
		"sessionId",
		"sessionID",
		"thread_id",
		"conversation_id",
	],
	jsonPath?: string,
): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return null;
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return null;
		}
		const record = parsed as Record<string, unknown>;
		if (jsonPath) {
			const nested = normalizeValidSessionId(readNestedString(record, jsonPath));
			if (nested) return nested;
		}
		for (const field of fields) {
			if (!Object.hasOwn(record, field)) continue;
			const val = record[field];
			if (typeof val === "string") {
				const valid = normalizeValidSessionId(val);
				if (valid) return valid;
			}
		}
		for (const fallbackPath of [
			"session.id",
			"data.session_id",
			"data.thread_id",
			"data.conversation_id",
		]) {
			const nested = normalizeValidSessionId(readNestedString(record, fallbackPath));
			if (nested) return nested;
		}
		const eventName = Object.hasOwn(record, "event") ? record.event : undefined;
		if (eventName === "step_update") {
			for (const stepPath of ["step_update.conversation_id", "step.conversation_id"]) {
				const nested = normalizeValidSessionId(readNestedString(record, stepPath));
				if (nested) return nested;
			}
		} else if (eventName === "result") {
			const nested = normalizeValidSessionId(
				readNestedString(record, "result.conversation_id"),
			);
			if (nested) return nested;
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
	const rawResumeArgs = config.resumeArgs ?? config.resumeArgsTemplate;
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
	const sessionIdJsonPath =
		typeof config.sessionIdJsonPath === "string" && config.sessionIdJsonPath.trim().length > 0
			? config.sessionIdJsonPath.trim()
			: undefined;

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
		extractSessionId: (line) => defaultExtractSessionId(line, sessionIdFields, sessionIdJsonPath),
	};
}

/**
 * MCP tool name for visible-browser control as seen by the claude CLI
 * (`mcpServers.naia` config key + `browser_open` tool).
 */
export const CLAUDE_BROWSER_MCP_TOOL = "mcp__naia__browser_open";

/**
 * Model guidance appended only with --allow-browser: prefer the approved
 * `browser_open` tool over a Bash headless-Chrome workaround.
 */
export const CLAUDE_BROWSER_SYSTEM_PROMPT =
	"When the user asks to show or operate a page in their visible browser, " +
	"use the naia browser_open tool instead of launching a headless browser via Bash. " +
	"Every browser_open call requires explicit user approval first.";

export function createBuiltinCliPresets(): CliAgentAdapter[] {
	const agy: CliAgentAdapter = {
		id: "agy",
		label: "Antigravity CLI",
		command: "agy",
		args: ["--input-format", "stream-json", "--output-format", "stream-json"],
		stdinMode: "ndjson",
		outputFormat: "jsonl",
		builtin: true,
		defaultModel: AGY_FALLBACK_MODELS[0]?.id ?? "gemini-4-neon-high",
		models: AGY_FALLBACK_MODELS.map((m) => m.id),
		supportedEfforts: ["low", "medium", "high", "xhigh"],
		capabilities: { streaming: true, resume: true, mcp: false },
		detectBinary: (opts) => resolveCommandBinary("agy", opts),
		buildInvocation: (req, options = {}) => {
			const argv = ["--input-format", "stream-json", "--output-format", "stream-json"];
			if (req.autoApprove && options.allowAutoApprove) {
				argv.push("--dangerously-skip-permissions");
			}
			if (req.sessionId) argv.push("--resume", req.sessionId);
			if (req.model) argv.push("--model", req.model);
			const effort = normalizeReasoningEffort(req.reasoningEffort ?? req.reasoning_effort);
			if (effort) argv.push("--effort", effort);
			return argv;
		},
		encodeStdin: (prompt) => encodePromptForMode(prompt, "ndjson"),
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	const claude: CliAgentAdapter = {
		id: "claude",
		label: "Claude Code CLI",
		command: "claude",
		args: ["-p", "--output-format", "stream-json", "--verbose"],
		stdinMode: "text",
		outputFormat: "jsonl",
		builtin: true,
		defaultModel: CLAUDE_FALLBACK_MODELS[0]?.id ?? "claude-opus-5-5",
		models: CLAUDE_FALLBACK_MODELS.map((m) => m.id),
		supportedEfforts: ["low", "medium", "high"],
		capabilities: { streaming: true, resume: true, mcp: true },
		detectBinary: (opts) => resolveCommandBinary("claude", opts),
		buildInvocation: (req, options = {}) => {
			const argv = ["-p", "--output-format", "stream-json", "--verbose"];
			if (req.autoApprove && options.allowAutoApprove) {
				argv.push("--dangerously-skip-permissions");
			}
			if (options.mcpConfigPath) {
				argv.push("--mcp-config", options.mcpConfigPath);
			}
			// Permission prompts are delegated to the bridge approval card via
			// a per-turn PreToolUse hook settings file (no bypass flags ever).
			if (options.permissionSettingsPath) {
				argv.push("--settings", options.permissionSettingsPath);
			}
			// Visible-browser control (item 3, review #2): let the MCP
			// `browser_open` tool through Claude's own `-p` permission flow so
			// the call reaches naia-mcp, whose bridge approval card stays the
			// single user gate, and tell the model to prefer it over a Bash
			// headless-Chrome workaround.
			if (options.allowBrowser === true) {
				argv.push("--allowedTools", CLAUDE_BROWSER_MCP_TOOL);
				argv.push("--append-system-prompt", CLAUDE_BROWSER_SYSTEM_PROMPT);
			}
			if (req.sessionId) argv.push("--resume", req.sessionId);
			if (req.model) argv.push("--model", req.model);
			const effort = normalizeReasoningEffort(req.reasoningEffort ?? req.reasoning_effort);
			if (effort && effort !== "xhigh") argv.push("--effort", effort);
			return argv;
		},
		encodeStdin: (prompt) => prompt,
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	const codex: CliAgentAdapter = {
		id: "codex",
		label: "Codex CLI",
		command: "codex",
		args: ["exec", "--json", "--skip-git-repo-check", "-"],
		stdinMode: "text",
		outputFormat: "jsonl",
		builtin: true,
		defaultModel: CODEX_FALLBACK_MODELS[0]?.id ?? "gpt-6.2-sol",
		models: CODEX_FALLBACK_MODELS.map((m) => m.id),
		supportedEfforts: ["low", "medium", "high", "xhigh"],
		capabilities: { streaming: true, resume: true, mcp: true },
		detectBinary: (opts) => resolveCommandBinary("codex", opts),
		buildInvocation: (req, options = {}) => {
			const approveAllowed = Boolean(req.autoApprove && options.allowAutoApprove);
			const effort = normalizeReasoningEffort(req.reasoningEffort ?? req.reasoning_effort);
			const pushMcpArgs = (argv: string[]) => {
				if (options.mcpServerCommand) {
					argv.push(
						"-c",
						`mcp_servers.naia.command=${JSON.stringify(options.mcpServerCommand)}`,
					);
					if (options.mcpServerArgs && options.mcpServerArgs.length > 0) {
						argv.push(
							"-c",
							`mcp_servers.naia.args=${JSON.stringify(options.mcpServerArgs)}`,
						);
					}
				}
			};
			if (req.sessionId) {
				const argv = ["exec", "resume", "--json", "--skip-git-repo-check"];
				if (approveAllowed) {
					argv.push("-c", 'approval_policy="never"');
				}
				pushMcpArgs(argv);
				if (effort) argv.push("-c", `model_reasoning_effort=${effort}`);
				if (req.model) argv.push("-m", req.model);
				argv.push(req.sessionId, "-");
				return argv;
			}
			const argv = ["exec", "--json", "--skip-git-repo-check"];
			if (approveAllowed) {
				argv.push("--approve-for-me");
			} else {
				argv.push("-s", "workspace-write");
			}
			pushMcpArgs(argv);
			if (effort) argv.push("-c", `model_reasoning_effort=${effort}`);
			if (req.model) argv.push("-m", req.model);
			argv.push("-");
			return argv;
		},
		encodeStdin: (prompt) => prompt,
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	const opencode: CliAgentAdapter = {
		id: "opencode",
		label: "OpenCode CLI",
		command: "opencode",
		args: ["run", "--format", "json"],
		stdinMode: "text",
		outputFormat: "jsonl",
		builtin: true,
		defaultModel: "opencode-default",
		models: [],
		supportedEfforts: [],
		capabilities: { streaming: true, resume: true, mcp: false },
		detectBinary: (opts) => resolveCommandBinary("opencode", opts),
		buildInvocation: (req) => {
			const argv = ["run", "--format", "json"];
			if (req.sessionId) argv.push("--session", req.sessionId);
			if (req.model) argv.push("--model", req.model);
			return argv;
		},
		encodeStdin: (prompt) => prompt,
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	// Grok Build CLI (xAI). Contract follows the published headless-mode docs:
	// `--prompt-file` triggers headless mode (piped stdin is not read as the
	// prompt), `--output-format streaming-json` emits JSONL events.
	const grok: CliAgentAdapter = {
		id: "grok",
		label: "Grok CLI",
		command: "grok",
		args: ["--output-format", "streaming-json"],
		stdinMode: "none",
		outputFormat: "jsonl",
		builtin: true,
		defaultModel: GROK_FALLBACK_MODELS[0]?.id ?? "grok-4.6",
		models: GROK_FALLBACK_MODELS.map((m) => m.id),
		supportedEfforts: [],
		capabilities: { streaming: true, resume: true, mcp: false },
		promptFileFlag: "--prompt-file",
		detectBinary: (opts) => resolveCommandBinary("grok", opts),
		buildInvocation: (req, options = {}) => {
			const argv = ["--output-format", "streaming-json"];
			if (req.autoApprove && options.allowAutoApprove) {
				argv.push("--always-approve");
			}
			if (req.sessionId) argv.push("--resume", req.sessionId);
			if (req.model) argv.push("--model", req.model);
			return argv;
		},
		encodeStdin: () => "",
		extractSessionId: (line) => defaultExtractSessionId(line),
	};

	// Muse Code (verified against `muse exec --help`, 1.4.28): no stdin prompt
	// mode and a positional prompt starting with `-` is rejected, so the prompt
	// goes through `--prompt-file`. `--session-id <UUID>` both creates and
	// continues a session; non-UUID ids are a usage error and are left out.
	const muse: CliAgentAdapter = {
		id: "muse",
		label: "Muse CLI",
		command: "muse",
		args: ["exec", "--json", "--disable-request-user-input"],
		stdinMode: "none",
		outputFormat: "jsonl",
		builtin: true,
		defaultModel: MUSE_FALLBACK_MODELS[0]?.id ?? "muse-ember-1.1",
		models: MUSE_FALLBACK_MODELS.map((m) => m.id),
		supportedEfforts: [],
		capabilities: { streaming: true, resume: true, mcp: false },
		promptFileFlag: "--prompt-file",
		detectBinary: (opts) => resolveCommandBinary("muse", opts),
		buildInvocation: (req, options = {}) => {
			// The bridge cannot answer a request_user_input prompt mid-run.
			const argv = ["exec", "--json", "--disable-request-user-input"];
			if (req.autoApprove && options.allowAutoApprove) {
				argv.push("--disable-approval");
			}
			if (req.sessionId && MUSE_SESSION_UUID_RE.test(req.sessionId)) {
				argv.push("--session-id", req.sessionId);
			}
			if (req.model) argv.push("--model", req.model);
			return argv;
		},
		encodeStdin: () => "",
		extractSessionId: (line) => extractMuseSessionId(line),
	};

	return [agy, claude, codex, grok, muse, opencode];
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
					...(adapter.defaultModel ? { defaultModel: adapter.defaultModel } : {}),
					...(adapter.models ? { models: [...adapter.models] } : {}),
					...(adapter.supportedEfforts
						? { supportedEfforts: [...adapter.supportedEfforts] }
						: {}),
				};
			}),
		);
	}
}
