import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	createAccountRequestVerifier,
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	hashPairingCode,
	loadOrCreateBridgeIdentity,
} from "../../naia-bridge/dist/index.js";

const OUT_DIR =
	process.env.NAIA_BRIDGE_UT_OUT_DIR || path.join(os.tmpdir(), "naia-bridge-auto-master-ut");
const DIST_WEB = path.resolve(import.meta.dirname, "../dist-web");
const TOKEN_A = "naia-ut-token-alice-1227";
const MODEL_ID = "alpha-glimmer-v5";

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".ico": "image/x-icon",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".webm": "video/webm",
	".mp4": "video/mp4",
	".onnx": "application/octet-stream",
};

async function startMockVerifier() {
	const srv = http.createServer((req, res) => {
		const auth = (req.headers.authorization ?? "").trim();
		if (auth === `Bearer ${TOKEN_A}`) {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ id: "acct-alice-ut", accountId: "acct-alice-ut" }));
			return;
		}
		res.writeHead(401, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "unauthorized" }));
	});
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const addr = srv.address();
	const port = typeof addr === "object" && addr ? addr.port : 0;
	return {
		url: `http://127.0.0.1:${port}/v1/auth/me`,
		close: () => new Promise<void>((r) => srv.close(() => r())),
	};
}

async function startMockLocalOpenAi() {
	const srv = http.createServer(async (req, res) => {
		const url = req.url ?? "/";
		if (req.method === "GET" && url.endsWith("/v1/models")) {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ object: "list", data: [{ id: MODEL_ID, object: "model" }] }));
			return;
		}
		if (req.method === "POST" && url.endsWith("/v1/chat/completions")) {
			res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
			res.write(
				`data: ${JSON.stringify({
					id: "ut-1",
					choices: [{ index: 0, delta: { content: `Hello from ${MODEL_ID}` }, finish_reason: "stop" }],
				})}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const addr = srv.address();
	const port = typeof addr === "object" && addr ? addr.port : 0;
	return {
		baseUrl: `http://127.0.0.1:${port}`,
		close: () => new Promise<void>((r) => srv.close(() => r())),
	};
}

async function startStaticAppServer() {
	const srv = http.createServer(async (req, res) => {
		const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
		const pathname = decodeURIComponent(reqUrl.pathname);
		if (pathname === "/" || pathname === "/app") {
			res.writeHead(302, { Location: "/app/" });
			res.end();
			return;
		}
		const rel = pathname.startsWith("/app/")
			? pathname.slice("/app/".length) || "index.html"
			: pathname.replace(/^\/+/, "") || "index.html";
		let filePath = path.join(DIST_WEB, rel);
		try {
			const st = await fs.stat(filePath);
			if (st.isDirectory()) filePath = path.join(filePath, "index.html");
		} catch {
			if (path.extname(rel)) {
				res.writeHead(404);
				res.end("Not Found");
				return;
			}
			filePath = path.join(DIST_WEB, "index.html");
		}
		try {
			const data = await fs.readFile(filePath);
			const ext = path.extname(filePath).toLowerCase();
			res.writeHead(200, {
				"Content-Type": MIME[ext] || "application/octet-stream",
				"Cache-Control": "no-store",
			});
			res.end(data);
		} catch {
			res.writeHead(404);
			res.end("Not Found");
		}
	});
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const addr = srv.address();
	const port = typeof addr === "object" && addr ? addr.port : 0;
	return {
		port,
		origin: `http://127.0.0.1:${port}`,
		url: `http://127.0.0.1:${port}/app/`,
		close: () => new Promise<void>((r) => srv.close(() => r())),
	};
}

