import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	CliAdapterRegistry,
	type CliInvocationOptions,
	createBuiltinCliPresets,
} from "./adapter-registry.js";
import {
	type DnsLookupFn,
	validateModelName,
	validateOpenAiEndpoint,
	validateSshTarget,
	validateWorkspaceCwd,
} from "./security.js";

export type BuiltinCliAdapterId = "agy" | "claude" | "codex" | "gemini" | "opencode";
export type CliAdapterId = BuiltinCliAdapterId | (string & {});
export type AdapterId = CliAdapterId | "local-openai" | "ssh";

export interface LocalOpenAiCandidate {
	name: string;
	endpoint: string;
	available: boolean;
}

export interface AdapterDescriptor {
	id: AdapterId;
	label?: string;
	kind: "cli" | "openai" | "ssh";
	available: boolean;
	command?: string;
	stdinMode?: string;
	outputFormat?: string;
	builtin?: boolean;
	candidates?: LocalOpenAiCandidate[];
}

export interface ChatMessage {
	role: string;
	content: string;
}

export interface ChatTurnRequest {
	requestId: string;
	adapter: AdapterId;
	prompt?: string;
	messages?: ChatMessage[];
	model?: string;
	target?: string;
	endpoint?: string;
	cwd?: string;
	sessionId?: string;
	autoApprove?: boolean;
}

export interface TurnCallbacks {
	onDelta: (text: string) => void;
	onDone: () => void;
	onError: (code: string, message: string) => void;
	onStatus?: (stage: string, summary: string, detail?: string) => void;
	onStderr?: (text: string) => void;
	onSessionId?: (sessionId: string) => void;
}

export interface FindExecutableOptions {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
}

export interface SpawnInvocation {
	command: string;
	args: string[];
	windowsVerbatimArguments?: boolean;
}

export interface ExecutionManagerOptions {
	workspaceAllow?: string[];
	sshAllow?: string[];
	allowLanOpenAi?: boolean;
	allowAutoApprove?: boolean;
	maxOutputBytes?: number;
	maxConcurrency?: number;
	turnTimeoutMs?: number;
	killGraceMs?: number;
	dnsLookup?: DnsLookupFn;
	fetchImpl?: typeof fetch;
	resolveCliBin?: (adapter: CliAdapterId) => string | null;
	adapterRegistry?: CliAdapterRegistry;
	sshBin?: string;
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	spawnImpl?: typeof spawn;
	mcpEntrypoint?: string | null;
	mcpStateDir?: string;
}

const DEFAULT_PACKAGE_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);

/**
 * Resolves the `@nextain/naia-mcp` stdio server entrypoint across staged desktop,
 * hoisted `node_modules`, and monorepo sibling layouts. Returns `null` if absent.
 */
export async function resolveNaiaMcpEntrypoint(options?: {
	searchRoots?: string[];
}): Promise<string | null> {
	const roots =
		options?.searchRoots && options.searchRoots.length > 0
			? options.searchRoots
			: [DEFAULT_PACKAGE_ROOT];
	const relativeCandidates = [
		"naia-mcp/bin/naia-mcp.mjs",
		"node_modules/@nextain/naia-mcp/bin/naia-mcp.mjs",
		"../naia-mcp/bin/naia-mcp.mjs",
		"naia-mcp/dist/index.js",
		"node_modules/@nextain/naia-mcp/dist/index.js",
		"../naia-mcp/dist/index.js",
	];
	for (const root of roots) {
		for (const rel of relativeCandidates) {
			const candidate = path.resolve(root, rel);
			try {
				const stat = await fs.stat(candidate);
				if (stat.isFile()) {
					return candidate;
				}
			} catch {
				// try next candidate
			}
		}
	}
	return null;
}

const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export function validateSessionId(raw: string): boolean {
	return SESSION_ID_RE.test(raw);
}

let cachedBuiltinPresetMap: Map<string, ReturnType<typeof createBuiltinCliPresets>[number]> | null =
	null;

function getBuiltinPresetMap() {
	if (!cachedBuiltinPresetMap) {
		cachedBuiltinPresetMap = new Map(
			createBuiltinCliPresets().map((preset) => [preset.id, preset]),
		);
	}
	return cachedBuiltinPresetMap;
}

export function buildCliArgv(
	adapter: CliAdapterId,
	req: Pick<ChatTurnRequest, "model" | "sessionId" | "autoApprove">,
	options: CliInvocationOptions = {},
): string[] {
	const preset = getBuiltinPresetMap().get(adapter);
	if (preset) {
		return preset.buildInvocation(req, options);
	}
	const argv: string[] = [];
	if (req.model) {
		argv.push("--model", req.model);
	}
	return argv;
}

const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024; // 10MB [M7]
const DEFAULT_MAX_CONCURRENCY = 4; // [M7]
const DEFAULT_TURN_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes [M7]
const DEFAULT_KILL_GRACE_MS = 3_000; // 3 seconds [M7]

const LOCAL_OPENAI_CANDIDATES: Array<{ name: string; endpoint: string }> = [
	{ name: "Ollama", endpoint: "http://127.0.0.1:11434" },
	{ name: "vLLM", endpoint: "http://127.0.0.1:8000" },
	{ name: "llama.cpp", endpoint: "http://127.0.0.1:8080" },
	{ name: "LM Studio", endpoint: "http://127.0.0.1:1234" },
];

