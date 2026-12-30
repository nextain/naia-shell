import {
	type LocalBridgeConfig,
	commitPairedLocalBridgeSession,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenGeneration,
	getLocalBridgeTokenStorageKind,
	getLocalBridgeTokenTargetKey,
	isLoopbackTargetUrl,
	loadLocalBridgeConfig,
	pairLocalBridge,
	saveLocalBridgeConfig,
} from "./local-bridge-client";
import { isWebMode } from "./web-assets";

export type DesktopSidecarMode = "embedded" | "external-loopback" | "stopped";

export interface DesktopSidecarSnapshot {
	running: boolean;
	mode: DesktopSidecarMode;
	host: string | null;
	port: number | null;
	pairingCode: string | null;
	bridgeId: string | null;
	error: string | null;
}

export interface DesktopLocalBridgeConfig {
	base_url?: string | null;
	transport_mode?: string | null;
	relay_url?: string | null;
	bridge_id?: string | null;
	workspace_allow: string[];
	allow_exec: boolean;
	allow_browser: boolean;
}

export interface DesktopSidecarStartOptions {
	nodeBin?: string;
	entryScript?: string;
	stateDir?: string;
	workspaceAllow?: string[];
	allowExec?: boolean;
	allowBrowser?: boolean;
	relayUrl?: string;
	forceRestart?: boolean;
}

export type DesktopIpcInvoke = (
	cmd: string,
	args?: Record<string, unknown>,
) => Promise<unknown>;

export interface DesktopBridgeIpcDeps {
	invokeFn?: DesktopIpcInvoke;
	fetchImpl?: typeof fetch;
	persistToken?: boolean;
	getPersistToken?: () => boolean;
	adkPath?: string;
	workspaceAllow?: string[];
	allowExec?: boolean;
	allowBrowser?: boolean;
	relayUrl?: string;
	signal?: AbortSignal;
	shouldCommit?: () => boolean;
	preserveDifferentLiveSession?: boolean;
}

export type AutoStartAndPairResult =
	| {
			ok: true;
			baseUrl: string;
			token: string;
			snapshot: DesktopSidecarSnapshot;
	  }
	| {
			ok: false;
			externalLoopbackRequired: boolean;
			message: string;
	  };

interface RawSidecarSnapshot {
	running?: unknown;
	mode?: unknown;
	host?: unknown;
	port?: unknown;
	pairingCode?: unknown;
	pairing_code?: unknown;
	bridgeId?: unknown;
	bridge_id?: unknown;
	error?: unknown;
}

interface TauriInternalsWindow {
	__TAURI_INTERNALS__?: {
		invoke?: DesktopIpcInvoke;
	};
}

function getTauriWindow(): TauriInternalsWindow | null {
	if (typeof window === "undefined") return null;
	return window as unknown as TauriInternalsWindow;
}

export function isDesktopBridgeIpcAvailable(
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
): boolean {
	if (isWebMode()) {
		return false;
	}
	if (typeof deps?.invokeFn === "function") {
		return true;
	}
	const win = getTauriWindow();
	return Boolean(win && win.__TAURI_INTERNALS__);
}

type SidecarIpcCommand =
	| "naia_bridge_sidecar_status"
	| "naia_bridge_sidecar_start"
	| "naia_bridge_sidecar_stop"
	| "naia_bridge_get_config"
	| "naia_bridge_set_config";

async function invokeSidecarCommand(
	cmd: SidecarIpcCommand,
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
	args?: Record<string, unknown>,
): Promise<unknown> {
	if (typeof deps?.invokeFn === "function") {
		return deps.invokeFn(cmd, args);
	}
	const win = getTauriWindow();
	if (typeof win?.__TAURI_INTERNALS__?.invoke === "function") {
		return win.__TAURI_INTERNALS__.invoke(cmd, args);
	}
	const mod = await import("@tauri-apps/api/core");
	switch (cmd) {
		case "naia_bridge_sidecar_status":
			return mod.invoke("naia_bridge_sidecar_status", args);
		case "naia_bridge_sidecar_start":
			return mod.invoke("naia_bridge_sidecar_start", args);
		case "naia_bridge_sidecar_stop":
			return mod.invoke("naia_bridge_sidecar_stop", args);
		case "naia_bridge_get_config":
			return mod.invoke("naia_bridge_get_config", args);
		case "naia_bridge_set_config":
			return mod.invoke("naia_bridge_set_config", args);
	}
}

