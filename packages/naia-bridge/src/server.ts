import crypto from "node:crypto";
import fs from "node:fs/promises";
import nodeFs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import {
	AxLockError,
	isCanonicalAxJsonPath,
	withAxFileLock,
	writeAxFileAtomic,
} from "@nextain/naia-mcp";
import { CliAdapterRegistry } from "./adapter-registry.js";
import {
	type AdapterId,
	detectAdapters,
	ExecutionManager,
	type ExecutionManagerOptions,
	listAdapterModels,
	validateSessionId,
} from "./adapters.js";
import {
	type ApprovalDecision,
	type ApprovalScope,
	BridgeApprovalCoordinator,
	classifyExecRiskTier,
	computeApprovalDigest,
	normalizeCommandBasename,
} from "./approval.js";
import {
	classifyClaudeHookTool,
	defaultClaudePermissionHelperPath,
	isPathInsideWorkspaceAllow,
} from "./claude-permission.js";
import {
	deleteAccountBinding,
	loadAccountBinding,
	sanitizeAccountDeviceName,
	sanitizeAccountPlatform,
	saveAccountBinding,
	validateAccountToken,
} from "./account-binding.js";
import { AuditLogger, redactSecretString } from "./audit-log.js";
import { OpfsSyncStore } from "./opfs-sync-store.js";
import { OpfsSyncJournalCommitter } from "./opfs-sync-journal.js";
import { createOpfsSyncRoutes } from "./opfs-sync-routes.js";
import {
	BRIDGE_STATE_PROTOCOL_VERSION,
	BRIDGE_STATE_SCHEMA_VERSION,
	extractMasterBrainRouting,
	normalizeReasoningEffort,
} from "./master-state-contract.js";
import { MasterStateStore } from "./master-state-store.js";
import { createMasterStateRoutes } from "./master-state-routes.js";
import { MasterAttachmentsStore } from "./master-attachments-store.js";
import { createMasterAttachmentsRoutes } from "./master-attachments-routes.js";
import { createControlApiHandler, type ControlApiOptions } from "./control-api.js";
import { ControlSessionManager } from "./control-auth.js";
import { createUiAssetsHandler } from "./ui-assets.js";
import {
	createWebAppAssetsHandler,
	shouldHandleWebAppAssetRequest,
} from "./web-app-assets.js";
import {
	BrowserCdpError,
	isBrowserEnabled,
	browserClick,
	browserNavigate,
	browserScreenshot,
	browserSnapshot,
	browserType,
	getBrowserStatus,
	listBrowserTargets,
} from "./browser-cdp.js";
import {
	type ExecAuditEntry,
	ExecRunnerError,
	isExecEnabled,
	runLocalExec,
} from "./exec-runner.js";
import {
	discoverLocalLlmProviders,
	isLlamaCppEndpoint,
	matchRecommendedModelsAgainstProviders,
	type LocalLlmProviderConfig,
	LocalLlmError,
	normalizeLocalLlmEndpointKey,
	proxyLocalLlmChatCompletions,
	requestLocalLlmChatCompletion,
	resolveLocalLlmProviders,
} from "./local-llm.js";
import {
	buildEdgeClockSyncPayload,
	EDGE_CLOCK_PROTOCOL_VERSION,
	EDGE_CLOCK_SYSTEM_PROMPT,
	type EdgeClockAudioPayload,
	type EdgeClockTurnResponse,
	formatEdgeClockReply,
	MAX_EDGE_AUDIO_BYTES,
	MAX_EDGE_TURN_BODY_BYTES,
	validateEdgeClockTurnRequest,
} from "./edge-clock-protocol.js";
import {
	createManagedLlamaManager,
	ManagedLlamaError,
	type ManagedLlamaManager,
} from "./managed-llama-manager.js";
import type { TurnMemoryHooks } from "./hooks.js";
import type { LeaseManager } from "./lease.js";
import {
	detectLocalGpus,
	recommendLocalModelsForGpus,
	type NvidiaSmiRunner,
	probeLocalVoiceEngine,
	relayLocalVoiceSpeech,
	uploadLocalVoiceReference,
} from "./local-hardware.js";
import { PairingStore } from "./pairing.js";
import {
	type BridgeIdentity,
	loadOrCreateBridgeIdentity,
} from "./relay-protocol.js";
import {
	createDirectChallengeResponse,
	DirectChallengeError,
	isValidDirectChallengeNonce,
} from "./direct-upgrade-probe.js";
import { EDGE_PAIRING_SCOPES, SHELL_TOOLS_PROTOCOL_VERSION, MAX_SHELL_TOOL_ARGS_BYTES, MAX_SHELL_TOOL_CHUNK_BYTES, MAX_SHELL_TOOL_RESULT_BYTES, validateShellToolCatalogSnapshot, type ShellToolInvokeRequest, type ShellToolStreamChunk, type ShellToolResultEnvelope, type PairingTokenScope } from "./shell-tools-contract.js";
import { ShellToolRelayService, ShellToolRelayError } from "./shell-tools-relay.js";
import {
	applyCorsPnaHeaders,
	isLoopbackBindHost,
	isLoopbackRemoteAddress,
	normalizeAllowedHost,
	parseAllowedHostsEnv,
	rejectDisallowedRequestFields,
	validateHostHeader,
	validateModelName,
	validateOriginHeader,
	validateSshTarget,
	validateWorkspaceCwd,
} from "./security.js";
import {
	localWebFetch,
	localWebSearch,
	type WebDnsLookupFn,
	WebToolError,
} from "./web-tools.js";
import {
	resolveDefaultWorkspaceDir,
	resolveSafeWorkspacePath,
	WorkspaceFsError,
	workspaceEnsureDir,
	workspaceExists,
	workspaceListItems,
	workspaceReadBytes,
	workspaceRemoveDir,
	workspaceRemoveFile,
	workspaceWriteBytes,
	workspaceWriteBytesExclusive,
} from "./workspace-fs.js";

export const BRIDGE_VERSION = "2.0.0";
export const BRIDGE_CAPABILITIES = [
	"web_search",
	"web_fetch",
	"workspace_fs",
	"local_hardware",
	"local_voice",
	"local_exec",
	"local_llm",
	"local_browser",
	"master_bridge",
	"shell_tools_relay",
	"opfs_sync",
] as const;

const WEB_SEARCH_ALLOWED_FIELDS = new Set(["query", "limit"]);
const WEB_FETCH_ALLOWED_FIELDS = new Set(["url", "maxChars"]);

const BUILTIN_NON_CLI_ADAPTERS = new Set<string>(["local-openai", "ssh"]);

const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024; // 1MB
const MAX_FS_WRITE_BODY_BYTES = 64 * 1024 * 1024; // 64MB for workspace file writes
export const MAX_RAW_FS_WRITE_BYTES = 260 * 1024 * 1024; // 260MB cap for raw octet-stream writes (aligns with 256MB NVA max)
export const MAX_RAW_FS_CHUNK_BYTES = 12 * 1024 * 1024; // 12MiB cap per slice/chunk (< 16MiB relay RPC cap)
const MAX_CONCURRENT_CHUNK_UPLOADS = 8;
const CHUNK_UPLOAD_TTL_MS = 5 * 60 * 1000;
const CHUNK_UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const MAX_RAW_FS_ETAG_BYTES = 8 * 1024 * 1024; // 8MiB cap for computing ETag on raw reads
const RAW_FS_DRAIN_BYTES = 32 * 1024 * 1024; // <=32MiB drained before 202; larger uses Connection: close
const noFollowFlag =
	typeof nodeFs.constants.O_NOFOLLOW === "number" ? nodeFs.constants.O_NOFOLLOW : 0;

interface ActiveChunkUpload {
	tokenId: string;
	isAgentFs: boolean;
	rel: string;
	target: string;
	tmpPath: string;
	bytesWritten: number;
	hasher: crypto.Hash;
	updatedAt: number;
}

function normalizeEtagToken(raw: string | string[] | undefined): string | null {
	const value = Array.isArray(raw) ? raw[0] : raw;
	if (typeof value !== "string") return null;
	let token = value.trim();
	if (!token) return null;
	if (token.startsWith("W/") || token.startsWith("w/")) {
		token = token.slice(2).trim();
	}
	if (token.length >= 2 && token.startsWith('"') && token.endsWith('"')) {
		token = token.slice(1, -1).trim();
	}
	return token.length > 0 ? token : null;
}

function sha256Hex(buf: Buffer): string {
	return crypto.createHash("sha256").update(buf).digest("hex");
}

function resolveRealParentWithinRoot(
	targetParent: string,
	realRoot: string,
): {
	realAncestor: string;
	missingSegments: string[];
} {
	const missingSegments: string[] = [];
	let probe = targetParent;
	const maxHops = 40;
	let hops = 0;

	while (true) {
		try {
			const realAncestor = nodeFs.realpathSync(probe);
			if (realAncestor !== realRoot && !realAncestor.startsWith(`${realRoot}${path.sep}`)) {
				throw new WorkspaceFsError(
					403,
					"symlink_escape_forbidden",
					"Parent escapes workspace root",
				);
			}
			return { realAncestor, missingSegments: missingSegments.reverse() };
		} catch (err: unknown) {
			if (err instanceof WorkspaceFsError) throw err;
			if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
		}

		// Resolve dangling parent symlinks (e.g. `alias -> .ax` before `.ax` exists).
		try {
			const lst = nodeFs.lstatSync(probe);
			if (lst.isSymbolicLink()) {
				hops += 1;
				if (hops > maxHops) {
					throw new WorkspaceFsError(
						403,
						"symlink_escape_forbidden",
						"Too many symlink levels",
					);
				}
				const linkTarget = nodeFs.readlinkSync(probe);
				const parentReal = resolveRealParentWithinRoot(path.dirname(probe), realRoot);
				const resolvedBase = path.join(
					parentReal.realAncestor,
					...parentReal.missingSegments,
				);
				const next = path.resolve(resolvedBase, linkTarget);
				if (next !== realRoot && !next.startsWith(`${realRoot}${path.sep}`)) {
					throw new WorkspaceFsError(
						403,
						"symlink_escape_forbidden",
						"Symlink escapes workspace root",
					);
				}
				probe = next;
				continue;
			}
		} catch (lstErr: unknown) {
			if (lstErr instanceof WorkspaceFsError) throw lstErr;
			if ((lstErr as NodeJS.ErrnoException)?.code !== "ENOENT") throw lstErr;
		}

		const parent = path.dirname(probe);
		if (parent === probe) {
			throw new WorkspaceFsError(
				403,
				"symlink_escape_forbidden",
				"Parent escapes workspace root",
			);
		}
		missingSegments.push(path.basename(probe));
		probe = parent;
	}
}

function inspectCanonicalAxWriteTarget(
	workspaceRoot: string,
	rel: string,
	target: string,
	isAgentFs: boolean,
): { isCanonical: boolean; fileName: "work-ledger.json" | "schedule.json" | null } {
	if (isAgentFs) {
		return { isCanonical: false, fileName: null };
	}
	const trimmedRel = rel.trim();
	const realRoot = nodeFs.realpathSync(workspaceRoot);
	const { realAncestor, missingSegments } = resolveRealParentWithinRoot(
		path.dirname(target),
		realRoot,
	);
	const resolvedTarget = path.join(realAncestor, ...missingSegments, path.basename(target));
	const resolvedRel = path.relative(realRoot, resolvedTarget).split(path.sep).join("/");

	const relMatch = isCanonicalAxJsonPath(trimmedRel);
	const resolvedMatch = isCanonicalAxJsonPath(resolvedRel);

	if (trimmedRel !== resolvedRel && (resolvedMatch.isCanonical || relMatch.isCanonical)) {
		throw new WorkspaceFsError(
			403,
			"symlink_escape_forbidden",
			"Writing to canonical .ax store through a symlink alias is forbidden",
		);
	}

	return relMatch.isCanonical ? relMatch : resolvedMatch;
}

function readExistingNonSymlinkBytes(target: string): Buffer | null {
	let lst: nodeFs.Stats;
	try {
		lst = nodeFs.lstatSync(target);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
		throw err;
	}
	if (lst.isSymbolicLink()) {
		throw new WorkspaceFsError(
			403,
			"symlink_escape_forbidden",
			"Reading through symlinks is forbidden",
		);
	}
	if (!lst.isFile()) {
		throw new WorkspaceFsError(400, "invalid_path", "Target is not a regular file");
	}
	let fd: number;
	try {
		fd = nodeFs.openSync(target, nodeFs.constants.O_RDONLY | noFollowFlag);
	} catch (err: unknown) {
		const code = (err as NodeJS.ErrnoException)?.code;
		if (code === "ELOOP") {
			throw new WorkspaceFsError(
				403,
				"symlink_escape_forbidden",
				"Reading through symlinks is forbidden",
			);
		}
		if (code === "ENOENT") return null;
		throw err;
	}
	try {
		return nodeFs.readFileSync(fd);
	} finally {
		nodeFs.closeSync(fd);
	}
}

function mergeMonotonicLegacyImport(existingBuf: Buffer, incomingBuf: Buffer): Buffer {
	let existingObj: Record<string, unknown>;
	let incomingObj: Record<string, unknown>;
	try {
		const parsedExisting: unknown = JSON.parse(existingBuf.toString("utf8"));
		const parsedIncoming: unknown = JSON.parse(incomingBuf.toString("utf8"));
		if (
			!parsedExisting ||
			typeof parsedExisting !== "object" ||
			Array.isArray(parsedExisting) ||
			!parsedIncoming ||
			typeof parsedIncoming !== "object" ||
			Array.isArray(parsedIncoming)
		) {
			return incomingBuf;
		}
		existingObj = parsedExisting as Record<string, unknown>;
		incomingObj = parsedIncoming as Record<string, unknown>;
	} catch {
		return incomingBuf;
	}

	const existingLegacy = existingObj.legacyImport;
	if (!existingLegacy || typeof existingLegacy !== "object" || Array.isArray(existingLegacy)) {
		return incomingBuf;
	}
	const existingLegacyRec = existingLegacy as Record<string, unknown>;
	const existingIds = Array.isArray(existingLegacyRec.importedIds)
		? existingLegacyRec.importedIds.filter((id): id is string => typeof id === "string")
		: [];

	const incomingLegacy = incomingObj.legacyImport;
	const incomingLegacyRec =
		incomingLegacy && typeof incomingLegacy === "object" && !Array.isArray(incomingLegacy)
			? (incomingLegacy as Record<string, unknown>)
			: null;
	const incomingIds =
		incomingLegacyRec && Array.isArray(incomingLegacyRec.importedIds)
			? incomingLegacyRec.importedIds.filter((id): id is string => typeof id === "string")
			: [];

	const mergedIdsSet = new Set<string>(existingIds);
	for (const id of incomingIds) mergedIdsSet.add(id);
	const mergedIds = Array.from(mergedIdsSet);

	const needsMerge =
		incomingLegacyRec === null ||
		existingIds.some((id) => !incomingIds.includes(id)) ||
		Object.keys(existingLegacyRec).some(
			(k) => k !== "importedIds" && incomingLegacyRec[k] === undefined,
		);

	if (!needsMerge) {
		return incomingBuf;
	}

	const mergedLegacy: Record<string, unknown> = {
		...existingLegacyRec,
		...(incomingLegacyRec ?? {}),
	};
	if (
		existingIds.length > 0 ||
		(incomingLegacyRec && Array.isArray(incomingLegacyRec.importedIds))
	) {
		mergedLegacy.importedIds = mergedIds;
	}

	const mergedDoc: Record<string, unknown> = {
		...incomingObj,
		legacyImport: mergedLegacy,
	};
	return Buffer.from(`${JSON.stringify(mergedDoc, null, 2)}\n`, "utf8");
}

/**
 * Fail-closed check verifying that no existing path segment in `rel` under
 * `workspaceRoot` is a symbolic link and that the deepest existing prefix
 * resolves identically via `realpathSync`.
 */
export function hasNoSymlinkSegmentsInWorkspace(
	workspaceRoot: string,
	rel: string,
): boolean {
	if (typeof workspaceRoot !== "string" || workspaceRoot.trim().length === 0) {
		return false;
	}
	if (typeof rel !== "string") return false;
	const trimmed = rel.trim();
	if (
		trimmed.length === 0 ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("\\") ||
		trimmed.includes("\0") ||
		trimmed.includes("\\") ||
		trimmed.includes("//")
	) {
		return false;
	}
	const norm = trimmed.replace(/\/+$/, "");
	if (norm.length === 0) return false;
	const segs = norm.split("/");
	if (segs.some((seg) => seg.length === 0 || seg === "." || seg === "..")) {
		return false;
	}

	let realRoot: string;
	try {
		realRoot = nodeFs.realpathSync(workspaceRoot);
	} catch {
		return false;
	}

	let current = realRoot;
	let deepestExisting = realRoot;
	const existingSegs: string[] = [];

	for (const seg of segs) {
		current = path.join(current, seg);
		try {
			const st = nodeFs.lstatSync(current);
			if (st.isSymbolicLink()) {
				return false;
			}
			deepestExisting = current;
			existingSegs.push(seg);
		} catch (err: unknown) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				break;
			}
			return false;
		}
	}

	try {
		const realDeepest = nodeFs.realpathSync(deepestExisting);
		const expectedDeepest = path.resolve(realRoot, ...existingSegs);
		if (realDeepest !== expectedDeepest) {
			return false;
		}
	} catch {
		return false;
	}

	return true;
}

/**
 * Shell internal state paths that bypass fs_write approval (JSON and raw
 * binary writes alike). Agent-fs traffic is never exempt.
 */
export function isShellInternalStateWrite(
	rel: string,
	isAgentFs: boolean,
	workspaceRoot?: string,
): boolean {
	if (isAgentFs) return false;
	if (typeof rel !== "string") return false;
	const trimmed = rel.trim();
	// Hardened: absolute paths, backslashes, null bytes, empty segments and
	// parent traversal are never internal-state writes (checked before prefix match).
	if (
		trimmed.length === 0 ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("\\") ||
		trimmed.includes("\0") ||
		trimmed.includes("//") ||
		trimmed.split("/").some((seg) => seg === "..")
	) {
		return false;
	}
	const norm = trimmed.replace(/^\/+/, "");
	const matches =
		norm.startsWith("naia-settings/") ||
		norm.startsWith("naia-adk/naia-settings/") ||
		norm.startsWith("conversations/") ||
		norm.startsWith("naia-adk/conversations/") ||
		norm.startsWith(".ax/") ||
		norm.startsWith("naia-adk/.ax/");
	if (!matches) return false;
	if (workspaceRoot !== undefined) {
		return hasNoSymlinkSegmentsInWorkspace(workspaceRoot, rel);
	}
	return true;
}

/**
 * Strictly internal shell housekeeping remove targets that bypass fs_remove
 * approval on non-agent `/v1/fs/remove-file` and `/v1/fs/remove-dir`.
 * Agent-fs traffic (`/v1/agent/fs/*`) is NEVER exempt.
 */
export function isShellInternalStateRemove(
	rel: string,
	isAgentFs: boolean,
	workspaceRoot?: string,
): boolean {
	if (isAgentFs) return false;
	if (typeof rel !== "string") return false;
	const trimmed = rel.trim();
	if (
		trimmed.length === 0 ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("\\") ||
		trimmed.includes("\0") ||
		trimmed.includes("//") ||
		trimmed.includes("\\") ||
		trimmed.split("/").some((seg) => seg === "." || seg === "..")
	) {
		return false;
	}
	const norm = trimmed.replace(/\/+$/, "");
	const matches =
		norm === "naia-settings/.handoff-tx" ||
		norm.startsWith("naia-settings/.handoff-tx/") ||
		norm === "naia-adk/naia-settings/.handoff-tx" ||
		norm.startsWith("naia-adk/naia-settings/.handoff-tx/") ||
		norm.startsWith("naia-settings/logs/") ||
		norm.startsWith("naia-adk/naia-settings/logs/");
	if (!matches) return false;
	if (workspaceRoot !== undefined) {
		return hasNoSymlinkSegmentsInWorkspace(workspaceRoot, rel);
	}
	return true;
}

// Web-ADK bundle whitelist for the default-workspace bootstrap exemption.
// Exact files at the workspace root (or under an optional `naia-adk/` prefix),
// plus these directory prefixes (relative to the same roots).
const BOOTSTRAP_EXACT_FILES = new Set(["AGENTS.md", "CLAUDE.md", "GEMINI.md", "README.md", "adk.json"]);
const BOOTSTRAP_DIR_PREFIXES = [".agents/", "projects/", "work/", "naia-settings/"];

/**
 * Atomic whitelist gate for default-workspace `naia-adk` bootstrap.
 * JSON `POST /v1/fs/write` only (raw octet-stream is never exempt).
 * `isShellInternalStateWrite` must be evaluated FIRST; this is only consulted
 * when that returns false so `naia-settings/*` keeps its normal overwrite path.
 */
export function isDefaultAdkBootstrapWrite(
	rel: unknown,
	opts: {
		isAgentFs: boolean;
		workspaceSource: "explicit" | "default";
		dataByteLength: number;
		markerExists: (relPath: string) => boolean;
	},
): boolean {
	if (opts.isAgentFs) return false;
	if (opts.workspaceSource !== "default") return false;
	if (typeof rel !== "string") return false;
	if (opts.dataByteLength > MAX_JSON_BODY_BYTES) return false;
	const trimmed = rel.trim();
	if (
		trimmed.length === 0 ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("\\") ||
		trimmed.includes("\0") ||
		trimmed.includes("//") ||
		trimmed.includes("\\") ||
		trimmed.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
	) {
		return false;
	}
	// Bootstrap completes the moment the marker is written — close the exemption window.
	if (opts.markerExists("naia-settings/.web-adk-source.json")) return false;
	if (opts.markerExists(".git")) return false;
	let norm = trimmed;
	if (norm.startsWith("naia-adk/")) norm = norm.slice("naia-adk/".length);
	if (norm.length === 0) return false;
	if (BOOTSTRAP_EXACT_FILES.has(norm)) return true;
	return BOOTSTRAP_DIR_PREFIXES.some((prefix) => norm.startsWith(prefix));
}

/** Discards the remaining request body so a keep-alive socket stays reusable. */
function drainRequestBody(req: IncomingMessage): Promise<void> {
	return new Promise((resolve) => {
		req.on("data", () => {});
		const done = (): void => resolve();
		req.on("end", done);
		req.on("error", done);
		req.resume();
	});
}

/** Best-effort background discard for oversized/rejected uploads (socket will close). */
function discardRequestBodyInBackground(req: IncomingMessage): void {
	try {
		req.on("data", () => {});
		req.on("error", () => {});
		req.resume();
	} catch {
		// ignore — socket teardown path
	}
}

