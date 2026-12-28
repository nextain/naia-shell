import { loadConfig, resolveRuntimeGatewayUrl } from "../config";
import { getLocale } from "../i18n";
import { usage } from "../usage-runtime";
import { isWebMode } from "../web-runtime/web-assets";
import { isWebAuthenticated } from "../web-runtime/web-auth";

export type TelemetrySurface = "web" | "web_app" | "desktop" | "mobile";

export type ModelDownloadCategory =
	| "webllm"
	| "local_tts"
	| "hf_weights"
	| "client_release";

export interface UiClickEvent {
	surface: TelemetrySurface;
	track_id: string;
	screen: string;
	label: string;
	session_id: string;
	is_authed: boolean;
	locale: string;
	ts: number;
	event_type?: "ui_click" | "model_download";
	category?: ModelDownloadCategory;
	model_id?: string;
	version?: string;
	source?: "client_telemetry";
}

export interface ModelDownloadEventInput {
	category: "webllm" | "local_tts";
	model_id: string;
	version?: string;
}

export interface InstallUiClickTrackerOptions {
	endpoint?: string;
	batchSize?: number;
	flushIntervalMs?: number;
	resolveSurface?: () => TelemetrySurface;
	resolveScreen?: () => string;
	resolveIsAuthed?: () => boolean;
	resolveLocale?: () => string;
}

const TRACKABLE_SELECTOR = 'button, a, [role="button"], [data-track-id]';
const PII_CONTAINER_SELECTOR =
	'.chat-message, .chat-messages, [data-chat-message], [data-message-content], [data-pii-exclude], [contenteditable]:not([contenteditable="false" i])';
const INPUT_TAG_NAMES = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const SKIP_TEXT_TAG_NAMES = new Set([
	"STYLE",
	"SCRIPT",
	"NOSCRIPT",
	"TEMPLATE",
]);
const ANON_SESSION_ID_RE = /^anon_[a-z0-9]{8,58}$/i;
const MAX_TEXT_WALK_NODES = 64;
const MAX_TEXT_WALK_CHARS = 256;

const SESSION_ID_STORAGE_KEY = "naia-telemetry-sid";
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_FLUSH_INTERVAL_MS = 5_000;
const MAX_EXPLICIT_TRACK_ID_LEN = 64;
const MAX_AUTO_TRACK_ID_LEN = 48;
const MAX_AUTO_SCREEN_SEG_LEN = 16;
const MAX_LABEL_LEN = 48;
const MAX_SCREEN_LEN = 64;
const MAX_QUEUE_SIZE = 200;
const MOBILE_VIEWPORT_MAX_WIDTH = 768;

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const KNOWN_SECRET_PREFIX_RE =
	/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|xox[baprs]|AIza|naia_)[A-Za-z0-9_-]{8,}\b/i;
const BEARER_RE = /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i;
const SECRET_KV_RE =
	/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|pwd|auth(?:orization)?|session[_-]?id|cookie)\s*[:=]\s*\S+/i;
const URL_RE = /https?:\/\/\S+/i;
const LONG_OPAQUE_TOKEN_RE =
	/\b(?=[A-Za-z0-9_-]{24,}\b)(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{24,}\b/;
const PHONE_OR_CARD_CANDIDATE_RE =
	/(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{2,4}\)?[-.\s]?){2,}\d{3,4}/g;
const UUID_SEGMENT_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedSessionId: string | null = null;
let activeCleanup: (() => void) | null = null;
const emittedModelDownloads = new Set<string>();

export function containsPii(raw: string): boolean {
	if (!raw) return false;
	if (
		EMAIL_RE.test(raw) ||
		JWT_RE.test(raw) ||
		KNOWN_SECRET_PREFIX_RE.test(raw) ||
		BEARER_RE.test(raw) ||
		SECRET_KV_RE.test(raw) ||
		URL_RE.test(raw) ||
		LONG_OPAQUE_TOKEN_RE.test(raw)
	) {
		return true;
	}
	const digitMatches = raw.match(PHONE_OR_CARD_CANDIDATE_RE);
	if (digitMatches) {
		for (const match of digitMatches) {
			const digitCount = match.replace(/\D/g, "").length;
			if (digitCount >= 9) return true;
		}
	}
	return false;
}

