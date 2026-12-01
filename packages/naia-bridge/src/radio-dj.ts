import crypto from "node:crypto";

export type ObsBroadcastScene = "opening" | "talk" | "music";

const ALLOWED_OBS_SCENES = new Set<ObsBroadcastScene>(["opening", "talk", "music"]);

export class RadioBridgeUnavailableError extends Error {
	readonly code: string;

	constructor(message: string, options?: { code?: string; cause?: unknown }) {
		super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "RadioBridgeUnavailableError";
		this.code = options?.code ?? "local_bridge_unavailable";
	}
}

export interface PairRadioBridgeOptions {
	bridgeUrl: string;
	code: string;
	origin?: string;
	fetchImpl?: typeof fetch;
}

export interface PairRadioBridgeResult {
	token: string;
	tokenId?: string;
	expiresAt?: number;
}

export interface StreamRadioDjTurnOptions {
	bridgeUrl: string;
	token: string;
	origin?: string;
	endpoint: string;
	model: string;
	personaSystemPrompt: string;
	userPrompt: string;
	requestId?: string;
	onDelta?: (text: string) => void;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

export interface StreamRadioDjTurnResult {
	requestId: string;
	text: string;
	aborted: boolean;
	elapsedMs: number;
}

export interface BuildObsBroadcastCueOptions {
	speaker: string;
	text: string;
	scene: ObsBroadcastScene;
	model: string;
	elapsedMs: number;
}

export interface ObsBroadcastCue {
	scene: ObsBroadcastScene;
	speaker: string;
	text: string;
	model: string;
	elapsedMs: number;
	timestamp: string;
}

function normalizeBridgeUrl(bridgeUrl: string): string {
	return bridgeUrl.trim().replace(/\/+$/, "");
}

function buildHeaders(
	extra: Record<string, string>,
	origin?: string,
): Record<string, string> {
	const headers: Record<string, string> = { ...extra };
	if (origin && origin.trim().length > 0) {
		headers.Origin = origin.trim();
	}
	return headers;
}

export async function pairRadioBridge(
	options: PairRadioBridgeOptions,
): Promise<PairRadioBridgeResult> {
	const fetchFn = options.fetchImpl ?? fetch;
	const baseUrl = normalizeBridgeUrl(options.bridgeUrl);

	let res: Response;
	try {
		res = await fetchFn(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: buildHeaders({ "Content-Type": "application/json" }, options.origin),
			body: JSON.stringify({ code: options.code }),
		});
	} catch (err) {
		throw new RadioBridgeUnavailableError(
			`Failed to connect to local naia-bridge at ${baseUrl}`,
			{ code: "local_bridge_unavailable", cause: err },
		);
	}

	const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		const errCode = typeof payload.error === "string" ? payload.error : `http_${res.status}`;
		const errMsg =
			typeof payload.message === "string"
				? payload.message
				: `Pairing failed with status ${res.status}`;
		if (errCode === "local_bridge_unavailable" || res.status >= 502) {
			throw new RadioBridgeUnavailableError(errMsg, { code: errCode });
		}
		throw new Error(`Radio bridge pairing failed (${errCode}): ${errMsg}`);
	}

	if (typeof payload.token !== "string" || payload.token.length === 0) {
		throw new Error("Radio bridge pairing response missing token");
	}

	return {
		token: payload.token,
		tokenId: typeof payload.tokenId === "string" ? payload.tokenId : undefined,
		expiresAt: typeof payload.expiresAt === "number" ? payload.expiresAt : undefined,
	};
}

