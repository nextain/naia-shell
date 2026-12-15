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
	// Bridge mode addresses the PC workspace root directly: keep workspace/,
	// docs/, and vibe/ as-is instead of rewriting to the OPFS aliases.
	if (!isLocalBridgeWebFsActive()) {
		if (rel.startsWith("workspace/")) {
			rel = rel.slice("workspace/".length);
		}
		if (rel.startsWith("vibe/") || rel.startsWith("docs/")) {
			rel = `work/${rel}`;
		}
	}
	if (rel.startsWith("naia-adk/")) {
		rel = rel.slice("naia-adk/".length);
	}
	return `${WEB_ADK_PATH}/${rel}`;
}

/**
 * Resolve a stored last-file value to a safe bridge workspace-relative path
 * for auto-open. Stored values are workspace-relative already, but tolerate
 * `opfs://naia-adk/...` and `naia-adk/...` forms without forcing a `work/`
 * prefix or corrupting `opfs://` values into `work/opfs://...`. Returns
 * `null` for empty, absolute, traversal, and control-character values.
 */
export function resolveBridgeAutoOpenRelPath(stored: string | null): string | null {
	if (typeof stored !== "string") return null;
	const trimmed = stored.trim();
	if (!trimmed) return null;
	if (trimmed === WEB_ADK_PATH || trimmed === "naia-adk") return null;
	let rel = trimmed;
	if (rel.startsWith(`${WEB_ADK_PATH}/`)) {
		rel = rel.slice(WEB_ADK_PATH.length + 1);
	} else if (rel.startsWith("naia-adk/")) {
		rel = rel.slice("naia-adk/".length);
	}
	if (!rel || rel.startsWith("/")) return null;
	// Same safety contract as the lazy bridge normalizer (kept inline so
	// this module stays out of the lazy bridge chunk graph).
	for (const ch of rel) {
		const code = ch.charCodeAt(0);
		if (ch === "\\" || code <= 0x1f || code === 0x7f) return null;
	}
	const parts = rel.split("/");
	if (parts.some((part) => !part || part === "." || part === "..")) {
		return null;
	}
	return parts.join("/");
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
