import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildEdgeClockSyncPayload,
	EDGE_CLOCK_PROTOCOL_VERSION,
	EDGE_EXPRESSIONS,
	type EdgeClockSyncPayload,
	type EdgeClockTurnResponse,
	expressionToCode,
	formatEdgeClockReply,
	MAX_EDGE_AUDIO_BYTES,
	MAX_EDGE_INPUT_CHARS,
	MAX_EDGE_TURN_BODY_BYTES,
	validateEdgeClockTurnRequest,
} from "../edge-clock-protocol.js";
import { LocalLlmError, requestLocalLlmChatCompletion } from "../local-llm.js";
import { PairingStore } from "../pairing.js";
import { validateModelName } from "../security.js";
import { type BridgeServerHandle, createBridgeServer } from "../server.js";

describe("edge-clock-protocol unit tests", () => {
	it("strips reasoning, gesture, bg/scene, and prosody tags while detecting happy expression", () => {
		const raw =
			"<think>internal plan</think>[[gesture:greeting]] [bg:sunset] [laughing] 안녕하세요 !   오늘 날씨가 참 좋네요 .";
		const formatted = formatEdgeClockReply(raw);
		expect(formatted.expression).toBe("happy");
		expect(formatted.expressionCode).toBe(1);
		expect(formatted.fullText).toBe("안녕하세요! 오늘 날씨가 참 좋네요.");
		expect(formatted.caption).toBe("안녕하세요! 오늘 날씨가 참 좋네요.");
		expect(formatted.truncated).toBe(false);
		expect(formatted.caption).not.toContain("<think>");
		expect(formatted.caption).not.toContain("[[gesture:");
		expect(formatted.caption).not.toContain("[bg:");
		expect(formatted.caption).not.toContain("[laughing]");
	});

	it("maps all 8 canonical expression buckets to exact codes 0..7", () => {
		const samples: Array<{ raw: string; expected: (typeof EDGE_EXPRESSIONS)[number]; code: number }> = [
			{ raw: "평범한 인사입니다.", expected: "neutral", code: 0 },
			{ raw: "[[gesture:cheer]] 반가워요!", expected: "happy", code: 1 },
			{ raw: "[ponder] 잠시 생각해 볼게요.", expected: "thinking", code: 2 },
			{ raw: "[[g:gasp]] 정말요?", expected: "surprised", code: 3 },
			{ raw: "[sigh] 조금 아쉽네요.", expected: "sad", code: 4 },
			{ raw: "[[gesture:wink]] 비밀이에요.", expected: "wink", code: 5 },
			{ raw: "[yawn] 이제 잘 시간이에요.", expected: "sleepy", code: 6 },
			{ raw: "[urgent] 알림을 확인하세요!", expected: "alert", code: 7 },
		];

		for (const sample of samples) {
			const res = formatEdgeClockReply(sample.raw);
			expect(res.expression).toBe(sample.expected);
			expect(res.expressionCode).toBe(sample.code);
			expect(expressionToCode(sample.expected)).toBe(sample.code);
		}
	});

	it("truncates Korean and emoji captions without splitting UTF-16 surrogate pairs", () => {
		const emoji = "😀";
		const text = `안녕하세요 ${emoji.repeat(20)} 반갑습니다`;
		const formatted = formatEdgeClockReply(text, 24);
		expect(formatted.truncated).toBe(true);
		expect(formatted.caption.endsWith("…")).toBe(true);
		expect(Array.from(formatted.caption).length).toBeLessThanOrEqual(24);
		// Verify no lone surrogate code units exist
		for (let i = 0; i < formatted.caption.length; i++) {
			const code = formatted.caption.charCodeAt(i);
			if (code >= 0xd800 && code <= 0xdbff) {
				const next = formatted.caption.charCodeAt(i + 1);
				expect(next).toBeGreaterThanOrEqual(0xdc00);
				expect(next).toBeLessThanOrEqual(0xdfff);
				i++;
			} else {
				expect(code < 0xdc00 || code > 0xdfff).toBe(true);
			}
		}
	});

	it("validates edge turn requests strictly and rejects unknown or out-of-range fields", () => {
		expect(validateEdgeClockTurnRequest(null).ok).toBe(false);
		expect(validateEdgeClockTurnRequest([]).ok).toBe(false);
		expect(validateEdgeClockTurnRequest({ text: "   " }).ok).toBe(false);
		expect(validateEdgeClockTurnRequest({ text: "가".repeat(MAX_EDGE_INPUT_CHARS + 1) }).ok).toBe(false);

		for (const forbidden of ["endpoint", "provider", "gpuIndex", "bin", "env", "cwd", "tools"]) {
			const res = validateEdgeClockTurnRequest({ text: "hello", [forbidden]: "x" });
			expect(res.ok).toBe(false);
		}

		expect(validateEdgeClockTurnRequest({ text: "hi", maxCaptionChars: 10 }).ok).toBe(false);
		expect(validateEdgeClockTurnRequest({ text: "hi", maxCaptionChars: 200 }).ok).toBe(false);
		expect(validateEdgeClockTurnRequest({ text: "hi", maxCaptionChars: 48.5 }).ok).toBe(false);
		expect(validateEdgeClockTurnRequest({ text: "hi", sessionId: "bad id!" }).ok).toBe(false);
		expect(validateEdgeClockTurnRequest({ text: "hi", model: "bad model name!!" }, validateModelName).ok).toBe(false);

		const ok = validateEdgeClockTurnRequest(
			{
				text: "  지금 몇 시야?  ",
				sessionId: "clock-01",
				model: "qwen2.5:7b",
				maxCaptionChars: 80,
				wantAudio: true,
			},
			validateModelName,
		);
		expect(ok.ok).toBe(true);
		if (ok.ok) {
			expect(ok.value).toEqual({
				text: "지금 몇 시야?",
				sessionId: "clock-01",
				model: "qwen2.5:7b",
				maxCaptionChars: 80,
				wantAudio: true,
			});
		}

		const sync = buildEdgeClockSyncPayload({
			bridgeId: "brg_clock_test",
			nowMs: 1_767_186_000_000,
			chatReady: true,
			voiceTtsReady: false,
		});
		expect(sync.protocolVersion).toBe(EDGE_CLOCK_PROTOCOL_VERSION);
		expect(sync.state).toBe("idle");
		expect(sync.nextSyncSec).toBe(60);
	});
});

