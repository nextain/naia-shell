import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetBgmSidecarBaseUrl } from "../../bgm-sidecar-url";
import { Logger } from "../../logger";
import {
	clearLocalVoiceAccessToken,
	localVoiceFacadeUrlFromReady,
} from "../../voice/local-runtime";
import {
	KIOSK_DEMO_VOICE_TIMEOUT_MS,
	KIOSK_VOICE_REQUEST_TIMEOUT_MS,
	LOCAL_VOICE_REQUEST_TIMEOUT_MS,
	LocalVoiceTimeoutError,
	arrayBufferToBase64,
	deriveLanguageCode,
	synthesizeTts,
	warmLocalVoice,
} from "../synthesize";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("../../voice/host-profile", () => ({
	// 이 테스트가 흉내 내는 기계 (#537).
	voiceHostProfile: () =>
		Promise.resolve({
			profile: "windows_trt_6g",
			gpus: [{ index: 0, freeMib: 8192, totalMib: 8192 }],
			gpuChoiceIsMeaningful: false,
			defaultGpuIndex: 0,
		}),
	resetVoiceHostProfileCache: () => {},
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

beforeEach(() => {
	resetBgmSidecarBaseUrl();
	mockInvoke.mockImplementation((cmd: string) => {
		if (cmd === "ensure_bgm_server") {
			return Promise.resolve({ ready: true, port: 18791 });
		}
		return Promise.resolve(undefined);
	});
});

/** Build a minimal fetch Response-like object for a JSON body. */
// 44-byte RIFF/WAVE header + 2 silent PCM16 samples.
const WAV_BYTES = (() => {
	const b = new Uint8Array(48);
	const dv = new DataView(b.buffer);
	const put = (o: number, t: string) => {
		for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i);
	};
	put(0, "RIFF");
	dv.setUint32(4, 40, true);
	put(8, "WAVE");
	put(12, "fmt ");
	dv.setUint32(16, 16, true);
	dv.setUint16(20, 1, true);
	dv.setUint16(22, 1, true);
	dv.setUint32(24, 16000, true);
	dv.setUint32(28, 32000, true);
	dv.setUint16(32, 2, true);
	dv.setUint16(34, 16, true);
	put(36, "data");
	dv.setUint32(40, 4, true);
	return b;
})();
const WAV_BASE64 = btoa(String.fromCharCode(...WAV_BYTES));

function jsonResponse(body: unknown, ok = true, status = 200) {
	return {
		ok,
		status,
		json: async () => body,
		text: async () => JSON.stringify(body),
		arrayBuffer: async () => new ArrayBuffer(0),
		headers: new Headers(),
	} as unknown as Response;
}

function busyResponse(retryAfter = "0.5") {
	return new Response(
		JSON.stringify({ error: "tts_busy", retry_after_seconds: 0.5 }),
		{
			status: 429,
			headers: {
				"Content-Type": "application/json",
				"Retry-After": retryAfter,
			},
		},
	);
}

/** Build a fetch Response-like object that returns raw audio bytes. */
function bytesResponse(bytes: Uint8Array, ok = true, status = 200) {
	return {
		ok,
		status,
		json: async () => ({}),
		text: async () => "",
		arrayBuffer: async () =>
			bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	} as unknown as Response;
}

afterEach(() => {
	clearLocalVoiceAccessToken();
	mockInvoke.mockReset();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("arrayBufferToBase64", () => {
	it("round-trips bytes through base64", () => {
		const bytes = new Uint8Array([1, 2, 3, 250, 255]);
		const b64 = arrayBufferToBase64(bytes.buffer);
		expect(atob(b64)).toBe(String.fromCharCode(1, 2, 3, 250, 255));
	});

	it("handles buffers larger than the chunk size without stack overflow", () => {
		const big = new Uint8Array(0x8000 * 2 + 7).fill(65);
		const b64 = arrayBufferToBase64(big.buffer);
		expect(atob(b64).length).toBe(big.length);
	});
});

describe("deriveLanguageCode", () => {
	it("extracts the BCP-47 prefix from a voice name", () => {
		expect(deriveLanguageCode("ko-KR-Neural2-A")).toBe("ko-KR");
		expect(deriveLanguageCode("en-US-Wavenet-B")).toBe("en-US");
	});
	it("defaults to ko-KR for undefined / malformed input", () => {
		expect(deriveLanguageCode(undefined)).toBe("ko-KR");
		expect(deriveLanguageCode("alloy")).toBe("ko-KR");
	});
});

describe("synthesizeTts — nextain (gateway)", () => {
	it("POSTs to the gateway with the Bearer key and returns audio + cost", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				jsonResponse({ audio_content: "QUJD", cost_usd: 0.002 }),
			);
		vi.stubGlobal("fetch", fetchMock);

		const res = await synthesizeTts({
			text: "안녕",
			voice: "ko-KR-Chirp3-HD-Kore",
			provider: "nextain",
			naiaKey: "gw-secret",
			gatewayUrl: "https://api.nextain.io",
		});

		expect(res).toEqual({ audioBase64: "QUJD", costUsd: 0.002 });
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("https://api.nextain.io/v1/audio/speech");
		expect((init.headers as Record<string, string>)["X-AnyLLM-Key"]).toBe(
			"Bearer gw-secret",
		);
		const body = JSON.parse(init.body as string);
		expect(body).toMatchObject({
			input: "안녕",
			voice: "ko-KR-Chirp3-HD-Kore",
			audio_encoding: "MP3",
		});
		expect(body.include_visemes).toBeUndefined();
	});

	it("P0-6a sends include_visemes: true when requested and returns visemes from JSON or X-Azure-Visemes header", async () => {
		const visemes = [
			{
				viseme_id: 0,
				audio_offset_us: 0,
				audio_offset_ms: 0,
				audio_offset_ticks: 0,
				unit: "sil",
			},
			{
				viseme_id: 1,
				audio_offset_us: 80_000,
				audio_offset_ms: 80,
				audio_offset_ticks: 800_000,
				unit: "vowel-open",
			},
		];
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				jsonResponse({ audio_content: WAV_BASE64, cost_usd: 0.001, visemes }),
			)
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers({
					"Content-Type": "audio/wav",
					"X-Azure-Visemes": JSON.stringify([
						{ id: 0, us: 0, u: "sil" },
						{ id: 1, us: 90_000, u: "vowel-open" },
					]),
				}),
				arrayBuffer: async () => WAV_BYTES.slice().buffer,
			} as unknown as Response);
		vi.stubGlobal("fetch", fetchMock);

		const jsonRes = await synthesizeTts({
			text: "안녕하세요",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
			provider: "nextain",
			naiaKey: "gw-secret",
			gatewayUrl: "https://api.nextain.io",
			includeVisemes: true,
		});
		expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject(
			{
				input: "안녕하세요",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
				include_visemes: true,
			},
		);
		expect(jsonRes.visemes).toEqual(visemes);

		const binRes = await synthesizeTts({
			text: "안녕하세요",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
			provider: "nextain",
			naiaKey: "gw-secret",
			gatewayUrl: "https://api.nextain.io",
			includeVisemes: true,
		});
		expect(binRes.visemes).toEqual([
			{ viseme_id: 0, audio_offset_us: 0, unit: "sil" },
			{ viseme_id: 1, audio_offset_us: 90_000, unit: "vowel-open" },
		]);
	});

	it("strips a trailing slash from the gateway URL", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(jsonResponse({ audio_content: "QQ==" }));
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "x",
			provider: "nextain",
			naiaKey: "k",
			gatewayUrl: "https://api.nextain.io/",
		});
		expect(fetchMock.mock.calls[0][0]).toBe(
			"https://api.nextain.io/v1/audio/speech",
		);
	});

	it("throws without a naiaKey (the #363 silent-cause)", async () => {
		await expect(
			synthesizeTts({
				text: "x",
				provider: "nextain",
				gatewayUrl: "https://api.nextain.io",
			}),
		).rejects.toThrow(/naiaKey/);
	});

	it("throws without a gateway URL", async () => {
		await expect(
			synthesizeTts({ text: "x", provider: "nextain", naiaKey: "k" }),
		).rejects.toThrow(/게이트웨이/);
	});

	it("surfaces a gateway error with its status", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(jsonResponse({ detail: "nope" }, false, 402)),
		);
		await expect(
			synthesizeTts({
				text: "x",
				provider: "nextain",
				naiaKey: "k",
				gatewayUrl: "https://api.nextain.io",
			}),
		).rejects.toThrow(/402/);
	});

	it("sends naia-voice:tpl-jina in kiosk mode (even when caller passes another voice), decodes raw audio/wav and JSON WAV gateway responses, and keeps desktop voice behavior unchanged", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers({ "Content-Type": "audio/wav" }),
				arrayBuffer: async () => WAV_BYTES.slice().buffer,
			} as unknown as Response)
			.mockResolvedValueOnce(jsonResponse({ audio_content: WAV_BASE64 }))
			.mockResolvedValueOnce(jsonResponse({ audio_content: "QUJD" }));
		vi.stubGlobal("fetch", fetchMock);

		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const kioskRes = await synthesizeTts({
			text: "키오스크 안내",
			provider: "nextain",
			naiaKey: "gw-kiosk",
			gatewayUrl: "https://api.nextain.io",
		});
		expect(kioskRes.audioBase64).toBe(WAV_BASE64);
		expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject(
			{
				input: "키오스크 안내",
				voice: "naia-voice:tpl-jina",
				audio_encoding: "MP3",
			},
		);

		const jsonWav = await synthesizeTts({
			text: "저장값이 Neural2-A 여도 지나 목소리",
			voice: "ko-KR-Neural2-A",
			provider: "nextain",
			naiaKey: "gw-kiosk",
			gatewayUrl: "https://api.nextain.io",
		});
		expect(jsonWav.audioBase64).toBe(WAV_BASE64);
		expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toMatchObject(
			{ voice: "naia-voice:tpl-jina" },
		);
		expect(fetchMock).toHaveBeenCalledTimes(2);

		vi.stubEnv("MODE", "production");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		await synthesizeTts({
			text: "데스크톱 기본",
			provider: "nextain",
			naiaKey: "gw-desktop",
			gatewayUrl: "https://api.nextain.io",
		});
		expect(JSON.parse(fetchMock.mock.calls[2][1].body as string)).toMatchObject(
			{
				input: "데스크톱 기본",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
				audio_encoding: "MP3",
			},
		);
	});

	it.each([
		[
			"gateway 400",
			() => jsonResponse({ detail: "unknown voice" }, false, 400),
		],
		["gateway 502", () => jsonResponse({ detail: "bad gateway" }, false, 502)],
		[
			"undecodable audio",
			() => jsonResponse({ audio_content: btoa("not audio at all") }),
		],
		["empty audio", () => jsonResponse({})],
	])(
		"kiosk retries the sentence once with ko-KR-Neural2-A after %s",
		async (_label, firstResponse) => {
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(firstResponse())
				.mockResolvedValueOnce(jsonResponse({ audio_content: "SUQzBA==" }));
			vi.stubGlobal("fetch", fetchMock);
			vi.stubEnv("MODE", "web");
			vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
			const res = await synthesizeTts({
				text: "대체 경로",
				provider: "nextain",
				naiaKey: "gw-kiosk",
				gatewayUrl: "https://api.nextain.io",
			});
			expect(res.audioBase64).toBe("SUQzBA==");
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).voice).toBe(
				"naia-voice:tpl-jina",
			);
			expect(
				JSON.parse(fetchMock.mock.calls[1][1].body as string),
			).toMatchObject({ input: "대체 경로", voice: "ko-KR-Neural2-A" });
		},
	);

	describe("kiosk busy voice retry", () => {
		const opts = {
			text: "지나 목소리",
			provider: "nextain" as const,
			naiaKey: "test-key",
			gatewayUrl: "https://gateway.invalid",
		};
		const failed = (status: number, retryAfter?: string) =>
			new Response(
				JSON.stringify({
					detail: {
						error: status === 400 ? "unknown_voice" : "naia_voice_busy",
					},
				}),
				{
					status,
					headers:
						retryAfter === undefined ? {} : { "Retry-After": retryAfter },
				},
			);
		const voices = (mock: ReturnType<typeof vi.fn>) =>
			mock.mock.calls.map((call) => JSON.parse(call[1].body as string).voice);
		beforeEach(() => {
			vi.useFakeTimers();
			vi.stubEnv("MODE", "web");
			vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		});

		it.each([503, 429])(
			"retries jina once after %i and returns its audio",
			async (status) => {
				const fetchMock = vi
					.fn()
					.mockResolvedValueOnce(failed(status, "1"))
					.mockResolvedValueOnce(jsonResponse({ audio_content: WAV_BASE64 }));
				const info = vi.spyOn(Logger, "info");
				vi.stubGlobal("fetch", fetchMock);
				const result = synthesizeTts(opts);
				await vi.advanceTimersByTimeAsync(999);
				expect(fetchMock).toHaveBeenCalledTimes(1);
				await vi.advanceTimersByTimeAsync(1);
				expect((await result).audioBase64).toBe(WAV_BASE64);
				expect(voices(fetchMock)).toEqual([
					"naia-voice:tpl-jina",
					"naia-voice:tpl-jina",
				]);
				expect(info).toHaveBeenCalledWith(
					"tts",
					"kiosk voice busy; retrying jina once",
					{ status, delayMs: 1000 },
				);
			},
		);

		it("falls back to Google after two busy responses", async () => {
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(failed(503, "1"))
				.mockResolvedValueOnce(failed(503, "1"))
				.mockResolvedValueOnce(jsonResponse({ audio_content: "SUQzBA==" }));
			vi.stubGlobal("fetch", fetchMock);
			const result = synthesizeTts(opts);
			await vi.advanceTimersByTimeAsync(1000);
			expect((await result).audioBase64).toBe("SUQzBA==");
			expect(voices(fetchMock)).toEqual([
				"naia-voice:tpl-jina",
				"naia-voice:tpl-jina",
				"ko-KR-Neural2-A",
			]);
		});

		it("falls back if the retried jina audio cannot be decoded", async () => {
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(failed(503, "1"))
				.mockResolvedValueOnce(
					jsonResponse({ audio_content: btoa("not audio") }),
				)
				.mockResolvedValueOnce(jsonResponse({ audio_content: "SUQzBA==" }));
			vi.stubGlobal("fetch", fetchMock);
			const result = synthesizeTts(opts);
			await vi.advanceTimersByTimeAsync(1000);
			expect((await result).audioBase64).toBe("SUQzBA==");
			expect(voices(fetchMock)).toEqual([
				"naia-voice:tpl-jina",
				"naia-voice:tpl-jina",
				"ko-KR-Neural2-A",
			]);
		});

		it.each(["400", "network"])(
			"immediately falls back on %s",
			async (failure) => {
				const fetchMock = vi.fn();
				if (failure === "400") fetchMock.mockResolvedValueOnce(failed(400));
				else fetchMock.mockRejectedValueOnce(new TypeError("network"));
				fetchMock.mockResolvedValueOnce(
					jsonResponse({ audio_content: "SUQzBA==" }),
				);
				vi.stubGlobal("fetch", fetchMock);
				await synthesizeTts(opts);
				expect(voices(fetchMock)).toEqual([
					"naia-voice:tpl-jina",
					"ko-KR-Neural2-A",
				]);
				expect(vi.getTimerCount()).toBe(0);
			},
		);

		it("retries jina once on narrow portrait transient network failure without data-naia-web", async () => {
			vi.stubGlobal("document", {
				documentElement: {
					getAttribute: (name: string) =>
						name === "data-naia-mobile" ? "true" : null,
				},
			});
			const fetchMock = vi
				.fn()
				.mockRejectedValueOnce(new TypeError("network"))
				.mockResolvedValueOnce(jsonResponse({ audio_content: WAV_BASE64 }));
			vi.stubGlobal("fetch", fetchMock);
			const result = synthesizeTts(opts);
			await vi.advanceTimersByTimeAsync(500);
			expect((await result).audioBase64).toBe(WAV_BASE64);
			expect(voices(fetchMock)).toEqual([
				"naia-voice:tpl-jina",
				"naia-voice:tpl-jina",
			]);
		});

		it.each([
			["5", 2000],
			[undefined, 1000],
			["invalid", 1000],
			["-1", 1000],
			["0.25", 250],
		] as const)(
			"uses Retry-After %s as a %i ms delay",
			async (header, delay) => {
				const fetchMock = vi
					.fn()
					.mockResolvedValueOnce(failed(503, header))
					.mockResolvedValueOnce(jsonResponse({ audio_content: WAV_BASE64 }));
				vi.stubGlobal("fetch", fetchMock);
				const result = synthesizeTts(opts);
				await vi.advanceTimersByTimeAsync(delay - 1);
				expect(fetchMock).toHaveBeenCalledTimes(1);
				await vi.advanceTimersByTimeAsync(1);
				await result;
				expect(voices(fetchMock)).toEqual([
					"naia-voice:tpl-jina",
					"naia-voice:tpl-jina",
				]);
			},
		);

		it("aborts the wait immediately without requesting Google", async () => {
			const fetchMock = vi.fn().mockResolvedValueOnce(failed(503, "1"));
			vi.stubGlobal("fetch", fetchMock);
			const controller = new AbortController();
			const result = synthesizeTts({ ...opts, signal: controller.signal });
			const rejection = expect(result).rejects.toMatchObject({
				name: "AbortError",
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(vi.getTimerCount()).toBe(1);
			controller.abort();
			await rejection;
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		});

		it("does not retry busy responses outside kiosk mode", async () => {
			vi.stubEnv("MODE", "production");
			vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
			const fetchMock = vi.fn().mockResolvedValueOnce(failed(503, "1"));
			vi.stubGlobal("fetch", fetchMock);
			await expect(synthesizeTts(opts)).rejects.toThrow(
				'Naia TTS 실패 (503): {"detail":{"error":"naia_voice_busy"}}',
			);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		});

		it("falls back to Google when a hung jina request hits the voice timeout", async () => {
			const timeout = new AbortController();
			const timeoutSpy = vi
				.spyOn(AbortSignal, "timeout")
				.mockReturnValueOnce(timeout.signal);
			const fetchMock = vi
				.fn()
				.mockImplementationOnce(
					(_url: string, init: RequestInit) =>
						new Promise((_resolve, reject) => {
							init.signal?.addEventListener("abort", () =>
								reject(init.signal?.reason),
							);
						}),
				)
				.mockResolvedValueOnce(jsonResponse({ audio_content: "SUQzBA==" }));
			vi.stubGlobal("fetch", fetchMock);
			const result = synthesizeTts(opts);
			await vi.advanceTimersByTimeAsync(0);
			expect(timeoutSpy).toHaveBeenCalledWith(KIOSK_VOICE_REQUEST_TIMEOUT_MS);
			timeout.abort(new DOMException("timed out", "TimeoutError"));
			expect((await result).audioBase64).toBe("SUQzBA==");
			expect(voices(fetchMock)).toEqual([
				"naia-voice:tpl-jina",
				"ko-KR-Neural2-A",
			]);
		});

		it("falls back to Google when the voice timeout fires while the body is arriving", async () => {
			// Chrome rejects a body read cut by AbortSignal.timeout with AbortError.
			const timeout = new AbortController();
			vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
			const slowBody = {
				ok: true,
				status: 200,
				headers: {
					get: (k: string) => (k === "content-type" ? "audio/wav" : null),
				},
				arrayBuffer: () =>
					new Promise<ArrayBuffer>((_resolve, reject) => {
						timeout.signal.addEventListener("abort", () =>
							reject(new DOMException("aborted", "AbortError")),
						);
					}),
			};
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(slowBody)
				.mockResolvedValueOnce(jsonResponse({ audio_content: "SUQzBA==" }));
			vi.stubGlobal("fetch", fetchMock);
			const result = synthesizeTts(opts);
			await vi.advanceTimersByTimeAsync(0);
			timeout.abort(new DOMException("timed out", "TimeoutError"));
			expect((await result).audioBase64).toBe("SUQzBA==");
			expect(voices(fetchMock)).toEqual([
				"naia-voice:tpl-jina",
				"ko-KR-Neural2-A",
			]);
		});
	});

	it("kiosk retries when the browser cannot decode the tpl-jina audio", async () => {
		const decode = vi
			.fn()
			.mockRejectedValueOnce(new DOMException("bad", "EncodingError"));
		vi.stubGlobal(
			"OfflineAudioContext",
			class {
				decodeAudioData = decode;
			},
		);
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ audio_content: WAV_BASE64 }))
			.mockResolvedValueOnce(jsonResponse({ audio_content: "SUQzBA==" }));
		vi.stubGlobal("fetch", fetchMock);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const res = await synthesizeTts({
			text: "디코드 실패",
			provider: "nextain",
			naiaKey: "gw-kiosk",
			gatewayUrl: "https://api.nextain.io",
		});
		expect(decode).toHaveBeenCalledTimes(1);
		expect(res.audioBase64).toBe("SUQzBA==");
		expect(JSON.parse(fetchMock.mock.calls[1][1].body as string).voice).toBe(
			"ko-KR-Neural2-A",
		);
	});

	it("kiosk surfaces the fallback error when both voices fail and does not retry aborts", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ detail: "x" }, false, 502))
			.mockResolvedValueOnce(jsonResponse({ detail: "y" }, false, 503));
		vi.stubGlobal("fetch", fetchMock);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		await expect(
			synthesizeTts({
				text: "둘 다 실패",
				provider: "nextain",
				naiaKey: "gw-kiosk",
				gatewayUrl: "https://api.nextain.io",
			}),
		).rejects.toThrow(/503/);
		expect(fetchMock).toHaveBeenCalledTimes(2);

		const abortMock = vi
			.fn()
			.mockRejectedValue(new DOMException("aborted", "AbortError"));
		vi.stubGlobal("fetch", abortMock);
		await expect(
			synthesizeTts({
				text: "중단",
				provider: "nextain",
				naiaKey: "gw-kiosk",
				gatewayUrl: "https://api.nextain.io",
			}),
		).rejects.toThrow(/aborted/);
		expect(abortMock).toHaveBeenCalledTimes(1);
	});
});

