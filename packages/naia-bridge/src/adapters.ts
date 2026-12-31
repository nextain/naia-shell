import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	SHELL_TOOLS_PROTOCOL_VERSION,
	type ShellToolDiscoveryResponse,
	type ShellToolInvokeRequest,
	type ShellToolResultEnvelope,
	type TurnTokenCapability,
} from "./shell-tools-contract.js";
import {
	CliAdapterRegistry,
	type CliInvocationOptions,
	createBuiltinCliPresets,
} from "./adapter-registry.js";
import {
	normalizeReasoningEffort,
	type ReasoningEffort,
} from "./master-state-contract.js";
import type { BridgeApprovalCoordinator } from "./approval.js";
import { redactSecretString } from "./audit-log.js";
import { isLlamaCppEndpoint } from "./local-llm.js";
import {
	AGY_FALLBACK_MODELS,
	CLAUDE_FALLBACK_MODELS,
	CODEX_FALLBACK_MODELS,
	GROK_FALLBACK_MODELS,
	LOCAL_OPENAI_FALLBACK_MODELS,
	MUSE_FALLBACK_MODELS,
	resolveEffectiveLocalModel,
} from "./model-defaults.js";
import {
	ReasoningStreamState,
	stripReasoningFromCompletionPayload,
} from "./reasoning-strip.js";
import {
	buildClaudePermissionHelperCommand,
	buildClaudePermissionSettings,
	type ClaudeApprovalEventPayload,
} from "./claude-permission.js";
import {
	type DnsLookupFn,
	validateModelName,
	validateOpenAiEndpoint,
	validateSshTarget,
	validateWorkspaceCwd,
} from "./security.js";

export type BuiltinCliAdapterId = "agy" | "claude" | "codex" | "grok" | "muse" | "opencode";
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
	defaultModel?: string;
	models?: string[];
	supportedEfforts?: ReasoningEffort[];
	candidates?: LocalOpenAiCandidate[];
}

export interface ChatMessage {
	role: string;
	content: string;
}

export interface ShellToolBridge {
	getCatalog: () => ShellToolDiscoveryResponse | null;
	invoke: (
		req: ShellToolInvokeRequest,
		signal: AbortSignal,
	) => Promise<ShellToolResultEnvelope>;
}

export interface ChatTurnRequest {
	requestId: string;
	adapter: AdapterId;
	prompt?: string;
	messages?: ChatMessage[];
	model?: string;
	target?: string;
	endpoint?: string;
	provider?: string;
	reasoning_effort?: string;
	cwd?: string;
	sessionId?: string;
	autoApprove?: boolean;
	hasShellTools?: boolean;
	shellToolBridge?: ShellToolBridge;
}

export interface TurnCallbacks {
	onDelta: (text: string) => void;
	onDone: () => void;
	onError: (code: string, message: string) => void;
	onStatus?: (stage: string, summary: string, detail?: string) => void;
	onStderr?: (text: string) => void;
	onSessionId?: (sessionId: string) => void;
	/**
	 * Claude permission-prompt bridge (alpha-bridge-cli-approval-1211): fired
	 * when the per-turn PreToolUse helper asks for a decision. The server
	 * turns this into an SSE `approval_request` chunk for the shell card.
	 */
	onApprovalRequest?: (payload: ClaudeApprovalEventPayload) => void;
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
	getDefaultModel?: () => string | undefined;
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
	mcpSkillDirs?: string[];
	/**
	 * Claude permission-prompt bridge (alpha-bridge-cli-approval-1211).
	 * allowExec gates Write/Edit/Bash delegation; allowBrowser gates
	 * WebFetch/WebSearch. When off, the hook helper denies immediately with
	 * Korean guidance (no card, no bypass flags ever).
	 */
	allowExec?: boolean;
	allowBrowser?: boolean;
	/** Visible-browser CDP endpoint relayed to CLI children (item 3). */
	browserCdpUrl?: string;
	approvalCoordinator?: BridgeApprovalCoordinator;
	claudePermissionHelperPath?: string;
	permissionHookTimeoutMs?: number;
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

const BLOCKED_SKILL_PATH_SEGMENTS = new Set(["data-private", ".ssh", "keys"]);

function hasBlockedSkillPathSegment(targetPath: string): boolean {
	const normalized = targetPath.replaceAll("\\", "/");
	const segments = normalized.split("/").filter(Boolean);
	return segments.some((seg) => BLOCKED_SKILL_PATH_SEGMENTS.has(seg.toLowerCase()));
}

function isContainedInWorkspaceRoot(candReal: string, wsReal: string): boolean {
	const prefix = wsReal.endsWith(path.sep) ? wsReal : `${wsReal}${path.sep}`;
	return candReal === wsReal || candReal.startsWith(prefix);
}

/**
 * Discovers containment-verified `<workspace>/.agents/skills` directories across
 * `workspaceAllow` and validates any explicit `extraSkillDirs`, rejecting symlink
 * escapes outside `workspaceAllow` and blocked path segments (`data-private`, `.ssh`, `keys`).
 */
export async function resolveWorkspaceSkillDirs(
	workspaceAllow: string[],
	extraSkillDirs?: string[],
): Promise<string[]> {
	const resolved: string[] = [];
	const seen = new Set<string>();

	for (const ws of workspaceAllow) {
		if (typeof ws !== "string" || ws.trim().length === 0) continue;
		let wsReal: string;
		try {
			wsReal = await fs.realpath(ws);
		} catch {
			continue;
		}
		const candidate = path.join(wsReal, ".agents", "skills");
		try {
			const lstat = await fs.lstat(candidate);
			const stat = lstat.isSymbolicLink() ? await fs.stat(candidate) : lstat;
			if (!stat.isDirectory()) continue;
			const candReal = await fs.realpath(candidate);
			if (!isContainedInWorkspaceRoot(candReal, wsReal)) continue;
			if (hasBlockedSkillPathSegment(candidate) || hasBlockedSkillPathSegment(candReal)) {
				continue;
			}
			if (!seen.has(candReal)) {
				seen.add(candReal);
				resolved.push(candReal);
			}
		} catch {
			// missing or unreadable .agents/skills — skip
		}
	}

	if (Array.isArray(extraSkillDirs)) {
		for (const extra of extraSkillDirs) {
			if (typeof extra !== "string" || extra.trim().length === 0) continue;
			if (hasBlockedSkillPathSegment(extra)) continue;
			try {
				const candReal = await fs.realpath(extra);
				const stat = await fs.stat(candReal);
				if (!stat.isDirectory()) continue;
				if (hasBlockedSkillPathSegment(candReal)) continue;
				if (!seen.has(candReal)) {
					seen.add(candReal);
					resolved.push(candReal);
				}
			} catch {
				// missing or unreadable extra skill dir — skip
			}
		}
	}

	return resolved;
}

const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export function validateSessionId(raw: string): boolean {
	if (typeof raw !== "string") return false;
	if (raw === "." || raw === "..") return false;
	return !raw.startsWith("-") && SESSION_ID_RE.test(raw);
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
	req: Pick<ChatTurnRequest, "model" | "sessionId" | "autoApprove" | "reasoning_effort"> & {
		reasoningEffort?: ReasoningEffort;
	},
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
// Grace after a claude `result` frame before a lingering child is reaped:
// the result frame already ends the turn, so a child that outlives it only
// blocks the next request.
const RESULT_LINGER_GRACE_MS = 10_000; // 10 seconds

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
		{
			id: "local-openai",
			label: "Local OpenAI",
			kind: "openai",
			available: true,
			defaultModel: LOCAL_OPENAI_FALLBACK_MODELS[0]?.id,
			models: LOCAL_OPENAI_FALLBACK_MODELS.map((m) => m.id),
			supportedEfforts: ["low", "medium", "high"],
			candidates,
		},
		{
			id: "ssh",
			label: "SSH",
			kind: "ssh",
			available: hasSsh && (options?.sshAllow?.length ?? 0) > 0,
		},
	];
}

/**
 * Injects a concise, factual runtime model identity note into local-openai
 * system messages (without exposing filesystem paths or secrets) so local
 * models accurately identify themselves when asked "what model are you?".
 */
export function injectLocalOpenAiModelIdentity(
	messages: ChatMessage[],
	modelName: string,
): ChatMessage[] {
	const trimmed = modelName.trim();
	if (!trimmed || trimmed === "default") return messages;
	const safeModel = sanitizeTelemetryText(trimmed, 128);
	if (!safeModel) return messages;
	const runtimeNote = `[Runtime Info] You are currently running as local model "${safeModel}" via local-openai.`;
	const alreadyPresent = messages.some(
		(m) =>
			m.role === "system" &&
			typeof m.content === "string" &&
			(m.content.includes("[Runtime Info]") ||
				m.content.includes(`"${safeModel}" via local-openai`)),
	);
	if (alreadyPresent) return messages;
	if (messages.length > 0 && messages[0].role === "system") {
		let insertAt = 1;
		while (insertAt < messages.length && messages[insertAt].role === "system") {
			insertAt += 1;
		}
		return [
			...messages.slice(0, insertAt),
			{ role: "system", content: runtimeNote },
			...messages.slice(insertAt),
		];
	}
	return [{ role: "system", content: runtimeNote }, ...messages];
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

const ANSI_ESCAPE_RE =
	/(?:\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~])|\x9b[0-?]*[ -/]*[@-~])/g;
