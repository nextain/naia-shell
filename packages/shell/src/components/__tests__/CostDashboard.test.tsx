import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../lib/types";
import { listen } from "@tauri-apps/api/event";

const mockOpenUrl = vi.fn().mockResolvedValue(undefined);
const tauriEventMocks = vi.hoisted(() => ({
	listeners: new Map<string, Set<(event: unknown) => void>>(),
}));

function emitTauriEvent(eventName: string, payload: unknown) {
	for (const listener of tauriEventMocks.listeners.get(eventName) ?? []) {
		listener({ payload });
	}
}
vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async (cmd: string) =>
		cmd === "get_distribution_channel" ? "standard" : undefined,
	),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: (...args: unknown[]) => mockOpenUrl(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn((event: string, callback: (event: unknown) => void) => {
		const listeners = tauriEventMocks.listeners.get(event) ?? new Set();
		listeners.add(callback);
		tauriEventMocks.listeners.set(event, listeners);
		return Promise.resolve(() => listeners.delete(callback));
	}),
}));

vi.mock("../../lib/config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../lib/config")>();
	return {
		...actual,
		LAB_GATEWAY_URL: "https://example.test",
		getNaiaKeySecure: vi.fn().mockResolvedValue(null),
		hasNaiaKeySecure: vi.fn().mockResolvedValue(false),
		NAIA_WEB_BASE_URL: "https://naia.land",
	};
});

import { getNaiaKeySecure, hasNaiaKeySecure } from "../../lib/config";
import { clearCachedLabCredits } from "../../lib/lab-balance";
import { CostDashboard, groupCosts } from "../CostDashboard";

