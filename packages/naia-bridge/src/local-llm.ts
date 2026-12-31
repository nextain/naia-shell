import type { ServerResponse } from "node:http";
import { resolveEffectiveLocalModel, type RecommendedLocalModelEntry } from "./model-defaults.js";
import {
	containsUnparsedReasoningLeak,
	ReasoningStreamState,
	stripReasoningFromCompletionPayload,
	stripReasoningFromSseChunk,
	stripReasoningTags,
} from "./reasoning-strip.js";
import { type DnsLookupFn, validateOpenAiEndpoint } from "./security.js";

export type LocalLlmProviderId = "ollama" | "vllm" | "llama.cpp" | "lm-studio";

export interface LocalLlmProviderConfig {
	id: LocalLlmProviderId;
	name: string;
	endpoint: string;
}

export interface LocalLlmProviderStatus {
	id: LocalLlmProviderId;
	name: string;
	endpoint: string;
	available: boolean;
	latencyMs: number | null;
	models: string[];
}

export interface ModelInstallStatus {
	id: string;
	installed: boolean;
	matchedRuntime?: LocalLlmProviderId;
	matchedModelId?: string;
	pullCommandPreview?: string;
}

export function matchRecommendedModelsAgainstProviders(
	recommendations: readonly RecommendedLocalModelEntry[],
	providers: readonly LocalLlmProviderStatus[],
): ModelInstallStatus[] {
	const priority: LocalLlmProviderId[] = ["ollama", "lm-studio", "llama.cpp", "vllm"];
	return recommendations.map((entry) => {
		const candidates = [entry.id, ...entry.matchAliases, ...entry.artifacts.map((artifact) => artifact.id)];
		for (const runtime of priority) {
			for (const provider of providers) {
				if (provider.id !== runtime || !provider.available) continue;
				const normalize = (id: string) => runtime === "ollama" ? id.toLowerCase().replace(/:latest$/, "") : id.toLowerCase();
				const matchedModelId = provider.models.find((model) => candidates.some((id) => normalize(id) === normalize(model)));
				if (matchedModelId) return { id: entry.id, installed: true, matchedRuntime: runtime, matchedModelId };
			}
		}
		const pullCommandPreview = entry.artifacts.find((artifact) => artifact.source === "ollama" && artifact.pullCommand)?.pullCommand;
		return { id: entry.id, installed: false, ...(pullCommandPreview ? { pullCommandPreview } : {}) };
	});
}

export interface LocalLlmOptions {
	defaultModel?: string | (() => string | undefined);
	allowLanOpenAi?: boolean;
	dnsLookup?: DnsLookupFn;
	fetchImpl?: typeof fetch;
	env?: NodeJS.ProcessEnv;
	providers?: LocalLlmProviderConfig[];
	probeTimeoutMs?: number;
}

export class LocalLlmError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "LocalLlmError";
		this.status = status;
		this.code = code;
	}
}

export function resolveLocalLlmProviders(
	env: NodeJS.ProcessEnv = process.env,
	override?: LocalLlmProviderConfig[],
): LocalLlmProviderConfig[] {
	if (override && override.length > 0) {
		return override;
	}
	return [
		{ id: "ollama", name: "Ollama", endpoint: env.NAIA_BRIDGE_OLLAMA_URL || "http://127.0.0.1:11434" },
		{ id: "vllm", name: "vLLM", endpoint: env.NAIA_BRIDGE_VLLM_URL || "http://127.0.0.1:8000" },
		{ id: "llama.cpp", name: "llama.cpp", endpoint: env.NAIA_BRIDGE_LLAMACPP_URL || "http://127.0.0.1:8080" },
		{ id: "lm-studio", name: "LM Studio", endpoint: env.NAIA_BRIDGE_LMSTUDIO_URL || "http://127.0.0.1:1234" },
	];
}

