import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyCliAuthFailure } from "../src/adapters.js";
import { BridgeApprovalCoordinator } from "../src/approval.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

async function pair(port: number, code: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code }),
	});
	return ((await res.json()) as { token: string }).token;
}

describe("R4/R2/R3 bridge status, auth failure, adapter preflight", () => {
	let stateDir: string;
	let wsDir: string;
	let binDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-dwa-state-"));
		wsDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-dwa-ws-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-dwa-bin-"));
	});
	afterEach(async () => {
		await handle?.close();
		handle = null;
		for (const d of [stateDir, wsDir, binDir]) await fs.rm(d, { recursive: true, force: true });
	});

	it("classifyCliAuthFailure detects expired/missing login and 401, not unrelated errors", () => {
		expect(classifyCliAuthFailure("Invalid API key · Please run /login")).toBe(true);
		expect(classifyCliAuthFailure("Error: 401 Unauthorized")).toBe(true);
		expect(classifyCliAuthFailure('{"type":"error","error":{"type":"authentication_error"}}')).toBe(true);
		expect(classifyCliAuthFailure("You are not logged in. Run `codex login`")).toBe(true);
		expect(classifyCliAuthFailure("OAuth token has expired")).toBe(true);
		expect(classifyCliAuthFailure("rate limit exceeded")).toBe(false);
		expect(classifyCliAuthFailure("segmentation fault")).toBe(false);
		expect(classifyCliAuthFailure("")).toBe(false);
	});

	it("/v1/health reports workspaceAllow count/first and ready state", async () => {
		handle = await createBridgeServer({ stateDir, workspaceAllow: [wsDir], resolveCliBin: () => null });
		const body = (await (await fetch(`http://127.0.0.1:${handle.port}/v1/health`)).json()) as Record<string, any>;
		expect(body.workspaceAllow).toEqual({ count: 1, first: wsDir });
		expect(body.ready).toBe(true);
		await handle.close();
		handle = await createBridgeServer({ stateDir, workspaceAllow: [], resolveCliBin: () => null });
		const empty = (await (await fetch(`http://127.0.0.1:${handle.port}/v1/health`)).json()) as Record<string, any>;
		expect(empty.workspaceAllow).toEqual({ count: 0, first: null });
		expect(empty.ready).toBe(false);
		expect(empty.reasons).toContain("workspace_not_configured");
		expect(empty.capabilities).not.toContain("workspace_fs");
	});

	it("adapter list exposes real availability plus an auth column", async () => {
		const bin = path.join(binDir, "claude");
		await fs.writeFile(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		handle = await createBridgeServer({
			stateDir,
			workspaceAllow: [wsDir],
			resolveCliBin: (id) => (id === "claude" ? bin : null),
		});
		const token = await pair(handle.port, handle.pairingCode);
		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/adapters`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		const { adapters } = (await res.json()) as { adapters: Array<{ id: string; available: boolean; auth?: string }> };
		const claude = adapters.find((a) => a.id === "claude");
		const gemini = adapters.find((a) => a.id === "gemini");
		expect(claude?.available).toBe(true);
		expect(["ok", "expired", "unknown"]).toContain(claude?.auth);
		expect(gemini?.available).toBe(false);
	});

	it("missing CLI adapter returns adapter_unavailable before any approval request is created", async () => {
		const coordinator = new BridgeApprovalCoordinator();
		let created = 0;
		const orig = coordinator.createApproval.bind(coordinator);
		coordinator.createApproval = ((input: Parameters<typeof orig>[0]) => {
			created += 1;
			return orig(input);
		}) as typeof orig;
		handle = await createBridgeServer({
			stateDir,
			workspaceAllow: [wsDir],
			requireApproval: true,
			allowAutoApprove: true,
			approvalCoordinator: coordinator,
			resolveCliBin: () => null,
		});
		const token = await pair(handle.port, handle.pairingCode);
		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ adapter: "claude", prompt: "hi", autoApprove: true }),
		});
		const text = await res.text();
		expect(res.status).not.toBe(202);
		expect(text).toContain("adapter_unavailable");
		expect(created).toBe(0);
	});

	it("CLI exiting on expired login yields adapter_auth_required with ko/en guidance and no secret", async () => {
		const bin = path.join(binDir, "claude");
		await fs.writeFile(
			bin,
			"#!/bin/sh\ncat >/dev/null\necho 'Invalid API key - Please run /login  Authorization: Bearer sk-ant-SECRET123' >&2\nexit 1\n",
			{ mode: 0o755 },
		);
		handle = await createBridgeServer({
			stateDir,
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
		expect(text).toContain("adapter_auth_required");
		expect(text).toContain("로그인이 만료");
		expect(text).toContain("claude login");
		expect(text).not.toContain("process_exited_nonzero");
		expect(text).not.toContain("SECRET123");
	});
});
