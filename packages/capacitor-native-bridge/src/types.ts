import type { CapacitorNaiaExtBridgePlugin } from "./ext-bridge.js";

export type {
	CapacitorExtBridgeClient,
	CapacitorNaiaExtBridgePlugin,
	ExtBridgeCleanupAtomicExportResult,
	ExtBridgeDraftDiscardResult,
	ExtBridgeDraftGetNativeResult,
	ExtBridgeDraftListResult,
	ExtBridgeDraftMetadata,
	ExtBridgeDraftProbeResult,
	ExtBridgeDraftPurgeResult,
	ExtBridgeDraftPutResult,
	ExtBridgeErrorCode,
	ExtBridgeErrorResult,
	ExtBridgeOpenFileNativeResult,
	ExtBridgeOpenFileRequest,
	ExtBridgePrepareTwoPhaseSaveResult,
	ExtBridgeSaveCommitMode,
	ExtBridgeSaveCopyAbortResult,
	ExtBridgeSaveCopyCommitResult,
	ExtBridgeSaveCopyNativeRequest,
	ExtBridgeShareFileNativeRequest,
	ExtBridgeShareFileResult,
	ExtBridgeStageAtomicExportResult,
} from "./ext-bridge.js";

/**
 * Shared Capacitor Native Bridge contract types (v1.2).
 *
 * Kept strictly zero-dependency (no `@capacitor/*` imports) so desktop, web,
 * Word, and Team host apps can share a single contract without pulling native
 * Capacitor runtime packages into web/desktop lockfiles.
 */

export type CapacitorAppId = "land.naia.app" | "land.naia.word" | "io.naia.team";

export type CapacitorPlatform = "android" | "ios" | "web";

export type HostDocumentKey =
	| `host:${string}:${string}` // host:<rawPathSha256>:<baseSha256> (raw UTF-8, no NFC)
	| `local:${string}:${string}` // local:<baseSha256>:<docSessionUuid>
	| `new:${string}`; // new:<docSessionUuid>

export interface HostBridgeFilePayload {
	docKey: HostDocumentKey;
	fileName: string;
	mimeType: string;
	bytesBase64: string;
	baseSha256: string;
	rawPathSha256?: string;
	updatedAtIso: string;
	docRevision?: number;
}

export interface DraftSyncCandidate {
	docKey: HostDocumentKey;
	fileName: string;
	baseSha256: string;
	draftSha256: string;
	updatedAtIso: string;
	/** Preserved even when draft content matches base until explicit user discard or confirmed save */
	matchesOriginal: boolean;
}

export interface SaveCopyRequest {
	docKey: HostDocumentKey;
	fileName: string;
	mimeType: string;
	bytesBase64: string;
	docRevision?: number;
}

export interface SaveCopyResult {
	ok: boolean;
	confirmed: boolean;
	savedUri?: string;
	docRevision?: number;
	error?: string;
}

export interface ShareFileRequest {
	docKey: HostDocumentKey;
	fileName: string;
	mimeType: string;
	bytesBase64: string;
}

export interface CapacitorDocumentHostBridge {
	openFile(opts?: {
		acceptMimeTypes?: readonly string[];
	}): Promise<HostBridgeFilePayload | null>;
	saveCopy(req: SaveCopyRequest): Promise<SaveCopyResult>;
	shareFile(req: ShareFileRequest): Promise<{ ok: boolean; error?: string }>;
	draftSync: {
		probe(): Promise<{ supported: boolean; maxBytes?: number }>;
		/** Always returns full list on startup without hiding entries matching original bytes */
		list(opts?: { keyPrefix?: string }): Promise<readonly DraftSyncCandidate[]>;
		get(docKey: HostDocumentKey): Promise<HostBridgeFilePayload | null>;
		put(
			entry: HostBridgeFilePayload & { docRevision?: number },
		): Promise<{ ok: boolean; docRevision?: number }>;
		/** Removes exact candidate.docKey only; unconfirmed download retains temp draft */
		discard(docKey: HostDocumentKey): Promise<{ ok: boolean }>;
	};
}

export interface VoiceAudioSessionOptions {
	aec: boolean;
	ns: boolean;
	agc: boolean;
	bluetoothSco?: boolean;
}

