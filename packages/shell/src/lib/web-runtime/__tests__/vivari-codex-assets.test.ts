// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import * as vivariCodexAssets from "../vivari-codex-assets";
import { installVivariCodexEngineFromBuild } from "../vivari-codex-assets";
import * as vivariCodexWiring from "../vivari-codex-wiring";
import type { GuestVmLike } from "../vivari-guest-app-server";
import { getVivariCodexBridge, setVivariCodexBridge } from "../web-engine-select";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../web-auth";

const sha = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

const BODIES: Record<string, Uint8Array> = {
	"/app/codex-guest/guest.mjs": new TextEncoder().encode("guest"),
	"/app/codex-guest/codex_wasm_harness.js": new TextEncoder().encode("harness"),
	"/app/codex-guest/codex_wasm_harness_bg.wasm": new Uint8Array([0, 97, 115, 109]),
	"/app/codex-guest/vivari/index.js": new TextEncoder().encode("export {};"),
};

function manifest() {
	const roles: Record<string, string> = {
		"guest.mjs": "guest",
		"codex_wasm_harness.js": "harness-js",
		"codex_wasm_harness_bg.wasm": "harness-wasm",
		"vivari/index.js": "vivari-index",
	};
	return {
		version: 1,
		base: "/app/",
		files: Object.entries(roles).map(([path, role]) => {
			const bytes = BODIES[`/app/codex-guest/${path}`];
			return {
				role,
				path,
				url: `/app/codex-guest/${path}`,
				bytes: bytes.length,
				sha256: sha(bytes),
			};
		}),
	};
}

const fetchAsset = async (url: string) => {
	if (url === "/app/codex-guest/manifest.json") {
		return new Response(JSON.stringify(manifest()));
	}
	const body = BODIES[url];
	return body ? new Response(body as BodyInit) : ({ ok: false, status: 404 } as Response);
};

function fakeVm(teardown = vi.fn()): GuestVmLike {
	return {
		fs: { async writeFile() {} },
		async spawn() {
			throw new Error("not spawned in install test");
		},
		teardown,
	};
}