const URL_USERINFO_RE =
	/(?<![a-zA-Z0-9+.-])([a-zA-Z][a-zA-Z0-9+.-]{0,31}:\/\/)[^/\s?#,"'<>]+@/g;
const TELEMETRY_CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]+/g;
const MAX_LINE_BUFFER_CHARS = 512 * 1024;
const MAX_STDERR_LINE_BUF_CHARS = 4096;

const CLI_AUTH_FAILURE_RES: RegExp[] = [
	/\b401\b[^\n]{0,40}\bunauthori[sz]ed\b/i,
	/\bunauthori[sz]ed\b[^\n]{0,40}\b401\b/i,
	/\bauthentication[_ ](?:error|failed)\b/i,
	/\bfailed to authenticat\w*\b/i,
	/\boauth\b[^\n]{0,40}\bexpired\b/i,
	/\binvalid\b[^\n]{0,10}\b(?:api[ -]?key|x-api-key|authentication|credentials?)\b/i,
	/\bnot (?:logged|signed) in\b/i,
	/\bplease (?:run|re-?run|log ?in|sign in)\b[^\n]{0,30}(?:\/login\b|\b(?:claude|codex|gemini)\s+\/?login\b)/i,
	/\b(?:oauth|access|refresh|auth(?:entication)?|api[ -]?key|session|credentials?)\b[^\n]{0,40}\btoken\b[^\n]{0,40}\b(?:expired|invalid|revoked)\b/i,
	/\b(?:login|credentials?)\b[^\n]{0,20}\b(?:expired|required)\b/i,
	/(?:run|use)\b[^\n]{0,20}(?:\/login\b|\b(?:claude|codex|gemini)\s+\/?login\b)[^\n]{0,30}\bauthenticat/i,
	/로그인[^\n]{0,20}만료/,
];

/** True when CLI stderr/JSONL text indicates an expired, missing or rejected login. */
export function classifyCliAuthFailure(text: string): boolean {
	if (typeof text !== "string" || text.length === 0) return false;
	return CLI_AUTH_FAILURE_RES.some((re) => re.test(text));
}

const MAX_STDOUT_TAIL_CHARS = 8192;
const MAX_STDOUT_ERROR_SCAN_LINES = 30;

/**
 * Extract a short summary from structured CLI stdout JSONL error frames
 * (e.g. claude `{"type":"result","is_error":true,...}`). Raw stdout prose is
 * never returned: only frames shaped like a CLI protocol error qualify, so
 * model output mentioning tokens or logins cannot trigger auth guidance.
 */
export function extractCliStdoutErrorFrame(text: string): string | null {
	if (typeof text !== "string" || text.length === 0) return null;
	const lines = text.split("\n").slice(-MAX_STDOUT_ERROR_SCAN_LINES);
	for (let i = lines.length - 1; i >= 0; i--) {
		const trimmed = lines[i].trim();
		if (trimmed.length === 0 || !trimmed.startsWith("{")) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!isPlainObject(parsed)) continue;
		const frameType =
			typeof parsed["type"] === "string" ? (parsed["type"] as string) : "";
		const isErrorFlag = parsed["is_error"] === true;
		const errVal = parsed["error"];
		const hasErrorField =
			(errVal !== undefined && errVal !== null && errVal !== false && errVal !== "") ||
			frameType === "error";
		if (!isErrorFlag && !hasErrorField) continue;
		for (const key of ["result", "message", "error", "text"] as const) {
			const msg = extractErrorMessage(parsed[key]);
			if (msg) return sanitizeTelemetryText(msg, 300);
		}
		const message = parsed["message"];
		if (isPlainObject(message)) {
			const content = message["content"];
			if (typeof content === "string" && content.trim().length > 0) {
				return sanitizeTelemetryText(content.trim(), 300);
			}
			if (Array.isArray(content)) {
				for (const part of content) {
					if (
						isPlainObject(part) &&
						typeof part["text"] === "string" &&
						(part["text"] as string).trim().length > 0
					) {
						return sanitizeTelemetryText((part["text"] as string).trim(), 300);
					}
				}
			}
		}
	}
	return null;
}

/** Ko/en guidance for an auth failure. Never includes raw CLI output (may carry secrets). */
export function buildAuthRequiredMessage(label: string, command: string): string {
	return `${label} 로그인이 만료됐습니다. 터미널에서 \`${command} login\` 을 다시 해 주세요. / ${label} login expired or missing. Run \`${command} login\` in a terminal.`;
}

export function sanitizeTelemetryText(input: string, maxLen?: number): string {
	const bound = Math.max((maxLen ?? 0) * 4, 4096);
	const bounded = input.length > bound ? input.slice(0, bound) : input;
	const cleaned = redactSecretString(
		bounded.replace(ANSI_ESCAPE_RE, "").replace(URL_USERINFO_RE, "$1[REDACTED]@"),
	)
		.replace(TELEMETRY_CONTROL_CHAR_RE, " ")
		.trim();
	if (maxLen !== undefined && cleaned.length > maxLen) {
		return `${cleaned.slice(0, maxLen)}…`;
	}
	return cleaned;
}

function extractErrorMessage(errVal: unknown): string {
	if (typeof errVal === "string" && errVal.trim().length > 0) {
		return errVal.trim();
	}
	if (isPlainObject(errVal)) {
		if (typeof errVal.message === "string" && errVal.message.trim().length > 0) {
			return errVal.message.trim();
		}
		if (typeof errVal.error === "string" && errVal.error.trim().length > 0) {
			return errVal.error.trim();
		}
	}
	return "";
}

/**
 * Protocol error signal on a claude `assistant` frame, if any. Returns the
 * short error detail, `""` when the frame is flagged but carries no usable
 * detail, or `null` for an ordinary answer frame. Gated only on protocol
 * flags (`error` field, `is_error` / `is_api_error_message`) — never on the
 * message wording, so model prose mentioning logins or tokens is unaffected.
 */
export function extractClaudeAssistantError(frame: Record<string, unknown>): string | null {
	const isErrorFlag = frame["is_error"] === true || frame["is_api_error_message"] === true;
	const errVal = frame["error"];
	const hasErrorField =
		errVal !== undefined && errVal !== null && errVal !== false && errVal !== "";
	if (!isErrorFlag && !hasErrorField) return null;
	return extractErrorMessage(errVal);
}

function summarizeAgyToolDetail(toolInfo: Record<string, unknown> | null): string | undefined {
	if (!toolInfo) return undefined;
	const params = isPlainObject(toolInfo.parameters) ? toolInfo.parameters : null;
	if (!params) return undefined;
	for (const key of ["CommandLine", "Path", "TargetFile", "Query", "Url", "SearchPath"]) {
		const val = params[key];
		if (typeof val === "string" && val.trim().length > 0) {
			const cleaned = sanitizeTelemetryText(val, 140);
			if (cleaned.length > 0) {
				return cleaned;
			}
		}
	}
	return undefined;
}

export interface JsonlLineParser {
	feedLine: (line: string, hasNewline: boolean) => void;
	getError?: () => string | null;
}

function createAssistantOnlyJsonlParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus">,
	extract: (frame: Record<string, unknown>) => string[],
): JsonlLineParser {
	return {
		feedLine(line: string, _hasNewline: boolean): void {
			const trimmed = line.trim();
			if (!trimmed) return;
			if (!trimmed.startsWith("{")) {
				callbacks.onStatus?.("parse_warning", "CLI 비-JSON 출력 무시");
				return;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(trimmed);
			} catch {
				callbacks.onStatus?.("parse_warning", "불완전한 CLI JSON 출력 무시");
				return;
			}
			if (!isPlainObject(parsed)) return;
			for (const text of extract(parsed)) {
				if (text) callbacks.onDelta(text);
			}
		},
	};
}

export function createCodexJsonlLineParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus">,
): JsonlLineParser {
	const seenItemIds = new Set<string>();
	let lastIdlessEmittedText: string | null = null;
	return createAssistantOnlyJsonlParser(callbacks, (frame) => {
		if (
			frame.type !== "item.completed" ||
			!isPlainObject(frame.item) ||
			frame.item.type !== "agent_message"
		) {
			lastIdlessEmittedText = null;
			return [];
		}
		const item = frame.item;
		if (typeof item.text !== "string") return [];
		const itemId =
			typeof item.id === "string" && item.id.trim().length > 0
				? item.id.trim()
				: null;
		if (itemId !== null) {
			if (seenItemIds.has(itemId)) return [];
			seenItemIds.add(itemId);
			lastIdlessEmittedText = null;
			return [item.text];
		}
		const trimmed = item.text.trim();
		if (
			lastIdlessEmittedText !== null &&
			trimmed.length > 0 &&
			trimmed === lastIdlessEmittedText.trim()
		) {
			return [];
		}
		lastIdlessEmittedText = item.text;
		return [item.text];
	});
}

export function createOpencodeJsonlLineParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus">,
): JsonlLineParser {
	let streamedDeltaText = "";
	return createAssistantOnlyJsonlParser(callbacks, (frame) => {
		const type = typeof frame.type === "string" ? frame.type : "";
		if (type === "text-delta" || type === "text.delta") {
			const delta = typeof frame.delta === "string" ? frame.delta : frame.text;
			if (typeof delta === "string") {
				streamedDeltaText += delta;
				return [delta];
			}
			return [];
		}
		if (type !== "text") {
			streamedDeltaText = "";
			return [];
		}
		const previousDeltaText = streamedDeltaText;
		streamedDeltaText = "";
		const text =
			isPlainObject(frame.part) &&
			frame.part.type === "text" &&
			typeof frame.part.text === "string"
				? frame.part.text
				: typeof frame.text === "string"
					? frame.text
					: null;
		if (text === null) return [];
		if (
			previousDeltaText.length > 0 &&
			text.trim().length > 0 &&
			text.trim() === previousDeltaText.trim()
		) {
			return [];
		}
		return [text];
	});
}

