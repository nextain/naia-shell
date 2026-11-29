import { expect, it, vi } from "vitest";
import {
	createVivariCodexResponsesRelay,
	dispatchVivariCodexResponses,
} from "../vivari-codex-responses";

const gateway = "https://gateway.example.test/";
const token = "sample-student-credential";

it("uses the host login and an independent public ID for each Responses round", async () => {
	const fetchGateway = vi.fn<typeof fetch>(async () => new Response(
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
	expect(onRequest).toHaveBeenCalledTimes(1);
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
	expect(onRequest).toHaveBeenCalledTimes(1);
	expect(onRequest).not.toHaveBeenCalledWith("a8c2c6cd-775c-42ab-bcba-40a6accb4ef1");
});

it("retains the public receipt ID when the stream cannot reach the client", async () => {
	const fetchGateway = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("network lost"));
	const onRequest = vi.fn();
	const relay = createVivariCodexResponsesRelay({ token, gateway, fetchGateway, onRequest });
	await expect(relay.post({ stream: true })).rejects.toThrow("network lost");
	const body = JSON.parse(String(fetchGateway.mock.calls[0]?.[1]?.body));
	expect(onRequest).toHaveBeenCalledExactlyOnceWith(body.gateway_request_id);
});

it("reuses the worker's versioned Naia gateway base URL", async () => {
	const fetchGateway = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok"));
	const relay = createVivariCodexResponsesRelay({
		token,
		gateway: "https://gateway.example.test/proxy/v1/",
		fetchGateway,
		onRequest: vi.fn(),
	});
	await relay.post({ stream: true });
	expect(fetchGateway.mock.calls[0]?.[0]).toBe("https://gateway.example.test/proxy/v1/responses");
});

it("streams a UTF-8 gateway response over the private guest's correlated stdout RPC", async () => {
	const frames: unknown[] = [];
	const payload = 'data: {"text":"안내"}\n\n';
	const bytes = new TextEncoder().encode(payload);
	const response = new Response(new ReadableStream({
		start(controller) {
			controller.enqueue(bytes.slice(0, 12));
			controller.enqueue(bytes.slice(12));
			controller.close();
		},
	}), { status: 200, headers: { "content-type": "text/event-stream" } });
	const relay = { post: vi.fn(async () => response) };
	const dispatch = dispatchVivariCodexResponses({
		post: relay.post,
		send: async (frame) => { frames.push(frame); },
	});
	expect(await dispatch({ method: "item/completed" })).toBe(false);
	expect(await dispatch({
		method: "guest/responses",
		params: { id: "responses-1", body: { stream: true } },
	})).toBe(true);
	expect(relay.post).toHaveBeenCalledTimes(1);
	expect(frames[0]).toEqual({
		method: "guest/responsesStart",
		params: { id: "responses-1", status: 200, contentType: "text/event-stream" },
	});
	const chunks = frames.slice(1, -1) as { method: string; params: { id: string; text: string } }[];
	expect(chunks.every(({ method, params }) =>
		method === "guest/responsesChunk" && params.id === "responses-1")).toBe(true);
	expect(chunks.map(({ params }) => params.text).join("")).toBe(payload);
	expect(frames.at(-1)).toEqual({
		method: "guest/responsesEnd", params: { id: "responses-1" },
	});
});

it("rejects Responses RPC frames with invalid or duplicate guest IDs", async () => {
	const post = vi.fn((_body: unknown, signal: AbortSignal) => new Promise<Response>((_resolve, reject) =>
		signal.addEventListener("abort", () => reject(signal.reason)),
	));
	const send = vi.fn(async () => {});
	const dispatch = dispatchVivariCodexResponses({ post, send });
	expect(await dispatch({
		method: "guest/responses", params: { id: "sample-student-credential", body: {} },
	})).toBe(true);
	const params = { id: "responses-1", body: {} };
	const active = dispatch({ method: "guest/responses", params });
	expect(await dispatch({ method: "guest/responses", params })).toBe(true);
	expect(await dispatch({ method: "guest/responsesAbort", params: { id: params.id } })).toBe(true);
	expect(await active).toBe(true);
	expect(post).toHaveBeenCalledTimes(1);
	expect(send).not.toHaveBeenCalled();
});

it("triggers 1-shot portal auth recovery when gateway returns 401 in web mode", async () => {
	const { setWebAssetsModeForTests } = await import("../web-assets");
	const webAuth = await import("../web-auth");
	setWebAssetsModeForTests(true);
	webAuth.resetPortalSyncGuardForTests();
	const fetchPortal = vi.fn<typeof fetch>(async () =>
		new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
	);
	vi.stubGlobal("fetch", fetchPortal);
	try {
		const fetchGateway = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response("Unauthorized", { status: 401 }));
		const relay = createVivariCodexResponsesRelay({
			token,
			gateway,
			fetchGateway,
			onRequest: vi.fn(),
			onUnauthorized: vi.fn(),
		});
		const response = await relay.post({ stream: true });
		expect(response.status).toBe(401);
		await Promise.resolve();
		expect(fetchPortal).toHaveBeenCalledWith("/api/gateway/web-key", {
			method: "POST",
			credentials: "same-origin",
		});
		expect(fetchPortal).toHaveBeenCalledTimes(1);
	} finally {
		vi.unstubAllGlobals();
		setWebAssetsModeForTests(null);
		webAuth.resetPortalSyncGuardForTests();
	}
});
