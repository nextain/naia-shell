/**
 * Pure, single-pass O(n) helpers to strip model reasoning fields (`reasoning_content`,
 * `reasoning`) and inline reasoning tags (`<think>...</think>`,
 * `<|thought|>...<|/thought|>`, plus unclosed trailing blocks) from local-LLM
 * completion payloads and SSE streams.
 *
 * Uses ASCII character-code scanning with zero regex backtracking (zero ReDoS risk)
 * and full UTF-16 index safety.
 */

const OPEN_THINK = "<think>";
const CLOSE_THINK = "</think>";
const OPEN_THOUGHT = "<|thought|>";
const CLOSE_THOUGHT = "<|/thought|>";

const REASONING_KEYS = new Set(["reasoning_content", "reasoning"]);
const PRESERVED_SUBTREE_KEYS = new Set(["tool_calls", "function_call"]);

function matchesAsciiTagAt(text: string, pos: number, lowerTag: string): boolean {
	const tagLen = lowerTag.length;
	if (pos + tagLen > text.length) return false;
	for (let i = 0; i < tagLen; i++) {
		let code = text.charCodeAt(pos + i);
		if (code >= 65 && code <= 90) code += 32;
		if (code !== lowerTag.charCodeAt(i)) return false;
	}
	return true;
}

