// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	appRegistry,
	shouldMountKeepAliveApp,
} from "../../../lib/app-registry";
import { WebHttpAppStoreAdapter } from "../../../lib/app-store-adapter";
import { saveConfig } from "../../../lib/config";
import {
	STUDIO_EMBEDDED_APPLY_NVA_EVENT,
	STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT,
} from "../../../lib/studio-embedded-apply";
import {
	NAIA_STUDIO_DESCRIPTOR,
	STUDIO_APP_ID,
	ensureBuiltinStudioAppRegistered,
	syncStudioAppRegistration,
} from "../index";

describe("land.naia.studio native built-in app registration & mounting", () => {
	beforeEach(() => {
		appRegistry.unregister(STUDIO_APP_ID);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("registers land.naia.studio in appRegistry with keepAlive and deferMountUntilActive", () => {
		syncStudioAppRegistration();

		const descriptor = appRegistry.get(STUDIO_APP_ID);
		expect(descriptor).toBeDefined();
		expect(descriptor?.id).toBe("land.naia.studio");
		expect(descriptor?.keepAlive).toBe(true);
		expect(descriptor?.deferMountUntilActive).toBe(true);
		expect(descriptor?.source).toBe("code");
		expect(typeof descriptor?.center).toBe("function");

		// Not mounted until activated, mounted once activated
		expect(shouldMountKeepAliveApp(NAIA_STUDIO_DESCRIPTOR, new Set())).toBe(
			false,
		);
		expect(
			shouldMountKeepAliveApp(NAIA_STUDIO_DESCRIPTOR, new Set([STUDIO_APP_ID])),
		).toBe(true);
	});

	it("mounts StudioApp through registered center component and forwards apply-nva events", async () => {
		ensureBuiltinStudioAppRegistered();
		const descriptor = appRegistry.get(STUDIO_APP_ID);
		expect(descriptor).toBeDefined();
		const Center = descriptor!.center;

		const received: unknown[] = [];
		const onDesktopApply = (ev: Event) => {
			received.push((ev as CustomEvent).detail);
		};
		window.addEventListener(
			STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT,
			onDesktopApply,
		);

		try {
			render(<Center naia={new NoopContextBridge()} />);

			expect(await screen.findByTestId("naia-studio-app")).toBeTruthy();
			const iframe = screen.getByTitle("Naia Studio") as HTMLIFrameElement;
			expect(iframe.src).toContain("/studio?embed=shell");

			window.dispatchEvent(
				new MessageEvent("message", {
					origin: "https://dev.naia.land",
					data: {
						type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
						avatarId: "avatar-mounted-1",
						requestId: "req-mounted-1",
						displayName: "Mounted Studio Avatar",
					},
				}),
			);

			await waitFor(() => {
				expect(received).toEqual([
					{
						requestId: "req-mounted-1",
						avatarId: "avatar-mounted-1",
						environment: "development",
					},
				]);
			});
			expect(screen.getByRole("status").getAttribute("data-tone")).toBe(
				"success",
			);
		} finally {
			window.removeEventListener(
				STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT,
				onDesktopApply,
			);
		}
	});

	it("registers land.naia.studio when unlocked via WebHttpAppStoreAdapter nativeBuiltIn path", async () => {
		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			installedWebApps: [STUDIO_APP_ID],
		});
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes(`/entitlements/${encodeURIComponent(STUDIO_APP_ID)}`)) {
				return new Response(
					JSON.stringify({
						data: {
							app_id: STUDIO_APP_ID,
							entitled: true,
							granted_at_ms: Date.now(),
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/entitlements")) {
				return new Response(
					JSON.stringify({
						data: [
							{
								app_id: STUDIO_APP_ID,
								entitled: true,
								granted_at_ms: Date.now(),
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ products: [] }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		const adapter = new WebHttpAppStoreAdapter({
			getGatewayUrl: () => "https://api.naia.land",
			getShellOrigin: () => "https://www.naia.land",
			fetchImpl,
			getAuthKey: () => "sk-naia-test-key-1234567890",
			stage1HostedCatalog: true,
		});

		const manifests = await adapter.listInstalledManifests();
		expect(manifests.some((m) => m.id === STUDIO_APP_ID)).toBe(false);
		expect(appRegistry.get(STUDIO_APP_ID)).toBeDefined();
	});

	it("keeps StudioApp and studio-embedded-apply out of static entry imports via React.lazy", () => {
		const entrySource = readFileSync(
			resolve(import.meta.dirname, "../index.tsx"),
			"utf8",
		);
		expect(entrySource).not.toMatch(
			/^\s*import\s+[\s\S]*?from\s+["'][^"']*components\/StudioApp["']/m,
		);
		expect(entrySource).not.toMatch(
			/^\s*import\s+[\s\S]*?from\s+["'][^"']*lib\/studio-embedded-apply["']/m,
		);
		expect(entrySource).toMatch(/lazy\s*\(\s*\(\)\s*=>\s*import\(/);
		expect(entrySource).toContain("<Suspense");
	});
});
