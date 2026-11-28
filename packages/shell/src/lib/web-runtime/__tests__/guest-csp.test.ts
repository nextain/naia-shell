import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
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
});
