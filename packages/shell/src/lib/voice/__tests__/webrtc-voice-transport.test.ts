import { describe, expect, it, vi } from "vitest";
import type { CapacitorAudioWindowLike } from "../mobile-audio-session";
import {
	createWebRtcVoiceTransport,
	isWebRtcVoiceSupported,
} from "../webrtc-voice-transport";

function createFakeRtcRig(options?: { autoOpenOnRemoteDescription?: boolean }) {
	const autoOpen = options?.autoOpenOnRemoteDescription ?? false;
	const stopTrack = vi.fn();
	const fakeTrack = { kind: "audio", stop: stopTrack } as unknown as MediaStreamTrack;
	const fakeStream = {
		getTracks: () => [fakeTrack],
	} as unknown as MediaStream;

	const sentMessages: string[] = [];
	const dcClose = vi.fn(() => {
		fakeDc.readyState = "closed";
	});
	const fakeDc = {
		label: "oai-events",
		readyState: "connecting" as RTCDataChannelState,
		onopen: null as (() => void) | null,
		onmessage: null as ((ev: MessageEvent) => void) | null,
		onerror: null as ((ev: unknown) => void) | null,
		onclose: null as (() => void) | null,
		send: vi.fn((data: string) => {
			sentMessages.push(data);
		}),
		close: dcClose,
	};

	const addTrack = vi.fn();
	const pcClose = vi.fn(() => {
		fakePc.connectionState = "closed";
		fakePc.iceConnectionState = "closed";
	});
	const createOffer = vi.fn().mockResolvedValue({
		type: "offer",
		sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=naia-offer\r\n",
	});
	const setLocalDescription = vi.fn().mockResolvedValue(undefined);
	const setRemoteDescription = vi.fn().mockImplementation(async () => {
		if (autoOpen) {
			fakePc.connectionState = "connected";
			fakePc.iceConnectionState = "connected";
			fakeDc.readyState = "open";
			fakeDc.onopen?.();
		}
	});
	const createDataChannel = vi.fn(() => fakeDc);

	const fakePc = {
		connectionState: "new" as RTCPeerConnectionState,
		iceConnectionState: "new" as RTCIceConnectionState,
		addTrack,
		createDataChannel,
		createOffer,
		setLocalDescription,
		setRemoteDescription,
		close: pcClose,
		ontrack: null as ((ev: RTCTrackEvent) => void) | null,
		onconnectionstatechange: null as (() => void) | null,
		oniceconnectionstatechange: null as (() => void) | null,
	};

	const openDataChannel = () => {
		fakeDc.readyState = "open";
		fakeDc.onopen?.();
	};

	const setConnectionState = (state: RTCPeerConnectionState) => {
		fakePc.connectionState = state;
		fakePc.onconnectionstatechange?.();
	};

	const setIceConnectionState = (state: RTCIceConnectionState) => {
		fakePc.iceConnectionState = state;
		fakePc.oniceconnectionstatechange?.();
	};

	const triggerDataChannelClose = () => {
		fakeDc.readyState = "closed";
		fakeDc.onclose?.();
	};

	const triggerDataChannelError = (err: unknown = new Event("error")) => {
		fakeDc.onerror?.(err);
	};

	return {
		fakeTrack,
		stopTrack,
		fakeStream,
		fakeDc,
		sentMessages,
		dcClose,
		fakePc,
		addTrack,
		pcClose,
		createOffer,
		setLocalDescription,
		setRemoteDescription,
		createDataChannel,
		openDataChannel,
		setConnectionState,
		setIceConnectionState,
		triggerDataChannelClose,
		triggerDataChannelError,
	};
}

