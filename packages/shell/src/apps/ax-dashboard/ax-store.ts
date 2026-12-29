import {
	emitWebEvent,
	handleEventListen,
	handleEventUnlisten,
	registerCallback,
	unregisterCallback,
} from "../../lib/web-runtime/event-bus";
import { webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import { type WebFs, getWebFs } from "../../lib/web-runtime/web-fs";
import {
	createHwpxFromMarkdown,
	detectAxHwpKind,
	extractAxHwpDocument,
	fillAxHwpxFromMarkdown,
	validateHwpxPackage,
} from "./ax-hwp";

export const AX_HIDDEN_DIR = ".ax";
export const AX_SCHEDULE_REL_PATH = ".ax/schedule.json";
export const LEGACY_AX_SCHEDULE_REL_PATH = "ax/schedule.json";
export const AX_DECISIONS_REL_PATH = ".ax/decisions.json";
export const LEGACY_AX_DECISIONS_REL_PATH = "ax/decisions.json";
export const AX_WORK_DIR = "work";
export const AX_WORK_INDEX_REL_PATH = "work/index.md";
export const AX_DOCS_DIR = "work/docs";
export const AX_VIBE_DIR = "work/vibe";
export const AX_PROJECTS_DIR = "projects";
export const AX_DIR = "ax";
export const AX_ALLOWED_PREFIXES = [
	AX_WORK_DIR,
	AX_PROJECTS_DIR,
	AX_DIR,
] as const;
export const AX_AGENTS_MD_REL_PATH = "AGENTS.md";
export const AX_WRITE_LOCK_NAME = "naia-ax-opfs-write";
export const AX_SYNC_CHANNEL_NAME = "naia-ax-sync";
export const AX_WORKSPACE_CHANGED_EVENT = "ax_workspace_changed";
export const AX_PROMPT_REQUEST_EVENT = "ax_prompt_request";
export const AX_DOC_MAX_BYTES = 512 * 1024;
export const AX_TITLE_MAX_LEN = 200;
export const AX_MEMO_MAX_LEN = 2000;

export type AxScheduleKind = "schedule" | "task" | "routine";
export type AxScheduleStatus = "todo" | "doing" | "done";
export type AxScheduleRepeat = "none" | "daily" | "weekly" | "monthly";
export type AxFileScope = "docs" | "vibe";

export interface AxScheduleItem {
	id: string;
	title: string;
	kind: AxScheduleKind;
	status: AxScheduleStatus;
	/** YYYY-MM-DD or YYYY-MM-DDTHH:mm */
	start: string;
	end?: string;
	allDay?: boolean;
	repeat?: AxScheduleRepeat;
	/** Optional weekday numbers (0=Sun..6=Sat) when repeat is "weekly". */
	weekdays?: number[];
	/** Minutes before `start` to notify; undefined means no reminder. */
	reminderMinutesBefore?: number;
	/** Occurrence key (YYYY-MM-DD or YYYY-MM-DDTHH:mm) already reminded/acknowledged. */
	remindedAt?: string;
	/** Relative path under opfs://naia-adk/ (e.g. "work/docs/daily-report.md") */
	docPath?: string;
	memo?: string;
	updatedAt: string;
}

export interface AxScheduleStore {
	version: 1;
	agentId: "naia";
	updatedAt: string;
	items: AxScheduleItem[];
}

export interface AxScheduleUpsertInput {
	id?: string;
	title: string;
	kind?: AxScheduleKind;
	status?: AxScheduleStatus;
	start: string;
	end?: string;
	allDay?: boolean;
	repeat?: AxScheduleRepeat;
	weekdays?: number[] | null;
	reminderMinutesBefore?: number | null;
	docPath?: string | null;
	memo?: string | null;
}

export interface AxScheduleFilter {
	scope?: "today" | "week" | "all";
	status?: AxScheduleStatus;
	kind?: AxScheduleKind;
	docPath?: string;
	now?: Date;
}

export interface AxReminderAlert {
	item: AxScheduleItem;
	occurrenceKey: string;
	occurrenceStart: Date;
	triggerAt: Date;
	minutesUntilStart: number;
}

export interface AxDocEntry {
	path: string;
	name: string;
	scope: AxFileScope;
	size: number;
	preview: string;
}

export interface AxWorkspaceChangedEvent {
	scope: "schedule" | "docs" | "vibe" | "agents" | "work" | "decisions" | "notes";
	path: string;
	action: "upsert" | "delete" | "write" | "upload" | "rename";
	timestamp: string;
}

export type AxDecisionVerdict = "approved" | "rejected" | "expired";

export interface AxDecisionRecord {
	id: string;
	code: string;
	toolName: string;
	target: string;
	payloadHash: string;
	verdict: AxDecisionVerdict;
	decidedAt: string;
}

export interface AxDecisionStore {
	version: 1;
	updatedAt: string;
	items: AxDecisionRecord[];
}

export interface AxAgentsMdSummary {
	exists: boolean;
	content: string;
	referencedPaths: string[];
}

const WELCOME_DOC_CONTENT = `# 개인 로컬 AX 대시보드 시작하기

이 공간은 브라우저 로컬 워크스페이스(\`opfs://naia-adk/\`)에 저장됩니다.
별도 서버 없이 단일 나이아 에이전트와 함께 일정·문서·웹 미리보기를 관리할 수 있습니다.

## 주요 흐름
1. **일정·알림**: 반복 업무와 일정을 등록하고 알림이 울리는지 확인합니다.
2. **문서·지식**: 파일을 원본 파일명 그대로 업로드하고, 정리·보강한 뒤 \`AGENTS.md\`에 반영합니다.
3. **웹 미리보기**: 승인된 문서를 인터랙티브 HTML 페이지로 변환해 바로 미리보고 수정합니다.
`;

// ─── Write Lock & Sync ───────────────────────────────────────────────────────

let inProcessLockQueue: Promise<void> = Promise.resolve();

async function runWithInProcessQueue<T>(fn: () => Promise<T>): Promise<T> {
	const prev = inProcessLockQueue;
	let release!: () => void;
	inProcessLockQueue = new Promise<void>((resolve) => {
		release = resolve;
	});
	await prev;
	try {
		return await fn();
	} finally {
		release();
	}
}

/**
 * Serialize OPFS writes with Web Locks API (`navigator.locks`) when available,
 * falling back to an in-process FIFO queue in tests / headless environments.
 */
export async function withAxWriteLock<T>(fn: () => Promise<T>): Promise<T> {
	const locks =
		typeof navigator !== "undefined"
			? (
					navigator as unknown as {
						locks?: {
							request: <R>(
								name: string,
								cb: () => Promise<R>,
							) => Promise<R>;
						};
					}
				).locks
			: undefined;
	if (locks && typeof locks.request === "function") {
		return locks.request(AX_WRITE_LOCK_NAME, fn);
	}
	return runWithInProcessQueue(fn);
}

export function isAxCasConflictError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const rec = error as { code?: unknown; status?: unknown; message?: unknown };
	if (rec.code === "local_bridge_fs_cas_conflict") return true;
	if (rec.status === 409 || rec.status === 412) return true;
	if (
		typeof rec.message === "string" &&
		(rec.message.includes("local_bridge_fs_http_409") ||
			rec.message.includes("local_bridge_fs_http_412"))
	) {
		return true;
	}
	return false;
}

/**
 * Retry a read-modify-write callback on canonical `.ax/*.json` CAS conflicts
 * (`409` / `412`) so concurrent external writes are re-read and merged rather
 * than overwritten with stale bytes.
 */
export async function runWithAxCasRetry<T>(
	fn: () => Promise<T>,
	maxAttempts = 3,
): Promise<T> {
	const attempts = Math.max(1, Math.floor(maxAttempts));
	let lastError: unknown;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			return await fn();
		} catch (error) {
			lastError = error;
			if (attempt >= attempts || !isAxCasConflictError(error)) {
				throw error;
			}
		}
	}
	throw lastError;
}

