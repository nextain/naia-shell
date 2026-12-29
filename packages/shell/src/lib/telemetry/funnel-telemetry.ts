import { loadConfig } from "../config";
import { getLocale } from "../i18n";
import { usage } from "../usage-runtime";
import {
	containsPii,
	getOrCreateTelemetrySessionId,
	resolveTelemetryEndpoint,
	resolveTelemetryScreen,
	resolveTelemetrySurface,
} from "./ui-click-tracker";
import { isWebMode } from "../web-runtime/web-assets";
import { isWebAuthenticated } from "../web-runtime/web-auth";

export const FUNNEL_EVENTS = [
	"funnel_signup_start",
	"funnel_first_login",
	"funnel_credit_notice_shown",
	"funnel_credit_notice_cta",
	"funnel_first_prompt_sent",
	"funnel_preview_opened",
	"funnel_publish_completed",
	"funnel_publish_failed",
] as const;

export type FunnelEventName = (typeof FUNNEL_EVENTS)[number];

const FUNNEL_EVENT_SET = new Set<string>(FUNNEL_EVENTS);

const ALLOWED_FUNNEL_PARAM_KEYS = new Set([
	"method",
	"entry_from",
	"reason",
	"locale",
	"is_new_user",
	"variant",
	"credit_bucket",
	"surface",
	"action",
	"input_mode",
	"model_kind",
	"has_workspace",
	"artifact_kind",
	"visibility",
	"is_first_in_session",
	"error_code",
]);

const MAX_PARAM_STRING_LEN = 64;
const MAX_LABEL_LEN = 48;

export interface TrackFunnelEventOptions {
	oncePerSessionKey?: string;
	oncePerBrowserKey?: string;
	isAuthed?: boolean;
	surface?: string;
	screen?: string;
	locale?: string;
}

const seenSessionKeys = new Set<string>();
const seenBrowserKeys = new Set<string>();

function safeSessionStorage(): Storage | null {
	try {
		return typeof sessionStorage !== "undefined" ? sessionStorage : null;
	} catch {
		return null;
	}
}

function safeLocalStorage(): Storage | null {
	try {
		return typeof localStorage !== "undefined" ? localStorage : null;
	} catch {
		return null;
	}
}

function claimOnce(
	key: string,
	storage: Storage | null,
	memory: Set<string>,
): boolean {
	if (memory.has(key)) return false;
	try {
		if (storage?.getItem(key) !== null) {
			memory.add(key);
			return false;
		}
	} catch {
		// storage unavailable: fall back to memory only
	}
	memory.add(key);
	try {
		storage?.setItem(key, "1");
	} catch {
		// ignore write failures
	}
	return true;
}

function sanitizeFunnelParams(
	params?: Record<string, unknown>,
): Record<string, string | number | boolean> {
	const out: Record<string, string | number | boolean> = {};
	if (!params || typeof params !== "object") return out;
	for (const [key, value] of Object.entries(params)) {
		if (!ALLOWED_FUNNEL_PARAM_KEYS.has(key)) continue;
		if (typeof value === "boolean") {
			out[key] = value;
		} else if (typeof value === "number") {
			if (Number.isFinite(value)) out[key] = value;
		} else if (typeof value === "string") {
			const trimmed = value.trim().slice(0, MAX_PARAM_STRING_LEN);
			if (trimmed === "" || containsPii(trimmed)) continue;
			out[key] = trimmed;
		}
	}
	return out;
}

function resolveFunnelLocale(
	options: TrackFunnelEventOptions,
	sanitized: Record<string, string | number | boolean>,
): string {
	if (typeof options.locale === "string" && options.locale.trim() !== "") {
		return options.locale.trim().slice(0, MAX_PARAM_STRING_LEN);
	}
	if (typeof sanitized.locale === "string" && sanitized.locale !== "") {
		return sanitized.locale;
	}
	try {
		return getLocale() || "en";
	} catch {
		return "en";
	}
}

function buildFunnelLabel(
	sanitized: Record<string, string | number | boolean>,
): string {
	const candidate = sanitized.variant ?? sanitized.action;
	if (typeof candidate !== "string") return "";
	const trimmed = candidate.trim();
	if (trimmed === "" || containsPii(trimmed)) return "";
	return trimmed.slice(0, MAX_LABEL_LEN);
}

function resolveDefaultIsAuthed(): boolean {
	try {
		if (isWebMode()) return isWebAuthenticated();
		return Boolean(loadConfig()?.gatewayToken?.trim());
	} catch {
		return false;
	}
}

function isSameOriginEndpoint(endpoint: string): boolean {
	if (endpoint.startsWith("/") && !endpoint.startsWith("//")) return true;
	try {
		if (typeof window === "undefined" || !window.location?.origin) {
			return false;
		}
		return new URL(endpoint, window.location.origin).origin === window.location.origin;
	} catch {
		return false;
	}
}