const DEFAULT_WIN32_PATHEXT = [".EXE", ".CMD", ".BAT", ".COM"];
const WIN32_CMD_SHIM_RE = /\.(cmd|bat)$/i;

function quoteWin32CmdArg(arg: string): string {
	const escaped = arg.replace(/"/g, '""');
	return `"${escaped}"`;
}

export function buildSpawnInvocation(
	bin: string,
	argv: string[],
	options?: FindExecutableOptions,
): SpawnInvocation {
	const platform = options?.platform ?? process.platform;
	if (platform === "win32" && WIN32_CMD_SHIM_RE.test(bin)) {
		const env = options?.env ?? process.env;
		const comspec = getEnvVar(env, "ComSpec", true)?.trim() || "cmd.exe";
		const innerCommand = [quoteWin32CmdArg(bin), ...argv.map(quoteWin32CmdArg)].join(" ");
		return {
			command: comspec,
			args: ["/d", "/s", "/c", `"${innerCommand}"`],
			windowsVerbatimArguments: true,
		};
	}
	return {
		command: bin,
		args: argv,
	};
}

function getEnvVar(
	env: NodeJS.ProcessEnv,
	name: string,
	caseInsensitive: boolean,
): string | undefined {
	const direct = env[name];
	if (direct !== undefined) return direct;
	if (!caseInsensitive) return undefined;
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(env)) {
		if (key.toLowerCase() === lower && value !== undefined) {
			return value;
		}
	}
	return undefined;
}

function parseWin32PathExts(raw: string | undefined): string[] {
	const parsed = (raw ?? "")
		.split(";")
		.map((ext) => ext.trim())
		.filter(Boolean)
		.map((ext) => (ext.startsWith(".") ? ext : `.${ext}`));
	return parsed.length > 0 ? parsed : DEFAULT_WIN32_PATHEXT;
}

function buildWin32Candidates(dir: string, cmd: string, pathExts: string[]): string[] {
	const candidates: string[] = [];
	const seen = new Set<string>();
	const add = (name: string) => {
		if (!seen.has(name)) {
			seen.add(name);
			candidates.push(path.join(dir, name));
		}
	};

	const lowerCmd = cmd.toLowerCase();
	if (pathExts.some((ext) => lowerCmd.endsWith(ext.toLowerCase()))) {
		add(cmd);
	}

	for (const ext of pathExts) {
		add(`${cmd}${ext.toLowerCase()}`);
		add(`${cmd}${ext}`);
	}

	add(cmd);
	return candidates;
}

async function isExecutableFile(candidate: string, accessMode: number): Promise<boolean> {
	try {
		await fs.access(candidate, accessMode);
		const stat = await fs.stat(candidate);
		return stat.isFile();
	} catch {
		return false;
	}
}

export async function findExecutableInPath(
	cmd: string,
	options?: FindExecutableOptions,
): Promise<string | null> {
	const platform = options?.platform ?? process.platform;
	const env = options?.env ?? process.env;

	if (platform === "win32") {
		const pathEnv = getEnvVar(env, "PATH", true) ?? "";
		const rawDirs = pathEnv
			.split(";")
			.map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
			.filter(Boolean);

		const userProfile = getEnvVar(env, "USERPROFILE", true)?.trim();
		if (userProfile) {
			rawDirs.push(path.join(userProfile, ".local", "bin"));
		}
		const appData = getEnvVar(env, "APPDATA", true)?.trim();
		if (appData) {
			rawDirs.push(path.join(appData, "npm"));
		}

		const dirs: string[] = [];
		const seenDirs = new Set<string>();
		for (const dir of rawDirs) {
			const key = dir.toLowerCase();
			if (!seenDirs.has(key)) {
				seenDirs.add(key);
				dirs.push(dir);
			}
		}

		const pathExts = parseWin32PathExts(getEnvVar(env, "PATHEXT", true));
		for (const dir of dirs) {
			for (const candidate of buildWin32Candidates(dir, cmd, pathExts)) {
				if (await isExecutableFile(candidate, fs.constants.F_OK)) {
					return candidate;
				}
			}
		}
		return null;
	}

	const delimiter = options?.platform ? ":" : path.delimiter;
	const pathEnv = env.PATH ?? "";
	const dirs = pathEnv.split(delimiter).filter(Boolean);
	for (const dir of dirs) {
		const candidate = path.join(dir, cmd);
		if (await isExecutableFile(candidate, fs.constants.X_OK)) {
			return candidate;
		}
	}
	return null;
}

export async function detectAdapters(options?: {
	resolveCliBin?: (adapter: CliAdapterId) => string | null;
	adapterRegistry?: CliAdapterRegistry;
	sshAllow?: string[];
	probeEndpoint?: (endpoint: string) => Promise<boolean>;
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
}): Promise<AdapterDescriptor[]> {
	const findOpts: FindExecutableOptions = {
		platform: options?.platform,
		env: options?.env,
	};
	const registry = options?.adapterRegistry ?? new CliAdapterRegistry();

	const [cliDescriptors, hasSsh, candidates] = await Promise.all([
		registry.detectAll({
			resolveCliBin: options?.resolveCliBin,
			platform: options?.platform,
			env: options?.env,
		}),
		findExecutableInPath("ssh", findOpts).then((p) => p !== null),
		Promise.all(
			LOCAL_OPENAI_CANDIDATES.map(async (c) => ({
				name: c.name,
				endpoint: c.endpoint,
				available: options?.probeEndpoint ? await options.probeEndpoint(c.endpoint) : false,
			})),
		),
	]);

	return [
		...cliDescriptors,
		{ id: "local-openai", label: "Local OpenAI", kind: "openai", available: true, candidates },
		{
			id: "ssh",
			label: "SSH",
			kind: "ssh",
			available: hasSsh && (options?.sshAllow?.length ?? 0) > 0,
		},
	];
}