describe("synthesizeTts — retired third-party cloud (#603)", () => {
	it.each(["google", "openai", "elevenlabs"] as const)(
		"rejects removed provider %s",
		async (provider) => {
			await expect(synthesizeTts({ text: "x", provider })).rejects.toThrow(
				/지원하지 않는 TTS provider/,
			);
		},
	);
});

describe("synthesizeTts — vllm", () => {
	it("POSTs to the local OpenAI-compatible endpoint", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(bytesResponse(new Uint8Array([9])));
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "hi",
			provider: "vllm",
			vllmHost: "http://localhost:8001/",
		});
		expect(fetchMock.mock.calls[0][0]).toBe(
			"http://localhost:8001/v1/audio/speech",
		);
	});

	it("throws without a host", async () => {
		await expect(
			synthesizeTts({ text: "x", provider: "vllm" }),
		).rejects.toThrow(/vLLM/);
	});
});

describe("synthesizeTts — naia-local-voice (/v1/audio/speech Runtime contract)", () => {
	beforeEach(() => {
		localVoiceFacadeUrlFromReady(
			JSON.stringify({
				service: "voxcpm2-tensorrt",
				capabilities: ["tts"],
				port: 8910,
				local_access_token: "c".repeat(64),
			}),
		);
	});
	// The private Runtime returns audio/wav (RIFF) bytes directly.
	const WAV_BYTES = new Uint8Array([
		0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
	]); // "RIFF....WAVE" 헤더 선두
	const wavResponse = () => ({
		ok: true,
		status: 200,
		arrayBuffer: async () => WAV_BYTES.buffer.slice(0),
		json: async () => ({}),
		text: async () => "",
	});

	it("uses the standard facade endpoint and required OpenAI-compatible fields", async () => {
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "hello",
			voice: "ref_ko_485.wav",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
		});
		expect(fetchMock.mock.calls[0][0]).toBe(
			"http://localhost:8910/v1/audio/speech",
		);
		expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject(
			{
				model: "voxcpm2",
				input: "hello",
				voice: "ref_ko_485.wav",
				response_format: "wav",
			},
		);
	});

	it("POSTs to the voice-only Runtime surface and passes the WAV through", async () => {
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);
		const res = await synthesizeTts({
			text: "안녕",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910/",
		});
		expect(fetchMock.mock.calls[0][0]).toBe(
			"http://localhost:8910/v1/audio/speech",
		);
		const init = fetchMock.mock.calls[0][1];
		const body = JSON.parse(init.body as string);
		expect(init.headers).toEqual({
			Authorization: `Bearer ${"c".repeat(64)}`,
			"Content-Type": "application/json",
		});
		expect(body).toMatchObject({
			model: "voxcpm2",
			input: "안녕",
			voice: "default",
			response_format: "wav",
		});
		// WAV bytes 무변환 패스스루 (AudioQueue/ttsAudioToWav 가 RIFF 네이티브 감지)
		const out = Uint8Array.from(atob(res.audioBase64), (c) => c.charCodeAt(0));
		expect(String.fromCharCode(...out.subarray(0, 4))).toBe("RIFF");
		expect(String.fromCharCode(...out.subarray(8, 12))).toBe("WAVE");
		expect(out.length).toBe(WAV_BYTES.length);
	});

	it("voice 미지정 시 naia-default (Runtime이 승인 ref로 해석)", async () => {
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "x",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
		});
		const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
		expect(body).toMatchObject({
			input: "x",
			voice: "default",
		});
	});

	it("UI placeholder voice='default' 도 안정적인 기본 음색으로 정규화", async () => {
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "x",
			provider: "naia-local-voice",
			voice: "default", // SettingsTab 이 naia-local-voice 에 넣는 placeholder
			vllmTtsHost: "http://localhost:8910",
		});
		const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
		expect(body).toMatchObject({
			input: "x",
			voice: "default",
		});
	});

	it("실제 음색 id 는 그대로 전달 (정규화는 placeholder/빈값만)", async () => {
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "x",
			provider: "naia-local-voice",
			voice: "my-cloned-voice",
			vllmTtsHost: "http://localhost:8910",
		});
		const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
		expect(body).toMatchObject({
			input: "x",
			voice: "my-cloned-voice",
		});
	});

	it("retries the stable default once when a saved local voice left the palette", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				jsonResponse({ error: "unknown_voice" }, false, 400),
			)
			.mockResolvedValueOnce(wavResponse());
		vi.stubGlobal("fetch", fetchMock);

		const result = await synthesizeTts({
			text: "안녕",
			provider: "naia-local-voice",
			voice: "removed-preset.wav",
			vllmTtsHost: "http://localhost:8910",
		});

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).voice).toBe(
			"removed-preset.wav",
		);
		expect(JSON.parse(fetchMock.mock.calls[1][1].body as string).voice).toBe(
			"default",
		);
		expect(result.audioBase64).toBeTruthy();
	});

	it("does not retry a non-voice validation error", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(jsonResponse({ error: "invalid_text" }, false, 400));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			synthesizeTts({
				text: "x",
				provider: "naia-local-voice",
				voice: "removed-preset.wav",
				vllmTtsHost: "http://localhost:8910",
			}),
		).rejects.toThrow(/invalid_text/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("refreshes a stale loopback token once after 401 and retries synthesis", async () => {
		vi.stubGlobal("window", { dispatchEvent: vi.fn() });
		const refreshedReady = JSON.stringify({
			service: "voxcpm2-tensorrt",
			capabilities: ["tts"],
			port: 8910,
			local_access_token: "d".repeat(64),
		});
		mockInvoke.mockImplementation((command: string) =>
			Promise.resolve(command === "start_voxcpm2" ? refreshedReady : undefined),
		);
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				jsonResponse({ error: "local_access_denied" }, false, 401),
			)
			.mockResolvedValueOnce(wavResponse());
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			synthesizeTts({
				text: "authenticated retry",
				provider: "naia-local-voice",
				vllmTtsHost: "http://localhost:8910",
			}),
		).resolves.toMatchObject({ audioBase64: expect.any(String) });
		expect(mockInvoke).toHaveBeenCalledWith("start_voxcpm2", {
			expectedLoaderProfile: "windows_trt_6g",
			// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
			gpuIndex: null,
		});
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
			`Bearer ${"c".repeat(64)}`,
		);
		expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(
			`Bearer ${"d".repeat(64)}`,
		);
	});

	it("does not retry when the stable default itself is unknown", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(jsonResponse({ error: "unknown_voice" }, false, 400));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			synthesizeTts({
				text: "x",
				provider: "naia-local-voice",
				voice: "default",
				vllmTtsHost: "http://localhost:8910",
			}),
		).rejects.toThrow(/unknown_voice/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("waits for a cancelled VoxCPM2 job to release the facade busy guard", async () => {
		vi.useFakeTimers();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(busyResponse("0.25"))
			.mockResolvedValueOnce(busyResponse("0.5"))
			.mockResolvedValueOnce(wavResponse());
		vi.stubGlobal("fetch", fetchMock);

		const synthesis = synthesizeTts({
			text: "new turn after barge-in",
			provider: "naia-local-voice",
		});
		await vi.advanceTimersByTimeAsync(750);

		await expect(synthesis).resolves.toEqual({
			audioBase64: expect.any(String),
		});
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("stops a local busy retry immediately when the user interrupts", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn().mockResolvedValue(busyResponse("1"));
		vi.stubGlobal("fetch", fetchMock);
		const abort = new AbortController();
		const synthesis = synthesizeTts({
			text: "cancel retry",
			provider: "naia-local-voice",
			signal: abort.signal,
		});
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		abort.abort();

		await expect(synthesis).rejects.toMatchObject({ name: "AbortError" });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("restores a persisted uploaded voice before ordinary local synthesis", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				jsonResponse({ ok: true, source: "upload" }, true, 200),
			)
			.mockResolvedValueOnce(wavResponse());
		vi.stubGlobal("fetch", fetchMock);

		// The app's OWN loopback engine (canonical 127.0.0.1 host) accepts the
		// raw uploaded-clip install.
		await synthesizeTts({
			text: "uploaded voice",
			provider: "naia-local-voice",
			voice: "naia-current",
			localRefAudioBase64: "UklGRiQAAABXQVZF",
			vllmTtsHost: "http://127.0.0.1:8910",
		});

		expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
			"http://127.0.0.1:8910/voice",
			"http://127.0.0.1:8910/v1/audio/speech",
		]);
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "PUT" });
		const body = JSON.parse(fetchMock.mock.calls[1][1].body as string);
		expect(body.voice).toBe("current");
	});

	it("custom host: never PUT-injects the uploaded clip; falls back to the server default", async () => {
		// Raw voice injection is a LOCAL-only contract — a remote host (cascade)
		// rejects it (400), and the outbound design is a fingerprint API. The
		// synthesis must go straight to /v1/audio/speech with the DEFAULT voice.
		const fetchMock = vi.fn().mockResolvedValueOnce(wavResponse());
		vi.stubGlobal("fetch", fetchMock);

		await synthesizeTts({
			text: "uploaded voice on remote",
			provider: "naia-local-voice",
			voice: "naia-current",
			localRefAudioBase64: "UklGRiQAAABXQVZF",
			vllmTtsHost: "https://cascade.example",
		});

		expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
			"https://cascade.example/v1/audio/speech",
		]);
		const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
		expect(body.voice).toBe("default");
	});

	it("waits for the local GPU worker when the facade starts first", async () => {
		vi.useFakeTimers();
		const starting = jsonResponse(
			{
				error: "synthesis_failed",
				detail: "<urlopen error [WinError 10061] No connection could be made>",
			},
			false,
			502,
		);
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(starting)
			.mockResolvedValueOnce(starting)
			.mockResolvedValueOnce(wavResponse());
		vi.stubGlobal("fetch", fetchMock);

		const synthesis = synthesizeTts({
			text: "first reply while VoxCPM2 loads",
			provider: "naia-local-voice",
		});
		await vi.advanceTimersByTimeAsync(2_500);

		await expect(synthesis).resolves.toEqual({
			audioBase64: expect.any(String),
		});
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("does not retry an ambiguous facade failure", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				jsonResponse(
					{ error: "synthesis_failed", detail: "CUDA out of memory" },
					false,
					502,
				),
			);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			synthesizeTts({
				text: "do not duplicate an accepted POST",
				provider: "naia-local-voice",
			}),
		).rejects.toThrow(/502/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("uses vllmTtsHost, never the LLM vllmHost", async () => {
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "x",
			provider: "naia-local-voice",
			vllmHost: "http://localhost:8000", // LLM — 무시
			vllmTtsHost: "http://localhost:8910",
		});
		expect(fetchMock.mock.calls[0][0]).toBe(
			"http://localhost:8910/v1/audio/speech",
		);
	});

	it("defaults to :8910 facade when no voice host (never the LLM vllmHost)", async () => {
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "x",
			provider: "naia-local-voice",
			vllmHost: "http://localhost:9000", // LLM — 폴백 안 함
		});
		expect(fetchMock.mock.calls[0][0]).toBe(
			"http://127.0.0.1:8910/v1/audio/speech",
		);
	});

	it("throws on service error (5xx)", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(jsonResponse({ error: "OOM" }, false, 500)),
		);
		await expect(
			synthesizeTts({ text: "x", provider: "naia-local-voice" }),
		).rejects.toThrow(/호스트 음성 합성 실패/);
	});

	it("#688: a local request with no response within LOCAL_VOICE_REQUEST_TIMEOUT_MS fails with LocalVoiceTimeoutError and is not retried", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					reject(new DOMException("The user aborted a request.", "AbortError"));
				});
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const promise = synthesizeTts({
			text: "timeout test",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
		});

		let caughtErr: unknown = null;
		promise.catch((err) => {
			caughtErr = err;
		});

		await vi.advanceTimersByTimeAsync(LOCAL_VOICE_REQUEST_TIMEOUT_MS);

		await expect(promise).rejects.toBeInstanceOf(LocalVoiceTimeoutError);
		expect(caughtErr).toBeInstanceOf(LocalVoiceTimeoutError);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("S5: in kiosk demo mode, BC250 synthesis times out after 8 seconds (KIOSK_DEMO_VOICE_TIMEOUT_MS) and does not retry", async () => {
		vi.useFakeTimers();
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					reject(new DOMException("The user aborted a request.", "AbortError"));
				});
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const promise = synthesizeTts({
			text: "게스트님, 안녕하세요.",
			voice: "naia-default",
			provider: "naia-local-voice",
			vllmTtsHost: "https://bc250-0-voice.nextain.io",
		});

		let settled = false;
		promise.catch(() => {
			settled = true;
		});

		await vi.advanceTimersByTimeAsync(KIOSK_DEMO_VOICE_TIMEOUT_MS - 1);
		expect(settled).toBe(false);

		await vi.advanceTimersByTimeAsync(1);
		await expect(promise).rejects.toThrow(/8s/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("#688: caller abort still rejects as abort, not timeout", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					reject(new DOMException("The user aborted a request.", "AbortError"));
				});
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const abort = new AbortController();
		const promise = synthesizeTts({
			text: "abort test",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
			signal: abort.signal,
		});

		vi.advanceTimersByTime(1_000);
		abort.abort();

		await expect(promise).rejects.toMatchObject({ name: "AbortError" });
		await expect(promise).rejects.not.toBeInstanceOf(LocalVoiceTimeoutError);
	});

	it("#688: busy budget exhausted surfaces as a failure", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn().mockResolvedValue(busyResponse("0.5"));
		vi.stubGlobal("fetch", fetchMock);

		const promise = synthesizeTts({
			text: "busy exhaustion test",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
		});

		const assertion = expect(promise).rejects.toThrow(/\(429\)/);
		await vi.runAllTimersAsync();
		await assertion;
	});

	it("#688: an OK response does not dispatch preparing=false when nothing announced preparing", async () => {
		const dispatchSpy = vi.fn();
		vi.stubGlobal("window", { dispatchEvent: dispatchSpy });
		const fetchMock = vi.fn().mockResolvedValue(wavResponse());
		vi.stubGlobal("fetch", fetchMock);

		await synthesizeTts({
			text: "clean ok",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const preparingCalls = dispatchSpy.mock.calls.filter(
			(call: unknown[]) =>
				(call[0] as Event | undefined)?.type === "naia:voice-model-preparing",
		);
		expect(preparingCalls).toHaveLength(0);
	});

	it("#688: caller abort after the response arrives still aborts the request signal", async () => {
		let capturedSignal: AbortSignal | undefined;
		const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
			capturedSignal = init?.signal as AbortSignal;
			return Promise.resolve(wavResponse());
		});
		vi.stubGlobal("fetch", fetchMock);

		const abort = new AbortController();
		await synthesizeTts({
			text: "abort after response",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
			signal: abort.signal,
		});

		expect(capturedSignal).toBeDefined();
		expect(capturedSignal!.aborted).toBe(false);

		abort.abort();
		expect(capturedSignal!.aborted).toBe(true);
	});

	it("#688: request timeout timer does not fire after success", async () => {
		vi.useFakeTimers();
		try {
			let capturedSignal: AbortSignal | undefined;
			const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
				capturedSignal = init?.signal as AbortSignal;
				return Promise.resolve(wavResponse());
			});
			vi.stubGlobal("fetch", fetchMock);

			await synthesizeTts({
				text: "timer cleared on success",
				provider: "naia-local-voice",
				vllmTtsHost: "http://localhost:8910",
			});

			expect(capturedSignal).toBeDefined();
			expect(capturedSignal!.aborted).toBe(false);

			await vi.advanceTimersByTimeAsync(LOCAL_VOICE_REQUEST_TIMEOUT_MS);
			expect(capturedSignal!.aborted).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("synthesizeTts — edge (bgm sidecar)", () => {
	it("fetches the sidecar /edge-tts with a resolved edge voice", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(bytesResponse(new Uint8Array([1, 2, 3])));
		vi.stubGlobal("fetch", fetchMock);
		const res = await synthesizeTts({
			text: "안녕",
			voice: "ko-KR-Neural2-A", // a Google voice → resolved to an edge voice
			provider: "edge",
		});
		expect(atob(res.audioBase64)).toBe(String.fromCharCode(1, 2, 3));
		const url = String(fetchMock.mock.calls[0][0]);
		expect(url).toContain("http://127.0.0.1:18791/edge-tts");
		expect(url).toContain("voice=ko-KR-SunHiNeural"); // Neural2-A → edge default
	});

	it("surfaces a sidecar error (e.g. not running)", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 503,
				text: async () => "",
			} as unknown as Response),
		);
		await expect(
			synthesizeTts({ text: "x", provider: "edge" }),
		).rejects.toThrow(/사이드카/);
	});
});

