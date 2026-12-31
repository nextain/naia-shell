import { describe, expect, it, vi } from "vitest";
import { makeOpenAICompatProvider } from "../openai-compat-provider";
import { createStagedTurnAttachmentStore } from "../staged-turn-attachments";
import {
	clearTurnAttachments,
	createAgentBridge,
	resetAgentWorkerAccountSessionForTests,
	stageTurnAttachments,
	type WorkerLike,
} from "../../src/lib/web-runtime/agent-bridge";

function sseTextResponse(text: string) {
	const encoder = new TextEncoder();
	const chunk = encoder.encode(
		`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\n` +
			`data: [DONE]\n\n`,
	);
	let readOnce = false;
	return {
		ok: true,
		status: 200,
		statusText: "OK",
		body: {
			getReader: () => ({
				async read() {
					if (!readOnce) {
						readOnce = true;
						return { done: false, value: chunk };
					}
					return { done: true, value: undefined };
				},
				cancel: async () => {},
			}),
		},
	};
}

describe("staged-turn-attachments + openai-compat-provider", () => {
	it("hydrates staged localRefs (image + video keyframes) and emits OpenAI-compat image_url parts", async () => {
		const store = createStagedTurnAttachmentStore();
		const requestId = "req-mm-1";
		const stagedCount = store.stage(requestId, [
			{
				localRef: "att_img_1_pasted",
				mimeType: "image/png",
				dataBase64: "iVBORw0KGgo=",
				name: "pasted-image.png",
			},
			{
				localRef: "att_vid_2_f1",
				mimeType: "image/jpeg",
				dataBase64: "/9j/4AAQSkZJRg==",
				name: "minho-all.mp4#frame1.jpg",
			},
		]);
		expect(stagedCount).toBe(2);
		expect(store.size()).toBe(1);

		const messages = [
			{
				role: "user" as const,
				content:
					"이거 뭔줄 알아?\n\n[첨부 동영상: minho-all.mp4 (407.1 KB, 2.0초, 640×360) — 대표 프레임 1장]",
				attachments: [
					{
						id: "a1",
						kind: "image" as const,
						mimeType: "image/png" as const,
						sizeBytes: 8,
						localRef: "att_img_1_pasted",
						name: "pasted-image.png",
					},
					{
						id: "v1-f1",
						kind: "image" as const,
						mimeType: "image/jpeg" as const,
						sizeBytes: 10,
						localRef: "att_vid_2_f1",
						name: "minho-all.mp4#frame1.jpg",
					},
				],
			},
		];

		const hydrated = store.hydrateMessages(messages as never, requestId);
		expect(hydrated[0].inlineImages).toHaveLength(2);

		let capturedBody: Record<string, unknown> | null = null;
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "test-key",
			auth: "x-anyllm",
			fetch: async (_url, init) => {
				capturedBody = JSON.parse(init.body) as Record<string, unknown>;
				return sseTextResponse("이 영상은 샘플 테스트입니다.");
			},
		});

		const chunks: unknown[] = [];
		for await (const c of provider.chat(
			{ provider: "nextain", model: "gpt-5.6-luna" },
			hydrated,
			{},
		)) {
			chunks.push(c);
		}

		expect(capturedBody).not.toBeNull();
		const wireMessages = (capturedBody as unknown as {
			messages: Array<{ role: string; content: unknown }>;
		}).messages;
		expect(wireMessages).toHaveLength(1);
		expect(wireMessages[0].role).toBe("user");
		expect(Array.isArray(wireMessages[0].content)).toBe(true);
		const parts = wireMessages[0].content as Array<Record<string, unknown>>;
		expect(parts[0]).toMatchObject({
			type: "text",
		});
		expect(String(parts[0].text)).toContain("minho-all.mp4");
		expect(parts[1]).toEqual({
			type: "image_url",
			image_url: {
				url: "data:image/png;base64,iVBORw0KGgo=",
				detail: "auto",
			},
		});
		expect(parts[2]).toEqual({
			type: "image_url",
			image_url: {
				url: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
				detail: "auto",
			},
		});

		// Evict after turn completion
		store.clear(requestId);
		expect(store.size()).toBe(0);
	});

	it("falls back to activeRequestId when message attachments array was stripped", () => {
		const store = createStagedTurnAttachmentStore();
		store.stage("req-fallback", [
			{
				localRef: "att_img_1",
				mimeType: "image/webp",
				dataBase64: "UklGRg==",
			},
		]);

		const hydrated = store.hydrateMessages(
			[
				{ role: "user", content: "earlier turn" },
				{ role: "assistant", content: "ok" },
				{ role: "user", content: "current turn" },
			],
			"req-fallback",
		);
		expect(hydrated[0].inlineImages).toBeUndefined();
		expect(hydrated[2].inlineImages).toEqual([
			{ mimeType: "image/webp", data: "UklGRg==" },
		]);
	});

	it("enforces TTL expiration and maxTurns FIFO eviction", () => {
		let nowMs = 1_000;
		const store = createStagedTurnAttachmentStore({
			ttlMs: 5_000,
			maxTurns: 2,
			now: () => nowMs,
		});

		store.stage("r1", [{ localRef: "a1", mimeType: "image/png", dataBase64: "AA==" }]);
		store.stage("r2", [{ localRef: "a2", mimeType: "image/png", dataBase64: "BB==" }]);
		store.stage("r3", [{ localRef: "a3", mimeType: "image/png", dataBase64: "CC==" }]);
		expect(store.size()).toBe(2);

		// r1 was evicted by maxTurns FIFO
		const afterFifo = store.hydrateMessages(
			[{ role: "user", content: "hi" }],
			"r1",
		);
		expect(afterFifo[0].inlineImages).toBeUndefined();

		// Advance clock past TTL
		nowMs += 6_000;
		store.pruneExpired();
		expect(store.size()).toBe(0);
	});

	it("agent-bridge queues stageTurnAttachments before worker start and flushes on start", () => {
		resetAgentWorkerAccountSessionForTests();
		const posted: unknown[] = [];
		const fakeWorker: WorkerLike = {
			postMessage: vi.fn((msg: unknown) => {
				posted.push(msg);
			}),
			addEventListener: vi.fn(),
			terminate: vi.fn(),
		};

		// Stage before worker is started
		stageTurnAttachments("req-prestart", [
			{
				localRef: "att_img_1",
				mimeType: "image/png",
				dataBase64: "iVBORw0KGgo=",
				name: "pre.png",
			},
		]);

		const bridge = createAgentBridge({
			createWorker: () => fakeWorker,
			emit: vi.fn(),
		});
		bridge.start({ model: null });

		expect(posted).toContainEqual({
			kind: "stage_turn_attachments",
			requestId: "req-prestart",
			items: [
				{
					localRef: "att_img_1",
					mimeType: "image/png",
					dataBase64: "iVBORw0KGgo=",
					name: "pre.png",
				},
			],
		});

		clearTurnAttachments("req-prestart");
		expect(posted).toContainEqual({
			kind: "clear_turn_attachments",
			requestId: "req-prestart",
		});
		resetAgentWorkerAccountSessionForTests();
	});
});
