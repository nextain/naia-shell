// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const SW_PATH = resolve(import.meta.dirname, "../../../../public/sw.js");

type Handler = (event: never) => unknown;

function loadSwListeners(): Map<string, Handler> {
	const code = readFileSync(SW_PATH, "utf8");
	const listeners = new Map<string, Handler>();
	const stubSelf = {
		location: { origin: "http://127.0.0.1:26213", pathname: "/app/sw.js" },
		addEventListener: (type: string, handler: Handler) => {
			listeners.set(type, handler);
		},
		skipWaiting: () => {},
		clients: { claim: async () => {} },
		serviceWorker: { state: "activated" },
		registration: null,
	};
	new Function("self", code)(stubSelf);
	return listeners;
}

describe("sw.js ax preview route (rv finding 1)", () => {
	it("serves a stored lesson with an isolating CSP and 404s unknown tokens", async () => {
		const listeners = loadSwListeners();
		const onFetch = listeners.get("fetch");
		const onMessage = listeners.get("message");
		expect(onFetch).toBeTypeOf("function");
		expect(onMessage).toBeTypeOf("function");

		const replies: unknown[] = [];
		const port = { postMessage: (msg: unknown) => replies.push(msg) };
		await onMessage?.({
			data: {
				type: "AX_PREVIEW_PUT",
				token: "abc123",
				html: "<h1>hi</h1>",
			},
			ports: [port],
		} as never);
		expect(replies).toEqual([{ ok: true }]);

		let responded: Response | undefined;
		const respondWith = vi.fn((p: Promise<Response>) => {
			void p.then((r) => {
				responded = r;
			});
		});
		await onFetch?.({
			request: {
				method: "GET",
				mode: "navigate",
				url: "http://127.0.0.1:26213/app/__ax_preview/abc123",
				headers: { has: () => false },
			},
			respondWith,
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(respondWith).toHaveBeenCalledTimes(1);
		expect(responded).toBeInstanceOf(Response);
		const body = (await responded?.text()) ?? "";
		// The wrapper keeps the lesson opaque one level down: same-origin outer
		// frame (so the worker sees its navigation) with a nested srcdoc frame.
		expect(body).toContain('sandbox="allow-scripts allow-forms allow-popups"');
		expect(body).toContain('referrerpolicy="origin"');
		expect(body).not.toContain("allow-same-origin");
		expect(body).toContain("d.srcdoc=");
		const lessonJson = body.match(/d\.srcdoc=(.*?);}\)\(\);<\/script>/)?.[1];
		expect(lessonJson).toBeTypeOf("string");
		expect(JSON.parse(lessonJson as string)).toBe("<h1>hi</h1>");
		const csp = responded?.headers.get("content-security-policy") ?? "";
		expect(csp).toContain("script-src 'unsafe-inline' https:");
		expect(csp).toContain("connect-src https:");
		expect(csp).not.toContain("http:");
		for (const directive of [
			"frame-src 'none'",
			"object-src 'none'",
			"form-action 'none'",
		]) {
			expect(csp).toContain(directive);
		}
		expect(responded?.headers.get("x-content-type-options")).toBe("nosniff");
		expect(responded?.headers.get("cache-control")).toBe("no-store");
		expect(responded?.headers.get("referrer-policy")).toBe("origin");
		expect(responded?.headers.get("cross-origin-embedder-policy")).toBe(
			"credentialless",
		);
		expect(responded?.headers.get("cross-origin-resource-policy")).toBe(
			"same-origin",
		);

		responded = undefined;
		const respondWith404 = vi.fn((p: Promise<Response>) => {
			void p.then((r) => {
				responded = r;
			});
		});
		await onFetch?.({
			request: {
				method: "GET",
				mode: "navigate",
				url: "http://127.0.0.1:26213/app/__ax_preview/no-such-token",
				headers: { has: () => false },
			},
			respondWith: respondWith404,
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect((responded as Response | undefined)?.status).toBe(404);
	});

	it("keeps a hostile lesson inside the wrapper string literal", async () => {
		const listeners = loadSwListeners();
		const onMessage = listeners.get("message");
		const onFetch = listeners.get("fetch");
		const hostile = "</script><script>window.top.document</script>";
		await onMessage?.({
			data: { type: "AX_PREVIEW_PUT", token: "hostile1", html: hostile },
			ports: [{ postMessage: () => {} }],
		} as never);
		let responded: Response | undefined;
		const respondWith = vi.fn((p: Promise<Response>) => {
			void p.then((r) => {
				responded = r;
			});
		});
		await onFetch?.({
			request: {
				method: "GET",
				mode: "navigate",
				url: "http://127.0.0.1:26213/app/__ax_preview/hostile1",
				headers: { has: () => false },
			},
			respondWith,
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const body = (await responded?.text()) ?? "";
		expect(body).not.toContain("</script><script>");
		const lessonJson = body.match(/d\.srcdoc=(.*?);}\)\(\);<\/script>/)?.[1];
		expect(JSON.parse(lessonJson as string)).toBe(hostile);
	});

	it("rejects path traversal tokens without serving shell content", async () => {
		const listeners = loadSwListeners();
		const onFetch = listeners.get("fetch");
		let responded: Response | undefined;
		const respondWith = vi.fn((p: Promise<Response>) => {
			void p.then((r) => {
				responded = r;
			});
		});
		await onFetch?.({
			request: {
				method: "GET",
				mode: "navigate",
				url: "http://127.0.0.1:26213/app/__ax_preview/..%2F..%2Findex.html",
				headers: { has: () => false },
			},
			respondWith,
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(respondWith).toHaveBeenCalledTimes(1);
		expect(responded?.status).toBe(404);
	});
});
