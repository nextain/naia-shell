import type { ChatMessage } from "@naia-agent/domain/chat.js";
import { WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW } from "../src/lib/web-runtime/webllm-model";

const PER_MESSAGE_OVERHEAD_TOKENS = 8;
const SYSTEM_PROMPT_MAX_SHARE = 0.6;
const MIN_CONTEXT_WINDOW = 1024;
const MIN_INPUT_BUDGET = 512;
const TOOLS_BLOCK_RE = /<tools>[\s\S]*?<\/tools>/g;

/**
 * Single tool spec shape mirrored from the agent core
 * (`naia-agent/.../adapters/webllm-provider.ts` `ToolSpec`): the provider only
 * serializes `name`/`description`/`parameters`, so budgeting needs no more.
 */
export interface WebLlmToolSpecLike {
	readonly name: string;
	readonly description?: unknown;
	readonly parameters?: unknown;
}

/**
 * Exact wrapper mirrored from `makeWebLLMProvider` (`webllm-provider.ts`):
 * the provider appends one `<tools>...</tools>` block built as
 * `JSON.stringify({ type: "function", function: { name, description, parameters } })`
 * per active tool inside this template. Any drift here underestimates the real
 * prompt, so `WEB_LLM_TOOLS_DRIFT_HEADROOM_TOKENS` covers small template drift.
 */
const WEB_LLM_TOOLS_PROMPT_TEMPLATE_HEAD = `# Tools

You may call one or more functions to assist with the user specification.

You are provided with function signatures within <tools></tools> XML tags:
<tools>
`;
const WEB_LLM_TOOLS_PROMPT_TEMPLATE_TAIL = `
</tools>

For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:
<tool_call>
{"name": <function-name>, "arguments": <args-json-object>}
</tool_call>

Always reply in the same language as the user's latest message, even when the files or tool results you read are in another language.`;
const WEB_LLM_TOOLS_DRIFT_HEADROOM_TOKENS = 64;

const WEB_LLM_TOOL_DESCRIPTION_SUMMARY_CHARS = 160;
const WEB_LLM_TOOL_PARAMETERS_SUMMARY_CHARS = 400;

function normalizeWebLlmContextWindow(
	contextWindow: number = WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
): number {
	return Number.isFinite(contextWindow) &&
		contextWindow >= MIN_CONTEXT_WINDOW
		? Math.floor(contextWindow)
		: WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW;
}

function resolveWebLlmReserveOutputTokens(
	effectiveWindow: number,
	override?: number,
): number {
	if (
		override !== undefined &&
		Number.isFinite(override) &&
		override >= 0
	) {
		return Math.floor(override);
	}
	return Math.min(
		1536,
		Math.max(512, Math.floor(effectiveWindow * 0.25)),
	);
}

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

function safeJsonStringify(value: unknown): string {
	try {
		const text = JSON.stringify(value);
		return typeof text === "string" ? text : String(value);
	} catch {
		return String(value);
	}
}

function summarizeToolText(value: unknown, maxChars: number): string {
	const raw = typeof value === "string" ? value : safeJsonStringify(value);
	const firstLine = raw.split("\n")[0]?.trim() ?? "";
	if (firstLine.length <= maxChars) return firstLine;
	return `${firstLine.slice(0, Math.max(0, maxChars - 1))}…`;
}

/**
 * Mirrors `makeWebLLMProvider` tool filtering exactly: only `opts.tools`
 * entries whose `name` is in the provider's `toolNames` allowlist reach the
 * `<tools>` block. A missing allowlist keeps every well-formed spec; an empty
 * allowlist injects no tools (same as the provider).
 */
export function filterWebLlmToolsForPrompt(
	tools: readonly WebLlmToolSpecLike[] | undefined | null,
	allowedToolNames?: readonly string[] | null,
): WebLlmToolSpecLike[] {
	if (!Array.isArray(tools)) return [];
	const cleaned = tools.filter(
		(tool): tool is WebLlmToolSpecLike =>
			!!tool &&
			typeof tool === "object" &&
			typeof (tool as { name?: unknown }).name === "string" &&
			(tool as { name: string }).name.length > 0,
	);
	if (allowedToolNames === undefined || allowedToolNames === null) {
		return cleaned;
	}
	if (allowedToolNames.length === 0) return [];
	const allowed = new Set(allowedToolNames);
	return cleaned.filter((tool) => allowed.has(tool.name));
}