function normalizeDesktopBridgeConfig(raw: unknown): DesktopLocalBridgeConfig {
	const obj =
		raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const rawWorkspaces = Array.isArray(obj.workspace_allow)
		? obj.workspace_allow
		: Array.isArray(obj.workspaceAllow)
			? obj.workspaceAllow
			: [];
	const workspaceAllow = rawWorkspaces
		.filter((v): v is string => typeof v === "string")
		.map((v) => v.trim())
		.filter((v) => v.length > 0);
	return {
		base_url: typeof obj.base_url === "string" ? obj.base_url : null,
		transport_mode:
			typeof obj.transport_mode === "string" ? obj.transport_mode : null,
		relay_url: typeof obj.relay_url === "string" ? obj.relay_url : null,
		bridge_id: typeof obj.bridge_id === "string" ? obj.bridge_id : null,
		workspace_allow: workspaceAllow,
		allow_exec: Boolean(obj.allow_exec ?? obj.allowExec),
		allow_browser: Boolean(obj.allow_browser ?? obj.allowBrowser),
	};
}

export async function getDesktopLocalBridgeConfig(
	adkPath: string,
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
): Promise<DesktopLocalBridgeConfig> {
	const raw = await invokeSidecarCommand("naia_bridge_get_config", deps, {
		adkPath,
	});
	return normalizeDesktopBridgeConfig(raw);
}

export async function setDesktopLocalBridgeConfig(
	adkPath: string,
	config: DesktopLocalBridgeConfig,
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
): Promise<boolean> {
	const res = await invokeSidecarCommand("naia_bridge_set_config", deps, {
		adkPath,
		config: {
			base_url: config.base_url ?? null,
			transport_mode: config.transport_mode ?? null,
			relay_url: config.relay_url ?? null,
			bridge_id: config.bridge_id ?? null,
			workspace_allow: config.workspace_allow
				.map((s) => s.trim())
				.filter((s) => s.length > 0),
			allow_exec: Boolean(config.allow_exec),
			allow_browser: Boolean(config.allow_browser),
		},
	});
	return Boolean(res);
}

function normalizeMode(raw: unknown): DesktopSidecarMode {
	if (
		raw === "embedded" ||
		raw === "external-loopback" ||
		raw === "stopped"
	) {
		return raw;
	}
	return "stopped";
}

function normalizeSnapshot(raw: unknown): DesktopSidecarSnapshot {
	const obj =
		raw && typeof raw === "object" ? (raw as RawSidecarSnapshot) : {};
	const rawCode =
		typeof obj.pairingCode === "string"
			? obj.pairingCode
			: typeof obj.pairing_code === "string"
				? obj.pairing_code
				: null;
	const rawBridgeId =
		typeof obj.bridgeId === "string"
			? obj.bridgeId
			: typeof obj.bridge_id === "string"
				? obj.bridge_id
				: null;
	return {
		running: Boolean(obj.running),
		mode: normalizeMode(obj.mode),
		host: typeof obj.host === "string" && obj.host.trim() ? obj.host.trim() : null,
		port:
			typeof obj.port === "number" &&
			Number.isInteger(obj.port) &&
			obj.port > 0 &&
			obj.port <= 65535
				? obj.port
				: null,
		pairingCode: rawCode && rawCode.trim().length > 0 ? rawCode.trim() : null,
		bridgeId:
			rawBridgeId && rawBridgeId.trim().length > 0 ? rawBridgeId.trim() : null,
		error:
			typeof obj.error === "string" && obj.error.trim().length > 0
				? obj.error.trim()
				: null,
	};
}

