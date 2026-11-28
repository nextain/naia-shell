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
	const endpoint = new URL(gateway);
	if (
		!["http:", "https:"].includes(endpoint.protocol) ||
		endpoint.username || endpoint.password || endpoint.search || endpoint.hash
	) {
		throw new Error("vivari_codex_gateway_invalid");
	}
	endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/v1/responses`;
	const lifetime = new AbortController();
	let credential = token;

	function revoke() {
		credential = "";
		lifetime.abort();
	}

	return {
		revoke,
		async post(input: unknown): Promise<Response> {
			lifetime.signal.throwIfAborted();
			if (!input || typeof input !== "object" || Array.isArray(input)) {
				throw new Error("vivari_codex_responses_invalid");
			}
			const requestId = crypto.randomUUID();
			const body = { ...input, store: false, gateway_request_id: requestId };
			// Gateway retry state belongs to the host.
			if ("gateway_attempt" in body) delete body.gateway_attempt;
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
				signal: lifetime.signal,
			});
			if (!response.ok) {
				void response.body?.cancel().catch(() => undefined);
				if (response.status === 401) {
					revoke();
					onUnauthorized?.();
				}
				return new Response("Codex gateway request failed", { status: response.status });
			}
			const returnedId = response.headers.get("x-gateway-request-id");
			if (returnedId && returnedId !== requestId) {
				void response.body?.cancel().catch(() => undefined);
				throw new Error("vivari_codex_gateway_request_mismatch");
			}
			// The gateway also accepts the caller-assigned UUID as its receipt key
			// when CORS hides the response header.
			onRequest(requestId);
			return response;
		},
	};
}
