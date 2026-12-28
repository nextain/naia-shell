import { AX_TOOL_NAMES } from "../../apps/ax-dashboard/ax-tool-specs";
import { requestAxVibeOpen } from "../../apps/ax-dashboard/ax-vibe-open";
import { SKILL_OPEN_APP } from "../app-launcher-skill";
import { type AppDescriptor, appRegistry } from "../app-registry";
import { BGM_ACTIONS, SKILL_YOUTUBE_BGM } from "../bgm-skill-spec";
import { requestWebCreditRefresh } from "../lab-balance";
import { Logger } from "../logger";
import type { AgentBridge } from "./agent-bridge";
import { APPSTORE_TOOL_NAMES } from "./web-appstore-tools";
import { VIVARI_GATEWAY_REQUEST_ID } from "./vivari-codex-responses";
import { runVivariGitCommand } from "./vivari-git";
import {
	VIVARI_MOUNTS,
	createVivariMountHost,
	resolveVivariMountPath,
} from "./vivari-mount";
import { buildVivariPreviewUrl } from "./vivari-preview-bridge";
import {
	executeWebFetch,
	normalizeTerminalWorkspacePath,
	resolveTerminalGuestPath,
	runBuiltinDownloadCommand,
	type TerminalWriteApproval,
} from "./vivari-terminal-service";
import {
	SERVE_SCRIPT_PATH,
	STATIC_SERVE_SCRIPT,
} from "./vivari-terminal-runtime";
import { AGENT_RUNTIME_NAME } from "./agent-runtime-brand";
import {
	getVivariSessionSnapshot,
	recordVivariSessionEvent,
	registerVivariCancelHandler,
	resetVivariSessionForNewConversation,
	sanitizeVivariMonitorText,
	selectVivariSession,
	setVivariSessionState,
	upsertVivariSession,
} from "./vivari-session-monitor";
import {
	VIVARI_WORKSPACE_WRITE_TOOL,
	type VivariWorkspaceWriteApproval,
} from "./vivari-workspace-rpc";
import { type ProvisionWebAdkResult, provisionWebAdk } from "./web-adk";
import { WEB_ADK_OPFS_DIR } from "./web-adk-path";
import { type WebFs, getWebFs } from "./web-fs";
import {
	appendWebConversationMessages,
	resolveWebConversationsDir,
} from "./web-workspace-commands";

export type VivariCodexOrigin = "wasm" | "test-double";

export interface CodexEvent {
	method: string;
	params: Record<string, unknown>;
}

export interface CodexAppServerLike {
	request(req: {
		method: string;
		id?: number | string;
		params?: Record<string, unknown>;
	}): Promise<unknown>;
	setEventHandler(handler: (event: CodexEvent) => void): void;
	setSessionOptions(options: unknown): void;
	set_code_executor(executor: (requestJson: string) => Promise<string>): void;
	revokeSession?(): void;
	setWorkspaceWriteApproval?(authorize: VivariWorkspaceWriteApproval): void;
	free(): void;
}

export interface VivariGuestLike {
	writeFile(path: string, data: string): Promise<void>;
	spawnNode(
		file: string,
	): Promise<{ exitCode: number; stdout: string; stderr: string }>;
	removeFile?(path: string): Promise<void>;
	execShell?(
		command: string,
		options?: {
			cwd?: string;
			env?: Record<string, string>;
			onOutput?: (chunk: string) => void;
			signal?: AbortSignal;
		},
	): Promise<{
		exitCode: number;
		stdout: string;
		stderr: string;
		cwd?: string;
	}>;
	spawnBackground?(
		command: string,
		options?: {
			cwd?: string;
			env?: Record<string, string>;
			onOutput?: (chunk: string) => void;
		},
	): Promise<{ pid: number; command: string; stop: () => void }>;
	listBackgroundJobs?(): Array<{
		pid: number;
		command: string;
		running: boolean;
	}>;
	killJob?(pid: number): boolean;
	listPorts?(): Array<{ port: number; url: string }>;
	subscribePorts?(
		listener: (ports: Array<{ port: number; url: string }>) => void,
	): () => void;
	ensureReady?(): Promise<void>;
	getStatus?(): "idle" | "booting" | "ready" | "error";
}

export interface VivariLoginSession {
	token: string;
	expiresAt?: number;
	/**
	 * Public account id (`naiaUserId`). Change detection only: the engine
	 * never emits, logs, or stores it, and turn records never carry it.
	 */
	accountId?: string | null;
}

export type VivariCodexTurnOutcome =
	| "completed"
	| "failed"
	| "interrupted"
	| "busy-rejected"
	| "login-required"
	| "session-expired"
	| "logged-out"
	| "session-changed"
	| "empty-input"
	| "start-failed";

/**
 * Public-only turn attribution for usage comparison. Carries the request id,
 * the engine/origin labels, the outcome, and whether the document code path
 * ran — never the session token, the account id, or message text.
 */
export interface VivariCodexTurnRecord {
	requestId: string;
	engine: "vivari-codex";
	origin: VivariCodexOrigin;
	outcome: VivariCodexTurnOutcome;
	usedCodeExecutor: boolean;
	gatewayRequestIds?: readonly string[];
	startedAt: number;
	endedAt: number;
}

export interface VivariCodexEngine extends AgentBridge {
	handleAuthChanged(): void;
	handleNewConversation(): void;
	activeRequestIds(): string[];
	dispose(): void;
}

export interface VivariAppContextEntry {
	type: string;
	data: Record<string, unknown>;
}

export interface VivariTurnScreenContext {
	activeApp?: string | null;
	appContexts?: readonly VivariAppContextEntry[];
}

const SENSITIVE_CONTEXT_KEY_RE =
	/token|secret|apikey|api_key|password|authorization|cookie|credential|session_?id/i;
const EDUCATIONAL_CONTEXT_KEY_ALLOWLIST = new Set([
	"tokens",
	"tokenCount",
	"selectedToken",
	"contextTokensPreview",
]);

function sanitizeContextValue(value: unknown, depth = 0): unknown {
	if (depth > 4) return undefined;
	if (value === null || typeof value === "boolean" || typeof value === "number") {
		return value;
	}
	if (typeof value === "string") {
		return value.length > 400 ? `${value.slice(0, 400)}…` : value;
	}
	if (Array.isArray(value)) {
		return value
			.slice(0, 20)
			.map((item) => sanitizeContextValue(item, depth + 1))
			.filter((item) => item !== undefined);
	}
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (
				SENSITIVE_CONTEXT_KEY_RE.test(k) &&
				!EDUCATIONAL_CONTEXT_KEY_ALLOWLIST.has(k)
			) {
				continue;
			}
			const sanitized = sanitizeContextValue(v, depth + 1);
			if (sanitized !== undefined) out[k] = sanitized;
		}
		return out;
	}
	return undefined;
}

export function extractAppContextsFromEnvironmentSegments(
	segments: unknown,
): VivariAppContextEntry[] {
	if (!Array.isArray(segments)) return [];
	const out: VivariAppContextEntry[] = [];
	for (const seg of segments) {
		if (!seg || typeof seg !== "object") continue;
		const rec = seg as { kind?: unknown; entries?: unknown };
		if (rec.kind !== "app" || !Array.isArray(rec.entries)) continue;
		for (const entry of rec.entries) {
			if (!entry || typeof entry !== "object") continue;
			const e = entry as { type?: unknown; data?: unknown };
			if (
				typeof e.type !== "string" ||
				!e.type.trim() ||
				e.type === "NVA gesture actions" ||
				e.type === "Current local time" ||
				!e.data ||
				typeof e.data !== "object" ||
				Array.isArray(e.data)
			) {
				continue;
			}
			out.push({
				type: e.type.trim(),
				data: e.data as Record<string, unknown>,
			});
		}
	}
	return out;
}

export function formatVivariScreenContext(
	ctx: VivariTurnScreenContext | null | undefined,
): string {
	if (!ctx) return "";
	const activeApp =
		typeof ctx.activeApp === "string" && ctx.activeApp.trim()
			? ctx.activeApp.trim()
			: null;
	const sanitizedContexts: Array<{ type: string; data: Record<string, unknown> }> = [];
	for (const entry of ctx.appContexts ?? []) {
		if (!entry || typeof entry.type !== "string" || !entry.type.trim()) continue;
		if (entry.type === "NVA gesture actions") continue;
		const sanitizedData = sanitizeContextValue(entry.data ?? {});
		if (
			sanitizedData &&
			typeof sanitizedData === "object" &&
			!Array.isArray(sanitizedData)
		) {
			sanitizedContexts.push({
				type: entry.type.trim(),
				data: sanitizedData as Record<string, unknown>,
			});
		}
	}
	if (!activeApp && sanitizedContexts.length === 0) return "";
	const lines = ["[Current Screen / App Context]"];
	if (activeApp) lines.push(`activeApp: ${activeApp}`);
	if (sanitizedContexts.length > 0) {
		lines.push("appContexts:");
		for (const entry of sanitizedContexts) {
			lines.push(`- ${entry.type}: ${JSON.stringify(entry.data)}`);
		}
	}
	return lines.join("\n");
}

const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatVivariCurrentTime(
	timestampMs: number = Date.now(),
): string {
	const d = new Date(timestampMs);
	const yyyy = d.getFullYear();
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	const ss = String(d.getSeconds()).padStart(2, "0");
	const offsetMin = -d.getTimezoneOffset();
	const sign = offsetMin >= 0 ? "+" : "-";
	const absMin = Math.abs(offsetMin);
	const offH = String(Math.floor(absMin / 60)).padStart(2, "0");
	const offM = String(absMin % 60).padStart(2, "0");
	const weekday = WEEKDAYS_EN[d.getDay()] ?? "Sun";
	let tzName = "";
	try {
		tzName = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
	} catch {
		tzName = "";
	}
	const meta = tzName ? `${weekday}, ${tzName}` : weekday;
	return `Current local time: ${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss} (${sign}${offH}:${offM}) [${meta}]`;
}