function collapseWhitespace(raw: string): string {
	return raw.replace(/\s+/g, " ").trim();
}

function generateAnonSessionId(): string {
	try {
		if (
			typeof crypto !== "undefined" &&
			typeof crypto.randomUUID === "function"
		) {
			return `anon_${crypto.randomUUID().replace(/-/g, "")}`;
		}
	} catch {
		// fall through to Math.random fallback
	}
	const rand =
		Math.random().toString(36).slice(2) + Date.now().toString(36);
	return `anon_${rand}`;
}

export function getOrCreateTelemetrySessionId(): string {
	if (cachedSessionId) return cachedSessionId;
	try {
		const storage = (
			globalThis as {
				sessionStorage?: {
					getItem(key: string): string | null;
					setItem(key: string, value: string): void;
				};
			}
		).sessionStorage;
		const existing = storage?.getItem(SESSION_ID_STORAGE_KEY)?.trim();
		if (existing && ANON_SESSION_ID_RE.test(existing)) {
			cachedSessionId = existing;
			return cachedSessionId;
		}
		const fresh = generateAnonSessionId();
		storage?.setItem(SESSION_ID_STORAGE_KEY, fresh);
		cachedSessionId = fresh;
		return fresh;
	} catch {
		cachedSessionId = generateAnonSessionId();
		return cachedSessionId;
	}
}

export function resolveTelemetrySurface(): TelemetrySurface {
	try {
		if (!isWebMode()) return "desktop";
		if (
			typeof window !== "undefined" &&
			typeof window.innerWidth === "number" &&
			window.innerWidth > 0 &&
			window.innerWidth < MOBILE_VIEWPORT_MAX_WIDTH
		) {
			return "mobile";
		}
		return "web_app";
	} catch {
		return "desktop";
	}
}

export function resolveTelemetryEndpoint(): string {
	try {
		const base = resolveRuntimeGatewayUrl().trim().replace(/\/+$/u, "");
		if (base) return `${base}/v1/telemetry/ui-events`;
	} catch {
		// fall through
	}
	try {
		if (isWebMode()) return "/v1/telemetry/ui-events";
	} catch {
		// fall through
	}
	return "https://api.naia.land/v1/telemetry/ui-events";
}

function safeDecodePathSegment(seg: string): string {
	try {
		return decodeURIComponent(seg);
	} catch {
		return seg;
	}
}