function buildWebLlmToolLine(tool: WebLlmToolSpecLike): string {
	return safeJsonStringify({
		type: "function",
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		},
	});
}

/**
 * Rebuilds the exact `<tools>` system prompt the provider appends, so the
 * token estimate below matches the real WebLLM engine call. Returns `""`
 * when no tool survives filtering (the provider then injects nothing).
 */
export function buildWebLlmToolsPromptText(
	tools: readonly WebLlmToolSpecLike[] | undefined | null,
	allowedToolNames?: readonly string[] | null,
): string {
	const active = filterWebLlmToolsForPrompt(tools, allowedToolNames);
	if (active.length === 0) return "";
	const toolLines = active.map(buildWebLlmToolLine).join("\n");
	return `${WEB_LLM_TOOLS_PROMPT_TEMPLATE_HEAD}${toolLines}${WEB_LLM_TOOLS_PROMPT_TEMPLATE_TAIL}`;
}

/**
 * Conservative token estimate of the provider's post-trim `<tools>` block:
 * exact rebuilt prompt text plus headroom for small template drift. Counts 0
 * when no tool survives filtering (nothing is injected then).
 */
export function estimateWebLlmToolsPromptTokens(
	tools: readonly WebLlmToolSpecLike[] | undefined | null,
	allowedToolNames?: readonly string[] | null,
): number {
	const text = buildWebLlmToolsPromptText(tools, allowedToolNames);
	if (!text) return 0;
	return (
		estimateWebLlmTextTokens(text) + WEB_LLM_TOOLS_DRIFT_HEADROOM_TOKENS
	);
}

/**
 * Tool-prompt budget for a WebLLM turn: at most ~35% of the input budget on
 * 8192+ windows (capped at 1800 tokens) and ~25% on 4096 windows (capped at
 * 800 tokens). Keeps the `<tools>` block from crowding out history when many
 * large tool schemas are registered.
 */
export function resolveMaxWebLlmToolTokens(
	contextWindow: number = WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
	reserveOutputTokens?: number,
): number {
	const effectiveWindow = normalizeWebLlmContextWindow(contextWindow);
	const reserve = resolveWebLlmReserveOutputTokens(
		effectiveWindow,
		reserveOutputTokens,
	);
	const inputBudget = Math.max(
		MIN_INPUT_BUDGET,
		effectiveWindow - reserve,
	);
	if (effectiveWindow >= WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW) {
		return Math.min(1800, Math.floor(inputBudget * 0.35));
	}
	return Math.min(800, Math.floor(inputBudget * 0.25));
}

function summarizeToolParametersForPrompt(parameters: unknown): unknown {
	if (parameters === undefined || parameters === null) return parameters;
	if (typeof parameters === "string") {
		return summarizeToolText(
			parameters,
			WEB_LLM_TOOL_PARAMETERS_SUMMARY_CHARS,
		);
	}
	if (typeof parameters !== "object" || Array.isArray(parameters)) {
		return summarizeToolText(
			safeJsonStringify(parameters),
			WEB_LLM_TOOL_PARAMETERS_SUMMARY_CHARS,
		);
	}
	const record = parameters as Record<string, unknown>;
	const properties = record.properties;
	if (
		!properties ||
		typeof properties !== "object" ||
		Array.isArray(properties)
	) {
		return summarizeToolText(
			safeJsonStringify(parameters),
			WEB_LLM_TOOL_PARAMETERS_SUMMARY_CHARS,
		);
	}
	// Keep every property name + scalar type (calls stay valid) but drop
	// per-property descriptions, examples, and nested schemas.
	const keptProperties: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(
		properties as Record<string, unknown>,
	)) {
		if (value && typeof value === "object" && !Array.isArray(value)) {
			const nested = value as Record<string, unknown>;
			keptProperties[key] =
				typeof nested.type === "string" ? { type: nested.type } : {};
		} else {
			keptProperties[key] = {};
		}
	}
	const summarized: Record<string, unknown> = {
		...record,
		properties: keptProperties,
	};
	if (Array.isArray(record.required)) {
		summarized.required = record.required.filter(
			(entry): entry is string =>
				typeof entry === "string" && entry in keptProperties,
		);
	}
	return summarized;
}