describe("warmLocalVoice — apply-time cold-cost prepayment", () => {
	// Own loopback engine host (DEFAULT_LOCAL_VOICE_HOST).
	const BASE = "http://127.0.0.1:8910";

	// This suite runs in the node environment (no jsdom) — stub the Web Storage
	// surface localVoiceAuthHeaders reads the per-launch bearer from.
	const seedToken = () =>
		localVoiceFacadeUrlFromReady(
			JSON.stringify({
				service: "voxcpm2-tensorrt",
				capabilities: ["tts"],
				port: 8910,
				local_access_token: "e".repeat(64),
			}),
		);

	afterEach(() => {
		clearLocalVoiceAccessToken();
	});

	it("engine not running → skips silently (no speech POST, no spawn)", async () => {
		const fetchMock = vi.fn().mockRejectedValue(new TypeError("refused"));
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			warmLocalVoice({ voice: "cc0-ko-female-02.wav" }),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(1); // health probe only
		expect(String(fetchMock.mock.calls[0][0])).toBe(`${BASE}/health`);
	});

	it("engine ready → one authenticated speech POST for the applied voice", async () => {
		seedToken();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ ok: true })) // /health
			.mockResolvedValueOnce(bytesResponse(new Uint8Array([1]))); // /v1/audio/speech
		vi.stubGlobal("fetch", fetchMock);
		await warmLocalVoice({ voice: "cc0-ko-female-02.wav" });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const [url, init] = fetchMock.mock.calls[1];
		expect(String(url)).toBe(`${BASE}/v1/audio/speech`);
		expect(init.headers.Authorization).toBe(`Bearer ${"e".repeat(64)}`);
		const body = JSON.parse(init.body as string);
		expect(body.voice).toBe("cc0-ko-female-02.wav");
		// Medium-length warm text — very short inputs trigger runaway generation.
		expect(body.input.length).toBeGreaterThan(10);
	});

	it("uploaded voice → installs the clip (PUT /voice) BEFORE warming 'current'", async () => {
		seedToken();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ ok: true })) // /health
			.mockResolvedValueOnce(jsonResponse({ ok: true })) // PUT /voice
			.mockResolvedValueOnce(bytesResponse(new Uint8Array([1]))); // speech
		vi.stubGlobal("fetch", fetchMock);
		await warmLocalVoice({ voice: "current", localRefAudioBase64: "QUJD" });
		expect(String(fetchMock.mock.calls[1][0])).toBe(`${BASE}/voice`);
		expect(fetchMock.mock.calls[1][1].method).toBe("PUT");
		expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
			audio_base64: "QUJD",
		});
		const speechBody = JSON.parse(fetchMock.mock.calls[2][1].body as string);
		expect(speechBody.voice).toBe("current");
	});

	it("speech failure (non-busy, e.g. 500) → resolves without throwing", async () => {
		// (429 busy is RETRIED — the startup prime holds the single slot exactly
		// when a warm matters most; that path is covered by the real-engine e2e.)
		seedToken();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ ok: true })) // /health
			.mockResolvedValueOnce(jsonResponse({ error: "boom" }, false, 500));
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			warmLocalVoice({ voice: "cc0-ko-male-01.wav" }),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(2); // non-429 → no retry loop
	});
});