export function resolveTelemetryScreen(pathnameOverride?: string): string {
	try {
		const rawPath =
			pathnameOverride ??
			(typeof window !== "undefined" ? window.location.pathname : "/");
		// Strip query string and hash defensively if ever passed
		const pathOnly = (rawPath || "/").split(/[?#]/, 1)[0] || "/";
		const segments = pathOnly
			.split("/")
			.filter(Boolean)
			.map((seg) => {
				const decoded = safeDecodePathSegment(seg);
				if (
					UUID_SEGMENT_RE.test(decoded) ||
					containsPii(decoded) ||
					containsPii(seg) ||
					decoded.length > 32 ||
					seg.length > 32
				) {
					return ":id";
				}
				return seg;
			});
		const normalized = segments.length > 0 ? `/${segments.join("/")}` : "/";
		return normalized.slice(0, MAX_SCREEN_LEN);
	} catch {
		return "/";
	}
}

function resolveTelemetryIsAuthed(): boolean {
	try {
		if (isWebMode()) {
			return isWebAuthenticated();
		}
		const cfg = loadConfig();
		return Boolean(cfg?.gatewayToken?.trim());
	} catch {
		return false;
	}
}

function resolveTelemetryLocale(): string {
	try {
		return getLocale() || "en";
	} catch {
		return "en";
	}
}

function isInsidePiiContainer(el: Element): boolean {
	try {
		return Boolean(el.closest(PII_CONTAINER_SELECTOR));
	} catch {
		return false;
	}
}

function isFormInputElement(el: Element): boolean {
	if (INPUT_TAG_NAMES.has(el.tagName)) return true;
	const contentEditable = el.getAttribute("contenteditable");
	if (contentEditable === null) return false;
	return contentEditable.trim().toLowerCase() !== "false";
}

function matchesPiiContainer(el: Element): boolean {
	try {
		return el.matches(PII_CONTAINER_SELECTOR);
	} catch {
		return false;
	}
}

function extractSafeTextContent(el: Element): string {
	if (isInsidePiiContainer(el) || isFormInputElement(el)) return "";
	const parts: string[] = [];
	let visitedNodes = 0;
	let totalChars = 0;
	const walk = (node: Node) => {
		if (
			visitedNodes >= MAX_TEXT_WALK_NODES ||
			totalChars >= MAX_TEXT_WALK_CHARS
		) {
			return;
		}
		visitedNodes += 1;
		if (node.nodeType === 3) {
			// TEXT_NODE
			const val = node.nodeValue;
			if (val) {
				const remaining = MAX_TEXT_WALK_CHARS - totalChars;
				const slice = val.slice(0, remaining);
				parts.push(slice);
				totalChars += slice.length;
			}
			return;
		}
		if (node.nodeType === 1) {
			// ELEMENT_NODE
			const childEl = node as Element;
			if (
				childEl !== el &&
				(isFormInputElement(childEl) ||
					SKIP_TEXT_TAG_NAMES.has(childEl.tagName) ||
					matchesPiiContainer(childEl))
			) {
				return;
			}
			for (let i = 0; i < childEl.childNodes.length; i++) {
				if (
					visitedNodes >= MAX_TEXT_WALK_NODES ||
					totalChars >= MAX_TEXT_WALK_CHARS
				) {
					break;
				}
				walk(childEl.childNodes[i]);
			}
		}
	};
	walk(el);
	const collapsed = collapseWhitespace(parts.join(" "));
	if (!collapsed || containsPii(collapsed)) return "";
	return collapsed;
}

function normalizeAutoSegment(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/[^\p{L}\p{N}_-]+/gu, "_")
		.replace(/_+/g, "_")
		.replace(/^_+|_+$/g, "");
}

function normalizeScreenSegment(screen: string): string {
	const cleaned = screen
		.replace(/^\/+|\/+$/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_+|_+$/g, "");
	return (cleaned || "root").slice(0, MAX_AUTO_SCREEN_SEG_LEN);
}

export function resolveTrackId(el: Element, screen: string): string {
	const explicitRaw = el.getAttribute("data-track-id")?.trim() ?? "";
	if (explicitRaw && !containsPii(explicitRaw)) {
		const normalizedExplicit = explicitRaw
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "_")
			.replace(/_+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, MAX_EXPLICIT_TRACK_ID_LEN);
		if (normalizedExplicit) {
			return normalizedExplicit;
		}
	}

	const screenSeg = normalizeScreenSegment(screen);
	const piiBlocked = isFormInputElement(el) || isInsidePiiContainer(el);
	const idCandidate = el.id?.trim() ?? "";
	const ariaCandidate = piiBlocked
		? ""
		: (el.getAttribute("aria-label")?.trim() ?? "");
	const textCandidate = piiBlocked ? "" : extractSafeTextContent(el);

	let rawTarget = "";
	if (idCandidate && !containsPii(idCandidate)) {
		rawTarget = idCandidate;
	} else if (ariaCandidate && !containsPii(ariaCandidate)) {
		rawTarget = ariaCandidate;
	} else if (textCandidate) {
		rawTarget = textCandidate;
	}

	const fallbackTag = (el.tagName || "el").toLowerCase();
	const normalizedTarget = normalizeAutoSegment(rawTarget) || fallbackTag;
	const prefix = `auto.${screenSeg}.`;
	const maxTargetLen = Math.max(1, MAX_AUTO_TRACK_ID_LEN - prefix.length);
	const targetSlice =
		normalizedTarget.slice(0, maxTargetLen).replace(/_+$/u, "") ||
		fallbackTag.slice(0, maxTargetLen);
	return `${prefix}${targetSlice}`.slice(0, MAX_AUTO_TRACK_ID_LEN);
}

