import { useChatStore } from "../../stores/chat";
import { Logger } from "../logger";
import { webAdkOpfsPath } from "../web-runtime/web-adk-path";
import { getWebFs } from "../web-runtime/web-fs";

export const MAX_CONVERSATION_TURNS = 30;
export const MAX_BUG_REPORT_BYTES = 512 * 1024;
export const MAX_SUMMARY_CHARS = 500;
export const BUG_REPORT_ENDPOINT_PATH = "/v1/diagnostics/bug-reports";

const REDACTED_MARKER = "[REDACTED]";

export interface BugReportConversationTurn {
	role: string;
	content: string;
	timestamp?: string;
}

export interface BugReportClientMeta {
	app_version?: string;
	sw_version?: string;
	platform?: string;
	url?: string;
	user_agent?: string;
}

export interface BugReportInput {
	summary: string;
	conversation_excerpt?: BugReportConversationTurn[];
	agent_logs?: string[] | string;
	app_logs?: string[] | string;
	client_meta?: BugReportClientMeta;
}

export interface BugReportPayload {
	summary: string;
	user_consent?: boolean;
	conversation_excerpt?: BugReportConversationTurn[];
	agent_logs?: string[];
	app_logs?: string[];
	client_meta?: BugReportClientMeta;
}

export interface SubmitBugReportOptions {
	gatewayUrl: string;
	authToken?: string;
	userConsent: boolean;
	fetchImpl?: typeof fetch;
}

export interface SubmitBugReportResult {
	ok: true;
	reportId: string;
	receivedAt: string;
	redactionCount: number;
}

interface RedactionRule {
	pattern: RegExp;
	replace: (...args: string[]) => string;
}

const REDACTION_RULES: readonly RedactionRule[] = [
	// JWT tokens (header.payload.signature)
	{
		pattern:
			/\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
		replace: () => REDACTED_MARKER,
	},
	// Authorization: Bearer <token> or standalone Bearer <token>
	{
		pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi,
		replace: (_m, prefix) => `${prefix}${REDACTED_MARKER}`,
	},
	// OpenAI-style sk-... keys
	{
		pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/g,
		replace: () => REDACTED_MARKER,
	},
	// NAIA tokens naia_...
	{
		pattern: /\bnaia_[A-Za-z0-9_-]{6,}\b/g,
		replace: () => REDACTED_MARKER,
	},
	// Gateway keys gw-...
	{
		pattern: /\bgw-[A-Za-z0-9_-]{8,}\b/g,
		replace: () => REDACTED_MARKER,
	},
	// Cookie headers or cookie=... pairs
	{
		pattern: /(\bcookie\s*[=:]\s*)([^\r\n;]+)/gi,
		replace: (_m, prefix) => `${prefix}${REDACTED_MARKER}`,
	},
	// Authorization headers (non-Bearer)
	{
		pattern: /(\bauthorization\s*:\s*)(?!Bearer\s+\[REDACTED\])([^\r\n]+)/gi,
		replace: (_m, prefix) => `${prefix}${REDACTED_MARKER}`,
	},
	// Query / kv api_key=..., access_token=..., auth_token=...
	{
		pattern:
			/(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token)\s*=\s*)([^\s&;,'"]+)/gi,
		replace: (_m, prefix) => `${prefix}${REDACTED_MARKER}`,
	},
];

export function redactSensitiveTextWithCount(text: string): {
	text: string;
	count: number;
} {
	if (!text) return { text: "", count: 0 };
	let current = text;
	let count = 0;
	for (const rule of REDACTION_RULES) {
		current = current.replace(rule.pattern, (...args: string[]) => {
			count += 1;
			return rule.replace(...args);
		});
	}
	return { text: current, count };
}

export function redactSensitiveText(text: string): string {
	return redactSensitiveTextWithCount(text).text;
}

function utf8ByteLength(value: string): number {
	return new TextEncoder().encode(value).byteLength;
}

function normalizeLogLines(
	input: string[] | string | undefined,
): string[] | undefined {
	if (input === undefined) return undefined;
	const lines = Array.isArray(input) ? input : input.split(/\r?\n/);
	return lines
		.map((line) => redactSensitiveText(String(line)))
		.filter((line) => line.length > 0);
}

function truncateToBytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (utf8ByteLength(text) <= maxBytes) return text;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) {
			low = mid;
		} else {
			high = mid - 1;
		}
	}
	return text.slice(0, low);
}