describe("synthesizeTts — unsupported", () => {
	it("rejects an unknown provider", async () => {
		await expect(
			// @ts-expect-error — intentional invalid provider
			synthesizeTts({ text: "x", provider: "bogus" }),
		).rejects.toThrow(/지원하지 않는/);
	});
});

describe("synthesizeTts — naia-local-voice streaming PCM contract", () => {
	beforeEach(() => {
		localVoiceFacadeUrlFromReady(
			JSON.stringify({
				service: "voxcpm2-tensorrt",
				capabilities: ["tts"],
				port: 8910,
				local_access_token: "c".repeat(64),
			}),
		);
	});

	/** A host that answers `audio/pcm` in chunks, as the realtime demo does. */
	function pcmStreamResponse(
		chunks: Uint8Array[],
		contentType = "audio/pcm;rate=24000;channels=1;format=s16le",
	) {
		let index = 0;
		return {
			ok: true,
			status: 200,
			headers: new Headers({ "content-type": contentType }),
			json: async () => ({}),
			text: async () => "",
			arrayBuffer: async () => new ArrayBuffer(0),
			body: {
				getReader: () => ({
					read: async () =>
						index < chunks.length
							? { value: chunks[index++], done: false }
							: { value: undefined, done: true },
				}),
			},
		} as unknown as Response;
	}

	const decode = (b64: string) =>
		Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

	it("asks the host to stream pcm16 instead of a whole WAV", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(pcmStreamResponse([new Uint8Array([1, 2])]));
		vi.stubGlobal("fetch", fetchMock);
		await synthesizeTts({
			text: "hello",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
			streamPcm: true,
		});
		expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject(
			{
				response_format: "pcm16",
				stream: true,
			},
		);
	});

	it("keeps the whole-WAV request shape when streaming is not requested", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			arrayBuffer: async () =>
				Uint8Array.from([0x52, 0x49, 0x46, 0x46]).buffer.slice(0),
			json: async () => ({}),
			text: async () => "",
		});
		vi.stubGlobal("fetch", fetchMock);
		const res = await synthesizeTts({
			text: "hello",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
		});
		expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject(
			{
				response_format: "wav",
				stream: false,
			},
		);
		expect(decode(res.audioBase64).subarray(0, 4)).toEqual(
			Uint8Array.from([0x52, 0x49, 0x46, 0x46]),
		);
	});

	it("delivers PCM16 samples across an odd byte boundary and assembles the WAV", async () => {
		const received: { samples: number[]; rate: number }[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				pcmStreamResponse([
					new Uint8Array([0x01, 0x02, 0x03]), // one sample + half of the next
					new Uint8Array([0x04, 0x05, 0x06, 0x07]), // completes it, leaves a half
				]),
			),
		);
		const res = await synthesizeTts({
			text: "안녕",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
			streamPcm: true,
			onPcmChunk: (chunk, rate) =>
				received.push({ samples: Array.from(chunk), rate }),
		});
		// The dangling byte is carried into the next chunk, never mis-decoded.
		expect(received).toEqual([
			{ samples: [0x0201], rate: 24_000 },
			{ samples: [0x0403, 0x0605], rate: 24_000 },
		]);

		const wav = decode(res.audioBase64);
		const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
		expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
		expect(String.fromCharCode(...wav.subarray(8, 12))).toBe("WAVE");
		expect(view.getUint16(22, true)).toBe(1); // mono
		expect(view.getUint32(24, true)).toBe(24_000);
		expect(view.getUint16(34, true)).toBe(16);
		expect(String.fromCharCode(...wav.subarray(36, 40))).toBe("data");
		expect(view.getUint32(40, true)).toBe(6); // three samples survived
		expect(wav.byteLength).toBe(44 + 6);
		expect([
			view.getInt16(44, true),
			view.getInt16(46, true),
			view.getInt16(48, true),
		]).toEqual([0x0201, 0x0403, 0x0605]);
	});

	it("falls back to the whole-WAV path when the host ignores streaming", async () => {
		const onPcmChunk = vi.fn();
		const WAV = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				headers: new Headers({ "content-type": "audio/wav" }),
				json: async () => ({}),
				text: async () => "",
				arrayBuffer: async () => WAV.buffer.slice(0),
			}),
		);
		const res = await synthesizeTts({
			text: "hello",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
			streamPcm: true,
			onPcmChunk,
		});
		expect(onPcmChunk).not.toHaveBeenCalled();
		expect(decode(res.audioBase64)).toEqual(WAV);
	});
});

