import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClaudeStreamJsonLineParser } from "../src/adapters.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

// 2070 실기기 claude 만료 출력: assistant 프레임이 오류 표시와 함께 영어
// 원문을 싣고, 뒤따르는 result 프레임이 오류로 끝난다.
const REAL_ASSISTANT_ERROR_LINE = JSON.stringify({
	type: "assistant",
	error: "authentication_failed",
	is_api_error_message: true,
	message: {
		content: [
			{
				type: "text",
				text: "Failed to authenticate: OAuth session expired and could not be refreshed",
			},
		],
	},
	session_id: "[REDACTED]",
});

const REAL_RESULT_ERROR_LINE = JSON.stringify({
	type: "result",
	is_error: true,
	result: "Failed to authenticate: OAuth session expired and could not be refreshed",
	session_id: "[REDACTED]",
});

const NORMAL_ASSISTANT_LINE = JSON.stringify({
	type: "assistant",
	message: {
		content: [{ type: "text", text: "자기소개 파일을 만들었어요." }],
	},
	session_id: "[REDACTED]",
});

const NORMAL_RESULT_LINE = JSON.stringify({
	type: "result",
	is_error: false,
	result: "자기소개 파일을 만들었어요.",
	session_id: "[REDACTED]",
});

async function pair(port: number, code: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code }),
	});
	return ((await res.json()) as { token: string }).token;
}

function deltaEvents(sseText: string): string[] {
	const out: string[] = [];
	const blocks = sseText.split("\n\n");
	for (const block of blocks) {
		const lines = block.split("\n");
		const eventLine = lines.find((l) => l.startsWith("event:"));
		if (eventLine?.trim() !== "event: delta") continue;
		const dataLine = lines.find((l) => l.startsWith("data:"));
		if (!dataLine) continue;
		try {
			const data = JSON.parse(dataLine.slice("data:".length).trim()) as {
				text?: unknown;
			};
			if (typeof data.text === "string") out.push(data.text);
		} catch {
			// ignore malformed test payloads
		}
	}
	return out;
}

describe("claude auth-error turn never reaches the bubble as answer text (2070)", () => {
	it("assistant frame carrying a protocol error emits no delta", () => {
		const deltas: string[] = [];
		const statuses: Array<{ stage: string; summary: string; detail?: string }> = [];
		let protocolError: string | null = null;
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
			onStatus: (stage, summary, detail) => statuses.push({ stage, summary, detail }),
			onProtocolError: (message) => {
				protocolError = message;
			},
		});

		parser.feedLine(REAL_ASSISTANT_ERROR_LINE, true);

		expect(deltas).toEqual([]);
		expect(parser.getError()).not.toBeNull();
		expect(protocolError ?? "").not.toBeNull();
		expect(statuses.length).toBeGreaterThan(0);
	});

	it("error result after streamed error prose ends the turn as an error with no answer delta", () => {
		const deltas: string[] = [];
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
		});

		parser.feedLine(REAL_ASSISTANT_ERROR_LINE, true);
		parser.feedLine(REAL_RESULT_ERROR_LINE, true);

		expect(parser.hasCompletedResult()).toBe(true);
		expect(parser.getError()).not.toBeNull();
		expect(deltas).toEqual([]);
	});

	it("normal turn still streams the answer text (pre-fix green)", () => {
		const deltas: string[] = [];
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
		});

		parser.feedLine(NORMAL_ASSISTANT_LINE, true);
		parser.feedLine(NORMAL_RESULT_LINE, true);

		expect(deltas).toEqual(["자기소개 파일을 만들었어요."]);
		expect(parser.getError()).toBeNull();
	});
});

describe("claude auth-error SSE carries no English answer delta (2070, server)", () => {
	let stateDir: string;
	let wsDir: string;
	let binDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-authexp-state-"));
		wsDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-authexp-ws-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-authexp-bin-"));
	});

	afterEach(async () => {
		await handle?.close();
		handle = null;
		for (const d of [stateDir, wsDir, binDir]) await fs.rm(d, { recursive: true, force: true });
	});

	it("expired login turn emits adapter_auth_required with zero English deltas", async () => {
		const bin = path.join(binDir, "claude");
		await fs.writeFile(
			bin,
			`#!/bin/sh\ncat >/dev/null\necho '${REAL_ASSISTANT_ERROR_LINE}'\necho '${REAL_RESULT_ERROR_LINE}'\nexit 1\n`,
			{ mode: 0o755 },
		);
		handle = await createBridgeServer({
			stateDir,
			port: 0,
			workspaceAllow: [wsDir],
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "claude" ? bin : null),
		});
		const token = await pair(handle.port, handle.pairingCode);
		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ adapter: "claude", prompt: "hi" }),
		});
		const text = await res.text();
		expect(text).toContain("adapter_auth_required");
		const deltas = deltaEvents(text);
		expect(deltas).toEqual([]);
	});
});