test("1-Account 1-Bridge one-click connect, relay mode hides local HTTP URL, and 1440x900 + 390x844 layout", async ({
	browser,
}) => {
	await fs.mkdir(OUT_DIR, { recursive: true });
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-ut-1227-"));
	const logs: string[] = [];
	const log = (msg: string) => {
		logs.push(`[${new Date().toISOString()}] ${msg}`);
	};

	const verifier = await startMockVerifier();
	const mockLlm = await startMockLocalOpenAi();
	const staticApp = await startStaticAppServer();
	const relay = await createRelayServer({
		host: "127.0.0.1",
		port: 0,
		extraAllowedOrigins: [staticApp.origin],
		verifyAccountRequest: createAccountRequestVerifier(verifier.url),
	});

	const stateDir = path.join(tmpDir, "pc-state");
	const wsDir = path.join(tmpDir, "pc-ws");
	await fs.mkdir(wsDir, { recursive: true });
	const identity = await loadOrCreateBridgeIdentity(stateDir);
	const bridge = await createBridgeServer({
		host: "127.0.0.1",
		port: 0,
		stateDir,
		workspaceDir: wsDir,
		workspaceAllow: [wsDir],
		identity,
		localLlmProviders: [{ id: "llama.cpp", name: "llama.cpp", endpoint: mockLlm.baseUrl }],
	});
	const relayClient = createRelayBridgeClient({
		relayUrl: relay.url,
		bridgeId: identity.bridgeId,
		identity,
		accountToken: TOKEN_A,
		role: "auto",
		deviceName: "Workstation-PC",
		platform: "pc",
		pairingStore: bridge.pairingStore,
		executionManager: bridge.executionManager,
		pairingCodeHash: hashPairingCode(bridge.pairingCode),
		localBaseUrl: `http://127.0.0.1:${bridge.port}`,
		heartbeatIntervalMs: 0,
	});
	await relayClient.ready;
	log(`Live stack ready: app=${staticApp.url} relay=${relay.url} bridge=${identity.bridgeId}`);

	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];
	const failedNetworkAssets: string[] = [];
	const statusCodes: number[] = [];
	const screenshots: string[] = [];

	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		locale: "ko-KR",
	});
	const page = await context.newPage();

	try {
		page.on("console", (msg) => {
			if (msg.type() === "error") {
				const text = msg.text();
				if (text.startsWith("[shell-compat diag]")) return;
				consoleErrors.push(text);
			}
		});
		page.on("pageerror", (err) => {
			pageErrors.push(err.message || String(err));
		});
		page.on("requestfailed", (req) => {
			const url = req.url();
			if (url.startsWith(staticApp.origin) || url.includes("/v1/account/")) {
				failedNetworkAssets.push(`${req.method()} ${url}: ${req.failure()?.errorText}`);
			}
		});
		page.on("response", (res) => {
			const url = res.url();
			if (url.startsWith(staticApp.origin) || url.includes("/v1/account/")) {
				statusCodes.push(res.status());
				if (res.status() >= 400) {
					failedNetworkAssets.push(`HTTP ${res.status()} ${url}`);
				}
			}
		});

		await page.route("https://**/*", async (route) => {
			const reqUrl = route.request().url();
			if (reqUrl.includes("/v1/account/")) {
				const parsed = new URL(reqUrl);
				const target = `http://127.0.0.1:${relay.port}${parsed.pathname}${parsed.search}`;
				const headers: Record<string, string> = { ...route.request().headers() };
				delete headers.host;
				const upstream = await fetch(target, {
					method: route.request().method(),
					headers,
					body: route.request().postData() ?? undefined,
				});
				const body = await upstream.text();
				await route.fulfill({
					status: upstream.status,
					headers: {
						"content-type": upstream.headers.get("content-type") || "application/json",
						"access-control-allow-origin": staticApp.origin,
					},
					body,
				});
				return;
			}
			if (reqUrl.includes("/v1/models")) {
				await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: [] }) });
				return;
			}
			if (reqUrl.includes("/api/auth/session") || reqUrl.includes("/api/gateway/web-key")) {
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({ authenticated: true, key: TOKEN_A, userId: "acct-alice-ut" }),
				});
				return;
			}
			if (reqUrl.includes("/v1/credits") || reqUrl.includes("/v1/balance") || reqUrl.includes("/v1/billing")) {
				await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ credits: 1000, balance: 1000 }) });
				return;
			}
			if (reqUrl.includes("/v1/telemetry")) {
				await route.fulfill({ status: 204, body: "" });
				return;
			}
			await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
		});

		await page.addInitScript(
			({ token }) => {
				localStorage.setItem("naia-remote-key", token);
				localStorage.setItem("naia-remote-user-id", "acct-alice-ut");
				localStorage.setItem("naia-locale", "ko");
				localStorage.setItem("naia-onboarding-done", "true");
				localStorage.setItem("naia-usage-consent-v1", '{"enabled":false,"epoch":"ut"}');
				localStorage.setItem(
					"naia-config",
					JSON.stringify({ onboardingComplete: true, locale: "ko", provider: "naia" }),
				);
				localStorage.removeItem("naia-local-bridge-config");
				localStorage.removeItem("naia-local-bridge-token");
				sessionStorage.removeItem("naia-local-bridge-token");
			},
			{ token: TOKEN_A },
		);

		log("Navigating to built web app /app/ as fresh logged-in laptop user (Account A)");
		await page.goto(staticApp.url, { waitUntil: "networkidle", timeout: 30_000 });

		// Open Settings ("설정") from the web shell home/app bar
		const settingsBtn = page
			.locator('button.app-bar-settings, button:has-text("설정")')
			.first();
		await expect(settingsBtn).toBeVisible({ timeout: 15_000 });
		await settingsBtn.click();
		log('Clicked Settings ("설정")');

		// Navigate to General ("일반") -> Local Connection ("로컬 연결")
		const generalTab = page.locator('button:has-text("일반")').first();
		await expect(generalTab).toBeVisible({ timeout: 15_000 });
		await generalTab.click();
		log('Clicked "일반" (General) settings category');
		const localConnBtn = page.locator('button:has-text("로컬 연결")').first();
		await expect(localConnBtn).toBeVisible({ timeout: 15_000 });
		await localConnBtn.click();
		log('Clicked "로컬 연결" (Local Connection) settings row');

		const quickCard = page.locator('[data-testid="account-bridge-quick-connect"]');
		await expect(quickCard).toBeVisible({ timeout: 15_000 });
		await expect(quickCard).toContainText("Workstation-PC");
		await expect(quickCard).toContainText("온라인");
		await expect(quickCard).toContainText("활성 마스터");
		await expect(quickCard).toContainText("이 디바이스 환경으로 바로 연결");
		log("Verified account-bridge-quick-connect card with Workstation-PC (Online, Active Master)");

		const shotBefore = path.join(OUT_DIR, "desktop-1440-before-connect.png");
		await page.screenshot({ path: shotBefore, fullPage: true });
		screenshots.push(shotBefore);

		// Click 1-click connect CTA (ZERO manual code/ID entry!)
		await page.locator('[data-testid="account-bridge-connect-btn"]').click();
		log("Clicked account-bridge-connect-btn (zero manual code/ID)");

		await page.waitForFunction(
			() => {
				const cfgRaw = localStorage.getItem("naia-local-bridge-config");
				const tok =
					localStorage.getItem("naia-local-bridge-token") ||
					sessionStorage.getItem("naia-local-bridge-token");
				if (!cfgRaw || !tok) return false;
				const cfg = JSON.parse(cfgRaw) as { transportMode?: string; bridgeId?: string };
				return cfg.transportMode === "relay" && Boolean(cfg.bridgeId);
			},
			null,
			{ timeout: 15_000 },
		);
		await page.waitForTimeout(500);

		// Verify #local-bridge-url (http://127.0.0.1:3940) is HIDDEN in relay mode
		const localUrlCount = await page.locator('[data-testid="local-bridge-url"]').count();
		expect(localUrlCount).toBe(0);
		log("Verified #local-bridge-url is hidden in relay mode");

		// Probe connected remote AI PC bridge over live WSS relay
		const probeBtn = page.locator('[data-testid="local-bridge-probe-btn"]');
		if ((await probeBtn.count()) > 0 && (await probeBtn.isVisible())) {
			await probeBtn.click();
			await page.waitForTimeout(500);
		}
		const healthText = await page
			.locator('[data-testid="local-bridge-health-status"]')
			.innerText()
			.catch(() => "");
		log(`Connected relay health text: ${healthText}`);

		const desktopOverflow = await page.evaluate(
			() => document.documentElement.scrollWidth > window.innerWidth + 1,
		);
		const shotDesktop = path.join(OUT_DIR, "desktop-1440-connected.png");
		await page.screenshot({ path: shotDesktop, fullPage: true });
		screenshots.push(shotDesktop);

		await page.setViewportSize({ width: 390, height: 844 });
		await page.waitForTimeout(400);
		const mobileOverflow = await page.evaluate(
			() => document.documentElement.scrollWidth > window.innerWidth + 1,
		);
		const shotMobile = path.join(OUT_DIR, "mobile-390-connected.png");
		await page.screenshot({ path: shotMobile, fullPage: true });
		screenshots.push(shotMobile);

		const evidence = {
			timestamp: new Date().toISOString(),
			statusCodes: [...new Set(statusCodes)],
			execLog: logs.join("\n"),
			screenshots,
			jsBundleGrepOnly: false,
			consoleErrors,
			pageErrors,
			failedNetworkAssets,
			assertions: {
				accountBridgeCardVisible: true,
				deviceNameRendered: "Workstation-PC",
				oneClickZeroCodeConnectSucceeded: true,
				localUrlHiddenInRelayMode: localUrlCount === 0,
				healthText,
				bridgeId: identity.bridgeId,
				mockModelId: MODEL_ID,
			},
			viewports: {
				desktop: { width: 1440, height: 900, horizontalOverflow: desktopOverflow },
				mobile: { width: 390, height: 844, horizontalOverflow: mobileOverflow },
			},
		};
		await fs.writeFile(path.join(OUT_DIR, "evidence.json"), JSON.stringify(evidence, null, 2));

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
		expect(failedNetworkAssets).toEqual([]);
		expect(desktopOverflow).toBe(false);
		expect(mobileOverflow).toBe(false);
	} finally {
		await context.close();
		await relayClient.close();
		await bridge.close();
		await relay.close();
		await staticApp.close();
		await mockLlm.close();
		await verifier.close();
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});