describe("CostDashboard", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		tauriEventMocks.listeners.clear();
		// The balance cache is module-level state shared across every test in
		// this file; a test that primes it (a successful fetch) would otherwise
		// leak a fresh value into the next test and skip its own fetch (#402).
		clearCachedLabCredits();
		vi.mocked(getNaiaKeySecure).mockResolvedValue(undefined);
		vi.mocked(hasNaiaKeySecure).mockResolvedValue(false);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: () => Promise.resolve({ balance: 1_250_000 }),
			}),
		);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	const messagesWithCost: ChatMessage[] = [
		{
			id: "m1",
			role: "assistant",
			content: "Hi",
			timestamp: 1000,
			cost: {
				inputTokens: 100,
				outputTokens: 50,
				cost: 0.001,
				provider: "gemini",
				model: "gemini-2.5-flash",
			},
		},
		{
			id: "m2",
			role: "assistant",
			content: "Hello",
			timestamp: 2000,
			cost: {
				inputTokens: 200,
				outputTokens: 100,
				cost: 0.002,
				provider: "gemini",
				model: "gemini-2.5-flash",
			},
		},
		{
			id: "m3",
			role: "assistant",
			content: "Test",
			timestamp: 3000,
			cost: {
				inputTokens: 500,
				outputTokens: 200,
				cost: 0.01,
				provider: "xai",
				model: "grok-3-mini",
			},
		},
	];

	it("shows empty state when no cost data", () => {
		render(<CostDashboard messages={[]} />);
		expect(screen.getByText(/비용 데이터|No cost/)).toBeDefined();
	});

	it("groups costs by provider+model", () => {
		const groups = groupCosts(messagesWithCost);
		expect(groups).toHaveLength(2);
		const gemini = groups.find((g) => g.provider === "gemini");
		expect(gemini).toBeDefined();
		expect(gemini?.count).toBe(2);
		expect(gemini?.inputTokens).toBe(300);
		expect(gemini?.outputTokens).toBe(150);
		expect(gemini?.cost).toBeCloseTo(0.003);
	});

	it("renders table with correct totals", () => {
		const { container } = render(<CostDashboard messages={messagesWithCost} />);
		const table = container.querySelector(".cost-table");
		expect(table).not.toBeNull();
		// Check that totals row exists
		const tfoot = container.querySelector("tfoot");
		expect(tfoot).not.toBeNull();
	});

	it("skips messages without cost", () => {
		const noCost: ChatMessage[] = [
			{ id: "m1", role: "user", content: "Hi", timestamp: 1000 },
		];
		const groups = groupCosts(noCost);
		expect(groups).toHaveLength(0);
	});

	it("shows a re-login state instead of a balance error when the key returns 401 (#402)", async () => {
		vi.mocked(getNaiaKeySecure).mockResolvedValue("gw-stale-key");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 401,
				json: () => Promise.resolve({}),
			}),
		);

		render(<CostDashboard messages={[]} />);
		// The mount-time `hasNaiaKeySecure()` check and this event both call
		// `setShowLabBalance`; without waiting for the former to settle first,
		// it can resolve after the event and clobber `true` back to `false`.
		await waitFor(() => {
			expect(hasNaiaKeySecure).toHaveBeenCalled();
		});
		window.dispatchEvent(new CustomEvent("naia_auth_ready"));

		await waitFor(() => {
			expect(screen.getByTestId("lab-balance-expired")).toBeDefined();
		});
		expect(
			screen.queryByText(/잔액 조회 실패|Failed to load balance/),
		).toBeNull();
	});

	it("flips to a re-login state when a chat completion reports the key as unauthorized (#402)", async () => {
		// A 401 on a chat completion never reaches this component's own balance
		// fetch — ChatArea detects it from the agent's error chunk and
		// broadcasts `markNaiaKeyUnauthorized()` (lib/lab-balance.ts) instead.
		vi.mocked(getNaiaKeySecure).mockResolvedValue("gw-good-key");
		vi.mocked(hasNaiaKeySecure).mockResolvedValue(true);

		render(<CostDashboard messages={[]} />);
		await screen.findByText(/12\.50/);

		const { markNaiaKeyUnauthorized } = await import("../../lib/lab-balance");
		act(() => {
			markNaiaKeyUnauthorized();
		});

		await waitFor(() => {
			expect(screen.getByTestId("lab-balance-expired")).toBeDefined();
		});
	});

	it("fetches Lab balance when startup auth restore is announced", async () => {
		vi.mocked(getNaiaKeySecure).mockResolvedValue("gw-startup-key");

		render(<CostDashboard messages={[]} />);
		await waitFor(() => {
			expect(hasNaiaKeySecure).toHaveBeenCalled();
		});
		window.dispatchEvent(new CustomEvent("naia_auth_ready"));

		await waitFor(() => {
			const [url, init] = vi.mocked(fetch).mock.calls.at(-1) ?? [];
			expect(url).toBe("https://example.test/v1/profile/balance");
			expect(init).toMatchObject({
				headers: { "X-AnyLLM-Key": "Bearer gw-startup-key" },
			});
			expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
		});
		await waitFor(() => {
			expect(screen.getByText(/12\.50/)).toBeDefined();
		});
	});

	it("waits for naia_auth_ready before fetching after naia_auth_complete", async () => {
		vi.mocked(getNaiaKeySecure).mockResolvedValue("gw-new-key");
		vi.mocked(hasNaiaKeySecure).mockResolvedValue(false);

		render(<CostDashboard messages={[]} />);
		await waitFor(() => expect(hasNaiaKeySecure).toHaveBeenCalled());

		emitTauriEvent("naia_auth_complete", {
			naiaKey: "new-auth-key",
			naiaUserId: "new-user",
		});
		await act(async () => {
			await Promise.resolve();
		});
		expect(listen).not.toHaveBeenCalledWith(
			"naia_auth_complete",
			expect.any(Function),
		);
		expect(fetch).not.toHaveBeenCalled();
		expect(screen.queryByTestId("lab-balance-expired")).toBeNull();

		window.dispatchEvent(new CustomEvent("naia_auth_ready"));
		await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(screen.getByText(/12\.50/)).toBeDefined());
	});

	it("formats Lab balance >= 1000 with K and title attribute", async () => {
		vi.mocked(getNaiaKeySecure).mockResolvedValue("gw-k-key");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: () => Promise.resolve({ balance: 255_000_000 }),
			}),
		);

		render(<CostDashboard messages={[]} />);
		await waitFor(() => {
			expect(hasNaiaKeySecure).toHaveBeenCalled();
		});
		window.dispatchEvent(new CustomEvent("naia_auth_ready"));

		await waitFor(() => {
			const el = screen.getByText(/2\.55K/);
			expect(el).toBeDefined();
			expect(el.getAttribute("title")).toContain("2,550.00");
		});
	});
	it("shows Naia-account usage in credits and own-key usage as a dollar provider estimate (#727)", async () => {
		const mixed: ChatMessage[] = [
			{
				id: "n1",
				role: "assistant",
				content: "a",
				timestamp: 1,
				cost: {
					inputTokens: 10,
					outputTokens: 10,
					cost: 0.0123,
					provider: "nextain",
					model: "gpt-5.6-luna",
				},
			},
			{
				id: "g1",
				role: "assistant",
				content: "b",
				timestamp: 2,
				cost: {
					inputTokens: 10,
					outputTokens: 10,
					cost: 0.002,
					provider: "gemini",
					model: "gemini-2.5-flash",
				},
			},
		];
		render(<CostDashboard messages={mixed} />);
		expect(screen.getAllByText("≈ 12.3 credits").length).toBeGreaterThan(0);
		expect(screen.queryByText(/\$0\.0123/)).toBeNull();
		expect(
			screen.getAllByText("$0.0020 (provider price est.)").length,
		).toBeGreaterThan(0);
		expect(
			screen.getByText("≈ 12.3 credits + $0.0020 (provider price est.)"),
		).toBeDefined();
	});

	it("shows the charge button on the standard build and calls openUrl on click (#727)", async () => {
		vi.mocked(getNaiaKeySecure).mockResolvedValue("gw-good-key");
		vi.mocked(hasNaiaKeySecure).mockResolvedValue(true);
		render(<CostDashboard messages={[]} />);
		await screen.findByText(/12\.50/);
		const chargeBtn = await screen.findByText("Charge Credits");
		expect(chargeBtn).toBeDefined();

		mockOpenUrl.mockClear();
		fireEvent.click(chargeBtn);
		expect(mockOpenUrl).toHaveBeenCalledWith(expect.stringContaining("/billing"));
	});

	it("renders local WebLLM rows and totals as Free instead of $0.000000", () => {
		const localOnly: ChatMessage[] = [
			{
				id: "w1",
				role: "assistant",
				content: "local",
				timestamp: 1,
				cost: {
					inputTokens: 1200,
					outputTokens: 1046,
					cost: 0,
					provider: "webllm",
					model: "Qwen3-4B-q4f32_1-MLC",
				},
			},
		];
		render(<CostDashboard messages={localOnly} />);
		expect(screen.getAllByText("Free").length).toBeGreaterThanOrEqual(2);
		expect(screen.queryByText(/\$0\.000000/)).toBeNull();
	});

	it("auto-recovers on web-mode 401 via 1-shot portal sync and renders refreshed balance", async () => {
		const { setWebAssetsModeForTests } = await import(
			"../../lib/web-runtime/web-assets"
		);
		const webAuth = await import("../../lib/web-runtime/web-auth");
		setWebAssetsModeForTests(true);
		webAuth.resetPortalSyncGuardForTests();
		localStorage.setItem("naia-remote-key", "gw-stale-balance-key-0000");

		let activeKey = "gw-stale-balance-key-0000";
		vi.mocked(getNaiaKeySecure).mockImplementation(async () => activeKey);
		vi.mocked(hasNaiaKeySecure).mockResolvedValue(true);

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/gateway/web-key") {
				activeKey = "gw-recovered-balance-key-9999";
				return new Response(
					JSON.stringify({
						key: activeKey,
						userId: "usr-recovered-1",
						slug: "demo",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			const authHeader = new Headers(init?.headers).get("X-AnyLLM-Key");
			if (authHeader === "Bearer gw-stale-balance-key-0000") {
				return new Response("Unauthorized", { status: 401 });
			}
			return new Response(JSON.stringify({ balance: 2_500_000 }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		try {
			render(<CostDashboard messages={[]} />);
			await waitFor(() => {
				expect(screen.getByText(/25 Cr/)).toBeDefined();
			});
			expect(screen.queryByTestId("lab-balance-expired")).toBeNull();
			expect(
				fetchMock.mock.calls.filter(([u]) => String(u) === "/api/gateway/web-key"),
			).toHaveLength(1);
		} finally {
			setWebAssetsModeForTests(null);
			webAuth.resetPortalSyncGuardForTests();
			localStorage.clear();
		}
	});
});
