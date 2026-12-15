// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { WEB_CSP, WEB_GUEST_CSP } from "../csp";
import {
	buildNaiaClarityMetaTag,
	injectNaiaClarityMeta,
	isValidClarityProjectId,
	resolveNaiaClarityProjectId,
} from "../clarity";

const SHELL_DIR = resolve(import.meta.dirname, "../../../..");
const CLARITY_SCRIPT = readFileSync(
	resolve(SHELL_DIR, "public/clarity.js"),
	"utf8",
);
const INDEX_HTML = readFileSync(resolve(SHELL_DIR, "index.html"), "utf8");

interface ClaritySandbox {
	win: Record<string, unknown> & {
		clarity?: { (...args: unknown[]): void; q?: unknown[][] };
	};
	appended: Record<string, unknown>[];
	fire: (type: string, event?: Record<string, unknown>) => void;
	store: Record<string, string>;
}

function runClarityInSandbox(
	url: string,
	opts: {
		metaContent?: string;
		consent?: string;
		tauri?: boolean;
		tauriInternals?: boolean;
	} = {},
): ClaritySandbox {
	const appended: Record<string, unknown>[] = [];
	const listeners = new Map<string, ((e?: unknown) => void)[]>();
	const store: Record<string, string> = {};
	if (opts.consent !== undefined) store.naia_cookie_consent = opts.consent;
	const meta =
		opts.metaContent === undefined
			? null
			: {
					getAttribute: (name: string) =>
						name === "content" ? opts.metaContent : null,
				};
	const fakeDoc = {
		querySelector: (sel: string) => {
			if (sel.includes("naia-clarity-id")) return meta;
			if (sel.includes("script"))
				return (
					appended.find((el) => el["data-clarity"] === "true") ?? null
				);
			return null;
		},
		createElement: (_tag: string) => ({
			async: false,
			src: "",
			"data-clarity": "",
			setAttribute(k: string, v: string) {
				(this as Record<string, unknown>)[k] = v;
			},
		}),
		head: {
			appendChild: (el: Record<string, unknown>) => {
				appended.push(el);
			},
		},
		documentElement: {
			appendChild: (el: Record<string, unknown>) => {
				appended.push(el);
			},
		},
	};
	const win: ClaritySandbox["win"] = {
		location: new URL(url),
		document: fakeDoc,
		localStorage: {
			getItem: (k: string) => store[k] ?? null,
			setItem: (k: string, v: string) => {
				store[k] = v;
			},
		},
		addEventListener: (type: string, fn: (e?: unknown) => void) => {
			const list = listeners.get(type) ?? [];
			list.push(fn);
			listeners.set(type, list);
		},
	};
	if (opts.tauri) win.__TAURI__ = {};
	if (opts.tauriInternals) win.__TAURI_INTERNALS__ = {};
	runInNewContext(
		CLARITY_SCRIPT,
		{
			window: win,
			document: fakeDoc,
			localStorage: win.localStorage,
		},
		{ timeout: 2000 },
	);
	return {
		win,
		appended,
		store,
		fire: (type, event) => {
			for (const fn of listeners.get(type) ?? []) fn(event);
		},
	};
}

