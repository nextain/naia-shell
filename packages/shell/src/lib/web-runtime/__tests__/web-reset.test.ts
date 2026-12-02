// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNaiaPersistedSettings } from "../../adk-store";
import { Logger } from "../../logger";
import { setWebAssetsModeForTests } from "../web-assets";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
} from "../web-auth";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import { routeCommand } from "../router";
import { handleWebWorkspaceCommand } from "../web-workspace-commands";
import {
	WEB_RESET_FORCE_ONBOARDING_KEY,
	clearWebResetPendingOnboarding,
	hasWebResetPendingOnboarding,
	resetWebAppData,
} from "../web-reset";
import { WebHttpAppStoreAdapter } from "../../app-store-adapter";
import { createOpfsWebFs, type WebFsDirectoryHandle } from "../web-fs";

describe("web-reset (Web-mode Reset -> Onboarding Step 1)", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
		localStorage.clear();
		sessionStorage.clear();
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it("clears OPFS, localStorage/sessionStorage app keys, IndexedDB, marks pending onboarding, and reloads", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({ onboardingComplete: true, userName: "Alice", agentName: "Custom" }),
		);
		await fs.writeBytes("naia-adk/conversations/session-1.jsonl", '{"role":"user","content":"hi"}\n');
		await fs.writeBytes("extra-workspace/notes.md", "# secret notes");

		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				userName: "Alice",
				agentName: "Custom",
				ttsEnabled: true,
			}),
		);
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem("naia-web-secrets", JSON.stringify({ apiKey: "sk-test" }));
		localStorage.setItem("naia-camera-pos", JSON.stringify({ x: 1, y: 2 }));
		localStorage.setItem("vivari-ui-pref", "compact");
		localStorage.setItem("yt-bgm-favorites", "[]");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia-live-key");
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user-42");
		localStorage.setItem("unrelated-third-party-key", "keep-me");

		sessionStorage.setItem("naia-chat-local-session", "sess-123");
		sessionStorage.setItem("vivari-git-token", "ghp-123");

		const deletedDbs: string[] = [];
		const fakeIndexedDb = {
			deleteDatabase: vi.fn((name: string) => {
				deletedDbs.push(name);
				const req: { onsuccess?: (() => void) | null } = {};
				queueMicrotask(() => req.onsuccess?.());
				return req;
			}),
			databases: vi.fn(async () => [
				{ name: "naia-installed-app-storage" },
				{ name: "naia_behavior" },
				{ name: "naia-app:charcard:cards-v1" },
				{ name: "vivari-cache-db" },
				{ name: "unrelated-db" },
			]),
		};
		vi.stubGlobal("indexedDB", fakeIndexedDb);

		const reload = vi.fn();
		await resetWebAppData({ fs, reload });

		// 1. OPFS completely cleared
		expect(await fs.exists("naia-adk/naia-settings/config.json")).toBe(false);
		expect(await fs.exists("naia-adk/conversations/session-1.jsonl")).toBe(false);
		expect(await fs.exists("extra-workspace/notes.md")).toBe(false);
		expect(fs.snapshot()).toEqual({});

		// 2. App localStorage & sessionStorage cleared, auth preserved by default
		expect(localStorage.getItem("naia-config")).toBeNull();
		expect(localStorage.getItem("naia-adk-path")).toBeNull();
		expect(localStorage.getItem("naia-web-secrets")).toBeNull();
		expect(localStorage.getItem("naia-camera-pos")).toBeNull();
		expect(localStorage.getItem("vivari-ui-pref")).toBeNull();
		expect(localStorage.getItem("yt-bgm-favorites")).toBeNull();
		expect(localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)).toBe("naia-live-key");
		expect(localStorage.getItem(WEB_REMOTE_USER_ID_STORAGE_KEY)).toBe("user-42");
		expect(localStorage.getItem("unrelated-third-party-key")).toBe("keep-me");

		expect(sessionStorage.getItem("naia-chat-local-session")).toBeNull();
		expect(sessionStorage.getItem("vivari-git-token")).toBeNull();

		// 3. Shell IndexedDB databases deleted (unrelated DB untouched)
		expect(deletedDbs).toContain("naia-installed-app-storage");
		expect(deletedDbs).toContain("naia_behavior");
		expect(deletedDbs).toContain("naia-app:charcard:cards-v1");
		expect(deletedDbs).toContain("vivari-cache-db");
		expect(deletedDbs).not.toContain("unrelated-db");

		// 4. Pending onboarding flag set & reload triggered
		expect(sessionStorage.getItem(WEB_RESET_FORCE_ONBOARDING_KEY)).toBe("1");
		expect(hasWebResetPendingOnboarding()).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("causes next read_naia_config after reset to seed onboardingComplete: false so Onboarding Step 1 runs", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({ onboardingComplete: true, userName: "Bob" }),
		);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, userName: "Bob" }),
		);

		await resetWebAppData({ fs, skipReload: true });

		// Simulate post-reload boot reading OPFS config
		const rawAfterReset = (await handleWebWorkspaceCommand(
			"read_naia_config",
			{ adkPath: "opfs://naia-adk" },
			fs,
		)) as string;
		const parsedAfterReset = JSON.parse(rawAfterReset) as Record<string, unknown>;
		expect(parsedAfterReset.onboardingComplete).toBe(false);
		expect(parsedAfterReset.userName).toBeUndefined();

		// Flag stays set across read_naia_config so App.tsx hydration & post-login sync
		// keep OnboardingWizard open even when webAuthenticated === true; OnboardingWizard
		// clears it on completion.
		expect(hasWebResetPendingOnboarding()).toBe(true);
		const secondRead = JSON.parse(
			(await handleWebWorkspaceCommand(
				"read_naia_config",
				{ adkPath: "opfs://naia-adk" },
				fs,
			)) as string,
		) as Record<string, unknown>;
		expect(secondRead.onboardingComplete).toBe(false);

		clearWebResetPendingOnboarding();
		expect(hasWebResetPendingOnboarding()).toBe(false);
	});

	it("clears auth keys too when preserveAuth is false", async () => {
		const fs = createMemoryWebFs();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia-live-key");
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user-42");

		await resetWebAppData({ fs, preserveAuth: false, skipReload: true });

		expect(localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)).toBeNull();
		expect(localStorage.getItem(WEB_REMOTE_USER_ID_STORAGE_KEY)).toBeNull();
	});

	it("handles OPFS failure gracefully without aborting storage reset or reload", async () => {
		const brokenFs = {
			async readText() {
				return null;
			},
			async writeBytes() {},
			async exists() {
				return false;
			},
			async ensureDir() {},
			async clearRoot() {
				throw new Error("OPFS unavailable");
			},
		};
		localStorage.setItem("naia-config", JSON.stringify({ onboardingComplete: true }));
		const reload = vi.fn();

		await expect(
			resetWebAppData({ fs: brokenFs, reload }),
		).resolves.toBeUndefined();

		expect(localStorage.getItem("naia-config")).toBeNull();
		expect(hasWebResetPendingOnboarding()).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("routes reset_naia_config_files and reset_window_state in Web mode without desktop_only errors", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({ onboardingComplete: true }),
		);
		await fs.writeBytes(
			"naia-adk/naia-settings/ui-config.json",
			JSON.stringify({ theme: "light" }),
		);

		await expect(
			routeCommand("reset_naia_config_files", { adkPath: "opfs://naia-adk" }),
		).resolves.toBeNull();
		expect(await fs.exists("naia-adk/naia-settings/config.json")).toBe(false);
		expect(await fs.exists("naia-adk/naia-settings/ui-config.json")).toBe(false);

		await expect(routeCommand("reset_window_state")).resolves.toBeNull();
	});

	it("resetNaiaPersistedSettings works in Web mode (clears OPFS + config and marks pending onboarding)", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({ onboardingComplete: true, userName: "Dana" }),
		);
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, userName: "Dana" }),
		);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia-web-token");

		await expect(resetNaiaPersistedSettings()).resolves.toBeUndefined();

		expect(await fs.exists("naia-adk/naia-settings/config.json")).toBe(false);
		expect(localStorage.getItem("naia-config")).toBeNull();
		expect(localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)).toBe("naia-web-token");
		expect(hasWebResetPendingOnboarding()).toBe(true);
	});

	it("leaves 0 installed web apps after reset (no Stage-1 default auto-reinstall) and allows explicit reinstall afterward", async () => {
		const fs = createMemoryWebFs();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				installedWebApps: ["land.naia.slides", "land.naia.charcard"],
			}),
		);

		await resetWebAppData({ fs, skipReload: true });

		// Simulate post-reload Stage-1 WebHttpAppStoreAdapter boot
		const adapter = new WebHttpAppStoreAdapter({
			stage1HostedCatalog: true,
			getShellOrigin: () => "https://dev.naia.land",
			getShellBasePath: () => "/app/",
			getAuthKey: () => "",
			fetchImpl: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
		});

		const installedAfterReset = await adapter.listInstalledManifests();
		expect(installedAfterReset).toEqual([]);

		// Next read_naia_config also records onboardingComplete: false and installedWebApps: []
		const rawCfg = (await handleWebWorkspaceCommand(
			"read_naia_config",
			{ adkPath: "opfs://naia-adk" },
			fs,
		)) as string;
		const parsedCfg = JSON.parse(rawCfg) as Record<string, unknown>;
		expect(parsedCfg.onboardingComplete).toBe(false);
		expect(parsedCfg.installedWebApps).toEqual([]);

		// Explicit reinstall after reset works normally
		await adapter.installApp("land.naia.charcard");
		const afterReinstall = await adapter.listInstalledManifests();
		expect(afterReinstall.map((m) => m.id)).toEqual(["land.naia.charcard"]);
	});

	it("falls back to recursive child removal when OPFS removeEntry(naia-adk, recursive) throws a transient lock error", async () => {
		const nestedFiles = new Set(["notes.md", "secret.txt"]);
		let dirRemoveAttempts = 0;
		const adkDir: WebFsDirectoryHandle = {
			async getDirectoryHandle() {
				throw Object.assign(new Error("not found"), { name: "NotFoundError" });
			},
			async getFileHandle() {
				throw Object.assign(new Error("not found"), { name: "NotFoundError" });
			},
			async removeEntry(name: string) {
				nestedFiles.delete(name);
			},
			async *keys() {
				for (const name of Array.from(nestedFiles)) yield name;
			},
		};
		let adkExists = true;
		const rootDir: WebFsDirectoryHandle = {
			async getDirectoryHandle(name: string) {
				if (name === "naia-adk" && adkExists) return adkDir;
				throw Object.assign(new Error("not found"), { name: "NotFoundError" });
			},
			async getFileHandle() {
				throw Object.assign(new Error("not found"), { name: "NotFoundError" });
			},
			async removeEntry(name: string) {
				if (name === "naia-adk") {
					dirRemoveAttempts += 1;
					if (dirRemoveAttempts === 1) {
						throw Object.assign(new Error("locked"), {
							name: "NoModificationAllowedError",
						});
					}
					if (nestedFiles.size === 0) {
						adkExists = false;
					}
				}
			},
			async *keys() {
				if (adkExists) yield "naia-adk";
			},
		};

		const opfsFs = createOpfsWebFs(async () => rootDir);
		await resetWebAppData({ fs: opfsFs, skipReload: true });

		expect(nestedFiles.size).toBe(0);
		expect(adkExists).toBe(false);
	});

	it("logs a warning when an OPFS entry remains persistently locked during clearRoot while still deleting other entries", async () => {
		const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
		const entries = new Set(["locked.txt", "deletable.txt"]);
		const rootDir: WebFsDirectoryHandle = {
			async getDirectoryHandle() {
				throw Object.assign(new Error("not a directory"), {
					name: "TypeMismatchError",
				});
			},
			async getFileHandle() {
				throw Object.assign(new Error("not found"), { name: "NotFoundError" });
			},
			async removeEntry(name: string) {
				if (name === "locked.txt") {
					throw Object.assign(new Error("still locked"), {
						name: "NoModificationAllowedError",
					});
				}
				entries.delete(name);
			},
			async *keys() {
				for (const name of Array.from(entries)) yield name;
			},
		};

		const opfsFs = createOpfsWebFs(async () => rootDir);
		await opfsFs.clearRoot?.();

		expect(entries.has("deletable.txt")).toBe(false);
		expect(entries.has("locked.txt")).toBe(true);
		expect(warnSpy).toHaveBeenCalledWith(
			"WebFs",
			expect.stringContaining("locked.txt"),
			expect.objectContaining({ entry: "locked.txt" }),
		);
	});

	it("deletes app/SW caches (naia, vivari, workbox, ax-) during reset while preserving unrelated caches", async () => {
		const fs = createMemoryWebFs();
		const deletedCaches: string[] = [];
		const fakeCaches = {
			keys: vi.fn(async () => [
				"naia-runtime-v1",
				"vivari-assets-v1",
				"workbox-precache-v2",
				"ax-api-cache",
				"unrelated-third-party-cache",
			]),
			delete: vi.fn(async (name: string) => {
				deletedCaches.push(name);
				return true;
			}),
		};
		vi.stubGlobal("caches", fakeCaches);

		await resetWebAppData({ fs, skipReload: true });

		expect(deletedCaches).toContain("naia-runtime-v1");
		expect(deletedCaches).toContain("vivari-assets-v1");
		expect(deletedCaches).toContain("workbox-precache-v2");
		expect(deletedCaches).toContain("ax-api-cache");
		expect(deletedCaches).not.toContain("unrelated-third-party-cache");
	});

	it("preserves onboardingComplete: false when concurrent read_naia_config calls race on post-reset boot", async () => {
		const fs = createMemoryWebFs();
		await resetWebAppData({ fs, skipReload: true });

		// Simulate React StrictMode / parallel boot hooks calling read_naia_config concurrently
		const [raw1, raw2] = (await Promise.all([
			handleWebWorkspaceCommand("read_naia_config", { adkPath: "opfs://naia-adk" }, fs),
			handleWebWorkspaceCommand("read_naia_config", { adkPath: "opfs://naia-adk" }, fs),
		])) as [string, string];

		const cfg1 = JSON.parse(raw1) as Record<string, unknown>;
		const cfg2 = JSON.parse(raw2) as Record<string, unknown>;
		expect(cfg1.onboardingComplete).toBe(false);
		expect(cfg2.onboardingComplete).toBe(false);
		expect(cfg2.installedWebApps).toEqual([]);

		// Persisted file in OPFS must also have onboardingComplete: false (not overwritten by racing call)
		const persisted = JSON.parse(
			(await fs.readText("naia-adk/naia-settings/config.json")) ?? "{}",
		) as Record<string, unknown>;
		expect(persisted.onboardingComplete).toBe(false);
		expect(persisted.installedWebApps).toEqual([]);
	});
});