function buildPromptText(req: ChatTurnRequest): string {
	if (typeof req.prompt === "string" && req.prompt.length > 0) {
		return req.prompt;
	}
	if (Array.isArray(req.messages) && req.messages.length > 0) {
		return req.messages
			.map((m) => (m.role === "user" ? m.content : `[${m.role}] ${m.content}`))
			.join("\n");
	}
	return "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function summarizeAgyToolDetail(toolInfo: Record<string, unknown> | null): string | undefined {
	if (!toolInfo) return undefined;
	const params = isPlainObject(toolInfo.parameters) ? toolInfo.parameters : null;
	if (!params) return undefined;
	for (const key of ["CommandLine", "Path", "TargetFile", "Query", "Url", "SearchPath"]) {
		const val = params[key];
		if (typeof val === "string" && val.trim().length > 0) {
			const trimmed = val.trim();
			return trimmed.length > 140 ? `${trimmed.slice(0, 140)}…` : trimmed;
		}
	}
	return undefined;
}

export interface JsonlLineParser {
	feedLine: (line: string, hasNewline: boolean) => void;
}

export function createAgyJsonlLineParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus">,
): JsonlLineParser {
	let emittedAssistantText = false;

	return {
		feedLine(line: string, hasNewline: boolean): void {
			const trimmed = line.trim();
			if (trimmed.length === 0) {
				return;
			}
			if (!trimmed.startsWith("{")) {
				callbacks.onDelta(hasNewline ? `${line}\n` : line);
				return;
			}

			let parsed: unknown;
			try {
				parsed = JSON.parse(trimmed);
			} catch {
				callbacks.onDelta(hasNewline ? `${line}\n` : line);
				return;
			}

			if (!isPlainObject(parsed) || typeof parsed.event !== "string") {
				callbacks.onDelta(hasNewline ? `${line}\n` : line);
				return;
			}

			const eventName = parsed.event;
			if (eventName === "init") {
				const initObj = isPlainObject(parsed.init) ? parsed.init : null;
				const cwd =
					typeof initObj?.cwd === "string" && initObj.cwd.trim().length > 0
						? initObj.cwd.trim()
						: undefined;
				callbacks.onStatus?.("init", "세션 초기화 (agy)", cwd);
				return;
			}

			if (eventName === "step_update") {
				const step = isPlainObject(parsed.step_update)
					? parsed.step_update
					: isPlainObject(parsed.step)
						? parsed.step
						: null;
				if (!step) return;

				if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
					emittedAssistantText = true;
					callbacks.onDelta(step.text_delta);
					return;
				}

				const stepType =
					typeof step.step_type === "string"
						? step.step_type
						: typeof step.type === "string"
							? step.type
							: "";
				if (stepType === "tool") {
					const toolInfo = isPlainObject(step.tool_info) ? step.tool_info : null;
					const toolName =
						typeof step.tool_name === "string" && step.tool_name.trim().length > 0
							? step.tool_name.trim()
							: typeof toolInfo?.name === "string" && toolInfo.name.trim().length > 0
								? toolInfo.name.trim()
								: "tool";
					const detail = summarizeAgyToolDetail(toolInfo);
					const state = typeof step.state === "string" ? step.state.toUpperCase() : "";
					if (state === "ACTIVE") {
						callbacks.onStatus?.("tool", `도구 실행: ${toolName}`, detail);
					} else if (state === "DONE") {
						const dur =
							typeof step.duration_seconds === "number" && Number.isFinite(step.duration_seconds)
								? ` (${step.duration_seconds.toFixed(1)}s)`
								: "";
						callbacks.onStatus?.("tool_done", `도구 완료: ${toolName}${dur}`, detail);
					} else if (state) {
						callbacks.onStatus?.("tool", `도구 상태: ${toolName} (${state})`, detail);
					}
				}
				return;
			}

			if (eventName === "result") {
				const resObj = isPlainObject(parsed.result) ? parsed.result : parsed;
				const responseText =
					typeof resObj.response === "string"
						? resObj.response
						: typeof parsed.response === "string"
							? parsed.response
							: "";
				if (!emittedAssistantText && responseText.length > 0) {
					emittedAssistantText = true;
					callbacks.onDelta(responseText);
				}
				const status = typeof resObj.status === "string" ? resObj.status.trim() : "";
				if (status && status.toUpperCase() !== "SUCCESS") {
					const errDetail =
						typeof resObj.error === "string" && resObj.error.trim().length > 0
							? resObj.error.trim().slice(0, 200)
							: undefined;
					callbacks.onStatus?.("result", `결과 상태: ${status}`, errDetail);
				}
				return;
			}

			if (eventName === "error") {
				const errMsg =
					typeof parsed.message === "string" && parsed.message.trim().length > 0
						? parsed.message.trim()
						: typeof parsed.error === "string" && parsed.error.trim().length > 0
							? parsed.error.trim()
							: isPlainObject(parsed.error) &&
									typeof parsed.error.message === "string" &&
									parsed.error.message.trim().length > 0
								? parsed.error.message.trim()
								: "";
				callbacks.onStatus?.(
					"error",
					errMsg ? `CLI 오류: ${errMsg.slice(0, 160)}` : "CLI 오류",
				);
				return;
			}

			// Unrecognized JSON event: pass through unchanged for backward compatibility
			callbacks.onDelta(hasNewline ? `${line}\n` : line);
		},
	};
}

