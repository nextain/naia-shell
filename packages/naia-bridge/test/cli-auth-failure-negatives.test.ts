import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyCliAuthFailure } from "../src/adapters.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

async function pair(port: number, code: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code }),
	});
	return ((await res.json()) as { token: string }).token;
}

describe("classifyCliAuthFailure is anchored to auth wording, stdout is ignored", () => {
	let stateDir: string;
	let wsDir: string;
	let binDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-authneg-state-"));
		wsDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-authneg-ws-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-authneg-bin-"));
	});
	afterEach(async () => {
		await handle?.close();
		handle = null;
		for (const d of [stateDir, wsDir, binDir]) await fs.rm(d, { recursive: true, force: true });
	});

	it("known non-auth errors stay false (word boundaries: max_tokens/access/session/auth alone)", () => {
		expect(classifyCliAuthFailure("Error: max_tokens value is invalid for this model")).toBe(false);
		expect(classifyCliAuthFailure("API Error: prompt token count exceeds limit; request invalid")).toBe(
			false,
		);
		expect(classifyCliAuthFailure("Cannot access property of undefined")).toBe(false);
		expect(classifyCliAuthFailure("session ended unexpectedly")).toBe(false);
		expect(classifyCliAuthFailure("To publish, run npm login first.")).toBe(false);
		// Reviewer probes: auth-ish substring + token + failure must not match without boundaries.
		expect(classifyCliAuthFailure("Cannot access model: max_tokens value is invalid")).toBe(false);
		expect(classifyCliAuthFailure("Error: session max_tokens value is invalid")).toBe(false);
		expect(classifyCliAuthFailure("Error: authorship token limit invalid")).toBe(false);
		// fx1 finding 1: other tools' login guidance is not CLI auth (needs /login or claude|codex|gemini login).
		expect(classifyCliAuthFailure("Run npm login to authenticate")).toBe(false);
		expect(classifyCliAuthFailure("Use npm login to authenticate with the registry")).toBe(false);
		expect(classifyCliAuthFailure("use docker login to authenticate")).toBe(false);
		expect(classifyCliAuthFailure("Please run npm login")).toBe(false);
		// fx1 finding 2: lone session + expired/required is not auth (session only counts as X token Y).
		expect(classifyCliAuthFailure("Error: session id required")).toBe(false);
		expect(classifyCliAuthFailure("session expired, reload page")).toBe(false);
	});

	it("bare auth wording classifies as auth failure (unit, no server I/O)", () => {
		expect(classifyCliAuthFailure("Invalid API key")).toBe(true);
		expect(classifyCliAuthFailure("authentication_error")).toBe(true);
		expect(classifyCliAuthFailure("OAuth token has expired")).toBe(true);
		expect(classifyCliAuthFailure("Please run /login")).toBe(true);
		expect(classifyCliAuthFailure("Run `claude /login` to authenticate")).toBe(true);
		// fx1: CLI-name login guidance stays true (guards against over-tightening finding-1 fix).
		expect(classifyCliAuthFailure("Run `codex login` to authenticate")).toBe(true);
		expect(classifyCliAuthFailure("Please run `gemini login`")).toBe(true);
		expect(classifyCliAuthFailure("rate limit exceeded")).toBe(false);
	});

	it("real auth failures stay true", () => {
		expect(classifyCliAuthFailure("Invalid API key · Please run /login")).toBe(true);
		expect(classifyCliAuthFailure("Error: 401 Unauthorized")).toBe(true);
		expect(classifyCliAuthFailure('{"type":"error","error":{"type":"authentication_error"}}')).toBe(true);
		expect(classifyCliAuthFailure("You are not logged in. Run `codex login`")).toBe(true);
		expect(classifyCliAuthFailure("OAuth token has expired")).toBe(true);
		expect(classifyCliAuthFailure("OAuth token has expired. Please run /login")).toBe(true);
	});

	it("stdout-only auth wording with nonzero exit is process_exited_nonzero, not adapter_auth_required", async () => {
		const bin = path.join(binDir, "claude");
		await fs.writeFile(bin, "#!/bin/sh\ncat >/dev/null\necho 'Invalid API key'\nexit 1\n", {
			mode: 0o755,
		});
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
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ adapter: "claude", prompt: "hi" }),
		});
		const text = await res.text();
		expect(text).toContain("process_exited_nonzero");
		expect(text).not.toContain("adapter_auth_required");
	});
});
