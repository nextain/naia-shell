// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { installVivariCodexEngineFromBuild } from "../vivari-codex-assets";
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
});
