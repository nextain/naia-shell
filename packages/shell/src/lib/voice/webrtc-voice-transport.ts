/**
 * Standard WebRTC real-time voice transport for mobile & web runtimes.
 *
 * Strictly browser-safe: zero `node:*` imports and zero `@capacitor/*`
 * dependencies. Uses standard `RTCPeerConnection` SDP offer/answer exchange
 * with Bearer auth and an `oai-events` `RTCDataChannel` for OpenAI Realtime /
 * Naia Omni control events.
 */
import {
	type CapacitorAudioWindowLike,
	type MobileVoiceAudioSessionHandle,
	acquireMobileVoiceAudioSession,
	buildMobileMicConstraints,
} from "./mobile-audio-session";
import type { ToolDeclaration } from "./types";

export interface WebRtcDataChannelLike {
	readonly readyState?: string;
	onopen?: (() => void) | null;
	onmessage?: ((event: MessageEvent) => void) | null;
	onclose?: (() => void) | null;
	onerror?: ((event: unknown) => void) | null;
	send(data: string): void;
	close(): void;
}

export interface WebRtcPeerConnectionLike {
	readonly connectionState?: string;
	readonly iceConnectionState?: string;
	addTrack(track: MediaStreamTrack, ...streams: MediaStream[]): unknown;
	createDataChannel(label: string): WebRtcDataChannelLike | RTCDataChannel;
	createOffer(): Promise<RTCSessionDescriptionInit>;
	setLocalDescription(description?: RTCSessionDescriptionInit): Promise<void>;
	setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void>;
	close(): void;
	ontrack?: ((event: RTCTrackEvent) => void) | null;
	onconnectionstatechange?: (() => void) | null;
	oniceconnectionstatechange?: (() => void) | null;
}

export interface WebRtcVoiceConnectConfig {
	signalingUrl: string;
	authToken?: string;
	voice?: string;
	model?: string;
	systemInstruction?: string;
	tools?: ToolDeclaration[];
	autoGainControl?: boolean;
	iceServers?: RTCIceServer[];
	connectTimeoutMs?: number;
}

export interface WebRtcVoiceTransport {
	readonly isConnected: boolean;
	connect(config: WebRtcVoiceConnectConfig): Promise<void>;
	sendText(text: string): void;
	sendToolResponse(callId: string, result: unknown): void;
	interrupt(): void;
	disconnect(): void;
	onRemoteAudioStream?: (stream: MediaStream) => void;
	onInputTranscript?: (transcript: string) => void;
	onOutputTranscript?: (delta: string) => void;
	onToolCall?: (
		callId: string,
		name: string,
		args: Record<string, unknown>,
	) => void;
	onTurnEnd?: () => void;
	onInterrupted?: () => void;
	onError?: (error: Error) => void;
	onDisconnect?: () => void;
}

export interface WebRtcVoiceTransportDeps {
	fetchImpl?: typeof fetch;
	createPeerConnection?: (
		config?: RTCConfiguration,
	) => RTCPeerConnection | WebRtcPeerConnectionLike;
	getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
	win?: CapacitorAudioWindowLike;
}

const CONTROL_OR_WHITESPACE_RE = /[\s\u0000-\u001f\u007f]/;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

/**
 * Probes whether the runtime supports standard WebRTC voice capture and
 * peer connection negotiation.
 */
export function isWebRtcVoiceSupported(globalObj: unknown = globalThis): boolean {
	if (!globalObj || typeof globalObj !== "object") {
		return false;
	}
	const g = globalObj as {
		RTCPeerConnection?: unknown;
		navigator?: {
			mediaDevices?: {
				getUserMedia?: unknown;
			};
		};
	};
	return (
		typeof g.RTCPeerConnection === "function" &&
		typeof g.navigator?.mediaDevices?.getUserMedia === "function"
	);
}