function toLoopbackProbeHost(host: string): string {
	const trimmed = host.trim();
	if (!trimmed || trimmed === "0.0.0.0") return "127.0.0.1";
	if (trimmed === "::" || trimmed === "[::]" || trimmed === "::1" || trimmed === "[::1]") return "[::1]";
	return trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
}

/**
 * Strict file containment for the claude permission bridge: resolves the
 * nearest existing ancestor (new files do not exist yet) and the allowed
 * roots with realpath so a symlink inside the workspace cannot escape it.
 */
async function isFileInsideWorkspaceAllow(
	filePath: string,
	workspaceAllow: string[],
): Promise<boolean> {
	let dir = path.resolve(filePath);
	for (let depth = 0; depth < 32; depth++) {
		try {
			const realDir = await fs.realpath(dir);
			const rest = path.relative(dir, path.resolve(filePath));
			const realFile = path.join(realDir, rest);
			for (const root of workspaceAllow) {
				if (typeof root !== "string" || root.trim().length === 0) continue;
				let realRoot = "";
				try {
					realRoot = await fs.realpath(root.trim());
				} catch {
					continue;
				}
				if (realFile === realRoot || realFile.startsWith(realRoot + path.sep)) {
					return true;
				}
			}
			return false;
		} catch {
			const parent = path.dirname(dir);
			if (parent === dir) return false;
			dir = parent;
		}
	}
	return false;
}

function asTrimmedString(value: unknown, max = 500): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (trimmed.length === 0) return null;
	return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

export interface BridgeServerOptions extends ExecutionManagerOptions {
	opfsSyncStore?: OpfsSyncStore;
	opfsSyncWorkspaces?: Array<{ workspaceId: string; rootDir: string; displayName?: string }>;
	opfsMasterLease?: () => { masterEpoch: number; role?: string; assertActiveMasterLease(): void } | null;
	opfsAccountScoped?: boolean;
	masterStateStore?: MasterStateStore;
	masterAttachmentsStore?: MasterAttachmentsStore;
	masterAttachmentsQuotaBytes?: number;
	bridgeId?: string;
	identity?: BridgeIdentity;
	getRelayClient?: ControlApiOptions["getRelayClient"];
	controlToken?: string;
	controlApiOptions?: ControlApiOptions;
	initialSelectedModel?: string;
	voiceEnabled?: boolean;
	host?: string;
	port?: number;
	allowNonLoopbackBind?: boolean;
	allowedHosts?: string[];
	stateDir: string;
	workspaceDir?: string;
	/** `"explicit"` when `--workspace-allow` was given, `"default"` for Documents/Naia. */
	workspaceSource?: "explicit" | "default";
	extraAllowedOrigins?: string[];
	now?: () => number;
	leaseManager?: LeaseManager;
	/** Owner ID only when this bridge instance itself acquired the lease. */
	leaseOwnerId?: string;
	remoteAuthority?: boolean;
	turnHooks?: TurnMemoryHooks;
	webFetchImpl?: typeof fetch;
	dnsLookupImpl?: WebDnsLookupFn;
	nvidiaSmiRunner?: NvidiaSmiRunner;
	localVoiceBaseUrl?: string;
	allowLanVoice?: boolean;
	localVoiceToken?: string;
	localVoiceFetchImpl?: typeof fetch;
	allowExec?: boolean;
	requireApproval?: boolean;
	approvalCoordinator?: BridgeApprovalCoordinator;
	auditLogPath?: string;
	auditLogger?: AuditLogger;
	localLlmProviders?: LocalLlmProviderConfig[];
	managedLlama?: ManagedLlamaManager;
	managedCatalogUrl?: string;
	allowBrowser?: boolean;
	allowBrowserLoopback?: boolean;
	allowBrowserLan?: boolean;
	allowBrowserLoopbackPorts?: number[];
	browserCdpUrl?: string;
	agentWorkspaceDir?: string;
	adaptersConfigPath?: string;
	webDistDir?: string;
}

export interface RuntimeConfigSnapshot {
	selectedModel?: string;
	voiceEnabled: boolean;
	localVoiceBaseUrl?: string;
	allowLanVoice?: boolean;
	allowLanOpenAi?: boolean;
	allowedHosts?: readonly string[];
	localLlmProviders?: LocalLlmProviderConfig[];
}

export interface BridgeServerHandle {
	server: http.Server;
	host: string;
	port: number;
	identity: BridgeIdentity;
	pairingStore: PairingStore;
	masterStateStore: MasterStateStore;
	masterAttachmentsStore: MasterAttachmentsStore;
	executionManager: ExecutionManager;
	adapterRegistry: CliAdapterRegistry;
	approvalCoordinator: BridgeApprovalCoordinator;
	shellToolsRelay: ShellToolRelayService;
	auditLogger: AuditLogger;
	managedLlama: ManagedLlamaManager;
	leaseManager?: LeaseManager;
	pairingCode: string;
	execAuditLog: ExecAuditEntry[];
	mintStartupBootstrapCode?: (ttlMs?: number) => string;
	getRuntimeConfig(): Readonly<RuntimeConfigSnapshot>;
	updateRuntimeConfig(patch: Partial<RuntimeConfigSnapshot>): Readonly<RuntimeConfigSnapshot>;
	drainAndClose(options?: { graceMs?: number; relayClient?: {
		stopAccepting(): void;
		inFlightCount(): number;
		abortInFlight(): void;
		close(opts?: { abortActive?: boolean }): Promise<void>;
	} }): Promise<{ forcedAbort: boolean }>;
	close: () => Promise<void>;
}

function sendJson(
	res: ServerResponse,
	status: number,
	payload: unknown,
	extraHeaders?: Record<string, string>,
): void {
	if (res.headersSent) return;
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(body, "utf8"),
		...(extraHeaders ?? {}),
	});
	res.end(body);
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
	if (res.writableEnded || res.destroyed) return;
	res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function writeNdjsonEvent(res: ServerResponse, event: string, data: unknown): void {
	if (res.writableEnded || res.destroyed) return;
	res.write(`${JSON.stringify({ event, data })}\n`);
}

const requestResponses = new WeakMap<IncomingMessage, ServerResponse>();

function readJsonBody(
	req: IncomingMessage,
	maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		let overflow = false;
		req.on("data", (chunk: Buffer) => {
			if (overflow) return;
			total += chunk.length;
			if (total > maxBytes) {
				overflow = true;
				req.pause();
				const res = requestResponses.get(req);
				if (res && !res.headersSent) {
					res.setHeader("Connection", "close");
					res.once("finish", () => req.destroy());
					sendJson(res, 413, { error: "payload_too_large", message: "Payload too large" });
				} else req.destroy();
				reject(new Error("payload_too_large"));
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (overflow) return;
			const raw = Buffer.concat(chunks).toString("utf8").trim();
			if (!raw) {
				resolve({});
				return;
			}
			try {
				const parsed: unknown = JSON.parse(raw);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					resolve(parsed as Record<string, unknown>);
				} else {
					reject(new Error("invalid_json"));
				}
			} catch {
				reject(new Error("invalid_json"));
			}
		});
		req.on("error", reject);
	});
}

function extractBearerToken(req: IncomingMessage): string | null {
	const auth = req.headers.authorization;
	if (!auth || typeof auth !== "string") return null;
	const match = auth.match(/^Bearer\s+(.+)$/i);
	if (!match) return null;
	const token = match[1].trim();
	return token.length > 0 ? token : null;
}

