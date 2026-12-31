export { MasterLeaseExpiredError, StaleMasterEpochError, InMemoryMasterEpochStore, FileMasterEpochStore, AccountMasterLeaseManager, MasterLeaseClientTracker, DEFAULT_MASTER_LEASE_TTL_MS, MASTER_LEASE_RENEW_INTERVAL_MS, MASTER_LEASE_SAFETY_MARGIN_MS, SUSPEND_JUMP_THRESHOLD_MS } from "./master-lease.js";
export type { AccountMasterLease, AccountMasterLeaseSummary, MasterPromoteRequest, MasterPromoteResult, MasterHeartbeatRequest, MasterHeartbeatAck, MasterFencedFrame, MasterChangedFrame, MasterReleaseFrame, MasterReleaseAckFrame, MasterEpochStore, MasterLeaseClientState } from "./master-lease.js";
export {
	ACCOUNT_BINDING_FILE_NAME,
	type AccountBindingPlatform,
	type AccountBindingRecord,
	deleteAccountBinding,
	loadAccountBinding,
	MAX_ACCOUNT_TOKEN_BYTES,
	resolveAccountBindingPath,
	sanitizeAccountDeviceName,
	sanitizeAccountPlatform,
	saveAccountBinding,
	validateAccountToken,
} from "./account-binding.js";
export {
	MAX_DISPLAY_NAME_LEN,
	redactDisplaySecretString,
	sanitizeDisplayName,
	sanitizeOptionalDisplayName,
} from "./display-name-sanitizer.js";
export {
	AccountMasterRegistry,
	type AccountBridgePlatform,
	type AccountBridgeRecord,
	type AccountBridgeRole,
	type AccountMasterRegistryOptions,
	type AccountMasterSnapshot,
	normalizeBridgePlatform,
	type PromoteAccountBridgeInput,
	type PromoteAccountBridgeResult,
	type RegisterAccountBridgeInput,
	type RegisterAccountBridgeResult,
	type RequestedBridgeRole,
	sanitizeDeviceName,
	sanitizeLocalUrls,
} from "./account-master-registry.js";
export type { MasterHeartbeatFrame } from "./relay-protocol.js";
export {
	type DefaultWorkspaceOptions,
	ensureDefaultWorkspace,
	resolveDefaultWorkspaceRoot,
	resolveEffectiveWorkspaceAllow,
} from "./default-workspace.js";
export {
	type AdapterDescriptor,
	type AdapterId,
	type BuiltinCliAdapterId,
	buildCliArgv,
	buildSpawnInvocation,
	type ChatMessage,
	type ChatTurnRequest,
	type CliAdapterId,
	buildAuthRequiredMessage,
	classifyCliAuthFailure,
	detectAdapters,
	ExecutionManager,
	type ExecutionManagerOptions,
	type FindExecutableOptions,
	findExecutableInPath,
	type LocalOpenAiCandidate,
	type SpawnInvocation,
	type TurnCallbacks,
	validateSessionId,
} from "./adapters.js";
export {
	ADAPTER_ID_RE,
	type CliAdapterRegistryOptions,
	CliAdapterRegistry,
	type CliAgentAdapter,
	type CliAgentAdapterCapabilities,
	type CliInvocationOptions,
	type CliInvocationRequest,
	type CliOutputFormat,
	type CliStdinMode,
	createBuiltinCliPresets,
	createDeclarativeCliAdapter,
	type DeclarativeCliAdapterConfig,
	type DetectedCliAdapterDescriptor,
	validateAdapterId,
} from "./adapter-registry.js";
export {
	buildClaudePermissionHelperCommand,
	buildClaudePermissionSettings,
	type ClaudeApprovalEventPayload,
	type ClaudeHookAction,
	type ClaudeHookToolClass,
	type ClaudeHookToolInput,
	type ClaudeHookVerdict,
	classifyClaudeHookTool,
	type ClaudePermissionPolicy,
	type ClaudePermissionSettingsOptions,
	CLAUDE_PERMISSION_HOOK_MATCHERS,
	decideClaudeHookAction,
	defaultClaudePermissionHelperPath,
	formatHookAllow,
	formatHookDeny,
	isPathInsideWorkspaceAllow,
} from "./claude-permission.js";
export { runClaudePermissionHelper } from "./claude-permission-helper.js";
export {
	type ApprovalCancelResult,
	type ApprovalDecision,
	type ApprovalDecisionInput,
	type ApprovalDecisionResult,
	type ApprovalRecord,
	type ApprovalRiskTier,
	type ApprovalScope,
	type ApprovalStatus,
	BridgeApprovalCoordinator,
	type BridgeApprovalCoordinatorOptions,
	computeApprovalDigest,
	type CreateApprovalInput,
	DEFAULT_APPROVAL_TOKEN_TTL_MS,
	DEFAULT_APPROVAL_TTL_MS,
} from "./approval.js";
export {
	type AuditLogEntry,
	AuditLogger,
	type AuditLoggerOptions,
	redactSecrets,
	redactSecretString,
} from "./audit-log.js";
export {
	BrowserCdpError,
	type BrowserCdpOptions,
	browserNavigate,
	browserScreenshot,
	browserSnapshot,
	type BrowserTargetInfo,
	DEFAULT_CDP_URL,
	getBrowserStatus,
	isBrowserEnabled,
	listBrowserTargets,
	type ValidateNavigationUrlOptions,
	validateNavigationUrl,
} from "./browser-cdp.js";
export {
	DEFAULT_EXEC_TIMEOUT_MS,
	type ExecAuditEntry,
	ExecRunnerError,
	isExecEnabled,
	type LocalExecOptions,
	type LocalExecRequest,
	type LocalExecResult,
	MAX_EXEC_STREAM_BYTES,
	MAX_EXEC_TIMEOUT_MS,
	runLocalExec,
} from "./exec-runner.js";
export {
	buildBridgeConnectUrl,
	openUrlInBrowser,
	resolveChromeAppCommand,
	validateHttpUrl,
} from "./open-browser.js";
export {
	discoverLocalLlmProviders,
	isLlamaCppEndpoint,
	LocalLlmError,
	type LocalLlmOptions,
	type LocalLlmProviderConfig,
	type LocalLlmProviderId,
	type LocalLlmProviderStatus,
	normalizeLocalLlmEndpointKey,
	proxyLocalLlmChatCompletions,
	requestLocalLlmChatCompletion,
	resolveLocalLlmProviders,
} from "./local-llm.js";
export {
	containsUnparsedReasoningLeak,
	ReasoningStreamState,
	ReasoningTagStreamFilter,
	stripReasoningFromCompletionPayload,
	stripReasoningFromSseChunk,
	stripReasoningTags,
} from "./reasoning-strip.js";
export {
	DEFAULT_PAIRING_HASH_ALG,
	DEFAULT_TOKEN_TTL_MS,
	type ExchangeErrorCode,
	type ExchangeResult,
	isSupportedPairingHashAlg,
	type PairedDeviceInfo,
	type PairingDeviceMetadata,
	type PairingDevicePlatform,
	type PairingHashAlgorithm,
	PairingStore,
	type PairingStoreOptions,
	SUPPORTED_PAIRING_HASH_ALGS,
} from "./pairing.js";
export {
	applyCorsPnaHeaders,
	type DnsLookupFn,
	isLoopbackBindHost,
	isLoopbackRemoteAddress,
	normalizeAllowedHost,
	type OpenAiValidationOptions,
	parseAllowedHostsEnv,
	rejectDisallowedRequestFields,
	validateHostHeader,
	validateModelName,
	validateOpenAiEndpoint,
	validateOriginHeader,
	validateSshTarget,
	validateWorkspaceCwd,
} from "./security.js";
export {
	type AfterTurnInput,
	type BeforeTurnInput,
	type BeforeTurnResult,
	createFileMemoryStore,
	createTurnMemoryHooks,
	type FileMemoryStoreOptions,
	type MemoryStoreLike,
	type MemoryStoreRecordLike,
	type TurnMemoryHooks,
	type TurnMemoryHooksOptions,
} from "./hooks.js";
export {
	type AcquireLeaseResult,
	DEFAULT_LEASE_TTL_MS,
	LeaseManager,
	type LeaseManagerOptions,
	type LeaseMode,
	type LeaseRecord,
	type LeaseRole,
	type LeaseStatusResult,
	type ReleaseLeaseResult,
	type RenewLeaseResult,
} from "./lease.js";
export {
	type BuildObsBroadcastCueOptions,
	buildObsBroadcastCue,
	type ObsBroadcastCue,
	type ObsBroadcastScene,
	type PairRadioBridgeOptions,
	type PairRadioBridgeResult,
	pairRadioBridge,
	RadioBridgeUnavailableError,
	type StreamRadioDjTurnOptions,
	type StreamRadioDjTurnResult,
	streamRadioDjTurn,
} from "./radio-dj.js";
export {
	BRIDGE_CAPABILITIES,
	BRIDGE_VERSION,
	type BridgeServerHandle,
	type BridgeServerOptions,
	createBridgeServer,
	MAX_RAW_FS_WRITE_BYTES,
} from "./server.js";
export {
	type LocalWebFetchOptions,
	type LocalWebFetchResult,
	type LocalWebSearchOptions,
	type LocalWebSearchResult,
	localWebFetch,
	localWebSearch,
	type WebDnsLookupFn,
	type WebSearchHit,
	WebToolError,
} from "./web-tools.js";
export {
	assertNoDisallowedCredentialFields,
	BRIDGE_ID_RE,
	type BridgeChallengeFrame,
	type BridgeIdentity,
	type BridgePairingUpdateFrame,
	type BridgeRegisteredFrame,
	type BridgeRegisterFrame,
	type BridgeSignatureAlg,
	type ChatAbortFrame,
	type ChatDeltaFrame,
	type ChatDoneFrame,
	type ChatErrorFrame,
	type ChatStreamRequestFrame,
	type ClientPairFrame,
	type ClientPairResultFrame,
	decodeRawEd25519PublicKey,
	DEFAULT_BRIDGE_SIGNATURE_ALG,
	DEFAULT_PAIRING_CODE_HASH_ALG,
	deriveBridgeIdFromPublicKey,
	DisallowedCredentialFieldError,
	findDisallowedCredentialField,
	generateBridgeIdentity,
	hashPairingCode,
	isP2pSignalingFrame,
	isSupportedBridgeSignatureAlg,
	isSupportedPairingCodeHashAlg,
	isValidStrictBase64,
	loadOrCreateBridgeIdentity,
	MAX_P2P_CANDIDATES,
	MAX_P2P_SIGNALING_BYTES,
	MAX_P2P_STUN_URLS,
	MAX_RELAY_FRAME_BYTES,
	MAX_RPC_CHUNK_BYTES,
	MAX_RPC_PAYLOAD_BYTES,
	type P2pAnswerFrame,
	type P2pCandidatesFrame,
	type P2pCloseFrame,
	type P2pIceCandidateFrame,
	type P2pOfferFrame,
	type P2pSignalingFrame,
	type P2pSignalingParseResult,
	type PairingCodeHashAlg,
	parseP2pSignalingFrame,
	parseRelayFrame,
	type PingFrame,
	type PongFrame,
	RELAY_PROTOCOL_VERSION,
	type RelayFrame,
	type RelayParseErrorCode,
	type RelayParseResult,
	type RpcAbortFrame,
	type RpcBodyEncoding,
	type RpcChunkFrame,
	type RpcChunkPushResult,
	RpcChunkReassembler,
	type RpcChunkReassemblerOptions,
	type RpcRequestChunkFrame,
	type RpcRequestFrame,
	type RpcResponseChunkFrame,
	type RpcResponseFrame,
	type RpcStreamEventType,
	signBridgeChallenge,
	splitIntoRpcChunks,
	validateBridgeId,
	validateP2pSessionId,
	validateStunUrl,
	verifyBridgeChallengeSignature,
} from "./relay-protocol.js";
export {
	createRelayServer,
	type RelayServerHandle,
	type RelayServerMetrics,
	type RelayServerOptions,
	type VerifiedAccountRequest,
} from "./relay-server.js";
export {
	ACCOUNT_VERIFY_TIMEOUT_MS,
	type AccountRequestVerifierOptions,
	createAccountRequestVerifier,
	extractBearerToken,
	extractVerifiedAccountId,
	MAX_ACCOUNT_ID_LEN,
	MAX_BEARER_TOKEN_BYTES,
	MAX_VERIFY_RESPONSE_BYTES,
	validateAccountVerifyUrl,
	validatePublicRelayUrl,
} from "./relay-account-auth.js";
export * from "./direct-upgrade-probe.js";
export {
	createRelayBridgeClient,
	type EndpointValidatorFn,
	type RelayBridgeClientHandle,
	type RelayBridgeClientOptions,
	type RelayClientState,
	type RelayRpcHandler,
	type RelayRpcInvocation,
	type RelayRpcResult,
	validateRelayUrl,
	validateRelayLocalRpcPath,
} from "./relay-client.js";