function killProcessGroup(child: ChildProcess, graceMs: number): void {
	const pid = child.pid;
	if (!pid) return;

	if (process.platform === "win32") {
		try {
			spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
				shell: false,
				stdio: "ignore",
			});
		} catch {
			// ignore
		}
		return;
	}

	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		try {
			child.kill("SIGTERM");
		} catch {
			// already exited
		}
	}

	const escalate = setTimeout(() => {
		if (child.exitCode !== null || child.signalCode !== null) return;
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			try {
				child.kill("SIGKILL");
			} catch {
				// already exited
			}
		}
	}, graceMs);
	escalate.unref();
}

export class ExecutionManager {
	private readonly workspaceAllow: string[];
	private readonly sshAllow: string[];
	private readonly allowLanOpenAi: boolean;
	private readonly allowAutoApprove: boolean;
	private readonly maxOutputBytes: number;
	private readonly maxConcurrency: number;
	private readonly turnTimeoutMs: number;
	private readonly killGraceMs: number;
	private readonly dnsLookup?: DnsLookupFn;
	private readonly fetchImpl: typeof fetch;
	private readonly resolveCliBin?: (adapter: CliAdapterId) => string | null;
	private readonly adapterRegistry: CliAdapterRegistry;
	private readonly sshBin: string;
	private readonly platform?: NodeJS.Platform;
	private readonly env?: NodeJS.ProcessEnv;
	private readonly spawnImpl?: typeof spawn;
	private readonly mcpEntrypoint?: string | null;
	private readonly mcpStateDir?: string;

	private readonly activeControllers = new Map<string, AbortController>();

	constructor(options: ExecutionManagerOptions = {}) {
		this.workspaceAllow = options.workspaceAllow ?? [];
		this.sshAllow = options.sshAllow ?? [];
		this.allowLanOpenAi = options.allowLanOpenAi ?? false;
		const effectiveEnv = options.env ?? process.env;
		this.allowAutoApprove =
			options.allowAutoApprove ??
			(effectiveEnv.NAIA_BRIDGE_ALLOW_AUTO_APPROVE === "1" ||
				effectiveEnv.NAIA_BRIDGE_ALLOW_AUTO_APPROVE === "true");
		this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
		this.maxConcurrency = options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
		this.turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
		this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
		this.dnsLookup = options.dnsLookup;
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.resolveCliBin = options.resolveCliBin;
		this.adapterRegistry = options.adapterRegistry ?? new CliAdapterRegistry();
		this.sshBin = options.sshBin ?? "ssh";
		this.platform = options.platform;
		this.env = options.env;
		this.spawnImpl = options.spawnImpl;
		this.mcpEntrypoint = options.mcpEntrypoint;
		this.mcpStateDir = options.mcpStateDir;
	}

	activeCount(): number {
		return this.activeControllers.size;
	}

	abort(requestId: string): boolean {
		const controller = this.activeControllers.get(requestId);
		if (!controller) return false;
		if (!controller.signal.aborted) {
			controller.abort("client_abort");
		}
		return true;
	}

	abortAll(): void {
		for (const controller of this.activeControllers.values()) {
			if (!controller.signal.aborted) {
				controller.abort("server_shutdown");
			}
		}
	}

	async runChatTurn(
		req: ChatTurnRequest,
		callbacks: TurnCallbacks,
		externalSignal?: AbortSignal,
	): Promise<void> {
		if (this.activeControllers.size >= this.maxConcurrency) {
			callbacks.onError(
				"concurrency_limit_exceeded",
				`Maximum concurrent executions (${this.maxConcurrency}) reached`,
			);
			return;
		}

		if (req.model !== undefined && !validateModelName(req.model)) {
			callbacks.onError("invalid_model", "Invalid model name");
			return;
		}

		if (req.sessionId !== undefined && !validateSessionId(req.sessionId)) {
			callbacks.onError("invalid_session_id", "Invalid sessionId format");
			return;
		}

		const isCliAdapter = req.adapter !== "local-openai" && req.adapter !== "ssh";
		let resolvedCwd: string | undefined;
		if (req.cwd !== undefined) {
			const validated = validateWorkspaceCwd(req.cwd, this.workspaceAllow);
			if (!validated) {
				callbacks.onError("invalid_cwd", "Workspace path is not in --workspace-allow");
				return;
			}
			resolvedCwd = validated;
		} else if (isCliAdapter) {
			if (this.workspaceAllow.length === 0) {
				callbacks.onError(
					"workspace_not_configured",
					"No workspace directories are configured (--workspace-allow is required)",
				);
				return;
			}
			const validated = validateWorkspaceCwd(this.workspaceAllow[0], this.workspaceAllow);
			if (!validated) {
				callbacks.onError("invalid_cwd", "Workspace path is not in --workspace-allow");
				return;
			}
			resolvedCwd = validated;
		}

		const controller = new AbortController();
		this.activeControllers.set(req.requestId, controller);

		const onExternalAbort = () => {
			if (!controller.signal.aborted) {
				controller.abort("connection_closed");
			}
		};
		if (externalSignal) {
			if (externalSignal.aborted) {
				onExternalAbort();
			} else {
				externalSignal.addEventListener("abort", onExternalAbort, { once: true });
			}
		}

		const timeout = setTimeout(() => {
			if (!controller.signal.aborted) {
				controller.abort("turn_timeout");
			}
		}, this.turnTimeoutMs);
		timeout.unref();

		try {
			if (req.adapter === "local-openai") {
				await this.runLocalOpenAi(req, callbacks, controller.signal);
			} else if (req.adapter === "ssh") {
				await this.runSsh(req, callbacks, controller.signal);
			} else {
				await this.runCli(req, resolvedCwd as string, callbacks, controller.signal);
			}
		} finally {
			clearTimeout(timeout);
			if (externalSignal) {
				externalSignal.removeEventListener("abort", onExternalAbort);
			}
			this.activeControllers.delete(req.requestId);
		}
	}

