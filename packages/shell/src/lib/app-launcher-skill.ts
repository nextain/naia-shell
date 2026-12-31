/**
 * Always-on host skill (`skill_open_app`) for launching allowlisted installed
 * or safe built-in Naia apps from normal chat.
 *
 * Follows the `bgm-skill.ts` / `browser-host-skill.ts` surface pattern:
 *   - Registered once at startup under `APP_LAUNCHER_APP_ID = "app-launcher"`
 *     (never cleared by `app_skills_clear` on app switches).
 *   - Dispatched directly in `ChatArea.tsx` (`dispatchAppToolCall`).
 *   - Activates the allowlisted app, synchronizes its declared tools via
 *     `sendAppSkills(..., { awaitAck: true })`, optionally queues a workspace
 *     file for `land.naia.word` via the existing `rhwp-host-bridge` event
 *     (`RHWP_OPEN_FILE_EVENT`), and awaits iframe bridge readiness when needed.
 */

import {
	NAIA_WORD_APP_ID,
	RHWP_MAX_FILE_BYTES,
	RHWP_OPEN_FILE_EVENT,
	type PendingRhwpFilePayload,
} from "../apps/workspace/WebOfficePreview";
import { useAppStore } from "../stores/app";
import {
	type AppDescriptor,
	DEFAULT_APP_BRIDGE_WAIT_MS,
	type NaiaTool,
	appRegistry,
	waitForActiveAppBridge,
} from "./app-registry";
import { sendAppSkills } from "./chat-service";
import { Logger } from "./logger";
import { WEB_ADK_PATH } from "./web-runtime/web-adk-path";
import { getWebWorkspaceFile } from "./web-runtime/web-workspace-files";

export const APP_LAUNCHER_APP_ID = "app-launcher";
const WEB_ADK_PREFIX = `${WEB_ADK_PATH}/`;

export const SAFE_BUILTIN_LAUNCH_IDS: ReadonlySet<string> = new Set([
	"workspace",
	"land.naia.slides",
]);

const WORD_FILE_EXT_RE = /\.(docx|hwpx|hwp)$/i;
const SEND_SKILLS_TIMEOUT_MS = 5_000;

export const SKILL_OPEN_APP: NaiaTool = {
	name: "skill_open_app",
	description:
		"Open an installed Naia app (such as Naia Word 'land.naia.word') in the active workspace pane so its tools and live context become available. Optionally pass a workspace filePath (.docx, .hwpx, .hwp) to load into Naia Word immediately.",
	parameters: {
		type: "object",
		properties: {
			appId: {
				type: "string",
				description:
					"Installed app ID to open (e.g. 'land.naia.word', 'land.naia.slides', 'land.naia.charcard').",
			},
			filePath: {
				type: "string",
				description:
					"Optional workspace-relative file path to open in the target app (supported for 'land.naia.word': .docx, .hwpx, .hwp).",
			},
		},
		required: ["appId"],
	},
	tier: 1,
};

export interface OpenAppSkillDeps {
	listApps?: () => AppDescriptor[];
	setActiveApp?: (appId: string) => void;
	sendAppSkills?: (
		appId: string,
		tools: NaiaTool[],
		opts?: { awaitAck?: boolean; timeoutMs?: number },
	) => Promise<boolean>;
	waitForBridge?: (
		appId: string,
		timeoutMs: number,
	) => Promise<unknown>;
	readWorkspaceFile?: (filePath: string) => Promise<Blob>;
	bridgeTimeoutMs?: number;
}

export function isLaunchableAppDescriptor(
	descriptor: Pick<AppDescriptor, "id" | "source" | "storeSignatureVerified">,
): boolean {
	if (descriptor.id === "settings") return false;
	if (
		descriptor.source === "installed" &&
		descriptor.storeSignatureVerified === true
	) {
		return true;
	}
	return SAFE_BUILTIN_LAUNCH_IDS.has(descriptor.id);
}

export interface NormalizedWorkspaceFilePath {
	relativePath: string;
	opfsPath: string;
}

