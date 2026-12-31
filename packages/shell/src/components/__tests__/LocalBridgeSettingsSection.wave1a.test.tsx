// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearLocalBridgeToken,
	loadLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../lib/web-runtime/local-bridge-client";
import { LocalBridgeSettingsSection } from "../LocalBridgeSettingsSection";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("LocalBridgeSettingsSection Wave 1A UX (#2,#4,#5)", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("#2: shows non-contradictory reachable copy and highlights pairing input when health ok but unpaired", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).endsWith("/health")) {
				return jsonResponse({
					ok: true,
					version: "2.0.0",
					adapters: [{ id: "agy", available: true }],
				});
			}
			return jsonResponse({}, 404);
		});

		render(
			<LocalBridgeSettingsSection
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);
		fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));

		await waitFor(() => {
			const statusText =
				screen.getByTestId("local-bridge-health-status").textContent ?? "";
			expect(statusText).toMatch(/reachable|감지됨/i);
			expect(statusText).not.toMatch(/^Connected\b|^연결됨\b/);
		});

		const pairInput = screen.getByTestId("local-bridge-pair-code");
		expect(
			pairInput.closest("[data-highlight-pairing]")?.getAttribute(
				"data-highlight-pairing",
			),
		).toBe("true");
	});

	it("#4 & #5: renders concrete default model label, reasoning effort selector, and pushes Master brain routing on change", async () => {
		setLocalBridgeToken("tok-ui-test", true);
		const pushedPatches: Array<Record<string, unknown>> = [];

		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.endsWith("/health")) {
					return jsonResponse({
						ok: true,
						version: "2.0.0",
						adapters: [
							{
								id: "codex",
								available: true,
								defaultModel: "gpt-6.2-sol",
								models: ["gpt-6.2-sol", "gpt-6.2-astra"],
								supportedEfforts: ["low", "medium", "high", "xhigh"],
							},
						],
					});
				}
				if (url.endsWith("/v1/adapters")) {
					return jsonResponse({
						adapters: [
							{
								id: "codex",
								available: true,
								defaultModel: "gpt-6.2-sol",
								models: ["gpt-6.2-sol", "gpt-6.2-astra"],
								supportedEfforts: ["low", "medium", "high", "xhigh"],
							},
							{
								id: "agy",
								available: true,
								defaultModel: "gemini-4-neon-high",
								models: ["gemini-4-neon-high"],
								supportedEfforts: ["low", "medium", "high", "xhigh"],
							},
						],
					});
				}
				if (url.includes("/v1/models")) {
					return jsonResponse({ models: [] });
				}
				if (url.includes("/v1/master-state/snapshot")) {
					return jsonResponse({
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: "default",
						masterEpoch: 0,
						stateRev: pushedPatches.length,
						unchanged: false,
						data: { settings: {} },
						updatedAt: new Date().toISOString(),
					});
				}
				if (url.includes("/v1/master-state/patch")) {
					const parsed = JSON.parse(String(init?.body ?? "{}")) as {
						payload: Record<string, unknown>;
					};
					pushedPatches.push(parsed.payload);
					return jsonResponse({
						ok: true,
						stateRev: pushedPatches.length,
						domainRev: pushedPatches.length,
						masterEpoch: 0,
						domain: "settings",
						updatedAt: new Date().toISOString(),
					});
				}
				return jsonResponse({}, 404);
			},
		);

		render(
			<LocalBridgeSettingsSection
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		await waitFor(() => {
			const adapterSelect = screen.getByTestId(
				"local-bridge-adapter",
			) as HTMLSelectElement;
			expect(adapterSelect.options.length).toBeGreaterThanOrEqual(2);
		});

		fireEvent.change(screen.getByTestId("local-bridge-adapter"), {
			target: { value: "codex" },
		});

		await waitFor(() => {
			const modelSelect = screen.getByTestId(
				"local-bridge-model",
			) as HTMLSelectElement;
			expect(modelSelect.options[0]?.textContent).toContain("gpt-6.2-sol");
		});

		const effortSelect = screen.getByTestId(
			"local-bridge-reasoning-effort",
		) as HTMLSelectElement;
		expect(effortSelect).toBeTruthy();
		fireEvent.change(effortSelect, { target: { value: "xhigh" } });

		expect(loadLocalBridgeConfig().adapter).toBe("codex");
		expect(loadLocalBridgeConfig().reasoningEffort).toBe("xhigh");

		await waitFor(() => {
			expect(
				pushedPatches.some(
					(p) =>
						p.bridgeAdapter === "codex" && p.bridgeReasoningEffort === "xhigh",
				),
			).toBe(true);
		});
	});
});