export function notifyAxWorkspaceChanged(
	event: Omit<AxWorkspaceChangedEvent, "timestamp">,
): void {
	const payload: AxWorkspaceChangedEvent = {
		...event,
		timestamp: new Date().toISOString(),
	};
	try {
		emitWebEvent(AX_WORKSPACE_CHANGED_EVENT, payload);
	} catch {
		// Ignore when running inside a worker without main-thread event bus listeners
	}
	if (typeof BroadcastChannel !== "undefined") {
		try {
			const channel = new BroadcastChannel(AX_SYNC_CHANNEL_NAME);
			channel.postMessage(payload);
			channel.close();
		} catch {
			// Ignore BroadcastChannel errors in restricted contexts
		}
	}
}

export function subscribeAxWorkspaceChanges(
	handler: (event: AxWorkspaceChangedEvent) => void,
): () => void {
	if (typeof BroadcastChannel !== "undefined") {
		let channel: BroadcastChannel | null = null;
		try {
			channel = new BroadcastChannel(AX_SYNC_CHANNEL_NAME);
			channel.onmessage = (msg: MessageEvent<AxWorkspaceChangedEvent>) => {
				if (msg.data && typeof msg.data === "object") {
					handler(msg.data);
				}
			};
			return () => {
				try {
					channel?.close();
				} catch {
					// ignore
				}
			};
		} catch {
			// fall through to in-process event bus
		}
	}

	let callbackId: number | null = null;
	let eventId: number | null = null;
	try {
		callbackId = registerCallback((raw: unknown) => {
			const payload =
				raw && typeof raw === "object" && "payload" in raw
					? (raw as { payload?: unknown }).payload
					: raw;
			if (payload && typeof payload === "object") {
				handler(payload as AxWorkspaceChangedEvent);
			}
		});
		eventId = handleEventListen({
			event: AX_WORKSPACE_CHANGED_EVENT,
			handler: callbackId,
		});
	} catch {
		callbackId = null;
		eventId = null;
	}

	return () => {
		if (eventId !== null) {
			try {
				handleEventUnlisten({
					event: AX_WORKSPACE_CHANGED_EVENT,
					eventId,
				});
			} catch {
				// ignore
			}
		}
		if (callbackId !== null) {
			try {
				unregisterCallback(callbackId);
			} catch {
				// ignore
			}
		}
	};
}

// ─── Path Guards & Filename Preservation ─────────────────────────────────────

function normalizeAxWorkAlias(relPath: string): string {
	if (relPath === "docs" || relPath.startsWith("docs/")) {
		return `${AX_WORK_DIR}/${relPath}`;
	}
	if (relPath === "ax/docs" || relPath.startsWith("ax/docs/")) {
		return `${AX_WORK_DIR}/${relPath.slice("ax/".length)}`;
	}
	if (relPath === "ax/vibe" || relPath.startsWith("ax/vibe/")) {
		return `${AX_WORK_DIR}/${relPath.slice("ax/".length)}`;
	}
	if (relPath === "vibe" || relPath.startsWith("vibe/")) {
		return `${AX_WORK_DIR}/${relPath}`;
	}
	return relPath;
}

/**
 * Validate a relative path inside `opfs://naia-adk/`.
 * Strips leading `/workspace/`, `./`, or workspace-rooted `/` prefixes and
 * auto-normalizes `docs` / `docs/...` → `work/docs/...` and `vibe` / `vibe/...`
 * → `work/vibe/...` before allowlist checks while strictly rejecting path
 * traversal (`..`), absolute host paths outside `/workspace/`, backslashes,
 * null bytes, empty segments, and hidden dot-files/dot-directories.
 */
export function validateAxRelativePath(
	rawPath: string,
	options?: { allowedPrefixes?: readonly string[] },
): string {
	if (typeof rawPath !== "string") {
		throw new Error("ax_invalid_path: path must be a string");
	}
	const trimmed = rawPath.trim();
	if (!trimmed) {
		throw new Error("ax_invalid_path: empty path");
	}
	if (
		trimmed.includes("\\") ||
		trimmed.includes("\0") ||
		/^[a-zA-Z]:/.test(trimmed)
	) {
		throw new Error(`ax_invalid_path: forbidden path "${rawPath}"`);
	}
	let cleaned = trimmed;
	while (cleaned.startsWith("./")) {
		cleaned = cleaned.slice(2);
	}
	if (cleaned === "/workspace" || cleaned === "/workspace/") {
		throw new Error("ax_invalid_path: empty path");
	}
	if (cleaned.startsWith("/workspace/")) {
		cleaned = cleaned.slice("/workspace/".length);
		while (cleaned.startsWith("./")) {
			cleaned = cleaned.slice(2);
		}
	} else if (cleaned.startsWith("/")) {
		const withoutSlash = normalizeAxWorkAlias(cleaned.slice(1));
		const rootPrefixes =
			options?.allowedPrefixes && options.allowedPrefixes.length > 0
				? options.allowedPrefixes
				: AX_ALLOWED_PREFIXES;
		const isWorkspaceRooted = rootPrefixes.some(
			(prefix) =>
				withoutSlash === prefix || withoutSlash.startsWith(`${prefix}/`),
		);
		if (!isWorkspaceRooted) {
			throw new Error(`ax_invalid_path: forbidden path "${rawPath}"`);
		}
		cleaned = withoutSlash;
	}
	cleaned = normalizeAxWorkAlias(cleaned);
	if (!cleaned) {
		throw new Error("ax_invalid_path: empty path");
	}
	const segments = cleaned.split("/");
	for (const seg of segments) {
		if (
			!seg ||
			seg === "." ||
			seg === ".." ||
			seg.startsWith(".") ||
			// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control char guard
			/[\u0000-\u001f\u007f]/.test(seg)
		) {
			throw new Error(`ax_invalid_path: invalid segment "${seg}" in "${rawPath}"`);
		}
	}
	const normalized = segments.join("/");
	if (options?.allowedPrefixes && options.allowedPrefixes.length > 0) {
		const allowed = options.allowedPrefixes.some(
			(prefix) =>
				normalized === prefix || normalized.startsWith(`${prefix}/`),
		);
		if (!allowed) {
			throw new Error(
				`ax_invalid_path: "${normalized}" must be inside ${options.allowedPrefixes.join(" or ")}`,
			);
		}
	}
	return normalized;
}

export const AX_STRICT_APPROVAL_STORAGE_KEY = "naia-ax-strict-approval";

export function isAxStrictApprovalEnabled(): boolean {
	try {
		const storage = (
			globalThis as {
				localStorage?: { getItem?: (key: string) => string | null };
			}
		).localStorage;
		return storage?.getItem?.(AX_STRICT_APPROVAL_STORAGE_KEY) === "true";
	} catch {
		return false;
	}
}

/**
 * Determine whether a Web-mode AX write (`skill_ax_doc_write` / `skill_ax_hwpx_fill`)
 * targets a standard non-destructive path inside the browser OPFS sandbox
 * (`work/`, `projects/`, `ax/`) and can auto-approve without a per-file modal.
 * Always returns `false` for `AGENTS.md`, `ax/decisions.json`, paths outside
 * the sandbox, or when explicit strict approval mode is enabled.
 */
export function shouldAutoApproveWebAxWrite(
	toolName: string,
	args: Record<string, unknown>,
): boolean {
	if (
		toolName !== "skill_ax_doc_write" &&
		toolName !== "skill_ax_hwpx_fill"
	) {
		return false;
	}
	if (isAxStrictApprovalEnabled()) {
		return false;
	}
	const rawTarget =
		toolName === "skill_ax_hwpx_fill"
			? typeof args.outputPath === "string"
				? args.outputPath
				: ""
			: typeof args.path === "string"
				? args.path
				: "";
	if (!rawTarget.trim()) {
		return false;
	}
	let normalized: string;
	try {
		normalized = validateAxRelativePath(rawTarget, {
			allowedPrefixes: AX_ALLOWED_PREFIXES,
		});
	} catch {
		return false;
	}
	const leaf = normalized.split("/").pop()?.toLowerCase() ?? "";
	if (leaf === AX_AGENTS_MD_REL_PATH.toLowerCase()) {
		return false;
	}
	if (
		normalized.toLowerCase() === AX_DECISIONS_REL_PATH.toLowerCase() ||
		normalized.toLowerCase() === LEGACY_AX_DECISIONS_REL_PATH.toLowerCase()
	) {
		return false;
	}
	return true;
}