export function normalizeWorkspaceFilePath(
	rawPath: string,
): { ok: true; value: NormalizedWorkspaceFilePath } | { ok: false; error: string } {
	const trimmed = rawPath.trim();
	if (!trimmed) {
		return { ok: false, error: "filePath must be a non-empty relative path" };
	}
	if (trimmed.includes("\0")) {
		return { ok: false, error: "filePath must not contain null bytes" };
	}
	if (trimmed.includes("\\")) {
		return { ok: false, error: "filePath must not contain backslashes" };
	}

	const candidate = trimmed.startsWith(WEB_ADK_PREFIX)
		? trimmed.slice(WEB_ADK_PREFIX.length)
		: trimmed;

	if (!candidate) {
		return { ok: false, error: "filePath must be a non-empty relative path" };
	}
	if (
		candidate.startsWith("/") ||
		/^[a-zA-Z]:/.test(candidate) ||
		/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate) ||
		candidate.includes("://")
	) {
		return { ok: false, error: "filePath must be a workspace-relative path" };
	}
	const segments = candidate.split("/");
	if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
		return {
			ok: false,
			error: "filePath must not contain path traversal or empty segments",
		};
	}
	return {
		ok: true,
		value: {
			relativePath: candidate,
			opfsPath: `${WEB_ADK_PREFIX}${candidate}`,
		},
	};
}

export function validateWorkspaceRelativePath(rawPath: string): string | null {
	const normalized = normalizeWorkspaceFilePath(rawPath);
	return normalized.ok ? null : normalized.error;
}

function resolveWordMime(fileName: string, blobType?: string): string {
	if (blobType && blobType.trim().length > 0) return blobType.trim();
	if (/\.docx$/i.test(fileName)) {
		return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
	}
	if (/\.hwpx$/i.test(fileName)) {
		return "application/vnd.hancom.hwpx";
	}
	return "application/x-hwp";
}

async function readBlobToUint8Array(blob: Blob): Promise<Uint8Array> {
	if (typeof blob.arrayBuffer === "function") {
		return new Uint8Array(await blob.arrayBuffer());
	}
	return new Promise<Uint8Array>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (reader.result instanceof ArrayBuffer) {
				resolve(new Uint8Array(reader.result));
			} else {
				reject(new Error("workspace_file_read_failed"));
			}
		};
		reader.onerror = () =>
			reject(reader.error ?? new Error("workspace_file_read_failed"));
		reader.readAsArrayBuffer(blob);
	});
}

function queueWordHostFile(payload: PendingRhwpFilePayload): void {
	if (typeof window === "undefined") return;
	window.__NAIA_PENDING_RHWP_FILE__ = payload;
	window.dispatchEvent(
		new CustomEvent<PendingRhwpFilePayload>(RHWP_OPEN_FILE_EVENT, {
			detail: payload,
		}),
	);
}

