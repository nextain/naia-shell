import type { ChatMessage } from "@naia-agent/domain/chat.js";
import { WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW } from "../src/lib/web-runtime/webllm-model";

const PER_MESSAGE_OVERHEAD_TOKENS = 8;
const SYSTEM_PROMPT_MAX_SHARE = 0.6;
const MIN_CONTEXT_WINDOW = 1024;
const MIN_INPUT_BUDGET = 512;
const TOOLS_BLOCK_RE = /<tools>[\s\S]*?<\/tools>/g;

function extractMessageText(message: ChatMessage): string {
	const raw = (message as { content?: unknown }).content;
	if (typeof raw === "string") return raw;
	if (Array.isArray(raw)) {
		return raw
			.map((part) => {
				if (typeof part === "string") return part;
				if (
					part &&
					typeof part === "object" &&
					"text" in part &&
					typeof (part as { text?: unknown }).text === "string"
				) {
					return (part as { text: string }).text;
				}
				return "";
			})
			.join("");
	}
	return "";
}

function extractToolCallsPayload(message: ChatMessage): string {
	const rec = message as unknown as {
		toolCalls?: unknown;
		tool_calls?: unknown;
		toolName?: unknown;
		name?: unknown;
		toolCallId?: unknown;
		tool_call_id?: unknown;
	};
	const parts: string[] = [];
	const calls = rec.toolCalls ?? rec.tool_calls;
	if (calls !== undefined && calls !== null) {
		try {
			parts.push(JSON.stringify(calls));
		} catch {
			parts.push(String(calls));
		}
	}
	if (typeof rec.toolName === "string") parts.push(rec.toolName);
	if (typeof rec.name === "string") parts.push(rec.name);
	if (typeof rec.toolCallId === "string") parts.push(rec.toolCallId);
	if (typeof rec.tool_call_id === "string") parts.push(rec.tool_call_id);
	return parts.join(" ");
}

function hasToolCalls(message: ChatMessage): boolean {
	if (message.role !== "assistant") return false;
	const rec = message as unknown as {
		toolCalls?: unknown;
		tool_calls?: unknown;
	};
	return (
		(Array.isArray(rec.toolCalls) && rec.toolCalls.length > 0) ||
		(Array.isArray(rec.tool_calls) && rec.tool_calls.length > 0)
	);
}

function isToolRole(message: ChatMessage): boolean {
	return (message.role as string) === "tool";
}

/**
 * Conservative token estimator for Qwen3.5 BPE tokenization:
 * - CJK / Hangul / non-ASCII characters average ~1.3-1.8 chars per token (we use 0.7 tokens/char).
 * - ASCII / Latin text averages ~3.5-4 chars per token (we use 0.28 tokens/char).
 */
export function estimateWebLlmTextTokens(text: string): number {
	if (!text) return 0;
	let asciiChars = 0;
	let nonAsciiChars = 0;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) <= 0x7f) {
			asciiChars += 1;
		} else {
			nonAsciiChars += 1;
		}
	}
	return Math.ceil(asciiChars * 0.28 + nonAsciiChars * 0.7);
}

export function estimateWebLlmMessageTokens(message: ChatMessage): number {
	const contentTokens = estimateWebLlmTextTokens(extractMessageText(message));
	const toolPayload = extractToolCallsPayload(message);
	const toolTokens = toolPayload ? estimateWebLlmTextTokens(toolPayload) : 0;
	return PER_MESSAGE_OVERHEAD_TOKENS + contentTokens + toolTokens;
}

export function estimateWebLlmMessagesTokens(
	messages: readonly ChatMessage[],
): number {
	let total = 0;
	for (const msg of messages) {
		total += estimateWebLlmMessageTokens(msg);
	}
	return total;
}

export function computeWebLlmCompactionThreshold(
	contextWindow: number = WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
): number {
	const effectiveWindow =
		Number.isFinite(contextWindow) && contextWindow >= MIN_CONTEXT_WINDOW
			? Math.floor(contextWindow)
			: WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW;
	return Math.floor(effectiveWindow * 0.7);
}