export async function createBridgeServer(
	options: BridgeServerOptions,
): Promise<BridgeServerHandle> {
	if (options.initialSelectedModel !== undefined && !validateModelName(options.initialSelectedModel)) {
		throw new Error("Invalid initial selected model");
	}
	const env = options.env ?? process.env;
	const normalizeAllowedHostList = (entries: readonly unknown[], source: string): string[] => {
		const normalizedList: string[] = [];
		const seen = new Set<string>();
		for (const raw of entries) {
			if (typeof raw !== "string") {
				throw new Error(`Invalid ${source} entry`);
			}
			const normalized = normalizeAllowedHost(raw);
			if (!normalized) {
				throw new Error(`Invalid ${source} entry: ${raw}`);
			}
			if (!seen.has(normalized)) {
				seen.add(normalized);
				normalizedList.push(normalized);
			}
		}
		return normalizedList;
	};
	const initialAllowedHosts = normalizeAllowedHostList(
		[
			...parseAllowedHostsEnv(env.NAIA_BRIDGE_ALLOWED_HOSTS),
			...(options.allowedHosts ?? []),
		],
		"allowedHosts",
	);
	const freezeSnapshot = (config: RuntimeConfigSnapshot): Readonly<RuntimeConfigSnapshot> => {
		const providers = config.localLlmProviders?.map((provider) => Object.freeze({ ...provider }));
		if (providers) Object.freeze(providers);
		const allowedHosts = config.allowedHosts !== undefined ? Object.freeze([...config.allowedHosts]) : undefined;
		return Object.freeze({ ...config, allowedHosts, localLlmProviders: providers });
	};
	let runtimeConfig = freezeSnapshot({
		selectedModel: options.initialSelectedModel,
		voiceEnabled: options.voiceEnabled ?? true,
		localVoiceBaseUrl: options.localVoiceBaseUrl,
		allowLanVoice: options.allowLanVoice,
		allowLanOpenAi: options.allowLanOpenAi,
		...(initialAllowedHosts.length > 0 ? { allowedHosts: initialAllowedHosts } : {}),
		localLlmProviders: options.localLlmProviders,
	});
	const updateRuntimeConfig = (patch: Partial<RuntimeConfigSnapshot>): Readonly<RuntimeConfigSnapshot> => {
		if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Invalid runtime config patch");
		const keys = new Set(["selectedModel", "voiceEnabled", "localVoiceBaseUrl", "allowLanVoice", "allowLanOpenAi", "allowedHosts", "localLlmProviders"]);
		for (const key of Object.keys(patch)) if (!keys.has(key)) throw new Error(`Unknown runtime config key: ${key}`);
		const next = { ...runtimeConfig, ...patch };
		if (next.selectedModel !== undefined) {
			if (typeof next.selectedModel !== "string") throw new Error("Invalid selected model");
			if (!next.selectedModel.trim()) next.selectedModel = undefined;
			else if (!validateModelName(next.selectedModel)) throw new Error("Invalid selected model");
		}
		for (const key of ["voiceEnabled", "allowLanVoice", "allowLanOpenAi"] as const) {
			if (next[key] !== undefined && typeof next[key] !== "boolean") throw new Error(`Invalid ${key}`);
		}
		if (typeof next.voiceEnabled !== "boolean") throw new Error("Invalid voiceEnabled");
		const validateUrl = (value: unknown) => {
			if (typeof value !== "string") throw new Error("Invalid endpoint URL");
			let url: URL;
			try { url = new URL(value); } catch { throw new Error("Invalid endpoint URL"); }
			if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || !url.hostname) throw new Error("Invalid endpoint URL");
		};
		if (next.localVoiceBaseUrl !== undefined) validateUrl(next.localVoiceBaseUrl);
		if (patch.allowedHosts !== undefined) {
			if (!Array.isArray(patch.allowedHosts)) throw new Error("Invalid allowedHosts");
			next.allowedHosts = normalizeAllowedHostList(patch.allowedHosts, "allowedHosts");
		}
		if (next.localLlmProviders !== undefined) {
			if (!Array.isArray(next.localLlmProviders)) throw new Error("Invalid local LLM providers");
			for (const provider of next.localLlmProviders) {
				if (!provider || !["ollama", "vllm", "llama.cpp", "lm-studio"].includes(provider.id) || typeof provider.name !== "string") throw new Error("Invalid local LLM provider");
				validateUrl(provider.endpoint);
			}
		}
		runtimeConfig = freezeSnapshot(next);
		return runtimeConfig;
	};
	let bindHost = options.host ?? "127.0.0.1";
	const allowNonLoopback =
		options.allowNonLoopbackBind === true ||
		env.NAIA_BRIDGE_ALLOW_NON_LOOPBACK_BIND === "1" ||
		env.NAIA_BRIDGE_ALLOW_NON_LOOPBACK_BIND === "true";
	if (!isLoopbackBindHost(bindHost) && !allowNonLoopback) {
		throw new Error(
			`Non-loopback bind host '${bindHost}' is forbidden by default; set allowNonLoopbackBind or --allow-non-loopback-bind to override`,
		);
	}

	const requestedPort = options.port ?? 3940;
	const sshAllow = options.sshAllow ?? [];
	const workspaceAllow = options.workspaceAllow ?? [];
	const extraAllowedOrigins = options.extraAllowedOrigins ?? [];
	// Single effective workspace root: explicit workspaceDir wins, then the
	// first non-empty workspaceAllow entry, then the default workspace dir.
	const effectiveWorkspaceDir =
		options.workspaceDir?.trim() ||
		workspaceAllow.find((d) => d.trim().length > 0)?.trim() ||
		resolveDefaultWorkspaceDir(options.stateDir);
	const workspaceSource: "explicit" | "default" =
		options.workspaceSource === "default" ? "default" : "explicit";

	const pairingStore = await PairingStore.create({
		stateDir: options.stateDir,
		now: options.now,
	});
	const { code: pairingCode } = pairingStore.generateCode();
	const bridgeIdentity = options.identity ?? (await loadOrCreateBridgeIdentity(options.stateDir));

	const adapterRegistry = options.adapterRegistry ?? new CliAdapterRegistry();
	const explicitAdaptersConfig = options.adaptersConfigPath?.trim();
	const stateAdaptersConfig = path.join(options.stateDir, "cli-adapters.json");
	const homeDir = env.HOME || env.USERPROFILE || os.homedir();
	const homeAdaptersConfig = path.join(homeDir, ".naia", "adapters.json");
	if (explicitAdaptersConfig) {
		await adapterRegistry.loadFromFile(explicitAdaptersConfig);
	} else {
		let loadedFromState = false;
		try {
			await fs.access(stateAdaptersConfig);
			await adapterRegistry.loadFromFile(stateAdaptersConfig);
			loadedFromState = true;
		} catch {
			// Fall back to ~/.naia/adapters.json (Spec §2.5)
		}
		if (!loadedFromState) {
			await adapterRegistry.loadFromFile(homeAdaptersConfig);
		}
	}

	const approvalCoordinator =
		options.approvalCoordinator ??
		new BridgeApprovalCoordinator({ now: options.now });
	const shellToolsRelay = new ShellToolRelayService({ workspaceAllow, approvalCoordinator, now: options.now });

	const activeChunkUploads = new Map<string, ActiveChunkUpload>();
	const nowMs = () => (options.now ? options.now() : Date.now());
	const cleanupChunkUpload = (key: string): void => {
		const existing = activeChunkUploads.get(key);
		if (!existing) return;
		activeChunkUploads.delete(key);
		try {
			nodeFs.unlinkSync(existing.tmpPath);
		} catch {
			// best-effort temp cleanup
		}
	};
	const evictExpiredChunkUploads = (): void => {
		const cutoff = nowMs() - CHUNK_UPLOAD_TTL_MS;
		for (const [key, state] of activeChunkUploads) {
			if (state.updatedAt < cutoff) {
				cleanupChunkUpload(key);
			}
		}
	};
	const cleanupAllChunkUploads = (): void => {
		for (const key of Array.from(activeChunkUploads.keys())) {
			cleanupChunkUpload(key);
		}
	};

	const auditLogger =
		options.auditLogger ??
		new AuditLogger({
			stateDir: options.stateDir,
			now: options.now,
		});

	const managedLlama =
		options.managedLlama ??
		createManagedLlamaManager({
			stateDir: options.stateDir,
			detectGpus: options.nvidiaSmiRunner ? () => detectLocalGpus(options.nvidiaSmiRunner) : undefined,
			fetchImpl: options.fetchImpl,
			catalogUrl:
				options.managedCatalogUrl ??
				options.env?.NAIA_BRIDGE_CATALOG_URL ??
				process.env.NAIA_BRIDGE_CATALOG_URL,
			env: options.env,
		});

	const getManagedEndpoint = (): string | undefined => {
		const st = managedLlama.getStatus();
		return st.phase === "ready" && st.endpoint ? st.endpoint : undefined;
	};

	const resolveProvidersWithManaged = (
		configuredProviders?: LocalLlmProviderConfig[],
	): LocalLlmProviderConfig[] | undefined => {
		const managedEndpoint = getManagedEndpoint();
		if (!managedEndpoint) return configuredProviders;
		const normalizedManaged = managedEndpoint.replace(/\/v1\/?$/, "");
		const baseList = resolveLocalLlmProviders(options.env, configuredProviders);
		const filtered = baseList.filter(
			(p) =>
				p.endpoint.replace(/\/v1\/?$/, "") !== normalizedManaged &&
				p.id !== "llama.cpp",
		);
		return [
			{ id: "llama.cpp", name: "llama.cpp", endpoint: normalizedManaged },
			...filtered,
		];
	};

	const syncStore = options.opfsSyncStore ?? new OpfsSyncStore();
	for (const ws of options.opfsSyncWorkspaces ?? []) await syncStore.registerWorkspace({ ...ws, displayName: ws.displayName ?? ws.workspaceId });
	const isSyncEnabled = () => syncStore.listWorkspaces().length > 0;
	const syncCommitter = new OpfsSyncJournalCommitter(syncStore);
	for (const ws of syncStore.listWorkspaces()) await syncCommitter.recoverWorkspaceTransactions(ws.workspaceId);
	const accountScoped = options.opfsAccountScoped === true || options.remoteAuthority === true || options.controlApiOptions?.runningConfig?.relayEnabled === true || options.controlApiOptions?.config?.relayEnabled === true;
	const getActiveRelayClient = () =>
		options.getRelayClient?.() ?? options.controlApiOptions?.getRelayClient?.() ?? null;
	let hasPersistedAccountBinding = Boolean(await loadAccountBinding(options.stateDir));
	const resolveMasterLease = options.opfsMasterLease ?? (() => {
		const relay = getActiveRelayClient();
		const status = relay?.getMasterLeaseStatus?.();
		return status && relay?.assertActiveMasterLease ? { masterEpoch: status.masterEpoch, role: status.role, assertActiveMasterLease: () => relay.assertActiveMasterLease!() } : null;
	});
	const syncRoutes = createOpfsSyncRoutes({ store: syncStore, committer: syncCommitter, audit: auditLogger, verify: token => pairingStore.verifyToken(token).valid, accountScoped, master: resolveMasterLease });
	const masterStateStore = options.masterStateStore ?? new MasterStateStore({ stateDir: options.stateDir, now: options.now });
	const masterStateRoutes = createMasterStateRoutes({
		store: masterStateStore,
		pairingStore,
		audit: auditLogger,
		getBridgeId: () => options.bridgeId ?? getActiveRelayClient()?.bridgeId ?? "local",
		accountScoped,
		master: resolveMasterLease,
	});
	const masterAttachmentsStore = options.masterAttachmentsStore ?? new MasterAttachmentsStore({
		stateDir: options.stateDir,
		quotaBytes: options.masterAttachmentsQuotaBytes,
		now: options.now,
	});
	const masterAttachmentsRoutes = createMasterAttachmentsRoutes({
		store: masterAttachmentsStore,
		pairingStore,
		audit: auditLogger,
		accountScoped,
		master: resolveMasterLease,
	});

	const executionManager = new ExecutionManager({
		getDefaultModel: () => runtimeConfig.selectedModel,
		workspaceAllow,
		sshAllow,
		allowLanOpenAi: options.allowLanOpenAi,
		allowAutoApprove: options.allowAutoApprove,
		maxOutputBytes: options.maxOutputBytes,
		maxConcurrency: options.maxConcurrency,
		turnTimeoutMs: options.turnTimeoutMs,
		killGraceMs: options.killGraceMs,
		dnsLookup: options.dnsLookup,
		fetchImpl: options.fetchImpl,
		resolveCliBin: options.resolveCliBin,
		adapterRegistry,
		sshBin: options.sshBin,
		platform: options.platform,
		env: options.env,
		spawnImpl: options.spawnImpl,
		mcpEntrypoint: options.mcpEntrypoint,
		mcpStateDir: options.mcpStateDir ?? options.stateDir,
		allowExec: options.allowExec,
		allowBrowser: options.allowBrowser,
		browserCdpUrl: options.browserCdpUrl,
		approvalCoordinator,
		claudePermissionHelperPath:
			options.claudePermissionHelperPath ?? defaultClaudePermissionHelperPath(),
		permissionHookTimeoutMs: options.permissionHookTimeoutMs,
	});
	const execAuditLog: ExecAuditEntry[] = [];

	let actualPort = requestedPort;
	const uiAssetsHandler = createUiAssetsHandler({ getBoundPort: () => actualPort });
	const webAppAssetsHandler = options.webDistDir
		? createWebAppAssetsHandler({
				webDistDir: options.webDistDir,
				getBoundPort: () => actualPort,
			})
		: undefined;
	const controlEnabled = Boolean(options.controlToken || options.controlApiOptions);
	const controlSessions = controlEnabled ? (options.controlApiOptions?.sessions ?? new ControlSessionManager()) : undefined;
	const controlApi = controlEnabled ? createControlApiHandler({
		...options.controlApiOptions,
		sessions: controlSessions,
		managedLlama: options.controlApiOptions?.managedLlama ?? managedLlama,
		controlToken: options.controlToken ?? options.controlApiOptions?.controlToken,
		getBoundPort: () => actualPort,
		audit: auditLogger,
		pairingStore,
		getOpfsSyncSnapshot: () => isSyncEnabled() ? syncStore.getSyncStatusSnapshot() : null,
		getRuntimeConfig: () => runtimeConfig,
		updateRuntimeConfig,
		activeTurns: () => executionManager.activeCount(),
		pendingApprovals: () => approvalCoordinator.pendingCount(),
		prepareRebind: async (host, port) => {
			const replacement = http.createServer(requestListener);
			await new Promise<void>((resolve, reject) => {
				replacement.once("error", reject);
				replacement.listen(port, host, () => { replacement.off("error", reject); resolve(); });
			});
			return {
				commit: () => {
					const old = server; server = replacement; bindHost = host;
					const address = replacement.address(); if (address && typeof address === "object") actualPort = address.port;
					const loopback = toLoopbackProbeHost(host);
					executionManager.setLoopbackBaseUrl(`http://${loopback}:${actualPort}`);
					old.close(); old.closeIdleConnections?.();
				},
				rollback: () => { replacement.close(); },
			};
		},
		shutdown: options.controlApiOptions?.shutdown ?? (async () => { await drainAndClose(); }),
	}) : undefined;

	const requestListener = (req: IncomingMessage, res: ServerResponse) => {
		requestResponses.set(req, res);
		void handleRequest(req, res).catch(() => {
			if (!res.headersSent) {
				sendJson(res, 500, { error: "internal_error", message: "Internal bridge error" });
			} else if (!res.writableEnded) {
				res.end();
			}
		});
	};
	let server = http.createServer(requestListener);

	const recordAudit = (entry: {
		event: string;
		method: string;
		path: string;
		status: number;
		requestId?: string;
		detail?: unknown;
	}): void => {
		void auditLogger.record(entry).catch(() => {});
	};

	const isKnownAdapter = (id: string): boolean =>
		adapterRegistry.has(id) || BUILTIN_NON_CLI_ADAPTERS.has(id);

	async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const reqId = crypto.randomUUID();
		res.setHeader("X-Request-Id", reqId);
		if (controlApi && (req.method === "GET" || req.method === "HEAD") && req.url === "/favicon.ico") {
			if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
				sendJson(res, 403, { error: "loopback_only" });
				return;
			}
			if (!validateHostHeader(req.headers.host, "127.0.0.1", actualPort)) {
				sendJson(res, 403, { error: "invalid_host" });
				return;
			}
			res.writeHead(204, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
			res.end();
			return;
		}
		if (
			webAppAssetsHandler &&
			shouldHandleWebAppAssetRequest(req.method, req.url)
		) {
			await webAppAssetsHandler(req, res);
			return;
		}
		if (controlApi && /^\/ui(?:\/|\?|$)/.test(req.url ?? "")) {
			await uiAssetsHandler(req, res);
			return;
		}
		if (controlApi && /^\/v1\/control(?:\/|\?|$)/.test(req.url ?? "")) {
			await controlApi(req, res);
			return;
		}

		// [H1] Strict Host header check (DNS rebinding defense)
		if (!validateHostHeader(req.headers.host, bindHost, actualPort, runtimeConfig.allowedHosts ?? [])) {
			sendJson(res, 403, { error: "forbidden_host", message: "Invalid Host header" });
			return;
		}

		// [H1] Strict Origin check
		const originCheck = validateOriginHeader(req.headers.origin, extraAllowedOrigins);
		if (!originCheck.allowed) {
			sendJson(res, 403, { error: "forbidden_origin", message: "Origin not allowed" });
			return;
		}

		// [H2] PNA + CORP + CORS headers
		applyCorsPnaHeaders(res, originCheck.origin);

		const method = (req.method ?? "GET").toUpperCase();
		if (method === "OPTIONS") {
			res.writeHead(204);
			res.end();
			return;
		}

		let url: URL;
		try {
			const urlHost =
				bindHost.includes(":") && !bindHost.startsWith("[") ? `[${bindHost}]` : bindHost;
			url = new URL(req.url ?? "/", `http://${urlHost}:${actualPort}`);
		} catch {
			sendJson(res, 400, { error: "invalid_url", message: "Malformed request URL" });
			return;
		}

		// [H2] Forbid query-string ?token= authentication everywhere
		if (url.searchParams.has("token")) {
			sendJson(res, 401, {
				error: "query_token_forbidden",
				message: "Query-string token authentication is forbidden; use Authorization: Bearer",
			});
			return;
		}

		const pathname = url.pathname;

		// Public: GET /health and GET /v1/health (no sensitive paths, codes, or tokens)
		if (method === "GET" && (pathname === "/health" || pathname === "/v1/health")) {
			const adapters = await detectAdapters({
				resolveCliBin: options.resolveCliBin,
				adapterRegistry,
				sshAllow,
			});
			const workspaceReady = workspaceAllow.length > 0;
			let adkAutoSeedEligible = false;
			if (workspaceSource === "default") {
				try {
					adkAutoSeedEligible =
						!nodeFs.existsSync(path.join(effectiveWorkspaceDir, "naia-settings/.web-adk-source.json")) &&
						!nodeFs.existsSync(path.join(effectiveWorkspaceDir, "AGENTS.md")) &&
						!nodeFs.existsSync(path.join(effectiveWorkspaceDir, ".git"));
				} catch {
					adkAutoSeedEligible = false;
				}
			}
			const activeRelay = getActiveRelayClient();
			sendJson(res, 200, {
				ok: true,
				version: BRIDGE_VERSION,
				bridgeId: activeRelay?.bridgeId ?? options.bridgeId ?? bridgeIdentity.bridgeId,
				accountBound: Boolean(activeRelay?.isAccountBound?.() || hasPersistedAccountBinding),
				shellToolsProtocol: SHELL_TOOLS_PROTOCOL_VERSION,
				stateProtocolVersion: BRIDGE_STATE_PROTOCOL_VERSION,
				stateSchemaVersion: BRIDGE_STATE_SCHEMA_VERSION,
				adapters: adapters.map((a) => ({ id: a.id, available: a.available })),
				pairedCount: pairingStore.pairedCount(),
				requiresPairing: pairingStore.pairedCount() === 0,
				capabilities: BRIDGE_CAPABILITIES.filter(
					(c) => (workspaceReady || c !== "workspace_fs") && (isSyncEnabled() || c !== "opfs_sync"),
				),
				workspaceAllow: { count: workspaceAllow.length, first: workspaceAllow[0] ?? null },
				workspaceSource,
				adkAutoSeedEligible,
				ready: workspaceReady,
				...(workspaceReady ? {} : { reasons: ["workspace_not_configured"] }),
			});
			return;
		}

		// Public: POST /v1/pair/exchange
		if (method === "POST" && (pathname === "/v1/pair/exchange" || pathname === "/v1/pair")) {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const code = typeof body.code === "string" ? body.code : "";
			const clientIp = req.socket.remoteAddress ?? "unknown";
			const deviceName = typeof body.deviceName === "string" ? body.deviceName : undefined;
			const platform =
				body.platform === "pc" ||
				body.platform === "mobile" ||
				body.platform === "web" ||
				body.platform === "edge"
					? body.platform
					: undefined;
			const scopes = platform === "edge" ? [...EDGE_PAIRING_SCOPES] : undefined;
			const result = await pairingStore.exchangeCode(
				code,
				clientIp,
				scopes,
				deviceName || platform ? { deviceName, platform } : undefined,
			);
			if (!result.ok) {
				await auditLogger.record({
					event: "pair_exchange_failed",
					method,
					path: pathname,
					status: result.status,
					requestId: reqId,
					detail: { clientIp, error: result.code, code },
				});
				sendJson(res, result.status, { error: result.code, message: result.message });
				return;
			}
			await auditLogger.record({
				event: "pair_exchange_ok",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: { clientIp, tokenId: result.tokenId, token: result.token, code },
			});
			sendJson(res, 200, {
				token: result.token,
				tokenId: result.tokenId,
				expiresAt: result.expiresAt,
			});
			return;
		}

		// Internal: claude PreToolUse helper (loopback-only + per-turn token).
		// Never uses the paired Bearer; a leaked helper token is single-turn
		// and loopback-bound, and every gated tool is re-validated here.
		const shellError = (err: unknown) => {
			if (err instanceof ShellToolRelayError) return sendJson(res, err.status, { error: err.code, message: err.message });
			const tooLarge = err instanceof Error && err.message === "payload_too_large";
			sendJson(res, tooLarge ? 413 : 400, { error: tooLarge ? "payload_too_large" : "invalid_request", message: tooLarge ? "Payload too large" : "Invalid request" });
		};
		const auditShellError = (event: string, err: unknown, detail: Record<string, unknown> = {}) => {
			const error = err instanceof ShellToolRelayError ? err.code : err instanceof Error && err.message === "payload_too_large" ? "payload_too_large" : "invalid_request";
			const status = err instanceof ShellToolRelayError ? err.status : error === "payload_too_large" ? 413 : 400;
			recordAudit({ event, method, path: pathname, status, requestId: reqId, detail: { ...detail, error } });
		};
		const invokeShell = async (turnRequestId: string, ownerTokenId: string, body: Record<string, unknown>) => {
			if (body.approvalToken === undefined && typeof req.headers["x-naia-approval-token"] === "string") body.approvalToken = req.headers["x-naia-approval-token"];
			if (body.idempotencyKey === undefined && typeof req.headers["idempotency-key"] === "string") body.idempotencyKey = req.headers["idempotency-key"];
			const ac = new AbortController();
			const onReqClose = () => { if (!req.complete) ac.abort(); };
			const onResClose = () => { if (!res.writableFinished) ac.abort(); };
			req.on("close", onReqClose); res.on("close", onResClose);
			try {
				const result = await shellToolsRelay.invokeTool({ turnRequestId, ownerTokenId, request: body as unknown as ShellToolInvokeRequest, signal: ac.signal });
				let status = 200;
				if ("status" in result) { status = 202; executionManager.trackPermissionApproval(turnRequestId, result.approvalId); executionManager.emitPermissionApprovalRequest(turnRequestId, result); }
				else if (!result.ok) status = result.error?.code === "tool_timeout" ? 504 : result.error?.code === "shell_disconnected" ? 502 : result.error?.code === "tool_canceled" ? 499 : 200;
				recordAudit({ event: "shell_tool_invoke", method, path: pathname, status, requestId: reqId, detail: { turnRequestId, tool: typeof body.tool === "string" ? body.tool : undefined, error: result.error?.code } });
				sendJson(res, status, result);
			} catch (err) { auditShellError("shell_tool_invoke", err, { turnRequestId, tool: typeof body.tool === "string" ? body.tool : undefined }); shellError(err); } finally { req.off("close", onReqClose); res.off("close", onResClose); }
		};
		if ((method === "GET" && pathname === "/v1/internal/shell-tools") || (method === "POST" && pathname === "/v1/internal/shell-tools/invoke")) {
			if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) { if (method === "POST") auditShellError("shell_tool_invoke", new ShellToolRelayError(403, "forbidden_scope")); sendJson(res, 403, { error: "forbidden_scope", message: "Loopback only" }); return; }
			const token = req.headers["x-naia-turn-token"];
			const turn = executionManager.resolveTurnToken(typeof token === "string" ? token : "", method === "GET" ? "shell_tools_read" : "shell_tools_invoke");
			if (!turn) { if (method === "POST") auditShellError("shell_tool_invoke", new ShellToolRelayError(401, "unauthorized")); sendJson(res, 401, { error: "unauthorized", message: "Invalid turn token" }); return; }
			if (method === "GET") { const catalog = shellToolsRelay.getTurnCatalog(turn.requestId); if (!catalog) sendJson(res, 503, { error: "shell_unavailable", message: "No shell tool catalog for turn" }); else sendJson(res, 200, catalog); return; }
			let body: Record<string, unknown> = {};
			try { body = await readJsonBody(req, MAX_SHELL_TOOL_ARGS_BYTES + 16384); const owner = shellToolsRelay.getTurnOwner(turn.requestId); if (!owner) throw new ShellToolRelayError(503, "shell_unavailable"); await invokeShell(turn.requestId, owner, body); } catch (err) { auditShellError("shell_tool_invoke", err, { tool: typeof body.tool === "string" ? body.tool : undefined }); shellError(err); }
			return;
		}
		if (
			(method === "POST" && pathname === "/v1/internal/claude-permission/request") ||
			(method === "GET" && pathname === "/v1/internal/claude-permission/status")
		) {
			if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
				sendJson(res, 403, { error: "forbidden", message: "Loopback only" });
				return;
			}
			const permHeader = req.headers["x-naia-permission-token"];
			const permToken = typeof permHeader === "string" ? permHeader.trim() : "";
			const permRequestId = permToken
				? executionManager.resolvePermissionToken(permToken)
				: null;
			if (!permRequestId) {
				sendJson(res, 401, {
					error: "unauthorized",
					message: "Invalid permission token",
				});
				return;
			}
			if (method === "GET") {
				let approvalId: string | null = null;
				try {
					const url = new URL(req.url ?? "", "http://127.0.0.1");
					approvalId = asTrimmedString(url.searchParams.get("approvalId"), 128);
				} catch {
					approvalId = null;
				}
				const record = approvalId ? approvalCoordinator.get(approvalId) : null;
				if (!record || record.tokenId !== `claude-perm:${permRequestId}`) {
					sendJson(res, 404, {
						error: "approval_not_found",
						message: "Approval not found",
					});
					return;
				}
				sendJson(res, 200, { approvalId: record.approvalId, status: record.status });
				return;
			}
			let permBody: Record<string, unknown>;
			try {
				permBody = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const toolName = asTrimmedString(permBody.toolName, 64) ?? "";
			const toolClass = classifyClaudeHookTool(toolName);
			const summary = asTrimmedString(permBody.summary, 500) ?? `${toolName} 승인 요청`;
			const filePath = asTrimmedString(permBody.filePath, 1024);
			const command = asTrimmedString(permBody.command, 1024);

			// Server-side re-gating: helper gating is advisory, this is enforcing.
			let gateReason: string | null = null;
			if (!toolName || toolClass === "other") {
				gateReason = "승인할 수 없는 도구입니다.";
			} else if (
				toolClass === "exec" &&
				!isExecEnabled({ allowExec: options.allowExec, env: options.env })
			) {
				gateReason =
					"로컬 명령 실행이 꺼져 있습니다. " +
					"쓰기·명령을 쓰려면 --allow-exec 로 브리지를 다시 실행하세요.";
			} else if (
				toolClass === "browser" &&
				!isBrowserEnabled({ allowBrowser: options.allowBrowser, env: options.env })
			) {
				gateReason =
					"로컬 브라우저 제어가 꺼져 있습니다. " +
					"웹 가져오기를 쓰려면 --allow-browser 로 브리지를 다시 실행하세요.";
			} else if (filePath) {
				const lexicalOk = isPathInsideWorkspaceAllow(filePath, workspaceAllow);
				const strictOk =
					lexicalOk && (await isFileInsideWorkspaceAllow(filePath, workspaceAllow));
				if (!strictOk) {
					gateReason =
						"작업 폴더 밖에는 쓸 수 없습니다. " +
						"브리지 작업 폴더 안의 경로로 다시 시도하세요.";
				}
			}
			if (gateReason) {
				await recordAudit({
					event: "claude_permission_denied",
					method,
					path: pathname,
					status: 200,
					requestId: reqId,
					detail: { tool: toolName, turnRequestId: permRequestId },
				});
				sendJson(res, 200, { denied: true, reason: gateReason });
				return;
			}

			let riskTier: "standard" | "destructive" = "standard";
			if (toolClass === "exec" && command) {
				const firstToken = command.split(/\s+/)[0] ?? "";
				if (classifyExecRiskTier(normalizeCommandBasename(firstToken)) === "destructive") {
					riskTier = "destructive";
				}
			}
			const pending = approvalCoordinator.createApproval({
				tool: `claude:${toolName}`,
				summary: redactSecretString(summary),
				digest: computeApprovalDigest({
					tokenId: `claude-perm:${permRequestId}`,
					method: "HOOK",
					path: pathname,
					body: { toolName, filePath, command, summary },
				}),
				cwd: workspaceAllow[0],
				riskTier,
				tokenId: `claude-perm:${permRequestId}`,
			});
			executionManager.trackPermissionApproval(permRequestId, pending.approvalId);
			const delivered = executionManager.emitPermissionApprovalRequest(permRequestId, {
				approvalId: pending.approvalId,
				challengeId: pending.challengeId,
				approvalCode: pending.approvalCode,
				tool: pending.tool,
				summary: pending.summary,
				riskTier: pending.riskTier,
				expiresAt: pending.expiresAt,
			});
			await recordAudit({
				event: "claude_permission_request",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: {
					approvalId: pending.approvalId,
					tool: pending.tool,
					turnRequestId: permRequestId,
				},
			});
			if (!delivered) {
				// Turn already ended: fail closed, leave nothing pending.
				approvalCoordinator.cancel(pending.approvalId);
				sendJson(res, 200, {
					denied: true,
					reason: "대화 턴이 이미 끝났습니다. 다시 시도하세요.",
				});
				return;
			}
			sendJson(res, 200, {
				approvalId: pending.approvalId,
				challengeId: pending.challengeId,
				approvalCode: pending.approvalCode,
				status: pending.status,
				tool: pending.tool,
				summary: pending.summary,
				riskTier: pending.riskTier,
				expiresAt: pending.expiresAt,
			});
			return;
		}

		// All remaining endpoints require Authorization: Bearer [H1, H2, H3]
		const bearer = extractBearerToken(req);
		const verifiedToken = bearer ? pairingStore.verifyToken(bearer) : { valid: false };
		const isMasterStateRoute = pathname === "/v1/master-state" || pathname.startsWith("/v1/master-state/");
		const isAttachmentsRoute = pathname === "/v1/attachments" || pathname.startsWith("/v1/attachments/");
		const isDirectChallengeRoute = pathname === "/v1/direct/challenge";
		if (!bearer || !verifiedToken.valid) {
			if ((isMasterStateRoute || isAttachmentsRoute || isDirectChallengeRoute) && bearer && pairingStore.isRevokedToken(bearer)) {
				sendJson(res, 403, { error: "device_revoked", message: "Device token has been revoked" });
				return;
			}
			sendJson(res, 401, { error: "unauthorized", message: "Valid Bearer token required" });
			return;
		}
		const tokenId = verifiedToken.tokenId ?? "paired";
		const tokenScopes = verifiedToken.scopes ?? [];
		const isEdgeOnlyToken =
			verifiedToken.platform === "edge" ||
			(tokenScopes.length > 0 && tokenScopes.every((scope) => scope === "edge:clock"));
		const isEdgeAllowedRoute =
			(method === "GET" && pathname === "/v1/edge/clock/sync") ||
			(method === "POST" && pathname === "/v1/edge/clock/turn") ||
			(method === "POST" && pathname === "/v1/pair/revoke");
		if (isEdgeOnlyToken && !isEdgeAllowedRoute) {
			recordAudit({
				event: "edge_scope_denied",
				method,
				path: pathname,
				status: 403,
				requestId: reqId,
				detail: { tokenId },
			});
			sendJson(res, 403, {
				error: "forbidden_scope",
				message: "Edge device token is restricted to /v1/edge/* endpoints",
			});
			return;
		}
		if (method === "GET" && pathname === "/v1/edge/clock/sync") {
			if (!tokenScopes.includes("edge:clock") && !tokenScopes.includes("chat:stream")) {
				sendJson(res, 403, { error: "forbidden_scope", message: "Missing edge:clock scope" });
				return;
			}
			const nowMs = options.now ? options.now() : Date.now();
			const payload = buildEdgeClockSyncPayload({
				bridgeId: bridgeIdentity.bridgeId,
				nowMs,
				chatReady:
					resolveLocalLlmProviders(
						options.env,
						resolveProvidersWithManaged(runtimeConfig.localLlmProviders),
					).length > 0 || Boolean(runtimeConfig.selectedModel),
				voiceTtsReady: Boolean(runtimeConfig.voiceEnabled),
			});
			sendJson(res, 200, payload, { "Cache-Control": "no-store" });
			return;
		}
		if (method === "POST" && pathname === "/v1/edge/clock/turn") {
			if (!tokenScopes.includes("edge:clock") && !tokenScopes.includes("chat:stream")) {
				sendJson(res, 403, { error: "forbidden_scope", message: "Missing edge:clock scope" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req, MAX_EDGE_TURN_BODY_BYTES);
			} catch (err) {
				if (err instanceof Error && err.message === "payload_too_large") {
					if (!res.headersSent) {
						sendJson(res, 413, { error: "payload_too_large", message: "Payload too large" });
					}
					return;
				}
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const validated = validateEdgeClockTurnRequest(body, validateModelName);
			if (!validated.ok) {
				sendJson(res, 400, { error: validated.error, message: validated.message });
				return;
			}
			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);
			let completion: { model: string; content: string };
			try {
				completion = await requestLocalLlmChatCompletion(
					{
						messages: [
							{ role: "system", content: EDGE_CLOCK_SYSTEM_PROMPT },
							{ role: "user", content: validated.value.text },
						],
						maxTokens: 180,
						model: validated.value.model,
					},
					{
						allowLanOpenAi: runtimeConfig.allowLanOpenAi,
						dnsLookup: options.dnsLookup,
						fetchImpl: options.fetchImpl,
						env: options.env,
						providers: resolveProvidersWithManaged(runtimeConfig.localLlmProviders),
						defaultModel: () => runtimeConfig.selectedModel,
						signal: connAbort.signal,
					},
				);
			} catch (err) {
				if (err instanceof LocalLlmError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "local_llm_failed", message: "Local LLM request failed" });
				}
				return;
			} finally {
				res.off("close", onClose);
			}

			const formatted = formatEdgeClockReply(completion.content, validated.value.maxCaptionChars);
			let audio: EdgeClockAudioPayload | undefined;
			let audioUnavailableReason: EdgeClockTurnResponse["audioUnavailableReason"];
			if (validated.value.wantAudio) {
				if (!runtimeConfig.voiceEnabled) {
					audioUnavailableReason = "voice_disabled";
				} else {
					const relayed = await relayLocalVoiceSpeech(
						{
							input: formatted.caption || formatted.fullText,
							responseFormat: "wav",
						},
						{
							voiceBaseUrl: runtimeConfig.localVoiceBaseUrl,
							allowLanVoice: runtimeConfig.allowLanVoice,
							localVoiceToken: options.localVoiceToken,
							fetchImpl: options.localVoiceFetchImpl ?? options.fetchImpl,
						},
					);
					if (!relayed.ok || !relayed.audioBytes) {
						audioUnavailableReason = "voice_relay_failed";
					} else if (relayed.audioBytes.byteLength > MAX_EDGE_AUDIO_BYTES) {
						audioUnavailableReason = "audio_too_large";
					} else {
						audio = {
							contentType: relayed.contentType,
							base64: relayed.audioBytes.toString("base64"),
							byteLength: relayed.audioBytes.byteLength,
						};
					}
				}
			}

			recordAudit({
				event: "edge_clock_turn",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: {
					tokenId,
					expression: formatted.expression,
					wantAudio: validated.value.wantAudio,
					hasAudio: Boolean(audio),
				},
			});

			const turnResponse: EdgeClockTurnResponse = {
				protocolVersion: EDGE_CLOCK_PROTOCOL_VERSION,
				turnId: `edg_${crypto.randomBytes(12).toString("hex")}`,
				model: completion.model,
				caption: formatted.caption,
				fullText: formatted.fullText,
				truncated: formatted.truncated,
				expression: formatted.expression,
				expressionCode: formatted.expressionCode,
				serverEpochMs: options.now ? options.now() : Date.now(),
				...(audio ? { audio } : {}),
				...(audioUnavailableReason ? { audioUnavailableReason } : {}),
			};
			sendJson(res, 200, turnResponse, { "Cache-Control": "no-store" });
			return;
		}
		if (method === "POST" && isDirectChallengeRoute) {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req, 4096);
			} catch (err) {
				if (err instanceof Error && err.message === "payload_too_large") {
					if (!res.headersSent) {
						sendJson(res, 413, { error: "payload_too_large", message: "Payload too large" });
					}
					return;
				}
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const unknownFields = Object.keys(body).filter((key) => key !== "nonce");
			if (unknownFields.length > 0) {
				sendJson(res, 400, {
					error: "invalid_request",
					message: `Unknown field(s): ${unknownFields.join(", ")}`,
				});
				return;
			}
			let nonce: string;
			if (body.nonce !== undefined) {
				if (!isValidDirectChallengeNonce(body.nonce)) {
					sendJson(res, 400, {
						error: "invalid_nonce",
						message: "nonce must be 32..128 hexadecimal characters",
					});
					return;
				}
				nonce = body.nonce;
			} else {
				nonce = crypto.randomBytes(32).toString("hex");
			}
			const ts = options.now ? options.now() : Date.now();
			const masterEpoch = resolveMasterLease()?.masterEpoch ?? 0;
			try {
				const challenge = createDirectChallengeResponse({
					identity: bridgeIdentity,
					nonce,
					ts,
					masterEpoch,
				});
				recordAudit({
					event: "direct_challenge",
					method,
					path: pathname,
					status: 200,
					requestId: reqId,
					detail: { tokenId, bridgeId: challenge.bridgeId, masterEpoch: challenge.masterEpoch },
				});
				sendJson(res, 200, challenge);
			} catch (err) {
				const code = err instanceof DirectChallengeError ? err.code : "invalid_request";
				const message = err instanceof Error ? err.message : "Failed to sign direct challenge";
				sendJson(res, 400, { error: code, message });
			}
			return;
		}
		if (pathname === "/v1/sync" || pathname.startsWith("/v1/sync/")) { await syncRoutes(req, res, url, { tokenId, scopes: tokenScopes, bearer }); return; }
		if (isMasterStateRoute) { await masterStateRoutes(req, res, url, { tokenId, scopes: tokenScopes, bearer }); return; }
		if (isAttachmentsRoute) { await masterAttachmentsRoutes(req, res, url, { tokenId, scopes: tokenScopes, bearer }); return; }
		const requireScope = (scope: PairingTokenScope): boolean => { if (tokenScopes.includes(scope)) return true; sendJson(res, 403, { error: "forbidden_scope", message: `Missing ${scope} scope` }); return false; };
		if (method === "POST" && pathname === "/v1/shell-tools/catalog") {
			if (!requireScope("shell_tools:register")) { auditShellError("shell_tool_catalog_refresh", new ShellToolRelayError(403, "forbidden_scope")); return; }
			try { const body = await readJsonBody(req); const id = body.turnRequestId ?? body.requestId; if (typeof id !== "string") throw new Error("invalid_request"); const result = shellToolsRelay.updateTurnCatalog({ turnRequestId: id, ownerTokenId: tokenId, catalog: body.catalog ?? body.shellTools, allowBrowser: isBrowserEnabled({ allowBrowser: options.allowBrowser, env: options.env }) }); recordAudit({ event: "shell_tool_catalog_refresh", method, path: pathname, status: 200, requestId: reqId, detail: { turnRequestId: id } }); sendJson(res, 200, result); } catch (err) { auditShellError("shell_tool_catalog_refresh", err); shellError(err); } return;
		}
		const shellCallback = /^\/v1\/shell-tools\/(stc_[a-f0-9]{24})\/(chunk|result)$/.exec(pathname);
		if (method === "POST" && shellCallback) {
			const event = shellCallback[2] === "chunk" ? "shell_tool_chunk" : "shell_tool_result"; const callId = shellCallback[1];
			if (!requireScope("shell_tools:result")) { auditShellError(event, new ShellToolRelayError(403, "forbidden_scope"), { callId }); return; }
			try { const body = await readJsonBody(req, shellCallback[2] === "chunk" ? MAX_SHELL_TOOL_CHUNK_BYTES + 8192 : MAX_SHELL_TOOL_RESULT_BYTES + 16384); if (shellCallback[2] === "chunk") { const result = shellToolsRelay.submitChunk({ ownerTokenId: tokenId, callId, chunk: body as unknown as ShellToolStreamChunk }); sendJson(res, 200, { ok: true, ...result }); } else { shellToolsRelay.submitResult({ ownerTokenId: tokenId, callId, result: body as unknown as ShellToolResultEnvelope }); sendJson(res, 200, { ok: true }); } recordAudit({ event, method, path: pathname, status: 200, requestId: reqId, detail: { callId } }); } catch (err) { auditShellError(event, err, { callId }); shellError(err); } return;
		}
		if (method === "POST" && pathname === "/v1/shell-tools/invoke") {
			if (!requireScope("shell_tools:invoke")) { auditShellError("shell_tool_invoke", new ShellToolRelayError(403, "forbidden_scope")); return; }
			let body: Record<string, unknown> = {};
			try { body = await readJsonBody(req, MAX_SHELL_TOOL_ARGS_BYTES + 16384); shellToolsRelay.checkReplay({ tokenId, timestamp: body.timestamp as number, nonce: body.nonce as string }); const target = shellToolsRelay.findActiveTurnForOwner(tokenId, typeof body.clientSessionId === "string" ? body.clientSessionId : undefined); if (!target) throw new ShellToolRelayError(503, "shell_unavailable"); await invokeShell(target, tokenId, body); } catch (err) { auditShellError("shell_tool_invoke", err, { tool: typeof body.tool === "string" ? body.tool : undefined }); shellError(err); } return;
		}

		// POST /v1/pair/revoke
		if (method === "POST" && pathname === "/v1/pair/revoke") {
			await pairingStore.revokeToken(bearer);
			recordAudit({
				event: "pair_revoke",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: { tokenId },
			});
			sendJson(res, 200, { ok: true });
			return;
		}

		// POST /v1/account/bind — bind bridge to a Naia account and register as auto-master on relay
		if (method === "POST" && pathname === "/v1/account/bind") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const accountToken = validateAccountToken(body.accountToken);
			if (!accountToken) {
				recordAudit({
					event: "account_bind_failed",
					method,
					path: pathname,
					status: 400,
					requestId: reqId,
					detail: { tokenId, error: "invalid_account_token" },
				});
				sendJson(res, 400, {
					error: "invalid_account_token",
					message: "A valid printable ASCII accountToken (<= 4096 bytes) is required",
				});
				return;
			}
			const deviceName = sanitizeAccountDeviceName(body.deviceName);
			const platform = sanitizeAccountPlatform(body.platform);
			await saveAccountBinding(options.stateDir, {
				accountToken,
				deviceName,
				platform,
			});
			hasPersistedAccountBinding = true;
			const activeRelay = getActiveRelayClient();
			activeRelay?.bindAccount?.({ accountToken, deviceName, platform });
			const resolvedBridgeId = activeRelay?.bridgeId ?? options.bridgeId ?? bridgeIdentity.bridgeId;
			recordAudit({
				event: "account_bind",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: { tokenId, bridgeId: resolvedBridgeId, deviceName, platform, relayActive: Boolean(activeRelay) },
			});
			sendJson(res, 200, {
				ok: true,
				bound: true,
				bridgeId: resolvedBridgeId,
				deviceName,
				platform,
				relayActive: Boolean(activeRelay),
			});
			return;
		}

		// POST /v1/account/unbind — remove persisted account binding and clear relay account registration
		if (method === "POST" && pathname === "/v1/account/unbind") {
			await deleteAccountBinding(options.stateDir);
			hasPersistedAccountBinding = false;
			const activeRelay = getActiveRelayClient();
			activeRelay?.unbindAccount?.();
			const resolvedBridgeId = activeRelay?.bridgeId ?? options.bridgeId ?? bridgeIdentity.bridgeId;
			recordAudit({
				event: "account_unbind",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: { tokenId, bridgeId: resolvedBridgeId },
			});
			sendJson(res, 200, {
				ok: true,
				bound: false,
				bridgeId: resolvedBridgeId,
			});
			return;
		}

		// Approvals state machine endpoints: GET /v1/approvals/:id, POST /v1/approvals/:id/{decision,resolve,cancel}
		const approvalMatch = /^\/v1\/approvals\/([A-Za-z0-9_-]+)(?:\/(decision|resolve|cancel))?$/.exec(
			pathname,
		);
		if (approvalMatch) {
			const approvalId = approvalMatch[1];
			const action = approvalMatch[2];
			if (method === "GET" && !action) {
				const record = approvalCoordinator.get(approvalId);
				if (!record) {
					sendJson(res, 404, { error: "approval_not_found", message: "Approval not found" });
					return;
				}
				sendJson(res, 200, {
					approvalId: record.approvalId,
					challengeId: record.challengeId,
					status: record.status,
					tool: record.tool,
					summary: record.summary,
					riskTier: record.riskTier,
					createdAt: record.createdAt,
					expiresAt: record.expiresAt,
					...(record.resolvedAt !== undefined ? { resolvedAt: record.resolvedAt } : {}),
					...(record.decision ? { decision: record.decision } : {}),
				});
				return;
			}
			if (method === "POST" && (action === "decision" || action === "resolve")) {
				if (!requireScope("approvals:decide")) return;
				let body: Record<string, unknown>;
				try {
					body = await readJsonBody(req);
				} catch {
					sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
					return;
				}
				const decision = body.decision as ApprovalDecision;
				const approvalCode =
					typeof body.approvalCode === "string" ? body.approvalCode : undefined;
				const scope =
					body.scope === "once" || body.scope === "session_exact"
						? (body.scope as ApprovalScope)
						: undefined;
				const result = approvalCoordinator.decide(approvalId, {
					decision,
					approvalCode,
					scope,
				});
				recordAudit({
					event: "approval_decision",
					method,
					path: pathname,
					status: result.httpStatus,
					requestId: reqId,
					detail: {
						approvalId,
						decision,
						status: result.status,
						approved: result.approved,
						approvalToken: result.approvalToken,
					},
				});
				if (!result.ok) {
					sendJson(res, result.httpStatus, {
						ok: false,
						error: result.error ?? "approval_decision_failed",
						status: result.status,
						approvalId,
					});
					return;
				}
				sendJson(res, 200, {
					ok: true,
					approvalId: result.approvalId,
					status: result.status,
					approved: result.approved,
					...(result.approvalToken ? { approvalToken: result.approvalToken } : {}),
				});
				return;
			}
			if (method === "POST" && action === "cancel") {
				const result = approvalCoordinator.cancel(approvalId);
				recordAudit({
					event: "approval_cancel",
					method,
					path: pathname,
					status: result.httpStatus,
					requestId: reqId,
					detail: { approvalId, status: result.status },
				});
				if (!result.ok) {
					sendJson(res, result.httpStatus, {
						ok: false,
						error: result.error ?? "approval_cancel_failed",
						status: result.status,
						approvalId,
					});
					return;
				}
				sendJson(res, 200, {
					ok: true,
					approvalId: result.approvalId,
					status: result.status,
				});
				return;
			}
		}

		// GET /v1/adapters (and alias GET /v1/cli/adapters)
		if (method === "GET" && (pathname === "/v1/adapters" || pathname === "/v1/cli/adapters")) {
			const adapters = await detectAdapters({
				resolveCliBin: options.resolveCliBin,
				adapterRegistry,
				sshAllow,
			});
			sendJson(res, 200, {
				adapters: adapters.map((a) =>
					a.kind === "cli" ? { ...a, auth: executionManager.getAuthState(a.id) } : a,
				),
				sshTargets: [...sshAllow],
			});
			return;
		}

		// GET /v1/models?adapter=<id>&endpoint=...
		if (method === "GET" && pathname === "/v1/models") {
			const adapterParam = (url.searchParams.get("adapter") ?? "agy").trim();
			if (!isKnownAdapter(adapterParam)) {
				sendJson(res, 400, {
					error: "invalid_adapter",
					message: `Unsupported adapter '${adapterParam}'`,
				});
				return;
			}
			const managedEndpoint =
				adapterParam === "local-openai" ? getManagedEndpoint() : undefined;
			const endpointParam = url.searchParams.get("endpoint")?.trim() || managedEndpoint;
			const listed = await listAdapterModels({
				adapter: adapterParam as AdapterId,
				endpoint: endpointParam,
				allowLanOpenAi: runtimeConfig.allowLanOpenAi,
				resolveCliBin: options.resolveCliBin,
				fetchImpl: options.fetchImpl,
			});
			sendJson(res, 200, {
				adapter: adapterParam,
				source: listed.source,
				models: listed.models,
			});
			return;
		}

		// GET /v1/hardware — host GPU inventory + local voice engine (VoxCPM2) readiness
		if (method === "GET" && pathname === "/v1/hardware") {
			const config = runtimeConfig;
			const [gpus, voiceEngine] = await Promise.all([
				detectLocalGpus(options.nvidiaSmiRunner),
				config.voiceEnabled ? probeLocalVoiceEngine({
					voiceBaseUrl: config.localVoiceBaseUrl,
					allowLanVoice: config.allowLanVoice,
					localVoiceToken: options.localVoiceToken,
					fetchImpl: options.localVoiceFetchImpl ?? options.fetchImpl,
				}) : Promise.resolve({ reachable: false, ttsReady: false, url: config.localVoiceBaseUrl ?? "http://127.0.0.1:8910", error: "voice_disabled" }),
			]);
			const recommendations = recommendLocalModelsForGpus(gpus, {
				systemRamGb: Math.round(os.totalmem() / (1024 ** 3)),
				platform: process.platform,
				arch: process.arch,
			});
			const recommendedModels = url.searchParams.get("include_llm") === "1"
				? { ...recommendations, installStatus: matchRecommendedModelsAgainstProviders(recommendations.models,
					await discoverLocalLlmProviders({ probeTimeoutMs: 800, allowLanOpenAi: config.allowLanOpenAi, dnsLookup: options.dnsLookup, env: options.env, providers: config.localLlmProviders, fetchImpl: options.fetchImpl })) }
				: recommendations;
			sendJson(res, 200, {
				gpus,
				gpuCount: gpus.length,
				voiceEngine,
				recommendedModels,
			});
			return;
		}

		// POST /v1/voice/speech — relay TTS synthesis to local VoxCPM2 voice engine
		if (method === "POST" && pathname === "/v1/voice/speech") {
			const config = runtimeConfig;
			if (!config.voiceEnabled) {
				sendJson(res, 503, { error: "voice_disabled" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req, 16 * 1024 * 1024);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const input = typeof body.input === "string" ? body.input : "";
			const refAudioBase64 =
				typeof body.ref_audio_base64 === "string" &&
				body.ref_audio_base64.trim().length > 0
					? body.ref_audio_base64
					: typeof body.reference_audio_base64 === "string" &&
						  body.reference_audio_base64.trim().length > 0
						? body.reference_audio_base64
						: undefined;
			const referenceSha256 =
				typeof body.reference_sha256 === "string" &&
				body.reference_sha256.trim().length > 0
					? body.reference_sha256.trim()
					: undefined;
			const relayed = await relayLocalVoiceSpeech(
				{
					input,
					voice: typeof body.voice === "string" ? body.voice : undefined,
					model: typeof body.model === "string" ? body.model : undefined,
					responseFormat:
						typeof body.response_format === "string"
							? body.response_format
							: undefined,
					refAudioBase64,
					referenceSha256,
					refAudioUrl:
						typeof body.ref_audio_url === "string"
							? body.ref_audio_url
							: undefined,
					gpuIndex:
						typeof body.gpu_index === "number" ? body.gpu_index : undefined,
				},
				{
					voiceBaseUrl: config.localVoiceBaseUrl,
					allowLanVoice: config.allowLanVoice,
					localVoiceToken: options.localVoiceToken,
					fetchImpl: options.localVoiceFetchImpl ?? options.fetchImpl,
				},
			);
			if (!relayed.ok || !relayed.audioBytes) {
				sendJson(res, relayed.status, {
					error: "local_voice_relay_failed",
					message: relayed.error ?? "Local voice synthesis failed",
				});
				return;
			}
			if (!res.headersSent) {
				res.writeHead(200, {
					"Content-Type": relayed.contentType,
					"Content-Length": relayed.audioBytes.byteLength,
					"Cache-Control": "no-store",
				});
				res.end(relayed.audioBytes);
			}
			return;
		}

		// PUT /v1/voice/reference — upload custom reference voice WAV to local VoxCPM2 voice engine
		if (method === "PUT" && pathname === "/v1/voice/reference") {
			const config = runtimeConfig;
			if (!config.voiceEnabled) {
				sendJson(res, 503, { error: "voice_disabled" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req, 16 * 1024 * 1024);
			} catch (err) {
				if (err instanceof Error && err.message === "payload_too_large") {
					return;
				}
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const audioBase64 =
				typeof body.audio_base64 === "string" && body.audio_base64.trim().length > 0
					? body.audio_base64.trim()
					: typeof body.ref_audio_base64 === "string" &&
						  body.ref_audio_base64.trim().length > 0
						? body.ref_audio_base64.trim()
						: typeof body.reference_audio_base64 === "string" &&
							  body.reference_audio_base64.trim().length > 0
							? body.reference_audio_base64.trim()
							: "";
			if (!audioBase64) {
				sendJson(res, 400, {
					error: "empty_audio_base64",
					message: "Expected non-empty audio_base64",
				});
				return;
			}
			const uploaded = await uploadLocalVoiceReference(audioBase64, {
				voiceBaseUrl: config.localVoiceBaseUrl,
				allowLanVoice: config.allowLanVoice,
				localVoiceToken: options.localVoiceToken,
				fetchImpl: options.localVoiceFetchImpl ?? options.fetchImpl,
			});
			if (!uploaded.ok) {
				sendJson(res, uploaded.status, {
					error: "local_voice_reference_failed",
					message: uploaded.error ?? "Local voice reference upload failed",
				});
				return;
			}
			sendJson(res, 200, { ok: true, voice: "naia-current" });
			return;
		}

		// GET /v1/lease?ownerId=...
		if (method === "GET" && pathname === "/v1/lease") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			const ownerId = url.searchParams.get("ownerId")?.trim() ?? "";
			const remoteAuthority =
				options.remoteAuthority === true ||
				url.searchParams.get("remoteAuthority") === "1" ||
				url.searchParams.get("remoteAuthority") === "true";
			const status = options.leaseManager.getLeaseStatus({
				selfOwnerId: ownerId,
				remoteAuthority,
			});
			sendJson(res, 200, status);
			return;
		}

		// POST /v1/lease/acquire
		if (method === "POST" && pathname === "/v1/lease/acquire") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const ownerId = typeof body.ownerId === "string" ? body.ownerId.trim() : "";
			if (!ownerId) {
				sendJson(res, 400, { error: "missing_owner_id", message: "ownerId is required" });
				return;
			}
			const role = typeof body.role === "string" ? body.role : undefined;
			const ttlMs = typeof body.ttlMs === "number" ? body.ttlMs : undefined;
			const result = await options.leaseManager.acquireLease({ ownerId, role, ttlMs });
			sendJson(res, result.acquired ? 200 : 409, result);
			return;
		}

		// POST /v1/lease/renew
		if (method === "POST" && pathname === "/v1/lease/renew") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const ownerId = typeof body.ownerId === "string" ? body.ownerId.trim() : "";
			if (!ownerId) {
				sendJson(res, 400, { error: "missing_owner_id", message: "ownerId is required" });
				return;
			}
			const ttlMs = typeof body.ttlMs === "number" ? body.ttlMs : undefined;
			const result = await options.leaseManager.renewLease({ ownerId, ttlMs });
			sendJson(res, result.renewed ? 200 : 409, result);
			return;
		}

		// POST /v1/lease/release
		if (method === "POST" && pathname === "/v1/lease/release") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const ownerId = typeof body.ownerId === "string" ? body.ownerId.trim() : "";
			if (!ownerId) {
				sendJson(res, 400, { error: "missing_owner_id", message: "ownerId is required" });
				return;
			}
			const result = await options.leaseManager.releaseLease({ ownerId });
			sendJson(res, result.released ? 200 : 409, result);
			return;
		}

		// POST /v1/web/search
		if (method === "POST" && pathname === "/v1/web/search") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}
			for (const key of Object.keys(body)) {
				if (!WEB_SEARCH_ALLOWED_FIELDS.has(key)) {
					sendJson(res, 400, { error: "unknown_field", message: `Unknown field: ${key}` });
					return;
				}
			}
			const query = typeof body.query === "string" ? body.query : "";
			if (!query.trim()) {
				sendJson(res, 400, { error: "empty_query", message: "query is required" });
				return;
			}
			if (
				body.limit !== undefined &&
				(typeof body.limit !== "number" || !Number.isFinite(body.limit))
			) {
				sendJson(res, 400, { error: "invalid_limit", message: "limit must be a finite number" });
				return;
			}
			try {
				const result = await localWebSearch(query, {
					limit: body.limit as number | undefined,
					fetchImpl: options.webFetchImpl,
				});
				sendJson(res, 200, result);
			} catch (err) {
				if (err instanceof WebToolError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "web_search_failed", message: "Local web search failed" });
				}
			}
			return;
		}

		// POST /v1/web/fetch
		if (method === "POST" && pathname === "/v1/web/fetch") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}
			for (const key of Object.keys(body)) {
				if (!WEB_FETCH_ALLOWED_FIELDS.has(key)) {
					sendJson(res, 400, { error: "unknown_field", message: `Unknown field: ${key}` });
					return;
				}
			}
			const targetUrl = typeof body.url === "string" ? body.url : "";
			if (!targetUrl.trim()) {
				sendJson(res, 400, { error: "invalid_url", message: "url is required" });
				return;
			}
			if (
				body.maxChars !== undefined &&
				(typeof body.maxChars !== "number" || !Number.isFinite(body.maxChars))
			) {
				sendJson(res, 400, {
					error: "invalid_max_chars",
					message: "maxChars must be a finite number",
				});
				return;
			}
			try {
				const result = await localWebFetch(targetUrl, {
					maxChars: body.maxChars as number | undefined,
					fetchImpl: options.webFetchImpl,
					lookupImpl: options.dnsLookupImpl,
				});
				sendJson(res, 200, result);
			} catch (err) {
				if (err instanceof WebToolError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "web_fetch_failed", message: "Local web fetch failed" });
				}
			}
			return;
		}

		// Local workspace filesystem endpoints (/v1/fs/*) & isolated agent filesystem (/v1/agent/fs/*) — Bearer auth + root jail enforced
		if (pathname.startsWith("/v1/fs/") || pathname.startsWith("/v1/agent/fs/")) {
			const isAgentFs = pathname.startsWith("/v1/agent/fs/");
			// Direct human-initiated Explorer actions (authenticated paired Bearer token +
			// workspace jail + traversal checks still enforced) bypass agent approval ONLY
			// on non-agent /v1/fs/* endpoints. /v1/agent/fs/* ALWAYS requires approval.
			const isDirectUserFsAction =
				!isAgentFs &&
				typeof req.headers["x-naia-user-action"] === "string" &&
				req.headers["x-naia-user-action"].trim() === "1";
			if (isAgentFs && workspaceAllow.length === 0) {
				sendJson(res, 403, {
					error: "workspace_not_configured",
					message: "No workspace directories are configured (--workspace-allow is required)",
				});
				return;
			}
			const fsPath = isAgentFs ? `/v1${pathname.slice("/v1/agent".length)}` : pathname;
			const workspaceRoot = isAgentFs
				? (options.agentWorkspaceDir ?? path.join(options.stateDir, "agent-workspace"))
				: effectiveWorkspaceDir;
			const checkFsApproval = async (
				action: string,
				summary: string,
				bodyForDigest: Record<string, unknown>,
				riskTier: "standard" | "destructive" = "standard",
				beforeSend202?: () => Promise<void>,
			): Promise<boolean> => {
				if (options.requireApproval !== true) return true;
				if (isDirectUserFsAction) return true;
				const digest = computeApprovalDigest({
					tokenId,
					method,
					path: pathname,
					body: bodyForDigest,
				});
				const approvalHeader = req.headers["x-naia-approval-token"];
				const approvalToken =
					typeof approvalHeader === "string" ? approvalHeader.trim() : "";
				const hasGrant =
					(approvalToken && approvalCoordinator.consumeApprovalToken(approvalToken, digest)) ||
					(riskTier !== "destructive" &&
						approvalCoordinator.hasSessionGrant({
							tokenId,
							tool: action,
							commandBasename: action,
							cwd: workspaceRoot,
						}));
				if (hasGrant) {
					return true;
				}
				const pending = approvalCoordinator.createApproval({
					tool: action,
					summary,
					digest,
					cwd: workspaceRoot,
					riskTier,
					tokenId,
					commandBasename: action,
				});
				await auditLogger.record({
					event: isAgentFs ? "agent_fs_approval_required" : "fs_approval_required",
					method,
					path: pathname,
					status: 202,
					requestId: reqId,
					detail: { approvalId: pending.approvalId, action },
				});
				await beforeSend202?.();
				sendJson(res, 202, {
					error: isAgentFs ? "agent_fs_approval_required" : "fs_approval_required",
					approvalId: pending.approvalId,
					challengeId: pending.challengeId,
					approvalCode: pending.approvalCode,
					status: pending.status,
					tool: pending.tool,
					summary: pending.summary,
					riskTier: pending.riskTier,
					digest: pending.digest,
					expiresAt: pending.expiresAt,
				});
				return false;
			};
			try {
				if (method === "GET" && fsPath === "/v1/fs/read") {
					const rel = url.searchParams.get("path") ?? "";
					const format = (url.searchParams.get("format") ?? "").toLowerCase();
					const wantsRaw =
						format === "raw" ||
						String(req.headers.accept ?? "").includes("application/octet-stream");
					if (wantsRaw) {
						const offsetParam = url.searchParams.get("offset");
						const lengthParam = url.searchParams.get("length");
						const hasSliceParams = offsetParam !== null || lengthParam !== null;
						let sliceOffset = 0;
						let sliceLength = 0;
						if (hasSliceParams) {
							if (offsetParam !== null) {
								if (!/^\d+$/.test(offsetParam)) {
									sendJson(res, 400, {
										error: "invalid_slice_params",
										message: "offset must be a non-negative integer",
									});
									return;
								}
								sliceOffset = Number(offsetParam);
								if (!Number.isSafeInteger(sliceOffset) || sliceOffset < 0) {
									sendJson(res, 400, {
										error: "invalid_slice_params",
										message: "offset must be a safe non-negative integer",
									});
									return;
								}
							}
							if (lengthParam === null || !/^\d+$/.test(lengthParam)) {
								sendJson(res, 400, {
									error: "invalid_slice_params",
									message: "length must be a positive integer",
								});
								return;
							}
							sliceLength = Number(lengthParam);
							if (
								!Number.isSafeInteger(sliceLength) ||
								sliceLength < 1 ||
								sliceLength > MAX_RAW_FS_CHUNK_BYTES
							) {
								sendJson(res, 400, {
									error: "invalid_slice_params",
									message: `length must be between 1 and ${MAX_RAW_FS_CHUNK_BYTES}`,
								});
								return;
							}
						}
						const target = resolveSafeWorkspacePath(workspaceRoot, rel);
						let fd: number;
						try {
							fd = nodeFs.openSync(target, nodeFs.constants.O_RDONLY | noFollowFlag);
						} catch (err: unknown) {
							const code = (err as NodeJS.ErrnoException)?.code;
							if (code === "ELOOP") {
								throw new WorkspaceFsError(
									403,
									"symlink_escape_forbidden",
									"Reading through symlinks is forbidden",
								);
							}
							if (code === "ENOENT" || code === "EISDIR") {
								sendJson(res, 404, { error: "file_not_found", message: "File not found" });
								return;
							}
							throw err;
						}
						let st: nodeFs.Stats;
						try {
							st = nodeFs.fstatSync(fd);
						} catch (err: unknown) {
							try {
								nodeFs.closeSync(fd);
							} catch {
								// ignore close failure — surfacing the original error
							}
							throw err;
						}
						if (!st.isFile()) {
							nodeFs.closeSync(fd);
							sendJson(res, 404, { error: "file_not_found", message: "File not found" });
							return;
						}
						if (hasSliceParams) {
							if (sliceOffset >= st.size) {
								nodeFs.closeSync(fd);
								res.writeHead(200, {
									"Content-Type": "application/octet-stream",
									"Content-Length": 0,
									"X-Naia-File-Size": String(st.size),
									"X-Naia-Slice-Offset": String(sliceOffset),
								});
								res.end();
								return;
							}
							const readLen = Math.min(sliceLength, st.size - sliceOffset);
							const sliceBuf = Buffer.allocUnsafe(readLen);
							let bytesRead = 0;
							try {
								while (bytesRead < readLen) {
									const n = nodeFs.readSync(
										fd,
										sliceBuf,
										bytesRead,
										readLen - bytesRead,
										sliceOffset + bytesRead,
									);
									if (n <= 0) break;
									bytesRead += n;
								}
							} finally {
								nodeFs.closeSync(fd);
							}
							const outBuf =
								bytesRead === readLen ? sliceBuf : sliceBuf.subarray(0, bytesRead);
							res.writeHead(200, {
								"Content-Type": "application/octet-stream",
								"Content-Length": outBuf.byteLength,
								"X-Naia-File-Size": String(st.size),
								"X-Naia-Slice-Offset": String(sliceOffset),
							});
							res.end(outBuf);
							return;
						}
						if (st.size <= MAX_RAW_FS_ETAG_BYTES) {
							let rawBuf: Buffer;
							try {
								rawBuf = nodeFs.readFileSync(fd);
							} finally {
								nodeFs.closeSync(fd);
							}
							const rawSha = sha256Hex(rawBuf);
							res.writeHead(200, {
								"Content-Type": "application/octet-stream",
								"Content-Length": rawBuf.byteLength,
								"X-Naia-File-Size": String(st.size),
								ETag: `"${rawSha}"`,
							});
							res.end(rawBuf);
							return;
						}
						res.writeHead(200, {
							"Content-Type": "application/octet-stream",
							"Content-Length": st.size,
							"X-Naia-File-Size": String(st.size),
						});
						const readStream = nodeFs.createReadStream("", { fd, autoClose: true });
						res.on("close", () => readStream.destroy());
						readStream.on("error", () => {
							if (!res.writableEnded) {
								try {
									res.destroy();
								} catch {
									// ignore — socket teardown path
								}
							}
						});
						readStream.pipe(res);
						return;
					}
					const buf = workspaceReadBytes(workspaceRoot, rel);
					if (buf === null) {
						res.setHeader("ETag", '"absent"');
						sendJson(res, 200, { ok: true, found: false, sha256: null });
					} else {
						const sha256 = sha256Hex(buf);
						res.setHeader("ETag", `"${sha256}"`);
						sendJson(res, 200, {
							ok: true,
							found: true,
							dataBase64: buf.toString("base64"),
							sha256,
						});
					}
					return;
				}
				if (method === "GET" && fsPath === "/v1/fs/exists") {
					const rel = url.searchParams.get("path") ?? "";
					sendJson(res, 200, {
						ok: true,
						exists: workspaceExists(workspaceRoot, rel),
					});
					return;
				}
				if (method === "GET" && fsPath === "/v1/fs/list") {
					const rel = url.searchParams.get("path") ?? "";
					const items = workspaceListItems(workspaceRoot, rel);
					sendJson(res, 200, {
						ok: true,
						entries: items.map((item) => item.name),
						items,
					});
					return;
				}
				if ((method === "POST" || method === "PUT") && fsPath === "/v1/fs/write-chunk") {
					const contentType = String(req.headers["content-type"] ?? "")
						.split(";")[0]
						.trim()
						.toLowerCase();
					if (contentType !== "application/octet-stream") {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, 415, {
							error: "unsupported_media_type",
							message: "Chunked uploads require Content-Type: application/octet-stream",
						});
						return;
					}
					const rel = url.searchParams.get("path") ?? "";
					const lengthHeader = req.headers["content-length"];
					const lengthText = Array.isArray(lengthHeader) ? lengthHeader[0] : lengthHeader;
					if (typeof lengthText !== "string" || !/^\d+$/.test(lengthText)) {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, 411, {
							error: "length_required",
							message: "Content-Length header is required for chunked writes",
						});
						return;
					}
					const contentLength = Number(lengthText);
					const uploadIdParam = url.searchParams.get("uploadId");
					const offsetParam = url.searchParams.get("offset");
					const finalParam = url.searchParams.get("final");
					if (
						uploadIdParam === null ||
						!CHUNK_UPLOAD_ID_RE.test(uploadIdParam) ||
						offsetParam === null ||
						!/^\d+$/.test(offsetParam) ||
						(finalParam !== "0" && finalParam !== "1")
					) {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, 400, {
							error: "invalid_chunk_params",
							message: "Invalid uploadId, offset, or final query parameter",
						});
						return;
					}
					const chunkOffset = Number(offsetParam);
					if (!Number.isSafeInteger(chunkOffset) || chunkOffset < 0) {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, 400, {
							error: "invalid_chunk_params",
							message: "offset must be a safe non-negative integer",
						});
						return;
					}
					if (contentLength > MAX_RAW_FS_CHUNK_BYTES) {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, 413, {
							error: "payload_too_large",
							message: `Chunk exceeds ${MAX_RAW_FS_CHUNK_BYTES} bytes`,
						});
						return;
					}
					let target: string;
					let canonical: {
						isCanonical: boolean;
						fileName: "work-ledger.json" | "schedule.json" | null;
					};
					try {
						target = resolveSafeWorkspacePath(workspaceRoot, rel);
						canonical = inspectCanonicalAxWriteTarget(workspaceRoot, rel, target, isAgentFs);
					} catch (preErr) {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						throw preErr;
					}
					if (canonical.isCanonical) {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, 428, {
							error: "ax_cas_required",
							message: "Canonical .ax JSON writes require CAS, not chunked uploads",
						});
						return;
					}
					const writeAction = isAgentFs ? "agent_fs_write" : "fs_write";
					const exempt = isShellInternalStateWrite(rel, isAgentFs, workspaceRoot);
					if (
						!exempt &&
						!(await checkFsApproval(
							writeAction,
							`Write ${isAgentFs ? "agent " : ""}file ${rel.slice(0, 120)}`,
							{ path: rel, bytes: contentLength, uploadId: uploadIdParam, offset: chunkOffset },
							"standard",
							async () => {
								if (contentLength <= RAW_FS_DRAIN_BYTES) {
									await drainRequestBody(req);
								} else {
									res.setHeader("Connection", "close");
									discardRequestBodyInBackground(req);
								}
							},
						))
					) {
						return;
					}
					evictExpiredChunkUploads();
					const uploadKey = `${isAgentFs ? "agent" : "ws"}:${uploadIdParam}`;
					let state: ActiveChunkUpload;
					let fd: number;
					if (chunkOffset === 0) {
						if (activeChunkUploads.has(uploadKey)) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 409, {
								error: "upload_already_exists",
								message: "Chunked upload already initialized",
							});
							return;
						}
						if (activeChunkUploads.size >= MAX_CONCURRENT_CHUNK_UPLOADS) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 429, {
								error: "too_many_uploads",
								message: "Too many concurrent chunked uploads",
							});
							return;
						}
						nodeFs.mkdirSync(path.dirname(target), { recursive: true });
						const realRoot = nodeFs.realpathSync(workspaceRoot);
						const realParent = nodeFs.realpathSync(path.dirname(target));
						if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 403, {
								error: "symlink_escape_forbidden",
								message: "Parent escapes workspace root",
							});
							return;
						}
						const tmpPath = path.join(path.dirname(target), `.naia-chunk-tmp-${uploadIdParam}`);
						try {
							fd = nodeFs.openSync(
								tmpPath,
								nodeFs.constants.O_WRONLY |
									nodeFs.constants.O_CREAT |
									nodeFs.constants.O_EXCL |
									noFollowFlag,
								0o600,
							);
						} catch (err: unknown) {
							if ((err as NodeJS.ErrnoException)?.code === "ELOOP") {
								throw new WorkspaceFsError(
									403,
									"symlink_escape_forbidden",
									"Writing through symlinks is forbidden",
								);
							}
							throw err;
						}
						state = {
							tokenId,
							isAgentFs,
							rel,
							target,
							tmpPath,
							bytesWritten: 0,
							hasher: crypto.createHash("sha256"),
							updatedAt: nowMs(),
						};
						activeChunkUploads.set(uploadKey, state);
					} else {
						const existingUpload = activeChunkUploads.get(uploadKey);
						if (!existingUpload) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 404, {
								error: "upload_not_found",
								message: "Chunked upload session not found or expired",
							});
							return;
						}
						if (
							existingUpload.tokenId !== tokenId ||
							existingUpload.rel !== rel ||
							existingUpload.isAgentFs !== isAgentFs
						) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 403, {
								error: "upload_mismatch",
								message: "Chunked upload owner or path mismatch",
							});
							return;
						}
						if (chunkOffset !== existingUpload.bytesWritten) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 409, {
								error: "upload_offset_mismatch",
								message: `Expected offset ${existingUpload.bytesWritten}, got ${chunkOffset}`,
							});
							return;
						}
						if (existingUpload.bytesWritten + contentLength > MAX_RAW_FS_WRITE_BYTES) {
							cleanupChunkUpload(uploadKey);
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 413, {
								error: "payload_too_large",
								message: "Chunked write exceeds the 260 MiB limit",
							});
							return;
						}
						state = existingUpload;
						try {
							fd = nodeFs.openSync(
								state.tmpPath,
								nodeFs.constants.O_WRONLY | nodeFs.constants.O_APPEND | noFollowFlag,
							);
						} catch (err: unknown) {
							cleanupChunkUpload(uploadKey);
							if ((err as NodeJS.ErrnoException)?.code === "ELOOP") {
								throw new WorkspaceFsError(
									403,
									"symlink_escape_forbidden",
									"Writing through symlinks is forbidden",
								);
							}
							throw err;
						}
					}
					let chunkBytes = 0;
					const chunkError: { failed: { status: number; error: string; message: string } | null } = {
						failed: null,
					};
					try {
						await new Promise<void>((resolve, reject) => {
							let ended = false;
							req.on("data", (chunk: Buffer) => {
								if (chunkError.failed) return;
								chunkBytes += chunk.length;
								if (
									chunkBytes > contentLength ||
									chunkBytes > MAX_RAW_FS_CHUNK_BYTES ||
									state.bytesWritten + chunkBytes > MAX_RAW_FS_WRITE_BYTES
								) {
									chunkError.failed = {
										status: 413,
										error: "payload_too_large",
										message: "Chunk body exceeded allowed size",
									};
									return;
								}
								try {
									state.hasher.update(chunk);
									let pos = 0;
									while (pos < chunk.length) {
										pos += nodeFs.writeSync(fd, chunk, pos, chunk.length - pos);
									}
								} catch (err: unknown) {
									reject(err instanceof Error ? err : new Error(String(err)));
								}
							});
							req.on("end", () => {
								ended = true;
								try {
									nodeFs.closeSync(fd);
								} catch (err: unknown) {
									reject(err instanceof Error ? err : new Error(String(err)));
									return;
								}
								resolve();
							});
							req.on("error", (err: Error) => reject(err));
							req.on("close", () => {
								if (!ended) {
									const premature = new Error("request_closed_prematurely");
									(premature as NodeJS.ErrnoException).code = "PREMATURE_CLOSE";
									reject(premature);
								}
							});
						});
					} catch (err: unknown) {
						try {
							nodeFs.closeSync(fd);
						} catch {
							// already closed
						}
						cleanupChunkUpload(uploadKey);
						if ((err as NodeJS.ErrnoException)?.code === "PREMATURE_CLOSE") {
							throw new WorkspaceFsError(
								400,
								"incomplete_body",
								"Uploaded chunk bytes do not match Content-Length",
							);
						}
						throw new WorkspaceFsError(500, "workspace_fs_error", "Chunked upload failed");
					}
					if (chunkError.failed !== null) {
						const failure = chunkError.failed;
						cleanupChunkUpload(uploadKey);
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, failure.status, { error: failure.error, message: failure.message });
						return;
					}
					if (chunkBytes !== contentLength) {
						cleanupChunkUpload(uploadKey);
						sendJson(res, 400, {
							error: "incomplete_body",
							message: "Uploaded chunk bytes do not match Content-Length",
						});
						return;
					}
					state.bytesWritten += chunkBytes;
					state.updatedAt = nowMs();
					if (finalParam === "0") {
						sendJson(res, 200, {
							ok: true,
							uploadId: uploadIdParam,
							offset: state.bytesWritten,
						});
						return;
					}
					try {
						const tmpStat = nodeFs.lstatSync(state.tmpPath);
						if (tmpStat.isSymbolicLink()) {
							cleanupChunkUpload(uploadKey);
							throw new WorkspaceFsError(
								403,
								"symlink_escape_forbidden",
								"Writing through symlinks is forbidden",
							);
						}
						const realRoot = nodeFs.realpathSync(workspaceRoot);
						const realParent = nodeFs.realpathSync(path.dirname(state.target));
						if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
							cleanupChunkUpload(uploadKey);
							throw new WorkspaceFsError(
								403,
								"symlink_escape_forbidden",
								"Parent escapes workspace root",
							);
						}
						try {
							const targetStat = nodeFs.lstatSync(state.target);
							if (targetStat.isSymbolicLink()) {
								cleanupChunkUpload(uploadKey);
								throw new WorkspaceFsError(
									403,
									"symlink_escape_forbidden",
									"Writing through symlinks is forbidden",
								);
							}
						} catch (err: unknown) {
							if (err instanceof WorkspaceFsError) throw err;
							if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
						}
						nodeFs.renameSync(state.tmpPath, state.target);
						activeChunkUploads.delete(uploadKey);
					} catch (err: unknown) {
						cleanupChunkUpload(uploadKey);
						if (err instanceof WorkspaceFsError) throw err;
						throw err;
					}
					const sha256 = state.hasher.digest("hex");
					res.setHeader("ETag", `"${sha256}"`);
					recordAudit({
						event: writeAction,
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { path: rel, bytes: state.bytesWritten, chunked: true },
					});
					sendJson(res, 200, {
						ok: true,
						path: rel,
						bytes: state.bytesWritten,
						sha256,
					});
					return;
				}
				if ((method === "POST" || method === "PUT") && fsPath === "/v1/fs/write") {
					if (url.searchParams.get("uploadId") !== null) {
						res.setHeader("Connection", "close");
						discardRequestBodyInBackground(req);
						sendJson(res, 400, {
							error: "chunked_upload_requires_write_chunk",
							message: "Chunked uploads must use POST /v1/fs/write-chunk",
						});
						return;
					}
					const ifNoneMatchHeader = normalizeEtagToken(req.headers["if-none-match"]);
					const ifMatchHeader = normalizeEtagToken(req.headers["if-match"]);
					const resolveAxWorkspaceRoot = (relPath: string): string => {
						const realRoot = nodeFs.realpathSync(workspaceRoot);
						const trimmed = relPath.trim();
						if (trimmed.startsWith("naia-adk/")) {
							const subDir = path.join(realRoot, "naia-adk");
							let st: nodeFs.Stats | null = null;
							try {
								st = nodeFs.lstatSync(subDir);
							} catch (err: unknown) {
								if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
							}
							if (st) {
								if (st.isSymbolicLink() || !st.isDirectory()) {
									throw new WorkspaceFsError(
										403,
										"symlink_escape_forbidden",
										"naia-adk directory must not be a symlink",
									);
								}
							} else {
								nodeFs.mkdirSync(subDir, { recursive: false });
							}
							const realSub = nodeFs.realpathSync(subDir);
							if (realSub !== subDir) {
								throw new WorkspaceFsError(
									403,
									"symlink_escape_forbidden",
									"naia-adk directory escapes workspace root",
								);
							}
							return realSub;
						}
						return realRoot;
					};
					const contentType = String(req.headers["content-type"] ?? "")
						.split(";")[0]
						.trim()
						.toLowerCase();
					if (contentType === "application/octet-stream") {
						const rel = url.searchParams.get("path") ?? "";
						const wantsCreateOnly = ifNoneMatchHeader === "*";
						const expectedSha = ifMatchHeader;
						if (wantsCreateOnly && expectedSha !== null) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 400, {
								error: "conflicting_preconditions",
								message: "Cannot combine If-None-Match: * with If-Match",
							});
							return;
						}
						const lengthHeader = req.headers["content-length"];
						const lengthText = Array.isArray(lengthHeader) ? lengthHeader[0] : lengthHeader;
						if (typeof lengthText !== "string" || !/^\d+$/.test(lengthText)) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 411, {
								error: "length_required",
								message: "Content-Length header is required for raw writes",
							});
							return;
						}
						const contentLength = Number(lengthText);
						if (contentLength > MAX_RAW_FS_WRITE_BYTES) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 413, {
								error: "payload_too_large",
								message: "Raw write exceeds the 260 MiB limit",
							});
							return;
						}
						// Pre-validate containment and canonical symlink aliases before any approval or I/O.
						let target: string;
						let canonical: {
							isCanonical: boolean;
							fileName: "work-ledger.json" | "schedule.json" | null;
						};
						try {
							target = resolveSafeWorkspacePath(workspaceRoot, rel);
							canonical = inspectCanonicalAxWriteTarget(workspaceRoot, rel, target, isAgentFs);
						} catch (preErr) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							throw preErr;
						}
						if (canonical.isCanonical && !wantsCreateOnly && expectedSha === null) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 428, {
								error: "ax_cas_required",
								message:
									"Canonical .ax JSON writes require If-Match or If-None-Match: *",
							});
							return;
						}
						const writeAction = isAgentFs ? "agent_fs_write" : "fs_write";
						const exempt = isShellInternalStateWrite(rel, isAgentFs, workspaceRoot);
						if (
							!exempt &&
							!(await checkFsApproval(
								writeAction,
								`Write ${isAgentFs ? "agent " : ""}file ${rel.slice(0, 120)}`,
								{ path: rel, bytes: contentLength },
								"standard",
								async () => {
									if (contentLength <= RAW_FS_DRAIN_BYTES) {
										await drainRequestBody(req);
									} else {
										res.setHeader("Connection", "close");
										discardRequestBodyInBackground(req);
									}
								},
							))
						) {
							return;
						}
						nodeFs.mkdirSync(path.dirname(target), { recursive: true });
						const realRoot = nodeFs.realpathSync(workspaceRoot);
						const realParent = nodeFs.realpathSync(path.dirname(target));
						if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, 403, {
								error: "symlink_escape_forbidden",
								message: "Parent escapes workspace root",
							});
							return;
						}
						inspectCanonicalAxWriteTarget(workspaceRoot, rel, target, isAgentFs);
						const tmpPath = path.join(path.dirname(target), `.naia-tmp-${crypto.randomUUID()}`);
						let fd: number;
						try {
							fd = nodeFs.openSync(
								tmpPath,
								nodeFs.constants.O_WRONLY |
									nodeFs.constants.O_CREAT |
									nodeFs.constants.O_EXCL |
									noFollowFlag,
								0o600,
							);
						} catch (err: unknown) {
							if ((err as NodeJS.ErrnoException)?.code === "ELOOP") {
								throw new WorkspaceFsError(
									403,
									"symlink_escape_forbidden",
									"Writing through symlinks is forbidden",
								);
							}
							throw err;
						}
						const uploadHasher = crypto.createHash("sha256");
						const writeChunk = (chunk: Buffer): void => {
							uploadHasher.update(chunk);
							let offset = 0;
							while (offset < chunk.length) {
								offset += nodeFs.writeSync(fd, chunk, offset, chunk.length - offset);
							}
						};
						const cleanupTmp = (): void => {
							try {
								nodeFs.unlinkSync(tmpPath);
							} catch {
								// ignore cleanup failure — an error response is already on its way
							}
						};
						let writtenBytes = 0;
						const uploadState: {
							failed: { status: number; error: string; message: string } | null;
						} = { failed: null };
						try {
							await new Promise<void>((resolve, reject) => {
								let ended = false;
								req.on("data", (chunk: Buffer) => {
									if (uploadState.failed) return;
									writtenBytes += chunk.length;
									if (writtenBytes > contentLength || writtenBytes > MAX_RAW_FS_WRITE_BYTES) {
										uploadState.failed = {
											status: 413,
											error: "payload_too_large",
											message: "Upload body exceeded the declared Content-Length",
										};
										return;
									}
									try {
										writeChunk(chunk);
									} catch (err: unknown) {
										reject(err instanceof Error ? err : new Error(String(err)));
									}
								});
								req.on("end", () => {
									ended = true;
									try {
										nodeFs.closeSync(fd);
									} catch (err: unknown) {
										reject(err instanceof Error ? err : new Error(String(err)));
										return;
									}
									resolve();
								});
								req.on("error", (err: Error) => reject(err));
								req.on("close", () => {
									if (!ended) {
										const premature = new Error("request_closed_prematurely");
										(premature as NodeJS.ErrnoException).code = "PREMATURE_CLOSE";
										reject(premature);
									}
								});
							});
						} catch (err: unknown) {
							try {
								nodeFs.closeSync(fd);
							} catch {
								// already closed — proceeding to temp cleanup
							}
							cleanupTmp();
							if ((err as NodeJS.ErrnoException)?.code === "PREMATURE_CLOSE") {
								throw new WorkspaceFsError(
									400,
									"incomplete_body",
									"Uploaded bytes do not match Content-Length",
								);
							}
							throw new WorkspaceFsError(500, "workspace_fs_error", "Raw upload failed");
						}
						if (uploadState.failed !== null) {
							const failure = uploadState.failed;
							cleanupTmp();
							res.setHeader("Connection", "close");
							discardRequestBodyInBackground(req);
							sendJson(res, failure.status, { error: failure.error, message: failure.message });
							return;
						}
						if (writtenBytes !== contentLength) {
							cleanupTmp();
							sendJson(res, 400, {
								error: "incomplete_body",
								message: "Uploaded bytes do not match Content-Length",
							});
							return;
						}
						try {
							const tmpStat = nodeFs.lstatSync(tmpPath);
							if (tmpStat.isSymbolicLink()) {
								cleanupTmp();
								throw new WorkspaceFsError(
									403,
									"symlink_escape_forbidden",
									"Writing through symlinks is forbidden",
								);
							}
						} catch (err: unknown) {
							if (err instanceof WorkspaceFsError) throw err;
							cleanupTmp();
							throw err;
						}
						const uploadedSha256 = uploadHasher.digest("hex");

						const assertTargetNotSymlink = (targetPath: string): void => {
							try {
								const st = nodeFs.lstatSync(targetPath);
								if (st.isSymbolicLink()) {
									throw new WorkspaceFsError(
										403,
										"symlink_escape_forbidden",
										"Writing through symlinks is forbidden",
									);
								}
							} catch (err: unknown) {
								if (err instanceof WorkspaceFsError) throw err;
								if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
							}
						};

						if (wantsCreateOnly) {
							const commitExclusive = (targetPath: string, chmodAx: boolean) => {
								assertTargetNotSymlink(targetPath);
								try {
									nodeFs.linkSync(tmpPath, targetPath);
								} catch (err: unknown) {
									if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
										cleanupTmp();
										const existingBuf = readExistingNonSymlinkBytes(targetPath);
										return {
											created: false as const,
											currentSha256: existingBuf ? sha256Hex(existingBuf) : null,
										};
									}
									cleanupTmp();
									throw err;
								}
								cleanupTmp();
								if (chmodAx) {
									try {
										nodeFs.chmodSync(targetPath, 0o600);
									} catch {
										// ignore chmod errors on unsupported platforms
									}
								}
								return { created: true as const, sha256: uploadedSha256 };
							};

							let createResult:
								| { created: true; sha256: string }
								| { created: false; currentSha256: string | null };
							try {
								if (canonical.isCanonical && canonical.fileName) {
									const axRoot = resolveAxWorkspaceRoot(rel);
									createResult = await withAxFileLock(
										axRoot,
										canonical.fileName,
										({ axDir, targetPath }) => {
											const r = commitExclusive(targetPath, true);
											if (r.created) {
												try {
													const dirFd = nodeFs.openSync(
														axDir,
														nodeFs.constants.O_RDONLY | noFollowFlag,
													);
													try {
														nodeFs.fsyncSync(dirFd);
													} finally {
														nodeFs.closeSync(dirFd);
													}
												} catch {
													// best-effort dir fsync
												}
											}
											return r;
										},
									);
								} else {
									const trimmedRel = rel.trim();
									const isAxPath =
										!isAgentFs &&
										(trimmedRel.startsWith(".ax/") ||
											trimmedRel.startsWith("naia-adk/.ax/"));
									createResult = commitExclusive(target, isAxPath);
								}
							} catch (err) {
								cleanupTmp();
								throw err;
							}

							if (createResult.created) {
								res.setHeader("ETag", `"${createResult.sha256}"`);
								recordAudit({
									event: writeAction,
									method,
									path: pathname,
									status: 201,
									requestId: reqId,
									detail: { path: rel, bytes: writtenBytes, createOnly: true },
								});
								sendJson(res, 201, {
									ok: true,
									created: true,
									sha256: createResult.sha256,
								});
							} else {
								res.setHeader(
									"ETag",
									createResult.currentSha256
										? `"${createResult.currentSha256}"`
										: '"absent"',
								);
								sendJson(res, 412, {
									error: "precondition_failed",
									currentSha256: createResult.currentSha256,
								});
							}
							return;
						}

						if (expectedSha !== null) {
							try {
								if (canonical.isCanonical && canonical.fileName) {
									const axRoot = resolveAxWorkspaceRoot(rel);
									const casResult = await withAxFileLock(
										axRoot,
										canonical.fileName,
										({ axDir, targetPath }) => {
											const existingBuf = readExistingNonSymlinkBytes(targetPath);
											if (existingBuf === null) {
												if (expectedSha === "absent") {
													const rawBuf = nodeFs.readFileSync(tmpPath);
													cleanupTmp();
													writeAxFileAtomic(axDir, targetPath, rawBuf);
													return {
														ok: true as const,
														sha256: sha256Hex(rawBuf),
													};
												}
												cleanupTmp();
												return { ok: false as const, currentSha256: null };
											}
											const currentSha256 = sha256Hex(existingBuf);
											if (currentSha256 !== expectedSha) {
												cleanupTmp();
												return { ok: false as const, currentSha256 };
											}
											const incomingBuf = nodeFs.readFileSync(tmpPath);
											cleanupTmp();
											const finalBuf = mergeMonotonicLegacyImport(
												existingBuf,
												incomingBuf,
											);
											writeAxFileAtomic(axDir, targetPath, finalBuf);
											return { ok: true as const, sha256: sha256Hex(finalBuf) };
										},
									);
									if (!casResult.ok) {
										res.setHeader(
											"ETag",
											casResult.currentSha256
												? `"${casResult.currentSha256}"`
												: '"absent"',
										);
										sendJson(res, 409, {
											error: "ax_write_conflict",
											currentSha256: casResult.currentSha256,
										});
										return;
									}
									res.setHeader("ETag", `"${casResult.sha256}"`);
									recordAudit({
										event: writeAction,
										method,
										path: pathname,
										status: 200,
										requestId: reqId,
										detail: { path: rel, bytes: writtenBytes, cas: true },
									});
									sendJson(res, 200, { ok: true, sha256: casResult.sha256 });
									return;
								}

								const existingBuf = readExistingNonSymlinkBytes(target);
								const currentSha256 = existingBuf ? sha256Hex(existingBuf) : null;
								const matched =
									(currentSha256 === null && expectedSha === "absent") ||
									(currentSha256 !== null && currentSha256 === expectedSha);
								if (!matched) {
									cleanupTmp();
									res.setHeader(
										"ETag",
										currentSha256 ? `"${currentSha256}"` : '"absent"',
									);
									sendJson(res, 409, {
										error: "precondition_failed",
										currentSha256,
									});
									return;
								}
								nodeFs.renameSync(tmpPath, target);
								res.setHeader("ETag", `"${uploadedSha256}"`);
								recordAudit({
									event: writeAction,
									method,
									path: pathname,
									status: 200,
									requestId: reqId,
									detail: { path: rel, bytes: writtenBytes, cas: true },
								});
								sendJson(res, 200, { ok: true, sha256: uploadedSha256 });
								return;
							} catch (err) {
								cleanupTmp();
								throw err;
							}
						}

						try {
							assertTargetNotSymlink(target);
						} catch (err) {
							cleanupTmp();
							throw err;
						}
						nodeFs.renameSync(tmpPath, target);
						res.setHeader("ETag", `"${uploadedSha256}"`);
						recordAudit({
							event: writeAction,
							method,
							path: pathname,
							status: 200,
							requestId: reqId,
							detail: { path: rel, bytes: writtenBytes },
						});
						sendJson(res, 200, { ok: true, sha256: uploadedSha256 });
						return;
					}
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req, MAX_FS_WRITE_BODY_BYTES);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					let dataBuf: Buffer;
					if (typeof body.dataBase64 === "string") {
						dataBuf = Buffer.from(body.dataBase64, "base64");
					} else if (typeof body.text === "string") {
						dataBuf = Buffer.from(body.text, "utf8");
					} else {
						sendJson(res, 400, { error: "missing_data", message: "dataBase64 or text is required" });
						return;
					}
					const bodyIfNoneMatch =
						typeof body.ifNoneMatch === "string"
							? normalizeEtagToken(body.ifNoneMatch)
							: null;
					const wantsCreateOnly = ifNoneMatchHeader === "*" || bodyIfNoneMatch === "*";

					const bodyExpectedSha =
						typeof body.expectedSha256 === "string"
							? normalizeEtagToken(body.expectedSha256)
							: null;
					const expectedSha = ifMatchHeader ?? bodyExpectedSha;

					if (wantsCreateOnly && expectedSha !== null) {
						sendJson(res, 400, {
							error: "conflicting_preconditions",
							message: "Cannot combine If-None-Match: * with If-Match/expectedSha256",
						});
						return;
					}

					// Pre-validate containment and canonical symlink aliases before any approval or I/O:
					// escapes are always 403, even when requireApproval would otherwise 202.
					const target = resolveSafeWorkspacePath(workspaceRoot, rel);
					const canonical = inspectCanonicalAxWriteTarget(workspaceRoot, rel, target, isAgentFs);

					if (canonical.isCanonical && !wantsCreateOnly && expectedSha === null) {
						sendJson(res, 428, {
							error: "ax_cas_required",
							message: "Canonical .ax JSON writes require If-Match or If-None-Match: *",
						});
						return;
					}

					const checkBootstrapExempt = (): boolean =>
						isDefaultAdkBootstrapWrite(rel, {
							isAgentFs,
							workspaceSource,
							dataByteLength: dataBuf.byteLength,
							markerExists: (relPath: string) => {
								try {
									return nodeFs.existsSync(path.join(effectiveWorkspaceDir, relPath));
								} catch {
									return false;
								}
							},
						});

					// Universal conditional-create path (If-None-Match: *) for EVERY workspace file.
					if (wantsCreateOnly) {
						if (!isShellInternalStateWrite(rel, isAgentFs, workspaceRoot)) {
							const bootstrapExempt = checkBootstrapExempt();
							if (
								!bootstrapExempt &&
								!(await checkFsApproval(
									isAgentFs ? "agent_fs_write" : "fs_write",
									`Write ${isAgentFs ? "agent " : ""}file ${rel.slice(0, 120)}`,
									{ path: rel, bytes: dataBuf.byteLength },
								))
							) {
								return;
							}
						}

						if (canonical.isCanonical && canonical.fileName) {
							const axRoot = resolveAxWorkspaceRoot(rel);
							const createResult = await withAxFileLock(
								axRoot,
								canonical.fileName,
								({ axDir, targetPath }) => {
									let fd: number;
									try {
										fd = nodeFs.openSync(
											targetPath,
											nodeFs.constants.O_WRONLY |
												nodeFs.constants.O_CREAT |
												nodeFs.constants.O_EXCL |
												noFollowFlag,
											0o600,
										);
									} catch (err: unknown) {
										const code = (err as NodeJS.ErrnoException)?.code;
										if (code === "ELOOP") {
											throw new WorkspaceFsError(
												403,
												"symlink_escape_forbidden",
												"Writing through symlinks is forbidden",
											);
										}
										if (code === "EEXIST") {
											const existingBuf = readExistingNonSymlinkBytes(targetPath);
											return {
												created: false as const,
												currentSha256: existingBuf ? sha256Hex(existingBuf) : null,
											};
										}
										throw err;
									}
									let closed = false;
									try {
										let offset = 0;
										while (offset < dataBuf.length) {
											offset += nodeFs.writeSync(
												fd,
												dataBuf,
												offset,
												dataBuf.length - offset,
											);
										}
										nodeFs.fsyncSync(fd);
										nodeFs.closeSync(fd);
										closed = true;
									} catch (err) {
										if (!closed) {
											try {
												nodeFs.closeSync(fd);
											} catch {
												// ignore
											}
										}
										try {
											nodeFs.unlinkSync(targetPath);
										} catch {
											// ignore
										}
										throw err;
									}
									try {
										const dirFd = nodeFs.openSync(
											axDir,
											nodeFs.constants.O_RDONLY | noFollowFlag,
										);
										try {
											nodeFs.fsyncSync(dirFd);
										} finally {
											nodeFs.closeSync(dirFd);
										}
									} catch {
										// best-effort dir fsync
									}
									return { created: true as const, sha256: sha256Hex(dataBuf) };
								},
							);

							if (createResult.created) {
								res.setHeader("ETag", `"${createResult.sha256}"`);
								recordAudit({
									event: isAgentFs ? "agent_fs_write" : "fs_write",
									method,
									path: pathname,
									status: 201,
									requestId: reqId,
									detail: { path: rel, bytes: dataBuf.byteLength, createOnly: true },
								});
								sendJson(res, 201, {
									ok: true,
									created: true,
									sha256: createResult.sha256,
								});
							} else {
								res.setHeader(
									"ETag",
									createResult.currentSha256
										? `"${createResult.currentSha256}"`
										: '"absent"',
								);
								sendJson(res, 412, {
									error: "precondition_failed",
									currentSha256: createResult.currentSha256,
								});
							}
							return;
						}

						try {
							workspaceWriteBytesExclusive(workspaceRoot, rel, dataBuf);
							const trimmedRel = rel.trim();
							if (
								!isAgentFs &&
								(trimmedRel.startsWith(".ax/") ||
									trimmedRel.startsWith("naia-adk/.ax/"))
							) {
								try {
									nodeFs.chmodSync(target, 0o600);
								} catch {
									// ignore chmod errors on unsupported platforms
								}
							}
							const sha256 = sha256Hex(dataBuf);
							res.setHeader("ETag", `"${sha256}"`);
							recordAudit({
								event: isAgentFs ? "agent_fs_write" : "fs_write",
								method,
								path: pathname,
								status: 201,
								requestId: reqId,
								detail: { path: rel, bytes: dataBuf.byteLength, createOnly: true },
							});
							sendJson(res, 201, { ok: true, created: true, sha256 });
							return;
						} catch (err: unknown) {
							if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
							const existingBuf = readExistingNonSymlinkBytes(target);
							const currentSha256 = existingBuf ? sha256Hex(existingBuf) : null;
							res.setHeader(
								"ETag",
								currentSha256 ? `"${currentSha256}"` : '"absent"',
							);
							sendJson(res, 412, {
								error: "precondition_failed",
								currentSha256,
							});
							return;
						}
					}

					// Optimistic update path (If-Match / expectedSha256).
					if (expectedSha !== null) {
						if (
							!isShellInternalStateWrite(rel, isAgentFs, workspaceRoot) &&
							!(await checkFsApproval(
								isAgentFs ? "agent_fs_write" : "fs_write",
								`Write ${isAgentFs ? "agent " : ""}file ${rel.slice(0, 120)}`,
								{ path: rel, bytes: dataBuf.byteLength },
							))
						) {
							return;
						}

						if (canonical.isCanonical && canonical.fileName) {
							const axRoot = resolveAxWorkspaceRoot(rel);
							const casResult = await withAxFileLock(
								axRoot,
								canonical.fileName,
								({ axDir, targetPath }) => {
									const existingBuf = readExistingNonSymlinkBytes(targetPath);
									if (existingBuf === null) {
										if (expectedSha === "absent") {
											writeAxFileAtomic(axDir, targetPath, dataBuf);
											return {
												ok: true as const,
												sha256: sha256Hex(dataBuf),
											};
										}
										return { ok: false as const, currentSha256: null };
									}
									const currentSha256 = sha256Hex(existingBuf);
									if (currentSha256 !== expectedSha) {
										return { ok: false as const, currentSha256 };
									}
									const finalBuf = mergeMonotonicLegacyImport(
										existingBuf,
										dataBuf,
									);
									writeAxFileAtomic(axDir, targetPath, finalBuf);
									return { ok: true as const, sha256: sha256Hex(finalBuf) };
								},
							);

							if (!casResult.ok) {
								res.setHeader(
									"ETag",
									casResult.currentSha256
										? `"${casResult.currentSha256}"`
										: '"absent"',
								);
								sendJson(res, 409, {
									error: "ax_write_conflict",
									currentSha256: casResult.currentSha256,
								});
								return;
							}
							res.setHeader("ETag", `"${casResult.sha256}"`);
							recordAudit({
								event: isAgentFs ? "agent_fs_write" : "fs_write",
								method,
								path: pathname,
								status: 200,
								requestId: reqId,
								detail: { path: rel, bytes: dataBuf.byteLength, cas: true },
							});
							sendJson(res, 200, { ok: true, sha256: casResult.sha256 });
							return;
						}

						const existingBuf = readExistingNonSymlinkBytes(target);
						const currentSha256 = existingBuf ? sha256Hex(existingBuf) : null;
						const matched =
							(currentSha256 === null && expectedSha === "absent") ||
							(currentSha256 !== null && currentSha256 === expectedSha);
						if (!matched) {
							res.setHeader(
								"ETag",
								currentSha256 ? `"${currentSha256}"` : '"absent"',
							);
							sendJson(res, 409, {
								error: "precondition_failed",
								currentSha256,
							});
							return;
						}
						workspaceWriteBytes(workspaceRoot, rel, dataBuf);
						const sha256 = sha256Hex(dataBuf);
						res.setHeader("ETag", `"${sha256}"`);
						recordAudit({
							event: isAgentFs ? "agent_fs_write" : "fs_write",
							method,
							path: pathname,
							status: 200,
							requestId: reqId,
							detail: { path: rel, bytes: dataBuf.byteLength, cas: true },
						});
						sendJson(res, 200, { ok: true, sha256 });
						return;
					}

					// Normal non-canonical write without conditional headers: preserve existing behavior.
					// isShellInternalStateWrite first — naia-settings/* keeps its
					// normal overwrite path via workspaceWriteBytes.
					if (!isShellInternalStateWrite(rel, isAgentFs, workspaceRoot)) {
						const bootstrapExempt = checkBootstrapExempt();
						if (bootstrapExempt) {
							try {
								workspaceWriteBytesExclusive(workspaceRoot, rel, dataBuf);
								const sha256 = sha256Hex(dataBuf);
								res.setHeader("ETag", `"${sha256}"`);
								recordAudit({
									event: isAgentFs ? "agent_fs_write" : "fs_write",
									method,
									path: pathname,
									status: 200,
									requestId: reqId,
									detail: { path: rel, bytes: dataBuf.byteLength, bootstrap: true },
								});
								sendJson(res, 200, { ok: true, sha256 });
								return;
							} catch (err: unknown) {
								if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
								// Target already exists: fall through to the normal
								// approval path (overwrite when allowed, 202 when gated).
							}
						}
						if (
							!(await checkFsApproval(
								isAgentFs ? "agent_fs_write" : "fs_write",
								`Write ${isAgentFs ? "agent " : ""}file ${rel.slice(0, 120)}`,
								{ path: rel, bytes: dataBuf.byteLength },
							))
						) {
							return;
						}
					}
					workspaceWriteBytes(workspaceRoot, rel, dataBuf);
					const sha256 = sha256Hex(dataBuf);
					res.setHeader("ETag", `"${sha256}"`);
					recordAudit({
						event: isAgentFs ? "agent_fs_write" : "fs_write",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { path: rel, bytes: dataBuf.byteLength },
					});
					sendJson(res, 200, { ok: true, sha256 });
					return;
				}
				if (method === "POST" && fsPath === "/v1/fs/mkdir") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					workspaceEnsureDir(workspaceRoot, rel);
					sendJson(res, 200, { ok: true });
					return;
				}
				if (method === "POST" && fsPath === "/v1/fs/remove-file") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					resolveSafeWorkspacePath(workspaceRoot, rel);
					if (
						!isShellInternalStateRemove(rel, isAgentFs, workspaceRoot) &&
						!(await checkFsApproval(
							isAgentFs ? "agent_fs_remove_file" : "fs_remove_file",
							`Remove ${isAgentFs ? "agent " : ""}file ${rel.slice(0, 120)}`,
							{ path: rel },
							"destructive",
						))
					) {
						return;
					}
					workspaceRemoveFile(workspaceRoot, rel);
					recordAudit({
						event: isAgentFs ? "agent_fs_remove_file" : "fs_remove_file",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { path: rel },
					});
					sendJson(res, 200, { ok: true });
					return;
				}
				if (method === "POST" && fsPath === "/v1/fs/remove-dir") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					resolveSafeWorkspacePath(workspaceRoot, rel);
					if (
						!isShellInternalStateRemove(rel, isAgentFs, workspaceRoot) &&
						!(await checkFsApproval(
							isAgentFs ? "agent_fs_remove_dir" : "fs_remove_dir",
							`Remove ${isAgentFs ? "agent " : ""}directory ${rel.slice(0, 120)}`,
							{ path: rel },
							"destructive",
						))
					) {
						return;
					}
					workspaceRemoveDir(workspaceRoot, rel);
					recordAudit({
						event: isAgentFs ? "agent_fs_remove_dir" : "fs_remove_dir",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { path: rel },
					});
					sendJson(res, 200, { ok: true });
					return;
				}
			} catch (err) {
				const errStatus =
					err instanceof WorkspaceFsError
						? err.status
						: err instanceof AxLockError
							? err.code === "symlink_escape_forbidden"
								? 403
								: err.code === "ax_lock_timeout"
									? 503
									: 400
							: 500;
				const errCode =
					err instanceof WorkspaceFsError
						? err.code
						: err instanceof AxLockError
							? err.code
							: "workspace_fs_error";
				if (
					fsPath === "/v1/fs/write" ||
					fsPath === "/v1/fs/write-chunk" ||
					fsPath === "/v1/fs/remove-file" ||
					fsPath === "/v1/fs/remove-dir"
				) {
					recordAudit({
						event: isAgentFs ? "agent_fs_error" : "fs_error",
						method,
						path: pathname,
						status: errStatus,
						requestId: reqId,
						detail: { error: errCode },
					});
				}
				if (err instanceof WorkspaceFsError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else if (err instanceof AxLockError) {
					sendJson(res, errStatus, { error: err.code, message: err.message });
				} else {
					sendJson(res, 500, { error: "workspace_fs_error", message: "Workspace filesystem operation failed" });
				}
				return;
			}
		}

		// Local browser CDP control endpoints (/v1/browser/*) — opt-in + loopback-only CDP
		if (pathname.startsWith("/v1/browser/")) {
			const browserOpts = {
				allowBrowser: options.allowBrowser,
				cdpUrl: options.browserCdpUrl,
				env: options.env,
				allowLoopback: options.allowBrowserLoopback,
				allowLan: options.allowBrowserLan,
				allowLoopbackPorts: options.allowBrowserLoopbackPorts,
				bridgePort: actualPort,
				lookupImpl: options.dnsLookupImpl
					? async (host: string) =>
							(await options.dnsLookupImpl!(host)).map((address) => ({ address }))
					: undefined,
				fetchImpl: options.fetchImpl,
			};
			const checkBrowserApproval = async (
				action: string,
				summary: string,
				bodyForDigest: Record<string, unknown>,
			): Promise<boolean> => {
				if (options.requireApproval !== true) return true;
				const digest = computeApprovalDigest({
					tokenId,
					method,
					path: pathname,
					body: bodyForDigest,
				});
				const approvalHeader = req.headers["x-naia-approval-token"];
				const approvalToken =
					typeof approvalHeader === "string" ? approvalHeader.trim() : "";
				const grantCwd = browserOpts.cdpUrl || "browser";
				const hasGrant =
					(approvalToken && approvalCoordinator.consumeApprovalToken(approvalToken, digest)) ||
					approvalCoordinator.hasSessionGrant({
						tokenId,
						tool: action,
						commandBasename: action,
						cwd: grantCwd,
					});
				if (hasGrant) {
					return true;
				}
				const pending = approvalCoordinator.createApproval({
					tool: action,
					summary,
					digest,
					cwd: grantCwd,
					tokenId,
					commandBasename: action,
				});
				await auditLogger.record({
					event: "browser_approval_required",
					method,
					path: pathname,
					status: 202,
					requestId: reqId,
					detail: { approvalId: pending.approvalId, action },
				});
				sendJson(res, 202, {
					approvalId: pending.approvalId,
					challengeId: pending.challengeId,
					approvalCode: pending.approvalCode,
					status: pending.status,
					tool: pending.tool,
					summary: pending.summary,
					riskTier: pending.riskTier,
					digest: pending.digest,
					expiresAt: pending.expiresAt,
				});
				return false;
			};
			try {
				if (method === "GET" && pathname === "/v1/browser/status") {
					const status = await getBrowserStatus(browserOpts);
					sendJson(res, 200, { ok: true, ...status });
					return;
				}
				if (
					method === "GET" &&
					(pathname === "/v1/browser/targets" || pathname === "/v1/browser/tabs")
				) {
					const targets = await listBrowserTargets(browserOpts);
					const items = targets.map((t) => ({ id: t.id, title: t.title, url: t.url }));
					sendJson(res, 200, {
						ok: true,
						targets: items,
						tabs: items,
					});
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/navigate") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const targetUrl = typeof body.url === "string" ? body.url : "";
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					if (
						!(await checkBrowserApproval(
							"browser_navigate",
							`Navigate browser to ${targetUrl.slice(0, 120)}`,
							{ url: targetUrl, targetId: targetId ?? "" },
						))
					) {
						return;
					}
					const result = await browserNavigate(targetUrl, { ...browserOpts, targetId });
					recordAudit({
						event: "browser_navigate",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { url: targetUrl, ...(targetId ? { targetId } : {}) },
					});
					sendJson(res, 200, result);
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/click") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const selector = typeof body.selector === "string" ? body.selector : "";
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					if (
						!(await checkBrowserApproval(
							"browser_click",
							`Click browser selector ${selector.slice(0, 120)}`,
							{ selector, targetId: targetId ?? "" },
						))
					) {
						return;
					}
					const result = await browserClick(selector, { ...browserOpts, targetId });
					recordAudit({
						event: "browser_click",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { selector, ...(targetId ? { targetId } : {}) },
					});
					sendJson(res, 200, result);
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/type") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const selector = typeof body.selector === "string" ? body.selector : "";
					const text = typeof body.text === "string" ? body.text : "";
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					if (
						!(await checkBrowserApproval(
							"browser_type",
							`Type into browser selector ${selector.slice(0, 120)}`,
							{ selector, textLength: text.length, targetId: targetId ?? "" },
						))
					) {
						return;
					}
					const result = await browserType(selector, text, { ...browserOpts, targetId });
					recordAudit({
						event: "browser_type",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: {
							selector,
							textLength: text.length,
							...(targetId ? { targetId } : {}),
						},
					});
					sendJson(res, 200, result);
					return;
				}
				if (
					method === "POST" &&
					(pathname === "/v1/browser/snapshot" || pathname === "/v1/browser/read")
				) {
					let body: Record<string, unknown> = {};
					try {
						body = await readJsonBody(req);
					} catch {
						// allow empty body
					}
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					const selector = typeof body.selector === "string" ? body.selector : undefined;
					const maxChars =
						typeof body.maxChars === "number" && Number.isFinite(body.maxChars)
							? body.maxChars
							: undefined;
					const result = await browserSnapshot({
						...browserOpts,
						targetId,
						selector,
						maxChars,
					});
					recordAudit({
						event: "browser_snapshot",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: {
							...(targetId ? { targetId } : {}),
							...(selector ? { selector } : {}),
						},
					});
					sendJson(res, 200, result);
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/screenshot") {
					let body: Record<string, unknown> = {};
					try {
						body = await readJsonBody(req);
					} catch {
						// allow empty body
					}
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					const fullPage = body.fullPage === true;
					const format =
						body.format === "jpeg" || body.format === "png" ? body.format : undefined;
					const result = await browserScreenshot({
						...browserOpts,
						targetId,
						fullPage,
						format,
					});
					recordAudit({
						event: "browser_screenshot",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { fullPage, ...(targetId ? { targetId } : {}) },
					});
					sendJson(res, 200, result);
					return;
				}
			} catch (err) {
				const errStatus = err instanceof BrowserCdpError ? err.status : 502;
				const errCode = err instanceof BrowserCdpError ? err.code : "browser_cdp_failed";
				recordAudit({
					event: "browser_error",
					method,
					path: pathname,
					status: errStatus,
					requestId: reqId,
					detail: { error: errCode },
				});
				if (err instanceof BrowserCdpError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "browser_cdp_failed", message: "Local browser CDP request failed" });
				}
				return;
			}
		}

		// GET /v1/local-llm/managed/status
		if (method === "GET" && pathname === "/v1/local-llm/managed/status") {
			sendJson(res, 200, managedLlama.getStatus());
			return;
		}

		// GET /v1/local-llm/managed/catalog
		if (method === "GET" && pathname === "/v1/local-llm/managed/catalog") {
			if (url.searchParams.get("refresh") === "1") {
				await managedLlama.refreshCatalog();
			}
			sendJson(res, 200, await managedLlama.getCatalogWithInstallStatus());
			return;
		}

		// POST /v1/local-llm/managed/start
		if (method === "POST" && pathname === "/v1/local-llm/managed/start") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
			if (!modelId || !managedLlama.getModelSpec(modelId)) {
				sendJson(res, 400, { error: "unknown_model", message: "Unknown managed modelId" });
				return;
			}
			const gpuIndex = body.gpuIndex;
			if (
				gpuIndex !== undefined &&
				(typeof gpuIndex !== "number" || !Number.isInteger(gpuIndex) || gpuIndex < 0)
			) {
				sendJson(res, 400, { error: "invalid_gpu_index", message: "Invalid gpuIndex" });
				return;
			}
			const ctxOverride = body.ctxOverride;
			if (
				ctxOverride !== undefined &&
				(typeof ctxOverride !== "number" || !Number.isInteger(ctxOverride) || ctxOverride < 512)
			) {
				sendJson(res, 400, { error: "invalid_ctx_override", message: "Invalid ctxOverride" });
				return;
			}
			const current = managedLlama.getStatus();
			if (
				current.phase === "ready" &&
				current.activeModelId === modelId &&
				(gpuIndex === undefined || current.gpuIndex === gpuIndex)
			) {
				sendJson(res, 200, { ok: true, status: current });
				return;
			}
			void managedLlama.startModel(modelId, { gpuIndex, ctxOverride }).catch(() => {});
			sendJson(res, 202, { ok: true, status: managedLlama.getStatus() });
			return;
		}

		// POST /v1/local-llm/managed/stop
		if (method === "POST" && pathname === "/v1/local-llm/managed/stop") {
			const status = await managedLlama.stopModel();
			sendJson(res, 200, { ok: true, status });
			return;
		}

		// POST /v1/local-llm/managed/cancel
		if (method === "POST" && pathname === "/v1/local-llm/managed/cancel") {
			managedLlama.cancelDownload();
			sendJson(res, 200, { ok: true, status: managedLlama.getStatus() });
			return;
		}

		// POST /v1/local-llm/managed/delete
		if (method === "POST" && pathname === "/v1/local-llm/managed/delete") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { ok: false, error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
			if (!modelId) {
				sendJson(res, 400, {
					ok: false,
					error: "invalid_model_id",
					message: "modelId must be a non-empty string",
				});
				return;
			}
			try {
				const result = await managedLlama.deleteModel(modelId);
				sendJson(res, 200, { ok: true, ...result });
			} catch (err) {
				if (err instanceof ManagedLlamaError) {
					const statusCode =
						err.status ??
						(err.code === "unknown_model" ? 404 : err.code === "model_in_use" ? 409 : 400);
					sendJson(res, statusCode, { ok: false, error: err.code, message: err.message });
					return;
				}
				throw err;
			}
			return;
		}

		// GET /v1/llm/providers — auto-discover Ollama / vLLM / llama.cpp / LM Studio + model lists
		if (method === "GET" && pathname === "/v1/llm/providers") {
			const config = runtimeConfig;
			const providers = await discoverLocalLlmProviders({
				allowLanOpenAi: config.allowLanOpenAi,
				dnsLookup: options.dnsLookup,
				fetchImpl: options.fetchImpl,
				env: options.env,
				providers: resolveProvidersWithManaged(config.localLlmProviders),
			});
			sendJson(res, 200, { ok: true, providers });
			return;
		}

		// POST /v1/llm/chat/completions — OpenAI-compatible local LLM proxy (tools + stream supported)
		if (method === "POST" && pathname === "/v1/llm/chat/completions") {
			const config = runtimeConfig;
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);
			try {
				await proxyLocalLlmChatCompletions(body, res, {
					allowLanOpenAi: config.allowLanOpenAi,
					dnsLookup: options.dnsLookup,
					fetchImpl: options.fetchImpl,
					env: options.env,
					providers: resolveProvidersWithManaged(config.localLlmProviders),
					defaultModel: () => runtimeConfig.selectedModel,
					signal: connAbort.signal,
				});
			} catch (err) {
				if (err instanceof LocalLlmError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "local_llm_failed", message: "Local LLM proxy failed" });
				}
			} finally {
				res.off("close", onClose);
			}
			return;
		}

		// POST /v1/exec — opt-in local command runner (Bearer auth + workspace cwd jail + 202 approval + audit log)
		if (method === "POST" && pathname === "/v1/exec") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}

			if (
				body.args !== undefined &&
				(!Array.isArray(body.args) || !body.args.every((a) => typeof a === "string"))
			) {
				sendJson(res, 400, {
					error: "invalid_args",
					message: "args must be an array of strings",
				});
				return;
			}
			const execCommand = typeof body.command === "string" ? body.command : "";
			const execArgs = Array.isArray(body.args) ? (body.args as string[]) : undefined;
			const rawExecCwd =
				typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;

			// Validate workspace & cwd BEFORE computing approval digest or issuing 202
			let execCwd: string | undefined = rawExecCwd;
			if (isExecEnabled({ allowExec: options.allowExec, env: options.env })) {
				if (workspaceAllow.length === 0) {
					sendJson(res, 403, {
						error: "workspace_not_configured",
						message:
							"No allowed workspace directories configured (--workspace-allow is required for /v1/exec)",
					});
					return;
				}
				const candidateCwd = rawExecCwd ?? workspaceAllow[0];
				const validatedExecCwd = validateWorkspaceCwd(candidateCwd, workspaceAllow);
				if (!validatedExecCwd) {
					sendJson(res, 403, {
						error: "cwd_outside_workspace",
						message: "Requested cwd is outside allowed workspace directories",
					});
					return;
				}
				execCwd = validatedExecCwd;
			}

			// High-risk 202 Human-in-the-Loop approval gate when requireApproval is active
			if (
				options.requireApproval === true &&
				isExecEnabled({ allowExec: options.allowExec, env: options.env })
			) {
				const digest = computeApprovalDigest({
					tokenId,
					method,
					path: pathname,
					body: { command: execCommand, args: execArgs ?? [], cwd: execCwd ?? "" },
				});
				const approvalHeader = req.headers["x-naia-approval-token"];
				const approvalToken =
					typeof approvalHeader === "string" ? approvalHeader.trim() : "";
				const cmdBasename = normalizeCommandBasename(execCommand) || "exec";
				const riskTier = classifyExecRiskTier(execCommand, execArgs ?? []);
				const hasGrant =
					(approvalToken && approvalCoordinator.consumeApprovalToken(approvalToken, digest)) ||
					(riskTier !== "destructive" &&
						execCwd &&
						approvalCoordinator.hasSessionGrant({
							tokenId,
							tool: "local_exec",
							commandBasename: cmdBasename,
							cwd: execCwd,
						}));
				if (!hasGrant) {
					const pending = approvalCoordinator.createApproval({
						tool: "local_exec",
						summary: `Execute ${cmdBasename}${execArgs?.length ? ` (${execArgs.length} args)` : ""}`,
						digest,
						cwd: execCwd,
						argv: [execCommand, ...(execArgs ?? [])],
						riskTier,
						tokenId,
						commandBasename: cmdBasename,
					});
					await auditLogger.record({
						event: "exec_approval_required",
						method,
						path: pathname,
						status: 202,
						requestId: reqId,
						detail: {
							approvalId: pending.approvalId,
							command: cmdBasename,
							cwd: execCwd,
							authorization: req.headers.authorization,
							"x-naia-approval-token": approvalToken,
						},
					});
					sendJson(res, 202, {
						approvalId: pending.approvalId,
						challengeId: pending.challengeId,
						approvalCode: pending.approvalCode,
						status: pending.status,
						tool: pending.tool,
						summary: pending.summary,
						riskTier: pending.riskTier,
						digest: pending.digest,
						expiresAt: pending.expiresAt,
					});
					return;
				}
			}

			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);
			try {
				const execResult = await runLocalExec(
					{
						command: execCommand,
						args: execArgs,
						cwd: execCwd,
						timeoutMs: body.timeoutMs as number | undefined,
					},
					{
						allowExec: options.allowExec,
						workspaceAllow,
						workspaceDir: effectiveWorkspaceDir,
						auditLogPath: options.auditLogPath,
						env: options.env,
						spawnImpl: options.spawnImpl,
						signal: connAbort.signal,
						auditRing: execAuditLog,
						killGraceMs: options.killGraceMs,
						platform: options.platform,
					},
				);
				await auditLogger.record({
					event: "exec",
					method,
					path: pathname,
					status: 200,
					requestId: reqId,
					detail: {
						command: path.basename(execCommand),
						cwd: execResult.cwd,
						exitCode: execResult.exitCode,
						timedOut: execResult.timedOut,
						authorization: req.headers.authorization,
					},
				});
				sendJson(res, 200, execResult);
			} catch (err) {
				if (err instanceof ExecRunnerError) {
					await auditLogger.record({
						event: "exec_error",
						method,
						path: pathname,
						status: err.status,
						requestId: reqId,
						detail: { error: err.code, command: path.basename(execCommand) },
					});
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 500, { error: "exec_failed", message: "Local command execution failed" });
				}
			} finally {
				res.off("close", onClose);
			}
			return;
		}

		// GET /v1/exec/status — inspect opt-in exec flag and recent audit entries
		if (method === "GET" && pathname === "/v1/exec/status") {
			sendJson(res, 200, {
				ok: true,
				enabled: isExecEnabled({ allowExec: options.allowExec, env: options.env }),
				recentCount: execAuditLog.length,
				recent: execAuditLog.slice(-20),
			});
			return;
		}

		// POST /v1/cli/run — dynamic CliAdapterRegistry delegate (JSON, SSE, or NDJSON streaming; stdin-only prompt)
		if (method === "POST" && pathname === "/v1/cli/run") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}
			const cli = typeof body.cli === "string" ? body.cli.trim() : "";
			if (!cli || !adapterRegistry.has(cli)) {
				sendJson(res, 400, {
					error: "invalid_cli",
					message: `CLI adapter '${cli}' is not registered`,
				});
				return;
			}
			const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
			if (!prompt) {
				sendJson(res, 400, { error: "missing_prompt", message: "prompt is required" });
				return;
			}
			if (workspaceAllow.length === 0) {
				sendJson(res, 403, {
					error: "workspace_not_configured",
					message: "No workspace directories are configured (--workspace-allow is required)",
				});
				return;
			}
			const rawCwd = typeof body.cwd === "string" ? body.cwd : workspaceAllow[0];
			const cwd = validateWorkspaceCwd(rawCwd, workspaceAllow);
			if (!cwd) {
				sendJson(res, 403, {
					error: "cwd_outside_workspace",
					message: "Requested cwd is outside allowed workspace directories",
				});
				return;
			}
			const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : undefined;
			if (sessionId !== undefined && !validateSessionId(sessionId)) {
				sendJson(res, 400, { error: "invalid_session_id", message: "Invalid sessionId format" });
				return;
			}
			const model = typeof body.model === "string" ? body.model : undefined;
			if (model !== undefined && !validateModelName(model)) {
				sendJson(res, 400, { error: "invalid_model", message: "Invalid model name" });
				return;
			}
			const runId =
				typeof body.runId === "string" && body.runId.trim().length > 0
					? body.runId.trim()
					: crypto.randomUUID();
			if (options.requireApproval === true && body.autoApprove === true) {
				const digest = computeApprovalDigest({
					tokenId,
					method,
					path: pathname,
					body: { cli, prompt, model: model ?? "", cwd: cwd ?? "", autoApprove: true },
				});
				const approvalHeader = req.headers["x-naia-approval-token"];
				const approvalToken =
					typeof approvalHeader === "string" ? approvalHeader.trim() : "";
				const grantCwd = cwd ?? "default";
				const hasGrant = Boolean(
					approvalToken && approvalCoordinator.consumeApprovalToken(approvalToken, digest),
				);
				if (!hasGrant) {
					const pending = approvalCoordinator.createApproval({
						tool: "cli_auto_approve",
						summary: `CLI ${cli} run with autoApprove`,
						digest,
						cwd: grantCwd,
						riskTier: "destructive",
						tokenId,
						commandBasename: cli,
					});
					await auditLogger.record({
						event: "cli_approval_required",
						method,
						path: pathname,
						status: 202,
						requestId: reqId,
						detail: { approvalId: pending.approvalId, cli, cwd },
					});
					sendJson(res, 202, {
						approvalId: pending.approvalId,
						challengeId: pending.challengeId,
						approvalCode: pending.approvalCode,
						status: pending.status,
						tool: pending.tool,
						summary: pending.summary,
						riskTier: pending.riskTier,
						digest: pending.digest,
						expiresAt: pending.expiresAt,
					});
					return;
				}
			}
			const accept = String(req.headers.accept ?? "").toLowerCase();
			const streamSse = accept.includes("text/event-stream");
			const streamNdjson = !streamSse && accept.includes("application/x-ndjson");

			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);

			let extractedSessionId = sessionId;

			if (streamSse || streamNdjson) {
				const emit = streamSse
					? (event: string, data: unknown) => writeSseEvent(res, event, data)
					: (event: string, data: unknown) => writeNdjsonEvent(res, event, data);
				res.writeHead(200, {
					"Content-Type": streamSse
						? "text/event-stream; charset=utf-8"
						: "application/x-ndjson; charset=utf-8",
					"Cache-Control": "no-cache, no-transform",
					Connection: "keep-alive",
				});
				emit("status", { runId, cli, stage: "accepted" });
				try {
					await executionManager.runChatTurn(
						{
							requestId: runId,
							adapter: cli as AdapterId,
							prompt,
							model,
							cwd,
							sessionId,
							autoApprove: body.autoApprove === true,
						},
						{
							onStatus: (stage, summary, detail) =>
								emit("status", { runId, stage, summary, detail }),
							onStderr: (text) => emit("stderr", { runId, text }),
							onDelta: (text) => emit("delta", { runId, text }),
							onSessionId: (sid) => {
								extractedSessionId = sid;
							},
							onDone: () =>
								emit("done", {
									runId,
									...(extractedSessionId ? { sessionId: extractedSessionId } : {}),
								}),
							onError: (code, message) => emit("error", { runId, code, message }),
						},
						connAbort.signal,
					);
				} finally {
					res.off("close", onClose);
					recordAudit({
						event: "cli_run",
						method,
						path: pathname,
						status: 200,
						requestId: reqId,
						detail: { runId, cli, stream: streamSse ? "sse" : "ndjson", cwd },
					});
					if (!res.writableEnded) {
						res.end();
					}
				}
				return;
			}

			let output = "";
			let stderr = "";
			let errInfo: { code: string; message: string } | null = null;
			try {
				await executionManager.runChatTurn(
					{
						requestId: runId,
						adapter: cli as AdapterId,
						prompt,
						model,
						cwd,
						sessionId,
						autoApprove: body.autoApprove === true,
					},
					{
						onStatus: () => {},
						onStderr: (text) => {
							stderr += text;
						},
						onDelta: (text) => {
							output += text;
						},
						onSessionId: (sid) => {
							extractedSessionId = sid;
						},
						onDone: () => {},
						onError: (code, message) => {
							errInfo = { code, message };
						},
					},
					connAbort.signal,
				);
			} finally {
				res.off("close", onClose);
			}
			if (errInfo) {
				const err = errInfo as { code: string; message: string };
				recordAudit({
					event: "cli_run_error",
					method,
					path: pathname,
					status: 502,
					requestId: reqId,
					detail: { runId, cli, error: err.code },
				});
				sendJson(res, 502, {
					ok: false,
					runId,
					error: err.code,
					message: err.message,
					output,
					stderr,
				});
				return;
			}
			recordAudit({
				event: "cli_run",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: { runId, cli, cwd },
			});
			sendJson(res, 200, {
				ok: true,
				runId,
				cli,
				output,
				stderr,
				...(extractedSessionId ? { sessionId: extractedSessionId } : {}),
			});
			return;
		}

		// POST /v1/cli/cancel — terminate a running CLI invocation by runId
		if (method === "POST" && pathname === "/v1/cli/cancel") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const runId =
				typeof body.runId === "string" && body.runId.trim()
					? body.runId.trim()
					: typeof body.requestId === "string"
						? body.requestId.trim()
						: "";
			if (!runId) {
				sendJson(res, 400, { error: "missing_run_id", message: "runId is required" });
				return;
			}
			const canceled = executionManager.abort(runId);
			recordAudit({
				event: "cli_cancel",
				method,
				path: pathname,
				status: 200,
				requestId: reqId,
				detail: { runId, canceled },
			});
			sendJson(res, 200, { ok: true, runId, canceled });
			return;
		}

		// POST /v1/chat/abort
		if (method === "POST" && pathname === "/v1/chat/abort") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
			if (!requestId) {
				sendJson(res, 400, { error: "missing_request_id", message: "requestId is required" });
				return;
			}
			const aborted = executionManager.abort(requestId);
			sendJson(res, 200, { ok: true, aborted });
			return;
		}

		// POST /v1/chat/stream
		if (method === "POST" && pathname === "/v1/chat/stream") {
			if (!requireScope("chat:stream")) return;
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}

			if (body.shellTools !== undefined) { if (!requireScope("shell_tools:register")) return; try { validateShellToolCatalogSnapshot(body.shellTools, { allowBrowser: isBrowserEnabled({ allowBrowser: options.allowBrowser, env: options.env }) }); } catch { sendJson(res, 400, { error: "invalid_request", message: "Invalid shellTools catalog" }); return; } }
			// [H4] Reject client-supplied bin or env
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}

			const rawBodyAdapter =
				typeof body.adapter === "string" && body.adapter.trim().length > 0
					? body.adapter.trim()
					: undefined;
			let masterRouting: ReturnType<typeof extractMasterBrainRouting> = null;
			try {
				const snap = await masterStateStore.getSnapshot({
					bridgeId: bridgeIdentity.bridgeId,
					masterEpoch: 0,
					domains: ["settings"],
					sinceRev: 0,
				});
				masterRouting = extractMasterBrainRouting(snap.data.settings);
			} catch {
				masterRouting = null;
			}

			const resolvedAdapterStr = rawBodyAdapter ?? masterRouting?.bridgeAdapter ?? null;
			const adapter = resolvedAdapterStr ? (resolvedAdapterStr as AdapterId) : null;
			if (!adapter || !isKnownAdapter(adapter)) {
				sendJson(res, 400, { error: "invalid_adapter", message: "Unsupported adapter" });
				return;
			}

			if (
				adapter !== "local-openai" &&
				adapter !== "ssh" &&
				workspaceAllow.length === 0
			) {
				sendJson(res, 403, {
					error: "workspace_not_configured",
					message: "No workspace directories are configured (--workspace-allow is required)",
				});
				return;
			}

			const masterMatchesAdapter =
				masterRouting !== null &&
				(!masterRouting.bridgeAdapter || masterRouting.bridgeAdapter === adapter);
			const fallbackMasterModel =
				masterMatchesAdapter && masterRouting
					? (adapter === "local-openai"
							? masterRouting.bridgeLocalOpenAiModel ?? masterRouting.bridgeModel
							: masterRouting.bridgeModel)
					: undefined;
			const model =
				typeof body.model === "string"
					? body.model
					: fallbackMasterModel;
			if (model !== undefined && !validateModelName(model)) {
				sendJson(res, 400, { error: "invalid_model", message: "Invalid model name" });
				return;
			}

			const rawReasoningEffort =
				typeof body.reasoning_effort === "string" && body.reasoning_effort.trim().length > 0
					? body.reasoning_effort.trim()
					: undefined;
			if (rawReasoningEffort !== undefined && !normalizeReasoningEffort(rawReasoningEffort)) {
				sendJson(res, 400, {
					error: "invalid_reasoning_effort",
					message: "Unsupported reasoning_effort",
				});
				return;
			}
			const reasoningEffortFromRequestOrMaster =
				normalizeReasoningEffort(rawReasoningEffort) ??
				(masterMatchesAdapter ? masterRouting?.bridgeReasoningEffort : undefined);

			const isCliAdapter = adapter !== "local-openai" && adapter !== "ssh";
			const rawCwd =
				typeof body.cwd === "string"
					? body.cwd
					: isCliAdapter
						? workspaceAllow[0]
						: undefined;
			let cwd: string | undefined;
			if (rawCwd !== undefined) {
				const validatedCwd = validateWorkspaceCwd(rawCwd, workspaceAllow);
				if (!validatedCwd) {
					sendJson(res, 403, {
						error: "invalid_cwd",
						message: "Workspace cwd is not in --workspace-allow",
					});
					return;
				}
				cwd = validatedCwd;
			}

			const target = typeof body.target === "string" ? body.target : undefined;
			if (adapter === "ssh" && (!target || !validateSshTarget(target, sshAllow))) {
				sendJson(res, 400, {
					error: "invalid_ssh_target",
					message: "SSH target is not in --ssh-allow or has invalid format",
				});
				return;
			}

			const requestId =
				typeof body.requestId === "string" && body.requestId.trim().length > 0
					? body.requestId.trim()
					: crypto.randomUUID();
			let prompt = typeof body.prompt === "string" ? body.prompt : undefined;
			let messages = Array.isArray(body.messages)
				? (body.messages as Array<{ role: string; content: string }>)
				: undefined;
			const managedEndpoint = adapter === "local-openai" ? getManagedEndpoint() : undefined;
			const endpoint =
				(typeof body.endpoint === "string" && body.endpoint.trim().length > 0
					? body.endpoint.trim()
					: undefined) ??
				(masterMatchesAdapter ? masterRouting?.bridgeEndpoint : undefined) ??
				managedEndpoint;
			const reasoningEffort = reasoningEffortFromRequestOrMaster;
			const provider =
				adapter === "local-openai"
					? typeof body.provider === "string" && body.provider.trim().length > 0
						? body.provider.trim()
						: endpoint !== undefined &&
								((managedEndpoint !== undefined &&
									normalizeLocalLlmEndpointKey(endpoint) ===
										normalizeLocalLlmEndpointKey(managedEndpoint)) ||
									isLlamaCppEndpoint(
										endpoint,
										options.env,
										resolveProvidersWithManaged(runtimeConfig.localLlmProviders),
									))
							? "llama.cpp"
							: undefined
					: undefined;
			const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : undefined;
			if (sessionId !== undefined && !validateSessionId(sessionId)) {
				sendJson(res, 400, { error: "invalid_session_id", message: "Invalid sessionId format" });
				return;
			}
			const autoApprove = body.autoApprove === true;
			// Fail fast on a missing CLI before asking the user for approval.
			if (isCliAdapter && !(await executionManager.isCliAdapterAvailable(adapter))) {
				sendJson(res, 424, {
					error: "adapter_unavailable",
					message: `CLI adapter '${adapter}' is not installed on this device`,
				});
				return;
			}
			if (options.requireApproval === true && autoApprove) {
				const normalizedMessages = Array.isArray(messages)
					? messages.map((m) => ({
							role: typeof m?.role === "string" ? m.role : "",
							content: typeof m?.content === "string" ? m.content : "",
						}))
					: [];
				const digest = computeApprovalDigest({
					tokenId,
					method,
					path: pathname,
					body: {
						adapter,
						prompt: prompt ?? "",
						messages: normalizedMessages,
						model: model ?? "",
						target: target ?? "",
						endpoint: endpoint ?? "",
						cwd: cwd ?? "",
						autoApprove: true,
					},
				});
				const approvalHeader = req.headers["x-naia-approval-token"];
				const approvalToken =
					typeof approvalHeader === "string" ? approvalHeader.trim() : "";
				const grantCwd = cwd ?? "default";
				const hasGrant = Boolean(
					approvalToken && approvalCoordinator.consumeApprovalToken(approvalToken, digest),
				);
				if (!hasGrant) {
					const pending = approvalCoordinator.createApproval({
						tool: "cli_auto_approve",
						summary: `Chat stream ${adapter} with autoApprove`,
						digest,
						cwd: grantCwd,
						riskTier: "destructive",
						tokenId,
						commandBasename: adapter,
					});
					await auditLogger.record({
						event: "chat_approval_required",
						method,
						path: pathname,
						status: 202,
						requestId: reqId,
						detail: { approvalId: pending.approvalId, adapter, cwd },
					});
					sendJson(res, 202, {
						approvalId: pending.approvalId,
						challengeId: pending.challengeId,
						approvalCode: pending.approvalCode,
						status: pending.status,
						tool: pending.tool,
						summary: pending.summary,
						riskTier: pending.riskTier,
						digest: pending.digest,
						expiresAt: pending.expiresAt,
					});
					return;
				}
			}
			const memoryNamespace =
				typeof body.memoryNamespace === "string" ? body.memoryNamespace : undefined;

			const originalUserText = (() => {
				if (Array.isArray(messages)) {
					for (let i = messages.length - 1; i >= 0; i--) {
						if (messages[i]?.role === "user" && typeof messages[i]?.content === "string") {
							return messages[i].content;
						}
					}
				}
				return prompt ?? "";
			})();

			if (options.turnHooks) {
				try {
					const before = await options.turnHooks.beforeTurn({
						messages,
						prompt,
						namespace: memoryNamespace,
					});
					if (messages !== undefined) {
						messages = before.messages;
					} else if (before.prompt !== undefined) {
						prompt = before.prompt;
					}
				} catch (err) {
					// Isolate hook failure so chat stream continues uninterrupted
					console.error("[naia-bridge] turnHook failed:", err);
				}
			}

			// Start SSE stream
			if (shellToolsRelay.getTurnOwner(requestId) !== null) { sendJson(res, 409, { error: "invalid_request", message: "Turn already exists" }); return; }
			res.writeHead(200, {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
				Connection: "keep-alive",
			});
			if (body.shellTools !== undefined) shellToolsRelay.registerTurnCatalog({ turnRequestId: requestId, ownerTokenId: tokenId, catalog: body.shellTools, allowBrowser: isBrowserEnabled({ allowBrowser: options.allowBrowser, env: options.env }), emitEvent: (event, payload) => writeSseEvent(res, event, payload) });

			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					if (body.shellTools !== undefined) shellToolsRelay.unregisterTurn(requestId, "shell_disconnected");
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);

			let assistantBuffer = "";
			writeSseEvent(res, "status", {
				requestId,
				stage: "accepted",
				summary: `요청 접수 (${adapter}${model ? ` · ${model}` : ""})`,
				detail: cwd || endpoint || target || undefined,
			});
			let extractedSessionId = sessionId;
			let chatErrorCode: string | null = null;
			const waitAbortable = (ms: number, signal: AbortSignal): Promise<void> =>
				new Promise((resolve) => {
					if (signal.aborted) {
						resolve();
						return;
					}
					const timer = setTimeout(() => {
						signal.removeEventListener("abort", onAbort);
						resolve();
					}, ms);
					const onAbort = () => {
						clearTimeout(timer);
						resolve();
					};
					signal.addEventListener("abort", onAbort, { once: true });
				});
			const shellToolBridge =
				body.shellTools !== undefined
					? {
							getCatalog: () => shellToolsRelay.getTurnCatalog(requestId),
							invoke: async (
								toolReq: ShellToolInvokeRequest,
								signal: AbortSignal,
							): Promise<ShellToolResultEnvelope> => {
								try {
									const first = await shellToolsRelay.invokeTool({
										turnRequestId: requestId,
										ownerTokenId: tokenId,
										request: toolReq,
										signal,
									});
									if (!("status" in first)) {
										return first;
									}
									executionManager.trackPermissionApproval(
										requestId,
										first.approvalId,
									);
									writeSseEvent(res, "approval_request", {
										requestId,
										approvalId: first.approvalId,
										challengeId: first.challengeId,
										approvalCode: first.approvalCode,
										tool: first.tool,
										summary: first.summary,
										riskTier: first.riskTier,
										expiresAt: first.expiresAt,
									});
									while (!signal.aborted) {
										const rec = approvalCoordinator.get(first.approvalId);
										if (!rec || rec.status !== "pending") break;
										await waitAbortable(150, signal);
									}
									if (signal.aborted) {
										approvalCoordinator.cancel(first.approvalId);
										return {
											protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
											callId: first.approvalId,
											tool: toolReq.tool,
											ok: false,
											isError: true,
											output: "User denied or did not approve tool execution.",
											durationMs: 0,
											error: {
												code: "approval_denied",
												message: "Tool approval aborted",
												retryable: false,
											},
										};
									}
									const resolved = approvalCoordinator.get(first.approvalId);
									if (resolved?.status === "approved") {
										const approvalToken = approvalCoordinator.getApprovedToken(
											first.approvalId,
										);
										if (approvalToken) {
											const second = await shellToolsRelay.invokeTool({
												turnRequestId: requestId,
												ownerTokenId: tokenId,
												request: { ...toolReq, approvalToken },
												signal,
											});
											if (!("status" in second)) {
												return second;
											}
										}
									}
									return {
										protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
										callId: first.approvalId,
										tool: toolReq.tool,
										ok: false,
										isError: true,
										output: "User denied or did not approve tool execution.",
										durationMs: 0,
										error: {
											code: "approval_denied",
											message: `Approval ${resolved?.status ?? "denied"}`,
											retryable: false,
										},
									};
								} catch (err) {
									if (err instanceof ShellToolRelayError) {
										return {
											protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
											callId: toolReq.idempotencyKey ?? "err",
											tool: toolReq.tool,
											ok: false,
											isError: true,
											output: `Tool error (${err.code}): ${err.message}`,
											durationMs: 0,
											error: {
												code: err.code,
												message: err.message,
												retryable: false,
											},
										};
									}
									const msg = err instanceof Error ? err.message : String(err);
									return {
										protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
										callId: toolReq.idempotencyKey ?? "err",
										tool: toolReq.tool,
										ok: false,
										isError: true,
										output: `Tool execution error: ${msg}`,
										durationMs: 0,
										error: {
											code: "tool_execution_error",
											message: msg,
											retryable: false,
										},
									};
								}
							},
						}
					: undefined;
			try {
				await executionManager.runChatTurn(
					{
						requestId,
						adapter,
						prompt,
						messages,
						model,
						target,
						endpoint,
						provider,
						reasoning_effort: reasoningEffort,
						cwd,
						sessionId,
						autoApprove,
						hasShellTools: body.shellTools !== undefined,
						shellToolBridge,
					},
					{
						onStatus: (stage, summary, detail) =>
							writeSseEvent(res, "status", { requestId, stage, summary, detail }),
						onStderr: (text) =>
							writeSseEvent(res, "stderr", { requestId, text }),
						onSessionId: (sid) => {
							extractedSessionId = sid;
						},
					onApprovalRequest: (payload) =>
						writeSseEvent(res, "approval_request", {
							requestId,
							approvalId: payload.approvalId,
							challengeId: payload.challengeId,
							approvalCode: payload.approvalCode,
							tool: payload.tool,
							summary: payload.summary,
							riskTier: payload.riskTier,
							expiresAt: payload.expiresAt,
						}),
						onDelta: (text) => {
							assistantBuffer += text;
							writeSseEvent(res, "delta", { requestId, text });
						},
						onDone: () => {
							writeSseEvent(res, "done", {
								requestId,
								...(extractedSessionId ? { sessionId: extractedSessionId } : {}),
							});
							if (options.turnHooks) {
								void options.turnHooks
									.afterTurn({
										userText: originalUserText,
										assistantText: assistantBuffer,
										namespace: memoryNamespace,
										sourcePath: cwd,
									})
									.catch((err) => {
										// Isolate post-turn hook failure
										console.error("[naia-bridge] turnHook failed:", err);
									});
							}
						},
						onError: (code, message) => {
							chatErrorCode = code;
							writeSseEvent(res, "error", { requestId, code, message });
						},
					},
					connAbort.signal,
				);
			} finally {
				if (body.shellTools !== undefined) shellToolsRelay.unregisterTurn(requestId, "turn_canceled");
				res.off("close", onClose);
				recordAudit({
					event: chatErrorCode ? "chat_stream_error" : "chat_stream",
					method,
					path: pathname,
					status: chatErrorCode ? 502 : 200,
					requestId: reqId,
					detail: {
						turnRequestId: requestId,
						adapter,
						...(model ? { model } : {}),
						...(cwd ? { cwd } : {}),
						...(extractedSessionId ? { sessionId: extractedSessionId } : {}),
						...(chatErrorCode ? { error: chatErrorCode } : {}),
					},
				});
				if (!res.writableEnded) {
					res.end();
				}
			}
			return;
		}

		sendJson(res, 404, { error: "not_found", message: "Endpoint not found" });
	}

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(requestedPort, bindHost, () => {
			server.off("error", reject);
			const addr = server.address();
			if (addr && typeof addr === "object") {
				actualPort = addr.port;
			}
			resolve();
		});
	});

	// Claude permission-prompt bridge: the helper reaches the bridge over loopback.
	const loopbackHost = toLoopbackProbeHost(bindHost);
	executionManager.setLoopbackBaseUrl(`http://${loopbackHost}:${actualPort}`);

	let draining: Promise<{ forcedAbort: boolean }> | undefined;
	const drainAndClose: BridgeServerHandle["drainAndClose"] = (drainOptions = {}) => {
		if (draining) return draining;
		draining = (async () => {
			const graceMs = Number.isFinite(drainOptions.graceMs) ? Math.max(0, drainOptions.graceMs!) : 5000;
			const relay = drainOptions.relayClient;
			let forcedAbort = false;
			const hasWork = () => executionManager.activeCount() > 0 || (relay?.inFlightCount() ?? 0) > 0;
			const abortStragglers = () => {
				if (!forcedAbort && hasWork()) {
					forcedAbort = true;
					executionManager.abortAll();
					relay?.abortInFlight();
				}
			};
			const started = Date.now();
			let deadlineTimer: ReturnType<typeof setTimeout>;
			const deadline = new Promise<void>((resolve) => {
				deadlineTimer = setTimeout(() => {
					abortStragglers();
					server.closeAllConnections();
					resolve();
				}, graceMs + 2000);
			});
			const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
			server.closeIdleConnections?.();
			relay?.stopAccepting();
			const waitForWork = async (until: number) => {
				while (hasWork() && Date.now() < until) {
					await new Promise<void>((resolve) => setTimeout(resolve, Math.min(25, Math.max(0, until - Date.now()))));
				}
			};
			try {
				await waitForWork(started + graceMs);
				abortStragglers();
				if (forcedAbort) await waitForWork(Math.min(Date.now() + 500, started + graceMs + 2000));
				await Promise.race([relay?.close({ abortActive: false }).catch(() => {}) ?? Promise.resolve(), deadline]);
				await Promise.race([httpClosed, deadline]);
				if (options.leaseManager && options.leaseOwnerId) {
					const status = options.leaseManager.getLeaseStatus({ selfOwnerId: options.leaseOwnerId });
					if (!status.expired && status.mode === "active") {
						await Promise.race([options.leaseManager.releaseLease({ ownerId: options.leaseOwnerId }).catch(() => {}), deadline]);
					}
				}
				await Promise.race([auditLogger.flush().catch(() => {}), deadline]);
				await Promise.race([managedLlama.dispose().catch(() => {}), deadline]);
				return { forcedAbort };
			} finally {
				clearTimeout(deadlineTimer!);
				cleanupAllChunkUploads();
			}
		})();
		return draining;
	};

	return {
		get server() { return server; },
		get host() { return bindHost; },
		get port() { return actualPort; },
		identity: bridgeIdentity,
		pairingStore,
		masterStateStore,
		masterAttachmentsStore,
		executionManager,
		adapterRegistry,
		approvalCoordinator,
		shellToolsRelay,
		auditLogger,
		managedLlama,
		leaseManager: options.leaseManager,
		pairingCode,
		execAuditLog,
		...(controlSessions ? { mintStartupBootstrapCode: (ttlMs?: number) => controlSessions.mintBootstrapCode(ttlMs) } : {}),
		getRuntimeConfig: () => runtimeConfig,
		updateRuntimeConfig,
		drainAndClose,
		close: async () => {
			cleanupAllChunkUploads();
			executionManager.abortAll();
			await managedLlama.dispose();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
			await auditLogger.flush();
		},
	};
}
