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
		expect(await responded?.text()).toContain("<h1>hi</h1>");
		const csp = responded?.headers.get("content-security-policy") ?? "";
		expect(csp).toContain("script-src 'unsafe-inline'");
		expect(csp).toContain("connect-src 'none'");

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
		expect(responded?.status).toBe(404);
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
