import { webGatewayBaseUrl } from "../../../web-worker/gateway-url";
import { isWebMode } from "./web-assets";
import { recoverWebAuthOn401 } from "./web-auth";

export const VIVARI_GATEWAY_REQUEST_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ResponsesRelayOptions {
	token: string;
	gateway: string;
	fetchGateway?: typeof fetch;
	onRequest: (requestId: string) => void;
	onUnauthorized?: () => void;
}

/** One host-owned gateway session per guest app server. */
export function createVivariCodexResponsesRelay({
	token,
	gateway,
	fetchGateway = fetch,
	onRequest,
	onUnauthorized,
}: ResponsesRelayOptions) {
	const endpoint = new URL(`${webGatewayBaseUrl(gateway)}/responses`);
	if (
		!["http:", "https:"].includes(endpoint.protocol) ||
		endpoint.username || endpoint.password || endpoint.search || endpoint.hash
	) {
		throw new Error("vivari_codex_gateway_invalid");
	}
	const lifetime = new AbortController();
	let credential = token;

	function revoke() {
		credential = "";
		lifetime.abort();
	}

	return {
		revoke,
		async post(input: unknown, signal?: AbortSignal): Promise<Response> {
			lifetime.signal.throwIfAborted();
			signal?.throwIfAborted();
			if (!input || typeof input !== "object" || Array.isArray(input)) {
				throw new Error("vivari_codex_responses_invalid");
			}
			const requestId = crypto.randomUUID();
			const body = { ...input, store: false, gateway_request_id: requestId };
			// Gateway retry state belongs to the host.
			if ("gateway_attempt" in body) delete body.gateway_attempt;
			// A dropped stream may still be billed. Keep the ID once dispatched.
			onRequest(requestId);
			const response = await fetchGateway(endpoint.href, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-AnyLLM-Key": `Bearer ${credential}`,
					Accept: "text/event-stream",
				},
				body: JSON.stringify(body),
				credentials: "omit",
				redirect: "error",
				signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
			});
			if (!response.ok) {
				void response.body?.cancel().catch(() => undefined);
				if (response.status === 401) {
					revoke();
					onUnauthorized?.();
					if (isWebMode()) {
						void recoverWebAuthOn401();
					}
				}
				return new Response("Codex gateway request failed", { status: response.status });
			}
			const returnedId = response.headers.get("x-gateway-request-id");
			if (returnedId && returnedId !== requestId) {
				void response.body?.cancel().catch(() => undefined);
				throw new Error("vivari_codex_gateway_request_mismatch");
			}
			return response;
		},
	};
}

interface GuestResponsesFrame {
	method?: string;
	id?: number | string | null;
	params?: Record<string, unknown>;
}

interface ResponsesDispatchOptions {
	post: (body: unknown, signal: AbortSignal) => Promise<Response>;
	send: (frame: { method: string; params: Record<string, unknown> }) => Promise<void>;
}

/** Forward Responses streams over the existing private guest stdio. */
export function dispatchVivariCodexResponses({ post, send }: ResponsesDispatchOptions) {
	const requests = new Map<string, AbortController>();
	return async (frame: GuestResponsesFrame): Promise<boolean> => {
		if (
			frame.id !== undefined ||
			(frame.method !== "guest/responses" && frame.method !== "guest/responsesAbort")
		) return false;
		const { id, body } = frame.params ?? {};
		if (typeof id !== "string" || !/^responses-[1-9][0-9]{0,8}$/.test(id)) return true;
		if (frame.method === "guest/responsesAbort") {
			requests.get(id)?.abort();
			return true;
		}
		if (requests.has(id)) return true;
		if (requests.size >= 4) {
			await send({ method: "guest/responsesError", params: { id } });
			return true;
		}
		const controller = new AbortController();
		requests.set(id, controller);
		const reply = async (method: string, params: Record<string, unknown> = {}) => {
			if (!controller.signal.aborted) await send({ method, params: { id, ...params } });
		};
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		try {
			const response = await post(body, controller.signal);
			reader = response.body?.getReader();
			await reply("guest/responsesStart", {
				status: response.status,
				contentType: response.headers.get("content-type") ?? "",
			});
			if (reader) {
				const decoder = new TextDecoder();
				for (;;) {
					const { done, value } = await reader.read();
					const text = decoder.decode(value, { stream: !done });
					if (text) await reply("guest/responsesChunk", { text });
					if (done || controller.signal.aborted) break;
				}
			}
			await reply("guest/responsesEnd");
		} catch {
			await reply("guest/responsesError");
		} finally {
			requests.delete(id);
			await reader?.cancel().catch(() => undefined);
			reader?.releaseLock();
		}
		return true;
	};
}
