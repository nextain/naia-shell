import { type AppDescriptor, appRegistry } from "../../lib/app-registry";
import {
	type PlatformAppStoreAdapter,
	getPlatformAppStoreAdapter,
} from "../../lib/app-store-adapter";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import { isWebAuthenticated } from "../../lib/web-runtime/web-auth";
import { useAppStore } from "../../stores/app";
import { CloudDriveSyncApp } from "./CloudDriveSyncApp";

export const CLOUD_DRIVE_SYNC_APP_ID = "land.naia.cloud-drive-sync";

export const NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR: AppDescriptor = {
	id: CLOUD_DRIVE_SYNC_APP_ID,
	name: "Cloud Drive Sync",
	names: {
		ko: "클라우드 드라이브 동기화",
		en: "Cloud Drive Sync",
	},
	descriptions: {
		ko: "브라우저에서 Google Drive / OneDrive와 나이아 ADK 공간을 직접 동기화합니다.",
		en: "Sync your Naia ADK workspace directly with Google Drive or OneDrive from the browser.",
	},
	icon: "☁️",
	center: CloudDriveSyncApp,
	tools: [
		{
			name: "skill_cloud_drive_sync",
			description:
				"Inspect status, preview dry-run plan, run sync, or list conflicts for Google Drive / OneDrive.",
			parameters: {
				type: "object",
				properties: {
					action: {
						type: "string",
						enum: ["status", "preview", "sync", "list_conflicts"],
						description: "Action to perform on Cloud Drive Sync",
					},
				},
				required: ["action"],
			},
			tier: 2,
		},
	],
};

let entitlementSyncSeq = 0;

/**
 * Synchronize registration of the paid `land.naia.cloud-drive-sync` app with
 * the user's current App Store entitlement state.
 *
 * - Entitled: registers `NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR` (idempotent) and
 *   bumps `appListVersion` so the AppBar updates immediately.
 * - Not entitled: unregisters the app, closes it back to the default Naia Shell
 *   view if currently active, and bumps `appListVersion`.
 */
export function syncCloudDriveSyncEntitlement(entitled: boolean): void {
	entitlementSyncSeq += 1;
	if (entitled) {
		if (appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)) return;
		appRegistry.register(NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR);
		useAppStore.getState().bumpAppListVersion();
		return;
	}

	const wasRegistered = Boolean(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID));
	const state = useAppStore.getState();
	const wasActive = state.activeApp === CLOUD_DRIVE_SYNC_APP_ID;
	if (wasRegistered) {
		appRegistry.unregister(CLOUD_DRIVE_SYNC_APP_ID);
	}
	if (wasActive) {
		state.closeApp(CLOUD_DRIVE_SYNC_APP_ID);
	}
	if (wasRegistered || wasActive) {
		useAppStore.getState().bumpAppListVersion();
	}
}

/**
 * Query the active App Store adapter for explicit entitlement to
 * `land.naia.cloud-drive-sync` and update `appRegistry` live.
 * Fails closed (unregisters) when unauthenticated or on entitlement errors.
 */
export async function refreshCloudDriveSyncEntitlement(
	adapter?: Pick<PlatformAppStoreAdapter, "checkEntitlement">,
): Promise<boolean> {
	const seq = ++entitlementSyncSeq;
	if (!adapter && isWebMode() && !isWebAuthenticated()) {
		syncCloudDriveSyncEntitlement(false);
		return false;
	}
	const target = adapter ?? getPlatformAppStoreAdapter();
	try {
		const entitled = await target.checkEntitlement(CLOUD_DRIVE_SYNC_APP_ID, {
			requireExplicit: true,
		});
		if (seq !== entitlementSyncSeq) {
			return Boolean(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID));
		}
		const granted = Boolean(entitled);
		syncCloudDriveSyncEntitlement(granted);
		return granted;
	} catch {
		if (seq !== entitlementSyncSeq) {
			return Boolean(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID));
		}
		syncCloudDriveSyncEntitlement(false);
		return false;
	}
}