function truncatePlainTextToTokenBudget(
	text: string,
	maxTokens: number,
): string {
	if (maxTokens <= 0) return "";
	if (estimateWebLlmTextTokens(text) <= maxTokens) return text;
	const marker = "\n…[컨텍스트 한도로 중간 생략]…\n";
	const markerTokens = estimateWebLlmTextTokens(marker);
	const available = Math.max(24, maxTokens - markerTokens);
	const headBudget = Math.floor(available * 0.65);
	const tailBudget = Math.max(12, available - headBudget);

	let headEnd = 0;
	let headTokens = 0;
	while (headEnd < text.length) {
		const step = text.charCodeAt(headEnd) <= 0x7f ? 0.28 : 0.7;
		if (headTokens + step > headBudget) break;
		headTokens += step;
		headEnd += 1;
	}

	let tailStart = text.length;
	let tailTokens = 0;
	while (tailStart > headEnd) {
		const step = text.charCodeAt(tailStart - 1) <= 0x7f ? 0.28 : 0.7;
		if (tailTokens + step > tailBudget) break;
		tailTokens += step;
		tailStart -= 1;
	}

	return `${text.slice(0, headEnd)}${marker}${text.slice(tailStart)}`;
}

/**
 * Truncates a system prompt to `maxTokens` while keeping any `<tools>...</tools>`
 * declarations intact so WebLLM tool-calling syntax is never corrupted.
 */
function truncateSystemTextPreservingTools(
	text: string,
	maxTokens: number,
): string {
	if (maxTokens <= 0) return "";
	if (estimateWebLlmTextTokens(text) <= maxTokens) return text;

	const toolBlocks = text.match(TOOLS_BLOCK_RE);
	if (!toolBlocks || toolBlocks.length === 0) {
		return truncatePlainTextToTokenBudget(text, maxTokens);
	}

	const joinedTools = toolBlocks.join("\n");
	const toolsTokens = estimateWebLlmTextTokens(joinedTools);
	if (toolsTokens >= maxTokens) {
		// Even the <tools> block alone reaches maxTokens: keep as much of the
		// <tools> block as fits rather than discarding it for prose.
		return truncatePlainTextToTokenBudget(joinedTools, maxTokens);
	}

	const proseOnly = text.replace(TOOLS_BLOCK_RE, "").trim();
	const proseBudget = Math.max(0, maxTokens - toolsTokens - 2);
	if (!proseOnly || proseBudget < 24) {
		return joinedTools;
	}
	const truncatedProse = truncatePlainTextToTokenBudget(proseOnly, proseBudget);
	return `${truncatedProse}\n\n${joinedTools}`;
}