describe("webrtc-voice-transport", () => {
	describe("isWebRtcVoiceSupported", () => {
		it("returns true when RTCPeerConnection and mediaDevices.getUserMedia exist", () => {
			expect(
				isWebRtcVoiceSupported({
					RTCPeerConnection: function FakePc() {},
					navigator: { mediaDevices: { getUserMedia: () => {} } },
				}),
			).toBe(true);
		});

		it("returns false when either RTCPeerConnection or getUserMedia is missing", () => {
			expect(isWebRtcVoiceSupported({})).toBe(false);
			expect(
				isWebRtcVoiceSupported({
					RTCPeerConnection: function FakePc() {},
					navigator: {},
				}),
			).toBe(false);
			expect(
				isWebRtcVoiceSupported({
					navigator: { mediaDevices: { getUserMedia: () => {} } },
				}),
			).toBe(false);
		});
	});

	describe("createWebRtcVoiceTransport", () => {
		it("performs SDP offer/answer with Bearer auth, waits for readiness, handles Realtime data channel events, and cleans up idempotently", async () => {
			const rig = createFakeRtcRig({ autoOpenOnRemoteDescription: true });
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "rtc-native-tok-1",
			});
			const releaseAudioSession = vi.fn().mockResolvedValue(undefined);
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			};

			const fetchImpl = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				text: async () => "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\ns=naia-answer\r\n",
			});
			const getUserMedia = vi.fn().mockResolvedValue(rig.fakeStream);

			const transport = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc as unknown as RTCPeerConnection,
				getUserMedia,
				win,
			});

			const onRemoteAudioStream = vi.fn();
			const onInputTranscript = vi.fn();
			const onOutputTranscript = vi.fn();
			const onToolCall = vi.fn();
			const onTurnEnd = vi.fn();
			const onInterrupted = vi.fn();
			const onError = vi.fn();
			const onDisconnect = vi.fn();

			transport.onRemoteAudioStream = onRemoteAudioStream;
			transport.onInputTranscript = onInputTranscript;
			transport.onOutputTranscript = onOutputTranscript;
			transport.onToolCall = onToolCall;
			transport.onTurnEnd = onTurnEnd;
			transport.onInterrupted = onInterrupted;
			transport.onError = onError;
			transport.onDisconnect = onDisconnect;

			await transport.connect({
				signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
				authToken: "secret-bearer-token",
				voice: "naia-ko",
				systemInstruction: "You are Naia.",
				tools: [
					{
						name: "get_time",
						description: "Returns current time",
						parameters: { type: "object", properties: {} },
					},
				],
				autoGainControl: false,
			});

			expect(transport.isConnected).toBe(true);
			expect(getUserMedia).toHaveBeenCalledWith({
				audio: {
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: false,
				},
			});
			expect(rig.addTrack).toHaveBeenCalledWith(rig.fakeTrack, rig.fakeStream);
			expect(rig.createDataChannel).toHaveBeenCalledWith("oai-events");

			expect(fetchImpl).toHaveBeenCalledWith(
				"https://api.naia.land/v1/realtime/webrtc",
				expect.objectContaining({
					method: "POST",
					headers: {
						"Content-Type": "application/sdp",
						Authorization: "Bearer secret-bearer-token",
					},
					body: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=naia-offer\r\n",
					redirect: "error",
				}),
			);
			expect(rig.setRemoteDescription).toHaveBeenCalledWith({
				type: "answer",
				sdp: "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\ns=naia-answer\r\n",
			});

			// Trigger remote audio stream event
			const remoteStream = { id: "remote-1" } as unknown as MediaStream;
			rig.fakePc.ontrack?.({
				streams: [remoteStream],
			} as unknown as RTCTrackEvent);
			expect(onRemoteAudioStream).toHaveBeenCalledWith(remoteStream);

			// Data channel open already sent session.update during readiness
			expect(rig.sentMessages.length).toBe(1);
			const sessionUpdate = JSON.parse(rig.sentMessages[0]);
			expect(sessionUpdate.type).toBe("session.update");
			expect(sessionUpdate.session.voice).toBe("naia-ko");
			expect(sessionUpdate.session.instructions).toBe("You are Naia.");
			expect(sessionUpdate.session.tools).toHaveLength(1);

			// Incoming realtime events
			rig.fakeDc.onmessage?.({
				data: JSON.stringify({
					type: "response.audio_transcript.delta",
					delta: "Hello ",
				}),
			} as MessageEvent);
			rig.fakeDc.onmessage?.({
				data: JSON.stringify({
					type: "conversation.item.input_audio_transcription.completed",
					transcript: "Hi Naia",
				}),
			} as MessageEvent);
			rig.fakeDc.onmessage?.({
				data: JSON.stringify({ type: "input_audio_buffer.speech_started" }),
			} as MessageEvent);
			rig.fakeDc.onmessage?.({
				data: JSON.stringify({ type: "response.done" }),
			} as MessageEvent);
			rig.fakeDc.onmessage?.({
				data: JSON.stringify({
					type: "response.function_call_arguments.done",
					call_id: "call_1",
					name: "get_time",
					arguments: '{"tz":"Asia/Seoul"}',
				}),
			} as MessageEvent);
			rig.fakeDc.onmessage?.({
				data: JSON.stringify({
					type: "error",
					error: { message: "rate_limited" },
				}),
			} as MessageEvent);

			expect(onOutputTranscript).toHaveBeenCalledWith("Hello ");
			expect(onInputTranscript).toHaveBeenCalledWith("Hi Naia");
			expect(onInterrupted).toHaveBeenCalledTimes(1);
			expect(onTurnEnd).toHaveBeenCalledTimes(1);
			expect(onToolCall).toHaveBeenCalledWith("call_1", "get_time", {
				tz: "Asia/Seoul",
			});
			expect(onError).toHaveBeenCalledWith(expect.any(Error));

			// Outgoing sendText / sendToolResponse / interrupt
			transport.sendText("What time is it?");
			transport.sendToolResponse("call_1", { now: "12:00" });
			transport.interrupt();

			const types = rig.sentMessages.slice(1).map((m) => JSON.parse(m).type);
			expect(types).toEqual([
				"conversation.item.create",
				"response.create",
				"conversation.item.create",
				"response.create",
				"response.cancel",
			]);

			// Idempotent disconnect
			transport.disconnect();
			transport.disconnect();
			expect(transport.isConnected).toBe(false);
			expect(rig.stopTrack).toHaveBeenCalledTimes(1);
			expect(rig.dcClose).toHaveBeenCalledTimes(1);
			expect(rig.pcClose).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
			expect(onDisconnect).toHaveBeenCalledTimes(1);
		});

		it("rolls back tracks, peer connection, and native audio session on non-2xx signaling failure", async () => {
			const rig = createFakeRtcRig();
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "rtc-rollback-tok",
			});
			const releaseAudioSession = vi.fn().mockResolvedValue(undefined);
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			};

			const fetchImpl = vi.fn().mockResolvedValue({
				ok: false,
				status: 502,
				text: async () => "Bad Gateway",
			});

			const transport = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc as unknown as RTCPeerConnection,
				getUserMedia: vi.fn().mockResolvedValue(rig.fakeStream),
				win,
			});

			await expect(
				transport.connect({
					signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
				}),
			).rejects.toThrow("WebRTC signaling failed with HTTP 502");

			expect(transport.isConnected).toBe(false);
			expect(rig.stopTrack).toHaveBeenCalledTimes(1);
			expect(rig.dcClose).toHaveBeenCalledTimes(1);
			expect(rig.pcClose).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
		});

		it("prevents a late SDP answer from reviving a transport disconnected during connect()", async () => {
			const rig = createFakeRtcRig();
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "rtc-race-tok",
			});
			const releaseAudioSession = vi.fn().mockResolvedValue(undefined);
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			};

			let resolveFetch!: (value: unknown) => void;
			const fetchImpl = vi.fn(
				() =>
					new Promise((resolve) => {
						resolveFetch = resolve;
					}),
			);

			const transport = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc as unknown as RTCPeerConnection,
				getUserMedia: vi.fn().mockResolvedValue(rig.fakeStream),
				win,
			});

			const connectPromise = transport.connect({
				signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
			});

			// Wait until fetch is in-flight
			await vi.waitFor(() => {
				expect(fetchImpl).toHaveBeenCalledTimes(1);
			});

			// Disconnect while signaling POST is still pending
			transport.disconnect();

			// Late SDP answer arrives after disconnect
			resolveFetch({
				ok: true,
				status: 200,
				text: async () => "v=0\r\ns=late-answer\r\n",
			});

			await expect(connectPromise).rejects.toThrow(
				"WebRTC voice transport disconnected during connect",
			);
			expect(transport.isConnected).toBe(false);
			expect(rig.setRemoteDescription).not.toHaveBeenCalled();
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
		});

		it("rejects non-http(s) and malformed signaling URLs", async () => {
			const rig = createFakeRtcRig();
			const transport = createWebRtcVoiceTransport({
				fetchImpl: vi.fn() as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc as unknown as RTCPeerConnection,
				getUserMedia: vi.fn().mockResolvedValue(rig.fakeStream),
			});

			await expect(
				transport.connect({ signalingUrl: "javascript:alert(1)" }),
			).rejects.toThrow(/only http: and https: are allowed/i);

			await expect(
				transport.connect({ signalingUrl: "ws://api.naia.land/v1/realtime" }),
			).rejects.toThrow(/only http: and https: are allowed/i);

			await expect(
				transport.connect({ signalingUrl: "https://api.naia.land/v1/rt\nfoo" }),
			).rejects.toThrow(/whitespace and control characters/i);
		});

		it("fails closed when host voiceEnabled is false without calling getUserMedia or fetch", async () => {
			const rig = createFakeRtcRig();
			const getUserMedia = vi.fn().mockResolvedValue(rig.fakeStream);
			const fetchImpl = vi.fn();
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					config: {
						plugins: {
							NaiaBridge: { voiceEnabled: false },
						},
					},
				},
			};

			const transport = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc as unknown as RTCPeerConnection,
				getUserMedia,
				win,
			});

			await expect(
				transport.connect({
					signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
				}),
			).rejects.toThrow("Voice capture is disabled by host policy");

			expect(getUserMedia).not.toHaveBeenCalled();
			expect(fetchImpl).not.toHaveBeenCalled();
		});

		it("keeps isConnected=false after setRemoteDescription until dc.onopen or pc.connectionState='connected' fires", async () => {
			const rig = createFakeRtcRig();
			const fetchImpl = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				text: async () => "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\ns=naia-answer\r\n",
			});

			const transport = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc,
				getUserMedia: vi.fn().mockResolvedValue(rig.fakeStream),
			});

			let connectResolved = false;
			const connectPromise = transport
				.connect({
					signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
					connectTimeoutMs: 5_000,
				})
				.then(() => {
					connectResolved = true;
				});

			await vi.waitFor(() => {
				expect(rig.setRemoteDescription).toHaveBeenCalledTimes(1);
			});

			// Even after setRemoteDescription resolves, transport must NOT be connected yet.
			await Promise.resolve();
			expect(connectResolved).toBe(false);
			expect(transport.isConnected).toBe(false);

			// Now open the data channel -> connect() resolves and isConnected becomes true.
			rig.openDataChannel();
			await connectPromise;
			expect(connectResolved).toBe(true);
			expect(transport.isConnected).toBe(true);

			// Also verify pc.connectionState="connected" resolves readiness without dc.onopen.
			const rig2 = createFakeRtcRig();
			const transport2 = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig2.fakePc,
				getUserMedia: vi.fn().mockResolvedValue(rig2.fakeStream),
			});

			const connectPromise2 = transport2.connect({
				signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
				connectTimeoutMs: 5_000,
			});

			await vi.waitFor(() => {
				expect(rig2.setRemoteDescription).toHaveBeenCalledTimes(1);
			});
			expect(transport2.isConnected).toBe(false);

			rig2.setConnectionState("connected");
			await connectPromise2;
			expect(transport2.isConnected).toBe(true);
		});

		it("rejects connect() and rolls back tracks and native audio session when pc fails or dc closes before opening", async () => {
			const makeWin = () => {
				const acquireAudioSession = vi.fn().mockResolvedValue({
					ok: true,
					sessionToken: "rtc-preopen-fail-tok",
				});
				const releaseAudioSession = vi.fn().mockResolvedValue(undefined);
				const win: CapacitorAudioWindowLike = {
					Capacitor: {
						isNativePlatform: () => true,
						Plugins: {
							NaiaVoiceAudio: {
								acquireAudioSession,
								releaseAudioSession,
							},
						},
					},
				};
				return { win, releaseAudioSession };
			};

			const fetchImpl = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				text: async () => "v=0\r\ns=answer\r\n",
			});

			// Case 1: pc.connectionState transitions to "failed" before opening
			const rig1 = createFakeRtcRig();
			const { win: win1, releaseAudioSession: release1 } = makeWin();
			const transport1 = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig1.fakePc,
				getUserMedia: vi.fn().mockResolvedValue(rig1.fakeStream),
				win: win1,
			});

			const p1 = transport1.connect({
				signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
				connectTimeoutMs: 5_000,
			});
			await vi.waitFor(() => {
				expect(rig1.setRemoteDescription).toHaveBeenCalledTimes(1);
			});
			rig1.setConnectionState("failed");

			await expect(p1).rejects.toThrow(/peer connection entered "failed"/i);
			expect(transport1.isConnected).toBe(false);
			expect(rig1.stopTrack).toHaveBeenCalledTimes(1);
			expect(rig1.dcClose).toHaveBeenCalledTimes(1);
			expect(rig1.pcClose).toHaveBeenCalledTimes(1);
			expect(release1).toHaveBeenCalledTimes(1);

			// Case 2: dc.onclose fires before opening
			const rig2 = createFakeRtcRig();
			const { win: win2, releaseAudioSession: release2 } = makeWin();
			const transport2 = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig2.fakePc,
				getUserMedia: vi.fn().mockResolvedValue(rig2.fakeStream),
				win: win2,
			});

			const p2 = transport2.connect({
				signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
				connectTimeoutMs: 5_000,
			});
			await vi.waitFor(() => {
				expect(rig2.setRemoteDescription).toHaveBeenCalledTimes(1);
			});
			rig2.triggerDataChannelClose();

			await expect(p2).rejects.toThrow(/data channel closed before ready/i);
			expect(transport2.isConnected).toBe(false);
			expect(rig2.stopTrack).toHaveBeenCalledTimes(1);
			expect(rig2.dcClose).toHaveBeenCalledTimes(1);
			expect(rig2.pcClose).toHaveBeenCalledTimes(1);
			expect(release2).toHaveBeenCalledTimes(1);
		});

		it("tears down tracks, closes pc/dc, releases native audio session, and fires onDisconnect once on remote drop after connecting", async () => {
			const makeConnectedSetup = async () => {
				const rig = createFakeRtcRig({ autoOpenOnRemoteDescription: true });
				const acquireAudioSession = vi.fn().mockResolvedValue({
					ok: true,
					sessionToken: "rtc-drop-tok",
				});
				const releaseAudioSession = vi.fn().mockResolvedValue(undefined);
				const win: CapacitorAudioWindowLike = {
					Capacitor: {
						isNativePlatform: () => true,
						Plugins: {
							NaiaVoiceAudio: {
								acquireAudioSession,
								releaseAudioSession,
							},
						},
					},
				};
				const fetchImpl = vi.fn().mockResolvedValue({
					ok: true,
					status: 200,
					text: async () => "v=0\r\ns=answer\r\n",
				});

				const transport = createWebRtcVoiceTransport({
					fetchImpl: fetchImpl as unknown as typeof fetch,
					createPeerConnection: () => rig.fakePc,
					getUserMedia: vi.fn().mockResolvedValue(rig.fakeStream),
					win,
				});
				const onDisconnect = vi.fn();
				transport.onDisconnect = onDisconnect;

				await transport.connect({
					signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
				});
				expect(transport.isConnected).toBe(true);
				return { rig, transport, onDisconnect, releaseAudioSession };
			};

			// Case 1: pc.connectionState -> "disconnected"
			{
				const { rig, transport, onDisconnect, releaseAudioSession } =
					await makeConnectedSetup();
				rig.setConnectionState("disconnected");
				// Subsequent manual disconnect must remain idempotent
				transport.disconnect();

				expect(transport.isConnected).toBe(false);
				expect(rig.stopTrack).toHaveBeenCalledTimes(1);
				expect(rig.dcClose).toHaveBeenCalledTimes(1);
				expect(rig.pcClose).toHaveBeenCalledTimes(1);
				expect(releaseAudioSession).toHaveBeenCalledTimes(1);
				expect(onDisconnect).toHaveBeenCalledTimes(1);
			}

			// Case 2: pc.connectionState -> "failed"
			{
				const { rig, transport, onDisconnect, releaseAudioSession } =
					await makeConnectedSetup();
				rig.setConnectionState("failed");
				expect(transport.isConnected).toBe(false);
				expect(rig.stopTrack).toHaveBeenCalledTimes(1);
				expect(rig.dcClose).toHaveBeenCalledTimes(1);
				expect(rig.pcClose).toHaveBeenCalledTimes(1);
				expect(releaseAudioSession).toHaveBeenCalledTimes(1);
				expect(onDisconnect).toHaveBeenCalledTimes(1);
			}

			// Case 3: dc.onclose fires remotely
			{
				const { rig, transport, onDisconnect, releaseAudioSession } =
					await makeConnectedSetup();
				rig.triggerDataChannelClose();
				transport.disconnect();

				expect(transport.isConnected).toBe(false);
				expect(rig.stopTrack).toHaveBeenCalledTimes(1);
				expect(rig.dcClose).toHaveBeenCalledTimes(1);
				expect(rig.pcClose).toHaveBeenCalledTimes(1);
				expect(releaseAudioSession).toHaveBeenCalledTimes(1);
				expect(onDisconnect).toHaveBeenCalledTimes(1);
			}
		});

		it("sets isConnected=false, releases native audio session cleanly, and fires onDisconnect once when iceConnectionState transitions to 'failed' post-connect", async () => {
			const rig = createFakeRtcRig({ autoOpenOnRemoteDescription: true });
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "rtc-ice-fail-tok",
			});
			const releaseAudioSession = vi.fn().mockResolvedValue(undefined);
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			};
			const fetchImpl = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				text: async () => "v=0\r\ns=answer\r\n",
			});

			const transport = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc,
				getUserMedia: vi.fn().mockResolvedValue(rig.fakeStream),
				win,
			});
			const onDisconnect = vi.fn();
			transport.onDisconnect = onDisconnect;

			await transport.connect({
				signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
			});
			expect(transport.isConnected).toBe(true);

			rig.setIceConnectionState("failed");

			expect(transport.isConnected).toBe(false);
			expect(rig.stopTrack).toHaveBeenCalledTimes(1);
			expect(rig.dcClose).toHaveBeenCalledTimes(1);
			expect(rig.pcClose).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledWith({
				sessionToken: "rtc-ice-fail-tok",
			});
			expect(onDisconnect).toHaveBeenCalledTimes(1);

			// Subsequent manual disconnect must remain strictly idempotent
			transport.disconnect();

			expect(transport.isConnected).toBe(false);
			expect(rig.stopTrack).toHaveBeenCalledTimes(1);
			expect(rig.dcClose).toHaveBeenCalledTimes(1);
			expect(rig.pcClose).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
			expect(onDisconnect).toHaveBeenCalledTimes(1);
		});

		it("does not resolve connect() on iceConnectionState connected/completed alone before data channel opens or peer connection connects", async () => {
			const rig = createFakeRtcRig();
			rig.fakePc.connectionState = "connecting";
			rig.fakeDc.readyState = "connecting";

			const fetchImpl = vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				text: async () => "v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\ns=naia-answer\r\n",
			});

			const transport = createWebRtcVoiceTransport({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				createPeerConnection: () => rig.fakePc,
				getUserMedia: vi.fn().mockResolvedValue(rig.fakeStream),
			});

			let connectResolved = false;
			const connectPromise = transport
				.connect({
					signalingUrl: "https://api.naia.land/v1/realtime/webrtc",
					connectTimeoutMs: 5_000,
				})
				.then(() => {
					connectResolved = true;
				});

			await vi.waitFor(() => {
				expect(rig.setRemoteDescription).toHaveBeenCalledTimes(1);
			});

			rig.setIceConnectionState("connected");
			await Promise.resolve();
			await Promise.resolve();
			expect(connectResolved).toBe(false);
			expect(transport.isConnected).toBe(false);

			rig.setIceConnectionState("completed");
			await Promise.resolve();
			await Promise.resolve();
			expect(connectResolved).toBe(false);
			expect(transport.isConnected).toBe(false);

			rig.openDataChannel();
			await connectPromise;
			expect(connectResolved).toBe(true);
			expect(transport.isConnected).toBe(true);

			transport.sendText("hello");
			expect(rig.sentMessages.length).toBeGreaterThanOrEqual(2);
			const parsed = rig.sentMessages.map((m) => JSON.parse(m));
			expect(parsed).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						type: "conversation.item.create",
						item: expect.objectContaining({
							type: "message",
							role: "user",
							content: [{ type: "input_text", text: "hello" }],
						}),
					}),
					expect.objectContaining({ type: "response.create" }),
				]),
			);
		});
	});
});
