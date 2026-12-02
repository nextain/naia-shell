// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalBridgeSettingsSection } from "../LocalBridgeSettingsSection";
import {
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	clearLocalBridgeToken,
} from "../../lib/web-runtime/local-bridge-client";
import {
	getLocalBridgeAgent,
	getWebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../../lib/web-runtime/web-engine-select";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("LocalBridgeSettingsSection", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		setLocalBridgeAgent(null);
		setWebChatEngine("direct");
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("probes bridge health and displays available adapters", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			expect(String(input)).toBe("http://127.0.0.1:3940/health");
			return jsonResponse({
				ok: true,
				version: "0.1.0",
				adapters: [
					{ id: "agy", available: true },
					{ id: "claude", available: true },
					{ id: "codex", available: false },
				],
			});
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		const urlInput = screen.getByTestId("local-bridge-url") as HTMLInputElement;
		expect(urlInput.value).toBe("http://127.0.0.1:3940");

		// [L10] Browser support notice is visible
		expect(screen.getByTestId("local-bridge-browser-notice").textContent).toMatch(
			/Chromium|Firefox/i,
		);

		fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-health-status").textContent).toMatch(
				/connected|연결/i,
			);
		});
		const adapterList = screen.getByTestId("local-bridge-adapters-list");
		expect(adapterList.textContent).toContain("agy");
		expect(adapterList.textContent).toContain("claude");
	});

	it("pairs with 6-digit code and stores token in sessionStorage by default (not localStorage) [H3]", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			expect(String(input)).toBe("http://127.0.0.1:3940/v1/pair/exchange");
			expect(init?.method).toBe("POST");
			return jsonResponse({
				token: "session-secret-token-123",
				tokenId: "tok-1",
				expiresAt: Date.now() + 86_400_000,
			});
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		// Default persistToken checkbox must be unchecked [H3]
		const persistCheckbox = screen.getByTestId(
			"local-bridge-persist-token",
		) as HTMLInputElement;
		expect(persistCheckbox.checked).toBe(false);

		fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
			target: { value: "654321" },
		});
		fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

		await waitFor(() => {
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"session-secret-token-123",
			);
		});
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
	});

	it("shows conditional fields for local-openai and ssh adapters", () => {
		render(<LocalBridgeSettingsSection />);
		const adapterSelect = screen.getByTestId("local-bridge-adapter");

		fireEvent.change(adapterSelect, { target: { value: "local-openai" } });
		expect(screen.getByTestId("local-bridge-endpoint")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-model")).toBeTruthy();

		fireEvent.change(adapterSelect, { target: { value: "ssh" } });
		expect(screen.getByTestId("local-bridge-ssh-target")).toBeTruthy();
	});

	it("activates local-bridge engine and reverts to direct on revoke/disconnect", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange")) {
				return jsonResponse({ token: "active-token-xyz", tokenId: "tok-2" });
			}
			if (url.endsWith("/v1/pair/revoke")) {
				return jsonResponse({ ok: true });
			}
			return jsonResponse({ ok: true });
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		// Pair first
		fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
			target: { value: "123456" },
		});
		fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
		await waitFor(() => {
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"active-token-xyz",
			);
		});

		// Enable local-bridge engine
		const enableToggle = screen.getByTestId(
			"local-bridge-enable-toggle",
		) as HTMLInputElement;
		fireEvent.click(enableToggle);
		expect(getWebChatEngine()).toBe("local-bridge");
		expect(getLocalBridgeAgent()).not.toBeNull();

		// Disconnect / revoke
		fireEvent.click(screen.getByTestId("local-bridge-revoke-btn"));
		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				"http://127.0.0.1:3940/v1/pair/revoke",
				expect.objectContaining({
					method: "POST",
					headers: { Authorization: "Bearer active-token-xyz" },
				}),
			);
		});
		expect(getWebChatEngine()).toBe("direct");
		expect(getLocalBridgeAgent()).toBeNull();
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		// Config persisted without token
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "").not.toContain(
			"active-token-xyz",
		);
	});
});