function validateSignalingUrl(rawUrl: unknown): string {
	if (typeof rawUrl !== "string" || rawUrl.length === 0) {
		throw new Error("Invalid signalingUrl: non-empty HTTP(S) URL is required");
	}
	if (CONTROL_OR_WHITESPACE_RE.test(rawUrl)) {
		throw new Error(
			"Invalid signalingUrl: whitespace and control characters are not allowed",
		);
	}
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error("Invalid signalingUrl: malformed URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(
			`Invalid signalingUrl protocol "${parsed.protocol}": only http: and https: are allowed`,
		);
	}
	return parsed.toString();
}

function stopStreamTracks(stream: MediaStream | null): void {
	if (!stream) return;
	try {
		for (const track of stream.getTracks()) {
			try {
				track.stop();
			} catch {
				// Ignore track teardown errors.
			}
		}
	} catch {
		// Ignore stream teardown errors.
	}
}

function closeDataChannel(dc: WebRtcDataChannelLike | null): void {
	if (!dc) return;
	try {
		dc.onopen = null;
		dc.onmessage = null;
		dc.onerror = null;
		dc.onclose = null;
		dc.close();
	} catch {
		// Ignore data channel teardown errors.
	}
}

function closePeerConnection(pc: WebRtcPeerConnectionLike | null): void {
	if (!pc) return;
	try {
		pc.ontrack = null;
		pc.onconnectionstatechange = null;
		pc.oniceconnectionstatechange = null;
		pc.close();
	} catch {
		// Ignore peer connection teardown errors.
	}
}

function isPeerReady(
	pc: WebRtcPeerConnectionLike,
	dc: WebRtcDataChannelLike,
): boolean {
	return (
		dc.readyState === "open" ||
		pc.connectionState === "connected" ||
		pc.iceConnectionState === "connected" ||
		pc.iceConnectionState === "completed"
	);
}

function getPreConnectFailureReason(
	pc: WebRtcPeerConnectionLike,
	dc: WebRtcDataChannelLike,
): string | null {
	if (
		pc.connectionState === "failed" ||
		pc.connectionState === "closed" ||
		pc.connectionState === "disconnected"
	) {
		return `WebRTC peer connection entered "${pc.connectionState}" before ready`;
	}
	if (
		pc.iceConnectionState === "failed" ||
		pc.iceConnectionState === "closed"
	) {
		return `WebRTC ICE connection entered "${pc.iceConnectionState}" before ready`;
	}
	if (dc.readyState === "closing" || dc.readyState === "closed") {
		return `WebRTC data channel entered "${dc.readyState}" before ready`;
	}
	return null;
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	if (typeof raw === "string" && raw.trim().length > 0) {
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// Fall through to empty args object.
		}
	}
	return {};
}

