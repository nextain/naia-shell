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
		expect(fetchMock).toHaveBeenCalledWith(
			`${LAB_GATEWAY_URL}/health`,
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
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
