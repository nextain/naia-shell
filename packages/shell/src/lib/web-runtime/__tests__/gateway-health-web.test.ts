import { afterEach, describe, expect, it, vi } from "vitest";
import { LAB_GATEWAY_URL } from "../../config";
import { COMMAND_TABLE } from "../command-table";
import { routeCommand } from "../router";

describe("web gateway_health command (Fix 6)", () => {
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.restoreAllMocks();
	});

	it("classifies gateway_health as web in COMMAND_TABLE", () => {
		expect(COMMAND_TABLE.gateway_health).toBe("web");
	});

	it("returns true when LAB_GATEWAY_URL/health responds 200 OK", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(new Response("ok", { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const healthy = await routeCommand("gateway_health");
		expect(healthy).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			`${LAB_GATEWAY_URL}/health`,
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
	});

	it("falls back to /v1/models when /health returns 404 (DEV Azure Front Door)", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
			.mockResolvedValueOnce(new Response('{"data":[]}', { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const healthy = await routeCommand("gateway_health");
		expect(healthy).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock).toHaveBeenNthCalledWith(
			1,
			`${LAB_GATEWAY_URL}/health`,
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			`${LAB_GATEWAY_URL}/v1/models`,
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
	});

	it("falls back to /v1/models when /health throws a network/CORS error", async () => {
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("Failed to fetch"))
			.mockResolvedValueOnce(new Response('{"data":[]}', { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		expect(await routeCommand("gateway_health")).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("returns false when both /health and /v1/models fail", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
			.mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		expect(await routeCommand("gateway_health")).toBe(false);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("returns false on non-2xx response", async () => {
		globalThis.fetch = vi
			.fn()
			.mockResolvedValue(new Response("down", { status: 503 })) as unknown as typeof fetch;

		expect(await routeCommand("gateway_health")).toBe(false);
	});

	it("returns false when fetch throws (network error or timeout)", async () => {
		globalThis.fetch = vi
			.fn()
			.mockRejectedValue(new Error("network down")) as unknown as typeof fetch;

		expect(await routeCommand("gateway_health")).toBe(false);
	});
});