function formatVivariClockHms(timestampMs: number): string {
	const d = new Date(timestampMs);
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	const ss = String(d.getSeconds()).padStart(2, "0");
	return `${hh}:${mi}:${ss}`;
}

function formatVivariToolVerb(toolName: string): string {
	const normalized = toolName.trim().toLowerCase();
	switch (normalized) {
		case "read":
		case "read_file":
		case "workspace_read_file":
			return "읽기:";
		case "write":
		case "write_file":
		case "workspace_write_file":
			return "쓰기:";
		case "list":
		case "list_dir":
		case "workspace_list_dirs":
			return "목록:";
		case "delete":
		case "remove":
		case "unlink":
			return "삭제:";
		case "exec":
		case "shell":
		case "command":
			return "실행:";
		default:
			return toolName;
	}
}

export function formatVivariToolStartLog(
	toolName: string,
	timestampMs: number = Date.now(),
	detail?: string,
): string {
	const clock = formatVivariClockHms(timestampMs);
	const label = formatVivariToolVerb(toolName);
	const suffix = detail && detail.trim().length > 0 ? ` ${detail.trim()}` : "";
	return `[${clock}] ▶ ${label}${suffix}`;
}

export function formatVivariToolEndLog(
	toolName: string,
	timestampMs: number = Date.now(),
	durationMs = 0,
	success = true,
): string {
	const clock = formatVivariClockHms(timestampMs);
	const sec = (Math.max(0, durationMs) / 1000).toFixed(1);
	return `[${clock}] ${success ? "✓" : "✕"} ${toolName} (${sec}s)`;
}

export function buildVivariCodexTurnInput(
	userText: string,
	screenContext?: VivariTurnScreenContext | null,
	nowMs: number = Date.now(),
): string {
	const timeBlock = `[Current Time]\n${formatVivariCurrentTime(nowMs)}`;
	const contextBlock = formatVivariScreenContext(screenContext);
	const header = contextBlock ? `${timeBlock}\n\n${contextBlock}` : timeBlock;
	return `${header}\n\n[User Message]\n${userText}`;
}

export interface VivariCodexEngineDeps {
	origin: VivariCodexOrigin;
	createAppServer: (token: string) => CodexAppServerLike;
	getSession: () => VivariLoginSession | null;
	emit: (event: string, payload: string) => void;
	now?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
	codeExecutor?: (requestJson: string) => Promise<string>;
	/** Optional async builder for dynamic developer instructions before the first thread starts. */
	buildInstructions?: () => Promise<string>;
	/** Optional builder for persona base instructions; when output changes, starts a new thread. */
	buildBaseInstructions?: () => Promise<string | null> | string | null;
	/** Optional provider for live screen/app context injected into each turn input. */
	getScreenContext?: () => VivariTurnScreenContext | null | undefined;
	/** Optional provider for active conversation/session identity; changes reset the Codex thread. */
	getConversationId?: () => string | null | undefined;
	/** Receives one public-only record per request, exactly once. */
	onTurnRecord?: (record: VivariCodexTurnRecord) => void;
	/** Optional WebFs override for persisting completed turns to conversations/. */
	fs?: WebFs;
	/** Optional conversation persistence override for deterministic unit tests. */
	appendConversationMessages?: typeof appendWebConversationMessages;
	/** Optional conversations directory resolver override. */
	resolveConversationsDir?: () => string;
}

export const VIVARI_DEVELOPER_INSTRUCTIONS =
	"You run inside a sandboxed browser workspace. The only shared folders are /workspace/docs (documents) and /workspace/vibe (small web apps). Read and write files only under those two folders. Run code only through the provided code tool. For interactive HTML/Leaflet maps, avoid tile.openstreetmap.org (403 in sandbox) and cartocdn.com (API key required); default to Esri World Street Map (https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}) with maxNativeZoom: 13. " +
	"Multi-file web projects under /workspace/vibe/<project>/ use index.html as the entry with ./-relative refs only (./sub.html, ./styles.css, ./app.js, ./assets/...), never /workspace/... absolute paths; otherwise ship one self-contained HTML file. " +
	"Never invent a fake public URL (e.g. https://vibe.naia.land/...): call skill_ax_page_publish and share only its returned URL.";

const RESERVED_SPECIALIZED_TOOLS = new Set<string>([
	...AX_TOOL_NAMES,
	...APPSTORE_TOOL_NAMES,
	SKILL_YOUTUBE_BGM.name,
	SKILL_OPEN_APP.name,
]);
const MAX_APP_TOOLS_SECTION_CHARS = 3200;
const MAX_TOOL_DESCRIPTION_CHARS = 280;
const MAX_PARAM_DESCRIPTION_CHARS = 60;
const MAX_PARAM_ENUM_VALUES = 12;

function formatToolParametersSummary(
	parameters:
		| {
				properties?: Record<string, unknown>;
				required?: string[];
		  }
		| undefined,
): string {
	const properties = parameters?.properties;
	if (!properties || typeof properties !== "object") return "";
	const required = new Set(parameters?.required ?? []);
	return Object.entries(properties)
		.map(([key, spec]) => {
			const obj =
				spec && typeof spec === "object"
					? (spec as {
							type?: unknown;
							enum?: unknown;
							description?: unknown;
						})
					: undefined;
			const type = typeof obj?.type === "string" ? obj.type : "any";
			let enumPart = "";
			if (Array.isArray(obj?.enum)) {
				const values = obj.enum
					.filter(
						(item): item is string | number | boolean =>
							typeof item === "string" ||
							typeof item === "number" ||
							typeof item === "boolean",
					)
					.map((item) => String(item).trim())
					.filter((item) => item.length > 0);
				if (values.length > 0) {
					const sliced = values.slice(0, MAX_PARAM_ENUM_VALUES);
					const ellipsis = values.length > MAX_PARAM_ENUM_VALUES ? "|..." : "";
					enumPart = `(enum:${sliced.join("|")}${ellipsis})`;
				}
			}
			let descPart = "";
			if (typeof obj?.description === "string") {
				const normalized = obj.description
					.replace(/\s+/g, " ")
					.trim()
					.slice(0, MAX_PARAM_DESCRIPTION_CHARS);
				if (normalized.length > 0) {
					descPart = ` [${normalized}]`;
				}
			}
			return `${key}${required.has(key) ? "" : "?"}:${type}${enumPart}${descPart}`;
		})
		.join(", ");
}

export function formatRegisteredAppToolsForInstructions(
	registry: Pick<typeof appRegistry, "list"> = appRegistry,
): string {
	const apps: AppDescriptor[] = registry.list();
	const blocks: string[] = [];
	for (const app of apps) {
		if (app.source === "installed" && app.storeSignatureVerified === false) {
			continue;
		}
		const tools = (app.tools ?? []).filter(
			(tool) =>
				tool.tier !== 3 &&
				typeof tool.name === "string" &&
				tool.name.length > 0 &&
				!RESERVED_SPECIALIZED_TOOLS.has(tool.name),
		);
		if (tools.length === 0) continue;
		const lines = [`[${app.name} (${app.id})]`];
		for (const tool of tools) {
			const params = formatToolParametersSummary(tool.parameters);
			const desc = (tool.description ?? "")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, MAX_TOOL_DESCRIPTION_CHARS);
			lines.push(
				desc
					? `- ${tool.name}(${params}): ${desc}`
					: `- ${tool.name}(${params})`,
			);
		}
		blocks.push(lines.join("\n"));
	}
	if (blocks.length === 0) return "";
	const joined = blocks.join("\n");
	return joined.length > MAX_APP_TOOLS_SECTION_CHARS
		? `${joined.slice(0, MAX_APP_TOOLS_SECTION_CHARS)}…`
		: joined;
}

export function buildVivariAppAndBgmInstructions(
	registry: Pick<typeof appRegistry, "list"> = appRegistry,
): string {
	const lines = [
		`- YouTube BGM (${SKILL_YOUTUBE_BGM.name}): {"operation":"app_tool","tool":"${SKILL_YOUTUBE_BGM.name}","args":{"action":"${BGM_ACTIONS.slice(0, 6).join("|")}|status|volume|...","query":"..."}} (or "ax_tool"). To switch/change songs immediately, pass "replace": true (e.g., {"action":"play","query":"...","replace":true}). ALWAYS call ${SKILL_YOUTUBE_BGM.name} for YouTube BGM/music requests.`,
		`- App Launcher (${SKILL_OPEN_APP.name}): {"operation":"app_tool","tool":"${SKILL_OPEN_APP.name}","args":{"appId":"land.naia.word","filePath":"docs/sample.hwpx"}} (or "ax_tool"). Open an allowlisted installed or built-in Naia app (such as 'land.naia.word' with an optional workspace-relative .docx/.hwpx/.hwp filePath) so its tools and live context become active.`,
		'- Installed / Active App Tools: {"operation":"app_tool","tool":"<tool_name>","args":{...}} (also accepted via operation "ax_tool"). When an app is open or installed and provides a tool matching the user request (e.g., tarot draw, character card, slides, office), ALWAYS call the app tool rather than answering in plain text alone.',
	];
	const appToolsSummary = formatRegisteredAppToolsForInstructions(registry);
	if (appToolsSummary) {
		lines.push("", "Registered App Tools:", appToolsSummary);
	}
	return lines.join("\n");
}

interface ActiveTurn {
	requestId: string;
	sessionId: string;
	userContent: string;
	userTimestamp: number;
	assistantReply: string;
	activeMessageItemId: string | null;
	pendingRetryReset: boolean;
	conversationsDir: string;
	threadId: string | null;
	turnId: string | null;
	cancelled: boolean;
	startedAt: number;
	usedCodeExecutor: boolean;
	gatewayRequestIds: Set<string>;
	activeToolStarts: Map<string, { toolName: string; startedAt: number }>;
	reasoningBuffer: string;
	recordedItemEvents: Set<string>;
	workspace: AbortController;
	pendingWrite?: {
		toolCallId: string;
		resolve: (approval: boolean | AbortSignal) => void;
	};
}

function textOfContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((part) =>
				part && typeof part === "object" && "text" in part
					? String((part as { text?: unknown }).text ?? "")
					: "",
			)
			.join("");
	}
	return "";
}

function lastUserText(messages: unknown): string {
	if (!Array.isArray(messages)) return "";
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index] as { role?: unknown; content?: unknown };
		if (message?.role === "user") return textOfContent(message.content);
	}
	return "";
}

const MAX_SEED_HISTORY_MESSAGES = 10;
const MAX_SEED_HISTORY_CHARS = 6000;

export function formatVivariPriorConversationHistory(
	messages: unknown,
	maxMessages: number = MAX_SEED_HISTORY_MESSAGES,
	maxChars: number = MAX_SEED_HISTORY_CHARS,
): string {
	if (!Array.isArray(messages) || messages.length === 0) return "";
	let lastUserIdx = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i] as { role?: unknown };
		if (msg?.role === "user") {
			lastUserIdx = i;
			break;
		}
	}
	if (lastUserIdx <= 0) return "";
	const candidates: Array<{ role: "User" | "Assistant"; text: string }> = [];
	for (let i = 0; i < lastUserIdx; i++) {
		const msg = messages[i] as { role?: unknown; content?: unknown };
		if (msg?.role !== "user" && msg?.role !== "assistant") continue;
		const trimmed = textOfContent(msg.content).trim();
		if (!trimmed) continue;
		candidates.push({
			role: msg.role === "user" ? "User" : "Assistant",
			text: trimmed,
		});
	}
	if (candidates.length === 0) return "";
	const recent = candidates.slice(-maxMessages);
	const selected: string[] = [];
	let totalChars = 0;
	for (let i = recent.length - 1; i >= 0; i--) {
		const entry = recent[i];
		const line = `${entry.role}: ${entry.text}`;
		const separatorCost = selected.length > 0 ? 1 : 0;
		if (totalChars + separatorCost + line.length <= maxChars) {
			selected.unshift(line);
			totalChars += separatorCost + line.length;
		} else {
			const remaining = maxChars - totalChars - separatorCost;
			if (selected.length === 0 && remaining > 20) {
				selected.unshift(`${line.slice(0, remaining - 1)}…`);
			}
			break;
		}
	}
	if (selected.length === 0) return "";
	return `[Recent Conversation History]\n${selected.join("\n")}`;
}

function idFrom(value: unknown, key: string): string | null {
	const inner = (value as Record<string, unknown> | null)?.[key] as
		| { id?: unknown }
		| undefined;
	return typeof inner?.id === "string" ? inner.id : null;
}

