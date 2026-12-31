import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createWebAppAssetsHandler } from "../dist/web-app-assets.js";

function httpGet(port, reqPath) {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				hostname: "127.0.0.1",
				port,
				method: "GET",
				path: reqPath,
				headers: {
					host: `127.0.0.1:${port}`,
				},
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

describe("web-app-assets same-origin framing headers", () => {
	let tmpRoot;
	let server;
	let port;

	before(async () => {
		tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "naia-webapp-framing-"));
		const distDir = path.join(tmpRoot, "dist-web");
		const hostedSampleDir = path.join(distDir, "hosted-apps", "sample");
		fs.mkdirSync(hostedSampleDir, { recursive: true });
		fs.writeFileSync(
			path.join(distDir, "index.html"),
			"<!doctype html><html><body>shell</body></html>",
			"utf8",
		);
		fs.writeFileSync(
			path.join(distDir, "paid-app-frame.html"),
			"<!doctype html><html><body>paid-frame</body></html>",
			"utf8",
		);
		fs.writeFileSync(
			path.join(hostedSampleDir, "index.html"),
			"<!doctype html><html><body>hosted-sample</body></html>",
			"utf8",
		);

		let boundPort = 0;
		const handler = createWebAppAssetsHandler({
			webDistDir: distDir,
			getBoundPort: () => boundPort,
		});

		server = http.createServer((req, res) => {
			void handler(req, res);
		});

		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const addr = server.address();
				boundPort = typeof addr === "object" && addr ? addr.port : 0;
				port = boundPort;
				resolve();
			});
		});
	});

	after(async () => {
		if (server) {
			await new Promise((resolve) => server.close(() => resolve()));
		}
		if (tmpRoot && fs.existsSync(tmpRoot)) {
			fs.rmSync(tmpRoot, { recursive: true, force: true });
		}
	});

	it("keeps X-Frame-Options: DENY and frame-ancestors 'none' on /app and /app/local-bridge", async () => {
		for (const reqPath of ["/app", "/app/local-bridge"]) {
			const res = await httpGet(port, reqPath);
			assert.equal(res.status, 200, `Expected 200 for ${reqPath}`);
			assert.equal(
				res.headers["x-frame-options"],
				"DENY",
				`Expected X-Frame-Options: DENY for ${reqPath}`,
			);
			assert.match(
				String(res.headers["content-security-policy"] ?? ""),
				/frame-ancestors 'none'/,
				`Expected frame-ancestors 'none' for ${reqPath}`,
			);
		}
	});

	it("emits X-Frame-Options: SAMEORIGIN and frame-ancestors 'self' for hosted-apps/* and paid-app-frame.html", async () => {
		for (const reqPath of [
			"/app/hosted-apps/sample/index.html",
			"/hosted-apps/sample/index.html",
			"/app/paid-app-frame.html",
		]) {
			const res = await httpGet(port, reqPath);
			assert.equal(res.status, 200, `Expected 200 for ${reqPath}`);
			assert.equal(
				res.headers["x-frame-options"],
				"SAMEORIGIN",
				`Expected X-Frame-Options: SAMEORIGIN for ${reqPath}`,
			);
			assert.match(
				String(res.headers["content-security-policy"] ?? ""),
				/frame-ancestors 'self'/,
				`Expected frame-ancestors 'self' for ${reqPath}`,
			);
		}
	});

	it("blocks traversal attempts like /app/hosted-apps/../index.html with 403 and strict DENY headers", async () => {
		const res = await httpGet(port, "/app/hosted-apps/../index.html");
		assert.equal(res.status, 403);
		assert.equal(res.headers["x-frame-options"], "DENY");
		assert.match(
			String(res.headers["content-security-policy"] ?? ""),
			/frame-ancestors 'none'/,
		);
	});
});