/** Parse one JSONL line; reports a parse warning and returns null when unusable. */
function parseJsonlFrame(
	line: string,
	callbacks: Pick<TurnCallbacks, "onStatus">,
): Record<string, unknown> | null {
	const trimmed = line.trim();
	if (!trimmed) return null;
	if (!trimmed.startsWith("{")) {
		callbacks.onStatus?.("parse_warning", "CLI 비-JSON 출력 무시");
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		callbacks.onStatus?.("parse_warning", "불완전한 CLI JSON 출력 무시");
		return null;
	}
	return isPlainObject(parsed) ? parsed : null;
}

/**
 * `muse exec --json` records: `{ payload_type, payload: { kind, text, ... } }`.
 * Answer text streams as `run.output.delta`; the `run.terminal.completed`
 * record repeats the whole answer, so it is emitted only when no delta was.
 * Any other terminal state is a protocol error.
 */
export function createMuseJsonlLineParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus">,
): JsonlLineParser {
	let emittedDelta = false;
	let lastProtocolError: string | null = null;
	return {
		feedLine(line: string, _hasNewline: boolean): void {
			const frame = parseJsonlFrame(line, callbacks);
			if (!frame || !isPlainObject(frame.payload)) return;
			const payload = frame.payload;
			const payloadType = typeof frame.payload_type === "string" ? frame.payload_type : "";
			const kind = typeof payload.kind === "string" ? payload.kind : "";

			if (payloadType === "run.output.delta" || kind === "run_output_delta") {
				if (typeof payload.text === "string" && payload.text.length > 0) {
					emittedDelta = true;
					callbacks.onDelta(payload.text);
				}
				return;
			}

			if (payloadType.startsWith("run.terminal.") || kind === "run_terminal") {
				const terminal =
					typeof payload.terminal === "string" && payload.terminal
						? payload.terminal
						: payloadType.startsWith("run.terminal.")
							? payloadType.slice("run.terminal.".length)
							: "";
				if (terminal === "completed") {
					if (!emittedDelta && typeof payload.text === "string" && payload.text.length > 0) {
						emittedDelta = true;
						callbacks.onDelta(payload.text);
					}
					return;
				}
				const reason =
					typeof payload.reason === "string" ? sanitizeTelemetryText(payload.reason, 300) : "";
				lastProtocolError =
					reason || `Muse run ended: ${sanitizeTelemetryText(terminal || "unknown", 60)}`;
				return;
			}

			if (payloadType === "task.lifecycle.proposed" && isPlainObject(payload.event)) {
				const taskKind =
					typeof payload.event.task_kind === "string" ? payload.event.task_kind : "";
				if (taskKind.startsWith("tool.")) {
					const name = sanitizeTelemetryText(taskKind.slice("tool.".length), 60) || "tool";
					callbacks.onStatus?.("tool", `도구 실행: ${name}`);
				}
				return;
			}

			if (payloadType === "tool.result" || kind === "tool_result") {
				const facts = isPlainObject(payload.correlation_facts) ? payload.correlation_facts : {};
				const name =
					typeof facts.tool_name === "string" ? sanitizeTelemetryText(facts.tool_name, 60) : "";
				callbacks.onStatus?.("tool_done", name ? `도구 완료: ${name}` : "도구 결과");
			}
		},
		getError: () => lastProtocolError,
	};
}

const GROK_DELTA_FRAME_TYPES = new Set([
	"text",
	"text_delta",
	"text-delta",
	"delta",
	"content",
	"content_delta",
]);

function firstString(...values: unknown[]): string {
	for (const value of values) {
		if (typeof value === "string" && value.length > 0) return value;
	}
	return "";
}

/** Text of a `message.content` value: a plain string or `[{ type: "text", text }]` parts. */
function extractMessageContentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let out = "";
	for (const part of content) {
		if (
			isPlainObject(part) &&
			(part.type === undefined || part.type === "text") &&
			typeof part.text === "string"
		) {
			out += part.text;
		}
	}
	return out;
}

/**
 * Grok Build `--output-format streaming-json` events: `{ type: "text", data }`
 * deltas, `thought`, `tool_call`, `end` and `error { message }`. Whole-message
 * frames (`message.content`) and final `result` text are emitted only when the
 * same text has not already streamed as deltas.
 */
export function createGrokJsonlLineParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus">,
): JsonlLineParser {
	let sawDelta = false;
	let emittedAny = false;
	let emittedThinkingStatus = false;
	let lastProtocolError: string | null = null;
	return {
		feedLine(line: string, _hasNewline: boolean): void {
			const frame = parseJsonlFrame(line, callbacks);
			if (!frame) return;
			const type = typeof frame.type === "string" ? frame.type : "";

			if (type === "error") {
				const detail =
					extractErrorMessage(frame.message) ||
					extractErrorMessage(frame.error) ||
					extractErrorMessage(frame.data);
				lastProtocolError = sanitizeTelemetryText(detail, 300) || "Grok CLI error";
				return;
			}

			if (type === "thought" || type === "thinking") {
				if (!emittedThinkingStatus) {
					emittedThinkingStatus = true;
					callbacks.onStatus?.("thinking", "생각 중...");
				}
				return;
			}

			if (type === "tool_call") {
				const name = sanitizeTelemetryText(firstString(frame.toolName, frame.title), 60) || "tool";
				callbacks.onStatus?.("tool", `도구 실행: ${name}`);
				return;
			}

			if (GROK_DELTA_FRAME_TYPES.has(type) || (!type && typeof frame.delta === "string")) {
				const text = firstString(frame.data, frame.delta, frame.text, frame.content);
				if (text) {
					sawDelta = true;
					emittedAny = true;
					callbacks.onDelta(text);
				}
				return;
			}

			if (type === "assistant" || type === "message") {
				if (sawDelta) return;
				if (isPlainObject(frame.message)) {
					const role = frame.message.role;
					if (role !== undefined && role !== "assistant") return;
				}
				const text = isPlainObject(frame.message)
					? extractMessageContentText(frame.message.content)
					: extractMessageContentText(frame.content);
				if (text) {
					emittedAny = true;
					callbacks.onDelta(text);
				}
				return;
			}

			if (type === "result" || type === "end") {
				if (frame.is_error === true) {
					const detail = extractErrorMessage(frame.error) || firstString(frame.result);
					lastProtocolError = sanitizeTelemetryText(detail, 300) || "Grok CLI error";
					return;
				}
				if (emittedAny) return;
				const text =
					firstString(frame.result, frame.text) ||
					(isPlainObject(frame.message) ? extractMessageContentText(frame.message.content) : "");
				if (text) {
					emittedAny = true;
					callbacks.onDelta(text);
				}
			}
		},
		getError: () => lastProtocolError,
	};
}

