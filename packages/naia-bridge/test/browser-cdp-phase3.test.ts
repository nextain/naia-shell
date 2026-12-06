import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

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

function encodeWsTextFrame(text: string): Buffer {
	const payload = Buffer.from(text, "utf8");
	if (payload.length < 126) {
		return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
	}
	const header = Buffer.alloc(4);
	header[0] = 0x81;
	header[1] = 126;
	header.writeUInt16BE(payload.length, 2);
	return Buffer.concat([header, payload]);
}

function decodeWsClientFrame(buf: Buffer): string | null {
	if (buf.length < 6) return null;
	const masked = (buf[1] & 0x80) !== 0;
	let len = buf[1] & 0x7f;
	let offset = 2;
	if (len === 126) {
		len = buf.readUInt16BE(2);
		offset = 4;
	}
	if (!masked || buf.length < offset + 4 + len) return null;
	const mask = buf.subarray(offset, offset + 4);
	const data = Buffer.alloc(len);
	for (let i = 0; i < len; i++) {
		data[i] = buf[offset + 4 + i] ^ mask[i % 4];
	}
	return data.toString("utf8");
}

describe("NAIA Bridge Phase 3: Opt-in local browser CDP control (/v1/browser/*)", () => {
	let stateDir: string;
	let handle: BridgeServerHandle | null = null;
	let mockCdp: http.Server | null = null;
	let mockCdpPort = 0;
	const upgradedSockets = new Set<import("node:stream").Duplex>();

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p3-"));
		mockCdp = http.createServer((req, res) => {
			if (req.url === "/json/version") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ Browser: "Chrome/134.0.0.0" }));
				return;
			}
			if (req.url === "/json/list") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify([
						{
							id: "page-1",
							type: "page",
							title: "NAIA Home",
							url: "https://dev.naia.land",
							webSocketDebuggerUrl: `ws://127.0.0.1:${mockCdpPort}/devtools/page/page-1`,
						},
					]),
				);
				return;
			}
			res.writeHead(404);
			res.end();
		});

		mockCdp.on("upgrade", (req, socket) => {
			upgradedSockets.add(socket);
			socket.on("close", () => upgradedSockets.delete(socket));
			const key = req.headers["sec-websocket-key"];
			if (!key) {
				socket.destroy();
				return;
			}
			const accept = crypto
				.createHash("sha1")
				.update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
				.digest("base64");
			socket.write(
				"HTTP/1.1 101 Switching Protocols\r\n" +
					"Upgrade: websocket\r\n" +
					"Connection: Upgrade\r\n" +
					`Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
			);
			socket.on("data", (chunk: Buffer) => {
				const text = decodeWsClientFrame(chunk);
				if (!text) return;
				const cmd = JSON.parse(text) as { id: number; method: string; params?: Record<string, unknown> };
				let result: Record<string, unknown> = {};
				if (cmd.method === "Page.navigate") {
					result = { frameId: "frame-1" };
				} else if (cmd.method === "Runtime.evaluate") {
					result = {
						result: {
							value: JSON.stringify({
								title: "NAIA Studio",
								url: "https://dev.naia.land/ko/studio",
								text: "Welcome to NAIA Studio",
							}),
						},
					};
				} else if (cmd.method === "Page.captureScreenshot") {
					result = { data: Buffer.from("fake-png-bytes").toString("base64") };
				}
				socket.write(encodeWsTextFrame(JSON.stringify({ id: cmd.id, result })));
			});
		});

		await new Promise<void>((resolve) => {
			mockCdp!.listen(0, "127.0.0.1", () => {
				const addr = mockCdp!.address();
				if (addr && typeof addr === "object") mockCdpPort = addr.port;
				resolve();
			});
		});
	});

	afterEach(async () => {
		if (handle) {
			handle.server.closeAllConnections();
			await handle.close();
			handle = null;
		}
		for (const s of upgradedSockets) {
			s.destroy();
		}
		upgradedSockets.clear();
		if (mockCdp) {
			mockCdp.closeAllConnections();
			await new Promise<void>((resolve) => mockCdp!.close(() => resolve()));
			mockCdp = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
	});

	it("returns disabled status and blocks /v1/browser/targets with 403 when allowBrowser is false", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			browserCdpUrl: `http://127.0.0.1:${mockCdpPort}`,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const stRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/status`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(stRes.status).toBe(200);
		expect(((await stRes.json()) as { enabled: boolean }).enabled).toBe(false);

		const tgtRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/targets`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(tgtRes.status).toBe(403);
		expect(((await tgtRes.json()) as { error: string }).error).toBe("browser_disabled");
	});

	it("supports status, targets, navigate (with protocol guard), snapshot, and screenshot over local CDP", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			allowBrowser: true,
			browserCdpUrl: `http://127.0.0.1:${mockCdpPort}`,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1. status
		const stRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/status`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(stRes.status).toBe(200);
		const st = (await stRes.json()) as { enabled: boolean; connected: boolean; targetCount: number; browser: string };
		expect(st.enabled).toBe(true);
		expect(st.connected).toBe(true);
		expect(st.targetCount).toBe(1);
		expect(st.browser).toBe("Chrome/134.0.0.0");

		// 2. navigate protocol guard blocks file://
		const badNav = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/navigate`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ url: "file:///etc/passwd" }),
		});
		expect(badNav.status).toBe(400);
		expect(((await badNav.json()) as { error: string }).error).toBe("disallowed_protocol");

		// 3. navigate https://
		const navRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/navigate`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ url: "https://dev.naia.land/ko/studio" }),
		});
		expect(navRes.status).toBe(200);
		expect(((await navRes.json()) as { frameId: string }).frameId).toBe("frame-1");

		// 4. snapshot
		const snapRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/snapshot`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(snapRes.status).toBe(200);
		const snap = (await snapRes.json()) as { title: string; text: string };
		expect(snap.title).toBe("NAIA Studio");
		expect(snap.text).toContain("Welcome to NAIA Studio");

		// 5. screenshot
		const shotRes = await fetch(`http://127.0.0.1:${handle.port}/v1/browser/screenshot`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ fullPage: true }),
		});
		expect(shotRes.status).toBe(200);
		const shot = (await shotRes.json()) as { format: string; dataBase64: string };
		expect(shot.format).toBe("png");
		expect(Buffer.from(shot.dataBase64, "base64").toString("utf8")).toBe("fake-png-bytes");
	});
});
