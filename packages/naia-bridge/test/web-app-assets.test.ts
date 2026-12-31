import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseArgs } from "../bin/naia-bridge.mjs";
import { createBridgeServer } from "../src/server.js";
import { createWebAppAssetsHandler } from "../src/web-app-assets.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function createDistFixture(): { distDir: string; outsideFile: string } {
	const root = makeTempDir("naia-webapp-test-");
	const distDir = path.join(root, "dist-web");
	const assetsDir = path.join(distDir, "assets");
	const brandDir = path.join(distDir, "brand");
	fs.mkdirSync(assetsDir, { recursive: true });
	fs.mkdirSync(brandDir, { recursive: true });
	fs.writeFileSync(
		path.join(distDir, "index.html"),
		[
			"<!doctype html><html><head>",
			"<title>Naia Offline</title>",
			'<link rel="manifest" href="/manifest.webmanifest" />',
			'<link rel="icon" type="image/webp" href="/brand/naia-favicon.webp" />',
			'<script type="module" src="/assets/index-a1b2c3d4.js"></script>',
			"</head><body><div id='root'>ok</div></body></html>",
		].join(""),
		"utf8",
	);
	fs.writeFileSync(
		path.join(assetsDir, "index-a1b2c3d4.js"),
		"export const booted = true;\n",
		"utf8",
	);
	fs.writeFileSync(
		path.join(assetsDir, "app-abc12345.js"),
		"export const version = 'offline';\n",
		"utf8",
	);
	fs.writeFileSync(
		path.join(assetsDir, "style-deadbeef.css"),
		"body { color: #111; }\n",
		"utf8",
	);
	fs.writeFileSync(
		path.join(distDir, "manifest.webmanifest"),
		JSON.stringify({ name: "Naia", short_name: "Naia" }),
		"utf8",
	);
	fs.writeFileSync(
		path.join(brandDir, "naia-favicon.webp"),
		Buffer.from("RIFF\x00\x00\x00\x00WEBP"),
	);
	fs.writeFileSync(
		path.join(distDir, ".env"),
		"SECRET=should-never-be-served\n",
		"utf8",
	);
	const outsideFile = path.join(root, "outside-secret.txt");
	fs.writeFileSync(outsideFile, "OUTSIDE_SECRET", "utf8");
	fs.symlinkSync(outsideFile, path.join(distDir, "escape.txt"));
	return { distDir, outsideFile };
}

