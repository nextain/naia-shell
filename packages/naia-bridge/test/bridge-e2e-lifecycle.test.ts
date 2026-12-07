import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AuditLogger,
	BridgeApprovalCoordinator,
	CliAdapterRegistry,
	createBridgeServer,
	createFileMemoryStore,
	createRelayBridgeClient,
	createRelayServer,
	createTurnMemoryHooks,
	deriveBridgeIdFromPublicKey,
	generateBridgeIdentity,
	LeaseManager,
	MAX_RPC_CHUNK_BYTES,
	type RelayFrame,
	RpcChunkReassembler,
	splitIntoRpcChunks,
} from "../src/index.js";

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
				reject(new Error(`WebSocket error: ${String(err)}`));
			},
			{ once: true },
		);
	});
}

function createMessageQueue(ws: WebSocket) {
	const queue: RelayFrame[] = [];
	const waiters: Array<(frame: RelayFrame) => void> = [];

	ws.addEventListener("message", (event) => {
		const raw = typeof event.data === "string" ? event.data : String(event.data);
		const parsed = JSON.parse(raw) as RelayFrame;
		const waiter = waiters.shift();
		if (waiter) {
			waiter(parsed);
		} else {
			queue.push(parsed);
		}
	});

	return {
		next(timeoutMs = 5000): Promise<RelayFrame> {
			const existing = queue.shift();
			if (existing) return Promise.resolve(existing);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(
					() => reject(new Error("Timed out waiting for WebSocket frame")),
					timeoutMs,
				);
				waiters.push((frame) => {
					clearTimeout(timer);
					resolve(frame);
				});
			});
		},
	};
}

