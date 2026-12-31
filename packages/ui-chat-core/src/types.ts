/**
 * Shared UI Chat Core contract types (v1.1).
 *
 * Host-agnostic across `land.naia.app`, `land.naia.word`, and `io.naia.team`.
 * All transport, auth, DLP, and telemetry hooks are injected via `ChatCoreProps`.
 */

export type ChatHostAppId = "land.naia.app" | "land.naia.word" | "io.naia.team";

export type ChatDlpMode = "none" | "mode-a" | "mode-b" | "mode-c";

export type ChatApprovalTier = "auto" | "confirm" | "explicit_code";

export type ChatApprovalDecision = "allow_once" | "allow_session" | "deny";

export interface ChatTurnAttachment {
	id: string;
	name: string;
	mimeType: string;
	byteLength: number;
	sha256?: string;
	/** Optional host document key when linked to a Word/Team file */
	docKey?: string;
}

export interface ChatStreamTransport {
	sendTurn(req: {
		requestId: string;
		sessionId: string;
		text: string;
		attachments?: readonly ChatTurnAttachment[];
		signal: AbortSignal;
	}): AsyncIterable<ChatStreamEvent>;
	cancelTurn(requestId: string): Promise<void>;
}

export type ChatStreamEvent =
	| { type: "thinking_delta"; delta: string }
	| { type: "text_delta"; delta: string }
	| { type: "tool_call"; callId: string; name: string; summary?: string }
	| { type: "tool_result"; callId: string; ok: boolean; summary?: string }
	| { type: "approval_required"; approval: ChatApprovalRequest }
	| { type: "error"; code: string; message: string; retryable?: boolean }
	| { type: "finish"; usage?: { inputTokens?: number; outputTokens?: number } };

export interface ChatApprovalRequest {
	requestId: string;
	toolName: string;
	tier: ChatApprovalTier;
	target: string;
	summary: string;
	byteLength?: number;
	expiresAt: number;
	/** Only populated for explicit_code tier; hidden in normal chat copy */
	code?: string;
}

export interface ChatCoreFeatures {
	voiceEnabled: boolean;
	attachmentsEnabled: boolean;
	approvalCardsEnabled: boolean;
	markdownLinksEnabled?: boolean;
}

export interface ChatDlpPolicy {
	mode: ChatDlpMode;
	watermarkText?: string;
	blockClipboardCopy?: boolean;
	blockExternalLinks?: boolean;
}

export interface ChatCoreProps {
	/** Product/runtime identity for telemetry & isolation */
	appId: ChatHostAppId;
	sessionId: string;
	locale: string;
	transport: ChatStreamTransport;
	/** Explicit feature gates (Team beta v1 sets voiceEnabled: false) */
	features: ChatCoreFeatures;
	/** Tenant / DLP policy hooks isolated inside host app (e.g., naia-team) */
	dlpPolicy?: ChatDlpPolicy;
	initialMessages?: readonly ChatMessageItem[];
	initialAttachments?: readonly ChatTurnAttachment[];
	onVoiceToggle?: (active: boolean) => void;
	onResolveApproval?: (
		requestId: string,
		decision: ChatApprovalDecision,
		code?: string,
	) => Promise<void>;
	onError?: (code: string, message: string) => void;
}

export interface ChatToolCallState {
	callId: string;
	name: string;
	summary?: string;
	status: "running" | "succeeded" | "failed";
	resultSummary?: string;
}

export interface ChatMessageItem {
	id: string;
	role: "user" | "assistant" | "system";
	text: string;
	thinking?: string;
	attachments?: readonly ChatTurnAttachment[];
	toolCalls?: readonly ChatToolCallState[];
	createdAtIso: string;
}

export interface ChatTurnError {
	code: string;
	message: string;
	retryable: boolean;
}

export interface ChatTurnUsage {
	inputTokens?: number;
	outputTokens?: number;
}

export interface ChatTurnState {
	requestId: string;
	sessionId: string;
	status: "idle" | "streaming" | "awaiting_approval" | "completed" | "cancelled" | "error";
	thinkingText: string;
	assistantText: string;
	toolCalls: readonly ChatToolCallState[];
	pendingApprovals: readonly ChatApprovalRequest[];
	error: ChatTurnError | null;
	usage: ChatTurnUsage | null;
}

export interface ChatApprovalCardViewModel {
	requestId: string;
	toolName: string;
	tier: ChatApprovalTier;
	target: string;
	summary: string;
	byteLength?: number;
	expiresAt: number;
	/** True ONLY for tier === "explicit_code" with a non-empty code */
	showRawCode: boolean;
	/** Raw code exposed ONLY when showRawCode is true; undefined on confirm/auto tiers */
	code?: string;
	/** Alias for raw code exposed ONLY when showRawCode is true; undefined on confirm/auto tiers */
	displayCode?: string;
	/** True for tier === "confirm" (1-click Allow Once / Allow Session / Deny) */
	allowOneClickConfirm: boolean;
	/** True when tier === "explicit_code" */
	requiresExplicitCode: boolean;
	/** True when tier === "auto" */
	autoApproved: boolean;
	/** Respects dlpPolicy?.blockClipboardCopy !== true */
	copyCodeAllowed: boolean;
	isExpired: (nowMs?: number) => boolean;
}

export interface ChatDlpGuardEvaluation {
	mode: ChatDlpMode;
	blockClipboardCopy: boolean;
	blockExternalLinks: boolean;
	markdownLinksEnabled: boolean;
	voiceEnabled: boolean;
	watermarkText?: string;
}
