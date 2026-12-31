import { stripReasoningTags } from "./reasoning-strip.js";

export const EDGE_CLOCK_PROTOCOL_VERSION = "edge-clock/v1" as const;
export const MAX_EDGE_TURN_BODY_BYTES = 16 * 1024;
export const MAX_EDGE_INPUT_CHARS = 512;
export const DEFAULT_EDGE_CAPTION_CHARS = 120;
export const MIN_EDGE_CAPTION_CHARS = 24;
export const MAX_EDGE_CAPTION_CHARS = 160;
export const MAX_EDGE_AUDIO_BYTES = 512 * 1024;

export const EDGE_EXPRESSIONS = [
	"neutral",
	"happy",
	"thinking",
	"surprised",
	"sad",
	"wink",
	"sleepy",
	"alert",
] as const;

export type EdgeExpression = (typeof EDGE_EXPRESSIONS)[number];

export const EDGE_CLOCK_SYSTEM_PROMPT =
	"You are Naia on a compact circular smart clock display. Reply in 1-2 short, clear sentences suitable for a tiny round screen. Avoid markdown, bullet lists, and long explanations.";

export interface EdgeClockTurnRequest {
	text: string;
	sessionId?: string;
	model?: string;
	maxCaptionChars: number;
	wantAudio: boolean;
}

export interface EdgeClockFormattedReply {
	caption: string;
	fullText: string;
	truncated: boolean;
	expression: EdgeExpression;
	expressionCode: number;
}

export interface EdgeClockSyncPayload {
	protocolVersion: typeof EDGE_CLOCK_PROTOCOL_VERSION;
	bridgeId: string;
	serverEpochMs: number;
	tzOffsetMin: number;
	isoUtc: string;
	state: "idle";
	capabilities: {
		chat: boolean;
		voiceTts: boolean;
	};
	nextSyncSec: number;
}

export interface EdgeClockAudioPayload {
	contentType: string;
	base64: string;
	byteLength: number;
}

export interface EdgeClockTurnResponse {
	protocolVersion: typeof EDGE_CLOCK_PROTOCOL_VERSION;
	turnId: string;
	model: string;
	caption: string;
	fullText: string;
	truncated: boolean;
	expression: EdgeExpression;
	expressionCode: number;
	serverEpochMs: number;
	audio?: EdgeClockAudioPayload;
	audioUnavailableReason?: "voice_disabled" | "voice_relay_failed" | "audio_too_large";
}

export type EdgeClockValidationResult =
	| { ok: true; value: EdgeClockTurnRequest }
	| { ok: false; error: string; message: string };

const ALLOWED_TURN_KEYS = new Set([
	"text",
	"sessionId",
	"model",
	"maxCaptionChars",
	"wantAudio",
]);

const EDGE_SESSION_ID_RE = /^[a-zA-Z0-9._:-]{1,64}$/;

const EXPRESSION_ALIAS_MAP: Record<string, EdgeExpression> = {
	greeting: "happy",
	happy: "happy",
	smile: "happy",
	laugh: "happy",
	laughing: "happy",
	chuckle: "happy",
	giggle: "happy",
	cheer: "happy",
	think: "thinking",
	thinking: "thinking",
	idea: "thinking",
	ponder: "thinking",
	surprise: "surprised",
	surprised: "surprised",
	gasp: "surprised",
	shock: "surprised",
	sad: "sad",
	cry: "sad",
	sob: "sad",
	sigh: "sad",
	sorry: "sad",
	wink: "wink",
	playful: "wink",
	sleep: "sleepy",
	sleepy: "sleepy",
	yawn: "sleepy",
	tired: "sleepy",
	alert: "alert",
	warn: "alert",
	warning: "alert",
	shout: "alert",
	urgent: "alert",
};

const EXPRESSION_TAG_SCAN_RE =
	/\[\[(?:gesture|g)\s*:\s*([a-z][a-z0-9_-]{0,31})\]\]|\[([a-z][a-z_-]{1,24})\]/gi;
const GESTURE_TAG_RE = /\[\[(?:gesture|g)\s*:[^\]]*\]\]/gi;
const SCENE_BG_TAG_RE = /\[(?:bg|scene)\s*:[^\]]*\]/gi;
const PROSODY_TAG_RE = /\[[a-z][a-z_-]{1,24}\]/gi;

export function expressionToCode(expression: EdgeExpression): number {
	const idx = EDGE_EXPRESSIONS.indexOf(expression);
	return idx >= 0 ? idx : 0;
}

function detectFirstExpression(text: string): EdgeExpression {
	EXPRESSION_TAG_SCAN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = EXPRESSION_TAG_SCAN_RE.exec(text)) !== null) {
		const rawTag = (match[1] ?? match[2] ?? "").trim().toLowerCase();
		if (!rawTag) continue;
		const mapped = EXPRESSION_ALIAS_MAP[rawTag];
		if (mapped) {
			return mapped;
		}
	}
	return "neutral";
}

function clampCaptionLimit(maxCaptionChars?: number): number {
	if (typeof maxCaptionChars !== "number" || !Number.isFinite(maxCaptionChars)) {
		return DEFAULT_EDGE_CAPTION_CHARS;
	}
	const floored = Math.floor(maxCaptionChars);
	if (floored < MIN_EDGE_CAPTION_CHARS) return MIN_EDGE_CAPTION_CHARS;
	if (floored > MAX_EDGE_CAPTION_CHARS) return MAX_EDGE_CAPTION_CHARS;
	return floored;
}

