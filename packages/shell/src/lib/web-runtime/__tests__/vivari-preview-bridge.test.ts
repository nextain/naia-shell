import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runVivariTerminalCommand } from "../vivari-codex-engine";
import {
	attachVivariPreviewBridge,
	buildVivariPreviewUrl,
} from "../vivari-preview-bridge";
import { createMemoryWebFs } from "../web-fs";

describe("Vivari localhost port forwarding preview bridge & sw.js (Item 6)", () => {
	it("builds normalized preview URLs under /app/__vv_preview/<port>/<path>", () => {
		expect(buildVivariPreviewUrl(3000, "/", "/app/")).toBe("/app/__vv_preview/3000/");
		expect(buildVivariPreviewUrl(5173, "api/hello?x=1", "/app")).toBe(
			"/app/__vv_preview/5173/api/hello?x=1",
		);
	});

	it("relays VV_HTTP_REQ from Service Worker to VM internal worker vv-http and tracks ports", async () => {
		const swListeners = new Map<string, Set<(ev: MessageEvent) => void>>();
		const controllerPosts: unknown[] = [];
		const fakeSw = {
			controller: {
				postMessage: (msg: unknown) => controllerPosts.push(msg),
			},
			addEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
				if (!swListeners.has(type)) swListeners.set(type, new Set());
				swListeners.get(type)?.add(fn);
			},
			removeEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
				swListeners.get(type)?.delete(fn);
			},
		};

		const vmListeners = new Map<string, Set<(...args: unknown[]) => void>>();
		const fakeVm = {
			internal: {
				worker: {
					postMessage(msg: { type: string; req: { port: number; url: string } }, transfer?: Transferable[]) {
						if (msg.type === "vv-http" && transfer?.[0]) {
							const replyPort = transfer[0] as MessagePort;
							replyPort.postMessage({
								status: 200,
								headers: { "content-type": "text/html" },
								body: `<h1>port ${msg.req.port} ${msg.req.url}</h1>`,
							});
						}
					},
				},
			},
			on(event: string, listener: (...args: unknown[]) => void) {
				if (!vmListeners.has(event)) vmListeners.set(event, new Set());
				vmListeners.get(event)?.add(listener);
				return () => { vmListeners.get(event)?.delete(listener); };
			},
		};

		const portUpdates: Array<Array<{ port: number; url: string }>> = [];
		const handle = attachVivariPreviewBridge(fakeVm, {
			serviceWorker: fakeSw,
			base: "/app/",
			onPortsChange: (ports) => portUpdates.push(ports),
		});

		expect(controllerPosts).toContainEqual({ type: "VV_PREVIEW_REGISTER" });

		// Emit port open
		for (const fn of vmListeners.get("port") ?? []) fn(3000, "open");
		expect(handle.listPorts()).toEqual([
			{ port: 3000, url: "/app/__vv_preview/3000/" },
		]);
		expect(portUpdates.length).toBeGreaterThan(0);

		// Simulate SW sending VV_HTTP_REQ
		const mc = new MessageChannel();
		const replyPromise = new Promise<{ status: number; body: string }>((resolveReply) => {
			mc.port1.onmessage = (ev) => resolveReply(ev.data);
		});
		for (const fn of swListeners.get("message") ?? []) {
			fn({
				data: {
					type: "VV_HTTP_REQ",
					port: 3000,
					method: "GET",
					url: "/index.html",
					headers: {},
				},
				ports: [mc.port2],
			} as unknown as MessageEvent);
		}
		const reply = await replyPromise;
		expect(reply.status).toBe(200);
		expect(reply.body).toBe("<h1>port 3000 /index.html</h1>");

		handle.detach();
	});

	it("handles preview <port> (iframe URL) and preview <html-path> (AX vibe open)", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/vibe/app.html", "<h1>App</h1>");

		const portRes = await runVivariTerminalCommand("preview 3000 /api/hello", { fs });
		expect(portRes.isError).toBeFalsy();
		expect(portRes.previewUrl).toContain("__vv_preview/3000/api/hello");

		const openVibe = vi.fn();
		const fileRes = await runVivariTerminalCommand("preview /workspace/vibe/app.html", {
			fs,
			openVibe,
		});
		expect(fileRes.isError).toBeFalsy();
		expect(openVibe).toHaveBeenCalledWith("work/vibe/app.html");
	});

	it("wires __vv_preview/ route, VV_PREVIEW_REGISTER, and COEP/CORP headers in public/sw.js before GET-only guard", () => {
		const swSrc = readFileSync(resolve(__dirname, "../../../../public/sw.js"), "utf8");
		expect(swSrc).toContain("__vv_preview/");
		expect(swSrc).toContain("VV_PREVIEW_REGISTER");
		expect(swSrc).toContain("VV_HTTP_REQ");
		const vvIdx = swSrc.indexOf("vvPreviewPathPrefix");
		const getGuardIdx = swSrc.indexOf('req.method !== "GET"');
		expect(vvIdx).toBeGreaterThan(-1);
		expect(getGuardIdx).toBeGreaterThan(-1);
		// Ensure fetch handler checks __vv_preview/ before GET-only return
		const fetchBlock = swSrc.slice(swSrc.indexOf('addEventListener("fetch"'));
		expect(fetchBlock.indexOf("vvPreviewPathPrefix")).toBeLessThan(
			fetchBlock.indexOf('req.method !== "GET"'),
		);
	});
});