	private async runCli(
		req: ChatTurnRequest,
		cwd: string,
		callbacks: TurnCallbacks,
		signal: AbortSignal,
	): Promise<void> {
		const adapterId = req.adapter as CliAdapterId;
		const adapter = this.adapterRegistry.get(adapterId);
		if (!adapter) {
			callbacks.onError("invalid_adapter", `CLI adapter '${adapterId}' is not registered`);
			return;
		}
		const resolvedBin = this.resolveCliBin
			? this.resolveCliBin(adapter.id)
			: await adapter.detectBinary({
					platform: this.platform,
					env: this.env,
				});
		if (!resolvedBin) {
			callbacks.onError("adapter_unavailable", `CLI binary '${adapter.command}' not found`);
			return;
		}

		// [C1] Inject @nextain/naia-mcp server config for MCP-capable CLI adapters
		let mcpEntry: string | null = null;
		let tmpMcpConfigPath: string | null = null;
		const invocationOpts: CliInvocationOptions = {
			allowAutoApprove: this.allowAutoApprove,
		};
		if (adapter.capabilities?.mcp === true && this.mcpEntrypoint !== null) {
			mcpEntry =
				typeof this.mcpEntrypoint === "string"
					? this.mcpEntrypoint.trim() || null
					: await resolveNaiaMcpEntrypoint();
			if (mcpEntry) {
				const mcpServerCommand = process.execPath;
				const mcpServerArgs = [mcpEntry];
				if (this.mcpStateDir) {
					mcpServerArgs.push("--state-dir", this.mcpStateDir);
				}
				for (const ws of this.workspaceAllow) {
					mcpServerArgs.push("--workspace-allow", ws);
				}
				if (adapter.id === "codex") {
					invocationOpts.mcpServerCommand = mcpServerCommand;
					invocationOpts.mcpServerArgs = mcpServerArgs;
				} else {
					tmpMcpConfigPath = path.join(
						os.tmpdir(),
						`naia-mcp-cfg-${process.pid}-${crypto.randomUUID()}.json`,
					);
					await fs.writeFile(
						tmpMcpConfigPath,
						JSON.stringify({
							mcpServers: {
								naia: {
									command: mcpServerCommand,
									args: mcpServerArgs,
								},
							},
						}),
						{ encoding: "utf8", mode: 0o600 },
					);
					invocationOpts.mcpConfigPath = tmpMcpConfigPath;
				}
			}
		}

		// [H4] Fixed safe argv only; user prompt is always delivered via stdin (never argv)
		const argv = adapter.buildInvocation(req, invocationOpts);

		const promptText = buildPromptText(req);
		const stdinPayload = adapter.encodeStdin(promptText);
		const childEnv: NodeJS.ProcessEnv = adapter.envAllow
			? Object.fromEntries(
					adapter.envAllow
						.map((k) => [k, (this.env ?? process.env)[k]])
						.filter(([, v]) => v !== undefined),
				)
			: {};
		if (mcpEntry) {
			childEnv.NAIA_MCP_ENTRY = mcpEntry;
		}
		const extraEnv = Object.keys(childEnv).length > 0 ? childEnv : undefined;

		const jsonlParser =
			adapter.id === "agy" && adapter.outputFormat === "jsonl"
				? createAgyJsonlLineParser(callbacks)
				: undefined;

		try {
			await this.spawnAndStream(resolvedBin, argv, stdinPayload, cwd, callbacks, signal, {
				extractSessionId: adapter.extractSessionId,
				onJsonlLine: jsonlParser ? (line, hasNewline) => jsonlParser.feedLine(line, hasNewline) : undefined,
				extraEnv,
			});
		} finally {
			if (tmpMcpConfigPath) {
				await fs.unlink(tmpMcpConfigPath).catch(() => {});
			}
		}
	}

	private async runSsh(
		req: ChatTurnRequest,
		callbacks: TurnCallbacks,
		signal: AbortSignal,
	): Promise<void> {
		if (!req.target || !validateSshTarget(req.target, this.sshAllow)) {
			callbacks.onError("invalid_ssh_target", "SSH target is not allowed");
			return;
		}

		// [H4] Hardened SSH flags; prompt delivered via stdin to prevent remote shell expansion
		const argv = [
			"-o",
			"BatchMode=yes",
			"-o",
			"ConnectTimeout=10",
			"-o",
			"StrictHostKeyChecking=yes",
			"-o",
			"IdentitiesOnly=yes",
			"-o",
			"ClearAllForwardings=yes",
			"-o",
			"PermitLocalCommand=no",
			"-T",
			"--",
			req.target,
			"cat",
		];

		const promptText = buildPromptText(req);
		await this.spawnAndStream(this.sshBin, argv, promptText, undefined, callbacks, signal);
	}

