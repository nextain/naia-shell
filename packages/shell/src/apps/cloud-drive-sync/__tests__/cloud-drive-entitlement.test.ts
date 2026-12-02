// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STAGE1_HOSTED_BY_ID, STAGE1_HOSTED_MINI_APPS } from "../../../lib/app-catalog";
import { appRegistry } from "../../../lib/app-registry";
import { WebHttpAppStoreAdapter } from "../../../lib/app-store-adapter";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../../lib/web-runtime/web-auth";
import { useAppStore } from "../../../stores/app";
import {
	CLOUD_DRIVE_SYNC_APP_ID,
	NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR,
	refreshCloudDriveSyncEntitlement,
	syncCloudDriveSyncEntitlement,
} from "../index";

function jsonResponse(status: number, body: unknown): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
	} as unknown as Response;
}

describe("Cloud Drive Sync paid entitlement gate", () => {
	beforeEach(() => {
		localStorage.clear();
		appRegistry.unregister(CLOUD_DRIVE_SYNC_APP_ID);
		useAppStore.getState().setActiveApp(null);
	});

	afterEach(() => {
		localStorage.clear();
		appRegistry.unregister(CLOUD_DRIVE_SYNC_APP_ID);
		useAppStore.getState().setActiveApp(null);
		vi.restoreAllMocks();
	});

	it("registers descriptor with tier 2 tool and bumps appListVersion when entitled", () => {
		const beforeVersion = useAppStore.getState().appListVersion;

		syncCloudDriveSyncEntitlement(true);

		const registered = appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID);
		expect(registered).toBe(NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR);
		const syncTool = registered?.tools?.find(
			(tool) => tool.name === "skill_cloud_drive_sync",
		);
		expect(syncTool?.tier).toBe(2);
		expect(useAppStore.getState().appListVersion).toBe(beforeVersion + 1);

		// Idempotent when already registered
		syncCloudDriveSyncEntitlement(true);
		expect(useAppStore.getState().appListVersion).toBe(beforeVersion + 1);
	});

	it("unregisters app, resets activeApp if active, and bumps appListVersion when unentitled", () => {
		syncCloudDriveSyncEntitlement(true);
		useAppStore.getState().setActiveApp(CLOUD_DRIVE_SYNC_APP_ID);
		expect(useAppStore.getState().activeApp).toBe(CLOUD_DRIVE_SYNC_APP_ID);
		const beforeVersion = useAppStore.getState().appListVersion;

		syncCloudDriveSyncEntitlement(false);

		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBeUndefined();
		expect(useAppStore.getState().activeApp).toBeNull();
		expect(useAppStore.getState().appListVersion).toBe(beforeVersion + 1);
	});

	it("exposes land.naia.cloud-drive-sync in store catalog at 1,000 Cr with freeWithoutLogin=false", async () => {
		const spec = STAGE1_HOSTED_BY_ID.get(CLOUD_DRIVE_SYNC_APP_ID);
		expect(spec).toBeDefined();
		expect(spec?.defaultPriceCredits).toBe(1000);
		expect(spec?.freeWithoutLogin).toBe(false);
		expect(
			STAGE1_HOSTED_MINI_APPS.some((item) => item.appId === CLOUD_DRIVE_SYNC_APP_ID),
		).toBe(true);

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: vi.fn(async () => {
				throw new TypeError("offline");
			}) as unknown as typeof fetch,
			getGatewayUrl: () => "https://api.naia.land",
			getShellOrigin: () => "https://www.naia.land",
			getAuthKey: () => undefined,
		});

		const catalog = await adapter.listCatalog();
		const entry = catalog.find((item) => item.appId === CLOUD_DRIVE_SYNC_APP_ID);
		expect(entry).toBeDefined();
		expect(entry?.priceCredits).toBe(1000);

		// Unauthenticated user is NOT entitled and default installed manifests do not include it
		await expect(adapter.checkEntitlement(CLOUD_DRIVE_SYNC_APP_ID)).resolves.toBe(
			false,
		);
		const installed = await adapter.listInstalledManifests();
		expect(installed.some((m) => m.id === CLOUD_DRIVE_SYNC_APP_ID)).toBe(false);
	});

	it("unlocks land.naia.cloud-drive-sync live upon purchaseApp and entitlement refresh", async () => {
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-test-paid-token");
		let purchased = false;

		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				if (
					url ===
					`https://api.naia.land/v1/apps/entitlements/${CLOUD_DRIVE_SYNC_APP_ID}`
				) {
					return purchased
						? jsonResponse(200, { entitled: true })
						: jsonResponse(404, { detail: "Not entitled" });
				}
				if (
					url === "https://api.naia.land/v1/apps/purchases" &&
					method === "POST"
				) {
					purchased = true;
					return jsonResponse(201, { ok: true, app_id: CLOUD_DRIVE_SYNC_APP_ID });
				}
				return jsonResponse(404, { detail: "Not found" });
			},
		);

		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			fetchImpl: fetchMock as unknown as typeof fetch,
			getGatewayUrl: () => "https://api.naia.land",
			getShellOrigin: () => "https://www.naia.land",
		});

		// Before purchase: refresh keeps it locked
		await expect(refreshCloudDriveSyncEntitlement(adapter)).resolves.toBe(false);
		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBeUndefined();

		// Purchase unlocks it live without page reload
		await adapter.purchaseApp(CLOUD_DRIVE_SYNC_APP_ID);
		expect(purchased).toBe(true);
		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBe(
			NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR,
		);

		// Logout locks it again
		syncCloudDriveSyncEntitlement(false);
		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBeUndefined();

		// Subsequent entitlement refresh while authenticated unlocks it again
		await expect(refreshCloudDriveSyncEntitlement(adapter)).resolves.toBe(true);
		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBe(
			NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR,
		);
	});

	it("does NOT register land.naia.cloud-drive-sync at module import time", async () => {
		vi.resetModules();
		const { appRegistry: freshRegistry } = await import(
			"../../../lib/app-registry"
		);
		await import("../index");
		expect(freshRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBeUndefined();
	});
});