export interface CapacitorVoiceAudioBridge {
	/** Must return { supported: false } or reject cleanly when host sets voiceEnabled: false */
	isAvailable(): Promise<{ supported: boolean; platform: CapacitorPlatform }>;
	acquireAudioSession(
		opts: VoiceAudioSessionOptions,
	): Promise<{ ok: boolean; sessionToken?: string; error?: string }>;
	releaseAudioSession(sessionToken: string): Promise<void>;
}

export interface CapacitorNativeBridgeConfig {
	appId: CapacitorAppId;
	oauthCallbackUrl: `${string}://auth/callback`;
	allowNavigationHosts: readonly string[];
	voiceEnabled: boolean; // naia-team beta v1: false
	screenProtection?: {
		flagSecureAndroid?: boolean;
		iosPrivacyOverlay?: boolean;
	};
}

export interface MobileBridgeTransportPolicy {
	/** Whether spawning a local 127.0.0.1 naia-bridge sidecar is permitted. */
	allowLocalLoopbackSidecar: boolean;
	/** Whether remote WSS relay pairing is strictly required. */
	requireRemoteRelay: boolean;
}

export interface CapacitorBackButtonEvent {
	canGoBack?: boolean;
}

export interface CapacitorAppUrlOpenEvent {
	url?: string;
}

export interface CapacitorListenerHandle {
	remove: () => void | Promise<void>;
}

export interface CapacitorAppPlugin {
	addListener?: (
		eventName: "backButton" | "appUrlOpen",
		listener: (event: CapacitorBackButtonEvent & CapacitorAppUrlOpenEvent) => void,
	) => CapacitorListenerHandle | Promise<CapacitorListenerHandle>;
	getLaunchUrl?: () => Promise<{ url?: string } | undefined>;
}

export interface CapacitorDocumentHostPlugin {
	openFile?: (opts?: {
		acceptMimeTypes?: readonly string[];
	}) => Promise<HostBridgeFilePayload | null>;
	saveCopy?: (req: SaveCopyRequest) => Promise<SaveCopyResult>;
	shareFile?: (
		req: ShareFileRequest,
	) => Promise<{ ok: boolean; error?: string }>;
	draftSyncProbe?: () => Promise<{ supported: boolean; maxBytes?: number }>;
	draftSyncList?: (opts?: {
		keyPrefix?: string;
	}) => Promise<{ candidates: readonly DraftSyncCandidate[] } | readonly DraftSyncCandidate[]>;
	draftSyncGet?: (req: {
		docKey: HostDocumentKey;
	}) => Promise<HostBridgeFilePayload | null>;
	draftSyncPut?: (
		entry: HostBridgeFilePayload & { docRevision?: number },
	) => Promise<{ ok: boolean; docRevision?: number }>;
	draftSyncDiscard?: (req: {
		docKey: HostDocumentKey;
	}) => Promise<{ ok: boolean }>;
}

export interface CapacitorVoiceAudioPlugin {
	isAvailable?: () => Promise<{
		supported: boolean;
		platform?: CapacitorPlatform;
	}>;
	acquireAudioSession?: (
		opts: VoiceAudioSessionOptions,
	) => Promise<{ ok: boolean; sessionToken?: string; error?: string }>;
	releaseAudioSession?: (req: { sessionToken: string }) => Promise<void>;
}

export interface LanBridgeRequestOptions {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	timeoutMs?: number;
}

export interface LanBridgeResponsePayload {
	status: number;
	headers: Record<string, string>;
	body: string;
}

export interface NaiaLanBridgePlugin {
	request?: (
		options: LanBridgeRequestOptions,
	) => Promise<LanBridgeResponsePayload>;
}

export interface CapacitorGlobal {
	isNativePlatform?: () => unknown;
	getPlatform?: () => unknown;
	Plugins?: {
		App?: CapacitorAppPlugin;
		NaiaDocumentHost?: CapacitorDocumentHostPlugin;
		NaiaVoiceAudio?: CapacitorVoiceAudioPlugin;
		NaiaLanBridge?: NaiaLanBridgePlugin;
		NaiaExtBridge?: CapacitorNaiaExtBridgePlugin;
	};
}

export type CapacitorWindowLike =
	| {
			Capacitor?: CapacitorGlobal;
	  }
	| null
	| undefined;

export interface WebRtcAudioConstraints {
	echoCancellation: boolean;
	noiseSuppression: boolean;
	autoGainControl: boolean;
}
