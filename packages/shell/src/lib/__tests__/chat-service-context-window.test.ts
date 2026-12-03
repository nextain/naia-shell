import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, listenMock } = vi.hoisted(() => ({
	invokeMock: vi.fn(),
	listenMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: invokeMock,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: listenMock,
}));

import { sendChatMessage } from "../chat-service";

describe("chat-service: nextain provider contextWindow propagation", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		listenMock.mockReset();
		invokeMock.mockResolvedValue(undefined);
		listenMock.mockResolvedValue(() => {});
		if (typeof window !== "undefined") {
			delete (window as { __NAIA_NEW_CORE__?: boolean }).__NAIA_NEW_CORE__;
		}
	});

	it("attaches default contextWindow >= 64_000 for nextain cloud models in new-core path", async () => {
		if (typeof window !== "undefined") {
			(window as { __NAIA_NEW_CORE__?: boolean }).__NAIA_NEW_CORE__ = true;
		}

		await sendChatMessage({
			message: "안녕",
			provider: {
				provider: "nextain",
				model: "gpt-6.1-terra",
				apiKey: "",
			},
			history: [],
			onChunk: () => {},
			requestId: "req-nextain-new-core",
		});

		const chatCall = invokeMock.mock.calls.find(
			([cmd]) => cmd === "send_to_agent_command",
		);
		expect(chatCall).toBeDefined();
		const payload = JSON.parse(
			(chatCall?.[1] as { message: string }).message,
		) as {
			type: string;
			provider: { provider: string; model: string; contextWindow?: number };
		};
		expect(payload.type).toBe("chat_request");
		expect(payload.provider.provider).toBe("nextain");
		expect(payload.provider.model).toBe("gpt-6.1-terra");
		expect(payload.provider.contextWindow).toBeGreaterThanOrEqual(64_000);
	});

	it("preserves explicit provider.contextWindow when caller specifies one", async () => {
		if (typeof window !== "undefined") {
			(window as { __NAIA_NEW_CORE__?: boolean }).__NAIA_NEW_CORE__ = true;
		}

		await sendChatMessage({
			message: "안녕",
			provider: {
				provider: "nextain",
				model: "gpt-6-luna",
				apiKey: "",
				contextWindow: 200_000,
			},
			history: [],
			onChunk: () => {},
			requestId: "req-nextain-explicit",
		});

		const chatCall = invokeMock.mock.calls.find(
			([cmd]) => cmd === "send_to_agent_command",
		);
		expect(chatCall).toBeDefined();
		const payload = JSON.parse(
			(chatCall?.[1] as { message: string }).message,
		) as {
			provider: { contextWindow?: number };
		};
		expect(payload.provider.contextWindow).toBe(200_000);
	});

	it("does not inject nextain default contextWindow for non-nextain providers", async () => {
		if (typeof window !== "undefined") {
			(window as { __NAIA_NEW_CORE__?: boolean }).__NAIA_NEW_CORE__ = true;
		}

		await sendChatMessage({
			message: "안녕",
			provider: {
				provider: "webllm",
				model: "Qwen3.5-4B-q4f16_1-MLC",
				apiKey: "",
			},
			history: [],
			onChunk: () => {},
			requestId: "req-webllm",
		});

		const chatCall = invokeMock.mock.calls.find(
			([cmd]) => cmd === "send_to_agent_command",
		);
		expect(chatCall).toBeDefined();
		const payload = JSON.parse(
			(chatCall?.[1] as { message: string }).message,
		) as {
			provider: { contextWindow?: number };
		};
		expect(payload.provider.contextWindow).toBeUndefined();
	});

	it("also attaches default contextWindow >= 64_000 for nextain in legacy path", async () => {
		await sendChatMessage({
			message: "안녕",
			provider: {
				provider: "nextain",
				model: "gpt-6.1-terra",
				apiKey: "",
			},
			history: [],
			onChunk: () => {},
			requestId: "req-nextain-legacy",
		});

		const chatCall = invokeMock.mock.calls.find(
			([cmd]) => cmd === "send_to_agent_command",
		);
		expect(chatCall).toBeDefined();
		const payload = JSON.parse(
			(chatCall?.[1] as { message: string }).message,
		) as {
			provider: { contextWindow?: number };
		};
		expect(payload.provider.contextWindow).toBeGreaterThanOrEqual(64_000);
	});
});