function trimPayloadToByteBudget(
	payload: BugReportPayload,
	maxBytes: number = MAX_BUG_REPORT_BYTES,
): BugReportPayload {
	const result: BugReportPayload = {
		...payload,
		...(payload.conversation_excerpt
			? { conversation_excerpt: [...payload.conversation_excerpt] }
			: {}),
		...(payload.agent_logs ? { agent_logs: [...payload.agent_logs] } : {}),
		...(payload.app_logs ? { app_logs: [...payload.app_logs] } : {}),
	};

	const serializedBytes = () => utf8ByteLength(JSON.stringify(result));
	if (serializedBytes() <= maxBytes) return result;

	// 1. Trim oldest app_logs first
	while (
		result.app_logs &&
		result.app_logs.length > 0 &&
		serializedBytes() > maxBytes
	) {
		result.app_logs.shift();
	}

	// 2. Trim oldest agent_logs next
	while (
		result.agent_logs &&
		result.agent_logs.length > 0 &&
		serializedBytes() > maxBytes
	) {
		result.agent_logs.shift();
	}

	// 3. Trim oldest conversation_excerpt turns next
	while (
		result.conversation_excerpt &&
		result.conversation_excerpt.length > 0 &&
		serializedBytes() > maxBytes
	) {
		result.conversation_excerpt.shift();
	}

	// 4. Final fallback: truncate summary if still over budget
	if (serializedBytes() > maxBytes) {
		result.summary = truncateToBytes(
			result.summary,
			Math.max(64, maxBytes - 512),
		);
	}

	return result;
}

export function buildBugReportPayload(input: BugReportInput): BugReportPayload {
	const rawSummary = redactSensitiveText(String(input.summary ?? "").trim());
	const summary = rawSummary.slice(0, MAX_SUMMARY_CHARS);

	let conversation_excerpt: BugReportConversationTurn[] | undefined;
	if (Array.isArray(input.conversation_excerpt)) {
		conversation_excerpt = input.conversation_excerpt
			.slice(-MAX_CONVERSATION_TURNS)
			.map((turn) => ({
				role: String(turn.role ?? "user"),
				content: redactSensitiveText(String(turn.content ?? "")),
				...(turn.timestamp ? { timestamp: String(turn.timestamp) } : {}),
			}));
	}

	const agent_logs = normalizeLogLines(input.agent_logs);
	const app_logs = normalizeLogLines(input.app_logs);

	let client_meta: BugReportClientMeta | undefined;
	if (input.client_meta) {
		client_meta = {
			...(input.client_meta.app_version !== undefined
				? { app_version: String(input.client_meta.app_version) }
				: {}),
			...(input.client_meta.sw_version !== undefined
				? { sw_version: String(input.client_meta.sw_version) }
				: {}),
			...(input.client_meta.platform !== undefined
				? { platform: String(input.client_meta.platform) }
				: {}),
			...(input.client_meta.url !== undefined
				? { url: redactSensitiveText(String(input.client_meta.url)) }
				: {}),
			...(input.client_meta.user_agent !== undefined
				? { user_agent: String(input.client_meta.user_agent) }
				: {}),
		};
	}

	const payload: BugReportPayload = {
		summary,
		...(conversation_excerpt !== undefined ? { conversation_excerpt } : {}),
		...(agent_logs !== undefined ? { agent_logs } : {}),
		...(app_logs !== undefined ? { app_logs } : {}),
		...(client_meta !== undefined ? { client_meta } : {}),
	};

	return trimPayloadToByteBudget(payload, MAX_BUG_REPORT_BYTES);
}

export interface CollectedBugReportDiagnostics {
	conversation_excerpt: BugReportConversationTurn[];
	agent_logs: string[];
	app_logs: string[];
	client_meta: BugReportClientMeta;
}

