import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildObsBroadcastCue,
	pairRadioBridge,
	RadioBridgeUnavailableError,
	streamRadioDjTurn,
} from "../src/radio-dj.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

describe("Radio DJ bridge connector (pair, local-openai SSE, abort, unavailable, OBS cue)", () => {
	let stateDir: string;
	let handle: BridgeServerHandle | null = null;
	let mockOpenAi: http.Server | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-radio-dj-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		if (mockOpenAi) {
			const srv = mockOpenAi;
			mockOpenAi = null;
			await new Promise<void>((resolve) => srv.close(() => resolve()));
		}
		await fs.rm(stateDir, { recursive: true, force: true });
	});

	it("builds sanitized OBS broadcast cue JSON for opening, talk, and music scenes", () => {
		const cue = buildObsBroadcastCue({
			speaker: "DJ <b>Naia</b>\u0000",
			text: "Hello <script>alert(1)</script> & \"welcome\"\n\t\u0007to Naia Radio!",
			scene: "opening",
			model: "inkling2-mini-naia-ft\u001b",
			elapsedMs: 274.8,
		});

		expect(cue.scene).toBe("opening");
		expect(cue.speaker).toBe("DJ &lt;b&gt;Naia&lt;/b&gt;");
		expect(cue.text).not.toContain("<script>");
		expect(cue.text).not.toContain("\u0007");
		expect(cue.text).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(cue.text).toContain("&amp; &quot;welcome&quot;");
		expect(cue.model).toBe("inkling2-mini-naia-ft");
		expect(cue.elapsedMs).toBe(275);
		expect(() => JSON.stringify(cue)).not.toThrow();

		const talkCue = buildObsBroadcastCue({
			speaker: "DJ Naia",
			text: "Next track coming up",
			scene: "talk",
			model: "inkling2-mini-naia-ft",
			elapsedMs: 120,
		});
		expect(talkCue.scene).toBe("talk");

		const musicCue = buildObsBroadcastCue({
			speaker: "DJ Naia",
			text: "Now playing",
			scene: "music",
			model: "inkling2-mini-naia-ft",
			elapsedMs: 0,
		});
		expect(musicCue.scene).toBe("music");

		expect(() =>
			buildObsBroadcastCue({
				speaker: "DJ Naia",
				text: "bad scene",
				// @ts-expect-error testing runtime scene validation
				scene: "invalid-scene",
				model: "inkling2-mini-naia-ft",
				elapsedMs: 10,
			}),
		).toThrow();
	});

	it("E2E: pairs with real naia-bridge, streams inkling2-mini-naia-ft SSE, aborts via /v1/chat/abort, and throws RadioBridgeUnavailableError after shutdown", async () => {
		let receivedModel = "";
		let receivedSystemPrompt = "";
		let receivedUserPrompt = "";
		let upstreamClosedOnAbort = false;

		mockOpenAi = http.createServer((req, res) => {
			if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
				res.writeHead(404);
				res.end();
				return;
			}
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
					model?: string;
					messages?: Array<{ role: string; content: string }>;
				};
				receivedModel = body.model ?? "";
				receivedSystemPrompt = body.messages?.find((m) => m.role === "system")?.content ?? "";
				receivedUserPrompt = body.messages?.find((m) => m.role === "user")?.content ?? "";

				res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });

				if (receivedUserPrompt.includes("SLOW_STREAM")) {
					res.write(
						`data: ${JSON.stringify({ choices: [{ delta: { content: "Part 1 " } }] })}\n\n`,
					);
					const timer = setInterval(() => {
						if (!res.writableEnded && !res.destroyed) {
							res.write(
								`data: ${JSON.stringify({ choices: [{ delta: { content: "tick " } }] })}\n\n`,
							);
						}
					}, 100);
					req.on("close", () => {
						upstreamClosedOnAbort = true;
						clearInterval(timer);
					});
					return;
				}

				res.write(
					`data: ${JSON.stringify({ choices: [{ delta: { content: "안녕하세요, " } }] })}\n\n`,
				);
				res.write(
					`data: ${JSON.stringify({ choices: [{ delta: { content: "나이아 라디오입니다!" } }] })}\n\n`,
				);
				res.write("data: [DONE]\n\n");
				res.end();
			});
		});

		await new Promise<void>((resolve) => mockOpenAi!.listen(0, "127.0.0.1", resolve));
		const openAiAddr = mockOpenAi.address();
		const openAiPort = typeof openAiAddr === "object" && openAiAddr ? openAiAddr.port : 0;
		const openAiEndpoint = `http://127.0.0.1:${openAiPort}`;

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			extraAllowedOrigins: ["http://localhost:5173"],
		});
		const bridgeUrl = `http://127.0.0.1:${handle.port}`;
		const origin = "http://localhost:5173";

		// 1) Pair with real naia-bridge
		const paired = await pairRadioBridge({
			bridgeUrl,
			code: handle.pairingCode,
			origin,
		});
		expect(paired.token).toBeTruthy();

		// 2) Stream inkling2-mini-naia-ft turn
		const deltas: string[] = [];
		const turn = await streamRadioDjTurn({
			bridgeUrl,
			token: paired.token,
			origin,
			endpoint: openAiEndpoint,
			model: "inkling2-mini-naia-ft",
			personaSystemPrompt: "You are DJ Naia.",
			userPrompt: "오프닝 멘트 해줘",
			requestId: "radio-turn-1",
			onDelta: (delta) => deltas.push(delta),
		});

		expect(turn.aborted).toBe(false);
		expect(turn.requestId).toBe("radio-turn-1");
		expect(deltas).toEqual(["안녕하세요, ", "나이아 라디오입니다!"]);
		expect(turn.text).toBe("안녕하세요, 나이아 라디오입니다!");
		expect(receivedModel).toBe("inkling2-mini-naia-ft");
		expect(receivedSystemPrompt).toBe("You are DJ Naia.");
		expect(receivedUserPrompt).toBe("오프닝 멘트 해줘");

		// 3) Abort mid-stream via AbortSignal -> POST /v1/chat/abort
		const ac = new AbortController();
		const abortDeltas: string[] = [];
		const abortTurn = await streamRadioDjTurn({
			bridgeUrl,
			token: paired.token,
			origin,
			endpoint: openAiEndpoint,
			model: "inkling2-mini-naia-ft",
			personaSystemPrompt: "You are DJ Naia.",
			userPrompt: "SLOW_STREAM please",
			requestId: "radio-turn-abort-1",
			signal: ac.signal,
			onDelta: (delta) => {
				abortDeltas.push(delta);
				if (!ac.signal.aborted) {
					ac.abort("dj_skip");
				}
			},
		});

		expect(abortTurn.aborted).toBe(true);
		expect(abortDeltas.length).toBeGreaterThanOrEqual(1);
		// Give upstream a brief tick to observe connection close
		for (let i = 0; i < 20 && !upstreamClosedOnAbort; i++) {
			await new Promise((r) => setTimeout(r, 20));
		}
		expect(upstreamClosedOnAbort).toBe(true);
		expect(handle.executionManager.activeCount()).toBe(0);

		// 4) Shutdown bridge -> must throw explicit RadioBridgeUnavailableError (no cloud fallback)
		await handle.close();
		handle = null;

		await expect(
			streamRadioDjTurn({
				bridgeUrl,
				token: paired.token,
				origin,
				endpoint: openAiEndpoint,
				model: "inkling2-mini-naia-ft",
				personaSystemPrompt: "You are DJ Naia.",
				userPrompt: "브릿지 종료 테스트",
				requestId: "radio-turn-down-1",
			}),
		).rejects.toThrow(RadioBridgeUnavailableError);
	});

	it("throws RadioBridgeUnavailableError when SSE returns local_bridge_unavailable error event", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response(
				'event: error\ndata: {"requestId":"req-unavail","code":"local_bridge_unavailable","message":"Local bridge is offline"}\n\n',
				{
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				},
			);

		await expect(
			streamRadioDjTurn({
				bridgeUrl: "http://127.0.0.1:3940",
				token: "tok-test",
				origin: "http://localhost:5173",
				endpoint: "http://127.0.0.1:8000",
				model: "inkling2-mini-naia-ft",
				personaSystemPrompt: "You are DJ Naia.",
				userPrompt: "hello",
				requestId: "req-unavail",
				fetchImpl: fakeFetch,
			}),
		).rejects.toThrow(RadioBridgeUnavailableError);
	});
});