function isLoopbackHost(host: string): boolean {
	const trimmed = host.trim().toLowerCase();
	if (trimmed === "localhost" || trimmed === "::1" || trimmed === "[::1]") {
		return true;
	}
	const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
		trimmed,
	);
	if (!ipv4Match) return false;
	const octets = ipv4Match.slice(1).map(Number);
	if (octets.some((n) => n < 0 || n > 255)) return false;
	return octets[0] === 127;
}

function formatLoopbackBaseUrl(host: string, port: number): string {
	const trimmed = host.trim();
	const formattedHost =
		trimmed === "::1" ? "[::1]" : trimmed;
	return `http://${formattedHost}:${port}`;
}

export async function getDesktopSidecarStatus(
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
): Promise<DesktopSidecarSnapshot> {
	const raw = await invokeSidecarCommand("naia_bridge_sidecar_status", deps);
	return normalizeSnapshot(raw);
}

function buildSidecarStartArgs(
	startOpts?: DesktopSidecarStartOptions,
): Record<string, unknown> | undefined {
	if (!startOpts) return undefined;
	const args: Record<string, unknown> = {};
	if (startOpts.nodeBin && startOpts.nodeBin.trim()) {
		args.nodeBin = startOpts.nodeBin.trim();
	}
	if (startOpts.entryScript && startOpts.entryScript.trim()) {
		args.entryScript = startOpts.entryScript.trim();
	}
	if (startOpts.stateDir && startOpts.stateDir.trim()) {
		args.stateDir = startOpts.stateDir.trim();
	}
	if (Array.isArray(startOpts.workspaceAllow)) {
		const cleaned = startOpts.workspaceAllow
			.map((s) => s.trim())
			.filter((s) => s.length > 0);
		if (cleaned.length > 0) {
			args.workspaceAllow = cleaned;
		}
	}
	if (typeof startOpts.allowExec === "boolean") {
		args.allowExec = startOpts.allowExec;
	}
	if (typeof startOpts.allowBrowser === "boolean") {
		args.allowBrowser = startOpts.allowBrowser;
	}
	if (typeof startOpts.relayUrl === "string" && startOpts.relayUrl.trim()) {
		args.relayUrl = startOpts.relayUrl.trim();
	}
	if (startOpts.forceRestart === true) {
		args.forceRestart = true;
	}
	return Object.keys(args).length > 0 ? args : undefined;
}

export async function startDesktopSidecar(
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
	startOpts?: DesktopSidecarStartOptions,
): Promise<DesktopSidecarSnapshot> {
	const raw = await invokeSidecarCommand(
		"naia_bridge_sidecar_start",
		deps,
		buildSidecarStartArgs(startOpts),
	);
	return normalizeSnapshot(raw);
}

export const startDesktopLocalBridgeSidecar = startDesktopSidecar;

const desktopSidecarStopListeners = new Set<() => void>();

export function onDesktopSidecarStopped(listener: () => void): () => void {
	desktopSidecarStopListeners.add(listener);
	return () => {
		desktopSidecarStopListeners.delete(listener);
	};
}

export async function stopDesktopSidecar(
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
	options?: { notifyListeners?: boolean },
): Promise<void> {
	await invokeSidecarCommand("naia_bridge_sidecar_stop", deps);
	if (options?.notifyListeners !== false) {
		for (const listener of desktopSidecarStopListeners) {
			try {
				listener();
			} catch {
				// ignore listener error
			}
		}
	}
}

function resolveDesktopAdkPath(
	deps?: Pick<DesktopBridgeIpcDeps, "adkPath">,
): string {
	if (typeof deps?.adkPath === "string" && deps.adkPath.trim()) {
		return deps.adkPath.trim();
	}
	if (typeof localStorage !== "undefined") {
		try {
			const stored = localStorage.getItem("naia-adk-path");
			if (stored && stored.trim()) {
				return stored.trim();
			}
		} catch {
			// Ignore storage access errors
		}
	}
	return "";
}

