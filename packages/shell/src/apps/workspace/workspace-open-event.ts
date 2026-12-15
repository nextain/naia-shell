import { WEB_ADK_PATH } from "../../lib/web-runtime/web-adk-path";
import { isLocalBridgeWebFsActive } from "../../lib/web-runtime/web-fs";

export const WEB_WORKSPACE_OPEN_FILE_EVENT = "naia-web-workspace-open-file";
let pendingOpenFilePath: string | null = null;

export function normalizeKioskWorkspaceFilePath(rawPath: string): string {
	let rel = rawPath.trim().replace(/^(?:\.\/|\/+)/, "");
	if (rel.startsWith(`${WEB_ADK_PATH}/`)) {
		rel = rel.slice(`${WEB_ADK_PATH}/`.length);
	} else if (rel.startsWith("naia-adk/")) {
		rel = rel.slice("naia-adk/".length);
	}
	if (rel.startsWith("workspace/")) {
		rel = rel.slice("workspace/".length);
	}
	if (rel.startsWith("naia-adk/")) {
		rel = rel.slice("naia-adk/".length);
	}
	// Bridge mode addresses the PC workspace root directly: keep docs//vibe/
	// as-is instead of rewriting to the OPFS work/ aliases.
	if (!isLocalBridgeWebFsActive()) {
		if (rel.startsWith("vibe/") || rel.startsWith("docs/")) {
			rel = `work/${rel}`;
		}
	}
	return `${WEB_ADK_PATH}/${rel}`;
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