export function resolveElementLabel(el: Element): string {
	if (isFormInputElement(el) || isInsidePiiContainer(el)) {
		return "";
	}
	const ariaRaw = collapseWhitespace(el.getAttribute("aria-label") ?? "");
	if (ariaRaw && !containsPii(ariaRaw)) {
		return ariaRaw.slice(0, MAX_LABEL_LEN);
	}
	const safeText = extractSafeTextContent(el);
	if (safeText) {
		return safeText.slice(0, MAX_LABEL_LEN);
	}
	return "";
}

function isSameOriginEndpoint(endpoint: string): boolean {
	if (endpoint.startsWith("/") && !endpoint.startsWith("//")) return true;
	try {
		if (typeof window === "undefined" || !window.location?.origin) {
			return false;
		}
		const parsed = new URL(endpoint, window.location.origin);
		return parsed.origin === window.location.origin;
	} catch {
		return false;
	}
}

function sendTelemetryPayload(endpoint: string, body: string): void {
	const sameOrigin = isSameOriginEndpoint(endpoint);
	if (sameOrigin) {
		try {
			if (
				typeof navigator !== "undefined" &&
				typeof navigator.sendBeacon === "function"
			) {
				const blob = new Blob([body], { type: "application/json" });
				const queued = navigator.sendBeacon(endpoint, blob);
				if (queued) return;
			}
		} catch {
			// fall back to fetch keepalive
		}
	}
	try {
		if (typeof fetch === "function") {
			void fetch(endpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body,
				keepalive: true,
				credentials: "omit",
				...(sameOrigin ? {} : { mode: "cors" as const }),
			}).catch(() => {
				// completely silent on network failure
			});
		}
	} catch {
		// completely silent
	}
}

function isUsageTelemetryDeclined(explicitEndpoint?: string): boolean {
	if (explicitEndpoint) return false;
	try {
		return usage.choice()?.enabled === false;
	} catch {
		return false;
	}
}

export function installUiClickTracker(
	opts?: InstallUiClickTrackerOptions,
): () => void {
	if (typeof document === "undefined" || typeof window === "undefined") {
		return () => {};
	}
	if (activeCleanup) {
		activeCleanup();
	}

	const endpoint = opts?.endpoint ?? resolveTelemetryEndpoint();
	const batchSize = Math.max(1, opts?.batchSize ?? DEFAULT_BATCH_SIZE);
	const flushIntervalMs = Math.max(
		100,
		opts?.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
	);
	const getSurface = opts?.resolveSurface ?? resolveTelemetrySurface;
	const getScreen = opts?.resolveScreen ?? resolveTelemetryScreen;
	const getIsAuthed = opts?.resolveIsAuthed ?? resolveTelemetryIsAuthed;
	const getLocaleValue = opts?.resolveLocale ?? resolveTelemetryLocale;

	let queue: UiClickEvent[] = [];
	let flushTimer: ReturnType<typeof setTimeout> | null = null;

	const clearFlushTimer = () => {
		if (flushTimer !== null) {
			clearTimeout(flushTimer);
			flushTimer = null;
		}
	};

	const flush = () => {
		clearFlushTimer();
		if (queue.length === 0) return;
		if (isUsageTelemetryDeclined(opts?.endpoint)) {
			queue = [];
			return;
		}
		const batch = queue;
		queue = [];
		try {
			sendTelemetryPayload(endpoint, JSON.stringify({ events: batch }));
		} catch {
			// completely silent
		}
	};

	const enqueue = (event: UiClickEvent) => {
		if (queue.length >= MAX_QUEUE_SIZE) {
			queue.shift();
		}
		queue.push(event);
		if (queue.length >= batchSize) {
			flush();
		} else if (flushTimer === null) {
			flushTimer = setTimeout(flush, flushIntervalMs);
		}
	};

	const onClick = (ev: MouseEvent) => {
		try {
			if (isUsageTelemetryDeclined(opts?.endpoint)) return;
			const target = ev.target;
			if (!(target instanceof Element)) return;
			const trackable = target.closest(TRACKABLE_SELECTOR);
			if (!trackable) return;

			const screen = getScreen();
			const trackId = resolveTrackId(trackable, screen);
			const label = resolveElementLabel(trackable);

			enqueue({
				surface: getSurface(),
				track_id: trackId,
				screen,
				label,
				session_id: getOrCreateTelemetrySessionId(),
				is_authed: getIsAuthed(),
				locale: getLocaleValue(),
				ts: Date.now(),
			});
		} catch {
			// zero impact on UX/render
		}
	};

	const onVisibilityChange = () => {
		try {
			if (document.visibilityState === "hidden") {
				flush();
			}
		} catch {
			// silent
		}
	};

	const onPageHide = () => {
		try {
			flush();
		} catch {
			// silent
		}
	};

	document.addEventListener("click", onClick, {
		capture: true,
		passive: true,
	});
	document.addEventListener("visibilitychange", onVisibilityChange);
	window.addEventListener("pagehide", onPageHide);

	let cleanedUp = false;
	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		document.removeEventListener("click", onClick, { capture: true });
		document.removeEventListener("visibilitychange", onVisibilityChange);
		window.removeEventListener("pagehide", onPageHide);
		flush();
		if (activeCleanup === cleanup) {
			activeCleanup = null;
		}
	};

	activeCleanup = cleanup;
	return cleanup;
}