export async function collectBugReportDiagnostics(): Promise<CollectedBugReportDiagnostics> {
	// 1. Recent conversation (max 30 turns)
	let conversation_excerpt: BugReportConversationTurn[] = [];
	try {
		const messages = useChatStore.getState().messages ?? [];
		conversation_excerpt = messages.slice(-MAX_CONVERSATION_TURNS).map((m) => ({
			role: String(m.role ?? "user"),
			content: String(m.content ?? ""),
			...(m.timestamp ? { timestamp: String(m.timestamp) } : {}),
		}));
	} catch {
		conversation_excerpt = [];
	}

	// 2. Agent logs from web-agent-logs OPFS directory (best-effort)
	let agent_logs: string[] = [];
	try {
		const fs = getWebFs();
		const dirPath = webAdkOpfsPath("logs");
		const entries = fs.listEntries ? await fs.listEntries(dirPath) : [];
		const files = entries
			.filter((name) => name && !name.startsWith("."))
			.sort((a, b) => b.localeCompare(a));
		if (files.length > 0) {
			const raw = await fs.readText(`${dirPath}/${files[0]}`);
			if (raw) {
				agent_logs = raw
					.split(/\r?\n/)
					.filter((line) => line.trim().length > 0)
					.slice(-200);
			}
		}
	} catch {
		agent_logs = [];
	}

	// 3. App logs from Logger ring buffer
	const app_logs = Logger.getRecentLogs(200);

	// 4. Client metadata
	const env =
		typeof import.meta !== "undefined"
			? (import.meta.env as Record<string, string | undefined> | undefined)
			: undefined;
	const client_meta: BugReportClientMeta = {
		app_version: env?.VITE_APP_VERSION ?? "0.2.6",
		sw_version: env?.VITE_SW_BUILD_VERSION ?? "dev",
		platform:
			typeof navigator !== "undefined"
				? navigator.platform || "unknown"
				: "node",
		url: typeof window !== "undefined" ? window.location.href : undefined,
		user_agent:
			typeof navigator !== "undefined" ? navigator.userAgent : undefined,
	};

	return {
		conversation_excerpt,
		agent_logs,
		app_logs,
		client_meta,
	};
}

function countPayloadRedactions(payload: BugReportPayload): number {
	let total = 0;
	total += redactSensitiveTextWithCount(payload.summary).count;
	for (const turn of payload.conversation_excerpt ?? []) {
		total += redactSensitiveTextWithCount(turn.content).count;
	}
	for (const line of payload.agent_logs ?? []) {
		total += redactSensitiveTextWithCount(line).count;
	}
	for (const line of payload.app_logs ?? []) {
		total += redactSensitiveTextWithCount(line).count;
	}
	if (payload.client_meta?.url) {
		total += redactSensitiveTextWithCount(payload.client_meta.url).count;
	}
	return total;
}

export async function submitBugReport(
	payload: BugReportPayload,
	options: SubmitBugReportOptions,
): Promise<SubmitBugReportResult> {
	// Fail-closed: never send any network request unless userConsent is strictly true.
	if (options?.userConsent !== true) {
		throw new Error("Explicit user consent is required to submit a bug report");
	}

	const gatewayBase = options.gatewayUrl?.trim().replace(/\/+$/, "");
	if (!gatewayBase) {
		throw new Error("Gateway URL is required to submit a bug report");
	}

	const clientRedactions = countPayloadRedactions(payload);
	const sanitized = buildBugReportPayload(payload);
	if (!sanitized.summary || sanitized.summary.trim().length === 0) {
		throw new Error("Bug report summary must not be empty");
	}

	const bodyPayload: BugReportPayload = {
		...sanitized,
		user_consent: true,
	};

	const fetchFn = options.fetchImpl ?? globalThis.fetch;
	if (typeof fetchFn !== "function") {
		throw new Error("Fetch implementation is unavailable");
	}

	const headers: Record<string, string> = {
		"Content-Type": "application/json",
	};
	if (options.authToken?.trim()) {
		headers.Authorization = `Bearer ${options.authToken.trim()}`;
	}

	const response = await fetchFn(`${gatewayBase}${BUG_REPORT_ENDPOINT_PATH}`, {
		method: "POST",
		headers,
		body: JSON.stringify(bodyPayload),
	});

	if (!response.ok) {
		throw new Error(
			`Bug report submission failed with HTTP ${response.status}`,
		);
	}

	const data = (await response.json()) as {
		ok?: boolean;
		report_id?: string;
		reportId?: string;
		received_at?: string;
		receivedAt?: string;
		redaction_count?: number;
		redactionCount?: number;
	};

	return {
		ok: true,
		reportId: String(data.report_id ?? data.reportId ?? ""),
		receivedAt: String(
			data.received_at ?? data.receivedAt ?? new Date().toISOString(),
		),
		redactionCount: Number(
			data.redaction_count ?? data.redactionCount ?? clientRedactions,
		),
	};
}