describe("naia-bridge loopback mock-ESP32 HTTP integration", () => {
	let handle: BridgeServerHandle | null = null;
	const tmpDirs: string[] = [];

	function makeTmpDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tmpDirs.push(dir);
		return dir;
	}

	async function startEdgeServer(opts: {
		llmContent?: string;
		llmResponse?: () => Response;
		voiceEnabled?: boolean;
		voiceAudioBytes?: Buffer;
	} = {}) {
		const stateDir = makeTmpDir("naia-edge-state-");
		const workspaceDir = makeTmpDir("naia-edge-ws-");
		const llmContent =
			opts.llmContent ??
			"<think>internal</think>[[gesture:cheer]] 안녕하세요! 오늘 날씨가 맑아요.";

		const mockFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url.endsWith("/v1/chat/completions")) {
				if (opts.llmResponse) {
					return opts.llmResponse();
				}
				return new Response(
					JSON.stringify({
						id: "cmpl-edge-1",
						object: "chat.completion",
						model: "mock-edge-llm",
						choices: [
							{
								index: 0,
								message: {
									role: "assistant",
									content: llmContent,
									reasoning_content: "secret chain of thought",
								},
								finish_reason: "stop",
							},
						],
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				);
			}
			return new Response("not found", { status: 404 });
		};

		const mockVoiceFetch: typeof fetch = async () => {
			const bytes = opts.voiceAudioBytes ?? Buffer.from("RIFFmockwavdata");
			return new Response(new Uint8Array(bytes), {
				status: 200,
				headers: { "Content-Type": "audio/wav" },
			});
		};

		const srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			fetchImpl: mockFetch,
			localVoiceFetchImpl: mockVoiceFetch,
			voiceEnabled: opts.voiceEnabled ?? false,
			localVoiceBaseUrl: "http://127.0.0.1:8788",
			initialSelectedModel: "mock-edge-llm",
			now: () => 1_767_186_000_000,
		});
		handle = srv;
		const baseUrl = `http://127.0.0.1:${srv.port}`;

		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				code: srv.pairingCode,
				platform: "edge",
				deviceName: "esp32-s3-round-clock",
			}),
		});
		expect(pairRes.status).toBe(200);
		const pairData = (await pairRes.json()) as { token: string; tokenId: string };
		return { srv, baseUrl, token: pairData.token, tokenId: pairData.tokenId, stateDir };
	}

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		for (const d of tmpDirs.splice(0)) {
			fs.rmSync(d, { recursive: true, force: true });
		}
	});

	it("persists edge platform and edge:clock scope across PairingStore reload", async () => {
		const { token, stateDir } = await startEdgeServer();
		const reloaded = await PairingStore.create({ stateDir, now: () => 1_767_186_001_000 });
		const verified = reloaded.verifyToken(token);
		expect(verified.valid).toBe(true);
		expect(verified.platform).toBe("edge");
		expect(verified.scopes).toEqual(["edge:clock"]);
	});

	it("strictly isolates edge tokens to /v1/edge/* and /v1/pair/revoke with 403 forbidden_scope", async () => {
		const { baseUrl, token } = await startEdgeServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const blockedRoutes: Array<{ method: string; path: string; body?: unknown }> = [
			{ method: "POST", path: "/v1/exec", body: { command: "echo", args: ["hi"] } },
			{ method: "POST", path: "/v1/cli/run", body: { adapter: "claude", prompt: "hi" } },
			{ method: "POST", path: "/v1/chat/stream", body: { messages: [{ role: "user", content: "hi" }] } },
			{ method: "GET", path: "/v1/browser/status" },
			{ method: "POST", path: "/v1/llm/chat/completions", body: { messages: [{ role: "user", content: "hi" }] } },
			{ method: "GET", path: "/v1/master-state" },
			{ method: "POST", path: "/v1/direct/challenge", body: {} },
			{ method: "GET", path: "/v1/sync/status" },
			{ method: "POST", path: "/v1/voice/speech", body: { input: "hello" } },
			{ method: "POST", path: "/v1/account/bind", body: { token: "x" } },
		];

		for (const route of blockedRoutes) {
			const res = await fetch(`${baseUrl}${route.path}`, {
				method: route.method,
				headers,
				...(route.body !== undefined ? { body: JSON.stringify(route.body) } : {}),
			});
			expect(res.status, `${route.method} ${route.path}`).toBe(403);
			const json = (await res.json()) as { error?: string };
			expect(json.error, `${route.method} ${route.path}`).toBe("forbidden_scope");
		}
	});

	it("handles GET /v1/edge/clock/sync, POST /v1/edge/clock/turn, size/field guards, and self-revoke", async () => {
		const { baseUrl, token } = await startEdgeServer({ voiceEnabled: false });
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		// 1. GET /v1/edge/clock/sync
		const syncRes = await fetch(`${baseUrl}/v1/edge/clock/sync`, {
			method: "GET",
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(syncRes.status).toBe(200);
		expect(syncRes.headers.get("cache-control")).toBe("no-store");
		const syncRaw = await syncRes.text();
		expect(Buffer.byteLength(syncRaw, "utf8")).toBeLessThan(1024);
		const syncJson = JSON.parse(syncRaw) as EdgeClockSyncPayload;
		expect(syncJson.protocolVersion).toBe(EDGE_CLOCK_PROTOCOL_VERSION);
		expect(syncJson.serverEpochMs).toBe(1_767_186_000_000);
		expect(syncJson.capabilities).toEqual({ chat: true, voiceTts: false });

		// 2. POST /v1/edge/clock/turn happy path
		const turnRes = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers,
			body: JSON.stringify({ text: "안녕 나이아!" }),
		});
		expect(turnRes.status).toBe(200);
		expect(turnRes.headers.get("cache-control")).toBe("no-store");
		const turnJson = (await turnRes.json()) as EdgeClockTurnResponse;
		expect(turnJson.protocolVersion).toBe(EDGE_CLOCK_PROTOCOL_VERSION);
		expect(turnJson.expression).toBe("happy");
		expect(turnJson.expressionCode).toBe(1);
		expect(turnJson.caption).toBe("안녕하세요! 오늘 날씨가 맑아요.");
		expect(turnJson.caption).not.toContain("<think>");
		expect(turnJson.caption).not.toContain("[[gesture:");

		// 3. Reject unknown field (endpoint SSRF attempt) with 400
		const badFieldRes = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers,
			body: JSON.stringify({ text: "hi", endpoint: "http://evil" }),
		});
		expect(badFieldRes.status).toBe(400);

		// 4. Reject >16 KiB body with 413 payload_too_large
		const oversizedBody = JSON.stringify({ text: "a".repeat(MAX_EDGE_TURN_BODY_BYTES + 128) });
		const bigRes = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers,
			body: oversizedBody,
		});
		expect(bigRes.status).toBe(413);
		const bigJson = (await bigRes.json()) as { error?: string };
		expect(bigJson.error).toBe("payload_too_large");

		// 5. wantAudio when voiceEnabled is false -> 200 with audioUnavailableReason
		const noVoiceRes = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers,
			body: JSON.stringify({ text: "말해줘", wantAudio: true }),
		});
		expect(noVoiceRes.status).toBe(200);
		const noVoiceJson = (await noVoiceRes.json()) as EdgeClockTurnResponse;
		expect(noVoiceJson.audio).toBeUndefined();
		expect(noVoiceJson.audioUnavailableReason).toBe("voice_disabled");

		// 6. Self-revoke via POST /v1/pair/revoke -> 200, then sync -> 401
		const revokeRes = await fetch(`${baseUrl}/v1/pair/revoke`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(revokeRes.status).toBe(200);

		const afterRevokeRes = await fetch(`${baseUrl}/v1/edge/clock/sync`, {
			method: "GET",
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(afterRevokeRes.status).toBe(401);
	});

	it("returns base64 audio when voiceEnabled is true and flags audio_too_large when exceeding 512 KiB", async () => {
		const sampleWav = Buffer.from("RIFF-edge-wav-payload");
		const { baseUrl, token } = await startEdgeServer({
			voiceEnabled: true,
			voiceAudioBytes: sampleWav,
		});

		const resOk = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ text: "음성으로 답해줘", wantAudio: true }),
		});
		expect(resOk.status).toBe(200);
		const jsonOk = (await resOk.json()) as EdgeClockTurnResponse;
		expect(jsonOk.audio).toBeDefined();
		expect(jsonOk.audio?.contentType).toBe("audio/wav");
		expect(jsonOk.audio?.byteLength).toBe(sampleWav.byteLength);
		expect(jsonOk.audio?.base64).toBe(sampleWav.toString("base64"));
		expect(jsonOk.audioUnavailableReason).toBeUndefined();

		await handle?.close();
		handle = null;

		const oversizedWav = Buffer.alloc(MAX_EDGE_AUDIO_BYTES + 16, 0x55);
		const srv2 = await startEdgeServer({
			voiceEnabled: true,
			voiceAudioBytes: oversizedWav,
		});
		const resTooBig = await fetch(`${srv2.baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${srv2.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ text: "긴 음성", wantAudio: true }),
		});
		expect(resTooBig.status).toBe(200);
		const jsonTooBig = (await resTooBig.json()) as EdgeClockTurnResponse;
		expect(jsonTooBig.audio).toBeUndefined();
		expect(jsonTooBig.audioUnavailableReason).toBe("audio_too_large");
	});

	it("directly rejects oversized HTTP 500 in requestLocalLlmChatCompletion and cancels stream", async () => {
		const oversizedBytes = 2 * 1024 * 1024 + 1;

		// Case 1: streamed HTTP 500 without Content-Length (2,097,153 bytes)
		let streamBodyCancelled = false;
		let emitted = 0;
		const chunk = new Uint8Array(64 * 1024).fill(0x78);
		const streamedRes = new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					if (emitted >= oversizedBytes) {
						// Leave stream open after exceeding the cap so reader.cancel() fires cancel()
						return;
					}
					const remaining = oversizedBytes - emitted;
					const sliceLen = Math.min(remaining, chunk.byteLength);
					controller.enqueue(sliceLen === chunk.byteLength ? chunk : chunk.subarray(0, sliceLen));
					emitted += sliceLen;
				},
				cancel() {
					streamBodyCancelled = true;
				},
			}),
			{
				status: 500,
				headers: { "Content-Type": "text/plain" },
			},
		);

		let streamedErr: unknown;
		try {
			await requestLocalLlmChatCompletion(
				{ messages: [{ role: "user", content: "hello" }] },
				{ fetchImpl: async () => streamedRes },
			);
		} catch (err) {
			streamedErr = err;
		}
		expect(streamedErr).toBeInstanceOf(LocalLlmError);
		expect((streamedErr as LocalLlmError).status).toBe(502);
		expect((streamedErr as LocalLlmError).code).toBe("upstream_response_too_large");
		expect(streamBodyCancelled).toBe(true);

		// Case 2: HTTP 500 with Content-Length: 2097153
		let headerBodyCancelled = false;
		const headerRes = new Response(
			new ReadableStream<Uint8Array>({
				pull() {
					// Rejected up front by Content-Length before reading
				},
				cancel() {
					headerBodyCancelled = true;
				},
			}),
			{
				status: 500,
				headers: {
					"Content-Type": "text/plain",
					"Content-Length": String(oversizedBytes),
				},
			},
		);

		let headerErr: unknown;
		try {
			await requestLocalLlmChatCompletion(
				{ messages: [{ role: "user", content: "hello" }] },
				{ fetchImpl: async () => headerRes },
			);
		} catch (err) {
			headerErr = err;
		}
		expect(headerErr).toBeInstanceOf(LocalLlmError);
		expect((headerErr as LocalLlmError).status).toBe(502);
		expect((headerErr as LocalLlmError).code).toBe("upstream_response_too_large");
		expect(headerBodyCancelled).toBe(true);
	});

	it("rejects oversized HTTP 500 upstream responses with 502 upstream_response_too_large", async () => {
		const oversizedBytes = 2 * 1024 * 1024 + 1;

		// Case 1: streamed HTTP 500 without Content-Length
		const makeOversizedStream = () =>
			new ReadableStream<Uint8Array>({
				start(controller) {
					const chunk = new Uint8Array(64 * 1024).fill(0x78);
					let remaining = oversizedBytes;
					while (remaining > 0) {
						const sliceLen = Math.min(remaining, chunk.byteLength);
						controller.enqueue(sliceLen === chunk.byteLength ? chunk : chunk.subarray(0, sliceLen));
						remaining -= sliceLen;
					}
					controller.close();
				},
			});

		const srvStreamed = await startEdgeServer({
			llmResponse: () =>
				new Response(makeOversizedStream(), {
					status: 500,
					headers: { "Content-Type": "text/plain" },
				}),
		});
		const streamedRes = await fetch(`${srvStreamed.baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${srvStreamed.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ text: "hello" }),
		});
		expect(streamedRes.status).toBe(502);
		const streamedJson = (await streamedRes.json()) as { error?: string };
		expect(streamedJson.error).toBe("upstream_response_too_large");

		await handle?.close();
		handle = null;

		// Case 2: HTTP 500 with Content-Length exceeding 2 MiB
		let bodyCancelled = false;
		const srvHeader = await startEdgeServer({
			llmResponse: () =>
				new Response(
					new ReadableStream<Uint8Array>({
						pull() {
							// Never needs to emit chunks when rejected up front by Content-Length
						},
						cancel() {
							bodyCancelled = true;
						},
					}),
					{
						status: 500,
						headers: {
							"Content-Type": "text/plain",
							"Content-Length": String(oversizedBytes),
						},
					},
				),
		});
		const headerRes = await fetch(`${srvHeader.baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${srvHeader.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ text: "hello" }),
		});
		expect(headerRes.status).toBe(502);
		const headerJson = (await headerRes.json()) as { error?: string };
		expect(headerJson.error).toBe("upstream_response_too_large");
		expect(bodyCancelled).toBe(true);
	});

	it("returns 500 upstream_http_error for normal small HTTP 500 upstream responses", async () => {
		const { baseUrl, token } = await startEdgeServer({
			llmResponse: () =>
				new Response("model runner crashed", {
					status: 500,
					headers: { "Content-Type": "text/plain" },
				}),
		});
		const res = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ text: "hello" }),
		});
		expect(res.status).toBe(500);
		const json = (await res.json()) as { error?: string };
		expect(json.error).toBe("upstream_http_error");
	});

	it("rejects oversized HTTP 200 upstream responses with 502 upstream_response_too_large", async () => {
		const oversizedBytes = 2 * 1024 * 1024 + 1;
		const { baseUrl, token } = await startEdgeServer({
			llmResponse: () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							const chunk = new Uint8Array(64 * 1024).fill(0x61);
							let remaining = oversizedBytes;
							while (remaining > 0) {
								const sliceLen = Math.min(remaining, chunk.byteLength);
								controller.enqueue(sliceLen === chunk.byteLength ? chunk : chunk.subarray(0, sliceLen));
								remaining -= sliceLen;
							}
							controller.close();
						},
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
		});
		const res = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ text: "hello" }),
		});
		expect(res.status).toBe(502);
		const json = (await res.json()) as { error?: string };
		expect(json.error).toBe("upstream_response_too_large");
	});

	it("blocks 3xx redirects with 403 redirect_blocked and cancels the upstream body stream", async () => {
		let directBodyCancelled = false;
		const makeRedirectResponse = (onCancel: () => void) =>
			new Response(
				new ReadableStream<Uint8Array>({
					pull() {
						// Body must not be consumed on redirect
					},
					cancel() {
						onCancel();
					},
				}),
				{
					status: 302,
					headers: { Location: "http://169.254.169.254/latest/meta-data/" },
				},
			);

		let caught: unknown;
		try {
			await requestLocalLlmChatCompletion(
				{ messages: [{ role: "user", content: "hello" }] },
				{
					fetchImpl: async () => makeRedirectResponse(() => {
						directBodyCancelled = true;
					}),
				},
			);
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(LocalLlmError);
		expect((caught as LocalLlmError).status).toBe(403);
		expect((caught as LocalLlmError).code).toBe("redirect_blocked");
		expect(directBodyCancelled).toBe(true);

		let routeBodyCancelled = false;
		const { baseUrl, token } = await startEdgeServer({
			llmResponse: () =>
				makeRedirectResponse(() => {
					routeBodyCancelled = true;
				}),
		});
		const res = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ text: "hello" }),
		});
		expect(res.status).toBe(403);
		const json = (await res.json()) as { error?: string };
		expect(json.error).toBe("redirect_blocked");
		expect(routeBodyCancelled).toBe(true);
	});
});