export function createVivariCodexEngine(
	deps: VivariCodexEngineDeps,
): VivariCodexEngine {
	const now = deps.now ?? (() => Date.now());
	const setTimer =
		deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
	const clearTimer =
		deps.clearTimer ??
		((handle: unknown) =>
			clearTimeout(handle as ReturnType<typeof setTimeout>));

	let server: CodexAppServerLike | null = null;
	let serverToken: string | null = null;
	let sessionAccountId: string | null = null;
	let threadId: string | null = null;
	let threadConversationId: string | null = null;
	let threadBaseInstructions: string | null = null;
	let threadDeveloperInstructions: string | undefined = undefined;
	let pendingThreadReset = false;
	let expiryTimer: unknown = null;
	let active: ActiveTurn | null = null;
	let disposed = false;
	let expiredToken: string | null = null;

	function resolveConversationId(): string | null {
		try {
			const raw = deps.getConversationId?.();
			return typeof raw === "string" && raw.trim().length > 0
				? raw.trim()
				: null;
		} catch {
			return null;
		}
	}

	function resetConversationThread(): void {
		if (active) {
			pendingThreadReset = true;
			return;
		}
		threadId = null;
		threadConversationId = null;
		threadBaseInstructions = null;
		threadDeveloperInstructions = undefined;
		pendingThreadReset = false;
		resetVivariSessionForNewConversation();
	}

	function accountOf(session: VivariLoginSession): string | null {
		return typeof session.accountId === "string" && session.accountId
			? session.accountId
			: null;
	}
	let nextWriteId = 0;

	function emitChunk(chunk: Record<string, unknown>): void {
		deps.emit("agent_response", JSON.stringify(chunk));
	}

	function emitError(requestId: string, code: string, message: string): void {
		emitChunk({ type: "error", requestId, code, message });
	}

	function publishRecord(turn: ActiveTurn, outcome: VivariCodexTurnOutcome): void {
		deps.onTurnRecord?.({
			requestId: turn.requestId,
			engine: "vivari-codex",
			origin: deps.origin,
			outcome,
			usedCodeExecutor: turn.usedCodeExecutor,
			...(turn.gatewayRequestIds.size > 0
				? { gatewayRequestIds: [...turn.gatewayRequestIds] }
				: {}),
			startedAt: turn.startedAt,
			endedAt: now(),
		});
	}

	function recordDirect(
		requestId: string,
		outcome: VivariCodexTurnOutcome,
	): void {
		const stamp = now();
		deps.onTurnRecord?.({
			requestId,
			engine: "vivari-codex",
			origin: deps.origin,
			outcome,
			usedCodeExecutor: false,
			startedAt: stamp,
			endedAt: stamp,
		});
	}

	/**
	 * Settles the running turn with exactly one public record. Returns the
	 * settled turn so callers can still emit its final chunk.
	 */
	function settleActive(outcome: VivariCodexTurnOutcome): ActiveTurn | null {
		const turn = active;
		if (!turn) return null;
		active = null;
		registerVivariCancelHandler(null);
		turn.workspace.abort();
		turn.pendingWrite?.resolve(false);
		publishRecord(turn, outcome);
		return turn;
	}

	function workspaceWriteApproval(
		owner: CodexAppServerLike,
	): VivariWorkspaceWriteApproval {
		return async (change, payload) => {
			const turn = active;
			if (owner !== server || !turn?.threadId || turn.pendingWrite)
				return false;
			return new Promise((resolve, reject) => {
				const toolCallId = `vivari-write-${++nextWriteId}`;
				turn.pendingWrite = { toolCallId, resolve };
				setVivariSessionState({
					status: "waiting_approval",
					activeRequestId: turn.requestId,
				});
				recordVivariSessionEvent({
					kind: "approval_request",
					summary: `Write approval requested: ${change.path}`,
					detail: change.path,
					timestamp: now(),
				});
				try {
					emitChunk({
						type: "approval_request",
						requestId: turn.requestId,
						toolCallId,
						toolName: VIVARI_WORKSPACE_WRITE_TOOL,
						args: { scope: change.scope, path: change.path, ...payload },
						tier: 2,
						description: change.path,
					});
				} catch (error) {
					turn.pendingWrite = undefined;
					setVivariSessionState({
						status: "running",
						activeRequestId: turn.requestId,
					});
					reject(error);
				}
			});
		};
	}

	function respondToWorkspaceWrite(
		requestId: string,
		toolCallId: unknown,
		decision: unknown,
	): void {
		reconcileSession(deps.getSession());
		const turn = active;
		const pending = turn?.pendingWrite;
		if (
			!turn ||
			!pending ||
			turn.requestId !== requestId ||
			pending.toolCallId !== toolCallId ||
			(decision !== "approve" && decision !== "reject")
		)
			return;
		turn.pendingWrite = undefined;
		setVivariSessionState({
			status: "running",
			activeRequestId: turn.requestId,
		});
		recordVivariSessionEvent({
			kind: "workspace_rpc",
			summary: `Write ${decision === "approve" ? "approved" : "rejected"}: ${String(toolCallId)}`,
			timestamp: now(),
		});
		pending.resolve(decision === "approve" ? turn.workspace.signal : false);
	}

	function interrupt(
		target: CodexAppServerLike,
		thread: string | null,
		turn: string | null,
	): Promise<void> {
		if (!thread || !turn) return Promise.resolve();
		return target
			.request({
				method: "turn/interrupt",
				params: { threadId: thread, turnId: turn },
			})
			.then(
				() => undefined,
				() => undefined,
			);
	}

	const TEARDOWN_OUTCOMES: Record<string, VivariCodexTurnOutcome> = {
		vivari_codex_session_expired: "session-expired",
		vivari_codex_logged_out: "logged-out",
		vivari_codex_session_changed: "session-changed",
		vivari_codex_interrupted: "interrupted",
	};

	function teardown(code: string, message: string): void {
		const target = server;
		const turn = settleActive(TEARDOWN_OUTCOMES[code] ?? "failed");
		if (expiryTimer !== null) clearTimer(expiryTimer);
		expiryTimer = null;
		server = null;
		serverToken = null;
		sessionAccountId = null;
		threadId = null;
		threadConversationId = null;
		threadBaseInstructions = null;
		threadDeveloperInstructions = undefined;
		pendingThreadReset = false;
		registerVivariCancelHandler(null);
		if (code === "vivari_codex_guest_exited") {
			setVivariSessionState({ status: "exited", activeRequestId: null });
			recordVivariSessionEvent({
				kind: "guest_exited",
				summary: message,
				timestamp: now(),
			});
		} else if (code === "vivari_codex_interrupted") {
			setVivariSessionState({ status: "idle", activeRequestId: null });
			if (turn) {
				recordVivariSessionEvent({
					kind: "turn_complete",
					summary: message,
					timestamp: now(),
				});
			}
		} else if (target || turn) {
			setVivariSessionState({ status: "error", activeRequestId: null });
			recordVivariSessionEvent({
				kind: "error",
				summary: `${code}: ${message}`,
				timestamp: now(),
			});
		}
		target?.revokeSession?.();
		if (turn) {
			turn.cancelled = true;
			emitError(turn.requestId, code, message);
		}
		if (!target) return;
		const dispose = () => {
			try {
				target.free();
			} catch {
				// already freed
			}
		};
		if (target.revokeSession) {
			dispose();
			return;
		}
		void interrupt(target, turn?.threadId ?? null, turn?.turnId ?? null).then(
			dispose,
		);
	}

	function flushReasoningBuffer(turn: ActiveTurn, force: boolean): void {
		const REASONING_CHUNK_LIMIT = 120;
		while (turn.reasoningBuffer.includes("\n")) {
			const nlIdx = turn.reasoningBuffer.indexOf("\n");
			const line = turn.reasoningBuffer.slice(0, nlIdx).trim();
			turn.reasoningBuffer = turn.reasoningBuffer.slice(nlIdx + 1);
			if (line) {
				recordVivariSessionEvent({
					kind: "reasoning",
					summary: `💭 ${line}`,
					timestamp: now(),
				});
			}
		}
		if (!force && turn.reasoningBuffer.length >= REASONING_CHUNK_LIMIT) {
			const chunk = turn.reasoningBuffer.trim();
			turn.reasoningBuffer = "";
			if (chunk) {
				recordVivariSessionEvent({
					kind: "reasoning",
					summary: `💭 ${chunk}`,
					timestamp: now(),
				});
			}
			return;
		}
		if (force) {
			const rest = turn.reasoningBuffer.trim();
			turn.reasoningBuffer = "";
			if (rest) {
				recordVivariSessionEvent({
					kind: "reasoning",
					summary: `💭 ${rest}`,
					timestamp: now(),
				});
			}
		}
	}

	function extractItemDetailSummary(item: Record<string, unknown>): string | undefined {
		const sources: Record<string, unknown>[] = [item];
		for (const key of ["arguments", "input", "params", "args"] as const) {
			const val = item[key];
			if (val && typeof val === "object" && !Array.isArray(val)) {
				sources.push(val as Record<string, unknown>);
			} else if (typeof val === "string" && val.trim().startsWith("{")) {
				try {
					const parsed = JSON.parse(val);
					if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
						sources.push(parsed as Record<string, unknown>);
					}
				} catch {
					// ignore
				}
			}
		}
		for (const src of sources) {
			for (const k of ["path", "filePath", "docPath", "outputPath", "targetPath"] as const) {
				const v = src[k];
				if (typeof v === "string" && v.trim()) return v.trim();
			}
		}
		for (const src of sources) {
			for (const k of ["title", "query", "command"] as const) {
				const v = src[k];
				if (typeof v === "string" && v.trim()) {
					const norm = v.replace(/\s+/g, " ").trim();
					return norm.length > 80 ? `${norm.slice(0, 79)}…` : norm;
				}
			}
		}
		return undefined;
	}

	function extractFileChangePaths(item: Record<string, unknown>): string[] {
		const out: string[] = [];
		const addPath = (p: unknown) => {
			if (typeof p === "string" && p.trim() && !out.includes(p.trim())) {
				out.push(p.trim());
			}
		};
		if (Array.isArray(item.changes)) {
			for (const entry of item.changes) {
				if (typeof entry === "string") addPath(entry);
				else if (entry && typeof entry === "object") {
					addPath((entry as Record<string, unknown>).path);
					addPath((entry as Record<string, unknown>).filePath);
				}
			}
		}
		if (Array.isArray(item.files)) {
			for (const entry of item.files) {
				if (typeof entry === "string") addPath(entry);
				else if (entry && typeof entry === "object") {
					addPath((entry as Record<string, unknown>).path);
				}
			}
		}
		addPath(item.path);
		addPath(item.filePath);
		return out;
	}

	function handleEvent(owner: CodexAppServerLike, event: CodexEvent): void {
		if (owner === server && event.method === "guest/exited") {
			teardown("vivari_codex_guest_exited", "Vivari Codex guest exited");
			return;
		}
		const turn = active;
		if (owner !== server || !turn || turn.cancelled) return;
		const params = event.params ?? {};
		if (turn.threadId && params.threadId && params.threadId !== turn.threadId) {
			return;
		}
		if (event.method === "guest/gatewayUnauthorized") {
			expiredToken = serverToken;
			teardown("vivari_codex_session_expired", "Login session expired; Codex engine stopped");
			return;
		}
		if (event.method === "guest/gatewayRequest") {
			const { requestId } = params;
			if (typeof requestId === "string" && VIVARI_GATEWAY_REQUEST_ID.test(requestId)) {
				turn.gatewayRequestIds.add(requestId);
			}
			recordVivariSessionEvent({
				kind: "gateway_request",
				summary:
					typeof requestId === "string"
						? `Gateway request ${requestId}`
						: "Gateway request",
				timestamp: now(),
			});
			return;
		}
		if (event.method === "guest/workspaceUsed") {
			turn.usedCodeExecutor = true;
			recordVivariSessionEvent({
				kind: "workspace_rpc",
				summary: "Workspace RPC accessed",
				timestamp: now(),
			});
			return;
		}
		if (event.method === "guest/toolStart") {
			const toolCallId =
				typeof params.toolCallId === "string" && params.toolCallId.trim()
					? params.toolCallId.trim()
					: `tool-${now()}`;
			const toolName =
				typeof params.toolName === "string" && params.toolName.trim()
					? params.toolName.trim()
					: "tool";
			const args =
				params.args &&
				typeof params.args === "object" &&
				!Array.isArray(params.args)
					? (params.args as Record<string, unknown>)
					: {};
			const detail =
				typeof params.detail === "string"
					? params.detail
					: typeof args.path === "string"
						? args.path
						: undefined;
			const startedAt = now();
			turn.activeToolStarts.set(toolCallId, { toolName, startedAt });
			recordVivariSessionEvent({
				kind: "tool_call",
				summary: formatVivariToolStartLog(toolName, startedAt, detail),
				...(detail ? { detail } : {}),
				timestamp: startedAt,
			});
			emitChunk({
				type: "tool_use",
				requestId: turn.requestId,
				toolCallId,
				toolName,
				args,
			});
			return;
		}
		if (event.method === "guest/toolEnd") {
			const toolCallId =
				typeof params.toolCallId === "string" && params.toolCallId.trim()
					? params.toolCallId.trim()
					: "";
			const prev = toolCallId ? turn.activeToolStarts.get(toolCallId) : undefined;
			if (toolCallId) turn.activeToolStarts.delete(toolCallId);
			const toolName =
				typeof params.toolName === "string" && params.toolName.trim()
					? params.toolName.trim()
					: prev?.toolName ?? "tool";
			const success = params.success !== false;
			const finishedAt = now();
			const durationMs =
				prev !== undefined ? Math.max(0, finishedAt - prev.startedAt) : 0;
			recordVivariSessionEvent({
				kind: "tool_result",
				summary: formatVivariToolEndLog(toolName, finishedAt, durationMs, success),
				timestamp: finishedAt,
			});
			if (toolCallId) {
				emitChunk({
					type: "tool_result",
					requestId: turn.requestId,
					toolCallId,
					success,
					output: typeof params.output === "string" ? params.output : "",
				});
			}
			return;
		}
		if (
			event.method === "item/reasoning/summaryTextDelta" ||
			event.method === "item/reasoning/textDelta"
		) {
			if (turn.turnId && params.turnId && params.turnId !== turn.turnId) return;
			const delta =
				typeof params.delta === "string"
					? params.delta
					: typeof params.text === "string"
						? params.text
						: "";
			if (delta) {
				turn.reasoningBuffer += delta;
				flushReasoningBuffer(turn, false);
			}
			return;
		}
		if (event.method === "item/started" || event.method === "item/completed") {
			if (turn.turnId && params.turnId && params.turnId !== turn.turnId) return;
			const rawItem =
				params.item && typeof params.item === "object" && !Array.isArray(params.item)
					? (params.item as Record<string, unknown>)
					: params;
			const rawType = typeof rawItem.type === "string" ? rawItem.type : "";
			const itemId = typeof rawItem.id === "string" ? rawItem.id : "";
			const isCompleted = event.method === "item/completed";

			if (rawType === "reasoning") {
				if (isCompleted) {
					const hadBuffer = turn.reasoningBuffer.trim().length > 0;
					flushReasoningBuffer(turn, true);
					if (!hadBuffer) {
						const summaryVal = rawItem.summary;
						let fallbackText = "";
						if (typeof rawItem.text === "string" && rawItem.text.trim()) {
							fallbackText = rawItem.text.trim();
						} else if (Array.isArray(summaryVal)) {
							fallbackText = summaryVal
								.map((s) =>
									typeof s === "string"
										? s
										: s && typeof s === "object" && typeof (s as { text?: unknown }).text === "string"
											? (s as { text: string }).text
											: "",
								)
								.filter(Boolean)
								.join(" ")
								.trim();
						}
						if (fallbackText) {
							recordVivariSessionEvent({
								kind: "reasoning",
								summary: `💭 ${fallbackText}`,
								timestamp: now(),
							});
						}
					}
				}
				return;
			}
			if (rawType === "commandExecution" || rawType === "command_execution") {
				const dedupeKey = itemId ? `command:${itemId}` : "";
				if (dedupeKey && turn.recordedItemEvents.has(dedupeKey)) return;
				const cmdRaw = rawItem.command;
				const cmdStr =
					typeof cmdRaw === "string"
						? cmdRaw.trim()
						: Array.isArray(cmdRaw)
							? cmdRaw.map((part) => String(part)).join(" ").trim()
							: "";
				if (cmdStr) {
					if (dedupeKey) turn.recordedItemEvents.add(dedupeKey);
					recordVivariSessionEvent({
						kind: "command",
						summary: `$ ${cmdStr}`,
						detail: cmdStr,
						timestamp: now(),
					});
				}
				return;
			}
			if (rawType === "fileChange" || rawType === "file_change") {
				const dedupeKey = itemId ? `file_change:${itemId}` : "";
				if (dedupeKey && turn.recordedItemEvents.has(dedupeKey)) return;
				const paths = extractFileChangePaths(rawItem);
				if (paths.length > 0 || isCompleted) {
					if (dedupeKey) turn.recordedItemEvents.add(dedupeKey);
					const list = paths.join(", ");
					recordVivariSessionEvent({
						kind: "file_change",
						summary: list ? `✏️ 파일 변경: ${list}` : "✏️ 파일 변경",
						...(list ? { detail: list } : {}),
						timestamp: now(),
					});
				}
				return;
			}
			if (rawType === "mcpToolCall" || rawType === "mcp_tool_call") {
				const dedupeKey = itemId ? `mcp:${itemId}` : "";
				if (dedupeKey && turn.recordedItemEvents.has(dedupeKey)) return;
				const toolName =
					typeof rawItem.tool === "string" && rawItem.tool.trim()
						? rawItem.tool.trim()
						: typeof rawItem.name === "string" && rawItem.name.trim()
							? rawItem.name.trim()
							: "mcp_tool";
				const detail = extractItemDetailSummary(rawItem);
				if (dedupeKey) turn.recordedItemEvents.add(dedupeKey);
				recordVivariSessionEvent({
					kind: "tool_call",
					summary: formatVivariToolStartLog(toolName, now(), detail),
					...(detail ? { detail } : {}),
					timestamp: now(),
				});
				return;
			}
			return;
		}
		if (event.method === "item/agentMessage/delta") {
			if (turn.turnId && params.turnId && params.turnId !== turn.turnId) return;
			if (typeof params.delta === "string" && params.delta.length > 0) {
				const itemId =
					typeof params.itemId === "string" && params.itemId.length > 0
						? params.itemId
						: null;
				let deltaText = params.delta;
				if (
					itemId &&
					turn.activeMessageItemId &&
					itemId !== turn.activeMessageItemId &&
					turn.assistantReply.length > 0
				) {
					if (
						deltaText.trim().length > 0 &&
						deltaText.trim() === turn.assistantReply.trim()
					) {
						return;
					}
					if (
						!turn.assistantReply.endsWith("\n") &&
						!deltaText.startsWith("\n")
					) {
						deltaText = `\n\n${deltaText}`;
					}
				}
				if (itemId) {
					turn.activeMessageItemId = itemId;
				}
				const reset = turn.pendingRetryReset;
				if (reset) {
					turn.pendingRetryReset = false;
				}
				turn.assistantReply += deltaText;
				emitChunk({
					type: "text",
					requestId: turn.requestId,
					text: deltaText,
					...(reset ? { reset: true } : {}),
				});
			}
			return;
		}
		if (event.method === "turn/completed") {
			const result = params.turn as
				| { id?: string; status?: string; error?: { message?: string } }
				| undefined;
			if (turn.turnId && result?.id && result.id !== turn.turnId) return;
			flushReasoningBuffer(turn, true);
			const outcome: VivariCodexTurnOutcome =
				result?.status === "failed"
					? "failed"
					: result?.status === "interrupted"
						? "interrupted"
						: "completed";
			const settled = settleActive(outcome);
			if (!settled) return;
			if (outcome === "failed") {
				setVivariSessionState({ status: "error", activeRequestId: null });
				recordVivariSessionEvent({
					kind: "error",
					summary: `Codex turn failed: ${result?.error?.message ?? "unknown"}`,
					timestamp: now(),
				});
				emitError(
					settled.requestId,
					"vivari_codex_turn_failed",
					`Codex turn failed: ${result?.error?.message ?? "unknown"}`,
				);
			} else if (outcome === "interrupted") {
				setVivariSessionState({ status: "idle", activeRequestId: null });
				recordVivariSessionEvent({
					kind: "turn_complete",
					summary: `Turn interrupted (${settled.requestId})`,
					timestamp: now(),
				});
				emitError(
					settled.requestId,
					"vivari_codex_interrupted",
					"Codex turn interrupted",
				);
			} else {
				setVivariSessionState({ status: "idle", activeRequestId: null });
				recordVivariSessionEvent({
					kind: "turn_complete",
					summary: `Turn completed (${settled.requestId})`,
					timestamp: now(),
				});
				if (
					settled.userContent.trim().length > 0 &&
					settled.assistantReply.trim().length > 0
				) {
					const persist =
						deps.appendConversationMessages ?? appendWebConversationMessages;
					const replyTimestamp = Math.max(now(), settled.userTimestamp);
					void Promise.resolve()
						.then(() =>
							persist(
								settled.sessionId,
								[
									{
										role: "user",
										content: settled.userContent,
										timestamp: settled.userTimestamp,
									},
									{
										role: "assistant",
										content: settled.assistantReply,
										timestamp: replyTimestamp,
									},
								],
								deps.fs ?? getWebFs(),
								settled.conversationsDir,
							),
						)
						.catch((err) => {
							Logger.warn("VivariCodex", "failed to persist conversation turn", {
								error: String(err),
							});
						});
				}
				requestWebCreditRefresh();
				emitChunk({
					type: "finish",
					requestId: settled.requestId,
					engine: "vivari-codex",
					origin: deps.origin,
				});
			}
			return;
		}
		if (event.method === "error") {
			if (params.willRetry === true) {
				if (turn.assistantReply.length > 0) {
					turn.pendingRetryReset = true;
				}
				turn.assistantReply = "";
				turn.activeMessageItemId = null;
				return;
			}
			const error = params.error as { message?: string } | undefined;
			const settled = settleActive("failed");
			if (!settled) return;
			setVivariSessionState({ status: "error", activeRequestId: null });
			recordVivariSessionEvent({
				kind: "error",
				summary: `Codex app-server error: ${error?.message ?? "unknown"}`,
				timestamp: now(),
			});
			emitError(
				settled.requestId,
				"vivari_codex_server_error",
				`Codex app-server error: ${error?.message ?? "unknown"}`,
			);
		}
	}

	function ensureServer(session: VivariLoginSession): CodexAppServerLike {
		if (
			server &&
			serverToken === session.token &&
			sessionAccountId === accountOf(session)
		)
			return server;
		if (server) {
			const stale = server;
			server = null;
			threadId = null;
			threadConversationId = null;
			threadBaseInstructions = null;
			threadDeveloperInstructions = undefined;
			pendingThreadReset = false;
			if (expiryTimer !== null) clearTimer(expiryTimer);
			expiryTimer = null;
			try {
				stale.free();
			} catch {
				// already freed
			}
		}
		const created = deps.createAppServer(session.token);
		server = created;
		serverToken = session.token;
		sessionAccountId = accountOf(session);
		created.setEventHandler((event) => handleEvent(created, event));
		created.setWorkspaceWriteApproval?.(workspaceWriteApproval(created));
		created.setSessionOptions({
			cwd: "/workspace",
			instructions: { developer: VIVARI_DEVELOPER_INSTRUCTIONS },
		});
		if (deps.codeExecutor) {
			const codeExecutor = deps.codeExecutor;
			let execSeq = 0;
			created.set_code_executor(async (requestJson) => {
				if (created === server && active) active.usedCodeExecutor = true;
				const execSessionId = `exec-${++execSeq}`;
				const execStartedAt = now();
				upsertVivariSession({
					id: execSessionId,
					name: execSessionId,
					kind: "vivari-shell",
					status: "running",
					turnCount: 1,
					startedAt: execStartedAt,
					lastEventAt: execStartedAt,
					activeRequestId: active?.requestId ?? null,
				});
				recordVivariSessionEvent({
					kind: "code_exec",
					summary: `Code execution started (${execSessionId})`,
					timestamp: execStartedAt,
				});
				recordVivariSessionEvent({
					sessionId: execSessionId,
					kind: "code_exec",
					summary: "Code execution started",
					timestamp: execStartedAt,
				});
				try {
					const rawResult = await codeExecutor(requestJson);
					let parsed: { output?: unknown; error_text?: unknown } | null = null;
					try {
						parsed = JSON.parse(rawResult) as {
							output?: unknown;
							error_text?: unknown;
						};
					} catch {
						parsed = null;
					}
					const finishedAt = now();
					if (parsed && typeof parsed.error_text === "string" && parsed.error_text) {
						const summary = sanitizeVivariMonitorText(parsed.error_text, 160);
						recordVivariSessionEvent({
							kind: "code_exec",
							summary: `Code execution failed: ${summary}`,
							timestamp: finishedAt,
						});
						recordVivariSessionEvent({
							kind: "stderr",
							summary,
							timestamp: finishedAt,
						});
						recordVivariSessionEvent({
							sessionId: execSessionId,
							kind: "stderr",
							summary,
							timestamp: finishedAt,
						});
						setVivariSessionState(
							{ status: "error", activeRequestId: null, lastEventAt: finishedAt },
							execSessionId,
						);
					} else {
						const outPreview =
							parsed && typeof parsed.output === "string" && parsed.output.trim()
								? sanitizeVivariMonitorText(parsed.output, 140)
								: "";
						const msg = outPreview
							? `Code execution exit 0: ${outPreview}`
							: "Code execution exit 0";
						recordVivariSessionEvent({
							kind: "code_exec",
							summary: msg,
							timestamp: finishedAt,
						});
						recordVivariSessionEvent({
							sessionId: execSessionId,
							kind: "code_exec",
							summary: msg,
							timestamp: finishedAt,
						});
						setVivariSessionState(
							{ status: "exited", activeRequestId: null, lastEventAt: finishedAt },
							execSessionId,
						);
					}
					return rawResult;
				} catch (error) {
					const errAt = now();
					const errSummary = `Code executor error: ${error instanceof Error ? error.message : String(error)}`;
					recordVivariSessionEvent({
						kind: "error",
						summary: errSummary,
						timestamp: errAt,
					});
					recordVivariSessionEvent({
						sessionId: execSessionId,
						kind: "error",
						summary: errSummary,
						timestamp: errAt,
					});
					setVivariSessionState(
						{ status: "error", activeRequestId: null, lastEventAt: errAt },
						execSessionId,
					);
					throw error;
				}
			});
		}
		if (typeof session.expiresAt === "number") {
			expiryTimer = setTimer(
				() => {
					expiryTimer = null;
					teardown(
						"vivari_codex_session_expired",
						"Login session expired; Codex engine stopped",
					);
				},
				Math.max(0, session.expiresAt - now()),
			);
		}
		return created;
	}

	async function runTurn(
		turn: ActiveTurn,
		target: CodexAppServerLike,
		text: string,
		model?: string,
		priorHistory?: string,
	): Promise<void> {
		try {
			let nextBase: string | null = null;
			if (deps.buildBaseInstructions) {
				try {
					const builtBase = await deps.buildBaseInstructions();
					if (target !== server || active !== turn) return;
					nextBase =
						typeof builtBase === "string" && builtBase.trim().length > 0
							? builtBase
							: null;
				} catch (error) {
					Logger.warn(
						"VivariCodex",
						"buildBaseInstructions failed; falling back to previous threadBaseInstructions",
						{ error: error instanceof Error ? error.message : String(error) },
					);
					nextBase = threadBaseInstructions;
				}
				if (threadId && nextBase !== threadBaseInstructions) {
					threadId = null;
				}
			}
			let nextDeveloper: string | undefined;
			if (deps.buildInstructions) {
				try {
					const builtDev = await deps.buildInstructions();
					if (target !== server || active !== turn) return;
					if (typeof builtDev === "string" && builtDev.trim().length > 0) {
						nextDeveloper = builtDev;
					}
				} catch {
					// Keep previous/default instructions if dynamic instruction build fails.
					nextDeveloper = threadDeveloperInstructions;
				}
				if (threadId && nextDeveloper !== threadDeveloperInstructions) {
					threadId = null;
				}
			}
			const nextConversationId = resolveConversationId();
			if (
				pendingThreadReset ||
				(threadId !== null && nextConversationId !== threadConversationId)
			) {
				threadId = null;
				threadConversationId = null;
				threadBaseInstructions = null;
				threadDeveloperInstructions = undefined;
				pendingThreadReset = false;
			}
			const startingNewThread = !threadId;
			if (!threadId) {
				if (deps.buildBaseInstructions || nextDeveloper) {
					target.setSessionOptions({
						cwd: "/workspace",
						instructions: {
							...(deps.buildBaseInstructions ? { base: nextBase } : {}),
							...(nextDeveloper ? { developer: nextDeveloper } : {}),
						},
					});
				}
				const started = await target.request({
					method: "thread/start",
					params: model ? { model } : {},
				});
				if (target !== server || active !== turn) return;
				threadId = idFrom(started, "thread");
				if (!threadId) throw new Error("thread/start returned no thread id");
				threadBaseInstructions = nextBase;
				threadDeveloperInstructions = nextDeveloper;
				threadConversationId = nextConversationId;
			}
			turn.threadId = threadId;
			const effectiveText =
				startingNewThread && priorHistory
					? `${priorHistory}\n\n${text}`
					: text;
			const result = await target.request({
				method: "turn/start",
				params: { threadId, input: [{ type: "text", text: effectiveText }], ...(model ? { model } : {}) },
			});
			const turnId = idFrom(result, "turn");
			if (target !== server) return;
			if (!turnId) throw new Error("turn/start returned no turn id");
			turn.turnId = turnId;
			if (turn.cancelled) await interrupt(target, turn.threadId, turnId);
		} catch (error) {
			if (target !== server || active !== turn) return;
			const settled = settleActive("start-failed");
			if (!settled) return;
			setVivariSessionState({ status: "error", activeRequestId: null });
			recordVivariSessionEvent({
				kind: "error",
				summary: `Start failed: ${error instanceof Error ? error.message : String(error)}`,
				timestamp: now(),
			});
			emitError(
				settled.requestId,
				"vivari_codex_start_failed",
				error instanceof Error ? error.message : String(error),
			);
		}
	}

	function startChat(
		requestId: string,
		messages: unknown,
		model?: string,
		sessionId = "default",
		environmentSegments?: unknown,
	): void {
		const session = deps.getSession();
		reconcileSession(session);
		if (active) {
			recordDirect(requestId, "busy-rejected");
			emitError(requestId, "vivari_codex_busy", "A Codex turn is running");
			return;
		}
		if (!session) {
			recordDirect(requestId, "login-required");
			emitError(
				requestId,
				"vivari_codex_login_required",
				"Login is required for the Vivari Codex engine",
			);
			return;
		}
		if (
			session.token === expiredToken ||
			(typeof session.expiresAt === "number" && session.expiresAt <= now())
		) {
			recordDirect(requestId, "session-expired");
			emitError(
				requestId,
				"vivari_codex_session_expired",
				"Login session expired",
			);
			return;
		}
		const text = lastUserText(messages);
		if (!text) {
			recordDirect(requestId, "empty-input");
			emitError(requestId, "vivari_codex_empty_input", "No user message");
			return;
		}
		let target: CodexAppServerLike;
		try {
			target = ensureServer(session);
		} catch (error) {
			recordDirect(requestId, "start-failed");
			emitError(
				requestId,
				"vivari_codex_start_failed",
				error instanceof Error ? error.message : String(error),
			);
			return;
		}
		const startedAt = now();
		const turn: ActiveTurn = {
			requestId,
			sessionId: sessionId.trim() || "default",
			userContent: text,
			userTimestamp: startedAt,
			assistantReply: "",
			activeMessageItemId: null,
			pendingRetryReset: false,
			conversationsDir: (
				deps.resolveConversationsDir ?? resolveWebConversationsDir
			)(),
			threadId: null,
			turnId: null,
			cancelled: false,
			startedAt,
			usedCodeExecutor: false,
			gatewayRequestIds: new Set(),
			activeToolStarts: new Map(),
			reasoningBuffer: "",
			recordedItemEvents: new Set(),
			workspace: new AbortController(),
		};
		const nextConversationId = resolveConversationId();
		if (
			pendingThreadReset ||
			(threadId !== null && nextConversationId !== threadConversationId)
		) {
			threadId = null;
			threadConversationId = null;
			threadBaseInstructions = null;
			threadDeveloperInstructions = undefined;
			pendingThreadReset = false;
			resetVivariSessionForNewConversation();
		}
		active = turn;
		const nextTurnCount = getVivariSessionSnapshot().turnCount + 1;
		setVivariSessionState({
			status: "running",
			activeRequestId: requestId,
			turnCount: nextTurnCount,
			startedAt: turn.startedAt,
		});
		registerVivariCancelHandler(() => cancel(requestId));
		recordVivariSessionEvent({
			kind: "turn_start",
			summary: `Turn started (${requestId})`,
			timestamp: turn.startedAt,
		});
		let liveScreenContext: VivariTurnScreenContext | null = null;
		try {
			liveScreenContext = deps.getScreenContext?.() ?? null;
		} catch {
			liveScreenContext = null;
		}
		const envAppContexts =
			extractAppContextsFromEnvironmentSegments(environmentSegments);
		const mergedContexts: VivariAppContextEntry[] = [
			...(liveScreenContext?.appContexts ?? []),
		];
		const seenTypes = new Set(mergedContexts.map((c) => c.type));
		for (const entry of envAppContexts) {
			if (!seenTypes.has(entry.type)) {
				mergedContexts.push(entry);
				seenTypes.add(entry.type);
			}
		}
		const priorHistory = formatVivariPriorConversationHistory(messages);
		const turnInput = buildVivariCodexTurnInput(
			text,
			{
				activeApp: liveScreenContext?.activeApp ?? null,
				appContexts: mergedContexts,
			},
			startedAt,
		);
		void runTurn(turn, target, turnInput, model, priorHistory);
	}

	function cancel(requestId: string): void {
		const turn = active;
		if (!turn || turn.requestId !== requestId) return;
		if (server?.revokeSession) {
			teardown("vivari_codex_interrupted", "Codex turn interrupted");
			return;
		}
		turn.cancelled = true;
		settleActive("interrupted");
		setVivariSessionState({ status: "idle", activeRequestId: null });
		recordVivariSessionEvent({
			kind: "turn_complete",
			summary: `Turn cancelled (${requestId})`,
			timestamp: now(),
		});
		if (server) void interrupt(server, turn.threadId, turn.turnId);
	}

	function reconcileSession(session: VivariLoginSession | null): void {
		if (expiredToken !== null && session?.token !== expiredToken) expiredToken = null;
		if (!server) return;
		if (!session) {
			teardown("vivari_codex_logged_out", "Logged out; Codex engine stopped");
		} else if (session.token !== serverToken || accountOf(session) !== sessionAccountId) {
			teardown("vivari_codex_session_changed", "Login session changed; Codex engine stopped");
		} else if (typeof session.expiresAt === "number" && session.expiresAt <= now()) {
			teardown("vivari_codex_session_expired", "Login session expired; Codex engine stopped");
		}
	}

	return {
		sendLine(line: string): void {
			if (disposed) return;
			let parsed: {
				type?: unknown;
				requestId?: unknown;
				sessionId?: unknown;
				messages?: unknown;
				environmentSegments?: unknown;
				provider?: { provider?: unknown; model?: unknown };
				toolCallId?: unknown;
				decision?: unknown;
			};
			try {
				parsed = JSON.parse(line);
			} catch {
				return;
			}
			const requestId =
				typeof parsed?.requestId === "string" ? parsed.requestId : "";
			if (parsed?.type === "chat_request") {
				const provider = parsed.provider;
				const model = provider?.provider === "nextain" && typeof provider.model === "string"
					? provider.model.trim()
					: undefined;
				const sessionId =
					typeof parsed.sessionId === "string" && parsed.sessionId.trim()
						? parsed.sessionId.trim()
						: "default";
				startChat(
					requestId,
					parsed.messages,
					model,
					sessionId,
					parsed.environmentSegments,
				);
			} else if (parsed?.type === "cancel_stream") {
				cancel(requestId);
			} else if (parsed?.type === "clear_session") {
				resetConversationThread();
			} else if (parsed?.type === "approval_response") {
				respondToWorkspaceWrite(requestId, parsed.toolCallId, parsed.decision);
			}
		},
		handleAuthChanged(): void {
			reconcileSession(deps.getSession());
		},
		handleNewConversation(): void {
			resetConversationThread();
		},
		activeRequestIds(): string[] {
			return active ? [active.requestId] : [];
		},
		dispose(): void {
			disposed = true;
			expiredToken = null;
			teardown("vivari_codex_interrupted", "Codex engine removed");
		},
	};
}

