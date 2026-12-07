import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BridgeApprovalCoordinator,
	classifyExecRiskTier,
	normalizeCommandBasename,
} from "../src/approval.js";
import { executeLocalHttpRpc } from "../src/relay-client.js";
import {
	generateBridgeIdentity,
	hashPairingCode,
	isSafeRpcPath,
	parseRelayFrame,
	signBridgeChallenge,
} from "../src/relay-protocol.js";
import { createRelayServer } from "../src/relay-server.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";
import { resolveDefaultWorkspaceDir } from "../src/workspace-fs.js";

async function pairAndGetToken(port: number, pairingCode: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: pairingCode }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

function waitForOpen(ws: WebSocket, timeoutMs = 5000): Promise<void> {
	return new Promise((resolve, reject) => {
		if (ws.readyState === WebSocket.OPEN) {
			resolve();
			return;
		}
		const timer = setTimeout(() => reject(new Error("WebSocket open timeout")), timeoutMs);
		ws.addEventListener(
			"open",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
		ws.addEventListener(
			"error",
			(err) => {
				clearTimeout(timer);
				reject(err);
			},
			{ once: true },
		);
	});
}

function waitForClose(ws: WebSocket, timeoutMs = 5000): Promise<CloseEvent> {
	return new Promise((resolve, reject) => {
		if (ws.readyState === WebSocket.CLOSED) {
			resolve(new CloseEvent("close"));
			return;
		}
		const timer = setTimeout(() => reject(new Error("WebSocket close timeout")), timeoutMs);
		ws.addEventListener(
			"close",
			(ev) => {
				clearTimeout(timer);
				resolve(ev);
			},
			{ once: true },
		);
	});
}

describe("B-FIX-14 Regression Suite ([R12-H1], [R12-M1], [Journey4], [R12-L1], [R12-L2])", () => {
	let stateDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;
	const cleanups: Array<() => Promise<void> | void> = [];

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix14-state-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix14-ws-"));
	});

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) await fn();
		}
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
	});

	it("[R12-H1] rejects protocol-relative, backslash, and control-char rpc_request.path in both parseRelayFrame and executeLocalHttpRpc without calling fetch", async () => {
		const maliciousPaths = [
			"//169.254.169.254/latest/meta-data",
			"/\\attacker.example/x",
			"/v1/status\\..\\secret",
			"/v1/status\r\nX-Injected: 1",
			"/v1/status\x00null",
			"/v1/status\x7fdel",
			"http://169.254.169.254/latest/meta-data",
			"relative/path",
		];

		const fetchSpy = vi.fn<typeof fetch>();

		for (const badPath of maliciousPaths) {
			expect(isSafeRpcPath(badPath)).toBe(false);

			const parsed = parseRelayFrame(
				JSON.stringify({
					type: "rpc_request",
					requestId: "req-ssrf",
					token: "secret-bearer-token",
					method: "GET",
					path: badPath,
				}),
			);
			expect(parsed.ok).toBe(false);

			const res = await executeLocalHttpRpc(
				{
					requestId: "req-ssrf",
					method: "GET",
					path: badPath,
					headers: {},
					token: "secret-bearer-token",
					signal: new AbortController().signal,
					emitStreamEvent: () => {},
				},
				"http://127.0.0.1:3940",
				fetchSpy,
			);
			expect(res.status).toBe(400);
			expect(fetchSpy).not.toHaveBeenCalled();
		}

		// Valid relative path succeeds and uses redirect: "manual"
		expect(isSafeRpcPath("/v1/status?ok=1")).toBe(true);
		const validParsed = parseRelayFrame(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-ok",
				token: "tok",
				method: "GET",
				path: "/v1/status?ok=1",
			}),
		);
		expect(validParsed.ok).toBe(true);

		fetchSpy.mockResolvedValueOnce(
			new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
		);
		const okRes = await executeLocalHttpRpc(
			{
				requestId: "req-ok",
				method: "GET",
				path: "/v1/status?ok=1",
				headers: {},
				token: "tok",
				signal: new AbortController().signal,
				emitStreamEvent: () => {},
			},
			"http://127.0.0.1:3940",
			fetchSpy,
		);
		expect(okRes.status).toBe(200);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(fetchSpy.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3940/v1/status?ok=1");
		expect(fetchSpy.mock.calls[0]?.[1]?.redirect).toBe("manual");
	});

	it("[R12-M1] classifies scripting interpreters & network/exec tools as destructive and blocks session_exact reuse for cli_auto_approve", async () => {
		const destructiveSamples: Array<[string, string[]]> = [
			["node", ["-e", "console.log(1)"]],
			["python3", ["-c", "print(1)"]],
			["python", ["-c", "print(1)"]],
			["python2", ["-c", "print(1)"]],
			["py", ["-3", "-c", "print(1)"]],
			["deno", ["eval", "1"]],
			["bun", ["-e", "1"]],
			["perl", ["-e", "1"]],
			["ruby", ["-e", "1"]],
			["php", ["-r", "1;"]],
			["lua", ["-e", "1"]],
			["awk", ["{print}"]],
			["osascript", ["-e", "beep"]],
			["curl", ["https://example.com"]],
			["wget", ["https://example.com"]],
			["nc", ["127.0.0.1", "80"]],
			["ncat", ["127.0.0.1", "80"]],
			["ssh", ["user@host"]],
			["scp", ["a", "user@host:b"]],
			["find", [".", "-exec", "id", ";"]],
			["xargs", ["rm"]],
			["env", ["sh"]],
		];

		for (const [cmd, args] of destructiveSamples) {
			expect(classifyExecRiskTier(cmd, args), `expected ${cmd} to be destructive`).toBe(
				"destructive",
			);
		}
		expect(normalizeCommandBasename("/usr/bin/GIT.EXE")).toBe("git");

		// Coordinator itself refuses to create or honor session_exact for cli_auto_approve
		const coordinator = new BridgeApprovalCoordinator();
		const pending = coordinator.createApproval({
			tool: "cli_auto_approve",
			summary: "CLI claude with autoApprove",
			digest: "digest-1",
			cwd: workspaceDir,
			tokenId: "tok-1",
			commandBasename: "claude",
		});
		expect(pending.riskTier).toBe("destructive");
		const decided = coordinator.decide(pending.approvalId, {
			decision: "approve",
			approvalCode: pending.approvalCode,
			scope: "session_exact",
		});
		expect(decided.ok).toBe(true);
		expect(
			coordinator.hasSessionGrant({
				tokenId: "tok-1",
				tool: "cli_auto_approve",
				commandBasename: "claude",
				cwd: workspaceDir,
			}),
		).toBe(false);

		// End-to-end HTTP test on POST /v1/cli/run with requireApproval: true
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			requireApproval: true,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const first = await fetch(`http://127.0.0.1:${handle.port}/v1/cli/run`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				cli: "claude",
				prompt: "first prompt",
				cwd: workspaceDir,
				autoApprove: true,
			}),
		});
		expect(first.status).toBe(202);
		const firstBody = (await first.json()) as {
			approvalId: string;
			approvalCode: string;
			riskTier: string;
		};
		expect(firstBody.riskTier).toBe("destructive");

		// Approve with scope: "session_exact"
		const approveRes = await fetch(
			`http://127.0.0.1:${handle.port}/v1/approvals/${firstBody.approvalId}/decision`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					decision: "approve",
					approvalCode: firstBody.approvalCode,
					scope: "session_exact",
				}),
			},
		);
		expect(approveRes.status).toBe(200);

		// Subsequent request WITHOUT approval token must still be gated with 202 (no session_exact reuse)
		const second = await fetch(`http://127.0.0.1:${handle.port}/v1/cli/run`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				cli: "claude",
				prompt: "second prompt",
				cwd: workspaceDir,
				autoApprove: true,
			}),
		});
		expect(second.status).toBe(202);
	});

	it("[Journey 4 Regression] resolveDefaultWorkspaceDir prefers NAIA_BRIDGE_WORKSPACE over stateDir/workspace", () => {
		const prev = process.env.NAIA_BRIDGE_WORKSPACE;
		try {
			delete process.env.NAIA_BRIDGE_WORKSPACE;
			expect(resolveDefaultWorkspaceDir(stateDir)).toBe(
				path.join(path.resolve(stateDir), "workspace"),
			);

			process.env.NAIA_BRIDGE_WORKSPACE = workspaceDir;
			expect(resolveDefaultWorkspaceDir(stateDir)).toBe(path.resolve(workspaceDir));
		} finally {
			if (prev === undefined) {
				delete process.env.NAIA_BRIDGE_WORKSPACE;
			} else {
				process.env.NAIA_BRIDGE_WORKSPACE = prev;
			}
		}
	});

	it("[R12-L1] /v1/browser/snapshot supports maxChars clamping and /v1/browser/screenshot supports format & mimeType", async () => {
		const observedCdpCalls: Array<{ method: string; params: Record<string, unknown> }> = [];

		// Minimal fake CDP HTTP + WS server on loopback
		const cdpServer = http.createServer((req, res) => {
			const addr = cdpServer.address();
			const port = addr && typeof addr !== "string" ? addr.port : 0;
			if (req.url === "/json/list") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify([
						{
							id: "page-1",
							type: "page",
							title: "Test Page",
							url: "https://example.com",
							webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/page-1`,
						},
					]),
				);
				return;
			}
			res.writeHead(404);
			res.end();
		});

		const upgradedSockets = new Set<import("node:stream").Duplex>();
		const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
		cdpServer.on("upgrade", (req, socket) => {
			upgradedSockets.add(socket);
			socket.on("close", () => upgradedSockets.delete(socket));
			const key = String(req.headers["sec-websocket-key"] ?? "");
			const accept = crypto
				.createHash("sha1")
				.update(`${key}${WS_MAGIC_GUID}`)
				.digest("base64");
			socket.write(
				`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
			);
			socket.on("data", (buf: Buffer) => {
				if (buf.length < 6) return;
				const opcode = buf[0] & 0x0f;
				if (opcode !== 0x1) return;
				let len = buf[1] & 0x7f;
				let offset = 2;
				if (len === 126) {
					len = buf.readUInt16BE(2);
					offset = 4;
				}
				const mask = buf.subarray(offset, offset + 4);
				const payload = Buffer.alloc(len);
				for (let i = 0; i < len; i++) {
					payload[i] = buf[offset + 4 + i] ^ mask[i & 3];
				}
				const msg = JSON.parse(payload.toString("utf8")) as {
					id: number;
					method: string;
					params: Record<string, unknown>;
				};
				observedCdpCalls.push({ method: msg.method, params: msg.params });

				let result: Record<string, unknown> = {};
				if (msg.method === "Runtime.evaluate") {
					result = {
						result: {
							value: JSON.stringify({
								found: true,
								title: "Test Page",
								url: "https://example.com",
								text: "hello world",
							}),
						},
					};
				} else if (msg.method === "Page.captureScreenshot") {
					result = { data: Buffer.from("fake-image-bytes").toString("base64") };
				}
				const respBuf = Buffer.from(JSON.stringify({ id: msg.id, result }), "utf8");
				const header =
					respBuf.length < 126
						? Buffer.from([0x81, respBuf.length])
						: (() => {
								const h = Buffer.alloc(4);
								h[0] = 0x81;
								h[1] = 126;
								h.writeUInt16BE(respBuf.length, 2);
								return h;
							})();
				socket.write(Buffer.concat([header, respBuf]));
			});
		});

		await new Promise<void>((resolve) => cdpServer.listen(0, "127.0.0.1", resolve));
		cleanups.push(
			() =>
				new Promise<void>((resolve) => {
					for (const s of upgradedSockets) {
						s.destroy();
					}
					upgradedSockets.clear();
					cdpServer.closeAllConnections();
					cdpServer.close(() => resolve());
				}),
		);
		const cdpAddr = cdpServer.address();
		if (!cdpAddr || typeof cdpAddr === "string") throw new Error("Expected TCP address");

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			allowBrowser: true,
			browserCdpUrl: `http://127.0.0.1:${cdpAddr.port}`,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// Snapshot with maxChars: 1200
		const snapRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/snapshot`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ maxChars: 1200 }),
		});
		expect(snapRes.status).toBe(200);
		const evalCall = observedCdpCalls.find((c) => c.method === "Runtime.evaluate");
		expect(String(evalCall?.params.expression)).toContain(".slice(0, 1200)");

		// Screenshot with format: "jpeg"
		const jpegRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/screenshot`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ format: "jpeg" }),
		});
		expect(jpegRes.status).toBe(200);
		const jpegBody = (await jpegRes.json()) as { format: string; mimeType: string };
		expect(jpegBody.format).toBe("jpeg");
		expect(jpegBody.mimeType).toBe("image/jpeg");

		// Screenshot default (png)
		const pngRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/screenshot`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({}),
		});
		expect(pngRes.status).toBe(200);
		const pngBody = (await pngRes.json()) as { format: string; mimeType: string };
		expect(pngBody.format).toBe("png");
		expect(pngBody.mimeType).toBe("image/png");
	});

	it("[R12-L2] relay server sends periodic pings and reaps idle sockets after idleTimeoutMs", async () => {
		const relayServer = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			pingIntervalMs: 50,
			idleTimeoutMs: 120,
		});
		cleanups.push(() => relayServer.close());

		const identity = generateBridgeIdentity();
		const bridgeWs = new WebSocket(
			`${relayServer.url}/relay/bridge?bridgeId=${encodeURIComponent(identity.bridgeId)}`,
		);
		cleanups.push(() => {
			if (
				bridgeWs.readyState === WebSocket.OPEN ||
				bridgeWs.readyState === WebSocket.CONNECTING
			) {
				bridgeWs.close();
			}
		});

		const receivedTypes: string[] = [];
		const registeredPromise = new Promise<void>((resolve) => {
			bridgeWs.addEventListener("message", (ev) => {
				const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
				receivedTypes.push(String(frame.type));
				if (frame.type === "bridge_challenge") {
					const signature = signBridgeChallenge(
						identity.privateKeyPem,
						identity.bridgeId,
						String(frame.nonce),
						Number(frame.ts),
					);
					bridgeWs.send(
						JSON.stringify({
							type: "bridge_register",
							bridgeId: identity.bridgeId,
							publicKey: identity.publicKey,
							signature,
							signatureAlg: identity.alg,
							nonce: String(frame.nonce),
							ts: Number(frame.ts),
							pairingCodeHash: hashPairingCode("123456"),
							pairingCodeHashAlg: "sha512",
							protocolVersion: 1,
						}),
					);
				} else if (frame.type === "bridge_registered") {
					resolve();
				}
				// Intentionally do NOT respond to ping frames so this socket becomes idle
			});
		});

		await waitForOpen(bridgeWs);
		await registeredPromise;
		expect(relayServer.activeBridgeCount()).toBe(1);

		// Idle socket should receive at least one ping and then be closed by the reaper
		const closeEv = await waitForClose(bridgeWs, 2000);
		expect(receivedTypes).toContain("ping");
		expect(closeEv.code).toBe(1001);
		expect(relayServer.activeBridgeCount()).toBe(0);
	});

	it("[R13-M1] classifies git config/pack/exec overrides, docker run/exec/cp/compose, versioned interpreters, and wrapper runners as destructive", () => {
		const destructiveCases: Array<[string, string[]]> = [
			["git", ["-c", "core.sshCommand=id", "fetch"]],
			["git", ["-c=core.sshCommand=id", "status"]],
			["git", ["--config-env=core.sshCommand=ENV_VAR", "fetch"]],
			["git", ["--upload-pack=id", "ls-remote", "origin"]],
			["git", ["--receive-pack=id", "push", "origin"]],
			["git", ["--exec=id", "rebase", "HEAD~1"]],
			["docker", ["run", "--rm", "alpine", "id"]],
			["docker", ["exec", "-it", "ctr", "sh"]],
			["docker", ["cp", "ctr:/etc/passwd", "."]],
			["docker", ["compose", "up"]],
			["python3.12", ["-c", "print(1)"]],
			["node22", ["-e", "console.log(1)"]],
			["perl5.38", ["-e", "1"]],
			["ruby3.3", ["-e", "1"]],
			["php8.3", ["-r", "1;"]],
			["npx", ["tsx", "script.ts"]],
			["timeout", ["5", "sh", "-c", "id"]],
			["nohup", ["sh", "-c", "id"]],
			["nice", ["sh", "-c", "id"]],
			["stdbuf", ["-o0", "id"]],
			["setsid", ["id"]],
		];
		for (const [cmd, args] of destructiveCases) {
			expect(
				classifyExecRiskTier(cmd, args),
				`expected ${cmd} ${args.join(" ")} to be destructive`,
			).toBe("destructive");
		}

		// Harmless git -C <dir> status and docker ps remain standard
		expect(classifyExecRiskTier("git", ["-C", "/tmp/repo", "status"])).toBe("standard");
		expect(classifyExecRiskTier("docker", ["ps"])).toBe("standard");
	});
});
