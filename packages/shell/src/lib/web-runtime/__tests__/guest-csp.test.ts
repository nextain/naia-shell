import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	PAID_APP_FRAME_CSP,
	WEB_CSP,
	WEB_GUEST_CSP,
	cspForWebPath,
	createGuestCspMiddleware,
} from "../csp";

function scriptSrcTokens(csp: string): string[] {
	const directive = csp
		.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith("script-src "));
	return directive ? directive.split(/\s+/).slice(1) : [];
}

describe("guest engine CSP scope", () => {
	it("keeps the product CSP free of unsafe-eval", () => {
		expect(scriptSrcTokens(WEB_CSP)).not.toContain("'unsafe-eval'");
	});

	it("adds only unsafe-eval to the guest asset policy", () => {
		expect(scriptSrcTokens(WEB_GUEST_CSP)).toContain("'unsafe-eval'");
		expect(scriptSrcTokens(WEB_GUEST_CSP)).toContain("'wasm-unsafe-eval'");
		expect(WEB_GUEST_CSP.replace(" 'unsafe-eval'", "")).toBe(WEB_CSP);
	});

	it("selects the guest policy only under the codex-guest folder of the base", () => {
		expect(
			cspForWebPath("/app/codex-guest/vivari/assets/process-worker-x.js", "/app/"),
		).toBe(WEB_GUEST_CSP);
		expect(cspForWebPath("/app/codex-guest/guest.mjs?v=1", "/app/")).toBe(
			WEB_GUEST_CSP,
		);
		expect(cspForWebPath("/app/", "/app/")).toBe(WEB_CSP);
		expect(cspForWebPath("/app/assets/index-abc.js", "/app/")).toBe(WEB_CSP);
		expect(cspForWebPath("/codex-guest/guest.mjs", "/app/")).toBe(WEB_CSP);
		expect(cspForWebPath("/app/codex-guest/../index.html", "/app/")).toBe(
			WEB_CSP,
		);
		expect(cspForWebPath("/app/codex-guest/%2e%2e/index.html", "/app/")).toBe(
			WEB_CSP,
		);
		expect(cspForWebPath("/app/codex-guestx/a.js", "/app/")).toBe(WEB_CSP);
	});

	it("sets the guest header on guest assets and leaves other responses alone", () => {
		const middleware = createGuestCspMiddleware("/app/");
		const headers = new Map<string, string>();
		const res = { setHeader: (name: string, value: string) => headers.set(name, value) };
		let nextCalls = 0;
		middleware({ url: "/app/codex-guest/vivari/index.js" }, res, () => {
			nextCalls += 1;
		});
		expect(headers.get("Content-Security-Policy")).toBe(WEB_GUEST_CSP);
		headers.clear();
		middleware({ url: "/app/index.html" }, res, () => {
			nextCalls += 1;
		});
		expect(headers.size).toBe(0);
		expect(nextCalls).toBe(2);
	});

	it("keeps the guest header when a later static handler sets the product header", () => {
		const middleware = createGuestCspMiddleware("/app/");
		const headers = new Map<string, string>();
		const res = {
			setHeader: (name: string, value: string) => headers.set(name, value),
		};
		middleware({ url: "/app/codex-guest/vivari/index.js" }, res, () => {});
		res.setHeader("Content-Security-Policy", WEB_CSP);
		expect(headers.get("Content-Security-Policy")).toBe(WEB_GUEST_CSP);
		res.setHeader("Cache-Control", "no-cache");
		expect(headers.get("Cache-Control")).toBe("no-cache");
	});

	it("wires the guest middleware into the web preview server", () => {
		const config = readFileSync(
			resolve(__dirname, "../../../../vite.config.ts"),
			"utf8",
		);
		expect(config).toContain("createGuestCspMiddleware(server.config.base)");
		expect(config).toContain("webGuestCspPlugin()");
	});

	it("scopes PAID_APP_FRAME_CSP strictly to paid-app-frame.html without weakening WEB_CSP", () => {
		expect(scriptSrcTokens(WEB_CSP)).not.toContain("'unsafe-inline'");
		expect(PAID_APP_FRAME_CSP).toContain("connect-src 'none'");
		expect(PAID_APP_FRAME_CSP).toContain("frame-src 'none'");
		expect(PAID_APP_FRAME_CSP).toContain("base-uri 'none'");
		expect(PAID_APP_FRAME_CSP).toContain("frame-ancestors 'self'");
		expect(cspForWebPath("/app/paid-app-frame.html", "/app/")).toBe(
			PAID_APP_FRAME_CSP,
		);
		expect(cspForWebPath("/paid-app-frame.html", "/")).toBe(
			PAID_APP_FRAME_CSP,
		);
		expect(cspForWebPath("/paid-app-frame.html", "/app/")).toBe(WEB_CSP);
		expect(cspForWebPath("/app/paid-app-frame.html.bak", "/app/")).toBe(WEB_CSP);
		const frameHtml = readFileSync(
			resolve(__dirname, "../../../../public/paid-app-frame.html"),
			"utf8",
		);
		expect(frameHtml).not.toContain('postMessage(payload, "*")');
		expect(frameHtml).not.toContain("'*'");
		expect(frameHtml).not.toContain('\"*\"');
		expect(frameHtml).not.toContain("frame-ancestors");
	});

	it("allows stnaiapub83b29893 blob origin in WEB_CSP img-src while keeping PAID_APP_FRAME_CSP default-src none", () => {
		const imgSrc = WEB_CSP.split(";")
			.map((part) => part.trim())
			.find((part) => part.startsWith("img-src "));
		expect(imgSrc).toBeDefined();
		expect(imgSrc?.split(/\s+/).slice(1)).toContain(
			"https://stnaiapub83b29893.blob.core.windows.net",
		);
		expect(PAID_APP_FRAME_CSP).toContain("default-src 'none'");
		expect(PAID_APP_FRAME_CSP).not.toContain("stnaiapub83b29893");
	});
});