function isAsciiTagPrefixAt(text: string, pos: number, lowerTag: string): boolean {
	const rem = text.length - pos;
	if (rem <= 0 || rem >= lowerTag.length) return false;
	for (let i = 0; i < rem; i++) {
		let code = text.charCodeAt(pos + i);
		if (code >= 65 && code <= 90) code += 32;
		if (code !== lowerTag.charCodeAt(i)) return false;
	}
	return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Stateful O(n) single-pass stream filter that removes `<think>...</think>`,
 * `<|thought|>...<|/thought|>`, and unclosed trailing reasoning blocks across
 * arbitrary chunk boundaries (including tags split mid-token across chunks).
 */
export class ReasoningTagStreamFilter {
	private activeCloseTag: string | null = null;
	private pending = "";

	push(chunk: string): string {
		if (!chunk && !this.pending) return "";
		const input = this.pending.length > 0 ? this.pending + chunk : chunk;
		this.pending = "";

		if (this.activeCloseTag === null && input.indexOf("<") === -1) {
			return input;
		}

		let out = "";
		let scanPos = 0;
		let emitStart = 0;
		const len = input.length;

		while (scanPos < len) {
			const lt = input.indexOf("<", scanPos);
			if (lt === -1) {
				if (this.activeCloseTag === null) {
					out += emitStart === 0 ? input : input.slice(emitStart);
				}
				return out;
			}

			if (this.activeCloseTag === null) {
				if (matchesAsciiTagAt(input, lt, OPEN_THINK)) {
					if (lt > emitStart) out += input.slice(emitStart, lt);
					this.activeCloseTag = CLOSE_THINK;
					scanPos = lt + OPEN_THINK.length;
					emitStart = scanPos;
				} else if (matchesAsciiTagAt(input, lt, OPEN_THOUGHT)) {
					if (lt > emitStart) out += input.slice(emitStart, lt);
					this.activeCloseTag = CLOSE_THOUGHT;
					scanPos = lt + OPEN_THOUGHT.length;
					emitStart = scanPos;
				} else if (
					isAsciiTagPrefixAt(input, lt, OPEN_THINK) ||
					isAsciiTagPrefixAt(input, lt, OPEN_THOUGHT)
				) {
					if (lt > emitStart) out += input.slice(emitStart, lt);
					this.pending = input.slice(lt);
					return out;
				} else {
					scanPos = lt + 1;
				}
			} else {
				const closeTag = this.activeCloseTag;
				if (matchesAsciiTagAt(input, lt, closeTag)) {
					this.activeCloseTag = null;
					scanPos = lt + closeTag.length;
					emitStart = scanPos;
				} else if (isAsciiTagPrefixAt(input, lt, closeTag)) {
					this.pending = input.slice(lt);
					return out;
				} else {
					scanPos = lt + 1;
				}
			}
		}

		if (this.activeCloseTag === null && emitStart < len) {
			out += emitStart === 0 ? input : input.slice(emitStart);
		}
		return out;
	}

	/**
	 * Finalizes the stream:
	 * - If inside an unclosed reasoning block, discards buffered characters and returns "".
	 * - If outside a reasoning block, returns any buffered trailing non-tag prefix (e.g. "<").
	 */
	flush(): string {
		const tail = this.pending;
		this.pending = "";
		if (this.activeCloseTag !== null) {
			return "";
		}
		return tail;
	}
}

/**
 * Tracks per-choice `ReasoningTagStreamFilter` instances across SSE chunks.
 */
export class ReasoningStreamState {
	private readonly filters = new Map<number, ReasoningTagStreamFilter>();

	getFilter(choiceIndex: number): ReasoningTagStreamFilter {
		let filter = this.filters.get(choiceIndex);
		if (!filter) {
			filter = new ReasoningTagStreamFilter();
			this.filters.set(choiceIndex, filter);
		}
		return filter;
	}

	flushAll(): Array<{ index: number; content: string }> {
		const flushed: Array<{ index: number; content: string }> = [];
		for (const [index, filter] of this.filters.entries()) {
			const content = filter.flush();
			if (content.length > 0) {
				flushed.push({ index, content });
			}
		}
		return flushed;
	}
}

/**
 * Pure single-pass O(n) removal of `<think>...</think>`, `<|thought|>...<|/thought|>`,
 * and unclosed trailing `<think>...` / `<|thought|>...` blocks (case-insensitive).
 */
export function stripReasoningTags(text: string): string {
	if (!text || text.indexOf("<") === -1) return text;
	const filter = new ReasoningTagStreamFilter();
	const body = filter.push(text);
	const tail = filter.flush();
	return tail.length > 0 ? body + tail : body;
}

/**
 * O(n) single-pass fail-closed detector for raw/unparseable payloads that still
 * reference reasoning keys or inline reasoning tags.
 */
export function containsUnparsedReasoningLeak(raw: string): boolean {
	if (!raw) return false;
	if (raw.includes("reasoning_content") || raw.includes('"reasoning"')) {
		return true;
	}
	let scanPos = 0;
	while (scanPos < raw.length) {
		const lt = raw.indexOf("<", scanPos);
		if (lt === -1) return false;
		if (
			matchesAsciiTagAt(raw, lt, OPEN_THINK) ||
			matchesAsciiTagAt(raw, lt, OPEN_THOUGHT) ||
			matchesAsciiTagAt(raw, lt, CLOSE_THINK) ||
			matchesAsciiTagAt(raw, lt, CLOSE_THOUGHT)
		) {
			return true;
		}
		scanPos = lt + 1;
	}
	return false;
}

function stripReasoningKeysDeep(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => stripReasoningKeysDeep(item));
	}
	if (!isPlainObject(value)) {
		return value;
	}
	const out: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(value)) {
		if (REASONING_KEYS.has(key)) continue;
		if (PRESERVED_SUBTREE_KEYS.has(key)) {
			out[key] = val;
			continue;
		}
		out[key] = stripReasoningKeysDeep(val);
	}
	return out;
}

function sanitizeContentValue(
	content: unknown,
	filter?: ReasoningTagStreamFilter,
	flushAfter = false,
): unknown {
	if (typeof content === "string") {
		if (filter) {
			const body = filter.push(content);
			if (flushAfter) {
				const tail = filter.flush();
				return tail.length > 0 ? body + tail : body;
			}
			return body;
		}
		return stripReasoningTags(content);
	}
	if (Array.isArray(content)) {
		const cleanedParts: unknown[] = [];
		for (const part of content) {
			if (isPlainObject(part)) {
				const partType = typeof part.type === "string" ? part.type.toLowerCase() : "";
				if (partType === "thinking" || partType === "reasoning") {
					continue;
				}
				const cleanedPart = stripReasoningKeysDeep(part) as Record<string, unknown>;
				if (typeof cleanedPart.text === "string") {
					cleanedPart.text = filter
						? filter.push(cleanedPart.text)
						: stripReasoningTags(cleanedPart.text);
				}
				cleanedParts.push(cleanedPart);
			} else {
				cleanedParts.push(part);
			}
		}
		if (filter && flushAfter) {
			const tail = filter.flush();
			if (tail.length > 0) {
				cleanedParts.push({ type: "text", text: tail });
			}
		}
		return cleanedParts;
	}
	if (filter && flushAfter) {
		const tail = filter.flush();
		if (tail.length > 0) {
			return tail;
		}
	}
	return content;
}

