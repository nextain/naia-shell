import {
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	pairLocalBridge,
	saveLocalBridgeConfig,
} from "./local-bridge-client";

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

export type DesktopIpcInvoke = (
	cmd: string,
	args?: Record<string, unknown>,
) => Promise<unknown>;

export interface DesktopBridgeIpcDeps {
	invokeFn?: DesktopIpcInvoke;
	fetchImpl?: typeof fetch;
	persistToken?: boolean;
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
	if (typeof deps?.invokeFn === "function") {
		return true;
	}
	const win = getTauriWindow();
	return Boolean(win && win.__TAURI_INTERNALS__);
}

type SidecarIpcCommand =
	| "naia_bridge_sidecar_status"
	| "naia_bridge_sidecar_start"
	| "naia_bridge_sidecar_stop";

async function invokeSidecarCommand(
	cmd: SidecarIpcCommand,
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
): Promise<unknown> {
	if (typeof deps?.invokeFn === "function") {
		return deps.invokeFn(cmd, undefined);
	}
	const win = getTauriWindow();
	if (typeof win?.__TAURI_INTERNALS__?.invoke === "function") {
		return win.__TAURI_INTERNALS__.invoke(cmd, undefined);
	}
	const mod = await import("@tauri-apps/api/core");
	switch (cmd) {
		case "naia_bridge_sidecar_status":
			return mod.invoke("naia_bridge_sidecar_status", undefined);
		case "naia_bridge_sidecar_start":
			return mod.invoke("naia_bridge_sidecar_start", undefined);
		case "naia_bridge_sidecar_stop":
			return mod.invoke("naia_bridge_sidecar_stop", undefined);
	}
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

export async function startDesktopSidecar(
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
): Promise<DesktopSidecarSnapshot> {
	const raw = await invokeSidecarCommand("naia_bridge_sidecar_start", deps);
	return normalizeSnapshot(raw);
}

export async function stopDesktopSidecar(
	deps?: Pick<DesktopBridgeIpcDeps, "invokeFn">,
): Promise<void> {
	await invokeSidecarCommand("naia_bridge_sidecar_stop", deps);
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
	let snapshot: DesktopSidecarSnapshot;
	try {
		snapshot = await startDesktopSidecar(deps);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const isExternalLoopback = message.includes("external_loopback_required");
		return {
			ok: false,
			externalLoopbackRequired: isExternalLoopback,
			message,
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

	if (snapshot.pairingCode) {
		const pairRes = await pairLocalBridge(baseUrl, snapshot.pairingCode, {
			persistToken: deps?.persistToken ?? false,
			fetchImpl: deps?.fetchImpl,
		});
		if (!pairRes.ok) {
			return {
				ok: false,
				externalLoopbackRequired: false,
				message: pairRes.error ?? "Failed to pair with embedded bridge",
			};
		}
		const token = getLocalBridgeToken() ?? "";
		saveLocalBridgeConfig({
			...loadLocalBridgeConfig(),
			baseUrl,
			...(snapshot.bridgeId ? { bridgeId: snapshot.bridgeId } : {}),
		});
		return {
			ok: true,
			baseUrl,
			token,
			snapshot,
		};
	}

	const existingToken = getLocalBridgeToken();
	if (existingToken) {
		saveLocalBridgeConfig({
			...loadLocalBridgeConfig(),
			baseUrl,
			...(snapshot.bridgeId ? { bridgeId: snapshot.bridgeId } : {}),
		});
		return {
			ok: true,
			baseUrl,
			token: existingToken,
			snapshot,
		};
	}

	return {
		ok: false,
		externalLoopbackRequired: false,
		message: "Embedded bridge is running without a pairing code or active token",
	};
}