export function formatEdgeClockReply(
	rawText: string,
	maxCaptionChars: number = DEFAULT_EDGE_CAPTION_CHARS,
): EdgeClockFormattedReply {
	const withoutReasoning = stripReasoningTags(typeof rawText === "string" ? rawText : "");
	const expression = detectFirstExpression(withoutReasoning);
	const expressionCode = expressionToCode(expression);

	const stripped = withoutReasoning
		.replace(GESTURE_TAG_RE, " ")
		.replace(SCENE_BG_TAG_RE, " ")
		.replace(PROSODY_TAG_RE, " ");

	const fullText = stripped
		.replace(/\s+/g, " ")
		.replace(/\s+([.,!?。、！？])/g, "$1")
		.trim();

	const limit = clampCaptionLimit(maxCaptionChars);
	const chars = Array.from(fullText);
	if (chars.length > limit) {
		const caption = `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
		return {
			caption,
			fullText,
			truncated: true,
			expression,
			expressionCode,
		};
	}

	return {
		caption: fullText,
		fullText,
		truncated: false,
		expression,
		expressionCode,
	};
}

export function validateEdgeClockTurnRequest(
	body: unknown,
	validateModel?: (model: string) => boolean,
): EdgeClockValidationResult {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return {
			ok: false,
			error: "invalid_request",
			message: "Request body must be a JSON object",
		};
	}

	const obj = body as Record<string, unknown>;
	const unknownKeys = Object.keys(obj).filter((k) => !ALLOWED_TURN_KEYS.has(k));
	if (unknownKeys.length > 0) {
		return {
			ok: false,
			error: "invalid_request",
			message: `Unknown field(s): ${unknownKeys.join(", ")}`,
		};
	}

	if (typeof obj.text !== "string") {
		return {
			ok: false,
			error: "invalid_text",
			message: "text must be a non-empty string",
		};
	}
	const trimmedText = obj.text.trim();
	if (trimmedText.length === 0) {
		return {
			ok: false,
			error: "invalid_text",
			message: "text must not be empty",
		};
	}
	if (
		trimmedText.length > MAX_EDGE_INPUT_CHARS * 2 ||
		Array.from(trimmedText).length > MAX_EDGE_INPUT_CHARS
	) {
		return {
			ok: false,
			error: "text_too_long",
			message: `text exceeds maximum length of ${MAX_EDGE_INPUT_CHARS} characters`,
		};
	}

	let sessionId: string | undefined;
	if (obj.sessionId !== undefined) {
		if (typeof obj.sessionId !== "string" || !EDGE_SESSION_ID_RE.test(obj.sessionId)) {
			return {
				ok: false,
				error: "invalid_session_id",
				message: "sessionId must match /^[a-zA-Z0-9._:-]{1,64}$/",
			};
		}
		sessionId = obj.sessionId;
	}

	let model: string | undefined;
	if (obj.model !== undefined) {
		if (typeof obj.model !== "string" || obj.model.trim().length === 0) {
			return {
				ok: false,
				error: "invalid_model",
				message: "model must be a non-empty string",
			};
		}
		const trimmedModel = obj.model.trim();
		if (validateModel && !validateModel(trimmedModel)) {
			return {
				ok: false,
				error: "invalid_model",
				message: "model is not valid",
			};
		}
		model = trimmedModel;
	}

	let maxCaptionChars = DEFAULT_EDGE_CAPTION_CHARS;
	if (obj.maxCaptionChars !== undefined) {
		if (
			typeof obj.maxCaptionChars !== "number" ||
			!Number.isInteger(obj.maxCaptionChars) ||
			obj.maxCaptionChars < MIN_EDGE_CAPTION_CHARS ||
			obj.maxCaptionChars > MAX_EDGE_CAPTION_CHARS
		) {
			return {
				ok: false,
				error: "invalid_max_caption_chars",
				message: `maxCaptionChars must be an integer between ${MIN_EDGE_CAPTION_CHARS} and ${MAX_EDGE_CAPTION_CHARS}`,
			};
		}
		maxCaptionChars = obj.maxCaptionChars;
	}

	let wantAudio = false;
	if (obj.wantAudio !== undefined) {
		if (typeof obj.wantAudio !== "boolean") {
			return {
				ok: false,
				error: "invalid_want_audio",
				message: "wantAudio must be a boolean",
			};
		}
		wantAudio = obj.wantAudio;
	}

	return {
		ok: true,
		value: {
			text: trimmedText,
			...(sessionId !== undefined ? { sessionId } : {}),
			...(model !== undefined ? { model } : {}),
			maxCaptionChars,
			wantAudio,
		},
	};
}

export function buildEdgeClockSyncPayload(input: {
	bridgeId: string;
	nowMs: number;
	chatReady: boolean;
	voiceTtsReady: boolean;
	nextSyncSec?: number;
}): EdgeClockSyncPayload {
	const nowDate = new Date(input.nowMs);
	const tzOffsetMin = -nowDate.getTimezoneOffset();
	const nextSyncSec =
		typeof input.nextSyncSec === "number" && Number.isInteger(input.nextSyncSec) && input.nextSyncSec > 0
			? input.nextSyncSec
			: 60;
	return {
		protocolVersion: EDGE_CLOCK_PROTOCOL_VERSION,
		bridgeId: input.bridgeId,
		serverEpochMs: input.nowMs,
		tzOffsetMin,
		isoUtc: nowDate.toISOString(),
		state: "idle",
		capabilities: {
			chat: input.chatReady,
			voiceTts: input.voiceTtsReady,
		},
		nextSyncSec,
	};
}