	private spawnAndStream(
		bin: string,
		argv: string[],
		stdinPayload: string,
		cwd: string | undefined,
		callbacks: TurnCallbacks,
		signal: AbortSignal,
		extra?: {
			extractSessionId?: (line: string) => string | null;
			onJsonlLine?: (line: string, hasNewline: boolean) => void;
			extraEnv?: NodeJS.ProcessEnv;
		},
	): Promise<void> {
		return new Promise<void>((resolve) => {
			if (signal.aborted) {
				callbacks.onError("aborted", "Turn aborted before start");
				resolve();
				return;
			}

			let finished = false;
			let totalBytes = 0;
			let exceededLimit = false;
			let stderrTail = "";
			let lineBuf = "";

			const finishOnce = (fn: () => void) => {
				if (finished) return;
				finished = true;
				fn();
				resolve();
			};

			const effectivePlatform = this.platform ?? process.platform;
			const invocation = buildSpawnInvocation(bin, argv, {
				platform: effectivePlatform,
				env: this.env,
			});
			const spawnFn = this.spawnImpl ?? spawn;
			const spawnEnv = extra?.extraEnv
				? { ...process.env, ...extra.extraEnv }
				: undefined;
			const child = spawnFn(invocation.command, invocation.args, {
				shell: false,
				detached: effectivePlatform !== "win32",
				windowsVerbatimArguments: invocation.windowsVerbatimArguments,
				cwd,
				...(spawnEnv ? { env: spawnEnv } : {}),
				stdio: ["pipe", "pipe", "pipe"],
			});

			callbacks.onStatus?.(
				"spawn",
				`CLI 프로세스 실행 (pid=${child.pid ?? "?"})`,
				`${invocation.command} ${invocation.args.slice(0, 4).join(" ")}`.trim(),
			);

			const onAbort = () => {
				killProcessGroup(child, this.killGraceMs);
			};
			signal.addEventListener("abort", onAbort, { once: true });

			child.stdout?.on("data", (chunk: Buffer) => {
				if (finished) return;
				totalBytes += chunk.length;
				if (totalBytes > this.maxOutputBytes) {
					exceededLimit = true;
					killProcessGroup(child, this.killGraceMs);
					finishOnce(() =>
						callbacks.onError(
							"output_limit_exceeded",
							`Turn output exceeded ${this.maxOutputBytes} byte limit`,
						),
					);
					return;
				}
				const text = chunk.toString("utf8");
				if (extra?.onJsonlLine) {
					lineBuf += text;
					const lines = lineBuf.split(/\r?\n/);
					lineBuf = lines.pop() ?? "";
					for (const line of lines) {
						if (extra.extractSessionId && callbacks.onSessionId) {
							const sid = extra.extractSessionId(line);
							if (sid) callbacks.onSessionId(sid);
						}
						extra.onJsonlLine(line, true);
					}
					return;
				}
				if (extra?.extractSessionId && callbacks.onSessionId) {
					lineBuf += text;
					const lines = lineBuf.split(/\r?\n/);
					lineBuf = lines.pop() ?? "";
					for (const line of lines) {
						const sid = extra.extractSessionId(line);
						if (sid) callbacks.onSessionId(sid);
					}
				}
				callbacks.onDelta(text);
			});

			child.stderr?.on("data", (chunk: Buffer) => {
				const text = chunk.toString("utf8");
				stderrTail = (stderrTail + text).slice(-2048);
				const trimmed = text.trim();
				if (trimmed.length > 0 && !finished) {
					callbacks.onStderr?.(trimmed.slice(0, 500));
				}
			});

			child.on("error", (err) => {
				signal.removeEventListener("abort", onAbort);
				finishOnce(() =>
					callbacks.onError("spawn_failed", `Failed to start process: ${err.message}`),
				);
			});

			child.on("close", (code) => {
				signal.removeEventListener("abort", onAbort);
				if (exceededLimit) {
					finishOnce(() => {});
					return;
				}
				if (signal.aborted) {
					const reason = String(signal.reason ?? "aborted");
					finishOnce(() =>
						callbacks.onError(
							reason === "turn_timeout" ? "turn_timeout" : "aborted",
							reason === "turn_timeout" ? "Turn timed out" : "Turn aborted",
						),
					);
					return;
				}
				if (code === 0) {
					if (lineBuf.length > 0) {
						if (extra?.extractSessionId && callbacks.onSessionId && lineBuf.trim().length > 0) {
							const sid = extra.extractSessionId(lineBuf);
							if (sid) callbacks.onSessionId(sid);
						}
						extra?.onJsonlLine?.(lineBuf, false);
						lineBuf = "";
					}
					callbacks.onStatus?.("exit", `CLI 종료 (code=0 · ${totalBytes}B)`);
					finishOnce(() => callbacks.onDone());
				} else {
					finishOnce(() =>
						callbacks.onError(
							"process_exited_nonzero",
							stderrTail.trim() || `Process exited with code ${String(code)}`,
						),
					);
				}
			});

			child.stdin?.on("error", () => {
				// ignore EPIPE if child exits before reading full stdin
			});
			try {
				child.stdin?.end(stdinPayload, "utf8");
			} catch {
				// ignore EPIPE if child exited early
			}
		});
	}