describe("Track B — CSP + Clarity loader", () => {
	afterEach(() => {
		for (const el of document.querySelectorAll('script[src*="clarity.ms"]')) {
			el.remove();
		}
	});

	it("allows Clarity domains in WEB_CSP without unsafe-inline and keeps object-src none", () => {
		const scriptSrc =
			WEB_CSP.split(";")
				.map((p) => p.trim())
				.find((p) => p.startsWith("script-src ")) ?? "";
		const imgSrc =
			WEB_CSP.split(";")
				.map((p) => p.trim())
				.find((p) => p.startsWith("img-src ")) ?? "";
		expect(scriptSrc).toContain("https://www.clarity.ms");
		expect(scriptSrc).toContain("https://scripts.clarity.ms");
		expect(imgSrc).toContain("https://*.clarity.ms");
		expect(imgSrc).toContain("https://c.bing.com");
		expect(WEB_CSP).not.toContain("'unsafe-inline'");
		expect(WEB_CSP).toContain("object-src 'none'");
		expect(WEB_CSP).toContain("base-uri 'self'");
		expect(WEB_GUEST_CSP).toContain("https://www.clarity.ms");
	});

	it("loads clarity.js deferred after ga4.js in index.html", () => {
		const ga4Pos = INDEX_HTML.indexOf('src="%BASE_URL%ga4.js"');
		const clarityPos = INDEX_HTML.indexOf('src="%BASE_URL%clarity.js"');
		expect(ga4Pos).toBeGreaterThanOrEqual(0);
		expect(clarityPos).toBeGreaterThan(ga4Pos);
		expect(INDEX_HTML).toContain("<script defer");
	});

	it("stays inert without a valid project id meta", () => {
		const missing = runClarityInSandbox("https://www.naia.land/app");
		expect(missing.win.clarity).toBeUndefined();
		expect(missing.appended).toHaveLength(0);

		const invalid = runClarityInSandbox("https://www.naia.land/app", {
			metaContent: "not valid!!",
		});
		expect(invalid.win.clarity).toBeUndefined();
		expect(invalid.appended).toHaveLength(0);
	});

	it("stays inert on localhost, tauri hosts, and Tauri runtimes", () => {
		for (const url of [
			"http://localhost:5173/app",
			"http://127.0.0.1:5173/app",
			"http://tauri.localhost/app",
			"http://foo.localhost/app",
		]) {
			const sb = runClarityInSandbox(url, { metaContent: "abc12345" });
			expect(sb.win.clarity).toBeUndefined();
			expect(sb.appended).toHaveLength(0);
		}
		const tauri = runClarityInSandbox("https://www.naia.land/app", {
			metaContent: "abc12345",
			tauri: true,
		});
		expect(tauri.win.clarity).toBeUndefined();
		expect(tauri.appended).toHaveLength(0);
		const internals = runClarityInSandbox("https://www.naia.land/app", {
			metaContent: "abc12345",
			tauriInternals: true,
		});
		expect(internals.win.clarity).toBeUndefined();
		expect(internals.appended).toHaveLength(0);
	});

	it("injects the clarity tag once on www.naia.land with denied consent by default", () => {
		const sb = runClarityInSandbox("https://www.naia.land/app", {
			metaContent: "abc12345",
		});
		expect(typeof sb.win.clarity).toBe("function");
		expect(sb.appended).toHaveLength(1);
		expect(String(sb.appended[0].src)).toBe(
			"https://www.clarity.ms/tag/abc12345",
		);
		const calls = sb.win.clarity?.q ?? [];
		expect(calls[0]?.[0]).toBe("consentv2");
		expect(calls[0]?.[1]).toMatchObject({
			ad_Storage: "denied",
			analytics_Storage: "denied",
		});
	});

	it("grants analytics storage with consent and syncs on consent events", () => {
		const sb = runClarityInSandbox("https://www.naia.land/app", {
			metaContent: "abc12345",
			consent: "accepted",
		});
		expect(sb.win.clarity?.q?.[0]?.[1]).toMatchObject({
			analytics_Storage: "granted",
		});

		const dyn = runClarityInSandbox("https://www.naia.land/app", {
			metaContent: "abc12345",
		});
		expect(dyn.win.clarity?.q?.[0]?.[1]).toMatchObject({
			analytics_Storage: "denied",
		});
		dyn.store.naia_cookie_consent = "accepted";
		dyn.fire("naia-cookie-consent-changed");
		dyn.fire("storage", { key: "naia_cookie_consent" });
		const granted = (dyn.win.clarity?.q ?? []).filter(
			(c) =>
				(c[1] as Record<string, string>)?.analytics_Storage === "granted",
		);
		expect(granted.length).toBeGreaterThan(0);
	});
});

describe("Track B — Vite clarity meta helper", () => {
	it("accepts 4-32 char ids and rejects everything else", () => {
		expect(isValidClarityProjectId("abc12345")).toBe(true);
		expect(isValidClarityProjectId("aBc-_09z")).toBe(true);
		expect(isValidClarityProjectId("abc")).toBe(false);
		expect(isValidClarityProjectId("not valid!!")).toBe(false);
		expect(isValidClarityProjectId("")).toBe(false);
	});

	it("resolves the project id from either env name", () => {
		expect(
			resolveNaiaClarityProjectId({ VITE_NAIA_CLARITY_PROJECT_ID: "proj_1234" }),
		).toBe("proj_1234");
		expect(
			resolveNaiaClarityProjectId({
				NEXT_PUBLIC_CLARITY_PROJECT_ID: "proj_5678",
			}),
		).toBe("proj_5678");
		expect(resolveNaiaClarityProjectId({})).toBeNull();
		expect(
			resolveNaiaClarityProjectId({ VITE_NAIA_CLARITY_PROJECT_ID: "no spaces!!" }),
		).toBeNull();
	});

	it("injects the meta tag only for valid ids", () => {
		const html = "<html><head></head><body></body></html>";
		const withId = injectNaiaClarityMeta(html, {
			VITE_NAIA_CLARITY_PROJECT_ID: "proj_1234",
		});
		expect(withId).toContain('<meta name="naia-clarity-id" content="proj_1234">');
		expect(buildNaiaClarityMetaTag({})).toBeNull();
		expect(injectNaiaClarityMeta(html, {})).toBe(html);
		expect(
			injectNaiaClarityMeta(html, {
				VITE_NAIA_CLARITY_PROJECT_ID: "bad id!!",
			}),
		).toBe(html);
	});
});