function extractModelIds(payload: unknown): string[] {
	if (!payload || typeof payload !== "object") return [];
	const obj = payload as Record<string, unknown>;
	const seen = new Set<string>();
	const ids: string[] = [];

	// OpenAI /v1/models format: { data: [{ id: "..." }] }
	if (Array.isArray(obj.data)) {
		for (const item of obj.data) {
			if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
				const id = ((item as { id: string }).id).trim();
				if (id && !seen.has(id)) {
					seen.add(id);
					ids.push(id);
				}
			}
		}
	}

	// Ollama /api/tags format: { models: [{ name: "..." }] }
	if (Array.isArray(obj.models)) {
		for (const item of obj.models) {
			if (item && typeof item === "object") {
				const name = (item as { name?: unknown; model?: unknown }).name ?? (item as { model?: unknown }).model;
				if (typeof name === "string" && name.trim() && !seen.has(name.trim())) {
					seen.add(name.trim());
					ids.push(name.trim());
				}
			}
		}
	}

	return ids;
}

export async function discoverLocalLlmProviders(
	options: LocalLlmOptions = {},
): Promise<LocalLlmProviderStatus[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.probeTimeoutMs ?? 1500;
	const configs = resolveLocalLlmProviders(options.env, options.providers);

	return Promise.all(
		configs.map(async (cfg): Promise<LocalLlmProviderStatus> => {
			const validated = await validateOpenAiEndpoint(cfg.endpoint, {
				allowLanOpenAi: options.allowLanOpenAi,
				dnsLookup: options.dnsLookup,
			});
			if (!validated.ok) {
				return { id: cfg.id, name: cfg.name, endpoint: cfg.endpoint, available: false, latencyMs: null, models: [] };
			}

			const started = Date.now();
			const probePaths = cfg.id === "ollama" ? ["/v1/models", "/api/tags"] : ["/v1/models"];
			for (const p of probePaths) {
				try {
					const targetUrl = new URL(p, validated.url).toString();
					const res = await fetchImpl(targetUrl, {
						method: "GET",
						redirect: "manual",
						signal: AbortSignal.timeout(timeoutMs),
					});
					if (res.status >= 300 && res.status < 400) {
						continue;
					}
					if (res.ok) {
						const json = (await res.json().catch(() => null)) as unknown;
						return {
							id: cfg.id,
							name: cfg.name,
							endpoint: cfg.endpoint,
							available: true,
							latencyMs: Date.now() - started,
							models: extractModelIds(json),
						};
					}
				} catch {
					// probe next path or mark unavailable
				}
			}

			return {
				id: cfg.id,
				name: cfg.name,
				endpoint: cfg.endpoint,
				available: false,
				latencyMs: null,
				models: [],
			};
		}),
	);
}

const FORWARDED_COMPLETION_FIELDS = [
	"model",
	"messages",
	"tools",
	"tool_choice",
	"temperature",
	"top_p",
	"max_tokens",
	"max_completion_tokens",
	"stop",
	"stream",
	"stream_options",
	"response_format",
	"seed",
	"reasoning_effort",
] as const;

export function normalizeLocalLlmEndpointKey(raw: string): string {
	const trimmed = raw.trim().replace(/\/+$/, "");
	try {
		const parsed = new URL(trimmed);
		const pathname = parsed.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "");
		return `${parsed.protocol}//${parsed.host}${pathname}`.toLowerCase();
	} catch {
		return trimmed.replace(/\/v1$/i, "").toLowerCase();
	}
}

export function isLlamaCppEndpoint(
	rawEndpoint: string,
	env: NodeJS.ProcessEnv = process.env,
	providers?: LocalLlmProviderConfig[],
): boolean {
	const targetKey = normalizeLocalLlmEndpointKey(rawEndpoint);
	if (!targetKey) return false;
	const configs = resolveLocalLlmProviders(env, providers);
	return configs.some(
		(cfg) => cfg.id === "llama.cpp" && normalizeLocalLlmEndpointKey(cfg.endpoint) === targetKey,
	);
}

export function resolveGpuUrlFromEnv(
	gpuIndex: number,
	env: NodeJS.ProcessEnv = process.env,
): string | null {
	const raw = env.NAIA_LOCAL_LLM_GPU_URLS?.trim();
	if (!raw || !Number.isInteger(gpuIndex) || gpuIndex < 0) return null;
	if (raw.startsWith("{")) {
		try {
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			const val = parsed[String(gpuIndex)];
			return typeof val === "string" && val.trim() ? val.trim() : null;
		} catch {
			return null;
		}
	}
	for (const entry of raw.split(",")) {
		const eq = entry.indexOf("=");
		if (eq <= 0) continue;
		const k = entry.slice(0, eq).trim();
		const v = entry.slice(eq + 1).trim();
		if (k === String(gpuIndex) && v) return v;
	}
	return null;
}