function allocateSystemMessages(
	systemMessages: readonly ChatMessage[],
	maxSystemBudget: number,
): { messages: ChatMessage[]; tokens: number } {
	if (systemMessages.length === 0 || maxSystemBudget <= 0) {
		return { messages: [], tokens: 0 };
	}

	const totalSystemTokens = estimateWebLlmMessagesTokens(systemMessages);
	if (totalSystemTokens <= maxSystemBudget) {
		return { messages: [...systemMessages], tokens: totalSystemTokens };
	}

	// Fairly distribute budget across all system messages so subsequent system
	// messages (e.g. tool specs or compaction recaps) are never starved by a
	// large leading character card.
	const count = systemMessages.length;
	const perMsgEstimates = systemMessages.map((m) =>
		estimateWebLlmMessageTokens(m),
	);
	const hasToolsFlags = systemMessages.map((m) =>
		TOOLS_BLOCK_RE.test(extractMessageText(m)),
	);
	// Reset global regex lastIndex after .test()
	TOOLS_BLOCK_RE.lastIndex = 0;

	// First pass: grant small system messages their exact size, reserving room for others.
	const budgets = new Array<number>(count).fill(0);
	let remaining = maxSystemBudget;
	const oversizedIndices: number[] = [];

	// Prioritize <tools> system messages first if they fit within 50% of system budget.
	const minFloor = Math.max(
		PER_MESSAGE_OVERHEAD_TOKENS + 32,
		Math.floor(maxSystemBudget / Math.max(count * 2, 2)),
	);

	for (let i = 0; i < count; i++) {
		if (
			hasToolsFlags[i] &&
			perMsgEstimates[i] <= Math.floor(maxSystemBudget * 0.5)
		) {
			budgets[i] = perMsgEstimates[i];
			remaining -= perMsgEstimates[i];
		}
	}

	const unassigned: number[] = [];
	for (let i = 0; i < count; i++) {
		if (budgets[i] === 0) unassigned.push(i);
	}

	for (const idx of unassigned) {
		const fairShare = Math.max(
			minFloor,
			Math.floor(remaining / Math.max(unassigned.length, 1)),
		);
		if (perMsgEstimates[idx] <= fairShare) {
			budgets[idx] = perMsgEstimates[idx];
			remaining -= perMsgEstimates[idx];
		} else {
			oversizedIndices.push(idx);
		}
	}

	if (oversizedIndices.length > 0 && remaining > 0) {
		const share = Math.floor(remaining / oversizedIndices.length);
		for (const idx of oversizedIndices) {
			budgets[idx] = share;
		}
	}

	const result: ChatMessage[] = [];
	let usedTokens = 0;
	for (let i = 0; i < count; i++) {
		const msg = systemMessages[i];
		const budget = budgets[i];
		if (budget <= PER_MESSAGE_OVERHEAD_TOKENS) continue;
		const contentBudget = budget - PER_MESSAGE_OVERHEAD_TOKENS;
		const truncated = truncateSystemTextPreservingTools(
			extractMessageText(msg),
			contentBudget,
		);
		const nextMsg = { ...msg, content: truncated } as ChatMessage;
		result.push(nextMsg);
		usedTokens += estimateWebLlmMessageTokens(nextMsg);
	}

	return { messages: result, tokens: usedTokens };
}

interface MessageGroup {
	messages: ChatMessage[];
	tokens: number;
	isToolGroup: boolean;
}

/**
 * Groups non-system messages into atomic units so an `assistant(toolCalls)`
 * message and its immediately following `role: "tool"` result messages are
 * always kept or dropped together. Leading/stray orphan `tool` messages are
 * discarded.
 */
function buildAtomicHistoryGroups(
	nonSystemMessages: readonly ChatMessage[],
): MessageGroup[] {
	const groups: MessageGroup[] = [];
	let i = 0;
	while (i < nonSystemMessages.length) {
		const msg = nonSystemMessages[i];
		if (isToolRole(msg)) {
			// Stray orphan tool message with no preceding assistant(toolCalls)
			i += 1;
			continue;
		}
		if (hasToolCalls(msg)) {
			const unit: ChatMessage[] = [msg];
			let j = i + 1;
			while (j < nonSystemMessages.length && isToolRole(nonSystemMessages[j])) {
				unit.push(nonSystemMessages[j]);
				j += 1;
			}
			groups.push({
				messages: unit,
				tokens: estimateWebLlmMessagesTokens(unit),
				isToolGroup: true,
			});
			i = j;
			continue;
		}
		groups.push({
			messages: [msg],
			tokens: estimateWebLlmMessageTokens(msg),
			isToolGroup: false,
		});
		i += 1;
	}
	return groups;
}