	private async runLocalOpenAi(
		req: ChatTurnRequest,
		callbacks: TurnCallbacks,
		signal: AbortSignal,
	): Promise<void> {
		const rawEndpoint = req.endpoint ?? "http://127.0.0.1:11434";
		const validated = await validateOpenAiEndpoint(rawEndpoint, {
			allowLanOpenAi: this.allowLanOpenAi,
			dnsLookup: this.dnsLookup,
		});
		if (!validated.ok) {
			callbacks.onError("ssrf_blocked", validated.reason);
			return;
		}

		const targetUrl = new URL("/v1/chat/completions", validated.url);
		const modelName = req.model ?? "default";
		callbacks.onStatus?.(
			"upstream_connect",
			`로컬 OpenAI 서버 요청 (${modelName})`,
			targetUrl.toString(),
		);
		const messages =
			Array.isArray(req.messages) && req.messages.length > 0
				? req.messages
				: [{ role: "user", content: buildPromptText(req) }];

		let res: Response;
		try {
			res = await this.fetchImpl(targetUrl.toString(), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					model: modelName,
					messages,
					stream: true,
				}),
				redirect: "manual",
				signal,
			});
		} catch (err) {
			if (signal.aborted) {
				callbacks.onError("aborted", "Turn aborted");
				return;
			}
			callbacks.onError(
				"upstream_error",
				err instanceof Error ? err.message : String(err),
			);
			return;
		}

		// [H5] Explicitly block HTTP redirects to prevent SSRF bypass
		if (res.status >= 300 && res.status < 400) {
			callbacks.onError("redirect_blocked", "HTTP redirects are blocked for local-openai");
			return;
		}

		if (!res.ok) {
			callbacks.onError("upstream_http_error", `Upstream returned HTTP ${res.status}`);
			return;
		}

		callbacks.onStatus?.(
			"upstream_connected",
			`로컬 LLM 스트림 시작 (HTTP ${res.status})`,
		);

		if (!res.body) {
			callbacks.onDone();
			return;
		}

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let totalBytes = 0;

		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				totalBytes += value.byteLength;
				if (totalBytes > this.maxOutputBytes) {
					await reader.cancel();
					callbacks.onError(
						"output_limit_exceeded",
						`Turn output exceeded ${this.maxOutputBytes} byte limit`,
					);
					return;
				}
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split(/\r?\n/);
				buffer = lines.pop() ?? "";

				for (const line of lines) {
					const trimmed = line.trim();
					if (!trimmed.startsWith("data:")) continue;
					const dataStr = trimmed.slice(5).trim();
					if (dataStr === "[DONE]") {
						callbacks.onDone();
						return;
					}
					try {
						const parsed = JSON.parse(dataStr) as {
							choices?: Array<{ delta?: { content?: unknown } }>;
						};
						const content = parsed.choices?.[0]?.delta?.content;
						if (typeof content === "string" && content.length > 0) {
							callbacks.onDelta(content);
						}
					} catch {
						// ignore non-JSON SSE comments/heartbeats
					}
				}
			}
			callbacks.onDone();
		} catch (err) {
			if (signal.aborted) {
				callbacks.onError("aborted", "Turn aborted");
				return;
			}
			callbacks.onError(
				"stream_read_error",
				err instanceof Error ? err.message : String(err),
			);
		}
	}
}

export interface AdapterModelOption {
	id: string;
	label: string;
}