describe("installVivariCodexEngineFromBuild", () => {
	it("installs the engine over verified guest assets and cleans up", async () => {
		setVivariCodexBridge(null);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
		const teardown = vi.fn();
		const boot = vi.fn(async () => fakeVm(teardown));
		try {
			const installed = await installVivariCodexEngineFromBuild({
				fetchAsset,
				base: "/app/",
				boot,
				isolated: () => true,
				gateway: "https://gateway.example",
			});
			expect(getVivariCodexBridge()).toBe(installed.engine);
			installed.dispose();
			expect(getVivariCodexBridge()).toBeNull();
		} finally {
			localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
			setVivariCodexBridge(null);
		}
	});

	it("does not boot Vivari at install time", async () => {
		const boot = vi.fn(async () => fakeVm());
		const installed = await installVivariCodexEngineFromBuild({
			fetchAsset,
			base: "/app/",
			boot,
			isolated: () => true,
			gateway: "https://gateway.example",
		});
		expect(boot).not.toHaveBeenCalled();
		installed.dispose();
	});

	it("reports missing assets when the manifest is absent", async () => {
		await expect(
			installVivariCodexEngineFromBuild({
				fetchAsset: async () => ({ ok: false, status: 404 }) as Response,
				base: "/app/",
				isolated: () => true,
			gateway: "https://gateway.example",
			}),
		).rejects.toThrow(/vivari_codex_assets_missing/);
	});

	it("reports missing assets on a fingerprint mismatch", async () => {
		const tampered = async (url: string) =>
			url.endsWith("guest.mjs")
				? new Response(new Uint8Array([1, 2, 3, 4, 5]))
				: fetchAsset(url);
		await expect(
			installVivariCodexEngineFromBuild({
				fetchAsset: tampered,
				base: "/app/",
				isolated: () => true,
			gateway: "https://gateway.example",
			}),
		).rejects.toThrow(/vivari_codex_assets_missing/);
		expect(getVivariCodexBridge()).toBeNull();
	});

	it("requires cross-origin isolation before installing", async () => {
		await expect(
			installVivariCodexEngineFromBuild({
				fetchAsset,
				base: "/app/",
				isolated: () => false,
			gateway: "https://gateway.example",
			}),
		).rejects.toThrow(/vivari_codex_isolation_required/);
		expect(getVivariCodexBridge()).toBeNull();
	});

	it("requires a configured Responses gateway", async () => {
		await expect(
			installVivariCodexEngineFromBuild({
				fetchAsset,
				base: "/app/",
				isolated: () => true,
			gateway: "",
			}),
		).rejects.toThrow(/vivari_codex_responses_unconfigured/);
	});

	it("clears poisoned sharedVm cache on boot rejection so subsequent attempts retry and succeed", async () => {
		const writeFile = vi.fn(async () => {});
		const okVm: GuestVmLike = {
			fs: { writeFile },
			async spawn() {
				throw new Error("not spawned");
			},
			teardown: vi.fn(),
		};
		const boot = vi
			.fn<() => Promise<GuestVmLike>>()
			.mockRejectedValueOnce(
				new TypeError(
					"Failed to fetch dynamically imported module: https://naia.example/app/codex-guest/vivari/index.js",
				),
			)
			.mockResolvedValueOnce(okVm);

		const wireSpy = vi.spyOn(vivariCodexWiring, "installVivariCodexEngine");
		try {
			const installed = await installVivariCodexEngineFromBuild({
				fetchAsset,
				base: "/app/",
				boot,
				isolated: () => true,
				gateway: "https://gateway.example",
			});
			try {
				const passedAssets = wireSpy.mock.calls[0]?.[0];
				expect(passedAssets?.loadGuest).toBeTypeOf("function");
				const guest = await passedAssets!.loadGuest!();

				// First attempt fails with transient dynamic import error
				await expect(guest.writeFile("/tmp/a.txt", "first")).rejects.toThrow(
					/Failed to fetch dynamically imported module/,
				);
				expect(boot).toHaveBeenCalledTimes(1);

				// Second attempt MUST NOT hit a poisoned rejected promise cache — it must retry boot and succeed
				await expect(guest.writeFile("/tmp/b.txt", "second")).resolves.toBeUndefined();
				expect(boot).toHaveBeenCalledTimes(2);
				expect(writeFile).toHaveBeenCalledWith("/tmp/b.txt", "second");
			} finally {
				installed.dispose();
			}
		} finally {
			wireSpy.mockRestore();
		}
	});

	it("retries dynamic module import once with a cache-busted URL on fetch/module failure", async () => {
		const importWithRetry = (
			vivariCodexAssets as unknown as {
				importVivariSdkWithRetry?: (
					indexUrl: string,
					importer?: (url: string) => Promise<unknown>,
					now?: () => number,
				) => Promise<{ Vivari?: { boot: unknown } }>;
			}
		).importVivariSdkWithRetry;
		expect(importWithRetry).toBeTypeOf("function");

		const urls: string[] = [];
		const fakeSdk = { Vivari: { boot: vi.fn() } };
		const importer = vi.fn(async (url: string) => {
			urls.push(url);
			if (urls.length === 1) {
				throw new TypeError(`Failed to fetch dynamically imported module: ${url}`);
			}
			return fakeSdk;
		});

		const sdk = await importWithRetry!(
			"/app/codex-guest/vivari/index.js",
			importer,
			() => 1700000000000,
		);
		expect(sdk).toBe(fakeSdk);
		expect(urls).toEqual([
			"/app/codex-guest/vivari/index.js",
			"/app/codex-guest/vivari/index.js?retry=1700000000000",
		]);

		// Also handles URLs that already contain query parameters
		const urlsWithQuery: string[] = [];
		const importer2 = vi.fn(async (url: string) => {
			urlsWithQuery.push(url);
			if (urlsWithQuery.length === 1) {
				throw new TypeError(`Failed to fetch dynamically imported module: ${url}`);
			}
			return fakeSdk;
		});
		await importWithRetry!(
			"/app/codex-guest/vivari/index.js?v=2",
			importer2,
			() => 1700000000001,
		);
		expect(urlsWithQuery).toEqual([
			"/app/codex-guest/vivari/index.js?v=2",
			"/app/codex-guest/vivari/index.js?v=2&retry=1700000000001",
		]);
	});

	it("preserves both first and retry errors in cause when dynamic import fails twice", async () => {
		const firstErr = new TypeError("Failed to fetch dynamically imported module: first");
		const retryErr = new TypeError("Failed to fetch dynamically imported module: retry");
		const importer = vi
			.fn<(url: string) => Promise<unknown>>()
			.mockRejectedValueOnce(firstErr)
			.mockRejectedValueOnce(retryErr);

		let caught: unknown;
		try {
			await vivariCodexAssets.importVivariSdkWithRetry(
				"/app/codex-guest/vivari/index.js",
				importer,
				() => 1700000000002,
			);
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(Error);
		expect((caught as Error).message).toContain("Failed to fetch dynamically imported module: retry");
		expect((caught as Error & { cause?: unknown }).cause).toEqual({
			firstErr,
			retryErr,
		});
	});
});
