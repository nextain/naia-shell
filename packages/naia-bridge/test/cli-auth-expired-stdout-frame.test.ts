import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	classifyCliAuthFailure,
	extractCliStdoutErrorFrame,
} from "../src/adapters.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

// Real 2070 output (2026-12-10, claude expired, exit 1, stderr empty):
// stdout JSONL assistant frame carries error:"authentication_failed" +
// text "Failed to authenticate: OAuth session expired and could not be refreshed",
// result frame carries is_error:true + the same result text.
const REAL_ASSISTANT_LINE = JSON.stringify({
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
	session_id: "00000000-0000-0000-0000-000000000000",
});

const REAL_RESULT_LINE = JSON.stringify({
	type: "result",
	is_error: true,
	result: "Failed to authenticate: OAuth session expired and could not be refreshed",
	session_id: "00000000-0000-0000-0000-000000000000",
});

async function pair(port: number, code: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code }),
	});
	return ((await res.json()) as { token: string }).token;
}

describe("expired claude login visible only in stdout JSONL error frames (2070)", () => {
	let stateDir: string;
	let wsDir: string;
	let binDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-expired-state-"));
		wsDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-expired-ws-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-expired-bin-"));
	});

	afterEach(async () => {
		await handle?.close();
		handle = null;
		for (const d of [stateDir, wsDir, binDir])
			await fs.rm(d, { recursive: true, force: true });
	});

	it("classifier matches the real 2070 wording", () => {
		expect(
			classifyCliAuthFailure(
				"Failed to authenticate: OAuth session expired and could not be refreshed",
			),
		).toBe(true);
		expect(classifyCliAuthFailure("authentication_failed")).toBe(true);
	});

	it("stdout error-frame extractor ignores plain model prose, keeps protocol errors", () => {
		expect(extractCliStdoutErrorFrame("Invalid API key\n")).toBeNull();
		expect(extractCliStdoutErrorFrame("hello world\n")).toBeNull();
		const found = extractCliStdoutErrorFrame(
			`${REAL_ASSISTANT_LINE}\n${REAL_RESULT_LINE}\n`,
		);
		expect(found).not.toBeNull();
		expect(String(found)).toContain("Failed to authenticate");
	});

	it("normal success result frames never count as errors (no false auth)", () => {
		const okLine = JSON.stringify({
			type: "result",
			is_error: false,
			result: "hello world, your token usage is fine",
		});
		expect(extractCliStdoutErrorFrame(`${okLine}\n`)).toBeNull();
		expect(
			extractCliStdoutErrorFrame(
				`{"type":"assistant","message":{"content":[{"type":"text","text":"see /login docs"}]}}\n${okLine}\n`,
			),
		).toBeNull();
	});

	it("assistant error frame alone (killed before result) still yields auth text", async () => {
		// Assistant frame carries error:"authentication_failed" (code first by key order);
		// the classifier matches this code, so auth guidance still fires.
		expect(extractCliStdoutErrorFrame(`${REAL_ASSISTANT_LINE}\n`)).toContain(
			"authentication_failed",
		);
		const bin = path.join(binDir, "claude");
		await fs.writeFile(
			bin,
			`#!/bin/sh\ncat >/dev/null\necho '${REAL_ASSISTANT_LINE}'\nexit 1\n`,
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
	});

	it("other tools' login wording still stays non-auth", () => {
		expect(classifyCliAuthFailure("Run npm login to authenticate")).toBe(false);
		expect(classifyCliAuthFailure("use docker login to authenticate")).toBe(false);
		expect(classifyCliAuthFailure("session expired, reload page")).toBe(false);
	});

	it("expired login via stdout frames + empty stderr is adapter_auth_required", async () => {
		const bin = path.join(binDir, "claude");
		await fs.writeFile(
			bin,
			`#!/bin/sh\ncat >/dev/null\necho '${REAL_ASSISTANT_LINE}'\necho '${REAL_RESULT_LINE}'\nexit 1\n`,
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
	});

	it("unknown nonzero exit keeps exit code and stderr tail in the detail", async () => {
		const bin = path.join(binDir, "claude");
		await fs.writeFile(
			bin,
			"#!/bin/sh\ncat >/dev/null\necho '{\"type\":\"result\",\"is_error\":true}'\necho 'boom-tail-line' 1>&2\nexit 3\n",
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
		expect(text).toContain("process_exited_nonzero");
		expect(text).toContain("code 3");
		expect(text).toContain("boom-tail-line");
	});
});