export interface ListAdapterModelsOptions {
	adapter: AdapterId;
	endpoint?: string;
	allowLanOpenAi?: boolean;
	resolveCliBin?: (adapter: CliAdapterId) => string | null;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function parseAgyModelsOutput(raw: string): AdapterModelOption[] {
	const cleaned = raw.replace(ANSI_ESCAPE_RE, "");
	const result: AdapterModelOption[] = [];
	const seen = new Set<string>();
	for (const rawLine of cleaned.split(/\r?\n/)) {
		const segments = rawLine.split("\r");
		const line = (segments[segments.length - 1] ?? "").trim();
		if (!line || line.startsWith("Fetching ")) continue;
		const match = /^([a-zA-Z0-9._:/-]+)(?:\t+|\s{2,})(.+)$/.exec(line);
		if (!match) continue;
		const id = match[1].trim();
		const label = match[2].trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		result.push({ id, label });
	}
	return result;
}

export async function listAdapterModels(
	opts: ListAdapterModelsOptions,
): Promise<{ models: AdapterModelOption[]; source: "live" | "fallback" }> {
	const timeoutMs = opts.timeoutMs ?? 6000;
	if (opts.adapter === "agy") {
		const bin = opts.resolveCliBin
			? opts.resolveCliBin("agy")
			: await findExecutableInPath("agy");
		if (bin) {
			try {
				const invocation = buildSpawnInvocation(bin, ["models"]);
				const stdout = await new Promise<string>((resolve) => {
					let out = "";
					const child = spawn(invocation.command, invocation.args, {
						shell: false,
						windowsVerbatimArguments: invocation.windowsVerbatimArguments,
						stdio: ["ignore", "pipe", "ignore"],
					});
					const timer = setTimeout(() => {
						killProcessGroup(child, 500);
						resolve(out);
					}, timeoutMs);
					child.stdout?.on("data", (chunk: Buffer) => {
						out += chunk.toString("utf8");
					});
					child.on("error", () => {
						clearTimeout(timer);
						resolve(out);
					});
					child.on("close", () => {
						clearTimeout(timer);
						resolve(out);
					});
				});
				const parsed = parseAgyModelsOutput(stdout);
				if (parsed.length > 0) {
					return { models: parsed, source: "live" };
				}
			} catch {
				// fall through to fallback
			}
		}
		return {
			source: "fallback",
			models: [
				{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
				{ id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
				{ id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
				{ id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
				{ id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
				{ id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
				{ id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
				{ id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
				{ id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
				{ id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
			],
		};
	}

	if (opts.adapter === "local-openai") {
		const rawEndpoint = (opts.endpoint ?? "http://127.0.0.1:11434").trim();
		const validated = await validateOpenAiEndpoint(rawEndpoint, {
			allowLanOpenAi: opts.allowLanOpenAi,
		});
		if (validated.ok) {
			try {
				const targetUrl = new URL("/v1/models", validated.url);
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), timeoutMs);
				const fetchFn = opts.fetchImpl ?? fetch;
				try {
					const res = await fetchFn(targetUrl.toString(), {
						method: "GET",
						redirect: "manual",
						signal: controller.signal,
					});
					if (res.ok) {
						const body = (await res.json()) as {
							data?: Array<{ id?: unknown }>;
						};
						const models = (body.data ?? [])
							.map((item) => (typeof item.id === "string" ? item.id.trim() : ""))
							.filter((id) => id.length > 0)
							.map((id) => ({ id, label: id }));
						if (models.length > 0) {
							return { models, source: "live" };
						}
					}
				} finally {
					clearTimeout(timer);
				}
			} catch {
				// fall through
			}
		}
		return {
			source: "fallback",
			models: [
				{ id: "Qwen4-35B-A3B-Heretic-Q4_K_M", label: "Qwen4 35B A3B" },
				{ id: "Inkling-2-Mini-Uncensored", label: "Inkling 2 Mini" },
				{ id: "llama3.3", label: "Llama 3.3" },
				{ id: "gemma3", label: "Gemma 3" },
			],
		};
	}

	if (opts.adapter === "claude") {
		try {
			const catalogDir = path.join(os.homedir(), ".claude", "cache", "model-catalog");
			const files = await fs.readdir(catalogDir);
			const ccFiles = files.filter((f) => f.endsWith("-cc.json"));
			let latestFile: string | null = null;
			let latestMtime = -1;
			for (const file of ccFiles) {
				const full = path.join(catalogDir, file);
				const st = await fs.stat(full);
				if (st.mtimeMs > latestMtime) {
					latestMtime = st.mtimeMs;
					latestFile = full;
				}
			}
			if (latestFile) {
				const raw = await fs.readFile(latestFile, "utf8");
				const parsed = JSON.parse(raw) as {
					catalog?: {
						config?: {
							models?: Array<{
								id?: unknown;
								name?: unknown;
								section?: unknown;
							}>;
						};
					};
				};
				const mainModels = (parsed.catalog?.config?.models ?? [])
					.filter(
						(m) =>
							typeof m?.id === "string" &&
							m.id.trim().length > 0 &&
							(m.section === "main" || m.section === undefined),
					)
					.map((m) => ({
						id: String(m.id).trim(),
						label:
							typeof m.name === "string" && m.name.trim()
								? `Claude ${m.name.trim()}`
								: String(m.id).trim(),
					}));
				if (mainModels.length > 0) {
					return { source: "live", models: mainModels };
				}
			}
		} catch {
			// fall through to fallback
		}
		return {
			source: "fallback",
			models: [
				{ id: "claude-opus-5-5", label: "Claude Opus 5.5" },
				{ id: "claude-fable-5-2", label: "Claude Fable 5.2" },
				{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
				{ id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
			],
		};
	}

	if (opts.adapter === "codex") {
		try {
			const cachePath = path.join(os.homedir(), ".codex", "models_cache.json");
			const raw = await fs.readFile(cachePath, "utf8");
			const parsed = JSON.parse(raw) as {
				models?: Array<{
					slug?: unknown;
					display_name?: unknown;
					visibility?: unknown;
				}>;
			};
			const listedModels = (parsed.models ?? [])
				.filter(
					(m) =>
						typeof m?.slug === "string" &&
						m.slug.trim().length > 0 &&
						(m.visibility === "list" || m.visibility === undefined),
				)
				.map((m) => ({
					id: String(m.slug).trim(),
					label:
						typeof m.display_name === "string" && m.display_name.trim()
							? m.display_name.trim()
							: String(m.slug).trim(),
				}));
			if (listedModels.length > 0) {
				return { source: "live", models: listedModels };
			}
		} catch {
			// fall through to fallback
		}
		return {
			source: "fallback",
			models: [
				{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
				{ id: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
				{ id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
				{ id: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
				{ id: "gpt-6-astra", label: "GPT-6-Astra" },
				{ id: "gpt-6-sol", label: "GPT-6-Sol" },
				{ id: "gpt-6-luna", label: "GPT-6-Luna" },
			],
		};
	}

	return { source: "fallback", models: [] };
}