function fitSingleGroupToBudget(
	group: MessageGroup,
	remainingBudget: number,
): ChatMessage[] {
	if (group.tokens <= remainingBudget) {
		return [...group.messages];
	}
	if (!group.isToolGroup && group.messages.length === 1) {
		const msg = group.messages[0];
		const toolPayloadTokens = estimateWebLlmTextTokens(
			extractToolCallsPayload(msg),
		);
		const maxContentTokens = Math.max(
			32,
			remainingBudget - PER_MESSAGE_OVERHEAD_TOKENS - toolPayloadTokens,
		);
		return [
			{
				...msg,
				content: truncatePlainTextToTokenBudget(
					extractMessageText(msg),
					maxContentTokens,
				),
			} as ChatMessage,
		];
	}

	// Atomic assistant(toolCalls) + tool group that alone exceeds remainingBudget:
	// keep the assistant toolCalls intact and proportionally truncate tool outputs.
	const [assistantMsg, ...toolMsgs] = group.messages;
	const assistantTokens = estimateWebLlmMessageTokens(assistantMsg);
	if (toolMsgs.length === 0) {
		return [assistantMsg];
	}
	const availableForTools = Math.max(
		toolMsgs.length * (PER_MESSAGE_OVERHEAD_TOKENS + 24),
		remainingBudget - assistantTokens,
	);
	const perToolContentBudget = Math.max(
		24,
		Math.floor(availableForTools / toolMsgs.length) -
			PER_MESSAGE_OVERHEAD_TOKENS,
	);
	const truncatedTools = toolMsgs.map(
		(tm) =>
			({
				...tm,
				content: truncatePlainTextToTokenBudget(
					extractMessageText(tm),
					perToolContentBudget,
				),
			}) as ChatMessage,
	);
	return [assistantMsg, ...truncatedTools];
}

/**
 * Trims conversation history to stay safely within the active WebLLM context
 * window (4096 for safe-6gb, 8192 for standard-8gb) so long chats, large
 * character cards, or large toolCalls payloads never overflow WebLLM's KV cache.
 */
export function trimMessagesForWebLlmContext(
	messages: readonly ChatMessage[],
	contextWindow: number = WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
	options?: { reserveOutputTokens?: number },
): ChatMessage[] {
	if (messages.length === 0) return [];

	const effectiveWindow =
		Number.isFinite(contextWindow) && contextWindow >= MIN_CONTEXT_WINDOW
			? Math.floor(contextWindow)
			: WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW;
	const defaultReserve = Math.min(
		1536,
		Math.max(512, Math.floor(effectiveWindow * 0.25)),
	);
	const reserveOutputTokens =
		options?.reserveOutputTokens !== undefined &&
		Number.isFinite(options.reserveOutputTokens) &&
		options.reserveOutputTokens >= 0
			? Math.floor(options.reserveOutputTokens)
			: defaultReserve;
	const inputBudget = Math.max(
		MIN_INPUT_BUDGET,
		effectiveWindow - reserveOutputTokens,
	);

	// Fast path: everything fits within budget AND there are no orphan leading tool messages.
	const totalTokens = estimateWebLlmMessagesTokens(messages);
	const firstNonSystem = messages.find((m) => m.role !== "system");
	if (totalTokens <= inputBudget && (!firstNonSystem || !isToolRole(firstNonSystem))) {
		return [...messages];
	}

	const systemMessages: ChatMessage[] = [];
	const nonSystemMessages: ChatMessage[] = [];
	for (const msg of messages) {
		if (msg.role === "system") {
			systemMessages.push(msg);
		} else {
			nonSystemMessages.push(msg);
		}
	}

	const maxSystemBudget = Math.floor(inputBudget * SYSTEM_PROMPT_MAX_SHARE);
	const { messages: boundedSystemMessages, tokens: systemTokens } =
		allocateSystemMessages(systemMessages, maxSystemBudget);

	const remainingBudget = Math.max(128, inputBudget - systemTokens);
	const groups = buildAtomicHistoryGroups(nonSystemMessages);
	const keptGroups: ChatMessage[][] = [];
	let historyTokens = 0;

	for (let i = groups.length - 1; i >= 0; i--) {
		const group = groups[i];
		if (keptGroups.length === 0) {
			const fitted = fitSingleGroupToBudget(group, remainingBudget);
			keptGroups.push(fitted);
			historyTokens += estimateWebLlmMessagesTokens(fitted);
			continue;
		}
		if (historyTokens + group.tokens <= remainingBudget) {
			keptGroups.push(group.messages);
			historyTokens += group.tokens;
		} else {
			break;
		}
	}

	keptGroups.reverse();
	const keptHistory = keptGroups.flat();

	// Final invariant guard: never allow an orphan `tool` message at the head.
	while (keptHistory.length > 0 && isToolRole(keptHistory[0])) {
		keptHistory.shift();
	}

	return [...boundedSystemMessages, ...keptHistory];
}
