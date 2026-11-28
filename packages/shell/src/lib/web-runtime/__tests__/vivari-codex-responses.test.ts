import { expect, it, vi } from "vitest";
import { createVivariCodexResponsesRelay } from "../vivari-codex-responses";

const gateway = "https://gateway.example.test/";
const token = "sample-student-credential";

it("uses the host login and an independent public ID for each Responses round", async () => {
	const fetchGateway = vi.fn<typeof fetch>().mockResolvedValue(new Response(
		"data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } },
	));
	const onRequest = vi.fn();
	const relay = createVivariCodexResponsesRelay({ token, gateway, fetchGateway, onRequest });
	const ids: string[] = [];
	for (let index = 0; index < 2; index++) {
		const response = await relay.post({
			model: "codex-model",
			input: [{ role: "user", content: "synthetic prompt" }],
			gateway_request_id: "guest-supplied",
			gateway_attempt: 42,
			store: true,
			stream: true,
		});
		expect(await response.text()).toBe("data: [DONE]\n\n");
		const [url, init] = fetchGateway.mock.calls[index]!;
		expect(url).toBe("https://gateway.example.test/v1/responses");
		expect(new Headers(init?.headers).get("X-AnyLLM-Key")).toBe(`Bearer ${token}`);
		expect(new Headers(init?.headers).get("Authorization")).toBeNull();
		expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" });
		const body = JSON.parse(String(init?.body));
		expect(body).toMatchObject({ model: "codex-model", stream: true, store: false });
		expect("gateway_attempt" in body).toBe(false);
		expect(body.gateway_request_id).toMatch(/^[0-9a-f-]{36}$/);
		expect(body.gateway_request_id).not.toBe("guest-supplied");
		ids.push(body.gateway_request_id);
	}
	expect(new Set(ids).size).toBe(2);
	expect(onRequest.mock.calls).toEqual(ids.map((id) => [id]));
});

it("aborts the previous account's fetch on revocation and rejects new calls", async () => {
	const fetchGateway = vi.fn<typeof fetch>((_url, options) =>
		new Promise((_resolve, reject) => {
			options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
		}),
	);
	const relay = createVivariCodexResponsesRelay({ token, gateway, fetchGateway, onRequest: vi.fn() });
	const request = relay.post({ stream: true });
	const rejected = expect(request).rejects.toThrow();
	relay.revoke();
	await rejected;
	await expect(relay.post({ stream: true })).rejects.toThrow();
	expect(fetchGateway).toHaveBeenCalledTimes(1);
	expect(fetchGateway.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});

it("invalidates the host session on a 401 and forwards only a generic error", async () => {
	const fetchGateway = vi.fn<typeof fetch>().mockResolvedValue(new Response(token, { status: 401 }));
	const onUnauthorized = vi.fn();
	const onRequest = vi.fn();
	const relay = createVivariCodexResponsesRelay({ token, gateway, fetchGateway, onRequest, onUnauthorized });
	const response = await relay.post({ stream: true });
	expect(response.status).toBe(401);
	expect(await response.text()).not.toContain(token);
	expect(onUnauthorized).toHaveBeenCalledTimes(1);
	expect(onRequest).not.toHaveBeenCalled();
	await expect(relay.post({ stream: true })).rejects.toThrow();
	expect(fetchGateway).toHaveBeenCalledTimes(1);
});

it("rejects a gateway receipt that names a different request", async () => {
	const fetchGateway = vi.fn<typeof fetch>().mockResolvedValue(new Response("untrusted response", {
		headers: { "x-gateway-request-id": "a8c2c6cd-775c-42ab-bcba-40a6accb4ef1" },
	}));
	const onRequest = vi.fn();
	const relay = createVivariCodexResponsesRelay({ token, gateway, fetchGateway, onRequest });
	await expect(relay.post({ stream: true })).rejects.toThrow("vivari_codex_gateway_request_mismatch");
	expect(onRequest).not.toHaveBeenCalled();
});
