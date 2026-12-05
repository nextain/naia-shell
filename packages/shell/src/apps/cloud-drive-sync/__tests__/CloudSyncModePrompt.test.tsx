// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAppStore } from "../../../stores/app";
import {
	CloudSyncModePrompt,
	getBrowserCloudSyncMode,
} from "../CloudSyncModePrompt";
import {
	CLOUD_DRIVE_SYNC_APP_ID,
	syncCloudDriveSyncEntitlement,
} from "../index";
import { clearTokens, loadTokens } from "../oauth-pkce";

beforeEach(() => {
	localStorage.clear();
	clearTokens("google-drive");
	clearTokens("onedrive");
	syncCloudDriveSyncEntitlement(false);
	useAppStore.getState().setActiveApp(null);
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	syncCloudDriveSyncEntitlement(false);
});

describe("CloudSyncModePrompt", () => {
	it("prompts entitled user on a fresh browser and opens cloud-drive-sync when choosing cloud", () => {
		syncCloudDriveSyncEntitlement(true);

		render(
			<CloudSyncModePrompt
				ready={true}
				forceWebMode={true}
				userIdOverride="user-luke"
			/>,
		);

		expect(screen.getByTestId("cds-login-mode-prompt")).toBeTruthy();

		fireEvent.click(screen.getByTestId("cds-mode-choose-cloud"));

		expect(screen.queryByTestId("cds-login-mode-prompt")).toBeNull();
		expect(getBrowserCloudSyncMode("user-luke")).toBe("cloud");
		expect(useAppStore.getState().activeApp).toBe(CLOUD_DRIVE_SYNC_APP_ID);
	});

	it("persists opfs-only mode and stays on OPFS when user declines cloud sync", () => {
		syncCloudDriveSyncEntitlement(true);

		const { unmount } = render(
			<CloudSyncModePrompt
				ready={true}
				forceWebMode={true}
				userIdOverride="user-luke"
			/>,
		);

		fireEvent.click(screen.getByTestId("cds-mode-choose-opfs"));

		expect(screen.queryByTestId("cds-login-mode-prompt")).toBeNull();
		expect(getBrowserCloudSyncMode("user-luke")).toBe("opfs-only");
		expect(useAppStore.getState().activeApp).toBeNull();
		unmount();

		// Re-mounting on the same browser must not nag again
		render(
			<CloudSyncModePrompt
				ready={true}
				forceWebMode={true}
				userIdOverride="user-luke"
			/>,
		);
		expect(screen.queryByTestId("cds-login-mode-prompt")).toBeNull();
	});

	it("does not prompt when account is not entitled to cloud-drive-sync", () => {
		syncCloudDriveSyncEntitlement(false);

		render(
			<CloudSyncModePrompt
				ready={true}
				forceWebMode={true}
				userIdOverride="user-free"
			/>,
		);

		expect(screen.queryByTestId("cds-login-mode-prompt")).toBeNull();
	});

	it("auto-hydrates server-bound OneDrive token and folder in 1 tap on a new device", async () => {
		syncCloudDriveSyncEntitlement(true);

		render(
			<CloudSyncModePrompt
				ready={true}
				forceWebMode={true}
				userIdOverride="user-luke"
				fetchBinding={async () => ({
					bound: true,
					provider: "onedrive",
					remoteFolder: "Documents/luke-adk",
					access_token: "mobile-auto-token",
					expires_at: Date.now() + 3600_000,
				})}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("cds-bound-device-summary")).toBeTruthy();
		});
		expect(
			screen.getByTestId("cds-bound-device-summary").textContent,
		).toContain("OneDrive (Documents/luke-adk)");

		fireEvent.click(screen.getByTestId("cds-mode-choose-cloud"));

		expect(loadTokens("onedrive")?.accessToken).toBe("mobile-auto-token");
		expect(
			JSON.parse(
				localStorage.getItem("naia-cloud-drive-remote-folders") ?? "{}",
			).onedrive,
		).toBe("Documents/luke-adk");
		expect(useAppStore.getState().activeApp).toBe(CLOUD_DRIVE_SYNC_APP_ID);
	});
});