export async function proxyLocalLlmChatCompletions(
	body: Record<string, unknown>,
	res: ServerResponse,
	options: LocalLlmOptions & { signal?: AbortSignal } = {},
): Promise<void> {
	const configs = resolveLocalLlmProviders(options.env, options.providers);
	let rawEndpoint = typeof body.endpoint === "string" && body.endpoint.trim() ? body.endpoint.trim() : "";

	if (
		!rawEndpoint &&
		typeof body.gpuIndex === "number" &&
		Number.isInteger(body.gpuIndex) &&
		body.gpuIndex >= 0
	) {
		const gpuUrl = resolveGpuUrlFromEnv(body.gpuIndex, options.env);
		if (gpuUrl) {
			rawEndpoint = gpuUrl;
		}
	}

	let resolvedProviderId: LocalLlmProviderId | undefined;
	if (!rawEndpoint && typeof body.provider === "string" && body.provider.trim()) {
		const matched = configs.find((c) => c.id === body.provider);
		if (!matched) {
			throw new LocalLlmError(400, "unknown_provider", `Unknown local LLM provider: ${body.provider}`);
		}
		rawEndpoint = matched.endpoint;
		resolvedProviderId = matched.id;
	} else if (typeof body.provider === "string" && body.provider.trim()) {
		const matched = configs.find((c) => c.id === body.provider);
		if (matched) {
			resolvedProviderId = matched.id;
		}
	}

	if (!rawEndpoint) {
		rawEndpoint = configs[0]?.endpoint ?? "http://127.0.0.1:11434";
		resolvedProviderId = configs[0]?.id;
	}

	const isLlamaCppTarget =
		resolvedProviderId !== undefined
			? resolvedProviderId === "llama.cpp"
			: isLlamaCppEndpoint(rawEndpoint, options.env, configs);

	const validated = await validateOpenAiEndpoint(rawEndpoint, {
		allowLanOpenAi: options.allowLanOpenAi,
		dnsLookup: options.dnsLookup,
	});
	if (!validated.ok) {
		throw new LocalLlmError(403, "ssrf_blocked", validated.reason);
	}

	if (!Array.isArray(body.messages) || body.messages.length === 0) {
		throw new LocalLlmError(400, "invalid_messages", "messages must be a non-empty array");
	}

	const upstreamPayload: Record<string, unknown> = {};
	for (const key of FORWARDED_COMPLETION_FIELDS) {
		if (body[key] !== undefined) {
			upstreamPayload[key] = body[key];
		}
	}
	if (typeof upstreamPayload.model !== "string" || !upstreamPayload.model.trim()) {
		const fallback = typeof options.defaultModel === "function" ? options.defaultModel() : options.defaultModel;
		upstreamPayload.model = resolveEffectiveLocalModel(undefined, fallback);
	}
	if (isLlamaCppTarget && upstreamPayload.reasoning_effort === undefined) {
		upstreamPayload.reasoning_effort = "low";
	}

	const isStream = upstreamPayload.stream === true;
	const targetUrl = new URL("/v1/chat/completions", validated.url).toString();
	const fetchImpl = options.fetchImpl ?? fetch;

	let upstreamRes: Response;
	try {
		upstreamRes = await fetchImpl(targetUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(upstreamPayload),
			redirect: "manual",
			signal: options.signal,
		});
	} catch (err) {
		throw new LocalLlmError(
			502,
			"upstream_error",
			err instanceof Error ? err.message : "Failed to reach local LLM server",
		);
	}

	if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
		throw new LocalLlmError(403, "redirect_blocked", "HTTP redirects are blocked for local LLM proxy");
	}

	if (!upstreamRes.ok) {
		const errText = await upstreamRes.text().catch(() => "");
		throw new LocalLlmError(
			upstreamRes.status >= 400 && upstreamRes.status < 600 ? upstreamRes.status : 502,
			"upstream_http_error",
			errText.slice(0, 500) || `Upstream returned HTTP ${upstreamRes.status}`,
		);
	}

	if (isStream) {
		res.writeHead(200, {
			"Content-Type": upstreamRes.headers.get("content-type") || "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
		});
		if (!upstreamRes.body) {
			res.end();
			return;
		}
		const reader = upstreamRes.body.getReader();
		const decoder = new TextDecoder();
		const streamState = new ReasoningStreamState();
		let buffer = "";
		let droppedLastLine = false;

		const emitFlushedDeltas = (): void => {
			if (res.writableEnded || res.destroyed) return;
			for (const item of streamState.flushAll()) {
				res.write(
					`data: ${JSON.stringify({
						object: "chat.completion.chunk",
						choices: [{ index: item.index, delta: { content: item.content }, finish_reason: null }],
					})}\n\n`,
				);
			}
		};

		const processLine = (rawLine: string, withNewline: boolean): void => {
			if (res.writableEnded || res.destroyed) return;
			const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
			if (droppedLastLine && line === "") {
				droppedLastLine = false;
				return;
			}
			const trimmed = line.trimStart();
			if (trimmed.startsWith("data:") && trimmed.slice(5).trim() === "[DONE]") {
				droppedLastLine = false;
				emitFlushedDeltas();
				res.write(`${line}${withNewline ? "\n" : ""}`);
				return;
			}
			const cleaned = stripReasoningFromSseChunk(line, streamState);
			if (cleaned === null) {
				droppedLastLine = true;
				return;
			}
			droppedLastLine = false;
			res.write(`${cleaned}${withNewline ? "\n" : ""}`);
		};

		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (res.writableEnded || res.destroyed) break;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split("\n");
				buffer = lines.pop() ?? "";
				for (const line of lines) {
					processLine(line, true);
				}
			}
			buffer += decoder.decode();
			if (buffer.length > 0 && !res.writableEnded && !res.destroyed) {
				processLine(buffer, false);
			}
			emitFlushedDeltas();
		} finally {
			reader.releaseLock();
			if (!res.writableEnded) {
				res.end();
			}
		}
		return;
	}

	const rawText = await upstreamRes.text();
	let responseBody: string;
	try {
		const parsed = JSON.parse(rawText) as unknown;
		responseBody = JSON.stringify(stripReasoningFromCompletionPayload(parsed));
	} catch {
		if (containsUnparsedReasoningLeak(rawText)) {
			throw new LocalLlmError(
				502,
				"upstream_invalid_json",
				"Upstream returned malformed JSON containing reasoning data",
			);
		}
		responseBody = stripReasoningTags(rawText);
	}
	res.writeHead(200, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(responseBody, "utf8"),
	});
	res.end(responseBody);
}