function isConsumedOrInvalidCodeError(err?: string): boolean {
	if (!err) return false;
	const lower = err.toLowerCase();
	return (
		lower.includes("no active pairing code") ||
		lower.includes("no_active_code") ||
		lower.includes("code_locked_out") ||
		lower.includes("invalid_code") ||
		lower.includes("expired") ||
		lower.includes("pairing_code") ||
		lower.includes("pairing code")
	);
}

/**
 * Starts the embedded `naia-bridge` sidecar via Tauri IPC and immediately
 * exchanges the ephemeral 6-digit pairing code for a Bearer token [H3, H6, M8].
 *
 * Security invariant: raw `pairingCode` is never logged or persisted to storage.
 */
export async function autoStartAndPairDesktopBridge(
	deps?: DesktopBridgeIpcDeps,
): Promise<AutoStartAndPairResult> {
	const isAborted = (): boolean =>
		Boolean(
			deps?.signal?.aborted || (deps?.shouldCommit && !deps.shouldCommit()),
		);
	if (isAborted()) {
		return {
			ok: false,
			externalLoopbackRequired: false,
			message: "aborted",
		};
	}
	const hasActiveRelaySession = (): boolean => {
		if (!deps?.preserveDifferentLiveSession) return false;
		const liveCfg = loadLocalBridgeConfig();
		return (
			liveCfg.transportMode === "relay" &&
			getLocalBridgeToken(getLocalBridgeTargetKey(liveCfg)) !== null
		);
	};
	if (hasActiveRelaySession()) {
		return {
			ok: false,
			externalLoopbackRequired: false,
			message: "external_session_active",
		};
	}

	const resolvePersistToken = (): boolean =>
		deps?.getPersistToken
			? deps.getPersistToken()
			: (deps?.persistToken ?? loadLocalBridgeConfig().persistToken);

	let workspaceAllow = deps?.workspaceAllow;
	let allowExec = deps?.allowExec;
	let allowBrowser = deps?.allowBrowser;
	let relayUrl = deps?.relayUrl;

	const needsHydration =
		workspaceAllow === undefined ||
		allowExec === undefined ||
		allowBrowser === undefined ||
		relayUrl === undefined;

	if (needsHydration) {
		const adkPath = resolveDesktopAdkPath(deps);
		if (adkPath) {
			try {
				const persisted = await getDesktopLocalBridgeConfig(adkPath, deps);
				if (workspaceAllow === undefined && persisted.workspace_allow.length > 0) {
					workspaceAllow = persisted.workspace_allow;
				}
				if (allowExec === undefined) {
					allowExec = persisted.allow_exec;
				}
				if (allowBrowser === undefined) {
					allowBrowser = persisted.allow_browser;
				}
				if (relayUrl === undefined) {
					const persistedRelay =
						persisted.transport_mode === "relay" || persisted.transport_mode == null
							? persisted.relay_url?.trim()
							: undefined;
					if (persistedRelay) {
						relayUrl = persistedRelay;
					}
				}
			} catch {
				// Best-effort hydration; ignore if unavailable or web mode
			}
		}
		if (relayUrl === undefined) {
			const webCfg = loadLocalBridgeConfig();
			if (webCfg.transportMode === "relay" && webCfg.relayUrl?.trim()) {
				relayUrl = webCfg.relayUrl.trim();
			}
		}
	}

	const persistDesktopHttpConfigBestEffort = async (
		commitCfg: LocalBridgeConfig,
	): Promise<void> => {
		const adkPath = resolveDesktopAdkPath(deps);
		if (!adkPath) return;
		try {
			await setDesktopLocalBridgeConfig(
				adkPath,
				{
					base_url: commitCfg.baseUrl,
					transport_mode: "http",
					relay_url: commitCfg.relayUrl ?? null,
					bridge_id: commitCfg.bridgeId ?? null,
					workspace_allow: workspaceAllow ?? [],
					allow_exec: Boolean(allowExec),
					allow_browser: Boolean(allowBrowser),
				},
				deps,
			);
		} catch {
			// Best-effort persistence
		}
	};

	const tryReuseExistingToken = async (
		baseUrl: string,
		httpTargetKey: string,
		activeSnapshot: DesktopSidecarSnapshot,
	): Promise<AutoStartAndPairResult | null> => {
		const priorCfg = loadLocalBridgeConfig();
		const storedTokenTarget = getLocalBridgeTokenTargetKey();
		const existingToken = getLocalBridgeToken(httpTargetKey);
		const canReuseExistingToken =
			Boolean(existingToken) &&
			(storedTokenTarget === httpTargetKey ||
				(storedTokenTarget === null &&
					getLocalBridgeTargetKey(priorCfg) === httpTargetKey));
		if (!existingToken || !canReuseExistingToken) {
			return null;
		}
		if (isAborted()) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		const effectivePersistToken = resolvePersistToken();
		const commitCfg: LocalBridgeConfig = {
			...loadLocalBridgeConfig(),
			transportMode: "http",
			baseUrl,
			embeddedSidecar: true,
			persistToken: effectivePersistToken,
			bridgeId: activeSnapshot.bridgeId?.trim() || undefined,
		};
		const actualStorageKind = getLocalBridgeTokenStorageKind(httpTargetKey);
		const needsStorageMigration =
			storedTokenTarget === null ||
			(actualStorageKind !== null &&
				(actualStorageKind === "local") !== effectivePersistToken);
		if (needsStorageMigration) {
			const stored = commitPairedLocalBridgeSession({
				token: existingToken,
				persistToken: effectivePersistToken,
				targetKey: httpTargetKey,
				config: commitCfg,
			});
			if (!stored) {
				return {
					ok: false,
					externalLoopbackRequired: false,
					message: "Failed to store bridge credential in browser storage",
				};
			}
		} else {
			const saved = saveLocalBridgeConfig(commitCfg);
			if (!saved) {
				return {
					ok: false,
					externalLoopbackRequired: false,
					message:
						"Failed to persist bridge configuration in browser storage",
				};
			}
		}
		const reusedTokenGen = getLocalBridgeTokenGeneration();
		const canCommitPostReuse = (checkTarget = false): boolean =>
			!deps?.signal?.aborted &&
			getLocalBridgeTokenGeneration() === reusedTokenGen &&
			getLocalBridgeToken(httpTargetKey) === existingToken &&
			(checkTarget
				? getLocalBridgeTargetKey(loadLocalBridgeConfig()) === httpTargetKey
				: needsStorageMigration || !isAborted());
		if (!canCommitPostReuse(true)) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		await persistDesktopHttpConfigBestEffort(commitCfg);
		if (!canCommitPostReuse(true)) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		return {
			ok: true,
			baseUrl,
			token: existingToken,
			snapshot: activeSnapshot,
		};
	};

	const restartSidecarAndPairOnce = async (): Promise<AutoStartAndPairResult> => {
		if (isAborted()) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		await stopDesktopSidecar(deps, { notifyListeners: false }).catch(() => {});
		if (isAborted()) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		let freshSnapshot: DesktopSidecarSnapshot;
		try {
			freshSnapshot = await startDesktopLocalBridgeSidecar(deps, {
				workspaceAllow,
				allowExec,
				allowBrowser,
				relayUrl,
				forceRestart: true,
			});
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return {
				ok: false,
				externalLoopbackRequired: message.includes(
					"external_loopback_required",
				),
				message,
			};
		}
		if (isAborted()) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		if (
			freshSnapshot.mode === "external-loopback" ||
			Boolean(freshSnapshot.error?.includes("external_loopback_required"))
		) {
			return {
				ok: false,
				externalLoopbackRequired: true,
				message:
					freshSnapshot.error ??
					"external_loopback_required: external loopback bridge required in this environment",
			};
		}
		if (
			!freshSnapshot.host ||
			!isLoopbackHost(freshSnapshot.host) ||
			!freshSnapshot.port
		) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "Invalid loopback host or port returned by embedded sidecar",
			};
		}
		if (!freshSnapshot.pairingCode) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message:
					"Embedded bridge restarted without issuing a fresh pairing code",
			};
		}
		const freshBaseUrl = formatLoopbackBaseUrl(
			freshSnapshot.host,
			freshSnapshot.port,
		);
		const effectivePersistToken = resolvePersistToken();
		const commitCfg: LocalBridgeConfig = {
			...loadLocalBridgeConfig(),
			transportMode: "http",
			baseUrl: freshBaseUrl,
			embeddedSidecar: true,
			persistToken: effectivePersistToken,
			bridgeId: freshSnapshot.bridgeId?.trim() || undefined,
		};
		const retryPairRes = await pairLocalBridge(
			freshBaseUrl,
			freshSnapshot.pairingCode,
			{
				persistToken: effectivePersistToken,
				getPersistToken: resolvePersistToken,
				fetchImpl: deps?.fetchImpl,
				transportMode: "http",
				bridgeId: freshSnapshot.bridgeId ?? undefined,
				signal: deps?.signal,
				shouldCommit: deps?.shouldCommit,
				commitConfig: commitCfg,
			},
		);
		if (!retryPairRes.ok) {
			if (retryPairRes.error === "aborted" || isAborted()) {
				return {
					ok: false,
					externalLoopbackRequired: false,
					message: "aborted",
				};
			}
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: retryPairRes.error ?? "Failed to pair with embedded bridge",
			};
		}
		const pairedTokenGen = getLocalBridgeTokenGeneration();
		const finalCommitCfg: LocalBridgeConfig = {
			...commitCfg,
			persistToken: resolvePersistToken(),
		};
		const commitTargetKey = getLocalBridgeTargetKey(finalCommitCfg);
		const pairedToken = getLocalBridgeToken(commitTargetKey);
		const canCommitPostPair = (checkTarget = false): boolean =>
			!deps?.signal?.aborted &&
			Boolean(pairedToken) &&
			getLocalBridgeTokenGeneration() === pairedTokenGen &&
			getLocalBridgeToken(commitTargetKey) === pairedToken &&
			(!checkTarget ||
				getLocalBridgeTargetKey(loadLocalBridgeConfig()) === commitTargetKey);
		if (!canCommitPostPair(true)) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		await persistDesktopHttpConfigBestEffort(finalCommitCfg);
		if (!canCommitPostPair(true)) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		return {
			ok: true,
			baseUrl: freshBaseUrl,
			token: pairedToken ?? "",
			snapshot: freshSnapshot,
		};
	};

	if (isAborted()) {
		return {
			ok: false,
			externalLoopbackRequired: false,
			message: "aborted",
		};
	}
	if (hasActiveRelaySession()) {
		return {
			ok: false,
			externalLoopbackRequired: false,
			message: "external_session_active",
		};
	}

	let snapshot: DesktopSidecarSnapshot;
	try {
		snapshot = await startDesktopLocalBridgeSidecar(deps, {
			workspaceAllow,
			allowExec,
			allowBrowser,
			relayUrl,
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const isExternalLoopback = message.includes("external_loopback_required");
		return {
			ok: false,
			externalLoopbackRequired: isExternalLoopback,
			message,
		};
	}

	if (isAborted()) {
		return {
			ok: false,
			externalLoopbackRequired: false,
			message: "aborted",
		};
	}

	if (
		snapshot.mode === "external-loopback" ||
		Boolean(snapshot.error?.includes("external_loopback_required"))
	) {
		return {
			ok: false,
			externalLoopbackRequired: true,
			message:
				snapshot.error ??
				"external_loopback_required: external loopback bridge required in this environment",
		};
	}

	if (!snapshot.host || !isLoopbackHost(snapshot.host) || !snapshot.port) {
		return {
			ok: false,
			externalLoopbackRequired: false,
			message: "Invalid loopback host or port returned by embedded sidecar",
		};
	}

	const baseUrl = formatLoopbackBaseUrl(snapshot.host, snapshot.port);
	const httpCfg: LocalBridgeConfig = {
		...loadLocalBridgeConfig(),
		transportMode: "http",
		baseUrl,
		...(snapshot.bridgeId ? { bridgeId: snapshot.bridgeId } : {}),
	};
	const httpTargetKey = getLocalBridgeTargetKey(httpCfg);

	if (deps?.preserveDifferentLiveSession) {
		const liveCfg = loadLocalBridgeConfig();
		const liveTargetKey = getLocalBridgeTargetKey(liveCfg);
		const liveToken = getLocalBridgeToken(liveTargetKey);
		const isSameEmbeddedBridgePortChange =
			liveCfg.embeddedSidecar !== false &&
			liveCfg.transportMode !== "relay" &&
			isLoopbackTargetUrl(liveCfg.baseUrl) &&
			typeof liveCfg.bridgeId === "string" &&
			liveCfg.bridgeId.trim().length > 0 &&
			typeof snapshot.bridgeId === "string" &&
			snapshot.bridgeId.trim().length > 0 &&
			liveCfg.bridgeId.trim() === snapshot.bridgeId.trim();
		if (
			liveToken !== null &&
			liveTargetKey !== httpTargetKey &&
			!isSameEmbeddedBridgePortChange
		) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "external_session_active",
			};
		}
	}

	if (snapshot.pairingCode) {
		const effectivePersistToken = resolvePersistToken();
		const commitCfg: LocalBridgeConfig = {
			...loadLocalBridgeConfig(),
			transportMode: "http",
			baseUrl,
			embeddedSidecar: true,
			persistToken: effectivePersistToken,
			bridgeId: snapshot.bridgeId?.trim() || undefined,
		};
		const pairRes = await pairLocalBridge(baseUrl, snapshot.pairingCode, {
			persistToken: effectivePersistToken,
			getPersistToken: resolvePersistToken,
			fetchImpl: deps?.fetchImpl,
			transportMode: "http",
			bridgeId: snapshot.bridgeId ?? undefined,
			signal: deps?.signal,
			shouldCommit: deps?.shouldCommit,
			commitConfig: commitCfg,
		});
		if (!pairRes.ok) {
			if (pairRes.error === "aborted" || isAborted()) {
				return {
					ok: false,
					externalLoopbackRequired: false,
					message: "aborted",
				};
			}
			if (isConsumedOrInvalidCodeError(pairRes.error)) {
				const reused = await tryReuseExistingToken(
					baseUrl,
					httpTargetKey,
					snapshot,
				);
				if (reused) return reused;
				return restartSidecarAndPairOnce();
			}
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: pairRes.error ?? "Failed to pair with embedded bridge",
			};
		}
		const pairedTokenGen = getLocalBridgeTokenGeneration();
		const finalCommitCfg: LocalBridgeConfig = {
			...commitCfg,
			persistToken: resolvePersistToken(),
		};
		const commitTargetKey = getLocalBridgeTargetKey(finalCommitCfg);
		const pairedToken = getLocalBridgeToken(commitTargetKey);
		const canCommitPostPair = (checkTarget = false): boolean =>
			!deps?.signal?.aborted &&
			Boolean(pairedToken) &&
			getLocalBridgeTokenGeneration() === pairedTokenGen &&
			getLocalBridgeToken(commitTargetKey) === pairedToken &&
			(!checkTarget ||
				getLocalBridgeTargetKey(loadLocalBridgeConfig()) === commitTargetKey);
		if (!canCommitPostPair(true)) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		await persistDesktopHttpConfigBestEffort(finalCommitCfg);
		if (!canCommitPostPair(true)) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: "aborted",
			};
		}
		return {
			ok: true,
			baseUrl,
			token: pairedToken ?? "",
			snapshot,
		};
	}

	if (isAborted()) {
		return {
			ok: false,
			externalLoopbackRequired: false,
			message: "aborted",
		};
	}
	const reused = await tryReuseExistingToken(baseUrl, httpTargetKey, snapshot);
	if (reused) return reused;

	return restartSidecarAndPairOnce();
}
