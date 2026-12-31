export {
	createCapacitorDocumentHostBridge,
	createInMemoryDocumentHostBridge,
	validateHostDocumentKey,
	type InMemoryDocumentHostBridgeOptions,
} from "./document-bridge.js";
export {
	createPrivateLanFetch,
	isPrivateLanHostname,
	validatePrivateLanBridgeUrl,
	type CreatePrivateLanFetchOptions,
} from "./lan-bridge.js";
export {
	DEFAULT_MOBILE_OAUTH_CALLBACK_URL,
	getCapacitorPlatform,
	getMobileBridgeTransportPolicy,
	isCapacitorNativeRuntime,
	registerMobileBackButtonHandler,
	registerMobileDeepLinkHandler,
	resolveMobileOAuthRedirectUrl,
	validateOAuthCallbackUrl,
} from "./runtime.js";
export type {
	CapacitorAppId,
	CapacitorAppPlugin,
	CapacitorAppUrlOpenEvent,
	CapacitorBackButtonEvent,
	CapacitorDocumentHostBridge,
	CapacitorDocumentHostPlugin,
	CapacitorGlobal,
	CapacitorListenerHandle,
	CapacitorNativeBridgeConfig,
	CapacitorPlatform,
	CapacitorVoiceAudioBridge,
	CapacitorVoiceAudioPlugin,
	CapacitorWindowLike,
	DraftSyncCandidate,
	HostBridgeFilePayload,
	HostDocumentKey,
	LanBridgeRequestOptions,
	LanBridgeResponsePayload,
	MobileBridgeTransportPolicy,
	NaiaLanBridgePlugin,
	SaveCopyRequest,
	SaveCopyResult,
	ShareFileRequest,
	VoiceAudioSessionOptions,
	WebRtcAudioConstraints,
} from "./types.js";
export {
	buildWebRtcAudioConstraints,
	createCapacitorVoiceAudioBridge,
} from "./voice-audio-bridge.js";