export function bindVivariCodexAuthLifecycle(
	engine: Pick<VivariCodexEngine, "handleAuthChanged"> &
		Partial<Pick<VivariCodexEngine, "handleNewConversation">>,
	target: {
		addEventListener(type: string, listener: () => void): void;
		removeEventListener(type: string, listener: () => void): void;
	},
): () => void {
	const authListener = () => engine.handleAuthChanged();
	const newConvListener = () => engine.handleNewConversation?.();
	target.addEventListener("naia-web-auth-changed", authListener);
	target.addEventListener("storage", authListener);
	target.addEventListener("naia-web-new-conversation", newConvListener);
	return () => {
		target.removeEventListener("naia-web-auth-changed", authListener);
		target.removeEventListener("storage", authListener);
		target.removeEventListener("naia-web-new-conversation", newConvListener);
	};
}

let scratchCounter = 0;

export function createVivariGuestExecutor(deps: {
	guest: VivariGuestLike;
}): (requestJson: string) => Promise<string> {
	return async (requestJson) => {
		let request: {
			source?: unknown;
			stored_values?: unknown;
			enabled_tools?: unknown;
		};
		try {
			request = JSON.parse(requestJson);
		} catch {
			throw new Error("vivari_executor_invalid:not_json");
		}
		if (
			!request ||
			typeof request !== "object" ||
			typeof request.source !== "string" ||
			(request.stored_values !== undefined &&
				(typeof request.stored_values !== "object" ||
					request.stored_values === null)) ||
			(request.enabled_tools !== undefined &&
				!Array.isArray(request.enabled_tools))
		) {
			throw new Error("vivari_executor_invalid:shape");
		}
		scratchCounter += 1;
		const file = `/tmp/codex-run-${now36()}-${scratchCounter}.js`;
		await deps.guest.writeFile(file, request.source);
		const result = await deps.guest.spawnNode(file);
		if (result.exitCode !== 0) {
			return JSON.stringify({
				error_text: result.stderr || `exit ${result.exitCode}`,
			});
		}
		return JSON.stringify({
			output: result.stdout,
			stored_values: request.stored_values ?? {},
		});
	};
}