function rawHttpRequest(opts: {
	port: number;
	method?: string;
	path: string;
	headers?: Record<string, string>;
}): Promise<{
	status: number;
	headers: http.IncomingHttpHeaders;
	body: string;
}> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				hostname: "127.0.0.1",
				port: opts.port,
				method: opts.method ?? "GET",
				path: opts.path,
				headers: opts.headers,
			},
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => {
					body += chunk;
				});
				res.on("end", () => {
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body,
					});
				});
			},
		);
		req.on("error", reject);
		req.end();
	});
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && fs.existsSync(dir)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("createWebAppAssetsHandler", () => {
	it("validates webDistDir and index.html eagerly", () => {
		const missingDir = path.join(os.tmpdir(), "naia-nonexistent-dist-dir-xyz");
		expect(() =>
			createWebAppAssetsHandler({ webDistDir: missingDir, getBoundPort: () => 3940 }),
		).toThrow();

		const emptyDir = makeTempDir("naia-webapp-empty-");
		expect(() =>
			createWebAppAssetsHandler({ webDistDir: emptyDir, getBoundPort: () => 3940 }),
		).toThrow(/index\.html/);
	});

	it("serves /app, /app/, SPA fallback routes, fingerprinted assets, HEAD, and 404 for missing assets", async () => {
		const { distDir } = createDistFixture();
		const stateDir = makeTempDir("naia-bridge-state-");
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir: stateDir,
			workspaceAllow: [stateDir],
			webDistDir: distDir,
		});

		try {
			// /app
			const r1 = await rawHttpRequest({ port: handle.port, path: "/app" });
			expect(r1.status).toBe(200);
			expect(r1.headers["content-type"]).toBe("text/html; charset=utf-8");
			expect(r1.headers["cache-control"]).toBe("no-cache");
			expect(r1.headers["x-content-type-options"]).toBe("nosniff");
			expect(r1.headers["x-frame-options"]).toBe("DENY");
			expect(r1.headers["referrer-policy"]).toBe("no-referrer");
			expect(r1.headers["content-security-policy"]).toContain("wasm-unsafe-eval");
			expect(r1.body).toContain("Naia Offline");

			// /app/
			const r2 = await rawHttpRequest({ port: handle.port, path: "/app/" });
			expect(r2.status).toBe(200);
			expect(r2.body).toContain("Naia Offline");

			// SPA fallback /app/local-bridge
			const r3 = await rawHttpRequest({
				port: handle.port,
				path: "/app/local-bridge",
			});
			expect(r3.status).toBe(200);
			expect(r3.headers["content-type"]).toBe("text/html; charset=utf-8");
			expect(r3.headers["cache-control"]).toBe("no-cache");
			expect(r3.body).toContain("Naia Offline");

			// Fingerprinted JS asset
			const r4 = await rawHttpRequest({
				port: handle.port,
				path: "/app/assets/app-abc12345.js",
			});
			expect(r4.status).toBe(200);
			expect(r4.headers["content-type"]).toBe("text/javascript; charset=utf-8");
			expect(r4.headers["cache-control"]).toBe(
				"public, max-age=31536000, immutable",
			);
			expect(r4.body).toContain("offline");

			// Missing asset with extension returns 404 (not SPA fallback)
			const r5 = await rawHttpRequest({
				port: handle.port,
				path: "/app/assets/missing.js",
			});
			expect(r5.status).toBe(404);
			expect(JSON.parse(r5.body)).toEqual({ error: "not_found" });

			// HEAD request returns 200 with empty body and Content-Length
			const r6 = await rawHttpRequest({
				port: handle.port,
				method: "HEAD",
				path: "/app/assets/app-abc12345.js",
			});
			expect(r6.status).toBe(200);
			expect(r6.body).toBe("");
			expect(Number(r6.headers["content-length"])).toBeGreaterThan(0);

			// Same-origin loopback requests are allowed on API routes
			const healthRes = await rawHttpRequest({
				port: handle.port,
				path: "/health",
				headers: {
					Origin: `http://127.0.0.1:${handle.port}`,
				},
			});
			expect(healthRes.status).toBe(200);
			expect(healthRes.headers["access-control-allow-origin"]).toBe(
				`http://127.0.0.1:${handle.port}`,
			);

			// /v1/health still reaches the bridge API (never intercepted)
			const v1HealthRes = await rawHttpRequest({
				port: handle.port,
				path: "/v1/health",
			});
			expect(v1HealthRes.status).toBe(200);
			expect(JSON.parse(v1HealthRes.body)).toMatchObject({ ok: true });

			// Parse root-relative src= and href= asset URLs from /app HTML and verify every asset loads with exact MIME
			const refUrls = Array.from(
				r1.body.matchAll(/\b(?:src|href)="([^"]+)"/g),
				(m) => m[1],
			);
			expect(refUrls).toEqual([
				"/manifest.webmanifest",
				"/brand/naia-favicon.webp",
				"/assets/index-a1b2c3d4.js",
			]);

			const expectedMime: Record<string, string> = {
				"/manifest.webmanifest": "application/manifest+json; charset=utf-8",
				"/brand/naia-favicon.webp": "image/webp",
				"/assets/index-a1b2c3d4.js": "text/javascript; charset=utf-8",
			};
			for (const assetUrl of refUrls) {
				const assetRes = await rawHttpRequest({
					port: handle.port,
					path: assetUrl,
				});
				expect(assetRes.status, assetUrl).toBe(200);
				expect(assetRes.headers["content-type"], assetUrl).toBe(
					expectedMime[assetUrl],
				);
			}

			// Missing root-level assets return 404 (never SPA fallback outside /app)
			const missingRootAsset = await rawHttpRequest({
				port: handle.port,
				path: "/assets/missing.js",
			});
			expect(missingRootAsset.status).toBe(404);
			expect(JSON.parse(missingRootAsset.body)).toEqual({ error: "not_found" });

			const missingBrandAsset = await rawHttpRequest({
				port: handle.port,
				path: "/brand/missing.webp",
			});
			expect(missingBrandAsset.status).toBe(404);
			expect(JSON.parse(missingBrandAsset.body)).toEqual({ error: "not_found" });
		} finally {
			await handle.close();
		}
	});

	it("rejects traversal, dotfiles, symlink escapes, auth plane violations, query tokens, bad Host, and POST", async () => {
		const { distDir } = createDistFixture();
		const stateDir = makeTempDir("naia-bridge-sec-");
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir: stateDir,
			workspaceAllow: [stateDir],
			webDistDir: distDir,
		});

		try {
			// Path traversal (.. and %2e%2e)
			const trav1 = await rawHttpRequest({
				port: handle.port,
				path: "/app/../outside-secret.txt",
			});
			expect(trav1.status).toBe(403);
			expect(JSON.parse(trav1.body)).toEqual({ error: "invalid_path" });

			const trav2 = await rawHttpRequest({
				port: handle.port,
				path: "/app/%2e%2e/outside-secret.txt",
			});
			expect(trav2.status).toBe(403);
			expect(JSON.parse(trav2.body)).toEqual({ error: "invalid_path" });

			// Dotfile
			const dotfile = await rawHttpRequest({
				port: handle.port,
				path: "/app/.env",
			});
			expect(dotfile.status).toBe(403);
			expect(JSON.parse(dotfile.body)).toEqual({ error: "invalid_path" });

			// Symlink escape
			const symlinkRes = await rawHttpRequest({
				port: handle.port,
				path: "/app/escape.txt",
			});
			expect(symlinkRes.status).toBe(403);
			expect(JSON.parse(symlinkRes.body)).toEqual({ error: "invalid_path" });

			// Authorization header rejected (wrong auth plane)
			const authRes = await rawHttpRequest({
				port: handle.port,
				path: "/app",
				headers: { Authorization: "Bearer some-secret-token" },
			});
			expect(authRes.status).toBe(403);
			expect(JSON.parse(authRes.body)).toEqual({ error: "wrong_auth_plane" });

			// ?token= and ?code= rejected
			const tokenRes = await rawHttpRequest({
				port: handle.port,
				path: "/app?token=abc",
			});
			expect(tokenRes.status).toBe(401);
			expect(JSON.parse(tokenRes.body)).toEqual({
				error: "query_token_forbidden",
			});

			const codeRes = await rawHttpRequest({
				port: handle.port,
				path: "/app?code=123456",
			});
			expect(codeRes.status).toBe(401);
			expect(JSON.parse(codeRes.body)).toEqual({
				error: "query_token_forbidden",
			});

			// Invalid Host header rejected
			const hostRes = await rawHttpRequest({
				port: handle.port,
				path: "/app",
				headers: { Host: "evil.example.com:3940" },
			});
			expect(hostRes.status).toBe(403);
			expect(JSON.parse(hostRes.body)).toEqual({ error: "invalid_host" });

			// POST rejected with 405
			const postRes = await rawHttpRequest({
				port: handle.port,
				method: "POST",
				path: "/app",
			});
			expect(postRes.status).toBe(405);
			expect(JSON.parse(postRes.body)).toEqual({ error: "method_not_allowed" });

			// Root-level traversal, dotfile, and symlink escapes are blocked
			const rootDotfile = await rawHttpRequest({
				port: handle.port,
				path: "/.env",
			});
			expect(rootDotfile.status).toBe(403);
			expect(JSON.parse(rootDotfile.body)).toEqual({ error: "invalid_path" });

			const rootTraversal = await rawHttpRequest({
				port: handle.port,
				path: "/../secret",
			});
			expect(rootTraversal.status).toBe(403);
			expect(JSON.parse(rootTraversal.body)).toEqual({ error: "invalid_path" });

			const rootEncodedTraversal = await rawHttpRequest({
				port: handle.port,
				path: "/%2e%2e/secret",
			});
			expect(rootEncodedTraversal.status).toBe(403);
			expect(JSON.parse(rootEncodedTraversal.body)).toEqual({
				error: "invalid_path",
			});

			const rootSymlink = await rawHttpRequest({
				port: handle.port,
				path: "/escape.txt",
			});
			expect(rootSymlink.status).toBe(403);
			expect(JSON.parse(rootSymlink.body)).toEqual({ error: "invalid_path" });
		} finally {
			await handle.close();
		}
	});

	it("rejects non-loopback remoteAddress with 403 loopback_only", async () => {
		const { distDir } = createDistFixture();
		const handler = createWebAppAssetsHandler({
			webDistDir: distDir,
			getBoundPort: () => 3940,
		});

		let statusCode = 0;
		let body = "";
		const fakeReq = {
			method: "GET",
			url: "/app",
			headers: { host: "127.0.0.1:3940" },
			socket: { remoteAddress: "192.168.1.50" },
		} as unknown as http.IncomingMessage;
		const fakeRes = {
			headersSent: false,
			setHeader: () => {},
			writeHead: (code: number) => {
				statusCode = code;
			},
			end: (chunk?: string) => {
				body = chunk ?? "";
			},
		} as unknown as http.ServerResponse;

		await handler(fakeReq, fakeRes);
		expect(statusCode).toBe(403);
		expect(JSON.parse(body)).toEqual({ error: "loopback_only" });
	});
});