const DEFAULT_MAX_COMPLETION_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
	const rawContentLength = res.headers.get("content-length");
	if (rawContentLength !== null) {
		const trimmed = rawContentLength.trim();
		if (/^\d+$/.test(trimmed)) {
			const declaredBytes = Number(trimmed);
			if (Number.isFinite(declaredBytes) && Number.isInteger(declaredBytes) && declaredBytes > maxBytes) {
				await res.body?.cancel("response_too_large").catch(() => {});
				throw new LocalLlmError(
					502,
					"upstream_response_too_large",
					`Upstream response exceeded ${maxBytes} bytes`,
				);
			}
		}
	}

	if (!res.body) {
		const text = await res.text();
		if (Buffer.byteLength(text, "utf8") > maxBytes) {
			throw new LocalLlmError(
				502,
				"upstream_response_too_large",
				`Upstream response exceeded ${maxBytes} bytes`,
			);
		}
		return text;
	}

	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel("response_too_large").catch(() => {});
				throw new LocalLlmError(
					502,
					"upstream_response_too_large",
					`Upstream response exceeded ${maxBytes} bytes`,
				);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

function extractCompletionContent(payload: unknown): string {
	if (!payload || typeof payload !== "object") return "";
	const choices = (payload as { choices?: unknown }).choices;
	if (!Array.isArray(choices) || choices.length === 0) return "";
	const first = choices[0];
	if (!first || typeof first !== "object") return "";
	const message = (first as { message?: unknown }).message;
	if (!message || typeof message !== "object") return "";
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const part of content) {
			if (
				part &&
				typeof part === "object" &&
				(part as { type?: unknown }).type === "text" &&
				typeof (part as { text?: unknown }).text === "string"
			) {
				parts.push((part as { text: string }).text);
			}
		}
		return parts.join("");
	}
	return "";
}