describe("synthesizeTts — zeroShotPreset provider boundary & cloud fallback metadata", () => {
	const ZERO_SHOT_PRESET = {
		tts_mode: "zero_shot_clone" as const,
		hasEmbeddedVoiceRef: true,
		voice_ref_path: "audio/voice-ref.wav",
		ref_sha256: "a".repeat(64),
		fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
		referenceAudioBase64: btoa("RIFFtest"),
		localVoxCpm2BaseUrl: "http://127.0.0.1:22620",
	};

	it("does NOT bypass naia-local-voice or fall back to cloud gateway when zeroShotPreset is set", async () => {
		localVoiceFacadeUrlFromReady(
			JSON.stringify({
				service: "voxcpm2-tensorrt",
				capabilities: ["tts"],
				port: 8910,
				local_access_token: "d".repeat(64),
			}),
		);
		const WAV = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x01, 0x02]);
		const calledUrls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.includes(":8910")) {
				return {
					ok: true,
					status: 200,
					headers: new Headers({ "content-type": "audio/wav" }),
					arrayBuffer: async () => WAV.buffer.slice(0),
					json: async () => ({}),
					text: async () => "",
				} as unknown as Response;
			}
			throw new Error(`Unexpected fetch to ${url}`);
		});
		vi.stubGlobal("fetch", fetchMock);

		const res = await synthesizeTts({
			text: "로컬 전용 테스트",
			provider: "naia-local-voice",
			vllmTtsHost: "http://localhost:8910",
			gatewayUrl: "https://gw.example",
			naiaKey: "nk-secret",
			zeroShotPreset: {
				...ZERO_SHOT_PRESET,
				fetchImpl: fetchMock as unknown as typeof fetch,
			},
		});

		expect(res.audioBase64).toBe(btoa("RIFF\x01\x02"));
		expect(calledUrls).toEqual(["http://localhost:8910/v1/audio/speech"]);
		expect(calledUrls.some((u) => u.includes("gw.example"))).toBe(false);
		expect(calledUrls.some((u) => u.includes(":22620"))).toBe(false);
	});

	it("does NOT bypass vllm or fall back to cloud gateway when zeroShotPreset is set", async () => {
		const AUDIO = Uint8Array.from([0x49, 0x44, 0x33, 0x03]);
		const calledUrls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.includes(":8000")) {
				return {
					ok: true,
					status: 200,
					headers: new Headers({ "content-type": "audio/mpeg" }),
					arrayBuffer: async () => AUDIO.buffer.slice(0),
					json: async () => ({}),
					text: async () => "",
				} as unknown as Response;
			}
			throw new Error(`Unexpected fetch to ${url}`);
		});
		vi.stubGlobal("fetch", fetchMock);

		const res = await synthesizeTts({
			text: "vLLM 로컬 테스트",
			provider: "vllm",
			vllmHost: "http://127.0.0.1:8000",
			gatewayUrl: "https://gw.example",
			naiaKey: "nk-secret",
			zeroShotPreset: {
				...ZERO_SHOT_PRESET,
				fetchImpl: fetchMock as unknown as typeof fetch,
			},
		});

		expect(res.audioBase64).toBe(btoa("ID3\x03"));
		expect(calledUrls).toEqual(["http://127.0.0.1:8000/v1/audio/speech"]);
		expect(calledUrls.some((u) => u.includes("gw.example"))).toBe(false);
		expect(calledUrls.some((u) => u.includes(":22620"))).toBe(false);
	});

	it("preserves visemes, speechPlan, and costUsd when nextain zeroShotPreset falls back to cloud", async () => {
		const visemes = [
			{ viseme_id: 1, audio_offset_us: 10_000, unit: "us" },
			{ viseme_id: 6, audio_offset_us: 120_000, unit: "us" },
		];
		const speechPlan = {
			version: 1,
			durationMs: 420,
			visemes: [],
		};
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes(":22620/health")) {
				throw new Error("ECONNREFUSED");
			}
			if (url === "https://gw.example/v1/audio/speech") {
				return {
					ok: true,
					status: 200,
					headers: new Headers({
						"content-type": "application/json",
					}),
					json: async () => ({
						audio_content: "QUJD",
						cost_usd: 0.0125,
						visemes,
						speech_plan: speechPlan,
					}),
					text: async () => "",
					arrayBuffer: async () => new ArrayBuffer(0),
				} as unknown as Response;
			}
			throw new Error(`Unexpected fetch to ${url}`);
		});
		vi.stubGlobal("fetch", fetchMock);

		const res = await synthesizeTts({
			text: "클라우드 폴백 메타 보존",
			provider: "nextain",
			gatewayUrl: "https://gw.example",
			naiaKey: "nk-test",
			includeVisemes: true,
			zeroShotPreset: {
				...ZERO_SHOT_PRESET,
				fetchImpl: fetchMock as unknown as typeof fetch,
			},
		});

		expect(res.audioBase64).toBe("QUJD");
		expect(res.costUsd).toBe(0.0125);
		expect(res.visemes).toEqual(visemes);
		expect(res.speechPlan).toEqual(speechPlan);
	});

	it("rejects unknown providers even when zeroShotPreset is set instead of falling back to nextain", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			synthesizeTts({
				text: "미지원 provider 테스트",
				provider: "unknown-provider" as unknown as "nextain",
				gatewayUrl: "https://gw.example",
				naiaKey: "nk-test",
				zeroShotPreset: {
					...ZERO_SHOT_PRESET,
					fetchImpl: fetchMock as unknown as typeof fetch,
				},
			}),
		).rejects.toThrow("지원하지 않는 TTS provider");
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