export function createAgyJsonlLineParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus"> & {
		onProtocolError?: (message: string) => void;
	},
): JsonlLineParser {
	let emittedAssistantText = false;
	let accumulatedStepText = "";
	let emittedThinkingStatus = false;
	let lastProtocolError: string | null = null;

	return {
		getError(): string | null {
			return lastProtocolError;
		},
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
				callbacks.onStatus?.("parse_warning", "불완전한 CLI JSON 출력 무시");
				return;
			}

			if (!isPlainObject(parsed) || typeof parsed.event !== "string") {
				callbacks.onDelta(hasNewline ? `${line}\n` : line);
				return;
			}

			const eventName = parsed.event;
			if (eventName === "init") {
				emittedThinkingStatus = false;
				accumulatedStepText = "";
				const initObj = isPlainObject(parsed.init) ? parsed.init : null;
				const cwd =
					typeof initObj?.cwd === "string" && initObj.cwd.trim().length > 0
						? sanitizeTelemetryText(initObj.cwd, 200) || undefined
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

				const rawStepType =
					typeof step.step_type === "string" && step.step_type.trim().length > 0
						? step.step_type
						: typeof step.type === "string"
							? step.type
							: "";
				const stepType = rawStepType.trim().toLowerCase();

				if (stepType === "thought" || stepType === "thinking" || stepType === "reasoning") {
					accumulatedStepText = "";
					if (
						!emittedThinkingStatus &&
						typeof step.text_delta === "string" &&
						step.text_delta.trim().length > 0
					) {
						emittedThinkingStatus = true;
						callbacks.onStatus?.("thinking", "생각 중...");
					}
					return;
				}

				if (stepType === "user_input") {
					return;
				}

				if (stepType === "tool") {
					emittedThinkingStatus = false;
					accumulatedStepText = "";
					const toolInfo = isPlainObject(step.tool_info) ? step.tool_info : null;
					const rawToolName =
						typeof step.tool_name === "string" && step.tool_name.trim().length > 0
							? step.tool_name
							: typeof toolInfo?.name === "string" && toolInfo.name.trim().length > 0
								? toolInfo.name
								: "tool";
					const toolName = sanitizeTelemetryText(rawToolName, 80) || "tool";
					const detail = summarizeAgyToolDetail(toolInfo);
					const state =
						typeof step.state === "string"
							? sanitizeTelemetryText(step.state, 40).toUpperCase()
							: "";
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
					return;
				}

				if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
					emittedThinkingStatus = false;
					const stepState =
						typeof step.state === "string" ? step.state.trim().toUpperCase() : "";
					const isTerminalStep =
						stepState === "DONE" ||
						stepState === "COMPLETED" ||
						step.is_final === true;
					if (isTerminalStep && accumulatedStepText.length > 0) {
						if (
							step.text_delta === accumulatedStepText ||
							step.text_delta.trim() === accumulatedStepText.trim()
						) {
							accumulatedStepText = "";
							return;
						}
						if (step.text_delta.startsWith(accumulatedStepText)) {
							const suffix = step.text_delta.slice(accumulatedStepText.length);
							if (suffix.length > 0) {
								emittedAssistantText = true;
								callbacks.onDelta(suffix);
							}
							accumulatedStepText = "";
							return;
						}
					}
					emittedAssistantText = true;
					if (isTerminalStep) {
						accumulatedStepText = "";
					} else {
						accumulatedStepText += step.text_delta;
					}
					callbacks.onDelta(step.text_delta);
					return;
				}
				return;
			}

			if (eventName === "result") {
				emittedThinkingStatus = false;
				accumulatedStepText = "";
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
				const status =
					typeof resObj.status === "string" && resObj.status.trim().length > 0
						? resObj.status.trim()
						: typeof parsed.status === "string"
							? parsed.status.trim()
							: "";
				const hasStatusError = status.length > 0 && status.toUpperCase() !== "SUCCESS";
				const hasErrorFlag = resObj.is_error === true || parsed.is_error === true;
				const hasResErrorField =
					resObj.error !== undefined &&
					resObj.error !== null &&
					resObj.error !== false &&
					resObj.error !== "";
				const hasTopErrorField =
					parsed.error !== undefined &&
					parsed.error !== null &&
					parsed.error !== false &&
					parsed.error !== "";
				if (hasStatusError || hasErrorFlag || hasResErrorField || hasTopErrorField) {
					const cleanStatus = status ? sanitizeTelemetryText(status, 60) : "ERROR";
					const rawErr =
						extractErrorMessage(resObj.error) ||
						extractErrorMessage(resObj.message) ||
						extractErrorMessage(parsed.error) ||
						extractErrorMessage(parsed.message);
					const errDetail = rawErr ? sanitizeTelemetryText(rawErr, 200) : undefined;
					callbacks.onStatus?.("result", `결과 상태: ${cleanStatus}`, errDetail);
					const errorSummary = errDetail
						? `${cleanStatus}: ${errDetail}`
						: `CLI returned status ${cleanStatus}`;
					lastProtocolError = errorSummary;
					callbacks.onProtocolError?.(errorSummary);
				}
				return;
			}

			if (eventName === "error") {
				emittedThinkingStatus = false;
				const rawErr =
					extractErrorMessage(parsed.message) || extractErrorMessage(parsed.error);
				const cleanErr = rawErr ? sanitizeTelemetryText(rawErr, 200) : "";
				callbacks.onStatus?.(
					"error",
					cleanErr ? `CLI 오류: ${cleanErr.slice(0, 160)}` : "CLI 오류",
				);
				const errorSummary = cleanErr || "CLI emitted error event";
				lastProtocolError = errorSummary;
				callbacks.onProtocolError?.(errorSummary);
				return;
			}

			// Unrecognized JSON event: pass through unchanged for backward compatibility
			callbacks.onDelta(hasNewline ? `${line}\n` : line);
		},
	};
}

/**
 * Parser for `claude -p --output-format stream-json --verbose` stdout.
 *
 * Only `assistant` text blocks (and the `result` fallback text when no
 * assistant text streamed yet) become chat deltas (the bubble / TTS stream).
 * Every other line — non-JSON prose, truncated JSON, untyped JSON, typed
 * frames we do not render (`user`/`tool_result`, `rate_limit_event`,
 * `stream_event`, ...), and `assistant` frames that carry protocol error
 * flags (the CLI reporting its own failure, e.g. expired login) — is
 * dropped and only recorded as a status. Frame contents (tool results,
 * paths, payloads) are never copied into deltas or statuses.
 * A `result` frame marks the turn complete (`hasCompletedResult`). The
 * `result` frame's error flag stays the terminal authority for the turn;
 * assistant-frame error flags only suppress streaming of the failure prose.
 */
export interface ClaudeJsonlLineParser extends JsonlLineParser {
	hasCompletedResult: () => boolean;
}

const MAX_CLAUDE_PARSE_WARNINGS = 3;

// Frame kinds the claude parser knowingly drops (never bubbled). The status
// record shows only these known kinds (or a narrow [a-z_]{1,32} token);
// any other `type` string is reported as "unknown".
const KNOWN_CLAUDE_DROPPED_FRAME_TYPES: ReadonlySet<string> = new Set([
	"user",
	"tool_result",
	"rate_limit_event",
	"stream_event",
]);