function now36(): string {
	return Date.now().toString(36);
}

export interface VivariTerminalCommandDeps {
	fs?: WebFs;
	guest?: VivariGuestLike | null;
	cwd?: string;
	provisionAdk?: (deps: { fs: WebFs }) => Promise<ProvisionWebAdkResult>;
	onOutput?: (chunk: string) => void;
	fetchFn?: typeof fetch;
	openVibe?: (path: string) => void;
	signal?: AbortSignal;
	authorizeWrite?: TerminalWriteApproval;
	webFetchUrl?: string;
}

const VIVARI_TERM_EVAL_PATH = "/tmp/vivari-term-eval.js";
const SHELL_OPERATOR_RE = /(\|\||&&|>>|[|>;])/;

export interface VivariTerminalCommandResult {
	output: string;
	clear?: boolean;
	isError?: boolean;
	attachedSessionId?: string;
	cwd?: string;
	previewUrl?: string;
}

export async function runVivariTerminalCommand(
	commandLine: string,
	deps?: VivariTerminalCommandDeps,
): Promise<VivariTerminalCommandResult> {
	const trimmed = commandLine.trim();
	if (!trimmed) return { output: "" };

	const normalizedCwd = normalizeTerminalWorkspacePath(
		deps?.cwd ?? "/workspace",
		"/workspace",
	);
	const cwd = normalizedCwd.ok ? normalizedCwd.path : "/workspace";
	const spaceIdx = trimmed.indexOf(" ");
	const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
	const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

	if (cmd === "help") {
		return {
			output: [
				"Web built-in commands (run without the Vivari Linux VM):",
				"  help                         Show this help",
				"  clear                        Clear terminal output",
				"  pwd                          Print working directory",
				"  cd [dir]                     Change working directory within /workspace",
				"  ls [path]                    List /workspace mounts or files",
				"  cat <path>                   Read a mounted workspace file",
				"  write <path> <text>          Write text to a mounted workspace file",
				"  curl <url>                   Fetch a web page as text (only -L allowed)",
				"  wget <url> [-O <path>]       Print a web page or save it under /workspace",
				"  doctor [--fix]               Check core ADK entries or restore missing files",
				`  sessions                     List ${AGENT_RUNTIME_NAME} and shell sessions`,
				`  attach <id>                  Focus a session in the ${AGENT_RUNTIME_NAME} monitor`,
				`  status | ps                  Show live ${AGENT_RUNTIME_NAME} status & recent events`,
				"Vivari Linux VM commands (need a booted runtime; run 'boot' first):",
				"  boot                         Boot Vivari Linux VM runtime",
				"  serve [dir] [port]           Start static HTTP server (default: cwd, port 3000)",
				"  ports                        List active forwarded localhost ports",
				"  preview <port|path>          Open localhost port preview or OPFS HTML app",
				"  jobs                         List background processes",
				"  kill <pid>                   Stop a background process",
				"  git <init|status|add|commit|log|diff|branch|checkout|remote|clone|push|pull|config>",
				"  Linux shell                  sh, node, npm, npx, pnpm, python3, pip, tsc, mkdir, rm, ...",
			].join("\n"),
		};
	}

	if (cmd === "doctor") {
		const fs = deps?.fs ?? getWebFs();
		const flags = rest.split(/\s+/).filter(Boolean);
		const shouldFix = flags.includes("--fix");
		const coreEntries: ReadonlyArray<{ label: string; opfsPath: string }> = [
			{ label: "AGENTS.md", opfsPath: `${WEB_ADK_OPFS_DIR}/AGENTS.md` },
			{ label: "adk.json", opfsPath: `${WEB_ADK_OPFS_DIR}/adk.json` },
			{ label: "projects/", opfsPath: `${WEB_ADK_OPFS_DIR}/projects` },
		];
		const lines: string[] = [];
		if (shouldFix) {
			const provisioner =
				deps?.provisionAdk ?? ((pDeps: { fs: WebFs }) => provisionWebAdk(pDeps));
			try {
				const res = await provisioner({ fs });
				if (res.ok) {
					lines.push(
						res.written.length > 0
							? `[FIXED] Restored ${res.written.length} core ADK file(s).`
							: "[OK] Core ADK files already present.",
					);
				} else {
					lines.push(
						`[WARN] ADK restore reported ${res.failed.length} issue(s); ensuring projects/ directory.`,
					);
				}
			} catch (err) {
				lines.push(
					`[WARN] ADK restore skipped (${err instanceof Error ? err.message : String(err)}); ensuring projects/ directory.`,
				);
			}
			await fs.ensureDir(`${WEB_ADK_OPFS_DIR}/projects`);
		}
		let missingCount = 0;
		for (const entry of coreEntries) {
			const ok = await fs.exists(entry.opfsPath);
			if (!ok) missingCount += 1;
			lines.push(`${ok ? "[OK]" : "[MISSING]"} ${entry.label}`);
		}
		lines.push(
			missingCount === 0
				? "Doctor summary: all core ADK entries are healthy."
				: `Doctor summary: ${missingCount} core ADK entry(ies) missing. Run 'doctor --fix' to restore without touching projects/.`,
		);
		return { output: lines.join("\n") };
	}

	if (cmd === "clear") {
		return { output: "", clear: true };
	}

	if (cmd === "pwd") {
		return { output: cwd };
	}

	if (cmd === "sessions" || cmd === "herdr") {
		const snap = getVivariSessionSnapshot();
		const lines = snap.sessions.map((s) => {
			const marker = s.id === snap.selectedSessionId ? "*" : " ";
			return `${marker} ${s.id.padEnd(12)} [${s.kind}] status=${s.status} turns=${s.turnCount} events=${s.events.length} (${s.name})`;
		});
		return {
			output:
				lines.length > 0
					? lines.join("\n")
					: "No active Vivari sessions.",
		};
	}

	if (cmd === "attach") {
		const targetId = rest.split(/\s+/)[0]?.trim();
		if (!targetId) {
			return { output: "Usage: attach <session-id>", isError: true };
		}
		if (!selectVivariSession(targetId)) {
			return {
				output: `Session not found: ${targetId}. Run 'sessions' to list available sessions.`,
				isError: true,
			};
		}
		const target = getVivariSessionSnapshot().sessions.find(
			(s) => s.id === targetId,
		);
		return {
			output: `Attached to session ${targetId} (${target?.name ?? targetId}, status=${target?.status ?? "unknown"})`,
			attachedSessionId: targetId,
		};
	}

	if (cmd === "status" || cmd === "ps") {
		const snap = getVivariSessionSnapshot();
		const lines = [
			`${AGENT_RUNTIME_NAME}: status=${snap.status} turns=${snap.turnCount} activeRequest=${snap.activeRequestId ?? "none"} canCancel=${snap.canCancel}`,
		];
		const recent = snap.events.slice(-5);
		if (recent.length === 0) {
			lines.push("recent events: (none)");
		} else {
			lines.push("recent events:");
			for (const evt of recent) {
				lines.push(`  [${evt.kind}] ${evt.summary}`);
			}
		}
		return { output: lines.join("\n") };
	}

	const fs = deps?.fs ?? getWebFs();
	const mountHost = createVivariMountHost({ fs });

	try {
		if (cmd === "boot") {
			if (!deps?.guest?.ensureReady) {
				return {
					output: "Vivari Linux VM runtime is not attached in this environment.",
					isError: true,
				};
			}
			await deps.guest.ensureReady();
			return { output: "Vivari Linux VM is ready." };
		}

		if (cmd === "jobs") {
			const jobList = deps?.guest?.listBackgroundJobs?.() ?? [];
			if (jobList.length === 0) {
				return { output: "(no background jobs)" };
			}
			return {
				output: jobList
					.map(
						(j) =>
							`[${j.pid}] ${j.running ? "running" : "exited "}  ${j.command}`,
					)
					.join("\n"),
			};
		}

		if (cmd === "kill") {
			const pid = Number.parseInt(rest.split(/\s+/)[0] ?? "", 10);
			if (!Number.isFinite(pid)) {
				return { output: "Usage: kill <pid>", isError: true };
			}
			if (!deps?.guest?.killJob) {
				return {
					output: "Background job control is unavailable.",
					isError: true,
				};
			}
			const ok = deps.guest.killJob(pid);
			return ok
				? { output: `Stopped job pid=${pid}` }
				: { output: `kill: no running job with pid ${pid}`, isError: true };
		}

		if (cmd === "ports") {
			const portList = deps?.guest?.listPorts?.() ?? [];
			if (portList.length === 0) {
				return {
					output: "(no listening ports — run 'serve' or start a dev server)",
				};
			}
			return {
				output: portList.map((p) => `:${p.port} -> ${p.url}`).join("\n"),
			};
		}

		if (cmd === "preview") {
			if (!rest) {
				return {
					output: "Usage: preview <port> [subpath] | preview <html-path>",
					isError: true,
				};
			}
			const parts = rest.split(/\s+/);
			const first = parts[0] ?? "";
			if (/^\d+$/.test(first)) {
				const port = Number.parseInt(first, 10);
				const subPath = parts[1] || "/";
				const previewUrl = buildVivariPreviewUrl(port, subPath);
				return {
					output: `Opening live preview for port ${port}: ${previewUrl}`,
					previewUrl,
				};
			}
			const resolvedGuest = resolveTerminalGuestPath(first, cwd);
			let workPath = first;
			if (resolvedGuest.startsWith("/workspace/vibe/")) {
				workPath = `work/vibe/${resolvedGuest.slice("/workspace/vibe/".length)}`;
			} else if (resolvedGuest.startsWith("/workspace/docs/")) {
				workPath = `work/docs/${resolvedGuest.slice("/workspace/docs/".length)}`;
			}
			const opener = deps?.openVibe ?? requestAxVibeOpen;
			opener(workPath);
			return { output: `Opened preview for ${workPath}` };
		}

		if (cmd === "serve") {
			if (!deps?.guest?.spawnBackground) {
				return {
					output:
						"Vivari Linux VM runtime is required for 'serve'. Boot Vivari in a cross-origin isolated browser tab.",
					isError: true,
				};
			}
			const parts = rest ? rest.split(/\s+/).filter(Boolean) : [];
			let dir = cwd;
			let port = 3000;
			if (parts.length === 1) {
				if (/^\d+$/.test(parts[0])) {
					port = Number.parseInt(parts[0], 10);
				} else {
					dir = resolveTerminalGuestPath(parts[0], cwd);
				}
			} else if (parts.length >= 2) {
				dir = resolveTerminalGuestPath(parts[0], cwd);
				const parsedPort = Number.parseInt(parts[1], 10);
				if (Number.isFinite(parsedPort) && parsedPort > 0) port = parsedPort;
			}
			await deps.guest.writeFile(SERVE_SCRIPT_PATH, STATIC_SERVE_SCRIPT);
			const job = await deps.guest.spawnBackground(
				`node ${SERVE_SCRIPT_PATH} "${dir}" ${port}`,
				{ cwd, onOutput: deps.onOutput },
			);
			const previewUrl = buildVivariPreviewUrl(port, "/");
			return {
				output: `[bg pid=${job.pid}] Serving ${dir} on :${port} -> ${previewUrl}`,
				previewUrl,
			};
		}

		if (cmd === "git") {
			return runVivariGitCommand(rest, {
				fs,
				cwd,
				fetchFn: deps?.fetchFn,
			});
		}

		// Background shell command (`... &`)
		if (/\s&$/.test(trimmed) && deps?.guest?.spawnBackground) {
			const bgCmd = trimmed.replace(/\s&$/, "").trim();
			const job = await deps.guest.spawnBackground(bgCmd, {
				cwd,
				onOutput: deps.onOutput,
			});
			return { output: `[bg pid=${job.pid}] started: ${bgCmd}` };
		}

		const hasShellOperator = SHELL_OPERATOR_RE.test(trimmed);

		// Fast builtin `write` always writes directly to OPFS (HTML/JSON text may contain > or &)
		if (cmd === "write") {
			const nextSpace = rest.indexOf(" ");
			if (!rest || nextSpace === -1) {
				return { output: "Usage: write <path> <text>", isError: true };
			}
			const rawTarget = rest.slice(0, nextSpace);
			const text = rest.slice(nextSpace + 1);
			const target = resolveTerminalGuestPath(rawTarget, cwd);
			await mountHost.write(target, text);
			return { output: `Wrote ${text.length} bytes to ${target}` };
		}

		// Built-in web fetch: curl/wget run without the Vivari Linux VM.
		if (cmd === "curl" || cmd === "wget") {
			return runBuiltinDownloadCommand({
				program: cmd,
				args: rest,
				webFetch: (url, maxChars, fetchSignal) =>
					executeWebFetch({
						url,
						maxChars,
						webFetchUrl: deps?.webFetchUrl,
						fetchFn: deps?.fetchFn,
						signal: fetchSignal ?? deps?.signal,
					}),
				fs,
				cwd,
				authorizeWrite: deps?.authorizeWrite,
				signal: deps?.signal,
			});
		}

		// Fast builtin `cd` for simple workspace paths without booting Vivari VM
		if (cmd === "cd" && !hasShellOperator) {
			if (!rest || rest === "~" || rest === "/workspace" || rest === "/workspace/") {
				return { output: "", cwd: "/workspace" };
			}
			const resolved = normalizeTerminalWorkspacePath(rest, cwd);
			if (resolved.ok) {
				const target = resolved.path;
				if (
					target === "/workspace" ||
					VIVARI_MOUNTS.some((m) => m.guest === target)
				) {
					return { output: "", cwd: target };
				}
				let hostPath: string;
				try {
					hostPath = resolveVivariMountPath(target);
				} catch {
					return {
						output: `cd: ${target}: No such directory`,
						isError: true,
					};
				}
				const exists = await fs.exists(hostPath);
				if (!exists) {
					return {
						output: `cd: ${target}: No such directory`,
						isError: true,
					};
				}
				const fileContent = await fs.readText(hostPath);
				if (fileContent !== null) {
					return {
						output: `cd: ${target}: Not a directory`,
						isError: true,
					};
				}
				return { output: "", cwd: target };
			}
			if (!deps?.guest?.execShell) {
				return { output: `cd: ${resolved.error}`, isError: true };
			}
		}

		// Full Vivari Linux VM shell delegation when guest.execShell is available
		if (deps?.guest?.execShell) {
			const result = await deps.guest.execShell(trimmed, {
				cwd,
				onOutput: deps.onOutput,
				signal: deps.signal,
			});
			const parts = [result.stdout, result.stderr]
				.map((s) => s.trimEnd())
				.filter(Boolean);
			if (result.exitCode !== 0) {
				parts.push(`(exit ${result.exitCode})`);
				return {
					output: parts.join("\n"),
					isError: true,
					cwd: result.cwd,
				};
			}
			return {
				output: parts.join("\n"),
				cwd: result.cwd,
			};
		}

		if (cmd === "cd") {
			if (hasShellOperator) {
				return {
					output: "cd: shell operators require Vivari Linux runtime",
					isError: true,
				};
			}
			const resolved = normalizeTerminalWorkspacePath(rest, cwd);
			if (!resolved.ok) {
				return { output: `cd: ${resolved.error}`, isError: true };
			}
			return { output: "", cwd: resolved.path };
		}

		if (cmd === "ls") {
			const target = rest ? resolveTerminalGuestPath(rest, cwd) : cwd;
			if (target === "/workspace" || target === "/workspace/") {
				return { output: VIVARI_MOUNTS.map((m) => m.guest).join("\n") };
			}
			const entries = await mountHost.list(target);
			return { output: entries.length > 0 ? entries.join("\n") : "(empty)" };
		}

		if (cmd === "cat") {
			if (!rest) return { output: "Usage: cat <path>", isError: true };
			const target = resolveTerminalGuestPath(rest, cwd);
			const content = await mountHost.read(target);
			if (content === null) {
				return { output: `cat: ${target}: No such file`, isError: true };
			}
			return { output: content };
		}

		if (cmd === "node") {
			if (!deps?.guest) {
				return {
					output:
						"Vivari Node guest is not booted yet. Start a Codex session or attach a guest to run node commands.",
				};
			}
			if (!rest) {
				return { output: "Usage: node <file> | node -e <code>", isError: true };
			}
			let targetFile = rest;
			let createdScratch = false;
			if (rest.startsWith("-e ")) {
				const rawCode = rest.slice(3).trim();
				const unquoted =
					(rawCode.startsWith('"') && rawCode.endsWith('"')) ||
					(rawCode.startsWith("'") && rawCode.endsWith("'"))
						? rawCode.slice(1, -1)
						: rawCode;
				targetFile = VIVARI_TERM_EVAL_PATH;
				await deps.guest.writeFile(targetFile, unquoted);
				createdScratch = true;
			}
			let result: { exitCode: number; stdout: string; stderr: string };
			try {
				result = await deps.guest.spawnNode(targetFile);
			} finally {
				if (createdScratch && deps.guest.removeFile) {
					try {
						await deps.guest.removeFile(targetFile);
					} catch {
						// Ignore cleanup errors when guest filesystem cannot unlink
					}
				}
			}
			const parts = [result.stdout, result.stderr]
				.map((s) => s.trimEnd())
				.filter(Boolean);
			if (result.exitCode !== 0) {
				parts.push(`(exit ${result.exitCode})`);
				return { output: parts.join("\n"), isError: true };
			}
			return { output: parts.join("\n") || "(exit 0)" };
		}
	} catch (error) {
		return {
			output: `Error: ${error instanceof Error ? error.message : String(error)}`,
			isError: true,
		};
	}

	return {
		output: `Unknown command: ${cmd}. This web terminal does not run general OS packages directly. Type 'help' for the supported list, or use the built-in 'curl <url>' / 'wget <url> [-O <path>]' web fetch commands.`,
		isError: true,
	};
}
