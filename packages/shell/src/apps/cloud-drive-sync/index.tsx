import { type AppDescriptor, appRegistry } from "../../lib/app-registry";
import { CloudDriveSyncApp } from "./CloudDriveSyncApp";

export const NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR: AppDescriptor = {
	id: "land.naia.cloud-drive-sync",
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
			tier: 1,
		},
	],
};

appRegistry.register(NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR);