describe("NAIA Bridge full E2E lifecycle (pair, adapters, lease, 202 approval exec, Ed25519 >100KB relay chunking, 0o600 audit redaction)", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) {
				await fn().catch(() => {});
			}
		}
	});

	it("runs full bridge <-> relay <-> client lifecycle end-to-end with real servers and files", async () => {
		const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-e2e-life-"));
		cleanups.push(() => fs.rm(tmpRoot, { recursive: true, force: true }));

		const stateDir = path.join(tmpRoot, "state");
		const workspaceDir = path.join(tmpRoot, "workspace");
		await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
		await fs.mkdir(workspaceDir, { recursive: true, mode: 0o700 });

		// Declare a custom CLI adapter via --state-dir/cli-adapters.json
		await fs.writeFile(
			path.join(stateDir, "cli-adapters.json"),
			JSON.stringify({
				adapters: [
					{
						id: "e2e-echo-cli",
						displayName: "E2E Echo CLI",
						binary: process.execPath,
						argsTemplate: ["-e", "process.stdout.write('ok')"],
						inputMode: "stdin-text",
						outputMode: "text",
					},
				],
			}),
			"utf8",
		);

		const leaseManager = await LeaseManager.create({
			stateDir,
			fileName: "lease.json",
		});
		const memoryStore = createFileMemoryStore({ stateDir });
		const turnHooks = createTurnMemoryHooks({ memoryStore });
		const approvalCoordinator = new BridgeApprovalCoordinator();
		const adapterRegistry = new CliAdapterRegistry({ stateDir });
		const auditLogger = new AuditLogger({ stateDir });

		const bridgeServer = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			allowExec: true,
			requireApproval: true,
			leaseManager,
			turnHooks,
			approvalCoordinator,
			adapterRegistry,
			auditLogger,
		});
		cleanups.push(() => bridgeServer.close());

		const relayServer = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
		});
		cleanups.push(() => relayServer.close());

		const identity = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(identity.publicKey);
		const relayBridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity,
			pairingStore: bridgeServer.pairingStore,
			executionManager: bridgeServer.executionManager,
			pairingCode: bridgeServer.pairingCode,
			localBaseUrl: `http://${bridgeServer.host}:${bridgeServer.port}`,
		});
		cleanups.push(() => relayBridgeClient.close());
		const reg = await relayBridgeClient.ready;
		expect(reg.bridgeId).toBe(bridgeId);

		const baseUrl = `http://${bridgeServer.host}:${bridgeServer.port}`;

		// 1. Pairing -> dynamic GET /v1/adapters -> /v1/lease/acquire & release
		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: bridgeServer.pairingCode }),
		});
		expect(pairRes.status).toBe(200);
		const { token } = (await pairRes.json()) as { token: string };
		expect(token.length).toBeGreaterThan(16);

		const authHeaders = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const adaptersRes = await fetch(`${baseUrl}/v1/adapters`, { headers: authHeaders });
		expect(adaptersRes.status).toBe(200);
		const adaptersJson = (await adaptersRes.json()) as {
			adapters: Array<{ id: string; available: boolean }>;
		};
		const customAdapter = adaptersJson.adapters.find((a) => a.id === "e2e-echo-cli");
		expect(customAdapter).toBeDefined();
		expect(customAdapter?.available).toBe(true);

		const leaseAcqRes = await fetch(`${baseUrl}/v1/lease/acquire`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({ ownerId: "e2e-desktop", role: "local" }),
		});
		expect(leaseAcqRes.status).toBe(200);
		expect(((await leaseAcqRes.json()) as { acquired: boolean; mode: string })).toMatchObject({
			acquired: true,
			mode: "active",
		});

		const leaseStat = await fs.stat(path.join(stateDir, "lease.json"));
		expect(leaseStat.mode & 0o777).toBe(0o600);

		const leaseRelRes = await fetch(`${baseUrl}/v1/lease/release`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({ ownerId: "e2e-desktop" }),
		});
		expect(leaseRelRes.status).toBe(200);
		expect(((await leaseRelRes.json()) as { released: boolean }).released).toBe(true);

		// 2. High-risk POST /v1/exec -> 202 Accepted -> resolve approval -> retry with X-Naia-Approval-Token -> 200 OK
		const execBody = {
			command: process.execPath,
			args: ["-e", "process.stdout.write('E2E_EXEC_APPROVED_OK')"],
			cwd: workspaceDir,
		};
		const firstExec = await fetch(`${baseUrl}/v1/exec`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify(execBody),
		});
		expect(firstExec.status).toBe(202);
		const challenge = (await firstExec.json()) as {
			approvalId: string;
			approvalCode: string;
			status: string;
		};
		expect(challenge.status).toBe("pending");
		expect(challenge.approvalId).toBeTruthy();

		const resolveRes = await fetch(`${baseUrl}/v1/approvals/${challenge.approvalId}/resolve`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({
				decision: "approve",
				approvalCode: challenge.approvalCode,
				scope: "once",
			}),
		});
		expect(resolveRes.status).toBe(200);
		const resolved = (await resolveRes.json()) as {
			ok: boolean;
			approved: boolean;
			approvalToken: string;
		};
		expect(resolved.ok).toBe(true);
		expect(resolved.approved).toBe(true);
		expect(resolved.approvalToken).toBeTruthy();

		const approvedExec = await fetch(`${baseUrl}/v1/exec`, {
			method: "POST",
			headers: {
				...authHeaders,
				"X-Naia-Approval-Token": resolved.approvalToken,
			},
			body: JSON.stringify(execBody),
		});
		expect(approvedExec.status).toBe(200);
		const execJson = (await approvedExec.json()) as { exitCode: number; stdout: string };
		expect(execJson.exitCode).toBe(0);
		expect(execJson.stdout).toBe("E2E_EXEC_APPROVED_OK");

		// 3. Ed25519 relay >100KB chunked RPC round-trip (POST /v1/fs/write + GET /v1/fs/read)
		const clientWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=${bridgeId}`);
		cleanups.push(async () => {
			if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
		});
		const inbox = createMessageQueue(clientWs);
		await waitForOpen(clientWs);

		const largePayload = `E2E-CHUNK-${"X".repeat(120 * 1024)}-END`;
		const writeBuf = Buffer.from(
			JSON.stringify({ path: "e2e-chunked.txt", text: largePayload }),
			"utf8",
		);
		expect(writeBuf.byteLength).toBeGreaterThan(100 * 1024);

		const reqChunks = splitIntoRpcChunks("e2e-write-1", writeBuf, "rpc_request_chunk");
		expect(reqChunks.length).toBeGreaterThanOrEqual(2);

		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "e2e-write-1",
				token,
				method: "POST",
				path: "/v1/fs/write",
				headers: { "content-type": "application/json" },
				bodyEncoding: "chunked",
			}),
		);
		for (const chunk of reqChunks) {
			clientWs.send(JSON.stringify(chunk));
		}
		const writeResp = await inbox.next();
		expect(writeResp.type).toBe("rpc_response");
		if (writeResp.type !== "rpc_response") {
			throw new Error("Expected rpc_response for /v1/fs/write");
		}
		// [C2] /v1/fs/write is gated by 202 approval when requireApproval: true
		expect(writeResp.status).toBe(202);
		const fsPending = writeResp.body as { approvalId: string; approvalCode: string };
		expect(fsPending.approvalId).toBeTruthy();
		expect(fsPending.approvalCode).toMatch(/^APPROVE-/);

		const fsApproveRes = await fetch(
			`${baseUrl}/v1/approvals/${fsPending.approvalId}/decision`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					decision: "approve",
					approvalCode: fsPending.approvalCode,
				}),
			},
		);
		expect(fsApproveRes.status).toBe(200);
		const fsApproveJson = (await fsApproveRes.json()) as { approvalToken: string };

		const retryChunks = splitIntoRpcChunks("e2e-write-1-approved", writeBuf, "rpc_request_chunk");
		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "e2e-write-1-approved",
				token,
				method: "POST",
				path: "/v1/fs/write",
				headers: {
					"content-type": "application/json",
					"x-naia-approval-token": fsApproveJson.approvalToken,
				},
				bodyEncoding: "chunked",
			}),
		);
		for (const chunk of retryChunks) {
			clientWs.send(JSON.stringify(chunk));
		}
		const writeApprovedResp = await inbox.next();
		expect(writeApprovedResp.type).toBe("rpc_response");
		if (writeApprovedResp.type === "rpc_response") {
			expect(writeApprovedResp.status).toBe(200);
		}

		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "e2e-read-1",
				token,
				method: "GET",
				path: "/v1/fs/read?path=e2e-chunked.txt",
			}),
		);
		const readHeader = await inbox.next();
		expect(readHeader.type).toBe("rpc_response");
		if (readHeader.type !== "rpc_response") {
			throw new Error("Expected chunked rpc_response header");
		}
		expect(readHeader.status).toBe(200);
		expect(readHeader.bodyEncoding).toBe("chunked");

		const reassembler = new RpcChunkReassembler();
		let assembled: Buffer | null = null;
		while (!assembled) {
			const frame = await inbox.next();
			expect(frame.type).toBe("rpc_response_chunk");
			if (frame.type !== "rpc_response_chunk") {
				throw new Error("Expected rpc_response_chunk");
			}
			expect(Buffer.from(frame.dataBase64, "base64").byteLength).toBeLessThanOrEqual(
				MAX_RPC_CHUNK_BYTES,
			);
			const pushRes = reassembler.push(frame);
			expect(pushRes.ok).toBe(true);
			if (pushRes.ok && pushRes.done) {
				assembled = pushRes.data;
			}
		}
		const readObj = JSON.parse(assembled.toString("utf8")) as {
			ok: boolean;
			found: boolean;
			dataBase64: string;
		};
		expect(readObj.ok).toBe(true);
		expect(readObj.found).toBe(true);
		expect(Buffer.from(readObj.dataBase64, "base64").toString("utf8")).toBe(largePayload);

		// 4. audit.jsonl 0o600 permissions and secret masking verification
		await auditLogger.flush();
		const auditPath = path.join(stateDir, "audit.jsonl");
		const auditStat = await fs.stat(auditPath);
		expect(auditStat.mode & 0o777).toBe(0o600);

		const auditRaw = await fs.readFile(auditPath, "utf8");
		const lines = auditRaw
			.trim()
			.split("\n")
			.filter((l) => l.length > 0)
			.map((l) => JSON.parse(l) as { event: string; status?: number });
		expect(lines.some((e) => e.event === "exec_approval_required")).toBe(true);
		expect(lines.some((e) => e.event === "approval_decision")).toBe(true);
		expect(lines.some((e) => e.event === "exec" && e.status === 200)).toBe(true);
		// Bearer token and approval token must never leak verbatim into audit.jsonl
		expect(auditRaw).not.toContain(token);
		expect(auditRaw).not.toContain(resolved.approvalToken);
		expect(auditRaw).toContain("[REDACTED]");
	});
});