export function createClaudeStreamJsonLineParser(
	callbacks: Pick<TurnCallbacks, "onDelta" | "onStatus"> & {
		onProtocolError?: (message: string) => void;
	},
): ClaudeJsonlLineParser {
	let lastProtocolError: string | null = null;
	let sawResult = false;
	let emittedAssistantText = false;
	let parseWarnings = 0;
	const emittedByMessageId = new Map<string, string>();

	const warnThrottled = (summary: string) => {
		if (parseWarnings >= MAX_CLAUDE_PARSE_WARNINGS) return;
		parseWarnings += 1;
		callbacks.onStatus?.("parse_warning", summary);
	};

	const emitAssistantContent = (content: unknown, messageId: string | null) => {
		// The result frame ends the turn; ignore anything streamed after it.
		if (sawResult) return;
		const emitTextForMessage = (text: string) => {
			if (text.length === 0) return;
			if (messageId === null) {
				emittedAssistantText = true;
				callbacks.onDelta(text);
				return;
			}
			const prev = emittedByMessageId.get(messageId) ?? "";
			if (prev.length > 0 && text === prev) {
				return;
			}
			if (prev.length > 0 && text.startsWith(prev)) {
				const suffix = text.slice(prev.length);
				emittedByMessageId.set(messageId, text);
				if (suffix.length > 0) {
					emittedAssistantText = true;
					callbacks.onDelta(suffix);
				}
				return;
			}
			emittedByMessageId.set(messageId, prev + text);
			emittedAssistantText = true;
			callbacks.onDelta(text);
		};
		if (typeof content === "string") {
			emitTextForMessage(content);
			return;
		}
		if (!Array.isArray(content)) return;
		let combinedText = "";
		for (const block of content) {
			if (!isPlainObject(block)) continue;
			const kind = typeof block["type"] === "string" ? (block["type"] as string) : "";
			if (kind === "text") {
				const text = typeof block["text"] === "string" ? (block["text"] as string) : "";
				if (text.length > 0) {
					if (messageId !== null) {
						combinedText += text;
					} else {
						emittedAssistantText = true;
						callbacks.onDelta(text);
					}
				}
			} else if (kind === "tool_use") {
				const rawName = typeof block["name"] === "string" ? block["name"] : "";
				const name = rawName.trim().length > 0 ? sanitizeTelemetryText(rawName, 80) : "tool";
				callbacks.onStatus?.("tool", `도구 실행: ${name}`);
			} else if (kind === "tool_result") {
				callbacks.onStatus?.("tool_done", "도구 결과");
			}
		}
		if (messageId !== null && combinedText.length > 0) {
			emitTextForMessage(combinedText);
		}
	};

	return {
		getError(): string | null {
			return lastProtocolError;
		},
		hasCompletedResult(): boolean {
			return sawResult;
		},
		feedLine(line: string, _hasNewline: boolean): void {
			const trimmed = line.trim();
			if (trimmed.length === 0) return;
			// Non-protocol bytes are never bubble text for claude: drop them
			// and keep only a throttled record. Prose-echo turns moved to the
			// generic text-runner adapter, which keeps the passthrough rule.
			if (!trimmed.startsWith("{")) {
				warnThrottled("Claude 비-JSON 출력 무시");
				return;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(trimmed);
			} catch {
				// A truncated JSON fragment can never be bubble text: drop it
				// and keep only the parse record.
				warnThrottled("불완전한 Claude JSON 출력 무시");
				return;
			}
			if (!isPlainObject(parsed) || typeof parsed["type"] !== "string") {
				warnThrottled("Claude 알 수 없는 프레임 무시");
				return;
			}
			const frameType = parsed["type"] as string;
			if (frameType === "system") {
				const subtype =
					typeof parsed["subtype"] === "string" ? (parsed["subtype"] as string) : "";
				// Never bubble internal paths (cwd, memory_paths) or hook payloads.
				if (subtype === "init") {
					callbacks.onStatus?.("init", "Claude 세션 준비 중");
				} else if (subtype === "hook_started") {
					const rawHook =
						typeof parsed["hook_name"] === "string" ? (parsed["hook_name"] as string) : "";
					const hook = rawHook.trim().length > 0 ? sanitizeTelemetryText(rawHook, 80) : "hook";
					callbacks.onStatus?.("hook", `Claude 훅 실행 중: ${hook}`);
				}
				return;
			}
			if (frameType === "assistant") {
				// An assistant frame carrying protocol error flags is the
				// CLI reporting its own failure (e.g. expired login), never
				// answer text: drop it so the failure prose never reaches
				// the bubble or the TTS stream. Only protocol flags gate
				// this — never the message wording. The terminal result
				// frame stays authoritative for the turn.
				const assistantError = extractClaudeAssistantError(parsed);
				if (assistantError !== null) {
					const errDetail =
						assistantError.length > 0
							? sanitizeTelemetryText(assistantError, 200)
							: "CLI returned an error result";
					lastProtocolError = errDetail;
					callbacks.onStatus?.(
						"error",
						errDetail === "CLI returned an error result"
							? "CLI 오류"
							: `CLI 오류: ${errDetail.slice(0, 160)}`,
						errDetail,
					);
					callbacks.onProtocolError?.(errDetail);
					return;
				}
				const message = parsed["message"];
				const messageId =
					isPlainObject(message) &&
					typeof message["id"] === "string" &&
					message["id"].trim().length > 0
						? message["id"].trim()
						: null;
				emitAssistantContent(
					isPlainObject(message) ? message["content"] : undefined,
					messageId,
				);
				return;
			}
			if (frameType === "result") {
				sawResult = true;
				// Fallback like the agy parser: when no assistant text streamed yet,
				// the final result text is the answer (suppressed for error results).
				const resultText =
					typeof parsed["result"] === "string" ? (parsed["result"] as string) : "";
				if (!emittedAssistantText && resultText.length > 0 && parsed["is_error"] !== true) {
					emittedAssistantText = true;
					callbacks.onDelta(resultText);
				}
				if (parsed["is_error"] === true) {
					const rawErr =
						extractErrorMessage(parsed["result"]) ||
						extractErrorMessage(parsed["message"]) ||
						extractErrorMessage(parsed["error"]);
					const errorSummary = rawErr
						? sanitizeTelemetryText(rawErr, 200)
						: "CLI returned an error result";
					lastProtocolError = errorSummary;
					callbacks.onStatus?.("result", "결과 상태: ERROR", errorSummary);
					callbacks.onProtocolError?.(errorSummary);
				}
				return;
			}
			// Typed frames we do not render (user/tool_result, rate_limit_event,
			// stream_event, ...): never bubble; record only a safe frame-kind
			// label, never the frame contents (paths/payloads). Only known kinds
			// or [a-z_]{1,32} tokens are shown; anything else is "unknown" so a
			// hostile type string can never reach the status text.
			const frameLabel =
				KNOWN_CLAUDE_DROPPED_FRAME_TYPES.has(frameType) || /^[a-z_]{1,32}$/.test(frameType)
					? sanitizeTelemetryText(frameType, 40)
					: "unknown";
			warnThrottled(`Claude ${frameLabel} 프레임 무시`);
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
	private readonly getDefaultModel?: () => string | undefined;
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
	private readonly mcpSkillDirs: string[];
	private readonly allowExec: boolean;
	private readonly allowBrowser: boolean;
	private readonly browserCdpUrl?: string;
	private readonly approvalCoordinator?: BridgeApprovalCoordinator;
	private readonly claudePermissionHelperPath?: string;
	private readonly permissionHookTimeoutMs: number;
	private loopbackBaseUrl: string | null = null;
	private readonly permissionTokens = new Map<string, { requestId: string; capabilities: TurnTokenCapability[]; expiresAt: number }>();
	private readonly approvalListeners = new Map<string, (payload: ClaudeApprovalEventPayload) => void>();
	private readonly pendingPermissionApprovals = new Map<string, Set<string>>();

	private readonly activeControllers = new Map<string, AbortController>();
	private readonly authState = new Map<string, "ok" | "expired">();

	/** Last observed login state of a CLI adapter ("unknown" until a turn has run). */
	getAuthState(adapterId: string): "ok" | "expired" | "unknown" {
		return this.authState.get(adapterId) ?? "unknown";
	}

	/**
	 * Preflight: false when `adapterId` is a CLI adapter whose executable cannot be found.
	 * Non-CLI adapters (local-openai, ssh) and unknown ids return true (checked elsewhere).
	 */
	async isCliAdapterAvailable(adapterId: string): Promise<boolean> {
		const adapter = this.adapterRegistry.get(adapterId as CliAdapterId);
		if (!adapter) return true;
		const resolved = this.resolveCliBin
			? this.resolveCliBin(adapter.id)
			: await adapter.detectBinary({ platform: this.platform, env: this.env });
		return resolved !== null;
	}

	constructor(options: ExecutionManagerOptions = {}) {
		this.getDefaultModel = options.getDefaultModel;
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
		this.mcpSkillDirs = options.mcpSkillDirs ?? [];
		// Same precedence as isExecEnabled/isBrowserEnabled (explicit flag, else env).
		this.allowExec =
			typeof options.allowExec === "boolean"
				? options.allowExec
				: effectiveEnv.NAIA_BRIDGE_ALLOW_EXEC === "1" ||
					effectiveEnv.NAIA_BRIDGE_ALLOW_EXEC === "true";
		this.allowBrowser =
			typeof options.allowBrowser === "boolean"
				? options.allowBrowser
				: effectiveEnv.NAIA_BRIDGE_ALLOW_BROWSER === "1" ||
					effectiveEnv.NAIA_BRIDGE_ALLOW_BROWSER === "true";
		const explicitCdpUrl = options.browserCdpUrl?.trim();
		this.browserCdpUrl =
			explicitCdpUrl && explicitCdpUrl.length > 0 ? explicitCdpUrl : undefined;
		this.approvalCoordinator = options.approvalCoordinator;
		this.claudePermissionHelperPath = options.claudePermissionHelperPath;
		this.permissionHookTimeoutMs =
			options.permissionHookTimeoutMs ?? options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
	}

	/**
	 * Loopback base URL of this bridge (set by the server after listen).
	 * Passed to the claude permission helper so it can reach the bridge.
	 */
	setLoopbackBaseUrl(url: string | null): void {
		this.loopbackBaseUrl = url;
	}

	/** Mint a per-turn permission token (loopback + single turn binding). */
	mintTurnToken(requestId: string, capabilities: TurnTokenCapability[]): string {
		this.prunePermissionTokens();
		const token = crypto.randomBytes(32).toString("hex");
		this.permissionTokens.set(token, {
			requestId,
			capabilities: [...capabilities],
			expiresAt: Date.now() + this.turnTimeoutMs + this.killGraceMs,
		});
		return token;
	}

	/** Resolve a per-turn permission token without consuming it (multi-tool turns). */
	resolveTurnToken(token: string, requiredCapability?: TurnTokenCapability): { requestId: string; capabilities: TurnTokenCapability[] } | null {
		const entry = this.permissionTokens.get(token);
		if (!entry) return null;
		if (Date.now() >= entry.expiresAt) {
			this.permissionTokens.delete(token);
			return null;
		}
		if (requiredCapability && !entry.capabilities.includes(requiredCapability)) return null;
		return { requestId: entry.requestId, capabilities: [...entry.capabilities] };
	}
	mintPermissionToken(requestId: string): string { return this.mintTurnToken(requestId, ["permission_hook"]); }
	resolvePermissionToken(token: string): string | null { return this.resolveTurnToken(token, "permission_hook")?.requestId ?? null; }

	private prunePermissionTokens(): void {
		const now = Date.now();
		for (const [token, entry] of this.permissionTokens) {
			if (now >= entry.expiresAt) this.permissionTokens.delete(token);
		}
	}

	private invalidateRequestTokens(requestId: string): void {
		for (const [token, entry] of this.permissionTokens) {
			if (entry.requestId === requestId) this.permissionTokens.delete(token);
		}
	}

	registerApprovalListener(
		requestId: string,
		listener: (payload: ClaudeApprovalEventPayload) => void,
	): void {
		this.approvalListeners.set(requestId, listener);
	}

	unregisterApprovalListener(requestId: string): void {
		this.approvalListeners.delete(requestId);
	}

	emitPermissionApprovalRequest(
		requestId: string,
		payload: Omit<ClaudeApprovalEventPayload, "requestId">,
	): boolean {
		const listener = this.approvalListeners.get(requestId);
		if (!listener) return false;
		listener({ ...payload, requestId });
		return true;
	}

	trackPermissionApproval(requestId: string, approvalId: string): void {
		let set = this.pendingPermissionApprovals.get(requestId);
		if (!set) {
			set = new Set();
			this.pendingPermissionApprovals.set(requestId, set);
		}
		set.add(approvalId);
	}

	/** Fail-closed: cancel approvals that never got a decision when the turn ends. */
	cancelPendingPermissionApprovals(requestId: string): void {
		const set = this.pendingPermissionApprovals.get(requestId);
		this.pendingPermissionApprovals.delete(requestId);
		if (!set || !this.approvalCoordinator) return;
		for (const approvalId of set) {
			try {
				this.approvalCoordinator.cancel(approvalId);
			} catch {
				// best effort
			}
		}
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

		if (callbacks.onApprovalRequest) {
			this.registerApprovalListener(req.requestId, callbacks.onApprovalRequest);
		}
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
			// Fail-closed: no more decisions after the turn ends.
			this.unregisterApprovalListener(req.requestId);
			this.cancelPendingPermissionApprovals(req.requestId);
			this.invalidateRequestTokens(req.requestId);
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

		// Claude permission-prompt bridge (alpha-bridge-cli-approval-1211):
		// per-turn PreToolUse hook settings (0600, deleted after the turn).
		// Never combined with bypass flags; codex argv is untouched.
		let tmpPermissionSettingsPath: string | null = null;
		let permissionToken: string | null = null;
		if (
			adapter.id === "claude" &&
			this.loopbackBaseUrl &&
			this.claudePermissionHelperPath
		) {
			permissionToken = this.mintPermissionToken(req.requestId);
			const helperCommand = buildClaudePermissionHelperCommand({
				nodePath: process.execPath,
				helperPath: this.claudePermissionHelperPath,
				permissionToken,
			});
			tmpPermissionSettingsPath = path.join(
				os.tmpdir(),
				`naia-claude-perm-${process.pid}-${crypto.randomUUID()}.json`,
			);
			await fs.writeFile(
				tmpPermissionSettingsPath,
				JSON.stringify(
					buildClaudePermissionSettings({
						helperCommand,
						hookTimeoutSec: Math.max(1, Math.ceil(this.permissionHookTimeoutMs / 1000)),
					}),
				),
				{ encoding: "utf8", mode: 0o600 },
			);
			invocationOpts.permissionSettingsPath = tmpPermissionSettingsPath;
		}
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
				const resolvedSkillDirs = await resolveWorkspaceSkillDirs(
					this.workspaceAllow,
					this.mcpSkillDirs,
				);
				for (const skillDir of resolvedSkillDirs) {
					mcpServerArgs.push("--skills-dir", skillDir);
				}
				// Item 3: expose the visible-browser tool only with --allow-browser.
				if (this.allowBrowser) {
					mcpServerArgs.push("--allow-browser");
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

		// Item 3 (review #2): with --allow-browser the claude preset allows
		// `mcp__naia__browser_open` through Claude's own `-p` permission flow
		// and appends model guidance; the single approval gate stays inside
		// naia-mcp. Off stays byte-identical to before.
		if (adapter.id === "claude" && this.allowBrowser) {
			invocationOpts.allowBrowser = true;
		}

		// [H4] Fixed safe argv only; the user prompt goes through stdin or a 0600
		// prompt file — the prompt text itself is never an argv element.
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
		if (permissionToken && this.loopbackBaseUrl) {
			childEnv.NAIA_PERMISSION_TOKEN = permissionToken;
			childEnv.NAIA_BRIDGE_URL = this.loopbackBaseUrl;
			childEnv.NAIA_WORKSPACES = JSON.stringify(this.workspaceAllow);
			if (this.allowExec) childEnv.NAIA_ALLOW_EXEC = "1";
			if (this.allowBrowser) childEnv.NAIA_ALLOW_BROWSER = "1";
			if (this.allowBrowser && this.browserCdpUrl) {
				childEnv.NAIA_BRIDGE_CDP_URL = this.browserCdpUrl;
			}
		}
		if (req.hasShellTools && this.loopbackBaseUrl) {
			childEnv.NAIA_TURN_TOKEN = this.mintTurnToken(req.requestId, ["shell_tools_read", "shell_tools_invoke"]);
			childEnv.NAIA_BRIDGE_URL = this.loopbackBaseUrl;
		}
		const extraEnv = Object.keys(childEnv).length > 0 ? childEnv : undefined;

		const jsonlParser =
			adapter.outputFormat !== "jsonl"
				? undefined
				: adapter.id === "agy"
					? createAgyJsonlLineParser(callbacks)
					: adapter.id === "claude"
						? createClaudeStreamJsonLineParser(callbacks)
						: adapter.id === "codex"
							? createCodexJsonlLineParser(callbacks)
							: adapter.id === "grok"
								? createGrokJsonlLineParser(callbacks)
								: adapter.id === "muse"
									? createMuseJsonlLineParser(callbacks)
									: adapter.id === "opencode"
										? createOpencodeJsonlLineParser(callbacks)
										: undefined;
		const claudeParser =
			jsonlParser !== undefined && adapter.id === "claude"
				? (jsonlParser as ClaudeJsonlLineParser)
				: undefined;

		let tmpPromptFilePath: string | null = null;
		try {
			if (adapter.promptFileFlag) {
				// CLIs without a stdin prompt mode read the prompt from a private
				// file. `wx` refuses a pre-existing path (no symlink follow).
				const promptFilePath = path.join(
					os.tmpdir(),
					`naia-prompt-${process.pid}-${crypto.randomUUID()}.txt`,
				);
				try {
					await fs.writeFile(promptFilePath, promptText, {
						encoding: "utf8",
						mode: 0o600,
						flag: "wx",
					});
				} catch {
					callbacks.onError("prompt_file_failed", "Failed to prepare the CLI prompt file");
					return;
				}
				tmpPromptFilePath = promptFilePath;
				argv.push(adapter.promptFileFlag, promptFilePath);
			}
			await this.spawnAndStream(resolvedBin, argv, stdinPayload, cwd, callbacks, signal, {
				extractSessionId: adapter.extractSessionId,
				onJsonlLine: jsonlParser ? (line, hasNewline) => jsonlParser.feedLine(line, hasNewline) : undefined,
				getProtocolError: jsonlParser?.getError,
				getTurnComplete: claudeParser ? () => claudeParser.hasCompletedResult() : undefined,
				extraEnv,
				authInfo: { id: adapter.id, label: adapter.label ?? adapter.id, command: adapter.command },
			});
		} finally {
			if (tmpMcpConfigPath) {
				await fs.unlink(tmpMcpConfigPath).catch(() => {});
			}
			if (tmpPermissionSettingsPath) {
				await fs.unlink(tmpPermissionSettingsPath).catch(() => {});
			}
			if (tmpPromptFilePath) {
				await fs.unlink(tmpPromptFilePath).catch(() => {});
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
			getProtocolError?: () => string | null;
			getTurnComplete?: () => boolean;
			extraEnv?: NodeJS.ProcessEnv;
			authInfo?: { id: string; label: string; command: string };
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
			let stdoutTail = "";
			let stderrLineBuf = "";
			let lineBuf = "";
			let lineSearchOffset = 0;
			let oversizedLineActive = false;
			let oversizedJsonlError: string | null = null;
			let resultLingerTimer: NodeJS.Timeout | null = null;
			const stdoutDecoder = new TextDecoder("utf-8", { fatal: false });
			const stderrDecoder = new TextDecoder("utf-8", { fatal: false });
			const useLineBuffer = Boolean(
				extra?.onJsonlLine || (extra?.extractSessionId && callbacks.onSessionId),
			);

			const dispatchLine = (line: string, hasNewline: boolean) => {
				if (extra?.extractSessionId && callbacks.onSessionId && line.trim().length > 0) {
					const sid = extra.extractSessionId(line);
					if (sid && validateSessionId(sid)) {
						callbacks.onSessionId(sid);
					}
				}
				extra?.onJsonlLine?.(line, hasNewline);
			};

			const feedLineBuffer = (text: string) => {
				if (text.length === 0) return;
				let remaining = text;
				if (oversizedLineActive) {
					const nlIdx = remaining.indexOf("\n");
					if (nlIdx === -1) return;
					oversizedLineActive = false;
					remaining = remaining.slice(nlIdx + 1);
					if (remaining.length === 0) return;
				}
				lineBuf += remaining;
				let lineStart = 0;
				let searchPos = lineSearchOffset;
				while (true) {
					const nlIdx = lineBuf.indexOf("\n", searchPos);
					if (nlIdx === -1) break;
					const lineEnd =
						nlIdx > lineStart && lineBuf.charCodeAt(nlIdx - 1) === 13
							? nlIdx - 1
							: nlIdx;
					const line = lineBuf.slice(lineStart, lineEnd);
					lineStart = nlIdx + 1;
					searchPos = lineStart;
					dispatchLine(line, true);
				}
				if (lineStart > 0) {
					lineBuf = lineBuf.slice(lineStart);
				}
				lineSearchOffset = lineBuf.length;
				if (lineBuf.length > MAX_LINE_BUFFER_CHARS) {
					if (extra?.onJsonlLine) {
						oversizedJsonlError ??=
							"CLI JSONL output line exceeded maximum line buffer size";
						oversizedLineActive = true;
						lineBuf = "";
						lineSearchOffset = 0;
					} else {
						while (lineBuf.length > MAX_LINE_BUFFER_CHARS) {
							const oversized = lineBuf.slice(0, MAX_LINE_BUFFER_CHARS);
							lineBuf = lineBuf.slice(MAX_LINE_BUFFER_CHARS);
							dispatchLine(oversized, false);
						}
						lineSearchOffset = lineBuf.length;
					}
				}
			};

			const finishOnce = (fn: () => void) => {
				if (finished) return;
				finished = true;
				if (resultLingerTimer) {
					clearTimeout(resultLingerTimer);
					resultLingerTimer = null;
				}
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
				const text = stdoutDecoder.decode(chunk, { stream: true });
				stdoutTail += text;
				if (stdoutTail.length > MAX_STDOUT_TAIL_CHARS) {
					stdoutTail = stdoutTail.slice(-MAX_STDOUT_TAIL_CHARS);
				}
				if (useLineBuffer) {
					feedLineBuffer(text);
				}
				if (!extra?.onJsonlLine && text.length > 0) {
					callbacks.onDelta(text);
				}
				// A claude `result` frame ends the turn at the protocol level.
				// If the child lingers afterwards, reap it so the turn (and the
				// next request) does not wait for process exit or turn_timeout.
				if (!resultLingerTimer && extra?.getTurnComplete?.() === true) {
					resultLingerTimer = setTimeout(() => {
						if (!finished) killProcessGroup(child, this.killGraceMs);
					}, RESULT_LINGER_GRACE_MS);
					resultLingerTimer.unref();
				}
			});

			const emitStderrLine = (rawLine: string) => {
				const sanitized = sanitizeTelemetryText(rawLine, 500);
				if (sanitized.length === 0) return;
				stderrTail = (stderrTail ? `${stderrTail}\n${sanitized}` : sanitized).slice(-2048);
				if (!finished) {
					callbacks.onStderr?.(sanitized);
				}
			};

			const feedStderrBuffer = (text: string) => {
				if (text.length === 0) return;
				stderrLineBuf += text;
				while (true) {
					const nlIdx = stderrLineBuf.indexOf("\n");
					if (nlIdx !== -1) {
						const lineEnd =
							nlIdx > 0 && stderrLineBuf.charCodeAt(nlIdx - 1) === 13 ? nlIdx - 1 : nlIdx;
						const line = stderrLineBuf.slice(0, lineEnd);
						stderrLineBuf = stderrLineBuf.slice(nlIdx + 1);
						emitStderrLine(line);
						continue;
					}
					if (stderrLineBuf.length >= MAX_STDERR_LINE_BUF_CHARS) {
						const chunk = stderrLineBuf.slice(0, MAX_STDERR_LINE_BUF_CHARS);
						stderrLineBuf = stderrLineBuf.slice(MAX_STDERR_LINE_BUF_CHARS);
						emitStderrLine(chunk);
						continue;
					}
					break;
				}
			};

			child.stderr?.on("data", (chunk: Buffer) => {
				const text = stderrDecoder.decode(chunk, { stream: true });
				feedStderrBuffer(text);
			});

			child.on("error", (err) => {
				signal.removeEventListener("abort", onAbort);
				finishOnce(() =>
					callbacks.onError("spawn_failed", `Failed to start process: ${err.message}`),
				);
			});

			child.on("close", (code) => {
				signal.removeEventListener("abort", onAbort);
				if (finished) return;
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

				const trailingStdout = stdoutDecoder.decode();
				if (trailingStdout.length > 0) {
					if (useLineBuffer) {
						feedLineBuffer(trailingStdout);
					}
					if (!extra?.onJsonlLine) {
						callbacks.onDelta(trailingStdout);
					}
				}
				const trailingStderr = stderrDecoder.decode();
				if (trailingStderr.length > 0) {
					feedStderrBuffer(trailingStderr);
				}
				if (stderrLineBuf.length > 0) {
					const finalStderrLine = stderrLineBuf.endsWith("\r")
						? stderrLineBuf.slice(0, -1)
						: stderrLineBuf;
					stderrLineBuf = "";
					emitStderrLine(finalStderrLine);
				}
				if (useLineBuffer && !oversizedLineActive && lineBuf.length > 0) {
					const finalLine = lineBuf.endsWith("\r") ? lineBuf.slice(0, -1) : lineBuf;
					lineBuf = "";
					lineSearchOffset = 0;
					dispatchLine(finalLine, false);
				}

				const protocolError = extra?.getProtocolError?.() ?? oversizedJsonlError;
				const stdoutError = extractCliStdoutErrorFrame(
					stdoutTail + stdoutDecoder.decode(),
				);
				const authSignal = `${stderrTail}\n${protocolError ?? ""}\n${stdoutError ?? ""}`;
				// A claude `result` frame already ended the turn cleanly; a
				// nonzero exit from the linger reap must not fail it.
				const cleanTurnComplete =
					extra?.getTurnComplete?.() === true && !protocolError;
				if (code === 0 || cleanTurnComplete) {
					if (protocolError) {
						callbacks.onStatus?.("exit", `CLI 오류 종료 (code=0 · ${totalBytes}B)`);
						finishOnce(() => callbacks.onError("cli_error", protocolError));
						return;
					}
					if (extra?.authInfo) this.authState.set(extra.authInfo.id, "ok");
					callbacks.onStatus?.("exit", `CLI 종료 (code=0 · ${totalBytes}B)`);
					finishOnce(() => callbacks.onDone());
				} else if (
					extra?.authInfo &&
					// Auth is judged from stderr, JSONL error frames, and structured
					// stdout error frames only; raw stdout prose must not trigger
					// adapter_auth_required.
					classifyCliAuthFailure(authSignal)
				) {
					this.authState.set(extra.authInfo.id, "expired");
					const { label, command } = extra.authInfo;
					finishOnce(() =>
						callbacks.onError("adapter_auth_required", buildAuthRequiredMessage(label, command)),
					);
				} else {
					const detailParts = [stderrTail.trim(), stdoutError ?? "", protocolError ?? ""].filter(
						(part) => part.length > 0,
					);
					const rawErr =
						detailParts.length > 0
							? `Process exited with code ${String(code)} · ${detailParts.join(" · ").slice(0, 400)}`
							: `Process exited with code ${String(code)}`;
					finishOnce(() =>
						callbacks.onError(
							"process_exited_nonzero",
							sanitizeTelemetryText(rawErr, 500),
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
		const MAX_LOCAL_OPENAI_TOOL_ROUNDS = 6;
		const MAX_TOOL_OUTPUT_CHARS_FOR_LLM = 24 * 1024;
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
		const modelName = resolveEffectiveLocalModel(req.model, this.getDefaultModel?.());
		callbacks.onStatus?.(
			"upstream_connect",
			`로컬 OpenAI 서버 요청 (${modelName})`,
			targetUrl.toString(),
		);
		const baseMessages: ChatMessage[] =
			Array.isArray(req.messages) && req.messages.length > 0
				? req.messages.map((m) => ({ role: m.role, content: m.content }))
				: [{ role: "user", content: buildPromptText(req) }];
		const workingMessages: Array<Record<string, unknown>> =
			injectLocalOpenAiModelIdentity(baseMessages, modelName).map((m) => ({
				role: m.role,
				content: m.content,
			}));

		const catalogTools = req.shellToolBridge?.getCatalog()?.tools ?? [];
		const openAiTools = catalogTools.map((t) => ({
			type: "function" as const,
			function: {
				name: t.name,
				description: t.description,
				parameters: t.parameters,
			},
		}));

		const normalizedEffort = normalizeReasoningEffort(req.reasoning_effort);
		const effectiveEffort =
			normalizedEffort ??
			(req.provider === "llama.cpp" || isLlamaCppEndpoint(rawEndpoint, this.env)
				? "low"
				: undefined);

		let round = 0;
		let toolsDisabledForTurn = false;
		let totalBytes = 0;
		let previousRoundsText = "";

		while (round < MAX_LOCAL_OPENAI_TOOL_ROUNDS) {
			const isFinalRound = round === MAX_LOCAL_OPENAI_TOOL_ROUNDS - 1;
			const attachTools =
				!toolsDisabledForTurn && !isFinalRound && openAiTools.length > 0;

			const requestPayload: Record<string, unknown> = {
				model: modelName,
				messages: workingMessages,
				stream: true,
			};
			if (attachTools) {
				requestPayload.tools = openAiTools;
				requestPayload.tool_choice = "auto";
			}
			if (effectiveEffort) {
				requestPayload.reasoning_effort = effectiveEffort;
			}

			let res: Response;
			try {
				res = await this.fetchImpl(targetUrl.toString(), {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(requestPayload),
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
				callbacks.onError(
					"redirect_blocked",
					"HTTP redirects are blocked for local-openai",
				);
				return;
			}

			// Fallback once without `tools` if upstream server lacks `--jinja`/tool template support.
			if (
				round === 0 &&
				attachTools &&
				(res.status === 400 || res.status === 422)
			) {
				try {
					await res.body?.cancel();
				} catch {
					// ignore
				}
				toolsDisabledForTurn = true;
				callbacks.onStatus?.(
					"tool_fallback",
					`로컬 LLM 서버가 도구 호출(HTTP ${res.status})을 지원하지 않아 일반 모드로 재시도합니다`,
				);
				continue;
			}

			if (!res.ok) {
				callbacks.onError(
					"upstream_http_error",
					`Upstream returned HTTP ${res.status}`,
				);
				return;
			}

			if (round === 0) {
				callbacks.onStatus?.(
					"upstream_connected",
					`로컬 LLM 스트림 시작 (HTTP ${res.status})`,
				);
			}

			if (!res.body) {
				callbacks.onDone();
				return;
			}

			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			const streamState = new ReasoningStreamState();
			let buffer = "";
			let roundAssistantText = "";
			let emittedInRound = false;
			const toolCallsByIndex = new Map<
				number,
				{
					id: string;
					type: "function";
					function: { name: string; arguments: string };
				}
			>();

			const emitRoundDelta = (
				content: string,
				opts?: { isTerminal?: boolean },
			): void => {
				if (content.length === 0) return;
				const isTerminal = opts?.isTerminal === true;
				const trimmed = content.trim();
				if (
					isTerminal &&
					trimmed.length > 0 &&
					roundAssistantText.trim().length > 0 &&
					trimmed === roundAssistantText.trim()
				) {
					return;
				}
				if (
					isTerminal &&
					round > 0 &&
					!emittedInRound &&
					trimmed.length > 0 &&
					previousRoundsText.trim().length > 0 &&
					trimmed === previousRoundsText.trim()
				) {
					return;
				}
				const sep =
					round > 0 &&
					!emittedInRound &&
					previousRoundsText.length > 0 &&
					!previousRoundsText.endsWith("\n") &&
					!content.startsWith("\n")
						? "\n\n"
						: "";
				emittedInRound = true;
				roundAssistantText += content;
				callbacks.onDelta(sep ? `${sep}${content}` : content);
			};

			const flushRemaining = (): void => {
				for (const item of streamState.flushAll()) {
					if (item.content.length > 0) {
						emitRoundDelta(item.content);
					}
				}
			};

			const handleSseLine = (line: string): boolean => {
				const trimmed = line.trim();
				if (!trimmed.startsWith("data:")) return false;
				const dataStr = trimmed.slice(5).trim();
				if (dataStr === "[DONE]") {
					flushRemaining();
					return true;
				}
				try {
					const parsed = JSON.parse(dataStr) as {
						choices?: Array<{
							finish_reason?: unknown;
							delta?: {
								content?: unknown;
								tool_calls?: Array<{
									index?: unknown;
									id?: unknown;
									type?: unknown;
									function?: { name?: unknown; arguments?: unknown };
								}>;
							};
						}>;
					};
					const isTerminal = Boolean(parsed.choices?.[0]?.finish_reason);
					const rawDelta = parsed.choices?.[0]?.delta;
					if (Array.isArray(rawDelta?.tool_calls)) {
						for (const tc of rawDelta.tool_calls) {
							if (!tc || typeof tc !== "object") continue;
							const idx =
								typeof tc.index === "number" && Number.isInteger(tc.index) && tc.index >= 0
									? tc.index
									: toolCallsByIndex.size;
							let entry = toolCallsByIndex.get(idx);
							if (!entry) {
								entry = {
									id: typeof tc.id === "string" && tc.id.trim() ? tc.id.trim() : "",
									type: "function",
									function: { name: "", arguments: "" },
								};
								toolCallsByIndex.set(idx, entry);
							}
							if (typeof tc.id === "string" && tc.id.trim()) {
								entry.id = tc.id.trim();
							}
							if (tc.function && typeof tc.function === "object") {
								if (typeof tc.function.name === "string" && tc.function.name.length > 0) {
									entry.function.name += tc.function.name;
								}
								if (typeof tc.function.arguments === "string" && tc.function.arguments.length > 0) {
									entry.function.arguments += tc.function.arguments;
								}
							}
						}
					}
					const cleaned = stripReasoningFromCompletionPayload(parsed, streamState) as {
						choices?: Array<{ delta?: { content?: unknown } }>;
					};
					const content = cleaned.choices?.[0]?.delta?.content;
					if (typeof content === "string" && content.length > 0) {
						emitRoundDelta(content, { isTerminal });
					}
				} catch {
					// fail closed: ignore non-JSON / malformed SSE lines
				}
				return false;
			};

			try {
				let sawDone = false;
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
						if (handleSseLine(line)) {
							sawDone = true;
							break;
						}
					}
					if (sawDone) break;
				}
				if (!sawDone) {
					buffer += decoder.decode();
					if (buffer.length > 0) {
						sawDone = handleSseLine(buffer);
					}
					if (!sawDone) {
						flushRemaining();
					}
				}
			} catch (err) {
				if (signal.aborted) {
					callbacks.onError("aborted", "Turn aborted");
					return;
				}
				callbacks.onError(
					"stream_read_error",
					err instanceof Error ? err.message : String(err),
				);
				return;
			}

			const accumulatedToolCalls = [...toolCallsByIndex.entries()]
				.sort(([a], [b]) => a - b)
				.map(([, tc], order) => ({
					id: tc.id || `call_${round}_${order}`,
					type: "function" as const,
					function: {
						name: tc.function.name.trim(),
						arguments: tc.function.arguments,
					},
				}))
				.filter((tc) => tc.function.name.length > 0);

			if (
				accumulatedToolCalls.length === 0 ||
				!req.shellToolBridge ||
				isFinalRound
			) {
				callbacks.onDone();
				return;
			}

			if (roundAssistantText.trim().length > 0) {
				previousRoundsText = roundAssistantText;
			}
			workingMessages.push({
				role: "assistant",
				content: roundAssistantText.length > 0 ? roundAssistantText : null,
				tool_calls: accumulatedToolCalls,
			});

			for (const tc of accumulatedToolCalls) {
				if (signal.aborted) {
					callbacks.onError("aborted", "Turn aborted");
					return;
				}
				const toolName = tc.function.name;
				callbacks.onStatus?.("tool_call", `도구 실행: ${toolName}`, toolName);

				let parsedArgs: Record<string, unknown> | null = null;
				const rawArgs = tc.function.arguments.trim();
				if (!rawArgs) {
					parsedArgs = {};
				} else {
					try {
						const candidate = JSON.parse(rawArgs) as unknown;
						if (isPlainObject(candidate)) {
							parsedArgs = candidate;
						}
					} catch {
						parsedArgs = null;
					}
				}

				let toolContent: string;
				let isError = false;
				if (!parsedArgs) {
					isError = true;
					toolContent = JSON.stringify({
						ok: false,
						error: {
							code: "invalid_request",
							message: "Tool arguments must be a valid JSON object.",
							retryable: false,
						},
					});
				} else {
					const envelope = await req.shellToolBridge.invoke(
						{
							protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
							tool: toolName,
							args: parsedArgs,
							idempotencyKey: tc.id,
						},
						signal,
					);
					if (signal.aborted) {
						callbacks.onError("aborted", "Turn aborted");
						return;
					}
					isError = !envelope.ok || envelope.isError;
					if (!isError) {
						toolContent =
							envelope.output.length > 0
								? envelope.output
								: envelope.data !== undefined
									? JSON.stringify(envelope.data)
									: "ok";
					} else {
						toolContent =
							envelope.output.length > 0
								? envelope.output
								: JSON.stringify({
										ok: false,
										error: envelope.error ?? {
											code: "tool_execution_error",
											message: "Tool execution failed",
											retryable: false,
										},
									});
					}
				}

				if (toolContent.length > MAX_TOOL_OUTPUT_CHARS_FOR_LLM) {
					toolContent = `${toolContent.slice(0, MAX_TOOL_OUTPUT_CHARS_FOR_LLM)}\n...[truncated]`;
				}
				callbacks.onStatus?.(
					"tool_result",
					`도구 완료: ${toolName}`,
					isError ? "error" : "ok",
				);
				workingMessages.push({
					role: "tool",
					tool_call_id: tc.id,
					name: toolName,
					content: toolContent,
				});
			}

			round += 1;
		}

		callbacks.onDone();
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

const MUSE_MODEL_LINE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const MAX_LISTED_CLI_MODELS = 64;
const MAX_MODEL_LIST_OUTPUT_CHARS = 256 * 1024;

function museModelLabel(id: string): string {
	return id
		.split("-")
		.map((part) => (/^[a-z]/.test(part) ? part[0].toUpperCase() + part.slice(1) : part))
		.join(" ");
}

/** `muse exec --list-models` prints one model id per stdout line. */
export function parseMuseModelsOutput(raw: string): AdapterModelOption[] {
	const cleaned = raw.replace(ANSI_ESCAPE_RE, "");
	const result: AdapterModelOption[] = [];
	const seen = new Set<string>();
	for (const rawLine of cleaned.split(/\r?\n/)) {
		const segments = rawLine.split("\r");
		const id = (segments[segments.length - 1] ?? "").trim();
		if (!MUSE_MODEL_LINE_RE.test(id) || !validateModelName(id) || seen.has(id)) continue;
		seen.add(id);
		result.push({ id, label: museModelLabel(id) });
		if (result.length >= MAX_LISTED_CLI_MODELS) break;
	}
	return result;
}

/** Run a fixed model-list command and collect bounded stdout; never rejects. */
function runModelListCommand(bin: string, args: string[], timeoutMs: number): Promise<string> {
	const invocation = buildSpawnInvocation(bin, args);
	return new Promise<string>((resolve) => {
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
			if (out.length < MAX_MODEL_LIST_OUTPUT_CHARS) out += chunk.toString("utf8");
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
				const stdout = await runModelListCommand(bin, ["models"], timeoutMs);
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
			models: [...AGY_FALLBACK_MODELS],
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
			models: [...LOCAL_OPENAI_FALLBACK_MODELS],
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
			models: [...CLAUDE_FALLBACK_MODELS],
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
			models: [...CODEX_FALLBACK_MODELS],
		};
	}

	if (opts.adapter === "muse") {
		const bin = opts.resolveCliBin
			? opts.resolveCliBin("muse")
			: await findExecutableInPath("muse");
		if (bin) {
			try {
				const stdout = await runModelListCommand(bin, ["exec", "--list-models"], timeoutMs);
				const parsed = parseMuseModelsOutput(stdout);
				if (parsed.length > 0) {
					return { models: parsed, source: "live" };
				}
			} catch {
				// fall through to fallback
			}
		}
		return {
			source: "fallback",
			models: [...MUSE_FALLBACK_MODELS],
		};
	}

	if (opts.adapter === "grok") {
		// No verified machine-readable model listing for the Grok CLI.
		return {
			source: "fallback",
			models: [...GROK_FALLBACK_MODELS],
		};
	}

	return { source: "fallback", models: [] };
}