function sanitizeMessageLike(
	container: Record<string, unknown>,
	filter?: ReasoningTagStreamFilter,
	flushAfter = false,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	let sawContent = false;
	for (const [key, val] of Object.entries(container)) {
		if (REASONING_KEYS.has(key)) continue;
		if (PRESERVED_SUBTREE_KEYS.has(key)) {
			out[key] = val;
			continue;
		}
		if (key === "content") {
			sawContent = true;
			out.content = sanitizeContentValue(val, filter, flushAfter);
			continue;
		}
		out[key] = stripReasoningKeysDeep(val);
	}
	if (!sawContent && filter && flushAfter) {
		const tail = filter.flush();
		if (tail.length > 0) {
			out.content = tail;
		}
	}
	return out;
}

/**
 * Purely strips `reasoning_content` and `reasoning` keys recursively from a
 * completion payload (top-level, `choices[]`, `choices[].message`, `choices[].delta`),
 * and applies reasoning tag stripping to string `content` while leaving `tool_calls`
 * untouched.
 */
export function stripReasoningFromCompletionPayload<T>(
	payload: T,
	streamState?: ReasoningStreamState,
): T {
	if (Array.isArray(payload)) {
		return payload.map((item) => stripReasoningFromCompletionPayload(item, streamState)) as T;
	}
	if (!isPlainObject(payload)) {
		return payload;
	}

	const out: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(payload)) {
		if (REASONING_KEYS.has(key)) continue;
		if (PRESERVED_SUBTREE_KEYS.has(key)) {
			out[key] = val;
			continue;
		}
		if (key === "choices" && Array.isArray(val)) {
			out.choices = val.map((choice, arrayIdx) => {
				if (!isPlainObject(choice)) return choice;
				const choiceIndex =
					typeof choice.index === "number" && Number.isInteger(choice.index)
						? choice.index
						: arrayIdx;
				const isFinished = choice.finish_reason !== undefined && choice.finish_reason !== null;
				const filter = streamState ? streamState.getFilter(choiceIndex) : undefined;
				const cleanedChoice: Record<string, unknown> = {};
				for (const [cKey, cVal] of Object.entries(choice)) {
					if (REASONING_KEYS.has(cKey)) continue;
					if (cKey === "message" && isPlainObject(cVal)) {
						cleanedChoice.message = sanitizeMessageLike(cVal);
						continue;
					}
					if (cKey === "delta" && isPlainObject(cVal)) {
						cleanedChoice.delta = sanitizeMessageLike(cVal, filter, isFinished);
						continue;
					}
					cleanedChoice[cKey] = stripReasoningKeysDeep(cVal);
				}
				return cleanedChoice;
			});
			continue;
		}
		out[key] = stripReasoningKeysDeep(val);
	}
	return out as T;
}

/**
 * Strips reasoning keys and tags from a single SSE line (`data: {...}`).
 * - Passes `[DONE]` and non-JSON / non-data SSE lines through untouched.
 * - Fails closed (returns `null`) if an unparseable JSON `data:` line contains
 *   `reasoning_content`, `"reasoning"`, or inline reasoning tags.
 */
export function stripReasoningFromSseChunk(
	line: string,
	streamState?: ReasoningStreamState,
): string | null {
	const hasCr = line.endsWith("\r");
	const normalized = hasCr ? line.slice(0, -1) : line;
	const trimmedStart = normalized.trimStart();
	if (!trimmedStart.startsWith("data:")) {
		return line;
	}
	const colonIdx = normalized.indexOf(":");
	const dataStr = normalized.slice(colonIdx + 1).trim();
	if (dataStr === "" || dataStr === "[DONE]") {
		return line;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(dataStr);
	} catch {
		if (containsUnparsedReasoningLeak(dataStr)) {
			return null;
		}
		return line;
	}

	if (!isPlainObject(parsed)) {
		return line;
	}

	const cleaned = stripReasoningFromCompletionPayload(parsed, streamState);
	return `data: ${JSON.stringify(cleaned)}${hasCr ? "\r" : ""}`;
}