function summarizeToolForWebLlmContext(
	tool: WebLlmToolSpecLike,
): WebLlmToolSpecLike {
	return {
		...tool,
		description: summarizeToolText(
			tool.description,
			WEB_LLM_TOOL_DESCRIPTION_SUMMARY_CHARS,
		),
		parameters: summarizeToolParametersForPrompt(tool.parameters),
	};
}

/**
 * Compresses the provider's `<tools>` block to `maxToolTokens`: first every
 * tool description/parameters shrink to a one-line summary (names, types, and
 * required lists stay complete so calls keep working), then — still over
 * budget — lowest-priority (trailing) tools are dropped until it fits. Never
 * exceeds the budget, even if that means returning no tools.
 */
export function compactToolsForWebLlmContext(
	tools: readonly WebLlmToolSpecLike[] | undefined | null,
	allowedToolNames?: readonly string[] | null,
	maxToolTokens = 0,
): WebLlmToolSpecLike[] {
	const filtered = filterWebLlmToolsForPrompt(tools, allowedToolNames);
	if (filtered.length === 0 || maxToolTokens <= 0) return [];
	if (estimateWebLlmToolsPromptTokens(filtered) <= maxToolTokens) {
		return [...filtered];
	}
	const summarized = filtered.map(summarizeToolForWebLlmContext);
	if (estimateWebLlmToolsPromptTokens(summarized) <= maxToolTokens) {
		return summarized;
	}
	const kept = [...summarized];
	while (
		kept.length > 1 &&
		estimateWebLlmToolsPromptTokens(kept) > maxToolTokens
	) {
		kept.pop();
	}
	if (estimateWebLlmToolsPromptTokens(kept) <= maxToolTokens) {
		return kept;
	}
	return [];
}

/**
 * Names a retry-exhausted model-download failure (`Cache.add()` / network),
 * so the UI reports a network/cache retry instead of device-unsupported.
 */
export const WEB_LLM_NETWORK_CACHE_ERROR_NAME = "NetworkCacheError";

function mentionsWebGpuFailure(message: string): boolean {
	return /webgpu|shader[\s-]?f-?16|device[\s-]?lost|gpu[\s-]?adapter|gpurequestadapter/i.test(
		message,
	);
}

function mentionsCacheOrNetworkFailure(message: string): boolean {
	return /cache\.add|network(?:[\s-]?error|[\s-]?request[\s-]?failed)?|failed to (?:execute 'add'|fetch)|fetch failed|network request failed|cannot fetch|econn(?:reset|refused|aborted)?|etimedout|enotfound|err_(?:network|connection|name|aborted|timed_out)|http\/1\.1['"]? (?:502|503|504)|status (?:502|503|504)|too many redirects|redirect|xethub|huggingface/i.test(
		message,
	);
}

/**
 * True for download/cache failures worth retrying with an IndexedDB-cache
 * fallback (`Cache.add() encountered a network error`, fetch/redirect
 * failures, 5xx). Never true for WebGPU/device-unsupported failures, which
 * must surface as device errors, not network retries.
 */
export function isWebLlmCacheNetworkError(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	const message =
		value instanceof Error
			? `${value.name}: ${value.message}`
			: String(value);
	if (!message || message.trim().length === 0) return false;
	if (mentionsWebGpuFailure(message)) return false;
	return mentionsCacheOrNetworkFailure(message);
}

export function computeWebLlmCompactionThreshold(
	contextWindow: number = WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
): number {
	return Math.floor(normalizeWebLlmContextWindow(contextWindow) * 0.7);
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
	options?: { reserveOutputTokens?: number; reservedExtraTokens?: number },
): ChatMessage[] {
	if (messages.length === 0) return [];

	const effectiveWindow = normalizeWebLlmContextWindow(contextWindow);
	const reserveOutputTokens = resolveWebLlmReserveOutputTokens(
		effectiveWindow,
		options?.reserveOutputTokens,
	);
	// Tokens the provider appends after trimming (the `<tools>` block): shrink
	// the message budget by the same amount so messages + tools never exceed
	// the context window at the real engine call.
	const reservedExtraTokens =
		options?.reservedExtraTokens !== undefined &&
		Number.isFinite(options.reservedExtraTokens) &&
		options.reservedExtraTokens > 0
			? Math.floor(options.reservedExtraTokens)
			: 0;
	const inputBudget = Math.max(
		MIN_INPUT_BUDGET,
		effectiveWindow - reserveOutputTokens - reservedExtraTokens,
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