/**
 * Preserve the actual uploaded filename (including Korean/Unicode, spaces, dots,
 * parentheses) while stripping any directory prefix and blocking unsafe names.
 * Never renames files into opaque codes like P1/P2/P3.
 */
export function sanitizeUploadedFileName(rawName: string): string {
	if (typeof rawName !== "string") {
		throw new Error("ax_invalid_filename: filename must be a string");
	}
	const leaf = rawName.trim().split(/[/\\]/).pop()?.trim() ?? "";
	if (!leaf || leaf === "." || leaf === "..") {
		throw new Error(`ax_invalid_filename: "${rawName}"`);
	}
	if (
		leaf.startsWith(".") ||
		leaf.includes("\0") ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control char guard
		/[\u0000-\u001f\u007f]/.test(leaf)
	) {
		throw new Error(`ax_invalid_filename: unsafe filename "${rawName}"`);
	}
	return leaf;
}

function splitNameAndExt(fileName: string): { stem: string; ext: string } {
	const dot = fileName.lastIndexOf(".");
	if (dot <= 0) {
		return { stem: fileName, ext: "" };
	}
	return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

function generateId(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	return `ax-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ─── Date & Reminder Helpers ─────────────────────────────────────────────────

export function formatLocalDate(date: Date): string {
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function formatLocalDateTime(date: Date): string {
	const hh = String(date.getHours()).padStart(2, "0");
	const mm = String(date.getMinutes()).padStart(2, "0");
	return `${formatLocalDate(date)}T${hh}:${mm}`;
}

function parseLocalStart(start: string): {
	dateOnly: string;
	year: number;
	month: number;
	day: number;
	hours: number | null;
	minutes: number | null;
} | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(start.trim());
	if (!m) return null;
	const year = Number(m[1]);
	const month = Number(m[2]);
	const day = Number(m[3]);
	const hours = m[4] !== undefined ? Number(m[4]) : null;
	const minutes = m[5] !== undefined ? Number(m[5]) : null;
	return {
		dateOnly: `${m[1]}-${m[2]}-${m[3]}`,
		year,
		month,
		day,
		hours,
		minutes,
	};
}

function isDateOnOrAfter(targetDate: string, startDate: string): boolean {
	return targetDate >= startDate;
}

function addDays(base: Date, days: number): Date {
	const next = new Date(base.getTime());
	next.setDate(next.getDate() + days);
	return next;
}

function normalizeWeekdays(raw: unknown): number[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const set = new Set<number>();
	for (const v of raw) {
		if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 6) {
			set.add(v);
		}
	}
	if (set.size === 0) return undefined;
	return [...set].sort((a, b) => a - b);
}

/**
 * Determine whether a schedule item occurs on `targetDate` (local calendar day).
 */
export function doesItemOccurOnDate(
	item: AxScheduleItem,
	targetDate: Date,
): boolean {
	const parsed = parseLocalStart(item.start);
	if (!parsed) return false;
	const targetStr = formatLocalDate(targetDate);
	const repeat = item.repeat ?? "none";
	if (repeat === "none") {
		return parsed.dateOnly === targetStr;
	}
	if (!isDateOnOrAfter(targetStr, parsed.dateOnly)) {
		return false;
	}
	if (repeat === "daily") {
		return true;
	}
	if (repeat === "weekly") {
		if (item.weekdays && item.weekdays.length > 0) {
			return item.weekdays.includes(targetDate.getDay());
		}
		const startDateObj = new Date(parsed.year, parsed.month - 1, parsed.day);
		return startDateObj.getDay() === targetDate.getDay();
	}
	if (repeat === "monthly") {
		const lastDayOfMonth = new Date(
			targetDate.getFullYear(),
			targetDate.getMonth() + 1,
			0,
		).getDate();
		const expectedDay = Math.min(parsed.day, lastDayOfMonth);
		return targetDate.getDate() === expectedDay;
	}
	return false;
}

/**
 * Pure reminder evaluator: returns all non-done schedule items whose reminder
 * window has arrived as of `now` and have not yet been acknowledged for this occurrence.
 */
export function checkDueReminders(
	items: readonly AxScheduleItem[],
	now: Date = new Date(),
	graceWindowMinutes = 60,
): AxReminderAlert[] {
	const alerts: AxReminderAlert[] = [];
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const tomorrow = addDays(today, 1);

	for (const item of items) {
		if (item.status === "done") continue;
		if (
			item.reminderMinutesBefore === undefined ||
			item.reminderMinutesBefore === null ||
			!Number.isFinite(item.reminderMinutesBefore) ||
			item.reminderMinutesBefore < 0
		) {
			continue;
		}
		const parsed = parseLocalStart(item.start);
		if (!parsed) continue;

		const candidateDays = [today, tomorrow];
		for (const day of candidateDays) {
			if (!doesItemOccurOnDate(item, day)) continue;
			const hours = parsed.hours ?? 9;
			const minutes = parsed.minutes ?? 0;
			const occurrenceStart = new Date(
				day.getFullYear(),
				day.getMonth(),
				day.getDate(),
				hours,
				minutes,
				0,
				0,
			);
			const occurrenceKey =
				parsed.hours !== null
					? formatLocalDateTime(occurrenceStart)
					: formatLocalDate(occurrenceStart);
			if (item.remindedAt === occurrenceKey) continue;

			const triggerAt = new Date(
				occurrenceStart.getTime() - item.reminderMinutesBefore * 60_000,
			);
			const windowEnd = new Date(
				occurrenceStart.getTime() + graceWindowMinutes * 60_000,
			);
			if (now.getTime() >= triggerAt.getTime() && now.getTime() <= windowEnd.getTime()) {
				const minutesUntilStart = Math.round(
					(occurrenceStart.getTime() - now.getTime()) / 60_000,
				);
				alerts.push({
					item,
					occurrenceKey,
					occurrenceStart,
					triggerAt,
					minutesUntilStart,
				});
				break;
			}
		}
	}

	alerts.sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime());
	return alerts;
}

// ─── Schedule Store CRUD ─────────────────────────────────────────────────────

function createEmptyScheduleStore(now: Date = new Date()): AxScheduleStore {
	return {
		version: 1,
		agentId: "naia",
		updatedAt: now.toISOString(),
		items: [],
	};
}

function normalizeScheduleItem(raw: unknown): AxScheduleItem | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	if (typeof rec.id !== "string" || !rec.id.trim()) return null;
	if (typeof rec.title !== "string" || !rec.title.trim()) return null;
	if (typeof rec.start !== "string" || !rec.start.trim()) return null;

	const kind: AxScheduleKind =
		rec.kind === "task" || rec.kind === "routine" ? rec.kind : "schedule";
	const status: AxScheduleStatus =
		rec.status === "doing" || rec.status === "done" ? rec.status : "todo";
	const repeat: AxScheduleRepeat =
		rec.repeat === "daily" ||
		rec.repeat === "weekly" ||
		rec.repeat === "monthly"
			? rec.repeat
			: "none";

	const item: AxScheduleItem = {
		id: rec.id.trim(),
		title: rec.title.trim().slice(0, AX_TITLE_MAX_LEN),
		kind,
		status,
		start: rec.start.trim(),
		repeat,
		updatedAt:
			typeof rec.updatedAt === "string" && rec.updatedAt
				? rec.updatedAt
				: new Date().toISOString(),
	};
	const weekdays = normalizeWeekdays(rec.weekdays);
	if (weekdays && repeat === "weekly") {
		item.weekdays = weekdays;
	}
	if (typeof rec.end === "string" && rec.end.trim()) {
		item.end = rec.end.trim();
	}
	if (typeof rec.allDay === "boolean") {
		item.allDay = rec.allDay;
	}
	if (
		typeof rec.reminderMinutesBefore === "number" &&
		Number.isFinite(rec.reminderMinutesBefore) &&
		rec.reminderMinutesBefore >= 0
	) {
		item.reminderMinutesBefore = Math.floor(rec.reminderMinutesBefore);
	}
	if (typeof rec.remindedAt === "string" && rec.remindedAt.trim()) {
		item.remindedAt = rec.remindedAt.trim();
	}
	if (typeof rec.docPath === "string" && rec.docPath.trim()) {
		try {
			item.docPath = validateAxRelativePath(rec.docPath, {
				allowedPrefixes: AX_ALLOWED_PREFIXES,
			});
		} catch {
			// drop invalid stored docPath
		}
	}
	if (typeof rec.memo === "string" && rec.memo.trim()) {
		item.memo = rec.memo.slice(0, AX_MEMO_MAX_LEN);
	}
	return item;
}

async function readTextWithLegacyFallback(
	fs: WebFs,
	primaryRelPath: string,
	legacyRelPath: string,
): Promise<string | null> {
	const primary = await fs.readText(webAdkOpfsPath(primaryRelPath));
	if (primary !== null) return primary;
	return fs.readText(webAdkOpfsPath(legacyRelPath));
}

async function readTextWithShaAndLegacyFallback(
	fs: WebFs,
	primaryRelPath: string,
	legacyRelPath: string,
): Promise<{ text: string | null; baseSha: string | null | undefined }> {
	if (typeof fs.readTextWithSha === "function") {
		const primary = await fs.readTextWithSha(webAdkOpfsPath(primaryRelPath));
		if (primary.text !== null) {
			return { text: primary.text, baseSha: primary.sha256 };
		}
		const legacy = await fs.readText(webAdkOpfsPath(legacyRelPath));
		return { text: legacy, baseSha: null };
	}
	const text = await readTextWithLegacyFallback(
		fs,
		primaryRelPath,
		legacyRelPath,
	);
	return { text, baseSha: undefined };
}

async function readScheduleStoreWithSha(
	fs: WebFs = getWebFs(),
	options?: { strict?: boolean },
): Promise<{ store: AxScheduleStore; baseSha: string | null | undefined }> {
	const { text: raw, baseSha } = await readTextWithShaAndLegacyFallback(
		fs,
		AX_SCHEDULE_REL_PATH,
		LEGACY_AX_SCHEDULE_REL_PATH,
	);
	if (options?.strict && raw === "") throw new Error("invalid_schedule");
	if (!raw) return { store: createEmptyScheduleStore(), baseSha };
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.items)) {
			if (options?.strict) throw new Error("invalid_schedule");
			return { store: createEmptyScheduleStore(), baseSha };
		}
		const items: AxScheduleItem[] = [];
		for (const entry of parsed.items) {
			const norm = normalizeScheduleItem(entry);
			if (options?.strict && !norm) throw new Error("invalid_schedule_item");
			if (norm) items.push(norm);
		}
		return {
			store: {
				version: 1,
				agentId: "naia",
				updatedAt:
					typeof parsed.updatedAt === "string"
						? parsed.updatedAt
						: new Date().toISOString(),
				items,
			},
			baseSha,
		};
	} catch (error) {
		if (options?.strict) throw error;
		return { store: createEmptyScheduleStore(), baseSha };
	}
}

export async function readScheduleStore(
	fs: WebFs = getWebFs(),
	options?: { strict?: boolean },
): Promise<AxScheduleStore> {
	const { store } = await readScheduleStoreWithSha(fs, options);
	return store;
}

async function writeScheduleStoreUnlocked(
	store: AxScheduleStore,
	fs: WebFs,
	baseSha?: string | null,
): Promise<void> {
	await fs.ensureDir(webAdkOpfsPath(AX_HIDDEN_DIR));
	await fs.writeBytes(
		webAdkOpfsPath(AX_SCHEDULE_REL_PATH),
		`${JSON.stringify(store, null, 2)}\n`,
		baseSha !== undefined ? { expectedSha256: baseSha } : undefined,
	);
}

export async function ensureAxSeedData(fs: WebFs = getWebFs()): Promise<void> {
	await withAxWriteLock(async () => {
		await fs.ensureDir(webAdkOpfsPath(AX_HIDDEN_DIR));
		await fs.ensureDir(webAdkOpfsPath(AX_WORK_DIR));
		await fs.ensureDir(webAdkOpfsPath(AX_DOCS_DIR));
		await fs.ensureDir(webAdkOpfsPath(AX_VIBE_DIR));

		const scheduleExists =
			(await fs.exists(webAdkOpfsPath(AX_SCHEDULE_REL_PATH))) ||
			(await fs.exists(webAdkOpfsPath(LEGACY_AX_SCHEDULE_REL_PATH)));
		if (!scheduleExists) {
			try {
				await writeScheduleStoreUnlocked(createEmptyScheduleStore(), fs, null);
			} catch (err) {
				if (!isAxCasConflictError(err)) throw err;
			}
		}

		const workIndexExists = await fs.exists(
			webAdkOpfsPath(AX_WORK_INDEX_REL_PATH),
		);
		if (!workIndexExists) {
			await fs.writeBytes(
				webAdkOpfsPath(AX_WORK_INDEX_REL_PATH),
				WELCOME_DOC_CONTENT,
			);
		}
	});
}

export async function listScheduleItems(
	filter: AxScheduleFilter = {},
	fs: WebFs = getWebFs(),
): Promise<AxScheduleItem[]> {
	const store = await readScheduleStore(fs);
	const now = filter.now ?? new Date();
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const scope = filter.scope ?? "all";

	return store.items
		.filter((item) => {
			if (filter.status && item.status !== filter.status) return false;
			if (filter.kind && item.kind !== filter.kind) return false;
			if (filter.docPath && item.docPath !== filter.docPath) return false;
			if (scope === "today") {
				return doesItemOccurOnDate(item, today);
			}
			if (scope === "week") {
				for (let offset = 0; offset < 7; offset++) {
					if (doesItemOccurOnDate(item, addDays(today, offset))) {
						return true;
					}
				}
				return false;
			}
			return true;
		})
		.sort((a, b) => a.start.localeCompare(b.start));
}

export async function upsertScheduleItem(
	input: AxScheduleUpsertInput,
	fs: WebFs = getWebFs(),
	now: Date = new Date(),
): Promise<AxScheduleItem> {
	const title = input.title?.trim() ?? "";
	if (!title) {
		throw new Error("ax_schedule_invalid: title is required");
	}
	const start = input.start?.trim() ?? "";
	if (!parseLocalStart(start)) {
		throw new Error(
			`ax_schedule_invalid: start must be YYYY-MM-DD or YYYY-MM-DDTHH:mm (got "${input.start}")`,
		);
	}
	let normalizedDocPath: string | undefined;
	if (input.docPath && input.docPath.trim()) {
		normalizedDocPath = validateAxRelativePath(input.docPath, {
			allowedPrefixes: AX_ALLOWED_PREFIXES,
		});
	}

	const saved = await withAxWriteLock(() =>
		runWithAxCasRetry(async () => {
			const { store, baseSha } = await readScheduleStoreWithSha(fs);
			const nowIso = now.toISOString();
			const existingIdx = input.id
				? store.items.findIndex((i) => i.id === input.id)
				: -1;
			const existing = existingIdx >= 0 ? store.items[existingIdx] : undefined;

			const nextItem: AxScheduleItem = {
				id: existing?.id ?? (input.id?.trim() || generateId()),
				title: title.slice(0, AX_TITLE_MAX_LEN),
				kind: input.kind ?? existing?.kind ?? "schedule",
				status: input.status ?? existing?.status ?? "todo",
				start,
				repeat: input.repeat ?? existing?.repeat ?? "none",
				updatedAt: nowIso,
			};

			if (nextItem.repeat === "weekly") {
				if (input.weekdays === null) {
					// explicitly cleared
				} else if (input.weekdays !== undefined) {
					const normalized = normalizeWeekdays(input.weekdays);
					if (normalized) nextItem.weekdays = normalized;
				} else if (existing?.weekdays) {
					nextItem.weekdays = existing.weekdays;
				}
			}

			if (input.end !== undefined) {
				if (input.end.trim()) nextItem.end = input.end.trim();
			} else if (existing?.end) {
				nextItem.end = existing.end;
			}

			if (input.allDay !== undefined) {
				nextItem.allDay = input.allDay;
			} else if (existing?.allDay !== undefined) {
				nextItem.allDay = existing.allDay;
			}

			if (input.reminderMinutesBefore === null) {
				// explicitly disabled
			} else if (
				typeof input.reminderMinutesBefore === "number" &&
				Number.isFinite(input.reminderMinutesBefore) &&
				input.reminderMinutesBefore >= 0
			) {
				nextItem.reminderMinutesBefore = Math.floor(input.reminderMinutesBefore);
			} else if (existing?.reminderMinutesBefore !== undefined) {
				nextItem.reminderMinutesBefore = existing.reminderMinutesBefore;
			}

			if (existing?.remindedAt && existing.start === start) {
				nextItem.remindedAt = existing.remindedAt;
			}

			if (input.docPath === null) {
				// explicitly cleared
			} else if (normalizedDocPath) {
				nextItem.docPath = normalizedDocPath;
			} else if (existing?.docPath) {
				nextItem.docPath = existing.docPath;
			}

			if (input.memo === null) {
				// explicitly cleared
			} else if (typeof input.memo === "string") {
				if (input.memo.trim()) {
					nextItem.memo = input.memo.slice(0, AX_MEMO_MAX_LEN);
				}
			} else if (existing?.memo) {
				nextItem.memo = existing.memo;
			}

			if (existingIdx >= 0) {
				store.items[existingIdx] = nextItem;
			} else {
				store.items.push(nextItem);
			}
			store.updatedAt = nowIso;
			await writeScheduleStoreUnlocked(store, fs, baseSha);
			return nextItem;
		}),
	);

	notifyAxWorkspaceChanged({
		scope: "schedule",
		path: AX_SCHEDULE_REL_PATH,
		action: "upsert",
	});
	return saved;
}

export async function completeScheduleItem(
	id: string,
	status: AxScheduleStatus = "done",
	fs: WebFs = getWebFs(),
	now: Date = new Date(),
): Promise<AxScheduleItem> {
	const updated = await withAxWriteLock(() =>
		runWithAxCasRetry(async () => {
			const { store, baseSha } = await readScheduleStoreWithSha(fs);
			const target = store.items.find((i) => i.id === id);
			if (!target) {
				throw new Error(`ax_schedule_not_found: ${id}`);
			}
			target.status = status;
			target.updatedAt = now.toISOString();
			store.updatedAt = target.updatedAt;
			await writeScheduleStoreUnlocked(store, fs, baseSha);
			return { ...target };
		}),
	);

	notifyAxWorkspaceChanged({
		scope: "schedule",
		path: AX_SCHEDULE_REL_PATH,
		action: "upsert",
	});
	return updated;
}

export async function acknowledgeReminder(
	id: string,
	occurrenceKey: string,
	fs: WebFs = getWebFs(),
	now: Date = new Date(),
): Promise<AxScheduleItem> {
	const updated = await withAxWriteLock(() =>
		runWithAxCasRetry(async () => {
			const { store, baseSha } = await readScheduleStoreWithSha(fs);
			const target = store.items.find((i) => i.id === id);
			if (!target) {
				throw new Error(`ax_schedule_not_found: ${id}`);
			}
			target.remindedAt = occurrenceKey;
			target.updatedAt = now.toISOString();
			store.updatedAt = target.updatedAt;
			await writeScheduleStoreUnlocked(store, fs, baseSha);
			return { ...target };
		}),
	);

	notifyAxWorkspaceChanged({
		scope: "schedule",
		path: AX_SCHEDULE_REL_PATH,
		action: "upsert",
	});
	return updated;
}

export async function deleteScheduleItem(
	id: string,
	fs: WebFs = getWebFs(),
	now: Date = new Date(),
): Promise<boolean> {
	const removed = await withAxWriteLock(() =>
		runWithAxCasRetry(async () => {
			const { store, baseSha } = await readScheduleStoreWithSha(fs);
			const before = store.items.length;
			store.items = store.items.filter((i) => i.id !== id);
			if (store.items.length === before) return false;
			store.updatedAt = now.toISOString();
			await writeScheduleStoreUnlocked(store, fs, baseSha);
			return true;
		}),
	);

	if (removed) {
		notifyAxWorkspaceChanged({
			scope: "schedule",
			path: AX_SCHEDULE_REL_PATH,
			action: "delete",
		});
	}
	return removed;
}

// ─── Docs & Vibe Files CRUD + Upload ─────────────────────────────────────────

function scopeForRelPath(relPath: string): AxFileScope {
	return relPath.startsWith(`${AX_VIBE_DIR}/`) ? "vibe" : "docs";
}

function byteLengthUtf8(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

const BINARY_AX_EXTENSIONS = new Set([
	".pdf",
	".zip",
	".docx",
	".xlsx",
	".pptx",
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".bin",
]);

const AX_MIME_BY_EXT: Record<string, string> = {
	".md": "text/markdown;charset=utf-8",
	".markdown": "text/markdown;charset=utf-8",
	".txt": "text/plain;charset=utf-8",
	".csv": "text/csv;charset=utf-8",
	".log": "text/plain;charset=utf-8",
	".html": "text/html;charset=utf-8",
	".htm": "text/html;charset=utf-8",
	".json": "application/json;charset=utf-8",
	".hwpx": "application/hwp+zip",
	".hwp": "application/x-hwp",
	".hwp5": "application/x-hwp",
	".pdf": "application/pdf",
	".docx":
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	".xlsx":
		"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	".pptx":
		"application/vnd.openxmlformats-officedocument.presentationml.presentation",
	".zip": "application/zip",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".svg": "image/svg+xml",
};

export function isBinaryAxFileName(fileName: string): boolean {
	const leaf = fileName.trim().split(/[/\\]/).pop() ?? "";
	const { ext } = splitNameAndExt(leaf);
	return isAxHwpFileName(leaf) || BINARY_AX_EXTENSIONS.has(ext.toLowerCase());
}

export function guessAxFileMimeType(fileName: string): string {
	const leaf = fileName.trim().split(/[/\\]/).pop() ?? "";
	const { ext } = splitNameAndExt(leaf);
	return AX_MIME_BY_EXT[ext.toLowerCase()] ?? "application/octet-stream";
}

async function collectFilesRecursive(
	fs: WebFs,
	relDir: string,
	scope: AxFileScope,
	out: AxDocEntry[],
): Promise<void> {
	const entries = (await fs.listEntries?.(webAdkOpfsPath(relDir))) ?? [];
	for (const name of entries) {
		if (!name || name.startsWith(".")) continue;
		const relPath = `${relDir}/${name}`;
		if (isBinaryAxFileName(name)) {
			const bytes = await fs.readBytes?.(webAdkOpfsPath(relPath));
			if (bytes) {
				out.push({
					path: relPath,
					name,
					scope,
					size: bytes.byteLength,
					preview: `(바이너리 파일 · ${bytes.byteLength} bytes)`,
				});
			} else {
				await collectFilesRecursive(fs, relPath, scope, out);
			}
			continue;
		}
		const content = await fs.readText(webAdkOpfsPath(relPath));
		if (content !== null) {
			const preview = content.replace(/\s+/g, " ").trim().slice(0, 140);
			out.push({
				path: relPath,
				name,
				scope,
				size: byteLengthUtf8(content),
				preview,
			});
		} else {
			// Might be a subdirectory
			await collectFilesRecursive(fs, relPath, scope, out);
		}
	}
}

export async function listAxFiles(
	scope: AxFileScope | "all" = "all",
	query?: string,
	fs: WebFs = getWebFs(),
): Promise<AxDocEntry[]> {
	const results: AxDocEntry[] = [];
	const seen = new Set<string>();
	const addUnique = (entries: AxDocEntry[]) => {
		for (const entry of entries) {
			if (seen.has(entry.path)) continue;
			seen.add(entry.path);
			results.push(entry);
		}
	};

	if (scope === "docs" || scope === "all") {
		const docsEntries: AxDocEntry[] = [];
		await collectFilesRecursive(fs, AX_DOCS_DIR, "docs", docsEntries);
		addUnique(docsEntries);

		// Include files directly in `work/` (e.g. uploaded via File Explorer) without
		// duplicating `work/docs/` or leaking `work/vibe/` into `scope === "docs"`.
		const workEntries = (await fs.listEntries?.(webAdkOpfsPath(AX_WORK_DIR))) ?? [];
		for (const name of workEntries) {
			if (!name || name.startsWith(".") || name === "docs" || name === "vibe") {
				continue;
			}
			const relPath = `${AX_WORK_DIR}/${name}`;
			if (seen.has(relPath)) continue;
			if (isBinaryAxFileName(name)) {
				const bytes = await fs.readBytes?.(webAdkOpfsPath(relPath));
				if (bytes) {
					seen.add(relPath);
					results.push({
						path: relPath,
						name,
						scope: "docs",
						size: bytes.byteLength,
						preview: `(바이너리 파일 · ${bytes.byteLength} bytes)`,
					});
				}
				continue;
			}
			const content = await fs.readText(webAdkOpfsPath(relPath));
			if (content !== null) {
				seen.add(relPath);
				results.push({
					path: relPath,
					name,
					scope: "docs",
					size: byteLengthUtf8(content),
					preview: content.replace(/\s+/g, " ").trim().slice(0, 140),
				});
			} else {
				const subEntries: AxDocEntry[] = [];
				await collectFilesRecursive(fs, relPath, "docs", subEntries);
				addUnique(subEntries);
			}
		}

		const projectEntries: AxDocEntry[] = [];
		await collectFilesRecursive(fs, AX_PROJECTS_DIR, "docs", projectEntries);
		addUnique(projectEntries);
	}
	if (scope === "vibe" || scope === "all") {
		const vibeEntries: AxDocEntry[] = [];
		await collectFilesRecursive(fs, AX_VIBE_DIR, "vibe", vibeEntries);
		addUnique(vibeEntries);
	}
	const q = query?.trim().toLowerCase();
	const filtered = q
		? results.filter(
				(entry) =>
					entry.name.toLowerCase().includes(q) ||
					entry.path.toLowerCase().includes(q) ||
					entry.preview.toLowerCase().includes(q),
			)
		: results;
	return filtered.sort((a, b) => a.path.localeCompare(b.path));
}

export async function readAxDoc(
	relPath: string,
	fs: WebFs = getWebFs(),
): Promise<string | null> {
	const safePath = validateAxRelativePath(relPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	if (isAxHwpFileName(safePath)) {
		return (await readAxHwpDocument(safePath, fs))?.markdown ?? null;
	}
	assertAxTextPath(safePath);
	return fs.readText(webAdkOpfsPath(safePath));
}

function assertAxTextPath(path: string): void {
	if (isBinaryAxFileName(path)) {
		throw new Error(`ax_doc_binary: "${path}" requires the binary file operation`);
	}
}

export interface AxFileBytesResult {
	path: string;
	fileName: string;
	bytes: Uint8Array;
	mimeType: string;
}

/**
 * Read raw bytes (preserving binary formats like `.hwpx`, `.hwp`, `.pdf` as well as UTF-8 text)
 * from OPFS (`work/`, `work/docs/`, or `work/vibe/`).
 */
export async function readAxFileBytes(
	relPath: string,
	fs: WebFs = getWebFs(),
): Promise<AxFileBytesResult | null> {
	const safePath = validateAxRelativePath(relPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	const fullPath = webAdkOpfsPath(safePath);
	let bytes: Uint8Array | null = null;
	if (typeof fs.readBytes === "function") {
		bytes = await fs.readBytes(fullPath);
	} else {
		assertAxTextPath(safePath);
		const text = await fs.readText(fullPath);
		if (text !== null) {
			bytes = new TextEncoder().encode(text);
		}
	}
	if (bytes === null) return null;
	const fileName = safePath.split("/").pop() ?? "download";
	return {
		path: safePath,
		fileName,
		bytes,
		mimeType: guessAxFileMimeType(fileName),
	};
}

export async function writeAxDoc(
	relPath: string,
	content: string,
	fs: WebFs = getWebFs(),
): Promise<{ path: string; size: number }> {
	const safePath = validateAxRelativePath(relPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	assertAxTextPath(safePath);
	const size = byteLengthUtf8(content);
	if (size > AX_DOC_MAX_BYTES) {
		throw new Error(
			`ax_doc_too_large: ${size} bytes exceeds ${AX_DOC_MAX_BYTES} byte limit`,
		);
	}
	await withAxWriteLock(async () => {
		await fs.writeBytes(webAdkOpfsPath(safePath), content);
	});
	notifyAxWorkspaceChanged({
		scope: scopeForRelPath(safePath),
		path: safePath,
		action: "write",
	});
	return { path: safePath, size };
}

export async function deleteAxDoc(
	relPath: string,
	fs: WebFs = getWebFs(),
): Promise<boolean> {
	const safePath = validateAxRelativePath(relPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	if (typeof fs.removeFile !== "function") {
		throw new Error("ax_doc_delete_unsupported: WebFs lacks removeFile");
	}
	const opfsPath = webAdkOpfsPath(safePath);
	const existed = await withAxWriteLock(async () => {
		const present = await fs.exists(opfsPath);
		if (!present) return false;
		await fs.removeFile?.(opfsPath);
		return true;
	});
	if (existed) {
		notifyAxWorkspaceChanged({
			scope: scopeForRelPath(safePath),
			path: safePath,
			action: "delete",
		});
	}
	return existed;
}

export interface AxDocRenameResult {
	fromPath: string;
	toPath: string;
	size: number;
	unchanged?: boolean;
}

export async function renameAxDoc(
	fromPath: string,
	toPath: string,
	options?: { overwrite?: boolean },
	fs: WebFs = getWebFs(),
): Promise<AxDocRenameResult> {
	const safeFrom = validateAxRelativePath(fromPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	const safeTo = validateAxRelativePath(toPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	for (const candidate of [safeFrom, safeTo]) {
		const lower = candidate.toLowerCase();
		const leaf = candidate.split("/").pop()?.toLowerCase() ?? "";
		if (
			leaf === AX_AGENTS_MD_REL_PATH.toLowerCase() ||
			lower === AX_DECISIONS_REL_PATH.toLowerCase() ||
			lower === LEGACY_AX_DECISIONS_REL_PATH.toLowerCase()
		) {
			throw new Error(`ax_doc_rename_protected: ${candidate}`);
		}
	}
	if (typeof fs.readBytes !== "function") {
		throw new Error("ax_doc_rename_unsupported: WebFs lacks readBytes");
	}
	if (typeof fs.removeFile !== "function") {
		throw new Error("ax_doc_rename_unsupported: WebFs lacks removeFile");
	}
	const srcOpfs = webAdkOpfsPath(safeFrom);
	const dstOpfs = webAdkOpfsPath(safeTo);
	const overwrite = options?.overwrite === true;

	const result = await withAxWriteLock(async () => {
		const bytes = await fs.readBytes!(srcOpfs);
		if (bytes === null) {
			throw new Error(`File not found: ${safeFrom}`);
		}
		if (safeFrom === safeTo) {
			return {
				fromPath: safeFrom,
				toPath: safeTo,
				size: bytes.byteLength,
				unchanged: true,
			};
		}
		if (!overwrite && (await fs.exists(dstOpfs))) {
			throw new Error(`Target already exists: ${safeTo}`);
		}
		await fs.writeBytes(dstOpfs, bytes);
		await fs.removeFile!(srcOpfs);
		return {
			fromPath: safeFrom,
			toPath: safeTo,
			size: bytes.byteLength,
		};
	});

	if (!result.unchanged) {
		notifyAxWorkspaceChanged({
			scope: scopeForRelPath(safeTo),
			path: safeTo,
			action: "rename",
		});
	}
	return result;
}

/**
 * Upload a file into OPFS (`work/docs/` or `work/vibe/`) while preserving the
 * original uploaded filename (no opaque P1/P2/P3 codes).
 */
export async function uploadAxFile(
	originalFileName: string,
	content: string | Uint8Array,
	scope: AxFileScope = "docs",
	options?: { overwrite?: boolean },
	fs: WebFs = getWebFs(),
): Promise<{ path: string; fileName: string; size: number }> {
	const safeName = sanitizeUploadedFileName(originalFileName);
	if (typeof content === "string") assertAxTextPath(safeName);
	const byteLength =
		typeof content === "string"
			? byteLengthUtf8(content)
			: content.byteLength;
	if (byteLength > AX_DOC_MAX_BYTES) {
		throw new Error(
			`ax_doc_too_large: ${byteLength} bytes exceeds ${AX_DOC_MAX_BYTES} byte limit`,
		);
	}

	const dir = scope === "vibe" ? AX_VIBE_DIR : AX_DOCS_DIR;
	const result = await withAxWriteLock(async () => {
		await fs.ensureDir(webAdkOpfsPath(dir));
		let finalName = safeName;
		let candidateRel = `${dir}/${finalName}`;
		if (!options?.overwrite) {
			const { stem, ext } = splitNameAndExt(safeName);
			let counter = 2;
			while (await fs.exists(webAdkOpfsPath(candidateRel))) {
				finalName = `${stem} (${counter})${ext}`;
				candidateRel = `${dir}/${finalName}`;
				counter += 1;
			}
		}
		const safePath = validateAxRelativePath(candidateRel, {
			allowedPrefixes: [dir],
		});
		await fs.writeBytes(webAdkOpfsPath(safePath), content);
		return { path: safePath, fileName: finalName, size: byteLength };
	});

	notifyAxWorkspaceChanged({
		scope,
		path: result.path,
		action: "upload",
	});
	return result;
}

// ─── AGENTS.md Reflection & Doc → Interactive Web Preview ────────────────────

export async function readAgentsMdSummary(
	fs: WebFs = getWebFs(),
): Promise<AxAgentsMdSummary> {
	const content = await fs.readText(webAdkOpfsPath(AX_AGENTS_MD_REL_PATH));
	if (content === null) {
		return { exists: false, content: "", referencedPaths: [] };
	}
	const matches = content.match(/work\/(?:docs|vibe)\/[^\s`'"()[\]]+/g) ?? [];
	const referencedPaths = [...new Set(matches)];
	return { exists: true, content, referencedPaths };
}

export function isDocReflectedInAgentsMd(
	docPath: string,
	docName: string,
	agentsMd: AxAgentsMdSummary,
): boolean {
	if (!agentsMd.exists) return false;
	return (
		agentsMd.referencedPaths.includes(docPath) ||
		agentsMd.content.includes(docPath) ||
		agentsMd.content.includes(docName)
	);
}

export async function appendDocRefToAgentsMd(
	docPath: string,
	summaryNote?: string,
	fs: WebFs = getWebFs(),
): Promise<{ updated: boolean; content: string }> {
	const safePath = validateAxRelativePath(docPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	const res = await withAxWriteLock(async () => {
		const existing =
			(await fs.readText(webAdkOpfsPath(AX_AGENTS_MD_REL_PATH))) ??
			"# Naia Personal AX Agent\n";
		if (existing.includes(safePath)) {
			return { updated: false, content: existing };
		}
		const sectionHeader = "## 개인 AX 참조 문서";
		const note = summaryNote?.trim() ? ` — ${summaryNote.trim()}` : "";
		const line = `- \`${safePath}\`${note}`;
		const nextContent = existing.includes(sectionHeader)
			? `${existing.trimEnd()}\n${line}\n`
			: `${existing.trimEnd()}\n\n${sectionHeader}\n${line}\n`;
		await fs.writeBytes(webAdkOpfsPath(AX_AGENTS_MD_REL_PATH), nextContent);
		return { updated: true, content: nextContent };
	});
	if (res.updated) {
		notifyAxWorkspaceChanged({
			scope: "agents",
			path: AX_AGENTS_MD_REL_PATH,
			action: "write",
		});
	}
	return res;
}

export function isAxHwpFileName(fileName: string): boolean {
	const leaf = fileName.trim().split(/[/\\]/).pop() ?? "";
	return /\.hwp[5x]?$/i.test(leaf);
}

/**
 * Read an OPFS Hangul document (`.hwp`/`.hwpx`) as reviewable Markdown.
 * The stored bytes are parsed record by record — never decoded as text —
 * so refresh/reopen always reflects the preserved original bytes.
 */
export async function readAxHwpDocument(
	relPath: string,
	fs: WebFs = getWebFs(),
) {
	const file = await readAxFileBytes(relPath, fs);
	return file ? { path: file.path, ...extractAxHwpDocument(file.bytes) } : null;
}

export interface AxHwpxSubmissionResult {
	path: string;
	size: number;
	replacements: number;
}

/**
 * Fill an approved OPFS Markdown file into a submission HWPX template (or generate
 * a standards-compliant OWPML `.hwpx` directly when no `.hwpx` template is given
 * or when the source is an `.hwp` original) and save it as a separate `.hwpx` file.
 */
export async function saveAxHwpxSubmission(
	templatePath: string | undefined,
	markdownPath: string,
	outputPath: string,
	fs: WebFs = getWebFs(),
): Promise<AxHwpxSubmissionResult> {
	const safeTemplate = templatePath?.trim()
		? validateAxRelativePath(templatePath, {
				allowedPrefixes: AX_ALLOWED_PREFIXES,
			})
		: undefined;
	const safeMarkdown = validateAxRelativePath(markdownPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	const safeOutput = validateAxRelativePath(outputPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	if (!/\.hwpx$/i.test(safeOutput)) {
		throw new Error(`ax_hwpx_invalid_output: "${outputPath}" must end with .hwpx`);
	}
	if (!/\.(?:md|markdown)$/i.test(safeMarkdown)) {
		throw new Error(`ax_hwpx_invalid_markdown: "${markdownPath}" must end with .md or .markdown`);
	}
	const result = await withAxWriteLock(async () => {
		const output = webAdkOpfsPath(safeOutput);
		if (
			(safeTemplate !== undefined && safeOutput === safeTemplate) ||
			(await fs.exists(output))
		) {
			throw new Error(`ax_hwpx_output_exists: "${safeOutput}" needs a new filename`);
		}
		const markdown = await fs.readText(webAdkOpfsPath(safeMarkdown));
		if (markdown === null) throw new Error(`ax_doc_not_found: ${safeMarkdown}`);

		let filled: { bytes: Uint8Array; replacements: number };
		if (!safeTemplate) {
			filled = createHwpxFromMarkdown(markdown);
		} else {
			const templateFile = await readAxFileBytes(safeTemplate, fs);
			if (!templateFile) throw new Error(`ax_doc_not_found: ${safeTemplate}`);
			const kind = detectAxHwpKind(templateFile.bytes);
			if (kind === "hwp5") {
				// Validate the uploaded HWP5 original before generating clean OWPML HWPX.
				extractAxHwpDocument(templateFile.bytes);
				filled = createHwpxFromMarkdown(markdown);
			} else if (kind === "hwpx") {
				// Fail closed on broken/corrupt HWPX packages before any fallback.
				validateHwpxPackage(templateFile.bytes);
				try {
					filled = fillAxHwpxFromMarkdown(templateFile.bytes, markdown);
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					const isStructureMismatch =
						msg.includes("approved body paragraph is missing") ||
						msg.includes("approved Markdown is missing an HWPX table") ||
						msg.includes("approved Markdown fields do not match the HWPX template") ||
						msg.includes("approved table rows do not match a supported HWPX table");
					if (!isStructureMismatch) throw err;
					filled = createHwpxFromMarkdown(markdown);
				}
			} else {
				throw new Error(
					"ax_hwp_unsupported: submission template is not a Hangul (HWP/HWPX) document",
				);
			}
		}

		await fs.writeBytes(output, filled.bytes);
		return {
			path: safeOutput,
			size: filled.bytes.byteLength,
			replacements: filled.replacements,
		};
	});
	notifyAxWorkspaceChanged({
		scope: scopeForRelPath(safeOutput),
		path: safeOutput,
		action: "write",
	});
	return result;
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function markdownToSimpleHtml(markdown: string): string {
	const lines = markdown.split(/\r?\n/);
	const out: string[] = [];
	let inList = false;

	const closeList = () => {
		if (inList) {
			out.push("</ul>");
			inList = false;
		}
	};

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) {
			closeList();
			continue;
		}
		if (line.startsWith("### ")) {
			closeList();
			out.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
		} else if (line.startsWith("## ")) {
			closeList();
			out.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
		} else if (line.startsWith("# ")) {
			closeList();
			out.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
		} else if (/^[-*]\s+/.test(line)) {
			if (!inList) {
				out.push("<ul>");
				inList = true;
			}
			const itemText = line.replace(/^[-*]\s+/, "");
			out.push(`<li>${escapeHtml(itemText)}</li>`);
		} else {
			closeList();
			out.push(`<p>${escapeHtml(line)}</p>`);
		}
	}
	closeList();
	return out.join("\n");
}

/**
 * Convert a Markdown/text document in `work/docs/` into a standalone
 * interactive HTML page in `work/vibe/<stem>.html` (preserving original name).
 */
export async function createWebPreviewFromDoc(
	docPath: string,
	fs: WebFs = getWebFs(),
	savedText?: string,
): Promise<{ path: string; html: string }> {
	const safeDocPath = validateAxRelativePath(docPath, {
		allowedPrefixes: [AX_DOCS_DIR],
	});
	assertAxTextPath(safeDocPath);
	// Use the committed edit passed by the UI even if another save has since run.
	const content = savedText?.replace(/^\uFEFF/, "") ?? await fs.readText(webAdkOpfsPath(safeDocPath));
	if (content === null) {
		throw new Error(`ax_doc_not_found: ${safeDocPath}`);
	}
	const fileName = safeDocPath.split("/").pop() ?? "preview.md";
	const { stem } = splitNameAndExt(fileName);
	const targetPath = `${AX_VIBE_DIR}/${stem}.html`;
	const headingMatch = /^#\s+(.+)$/m.exec(content);
	const pageTitle = headingMatch?.[1]?.trim() || stem;
	const bodyHtml = markdownToSimpleHtml(content);

	const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(pageTitle)}</title>
<style>
  :root { color-scheme: light dark; --bg: #0f172a; --card: #1e293b; --fg: #f8fafc; --muted: #94a3b8; --accent: #38bdf8; }
  body.light { --bg: #f8fafc; --card: #ffffff; --fg: #0f172a; --muted: #475569; --accent: #0284c7; }
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); padding: 24px; line-height: 1.6; }
  .wrap { max-width: 760px; margin: 0 auto; background: var(--card); border-radius: 14px; padding: 28px; box-shadow: 0 8px 28px rgba(0,0,0,.18); }
  .toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 18px; border-bottom: 1px solid rgba(148,163,184,.25); padding-bottom: 12px; }
  .badge { font-size: 12px; color: var(--muted); }
  button { background: var(--accent); color: #fff; border: 0; border-radius: 8px; padding: 6px 12px; cursor: pointer; font-weight: 600; }
  h1 { margin-top: 0; }
  ul { padding-left: 20px; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="toolbar">
      <span class="badge">원본 문서: ${escapeHtml(safeDocPath)}</span>
      <button type="button" id="theme-toggle">테마 전환</button>
    </div>
    <main>
${bodyHtml}
    </main>
  </div>
  <script>
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      document.body.classList.toggle("light");
    });
  </script>
</body>
</html>
`;
	await writeAxDoc(targetPath, html, fs);
	return { path: targetPath, html };
}

// ─── Decisions Log (opfs://naia-adk/ax/decisions.json) ───────────────────────

function parseDecisionStore(raw: string | null): AxDecisionRecord[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (Array.isArray(parsed)) {
			return parsed.filter(
				(item): item is AxDecisionRecord =>
					Boolean(item) &&
					typeof item === "object" &&
					typeof (item as AxDecisionRecord).id === "string" &&
					typeof (item as AxDecisionRecord).code === "string",
			);
		}
		if (
			parsed &&
			typeof parsed === "object" &&
			Array.isArray((parsed as AxDecisionStore).items)
		) {
			return (parsed as AxDecisionStore).items.filter(
				(item): item is AxDecisionRecord =>
					Boolean(item) &&
					typeof item === "object" &&
					typeof item.id === "string" &&
					typeof item.code === "string",
			);
		}
	} catch {
		// Corrupted JSON falls back to empty list
	}
	return [];
}

export async function readAxDecisions(
	fs: WebFs = getWebFs(),
): Promise<AxDecisionRecord[]> {
	const raw = await readTextWithLegacyFallback(
		fs,
		AX_DECISIONS_REL_PATH,
		LEGACY_AX_DECISIONS_REL_PATH,
	);
	return parseDecisionStore(raw);
}

export async function appendAxDecision(
	record: AxDecisionRecord,
	deps?: {
		fs?: WebFs;
		withLock?: <T>(fn: () => Promise<T>) => Promise<T>;
		notifyChange?: (event: Omit<AxWorkspaceChangedEvent, "timestamp">) => void;
	},
): Promise<AxDecisionRecord[]> {
	const fs = deps?.fs ?? getWebFs();
	const runLocked = deps?.withLock ?? withAxWriteLock;
	const notify = deps?.notifyChange ?? notifyAxWorkspaceChanged;
	const updated = await runLocked(async () => {
		const existing = await readAxDecisions(fs);
		const next = [...existing, record];
		const store: AxDecisionStore = {
			version: 1,
			updatedAt: record.decidedAt,
			items: next,
		};
		await fs.ensureDir(webAdkOpfsPath(AX_HIDDEN_DIR));
		await fs.writeBytes(
			webAdkOpfsPath(AX_DECISIONS_REL_PATH),
			`${JSON.stringify(store, null, 2)}\n`,
		);
		return next;
	});
	notify({
		scope: "decisions",
		path: AX_DECISIONS_REL_PATH,
		action: "upsert",
	});
	return updated;
}

export const AX_DOC_NOTES_REL_PATH = ".ax/doc-notes.json";
export const LEGACY_AX_DOC_NOTES_REL_PATH = "ax/doc-notes.json";

export interface AxDocNoteRecord {
	id: string;
	source: string;
	path: string;
	quote: string | null;
	body: string;
	author?: "user" | "ai" | string;
	status: "open" | "resolved";
	reply: string | null;
	createdAt: string;
	updatedAt: string;
	resolvedAt: string | null;
}

interface AxDocNotesStoreFile {
	version: 1;
	updatedAt: string;
	byDocPath: Record<string, AxDocNoteRecord[]>;
}

function generateNoteId(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return `note-${crypto.randomUUID().slice(0, 8)}`;
	}
	return `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function addAxDocNote(
	docPath: string,
	input: {
		quote?: string;
		text: string;
		author?: "user" | "ai" | string;
		reply?: string | null;
	},
	fsArg?: WebFs,
): Promise<AxDocNoteRecord> {
	const fs = fsArg ?? getWebFs();
	const normalizedPath = validateAxRelativePath(docPath, {
		allowedPrefixes: AX_ALLOWED_PREFIXES,
	});
	const text = input.text.trim();
	if (!text) throw new Error("ax_note_invalid: text is required");
	const author =
		typeof input.author === "string" && input.author.trim()
			? input.author.trim()
			: "user";

	return withAxWriteLock(async () => {
		const raw = await readTextWithLegacyFallback(
			fs,
			AX_DOC_NOTES_REL_PATH,
			LEGACY_AX_DOC_NOTES_REL_PATH,
		);
		let byDocPath: Record<string, AxDocNoteRecord[]> = {};
		if (raw) {
			try {
				const parsed = JSON.parse(raw) as Partial<AxDocNotesStoreFile>;
				if (parsed.byDocPath && typeof parsed.byDocPath === "object") {
					byDocPath = { ...parsed.byDocPath };
				}
			} catch {
				byDocPath = {};
			}
		}
		const nowIso = new Date().toISOString();
		const note: AxDocNoteRecord = {
			id: generateNoteId(),
			source: "opfs",
			path: normalizedPath,
			quote: (input.quote ?? "").trim() || null,
			body: text,
			author,
			status: "open",
			reply: typeof input.reply === "string" ? input.reply : null,
			createdAt: nowIso,
			updatedAt: nowIso,
			resolvedAt: null,
		};
		const prev = Array.isArray(byDocPath[normalizedPath])
			? byDocPath[normalizedPath]
			: [];
		byDocPath[normalizedPath] = [note, ...prev];
		await fs.ensureDir(webAdkOpfsPath(AX_HIDDEN_DIR));
		await fs.writeBytes(
			webAdkOpfsPath(AX_DOC_NOTES_REL_PATH),
			JSON.stringify(
				{
					version: 1,
					updatedAt: new Date().toISOString(),
					byDocPath,
				} satisfies AxDocNotesStoreFile,
				null,
				2,
			),
		);
		notifyAxWorkspaceChanged({
			scope: "notes",
			path: AX_DOC_NOTES_REL_PATH,
			action: "upsert",
		});
		return note;
	});
}
