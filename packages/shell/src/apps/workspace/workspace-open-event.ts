import { WEB_ADK_PATH } from "../../lib/web-runtime/web-adk-path";

export const WEB_WORKSPACE_OPEN_FILE_EVENT = "naia-web-workspace-open-file";
let pendingOpenFilePath: string | null = null;

export function normalizeKioskWorkspaceFilePath(rawPath: string): string {
	const trimmed = rawPath.trim().replace(/^\/+/, "");
	if (trimmed.startsWith(`${WEB_ADK_PATH}/`)) {
		return trimmed;
	}
	return `${WEB_ADK_PATH}/${trimmed}`;
}

export function openWebWorkspaceFile(rawPath: string): void {
	const fullPath = normalizeKioskWorkspaceFilePath(rawPath);
	pendingOpenFilePath = fullPath;
	if (typeof window !== "undefined") {
		window.dispatchEvent(
			new CustomEvent(WEB_WORKSPACE_OPEN_FILE_EVENT, {
				detail: { path: fullPath },
			}),
		);
	}
}

export function consumePendingWebWorkspaceOpenFile(): string | null {
	const next = pendingOpenFilePath;
	pendingOpenFilePath = null;
	return next;
}

export function clearPendingWebWorkspaceOpenFile(): void {
	pendingOpenFilePath = null;
}