export function createWebRtcVoiceTransport(
	deps?: WebRtcVoiceTransportDeps,
): WebRtcVoiceTransport {
	let connected = false;
	let connectSeq = 0;
	let disconnectFiredForCurrentSession = true;
	let activePc: WebRtcPeerConnectionLike | null = null;
	let activeDc: WebRtcDataChannelLike | null = null;
	let activeLocalStream: MediaStream | null = null;
	let activeAudioSession: MobileVoiceAudioSessionHandle | null = null;
	let activeAbortController: AbortController | null = null;

	const sendEvent = (payload: Record<string, unknown>): void => {
		if (!activeDc || activeDc.readyState !== "open") {
			return;
		}
		activeDc.send(JSON.stringify(payload));
	};

	const teardownActiveResources = (): void => {
		if (activeAbortController) {
			try {
				activeAbortController.abort();
			} catch {
				// Ignore abort errors.
			}
			activeAbortController = null;
		}
		stopStreamTracks(activeLocalStream);
		activeLocalStream = null;
		closeDataChannel(activeDc);
		activeDc = null;
		closePeerConnection(activePc);
		activePc = null;
		const sessionToRelease = activeAudioSession;
		activeAudioSession = null;
		if (sessionToRelease) {
			void sessionToRelease.release();
		}
		connected = false;
	};

	const transport: WebRtcVoiceTransport = {
		get isConnected() {
			return connected;
		},

		async connect(config: WebRtcVoiceConnectConfig): Promise<void> {
			const validatedUrl = validateSignalingUrl(config?.signalingUrl);

			const hasInjectedRtc =
				typeof deps?.createPeerConnection === "function" &&
				typeof deps?.getUserMedia === "function";
			if (!hasInjectedRtc && !isWebRtcVoiceSupported(globalThis)) {
				throw new Error(
					"WebRTC voice transport is not supported in this runtime",
				);
			}

			// Clean up any existing session before starting a fresh connect attempt.
			if (
				connected ||
				activePc ||
				activeDc ||
				activeLocalStream ||
				activeAudioSession
			) {
				teardownActiveResources();
			}

			const attemptId = ++connectSeq;
			disconnectFiredForCurrentSession = false;

			const agc = config.autoGainControl ?? false;
			let localAudioSession: MobileVoiceAudioSessionHandle | null = null;
			let localStream: MediaStream | null = null;
			let localPc: WebRtcPeerConnectionLike | null = null;
			let localDc: WebRtcDataChannelLike | null = null;
			const abortController = new AbortController();
			activeAbortController = abortController;
			let dcOpened = false;
			let dcPreConnectError: string | null = null;
			let notifyConnectStateChange: (() => void) | null = null;

			const handleUnexpectedDisconnect = (): void => {
				if (attemptId !== connectSeq) return;
				connectSeq += 1;
				const shouldFireDisconnect = !disconnectFiredForCurrentSession;
				disconnectFiredForCurrentSession = true;
				teardownActiveResources();
				if (shouldFireDisconnect) {
					transport.onDisconnect?.();
				}
			};

			const rollbackAttempt = async (): Promise<void> => {
				if (activeAbortController === abortController) {
					activeAbortController = null;
				}
				stopStreamTracks(localStream);
				closeDataChannel(localDc);
				closePeerConnection(localPc);
				if (activeLocalStream === localStream) activeLocalStream = null;
				if (activeDc === localDc) activeDc = null;
				if (activePc === localPc) activePc = null;
				if (activeAudioSession === localAudioSession) activeAudioSession = null;
				connected = false;
				if (localAudioSession) {
					await localAudioSession.release();
				}
			};

			const ensureStillActive = async (): Promise<void> => {
				if (attemptId !== connectSeq) {
					await rollbackAttempt();
					throw new Error("WebRTC voice transport disconnected during connect");
				}
			};

			try {
				localAudioSession =
					deps && "win" in deps
						? await acquireMobileVoiceAudioSession(
								{ aec: true, ns: true, agc, bluetoothSco: true },
								deps.win,
							)
						: await acquireMobileVoiceAudioSession({
								aec: true,
								ns: true,
								agc,
								bluetoothSco: true,
							});
				activeAudioSession = localAudioSession;
				await ensureStillActive();

				if (localAudioSession.blocked) {
					throw new Error("Voice capture is disabled by host policy");
				}

				const getUserMediaFn =
					deps?.getUserMedia ??
					((constraints: MediaStreamConstraints) =>
						navigator.mediaDevices.getUserMedia(constraints));

				localStream = await getUserMediaFn({
					audio: buildMobileMicConstraints({ aec: true, ns: true, agc }),
				});
				activeLocalStream = localStream;
				await ensureStillActive();

				const pcConfig: RTCConfiguration | undefined = config.iceServers
					? { iceServers: config.iceServers }
					: undefined;
				localPc = (
					deps?.createPeerConnection
						? deps.createPeerConnection(pcConfig)
						: new RTCPeerConnection(pcConfig)
				) as WebRtcPeerConnectionLike;
				activePc = localPc;

				for (const track of localStream.getTracks()) {
					localPc.addTrack(track, localStream);
				}

				localPc.ontrack = (event: RTCTrackEvent) => {
					if (attemptId !== connectSeq) return;
					const remoteStream = event.streams?.[0];
					if (remoteStream) {
						transport.onRemoteAudioStream?.(remoteStream);
					}
				};

				localPc.onconnectionstatechange = () => {
					if (attemptId !== connectSeq || !localPc) return;
					if (connected) {
						if (
							localPc.connectionState === "failed" ||
							localPc.connectionState === "disconnected" ||
							localPc.connectionState === "closed"
						) {
							handleUnexpectedDisconnect();
						}
						return;
					}
					notifyConnectStateChange?.();
				};

				localPc.oniceconnectionstatechange = () => {
					if (attemptId !== connectSeq || !localPc) return;
					if (connected) {
						if (
							localPc.iceConnectionState === "failed" ||
							localPc.iceConnectionState === "closed"
						) {
							handleUnexpectedDisconnect();
						}
						return;
					}
					notifyConnectStateChange?.();
				};

				localDc = localPc.createDataChannel(
					"oai-events",
				) as WebRtcDataChannelLike;
				activeDc = localDc;

				localDc.onopen = () => {
					if (attemptId !== connectSeq) return;
					dcOpened = true;
					const sessionPatch: Record<string, unknown> = {};
					if (config.voice) {
						sessionPatch.voice = config.voice;
					}
					if (config.systemInstruction) {
						sessionPatch.instructions = config.systemInstruction;
					}
					if (config.tools && config.tools.length > 0) {
						sessionPatch.tools = config.tools.map((t) => ({
							type: "function",
							name: t.name,
							description: t.description,
							parameters: t.parameters ?? { type: "object", properties: {} },
						}));
					}
					if (Object.keys(sessionPatch).length > 0) {
						sendEvent({
							type: "session.update",
							session: sessionPatch,
						});
					}
					notifyConnectStateChange?.();
				};

				localDc.onclose = () => {
					if (attemptId !== connectSeq) return;
					if (connected) {
						handleUnexpectedDisconnect();
						return;
					}
					dcPreConnectError = "WebRTC data channel closed before ready";
					notifyConnectStateChange?.();
				};

				localDc.onerror = () => {
					if (attemptId !== connectSeq) return;
					if (!connected) {
						dcPreConnectError = "WebRTC data channel errored before ready";
						notifyConnectStateChange?.();
						return;
					}
					transport.onError?.(new Error("WebRTC data channel error"));
				};

				localDc.onmessage = (event: MessageEvent) => {
					if (attemptId !== connectSeq) return;
					if (typeof event.data !== "string") return;
					let msg: Record<string, unknown>;
					try {
						const parsed = JSON.parse(event.data);
						if (!parsed || typeof parsed !== "object") return;
						msg = parsed as Record<string, unknown>;
					} catch {
						return;
					}

					switch (msg.type) {
						case "response.audio_transcript.delta":
							if (typeof msg.delta === "string") {
								transport.onOutputTranscript?.(msg.delta);
							}
							break;
						case "conversation.item.input_audio_transcription.completed":
							if (typeof msg.transcript === "string") {
								transport.onInputTranscript?.(msg.transcript);
							}
							break;
						case "input_audio_buffer.speech_started":
							transport.onInterrupted?.();
							break;
						case "response.done":
							transport.onTurnEnd?.();
							break;
						case "response.function_call_arguments.done":
							transport.onToolCall?.(
								typeof msg.call_id === "string" ? msg.call_id : "",
								typeof msg.name === "string" ? msg.name : "",
								parseToolArgs(msg.arguments),
							);
							break;
						case "error": {
							const errObj = msg.error as
								| { message?: unknown }
								| undefined;
							const errMsg =
								(typeof errObj?.message === "string" && errObj.message) ||
								(typeof msg.message === "string" && msg.message) ||
								"WebRTC realtime error";
							transport.onError?.(new Error(errMsg));
							break;
						}
						default:
							break;
					}
				};

				const offer = await localPc.createOffer();
				await ensureStillActive();

				await localPc.setLocalDescription(offer);
				await ensureStillActive();

				const offerSdp = offer?.sdp ?? "";
				if (!offerSdp.trim()) {
					throw new Error("WebRTC offer SDP is empty");
				}

				const headers: Record<string, string> = {
					"Content-Type": "application/sdp",
				};
				if (
					typeof config.authToken === "string" &&
					config.authToken.trim().length > 0
				) {
					headers.Authorization = `Bearer ${config.authToken.trim()}`;
				}

				const fetchFn = deps?.fetchImpl ?? fetch;
				const response = await fetchFn(validatedUrl, {
					method: "POST",
					headers,
					body: offerSdp,
					redirect: "error",
					signal: abortController.signal,
				});
				await ensureStillActive();

				if (!response.ok) {
					throw new Error(
						`WebRTC signaling failed with HTTP ${response.status}`,
					);
				}

				const answerSdp = await response.text();
				await ensureStillActive();

				if (typeof answerSdp !== "string" || answerSdp.trim().length === 0) {
					throw new Error("WebRTC signaling returned an empty SDP answer");
				}

				await localPc.setRemoteDescription({
					type: "answer",
					sdp: answerSdp,
				});
				await ensureStillActive();

				const pcForWait = localPc;
				const dcForWait = localDc;
				const timeoutMs =
					typeof config.connectTimeoutMs === "number" &&
					Number.isFinite(config.connectTimeoutMs) &&
					config.connectTimeoutMs > 0
						? config.connectTimeoutMs
						: DEFAULT_CONNECT_TIMEOUT_MS;

				await new Promise<void>((resolveReady, rejectReady) => {
					let settled = false;
					let timer: ReturnType<typeof setTimeout> | null = null;

					const cleanup = () => {
						if (timer !== null) {
							clearTimeout(timer);
							timer = null;
						}
						abortController.signal.removeEventListener("abort", onAbort);
						notifyConnectStateChange = null;
					};

					const succeed = () => {
						if (settled) return;
						settled = true;
						cleanup();
						resolveReady();
					};

					const fail = (err: Error) => {
						if (settled) return;
						settled = true;
						cleanup();
						rejectReady(err);
					};

					const onAbort = () => {
						fail(
							new Error("WebRTC voice transport disconnected during connect"),
						);
					};

					const evaluate = () => {
						if (settled) return;
						if (attemptId !== connectSeq || abortController.signal.aborted) {
							fail(
								new Error(
									"WebRTC voice transport disconnected during connect",
								),
							);
							return;
						}
						if (dcPreConnectError) {
							fail(new Error(dcPreConnectError));
							return;
						}
						const failureReason = getPreConnectFailureReason(
							pcForWait,
							dcForWait,
						);
						if (failureReason) {
							fail(new Error(failureReason));
							return;
						}
						if (dcOpened || isPeerReady(pcForWait, dcForWait)) {
							succeed();
						}
					};

					notifyConnectStateChange = evaluate;
					abortController.signal.addEventListener("abort", onAbort, {
						once: true,
					});
					timer = setTimeout(() => {
						fail(
							new Error(`WebRTC connection timed out after ${timeoutMs}ms`),
						);
					}, timeoutMs);

					evaluate();
				});
				await ensureStillActive();

				if (activeAbortController === abortController) {
					activeAbortController = null;
				}
				connected = true;
			} catch (err) {
				await rollbackAttempt();
				disconnectFiredForCurrentSession = true;
				throw err;
			}
		},

		sendText(text: string): void {
			if (!text || !activeDc || activeDc.readyState !== "open") {
				return;
			}
			sendEvent({
				type: "conversation.item.create",
				item: {
					type: "message",
					role: "user",
					content: [{ type: "input_text", text }],
				},
			});
			sendEvent({ type: "response.create" });
		},

		sendToolResponse(callId: string, result: unknown): void {
			if (!activeDc || activeDc.readyState !== "open") {
				return;
			}
			const output =
				typeof result === "string" ? result : JSON.stringify(result ?? {});
			sendEvent({
				type: "conversation.item.create",
				item: {
					type: "function_call_output",
					call_id: callId,
					output,
				},
			});
			sendEvent({ type: "response.create" });
		},

		interrupt(): void {
			if (!activeDc || activeDc.readyState !== "open") {
				return;
			}
			sendEvent({ type: "response.cancel" });
		},

		disconnect(): void {
			connectSeq += 1;
			const shouldFireDisconnect = !disconnectFiredForCurrentSession;
			disconnectFiredForCurrentSession = true;
			teardownActiveResources();
			if (shouldFireDisconnect) {
				transport.onDisconnect?.();
			}
		},
	};

	return transport;
}