export function emitModelDownloadEvent(
	input: ModelDownloadEventInput,
	opts?: {
		endpoint?: string;
		resolveSurface?: () => TelemetrySurface;
		resolveScreen?: () => string;
		resolveIsAuthed?: () => boolean;
		resolveLocale?: () => string;
	},
): boolean {
	try {
		if (isUsageTelemetryDeclined(opts?.endpoint)) return false;
		const modelId = input.model_id.trim();
		if (!modelId) return false;
		const dedupeKey = `${input.category}:${modelId}`;
		if (emittedModelDownloads.has(dedupeKey)) {
			return false;
		}
		emittedModelDownloads.add(dedupeKey);

		const normalizedModel = modelId
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "_")
			.replace(/_+/g, "_")
			.replace(/^_+|_+$/g, "");
		const prefix = `model_download.${input.category}.`;
		const trackId = `${prefix}${normalizedModel || "unknown"}`.slice(
			0,
			MAX_EXPLICIT_TRACK_ID_LEN,
		);

		const event: UiClickEvent = {
			surface: opts?.resolveSurface
				? opts.resolveSurface()
				: resolveTelemetrySurface(),
			track_id: trackId,
			screen: opts?.resolveScreen
				? opts.resolveScreen()
				: resolveTelemetryScreen(),
			label: modelId.slice(0, MAX_LABEL_LEN),
			session_id: getOrCreateTelemetrySessionId(),
			is_authed: opts?.resolveIsAuthed
				? opts.resolveIsAuthed()
				: resolveTelemetryIsAuthed(),
			locale: opts?.resolveLocale
				? opts.resolveLocale()
				: resolveTelemetryLocale(),
			ts: Date.now(),
			event_type: "model_download",
			category: input.category,
			model_id: modelId,
			version: input.version?.trim() || "v1",
			source: "client_telemetry",
		};

		const endpoint = opts?.endpoint ?? resolveTelemetryEndpoint();
		sendTelemetryPayload(endpoint, JSON.stringify({ events: [event] }));
		return true;
	} catch {
		return false;
	}
}

export function resetUiClickTrackerForTests(): void {
	if (activeCleanup) {
		activeCleanup();
		activeCleanup = null;
	}
	emittedModelDownloads.clear();
	cachedSessionId = null;
}