export async function executeOpenAppSkill(
	args: Record<string, unknown>,
	deps: OpenAppSkillDeps = {},
): Promise<string> {
	const rawAppId = typeof args.appId === "string" ? args.appId.trim() : "";
	const rawFilePath = args.filePath;
	Logger.debug("AppLauncherSkill", "executeOpenAppSkill", {
		appId: rawAppId,
		hasFilePath: rawFilePath !== undefined,
	});

	const listApps = deps.listApps ?? (() => appRegistry.list());
	const allApps = listApps();
	const launchable = allApps.filter(isLaunchableAppDescriptor);
	const availableApps = launchable.map((app) => app.id);

	if (!rawAppId) {
		return JSON.stringify({
			ok: false,
			error: "Missing required argument: appId",
			availableApps,
		});
	}

	const descriptor = allApps.find((app) => app.id === rawAppId);
	if (!descriptor || !isLaunchableAppDescriptor(descriptor)) {
		Logger.warn("AppLauncherSkill", "Rejected disallowed app launch", {
			appId: rawAppId,
			found: Boolean(descriptor),
			source: descriptor?.source,
			verified: descriptor?.storeSignatureVerified,
		});
		return JSON.stringify({
			ok: false,
			error: descriptor
				? `App '${rawAppId}' is not eligible to launch via skill_open_app`
				: `Unknown app '${rawAppId}'`,
			availableApps,
		});
	}

	let fileQueued: string | undefined;
	if (rawFilePath !== undefined) {
		if (typeof rawFilePath !== "string") {
			return JSON.stringify({
				ok: false,
				error: "Invalid filePath: expected a string",
			});
		}
		const normalized = normalizeWorkspaceFilePath(rawFilePath);
		if (!normalized.ok) {
			Logger.warn("AppLauncherSkill", "Rejected invalid filePath", {
				appId: descriptor.id,
				error: normalized.error,
			});
			return JSON.stringify({
				ok: false,
				error: normalized.error,
			});
		}
		const { relativePath, opfsPath } = normalized.value;
		if (descriptor.id !== NAIA_WORD_APP_ID) {
			return JSON.stringify({
				ok: false,
				error: `filePath handoff is only supported for '${NAIA_WORD_APP_ID}'`,
			});
		}
		if (!WORD_FILE_EXT_RE.test(relativePath)) {
			return JSON.stringify({
				ok: false,
				error:
					"Unsupported file extension for land.naia.word (expected .docx, .hwpx, or .hwp)",
			});
		}

		const readWorkspaceFile = deps.readWorkspaceFile ?? getWebWorkspaceFile;
		let bytes: Uint8Array;
		let blobType = "";
		try {
			const blob = await readWorkspaceFile(opfsPath);
			blobType = blob.type ?? "";
			bytes = await readBlobToUint8Array(blob);
		} catch (cause) {
			const detail = cause instanceof Error ? cause.message : String(cause);
			Logger.warn("AppLauncherSkill", "Failed to read workspace file", {
				appId: descriptor.id,
				filePath: relativePath,
				error: detail,
			});
			return JSON.stringify({
				ok: false,
				error: `Could not read workspace file '${relativePath}': ${detail}`,
			});
		}

		if (bytes.byteLength === 0) {
			return JSON.stringify({
				ok: false,
				error: `Workspace file '${relativePath}' is empty`,
			});
		}
		if (bytes.byteLength > RHWP_MAX_FILE_BYTES) {
			return JSON.stringify({
				ok: false,
				error: `Workspace file '${relativePath}' exceeds the 25 MiB limit`,
			});
		}

		const fileName = relativePath.split("/").pop() || "document.hwpx";
		const payload: PendingRhwpFilePayload = {
			path: relativePath,
			name: fileName,
			mime: resolveWordMime(fileName, blobType),
			bytes,
			targetAppId: NAIA_WORD_APP_ID,
		};
		queueWordHostFile(payload);
		fileQueued = relativePath;
	}

	const setActiveApp =
		deps.setActiveApp ?? ((id: string) => useAppStore.getState().setActiveApp(id));
	setActiveApp(descriptor.id);

	const tools = descriptor.tools ?? [];
	let toolsRegistered: string[] = [];
	if (tools.length > 0) {
		const sendSkills = deps.sendAppSkills ?? sendAppSkills;
		const acked = await sendSkills(descriptor.id, tools, {
			awaitAck: true,
			timeoutMs: SEND_SKILLS_TIMEOUT_MS,
		});
		if (!acked) {
			Logger.warn("AppLauncherSkill", "sendAppSkills ack timed out or failed", {
				appId: descriptor.id,
				toolCount: tools.length,
			});
			return JSON.stringify({
				ok: false,
				appId: descriptor.id,
				active: true,
				toolsRegistered,
				bridgeReady: false,
				error: `Failed to register tools for '${descriptor.id}' (ack timed out or failed)`,
				...(fileQueued ? { fileQueued } : {}),
			});
		}
		toolsRegistered = tools.map((tool) => tool.name);

		if (descriptor.htmlEntry) {
			const waitBridge = deps.waitForBridge ?? waitForActiveAppBridge;
			const timeoutMs = deps.bridgeTimeoutMs ?? DEFAULT_APP_BRIDGE_WAIT_MS;
			const bridge = await waitBridge(descriptor.id, timeoutMs);
			if (bridge === null || bridge === undefined) {
				Logger.warn("AppLauncherSkill", "App tool bridge did not become ready", {
					appId: descriptor.id,
					timeoutMs,
				});
				return JSON.stringify({
					ok: false,
					appId: descriptor.id,
					active: true,
					toolsRegistered,
					bridgeReady: false,
					error: `App tool bridge for '${descriptor.id}' did not become ready within ${timeoutMs}ms`,
					...(fileQueued ? { fileQueued } : {}),
				});
			}
		}
	}

	Logger.info("AppLauncherSkill", "Launched app via skill_open_app", {
		appId: descriptor.id,
		toolsRegisteredCount: toolsRegistered.length,
		...(fileQueued ? { fileQueued } : {}),
	});

	return JSON.stringify({
		ok: true,
		appId: descriptor.id,
		active: true,
		toolsRegistered,
		...(fileQueued ? { fileQueued } : {}),
	});
}
