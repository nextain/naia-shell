// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import { clearTokens } from "../oauth-pkce";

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
});