describe("naia-bridge CLI --web-dist-dir and --offline", () => {
	it("parses --web-dist-dir, NAIA_BRIDGE_WEB_DIST_DIR, and --offline flags", () => {
		const envParsed = parseArgs([], {
			NAIA_BRIDGE_WEB_DIST_DIR: "/tmp/dist-web",
		});
		expect(envParsed.webDistDir).toBe("/tmp/dist-web");
		expect(envParsed.offline).toBe(false);

		const offlineParsed = parseArgs(
			["--web-dist-dir", "/tmp/my-web", "--offline"],
			{},
		);
		expect(offlineParsed.webDistDir).toBe("/tmp/my-web");
		expect(offlineParsed.offline).toBe(true);
		expect(offlineParsed.relayEnabled).toBe(false);
		expect(offlineParsed.relayUrl).toBe("");

		const offlineWithRelay = parseArgs(["--offline", "--relay"], {});
		expect(offlineWithRelay.offline).toBe(true);
		expect(offlineWithRelay.relayEnabled).toBe(true);

		const offlineWithRelayUrlOnly = parseArgs(
			["--offline", "--relay-url", "wss://example.org"],
			{},
		);
		expect(offlineWithRelayUrlOnly.offline).toBe(true);
		expect(offlineWithRelayUrlOnly.relayEnabled).toBe(false);
		expect(offlineWithRelayUrlOnly.relayUrl).toBe("");

		const offlineWithExplicitRelayAndUrl = parseArgs(
			["--offline", "--relay", "--relay-url", "wss://example.org"],
			{},
		);
		expect(offlineWithExplicitRelayAndUrl.offline).toBe(true);
		expect(offlineWithExplicitRelayAndUrl.relayEnabled).toBe(true);
		expect(offlineWithExplicitRelayAndUrl.relayUrl).toBe("wss://example.org");
	});

	it("makes zero outbound TCP connections when started with --offline --relay-url <probe>", async () => {
		const { distDir } = createDistFixture();
		const stateDir = makeTempDir("naia-bridge-cli-offline-probe-");
		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");

		let probeConnectionCount = 0;
		const probeServer = net.createServer((socket) => {
			probeConnectionCount += 1;
			socket.destroy();
		});
		await new Promise<void>((resolve) => {
			probeServer.listen(0, "127.0.0.1", () => resolve());
		});
		const probeAddr = probeServer.address();
		const probePort =
			typeof probeAddr === "object" && probeAddr ? probeAddr.port : 0;
		expect(probePort).toBeGreaterThan(0);

		const child = spawn(
			process.execPath,
			[
				binPath,
				"--no-interactive",
				"--no-open",
				"--offline",
				"--relay-url",
				`ws://127.0.0.1:${probePort}`,
				"--web-dist-dir",
				distDir,
				"--host",
				"127.0.0.1",
				"--port",
				"0",
				"--state-dir",
				stateDir,
				"--workspace-allow",
				stateDir,
				"--print-ready-json",
			],
			{ stdio: ["pipe", "pipe", "pipe"] },
		);

		try {
			const ready = await new Promise<{
				port: number;
				connectUrl: string;
			}>((resolve, reject) => {
				let stdout = "";
				let stderr = "";
				const timer = setTimeout(() => {
					reject(
						new Error(
							`Timed out waiting for ready JSON. stdout=${stdout} stderr=${stderr}`,
						),
					);
				}, 10000);
				child.stdout.setEncoding("utf8");
				child.stderr.setEncoding("utf8");
				child.stderr.on("data", (c: string) => {
					stderr += c;
				});
				child.stdout.on("data", (chunk: string) => {
					stdout += chunk;
					const nl = stdout.indexOf("\n");
					if (nl >= 0) {
						clearTimeout(timer);
						resolve(JSON.parse(stdout.slice(0, nl)));
					}
				});
				child.on("error", (err) => {
					clearTimeout(timer);
					reject(err);
				});
			});

			const appRes = await rawHttpRequest({ port: ready.port, path: "/app" });
			expect(appRes.status).toBe(200);
			expect(ready.connectUrl).not.toContain("relay=");

			await new Promise((r) => setTimeout(r, 300));
			expect(probeConnectionCount).toBe(0);
		} finally {
			child.stdin.end();
			await new Promise<void>((resolve) => {
				const killTimer = setTimeout(() => {
					child.kill("SIGKILL");
					resolve();
				}, 3000);
				child.once("close", () => {
					clearTimeout(killTimer);
					resolve();
				});
			});
			await new Promise<void>((resolve) => {
				probeServer.close(() => resolve());
			});
		}
	});

	it("starts with --web-dist-dir + --offline + --print-ready-json and serves /app over loopback", async () => {
		const { distDir } = createDistFixture();
		const stateDir = makeTempDir("naia-bridge-cli-offline-");
		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");

		const child = spawn(
			process.execPath,
			[
				binPath,
				"--port",
				"0",
				"--state-dir",
				stateDir,
				"--workspace-allow",
				stateDir,
				"--web-dist-dir",
				distDir,
				"--offline",
				"--print-ready-json",
			],
			{ stdio: ["pipe", "pipe", "pipe"] },
		);

		try {
			const ready = await new Promise<{
				port: number;
				connectUrl: string;
				pairingCode: string;
			}>((resolve, reject) => {
				let stdout = "";
				let stderr = "";
				const timer = setTimeout(() => {
					reject(
						new Error(
							`Timed out waiting for ready JSON. stdout=${stdout} stderr=${stderr}`,
						),
					);
				}, 10000);
				child.stdout.setEncoding("utf8");
				child.stderr.setEncoding("utf8");
				child.stderr.on("data", (c: string) => {
					stderr += c;
				});
				child.stdout.on("data", (chunk: string) => {
					stdout += chunk;
					const nl = stdout.indexOf("\n");
					if (nl >= 0) {
						clearTimeout(timer);
						resolve(JSON.parse(stdout.slice(0, nl)));
					}
				});
				child.on("error", (err) => {
					clearTimeout(timer);
					reject(err);
				});
			});

			expect(ready.port).toBeGreaterThan(0);
			expect(ready.connectUrl).toMatch(
				new RegExp(
					`^http://127\\.0\\.0\\.1:${ready.port}/app#naia-bridge\\?url=`,
				),
			);
			expect(ready.connectUrl).not.toContain("relay=");

			const appRes = await rawHttpRequest({ port: ready.port, path: "/app" });
			expect(appRes.status).toBe(200);
			expect(appRes.body).toContain("Naia Offline");

			const assetRes = await rawHttpRequest({
				port: ready.port,
				path: "/app/assets/app-abc12345.js",
			});
			expect(assetRes.status).toBe(200);
			expect(assetRes.body).toContain("offline");
		} finally {
			child.stdin.end();
			await new Promise<void>((resolve) => {
				const killTimer = setTimeout(() => {
					child.kill("SIGKILL");
					resolve();
				}, 3000);
				child.once("close", () => {
					clearTimeout(killTimer);
					resolve();
				});
			});
		}
	});
});