function postFunnelEvent(
	body: string,
): void {
	let endpoint = "";
	try {
		endpoint = resolveTelemetryEndpoint();
	} catch {
		return;
	}
	if (!endpoint) return;
	const sameOrigin = isSameOriginEndpoint(endpoint);
	if (sameOrigin) {
		try {
			if (
				typeof navigator !== "undefined" &&
				typeof navigator.sendBeacon === "function"
			) {
				const blob = new Blob([body], { type: "application/json" });
				if (navigator.sendBeacon(endpoint, blob)) return;
			}
		} catch {
			// fall through to fetch keepalive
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
			}).catch(() => {});
		}
	} catch {
		// completely silent
	}
}

function isUsageTelemetryDeclined(): boolean {
	try {
		return usage.choice()?.enabled === false;
	} catch {
		return false;
	}
}

export function trackFunnelEvent(
	eventName: FunnelEventName,
	params?: Record<string, unknown>,
	options: TrackFunnelEventOptions = {},
): void {
	try {
		if (!FUNNEL_EVENT_SET.has(eventName)) return;
		if (isUsageTelemetryDeclined()) return;
		if (
			options.oncePerSessionKey !== undefined &&
			!claimOnce(
				options.oncePerSessionKey,
				safeSessionStorage(),
				seenSessionKeys,
			)
		) {
			return;
		}
		if (
			options.oncePerBrowserKey !== undefined &&
			!claimOnce(
				options.oncePerBrowserKey,
				safeLocalStorage(),
				seenBrowserKeys,
			)
		) {
			return;
		}
		const sanitized = sanitizeFunnelParams(params);
		try {
			const gtag = (
				globalThis as unknown as {
					gtag?: (...args: unknown[]) => void;
				}
			).gtag;
			if (typeof gtag === "function") {
				gtag("event", eventName, sanitized);
			}
		} catch {
			// gtag failures must never break the app
		}
		let surface = "web_app";
		let screen = "/";
		let sessionId = "anon_unknown";
		try {
			surface =
				typeof options.surface === "string" && options.surface !== ""
					? options.surface
					: resolveTelemetrySurface();
		} catch {
			// keep default
		}
		try {
			screen =
				typeof options.screen === "string" && options.screen !== ""
					? options.screen
					: resolveTelemetryScreen();
		} catch {
			// keep default
		}
		try {
			sessionId = getOrCreateTelemetrySessionId();
		} catch {
			// keep default
		}
		postFunnelEvent(
			JSON.stringify({
				events: [
					{
						surface,
						track_id: `funnel.${eventName}`,
						screen,
						label: buildFunnelLabel(sanitized),
						session_id: sessionId,
						is_authed: options.isAuthed ?? resolveDefaultIsAuthed(),
						locale: resolveFunnelLocale(options, sanitized),
						ts: Date.now(),
					},
				],
			}),
		);
	} catch {
		// funnel telemetry must never throw
	}
}

export type PublishErrorCode =
	| "empty_files"
	| "auth_required"
	| "quota_exceeded"
	| "network_error"
	| "deploy_failed";

export function classifyPublishErrorCode(err: unknown): PublishErrorCode {
	try {
		if (err === null || err === undefined) return "deploy_failed";
		const message = (
			err instanceof Error ? err.message : String(err)
		).toLowerCase();
		if (
			message.includes("empty") ||
			message.includes("no file") ||
			message.includes("nothing to deploy") ||
			message.includes("파일이 없")
		) {
			return "empty_files";
		}
		if (
			message.includes("401") ||
			message.includes("403") ||
			message.includes("unauthor") ||
			message.includes("forbidden") ||
			message.includes("auth")
		) {
			return "auth_required";
		}
		if (
			message.includes("quota") ||
			message.includes("storage full") ||
			message.includes("402") ||
			message.includes("payment") ||
			message.includes("용량")
		) {
			return "quota_exceeded";
		}
		if (
			message.includes("fetch failed") ||
			message.includes("failed to fetch") ||
			message.includes("network") ||
			message.includes("offline") ||
			message.includes("econn") ||
			message.includes("timeout") ||
			message.includes("timed out") ||
			message.includes("load failed")
		) {
			return "network_error";
		}
		return "deploy_failed";
	} catch {
		return "deploy_failed";
	}
}

export function markFirstInSession(key: string): boolean {
	try {
		return claimOnce(key, safeSessionStorage(), seenSessionKeys);
	} catch {
		return false;
	}
}

export function resetFunnelTelemetryForTests(): void {
	seenSessionKeys.clear();
	seenBrowserKeys.clear();
}