export async function requestLocalLlmChatCompletion(
	input: {
		messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
		model?: string;
		maxTokens?: number;
		temperature?: number;
	},
	options: LocalLlmOptions & { signal?: AbortSignal; maxResponseBytes?: number } = {},
): Promise<{ model: string; content: string }> {
	if (!Array.isArray(input.messages) || input.messages.length === 0) {
		throw new LocalLlmError(400, "invalid_messages", "messages must be a non-empty array");
	}

	const configs = resolveLocalLlmProviders(options.env, options.providers);
	const rawEndpoint = configs[0]?.endpoint ?? "http://127.0.0.1:11434";
	const resolvedProviderId = configs[0]?.id;

	const isLlamaCppTarget =
		resolvedProviderId !== undefined
			? resolvedProviderId === "llama.cpp"
			: isLlamaCppEndpoint(rawEndpoint, options.env, configs);

	const validated = await validateOpenAiEndpoint(rawEndpoint, {
		allowLanOpenAi: options.allowLanOpenAi,
		dnsLookup: options.dnsLookup,
	});
	if (!validated.ok) {
		throw new LocalLlmError(403, "ssrf_blocked", validated.reason);
	}

	const fallback =
		typeof options.defaultModel === "function" ? options.defaultModel() : options.defaultModel;
	const effectiveModel = resolveEffectiveLocalModel(input.model, fallback);

	const upstreamPayload: Record<string, unknown> = {
		model: effectiveModel,
		messages: input.messages,
		stream: false,
	};
	if (typeof input.maxTokens === "number" && Number.isFinite(input.maxTokens) && input.maxTokens > 0) {
		upstreamPayload.max_tokens = Math.floor(input.maxTokens);
	}
	if (typeof input.temperature === "number" && Number.isFinite(input.temperature)) {
		upstreamPayload.temperature = input.temperature;
	}
	if (isLlamaCppTarget) {
		upstreamPayload.reasoning_effort = "low";
	}

	const targetUrl = new URL("/v1/chat/completions", validated.url).toString();
	const fetchImpl = options.fetchImpl ?? fetch;

	let upstreamRes: Response;
	try {
		upstreamRes = await fetchImpl(targetUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(upstreamPayload),
			redirect: "manual",
			signal: options.signal,
		});
	} catch (err) {
		throw new LocalLlmError(
			502,
			"upstream_error",
			err instanceof Error ? err.message : "Failed to reach local LLM server",
		);
	}

	if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
		await upstreamRes.body?.cancel().catch(() => {});
		throw new LocalLlmError(403, "redirect_blocked", "HTTP redirects are blocked for local LLM proxy");
	}

	const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_COMPLETION_RESPONSE_BYTES;

	if (!upstreamRes.ok) {
		let errText = "";
		try {
			errText = await readBoundedResponseText(upstreamRes, maxBytes);
		} catch (err) {
			if (err instanceof LocalLlmError) {
				throw err;
			}
		}
		throw new LocalLlmError(
			upstreamRes.status >= 400 && upstreamRes.status < 600 ? upstreamRes.status : 502,
			"upstream_http_error",
			errText.slice(0, 500) || `Upstream returned HTTP ${upstreamRes.status}`,
		);
	}

	const rawText = await readBoundedResponseText(upstreamRes, maxBytes);

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText) as unknown;
	} catch {
		throw new LocalLlmError(
			502,
			"upstream_invalid_json",
			"Upstream returned malformed JSON",
		);
	}

	const cleaned = stripReasoningFromCompletionPayload(parsed);
	const content = extractCompletionContent(cleaned);
	if (!content.trim()) {
		throw new LocalLlmError(
			502,
			"upstream_empty_response",
			"Upstream returned empty completion content",
		);
	}

	const returnedModel =
		cleaned &&
		typeof cleaned === "object" &&
		typeof (cleaned as { model?: unknown }).model === "string" &&
		((cleaned as { model: string }).model).trim().length > 0
			? ((cleaned as { model: string }).model).trim()
			: effectiveModel;

	return {
		model: returnedModel,
		content,
	};
}
