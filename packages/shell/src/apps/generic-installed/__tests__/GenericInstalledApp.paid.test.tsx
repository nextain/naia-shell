// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ActiveAppBridge,
	appRegistry,
	type NaiaContextBridge,
} from "../../../lib/app-registry";
import {
	AppStoreHttpError,
	type PlatformAppStoreAdapter,
	setPlatformAppStoreAdapterForTests,
} from "../../../lib/app-store-adapter";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { createGenericInstalledApp } from "../GenericInstalledApp";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(() => Promise.resolve()),
	convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));

function makeAdapter(overrides: Partial<PlatformAppStoreAdapter> = {}): PlatformAppStoreAdapter {
	return {
		kind: "web-http",
		listCatalog: vi.fn(async () => []),
		listEntitlements: vi.fn(async () => []),
		listInstalledManifests: vi.fn(async () => []),
		checkEntitlement: vi.fn(async () => true),
		verifyAppTrust: vi.fn(async () => true),
		purchaseApp: vi.fn(async () => {}),
		installApp: vi.fn(async () => {}),
		uninstallApp: vi.fn(async () => {}),
		openStoreSurface: vi.fn(async () => {}),
		resolveFrameSrc: (url) => url,
		...overrides,
	};
}

describe("GenericInstalledApp paid artifact sandbox", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		cleanup();
		setPlatformAppStoreAdapterForTests(null);
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("renders verified paid artifact inside opaque sandbox via paid-app-frame.html without allow-same-origin", async () => {
		const loadPaidAppArtifact = vi.fn(async () => ({
			appId: "land.naia.llm-atlas",
			version: "0.2.0",
			html: "<!doctype html><html><body><h1>LLM 아틀라스</h1></body></html>",
			permissions: ["model.ask", "speech", "locale", "storage"],
			tools: [],
		}));
		setPlatformAppStoreAdapterForTests(makeAdapter({ loadPaidAppArtifact }));
		const App = createGenericInstalledApp(
			undefined,
			[],
			"land.naia.llm-atlas",
			["model.ask", "speech", "locale", "storage"],
			{ paidArtifactOnly: true },
		);
		render(<App naia={{} as NaiaContextBridge} />);
		await waitFor(() => expect(loadPaidAppArtifact).toHaveBeenCalledOnce());
		const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		expect(iframe.getAttribute("sandbox")).toBe(
			"allow-scripts allow-forms allow-downloads allow-popups",
		);
		expect(iframe.getAttribute("src")).toMatch(/\/paid-app-frame\.html$/);
		expect(iframe.getAttribute("src")).not.toMatch(/blob:|hosted-apps|llm-atlas/);
	});

	it("applies verified grant permissions ONLY and ignores wider catalog permissions", async () => {
		const loadPaidAppArtifact = vi.fn(async () => ({
			appId: "land.naia.llm-atlas",
			version: "0.2.0",
			html: "<!doctype html><html><body><h1>Lesson</h1></body></html>",
			permissions: ["locale"],
			tools: [],
		}));
		setPlatformAppStoreAdapterForTests(makeAdapter({ loadPaidAppArtifact }));
		const App = createGenericInstalledApp(
			undefined,
			[],
			"land.naia.llm-atlas",
			["model.ask", "speech", "locale", "storage", "clipboard.write"],
			{ paidArtifactOnly: true },
		);
		render(<App naia={{} as NaiaContextBridge} />);
		const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		expect(iframe.getAttribute("allow")).toBeNull();

		const childWindow = iframe.contentWindow!;
		const postedToChild = vi.spyOn(childWindow, "postMessage").mockImplementation(() => {});

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin: "null",
					data: {
						type: "naia-app:ask",
						appId: "land.naia.llm-atlas",
						id: "req-ask-1",
						prompt: "hello",
					},
				}),
			);
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin: "null",
					data: {
						type: "naia-app:speak",
						appId: "land.naia.llm-atlas",
						id: "req-speak-1",
						text: "hello",
					},
				}),
			);
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin: "null",
					data: {
						type: "naia-app:storage",
						appId: "land.naia.llm-atlas",
						id: "req-store-1",
						op: "keys",
					},
				}),
			);
		});

		await waitFor(() => {
			expect(postedToChild).toHaveBeenCalledWith(
				expect.objectContaining({ type: "naia-app:response", id: "req-ask-1", error: "permission_denied" }),
				"*",
			);
			expect(postedToChild).toHaveBeenCalledWith(
				expect.objectContaining({ type: "naia-app:speech-result", id: "req-speak-1", error: "permission_denied" }),
				"*",
			);
			expect(postedToChild).toHaveBeenCalledWith(
				expect.objectContaining({ type: "naia-app:storage-result", id: "req-store-1", ok: false, error: "permission_denied" }),
				"*",
			);
		});
	});

	it("kills stale paid iframe immediately on naia-web-auth-changed and cross-tab storage events, then mounts a fresh frame or denies", async () => {
		let resolveNext: ((val: { appId: string; version: string; html: string; permissions: string[]; tools: [] }) => void) | null = null;
		let rejectNext: ((err: unknown) => void) | null = null;
		let call = 0;
		const loadPaidAppArtifact = vi.fn(() => {
			call += 1;
			if (call === 1) {
				return Promise.resolve({
					appId: "land.naia.llm-atlas",
					version: "0.2.0",
					html: "<!doctype html><html><body>Account A</body></html>",
					permissions: ["locale"],
					tools: [],
				});
			}
			return new Promise<{ appId: string; version: string; html: string; permissions: string[]; tools: [] }>((res, rej) => {
				resolveNext = res;
				rejectNext = rej;
			});
		});
		setPlatformAppStoreAdapterForTests(makeAdapter({ loadPaidAppArtifact }));
		const App = createGenericInstalledApp(
			undefined,
			[],
			"land.naia.llm-atlas",
			["locale"],
			{ paidArtifactOnly: true },
		);
		render(<App naia={{} as NaiaContextBridge} />);
		const frameA = await screen.findByTitle("App");

		// Switch account in same tab: stale frame must be destroyed immediately while re-verifying
		act(() => {
			window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		});
		expect(screen.queryByTitle("App")).not.toBeInTheDocument();
		expect(screen.getByTestId("paid-app-loading")).toBeInTheDocument();

		// Account B is entitled -> brand-new iframe mounted
		act(() => {
			resolveNext!({
				appId: "land.naia.llm-atlas",
				version: "0.2.0",
				html: "<!doctype html><html><body>Account B</body></html>",
				permissions: ["locale"],
				tools: [],
			});
		});
		const frameB = await screen.findByTitle("App");
		expect(frameB).not.toBe(frameA);

		// Cross-tab storage auth change -> stale frame killed immediately, revoked denies
		act(() => {
			window.dispatchEvent(new StorageEvent("storage", { key: "naia-remote-key", newValue: "gw-other-token-999" }));
		});
		expect(screen.queryByTitle("App")).not.toBeInTheDocument();
		act(() => {
			rejectNext!(new AppStoreHttpError("not_entitled", "Revoked"));
		});
		expect(await screen.findByRole("alert")).toBeInTheDocument();
		expect(screen.queryByTitle("App")).not.toBeInTheDocument();
	});

	it("requires matching nonce and opaque null origin before posting paid HTML to the iframe", async () => {
		const loadPaidAppArtifact = vi.fn(async () => ({
			appId: "land.naia.llm-atlas",
			version: "0.2.0",
			html: "<!doctype html><html><body>Secret Lesson</body></html>",
			permissions: ["locale"],
			tools: [],
		}));
		setPlatformAppStoreAdapterForTests(makeAdapter({ loadPaidAppArtifact }));
		const App = createGenericInstalledApp(
			undefined,
			[],
			"land.naia.llm-atlas",
			["locale"],
			{ paidArtifactOnly: true },
		);
		render(<App naia={{} as NaiaContextBridge} />);
		const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		const childWindow = iframe.contentWindow!;
		const posted = vi.spyOn(childWindow, "postMessage").mockImplementation(() => {});

		act(() => {
			iframe.dispatchEvent(new Event("load"));
		});
		const pingCall = posted.mock.calls.find(
			([msg]) => msg && typeof msg === "object" && (msg as { type?: string }).type === "naia-paid-app:ping",
		);
		expect(pingCall).toBeDefined();
		const nonce = (pingCall![0] as { nonce?: string }).nonce;
		expect(typeof nonce).toBe("string");
		expect(nonce!.length).toBeGreaterThanOrEqual(16);

		// Wrong origin and wrong nonce must be ignored
		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin: "https://evil.example",
					data: { type: "naia-paid-app:ready", nonce },
				}),
			);
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin: "null",
					data: { type: "naia-paid-app:ready", nonce: "wrong-nonce-123456" },
				}),
			);
		});
		expect(
			posted.mock.calls.some(([msg]) => (msg as { type?: string })?.type === "naia-paid-app:render"),
		).toBe(false);

		// Matching opaque origin + nonce triggers render once
		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin: "null",
					data: { type: "naia-paid-app:ready", nonce },
				}),
			);
		});
		expect(posted).toHaveBeenCalledWith(
			{
				type: "naia-paid-app:render",
				html: "<!doctype html><html><body>Secret Lesson</body></html>",
				nonce,
			},
			"*",
		);
	});

	it("fails closed with an alert, no iframe, and tracked store CTA when paid entitlement is revoked or corrupt", async () => {
		const loadPaidAppArtifact = vi.fn(async () => {
			throw new AppStoreHttpError("not_entitled", "Revoked");
		});
		setPlatformAppStoreAdapterForTests(makeAdapter({ loadPaidAppArtifact }));
		const App = createGenericInstalledApp(
			undefined,
			[],
			"land.naia.llm-atlas",
			["model.ask", "speech", "locale", "storage"],
			{ paidArtifactOnly: true },
		);
		render(<App naia={{} as NaiaContextBridge} />);
		expect(await screen.findByRole("alert")).toBeInTheDocument();
		expect(screen.queryByTitle("App")).not.toBeInTheDocument();
		expect(screen.getByTestId("paid-app-shop")).toHaveAttribute(
			"data-track-id",
			"web.paid-app.shop",
		);
	});

	it("hardens public/paid-app-frame.html against non-opaque, top-level, cross-origin, and unauthenticated render messages", () => {
		const framePath = resolve(__dirname, "../../../../public/paid-app-frame.html");
		const html = readFileSync(framePath, "utf8");
		const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
		expect(scriptMatch).not.toBeNull();
		const scriptSource = scriptMatch![1];

		function runFrameScript(opts: {
			windowOrigin: string;
			href: string;
			sameAsParent?: boolean;
			nestedTop?: boolean;
			parentDocAccessible?: boolean;
			localStorageAccessible?: boolean;
			ancestorOrigins?: string[];
		}) {
			const listeners = new Map<string, Array<(e: MessageEvent) => void>>();
			const parentPost = vi.fn();
			const docOpen = vi.fn();
			const docWrite = vi.fn();
			const docClose = vi.fn();
			const parentWin: Record<string, unknown> = { postMessage: parentPost };
			if (opts.parentDocAccessible) {
				parentWin.document = {};
			} else {
				Object.defineProperty(parentWin, "document", {
					get() {
						throw new DOMException("blocked", "SecurityError");
					},
				});
			}
			const fakeWindow: Record<string, unknown> = {
				origin: opts.windowOrigin,
				location: {
					href: opts.href,
					ancestorOrigins: opts.ancestorOrigins,
				},
				addEventListener: (name: string, fn: (e: MessageEvent) => void) => {
					listeners.set(name, [...(listeners.get(name) ?? []), fn]);
				},
				removeEventListener: (name: string, fn: (e: MessageEvent) => void) => {
					listeners.set(
						name,
						(listeners.get(name) ?? []).filter((f) => f !== fn),
					);
				},
			};
			fakeWindow.parent = opts.sameAsParent ? fakeWindow : parentWin;
			fakeWindow.top = opts.nestedTop ? {} : fakeWindow.parent;
			if (opts.localStorageAccessible) {
				fakeWindow.localStorage = { length: 0 };
			} else {
				Object.defineProperty(fakeWindow, "localStorage", {
					get() {
						throw new DOMException("blocked", "SecurityError");
					},
				});
			}
			const fakeDoc = { open: docOpen, write: docWrite, close: docClose };
			// eslint-disable-next-line no-new-func
			new Function("window", "document", scriptSource)(fakeWindow, fakeDoc);
			const emitMessage = (origin: string, source: unknown, data: unknown) => {
				for (const fn of [...(listeners.get("message") ?? [])]) {
					fn({ origin, source, data } as MessageEvent);
				}
			};
			return { parentWin, parentPost, docOpen, docWrite, docClose, emitMessage, listeners };
		}

		// 1. Top-level visit refused
		const topLevel = runFrameScript({
			windowOrigin: "null",
			href: "https://dev.naia.land/app/paid-app-frame.html",
			sameAsParent: true,
		});
		expect(topLevel.parentPost).not.toHaveBeenCalled();

		// 2. Non-opaque sandbox (allow-same-origin) refused
		const nonOpaque = runFrameScript({
			windowOrigin: "https://dev.naia.land",
			href: "https://dev.naia.land/app/paid-app-frame.html",
			ancestorOrigins: ["https://dev.naia.land"],
		});
		expect(nonOpaque.parentPost).not.toHaveBeenCalled();

		// 3. Cross-origin embedder refused
		const crossOrigin = runFrameScript({
			windowOrigin: "null",
			href: "https://dev.naia.land/app/paid-app-frame.html",
			ancestorOrigins: ["https://evil.example"],
		});
		expect(crossOrigin.parentPost).not.toHaveBeenCalled();
		crossOrigin.emitMessage("https://evil.example", crossOrigin.parentWin, {
			type: "naia-paid-app:render",
			html: "<h1>pwn</h1>",
		});
		expect(crossOrigin.docWrite).not.toHaveBeenCalled();

		// 4. Valid opaque sandbox + trusted parent origin
		const valid = runFrameScript({
			windowOrigin: "null",
			href: "https://dev.naia.land/app/paid-app-frame.html",
			ancestorOrigins: ["https://dev.naia.land"],
		});
		expect(valid.parentPost).toHaveBeenCalledWith(
			{ type: "naia-paid-app:ready" },
			"https://dev.naia.land",
		);
		// Cross-origin message ignored even inside valid frame
		valid.emitMessage("https://evil.example", valid.parentWin, {
			type: "naia-paid-app:render",
			html: "<h1>evil</h1>",
		});
		expect(valid.docWrite).not.toHaveBeenCalled();
		// Render without handshake nonce ignored
		valid.emitMessage("https://dev.naia.land", valid.parentWin, {
			type: "naia-paid-app:render",
			html: "<h1>no-nonce</h1>",
		});
		expect(valid.docWrite).not.toHaveBeenCalled();
		// Ping binds nonce and replies ONLY to trusted parent origin
		const nonce = "nonce-1234567890abcdef";
		valid.emitMessage("https://dev.naia.land", valid.parentWin, {
			type: "naia-paid-app:ping",
			nonce,
		});
		expect(valid.parentPost).toHaveBeenLastCalledWith(
			{ type: "naia-paid-app:ready", nonce },
			"https://dev.naia.land",
		);
		// Wrong nonce rejected
		valid.emitMessage("https://dev.naia.land", valid.parentWin, {
			type: "naia-paid-app:render",
			html: "<h1>wrong-nonce</h1>",
			nonce: "wrong-nonce-1234567890",
		});
		expect(valid.docWrite).not.toHaveBeenCalled();
		// Matching nonce renders once and removes message listener
		valid.emitMessage("https://dev.naia.land", valid.parentWin, {
			type: "naia-paid-app:render",
			html: "<h1>ok</h1>",
			nonce,
		});
		expect(valid.docWrite).toHaveBeenCalledWith("<h1>ok</h1>");
		expect(valid.listeners.get("message") ?? []).toHaveLength(0);
	});

	it("promotes verified ZIP skill_atlas_* tools after verification, bridges opaque-sandbox naia-tool-call/result, and clears on unmount", async () => {
		const atlasId = "land.naia.llm-atlas";
		const verifiedTools = [
			{
				name: "skill_atlas_set_step",
				description: "Switch atlas step",
				parameters: {
					type: "object" as const,
					properties: { step: { type: "integer" } },
					required: ["step"],
				},
				tier: 0,
			},
		];
		const loadPaidAppArtifact = vi.fn(async () => ({
			appId: atlasId,
			version: "0.2.0",
			html: "<!doctype html><html><body><h1>Atlas</h1></body></html>",
			permissions: ["locale", "model.ask"],
			tools: verifiedTools,
		}));
		setPlatformAppStoreAdapterForTests(makeAdapter({ loadPaidAppArtifact }));
		const App = createGenericInstalledApp(
			undefined,
			[],
			atlasId,
			["locale"],
			{ paidArtifactOnly: true },
		);
		appRegistry.register({
			id: atlasId,
			name: "LLM Atlas",
			source: "installed",
			paidArtifactOnly: true,
			storeSignatureVerified: false,
			tools: [],
			center: App,
		});
		const bridge = new ActiveAppBridge(atlasId);
		const { unmount } = render(<App naia={bridge} />);
		try {
			const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
			await waitFor(() => {
				expect(appRegistry.get(atlasId)?.storeSignatureVerified).toBe(true);
				expect(appRegistry.get(atlasId)?.tools).toEqual(verifiedTools);
				expect(bridge.hasToolHandler("skill_atlas_set_step")).toBe(true);
			});

			const childWindow = iframe.contentWindow!;
			const posted = vi.spyOn(childWindow, "postMessage").mockImplementation(() => {});
			const callPromise = bridge.callTool("skill_atlas_set_step", { step: 3 });

			await waitFor(() => {
				expect(posted).toHaveBeenCalledWith(
					expect.objectContaining({
						type: "naia-tool-call",
						tool: "skill_atlas_set_step",
						args: { step: 3 },
					}),
					"*",
				);
			});
			const callMsg = posted.mock.calls.find(
				([msg]) => (msg as { type?: string })?.type === "naia-tool-call",
			)![0] as { id: string };

			// Non-null origin must be ignored in opaque sandbox
			act(() => {
				window.dispatchEvent(
					new MessageEvent("message", {
						source: childWindow,
						origin: "https://evil.example",
						data: { type: "naia-tool-result", id: callMsg.id, result: "spoofed" },
					}),
				);
			});
			// Matching opaque "null" origin resolves the tool call
			act(() => {
				window.dispatchEvent(
					new MessageEvent("message", {
						source: childWindow,
						origin: "null",
						data: { type: "naia-tool-result", id: callMsg.id, result: JSON.stringify({ step: 3 }) },
					}),
				);
			});
			await expect(callPromise).resolves.toBe(JSON.stringify({ step: 3 }));

			unmount();
			expect(appRegistry.get(atlasId)?.storeSignatureVerified).toBe(false);
			expect(appRegistry.get(atlasId)?.tools).toEqual([]);
		} finally {
			appRegistry.unregister(atlasId);
		}
	});
});