async function sendBridgeAbort(
	fetchFn: typeof fetch,
	baseUrl: string,
	token: string,
	requestId: string,
	origin?: string,
): Promise<void> {
	try {
		await fetchFn(`${baseUrl}/v1/chat/abort`, {
			method: "POST",
			headers: buildHeaders(
				{
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				origin,
			),
			body: JSON.stringify({ requestId }),
		});
	} catch {
		// Best-effort abort notification; bridge may already be shutting down
	}
}

interface ParsedSseEvent {
	event: string;
	data: string;
}

function parseSseFrame(frame: string): ParsedSseEvent | null {
	const lines = frame.split(/\r?\n/);
	let event = "message";
	const dataLines: string[] = [];

	for (const line of lines) {
		if (!line || line.startsWith(":")) continue;
		const colonIdx = line.indexOf(":");
		const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
		const rawValue = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
		const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;

		if (field === "event") {
			event = value.trim();
		} else if (field === "data") {
			dataLines.push(value);
		}
	}

	if (dataLines.length === 0) return null;
	return { event, data: dataLines.join("\n") };
}

export async function streamRadioDjTurn(
	options: StreamRadioDjTurnOptions,
): Promise<StreamRadioDjTurnResult> {
	const startedAt = Date.now();
	const fetchFn = options.fetchImpl ?? fetch;
	const baseUrl = normalizeBridgeUrl(options.bridgeUrl);
	const requestId =
		options.requestId && options.requestId.trim().length > 0
			? options.requestId.trim()
			: crypto.randomUUID();

	let aborted = false;
	let abortRequestPromise: Promise<void> | null = null;
	const internalController = new AbortController();

	const triggerAbort = () => {
		if (aborted) return;
		aborted = true;
		abortRequestPromise = sendBridgeAbort(
			fetchFn,
			baseUrl,
			options.token,
			requestId,
			options.origin,
		);
		if (!internalController.signal.aborted) {
			internalController.abort("radio_dj_abort");
		}
	};

	if (options.signal?.aborted) {
		triggerAbort();
		await abortRequestPromise;
		return {
			requestId,
			text: "",
			aborted: true,
			elapsedMs: Date.now() - startedAt,
		};
	}

	const onExternalAbort = () => {
		triggerAbort();
	};
	options.signal?.addEventListener("abort", onExternalAbort, { once: true });

	const messages: Array<{ role: string; content: string }> = [];
	if (options.personaSystemPrompt.trim().length > 0) {
		messages.push({ role: "system", content: options.personaSystemPrompt });
	}
	messages.push({ role: "user", content: options.userPrompt });

	let text = "";

	try {
		let res: Response;
		try {
			res = await fetchFn(`${baseUrl}/v1/chat/stream`, {
				method: "POST",
				headers: buildHeaders(
					{
						Authorization: `Bearer ${options.token}`,
						"Content-Type": "application/json",
						Accept: "text/event-stream",
					},
					options.origin,
				),
				body: JSON.stringify({
					requestId,
					adapter: "local-openai",
					endpoint: options.endpoint,
					model: options.model,
					messages,
				}),
				signal: internalController.signal,
			});
		} catch (err) {
			if (aborted) {
				await abortRequestPromise;
				return {
					requestId,
					text,
					aborted: true,
					elapsedMs: Date.now() - startedAt,
				};
			}
			throw new RadioBridgeUnavailableError(
				`Local naia-bridge unreachable at ${baseUrl} (cloud fallback disabled)`,
				{ code: "local_bridge_unavailable", cause: err },
			);
		}

		if (!res.ok) {
			const errBody = (await res.json().catch(() => ({}))) as Record<string, unknown>;
			const errCode = typeof errBody.error === "string" ? errBody.error : `http_${res.status}`;
			const errMsg =
				typeof errBody.message === "string"
					? errBody.message
					: `Bridge stream failed with HTTP ${res.status}`;
			if (errCode === "local_bridge_unavailable" || res.status >= 502) {
				throw new RadioBridgeUnavailableError(errMsg, { code: errCode });
			}
			throw new Error(`Radio bridge stream error (${errCode}): ${errMsg}`);
		}

		if (!res.body) {
			throw new RadioBridgeUnavailableError("Bridge stream response body is empty", {
				code: "local_bridge_unavailable",
			});
		}

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let doneReceived = false;

		const handleFrame = (frame: string): void => {
			const parsed = parseSseFrame(frame);
			if (!parsed) return;

			let json: Record<string, unknown> = {};
			try {
				const raw: unknown = JSON.parse(parsed.data);
				if (raw && typeof raw === "object" && !Array.isArray(raw)) {
					json = raw as Record<string, unknown>;
				}
			} catch {
				// Ignore malformed JSON payloads on non-critical frames
			}

			if (parsed.event === "delta") {
				const deltaText = typeof json.text === "string" ? json.text : "";
				if (deltaText.length > 0) {
					text += deltaText;
					options.onDelta?.(deltaText);
				}
			} else if (parsed.event === "done") {
				doneReceived = true;
			} else if (parsed.event === "error") {
				const code = typeof json.code === "string" ? json.code : "bridge_error";
				const message =
					typeof json.message === "string" ? json.message : "Unknown bridge stream error";
				if (aborted && code === "aborted") {
					doneReceived = true;
					return;
				}
				if (code === "local_bridge_unavailable") {
					throw new RadioBridgeUnavailableError(message, { code });
				}
				throw new Error(`Radio bridge SSE error (${code}): ${message}`);
			}
		};

		try {
			while (!doneReceived) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });

				let boundaryMatch = /\r?\n\r?\n/.exec(buffer);
				while (boundaryMatch) {
					const frame = buffer.slice(0, boundaryMatch.index);
					buffer = buffer.slice(boundaryMatch.index + boundaryMatch[0].length);
					handleFrame(frame);
					if (doneReceived || aborted) break;
					boundaryMatch = /\r?\n\r?\n/.exec(buffer);
				}
				if (aborted) break;
			}

			if (!doneReceived && !aborted) {
				buffer += decoder.decode();
				if (buffer.trim().length > 0) {
					handleFrame(buffer);
				}
			}
		} catch (err) {
			if (aborted) {
				await abortRequestPromise;
				return {
					requestId,
					text,
					aborted: true,
					elapsedMs: Date.now() - startedAt,
				};
			}
			if (err instanceof RadioBridgeUnavailableError) {
				throw err;
			}
			if (err instanceof Error && err.message.startsWith("Radio bridge SSE error")) {
				throw err;
			}
			throw new RadioBridgeUnavailableError(
				`Local naia-bridge stream interrupted (cloud fallback disabled)`,
				{ code: "local_bridge_unavailable", cause: err },
			);
		} finally {
			reader.releaseLock();
		}

		if (aborted) {
			await abortRequestPromise;
		}

		return {
			requestId,
			text,
			aborted,
			elapsedMs: Date.now() - startedAt,
		};
	} finally {
		options.signal?.removeEventListener("abort", onExternalAbort);
	}
}

function sanitizeObsText(input: string): string {
	// Replace line breaks/tabs with spaces, strip all remaining ASCII/C1 control chars
	const withoutControl = input
		.replace(/[\r\n\t]+/g, " ")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
		.trim();

	return withoutControl
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

export function buildObsBroadcastCue(
	options: BuildObsBroadcastCueOptions,
): ObsBroadcastCue {
	if (!ALLOWED_OBS_SCENES.has(options.scene)) {
		throw new Error(
			`Invalid OBS broadcast scene "${String(options.scene)}": expected opening | talk | music`,
		);
	}

	const elapsedMs =
		Number.isFinite(options.elapsedMs) && options.elapsedMs >= 0
			? Math.round(options.elapsedMs)
			: 0;

	return {
		scene: options.scene,
		speaker: sanitizeObsText(options.speaker),
		text: sanitizeObsText(options.text),
		model: sanitizeObsText(options.model),
		elapsedMs,
		timestamp: new Date().toISOString(),
	};
}