export { type BridgeConfigV1, loadBridgeConfig, resolveBridgeConfigPath, resolveEffectiveConfig, saveBridgeConfig, validateBridgeConfig } from "./config.js";
export { LOCAL_MODEL_RECOMMENDATION_CATALOG, LOCAL_MODEL_TIERS, type LocalModelArtifactRef, type LocalModelTierId, type RecommendedLocalModelEntry, type RecommendedModelTierSpec, resolveEffectiveLocalModel } from "./model-defaults.js";
export { buildLoopbackVoiceAuthHeaders, DEFAULT_LOCAL_VOICE_CANDIDATE_URLS, detectLocalGpus, isLoopbackVoiceUrl, type LocalGpuInfo, type LocalHardwareInfo, type LocalModelRecommendationOptions, type LocalModelRecommendationResult, type LocalVoiceEngineStatus, probeLocalVoiceEngine, recommendLocalModelsForGpus, resolveLocalVoiceBaseUrl, uploadLocalVoiceReference } from "./local-hardware.js";
export { matchRecommendedModelsAgainstProviders, type ModelInstallStatus } from "./local-llm.js";
export { type CliLaunchMode, type CliLaunchModeInput, type ResolveConsoleLeaseModeInput, type WorkspacePathResult, type PullAuditEvent, type PullOptions, type InteractiveIo, type WizardDeps, type ConsoleDeps, type LiveConsoleHandle, resolveConsoleLeaseMode, resolveLaunchMode, shouldLoadAmbientConfig, validateInteractiveWorkspacePath, resolveSafeOllamaPullArgs, runSafeOllamaPull, runSetupWizard, startLiveConsole } from "./interactive-cli.js";

export * from "./daemon.js";
export * from "./control-auth.js";
export * from "./extensions.js";
export * from "./control-api.js";

export * from "./service.js";
export * from "./shell-tools-contract.js";
export * from "./edge-clock-protocol.js";
export * from "./shell-tools-relay.js";
export * from "./shell-tools-cli.js";
export * from "./opfs-sync-quota.js";
export * from "./opfs-sync-lock.js";
export * from "./opfs-sync-filter.js";
export * from "./opfs-sync-store.js";
export * from "./opfs-sync-journal.js";
export * from "./opfs-sync-routes.js";
export * from "./master-state-contract.js";
export * from "./master-state-store.js";
export * from "./master-state-routes.js";
export * from "./master-attachments-validation.js";
export * from "./master-attachments-store.js";
export * from "./master-attachments-routes.js";
export * from "./managed-llama-catalog.js";
export * from "./managed-llama-downloader.js";
export * from "./managed-llama-manager.js";
export {
	createWebAppAssetsHandler,
	type WebAppAssetsHandlerOptions,
} from "./web-app-assets.js";
