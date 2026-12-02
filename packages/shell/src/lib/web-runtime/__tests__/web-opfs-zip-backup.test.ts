// @vitest-environment jsdom
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import { WEB_KB_UPDATED_EVENT } from "../web-kb-bridge";
import {
	DEFAULT_SEED_WORK_INDEX_CONTENT,
	OPFS_ZIP_BACKUP_MAX_BYTES,
	OPFS_ZIP_BACKUP_MAX_FILES,
	clearOpfsWorkspaceAfterLogout,
	exportOpfsWorkspaceZip,
	hasUserOpfsFiles,
	importOpfsWorkspaceZip,
	triggerZipDownload,
} from "../web-opfs-zip-backup";

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
	if (typeof blob.arrayBuffer === "function") {
		return new Uint8Array(await blob.arrayBuffer());
	}
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
		reader.onerror = () => reject(reader.error ?? new Error("read_failed"));
		reader.readAsArrayBuffer(blob);
	});
}

describe("web-opfs-zip-backup", () => {
	beforeEach(() => {
		setWebFsForTests(null);
	});

	afterEach(() => {
		setWebFsForTests(null);
		vi.restoreAllMocks();
	});

	describe("hasUserOpfsFiles", () => {
		it("returns false when OPFS is empty or only contains untouched seed work/index.md", async () => {
			const fs = createMemoryWebFs();
			expect(await hasUserOpfsFiles(fs)).toBe(false);

			await fs.writeBytes(
				"naia-adk/work/index.md",
				DEFAULT_SEED_WORK_INDEX_CONTENT,
			);
			expect(await hasUserOpfsFiles(fs)).toBe(false);
		});

		it("returns true when work/index.md is modified by the user", async () => {
			const fs = createMemoryWebFs();
			await fs.writeBytes("naia-adk/work/index.md", "# My Custom Notes\nHello");
			expect(await hasUserOpfsFiles(fs)).toBe(true);
		});

		it("returns true when user files exist in work/, knowledge/, memory-personal.json, or naia-settings/memory/", async () => {
			const cases = [
				"naia-adk/work/report.md",
				"naia-adk/knowledge/faq.md",
				"naia-adk/memory-personal.json",
				"naia-adk/naia-settings/memory/facts.json",
			];
			for (const path of cases) {
				const fs = createMemoryWebFs();
				await fs.writeBytes(path, "user content");
				expect(await hasUserOpfsFiles(fs)).toBe(true);
			}
		});
	});

	describe("export -> clear -> import round-trip", () => {
		it("exports allowed user files with manifest, excludes sensitive/derived/hidden files, clears OPFS, and restores files with KB recompile", async () => {
			const fs = createMemoryWebFs();
			await fs.writeBytes("naia-adk/work/project-plan.md", "# Project Plan\nLaunch Q4.");
			await fs.writeBytes("naia-adk/knowledge/handbook.md", "# Handbook\nSafety rules.");
			await fs.writeBytes("naia-adk/memory-personal.json", '{"likes":"coffee"}');
			await fs.writeBytes("naia-adk/naia-settings/memory/profile.json", '{"role":"lead"}');
			// Must be excluded from export
			await fs.writeBytes("naia-adk/work/data-private/secret.txt", "TOP_SECRET");
			await fs.writeBytes("naia-adk/work/.env", "API_KEY=123");
			await fs.writeBytes(
				"naia-adk/naia-settings/knowledge/workspace/kb.json",
				'{"cached":true}',
			);

			const exported = await exportOpfsWorkspaceZip(fs);
			expect(exported.filename).toMatch(
				/^naia-workspace-backup-\d{8}-\d{6}\.zip$/,
			);
			expect(exported.fileCount).toBe(4);
			expect(exported.totalBytes).toBeGreaterThan(0);

			const zipBytes = await blobToUint8Array(exported.blob);
			const entries = unzipSync(zipBytes);
			expect(Object.keys(entries)).toContain("naia-backup-manifest.json");
			expect(Object.keys(entries)).toContain("work/project-plan.md");
			expect(Object.keys(entries)).toContain("knowledge/handbook.md");
			expect(Object.keys(entries)).toContain("memory-personal.json");
			expect(Object.keys(entries)).toContain("naia-settings/memory/profile.json");
			expect(Object.keys(entries)).not.toContain("work/data-private/secret.txt");
			expect(Object.keys(entries)).not.toContain("work/.env");
			expect(Object.keys(entries)).not.toContain(
				"naia-settings/knowledge/workspace/kb.json",
			);

			const manifest = JSON.parse(
				strFromU8(entries["naia-backup-manifest.json"]),
			);
			expect(manifest.version).toBe(1);
			expect(manifest.fileCount).toBe(4);
			expect(typeof manifest.exportedAt).toBe("string");

			// Clear OPFS and verify WEB_KB_UPDATED_EVENT is dispatched
			const kbEvents: Event[] = [];
			const onKbEvent = (ev: Event) => kbEvents.push(ev);
			window.addEventListener(WEB_KB_UPDATED_EVENT, onKbEvent);

			try {
				await clearOpfsWorkspaceAfterLogout(fs);
				expect(await fs.exists("naia-adk/work/project-plan.md")).toBe(false);
				expect(await fs.exists("naia-adk/knowledge/handbook.md")).toBe(false);
				expect(await fs.exists("naia-adk/memory-personal.json")).toBe(false);
				expect(
					await fs.exists("naia-adk/naia-settings/memory/profile.json"),
				).toBe(false);
				expect(
					await fs.exists("naia-adk/naia-settings/knowledge/workspace/kb.json"),
				).toBe(false);
				expect(await hasUserOpfsFiles(fs)).toBe(false);
				expect(kbEvents.length).toBeGreaterThanOrEqual(1);

				// Import back into clean OPFS
				const beforeImportEvents = kbEvents.length;
				const imported = await importOpfsWorkspaceZip(zipBytes, fs);
				expect(imported.restoredCount).toBe(4);
				expect(imported.skippedCount).toBe(0);
				expect(await fs.readText("naia-adk/work/project-plan.md")).toBe(
					"# Project Plan\nLaunch Q4.",
				);
				expect(await fs.readText("naia-adk/knowledge/handbook.md")).toBe(
					"# Handbook\nSafety rules.",
				);
				expect(await fs.readText("naia-adk/memory-personal.json")).toBe(
					'{"likes":"coffee"}',
				);
				expect(
					await fs.readText("naia-adk/naia-settings/memory/profile.json"),
				).toBe('{"role":"lead"}');

				// Restored docs must be compiled into workspace KB
				const kbJson = await fs.readText(
					"naia-adk/naia-settings/knowledge/workspace/kb.json",
				);
				expect(kbJson).not.toBeNull();
				expect(kbJson).toContain("Project Plan");
				expect(kbJson).toContain("Handbook");
				expect(kbEvents.length).toBeGreaterThan(beforeImportEvents);
			} finally {
				window.removeEventListener(WEB_KB_UPDATED_EVENT, onKbEvent);
			}
		});
	});

	describe("security defenses (Zip-Slip, sensitive paths, zip-bomb)", () => {
		const maliciousPaths = [
			"../evil.md",
			"work/../../evil.md",
			"/abs/evil.md",
			"work\\evil.md",
			"naia-settings/secrets.json",
			".env",
			"work/.env",
			"work/data-private/secret.md",
			"work/.ssh/id_rsa",
			"other/outside-allowlist.md",
		];

		for (const badPath of maliciousPaths) {
			it(`rejects malicious or disallowed path "${badPath}" without writing any files`, async () => {
				const fs = createMemoryWebFs();
				const zipBytes = zipSync({
					"work/good.md": strToU8("ok"),
					[badPath]: strToU8("bad"),
				});

				await expect(importOpfsWorkspaceZip(zipBytes, fs)).rejects.toThrow();
				// Atomic validation: valid sibling file must NOT be written when archive is rejected
				expect(await fs.exists("naia-adk/work/good.md")).toBe(false);
			});
		}

		it("rejects archives exceeding max file count (zip-bomb file count limit)", async () => {
			const fs = createMemoryWebFs();
			const entries: Record<string, Uint8Array> = {};
			for (let i = 0; i < OPFS_ZIP_BACKUP_MAX_FILES + 1; i++) {
				entries[`work/f-${i}.txt`] = strToU8("x");
			}
			const zipBytes = zipSync(entries, { level: 0 });
			await expect(importOpfsWorkspaceZip(zipBytes, fs)).rejects.toThrow(
				/limit|max|files/i,
			);
		});

		it("rejects archives exceeding max uncompressed bytes (zip-bomb byte limit)", async () => {
			const fs = createMemoryWebFs();
			// Highly compressible zero buffer slightly over 50 MiB
			const huge = new Uint8Array(OPFS_ZIP_BACKUP_MAX_BYTES + 1024);
			const zipBytes = zipSync({ "work/huge.bin": huge }, { level: 9 });
			await expect(importOpfsWorkspaceZip(zipBytes, fs)).rejects.toThrow(
				/limit|size|bytes|large/i,
			);
		});
	});

	describe("triggerZipDownload", () => {
		it("creates an object URL, clicks anchor with download filename, and revokes URL", () => {
			const createObjectURL = vi.fn(() => "blob:naia-test-zip");
			const revokeObjectURL = vi.fn();
			const origCreate = URL.createObjectURL;
			const origRevoke = URL.revokeObjectURL;
			URL.createObjectURL = createObjectURL;
			URL.revokeObjectURL = revokeObjectURL;

			const clickSpy = vi
				.spyOn(HTMLAnchorElement.prototype, "click")
				.mockImplementation(() => {});

			try {
				const blob = new Blob([new Uint8Array([1, 2, 3])], {
					type: "application/zip",
				});
				triggerZipDownload(blob, "naia-workspace-backup-20261202-120000.zip");
				expect(createObjectURL).toHaveBeenCalledWith(blob);
				expect(clickSpy).toHaveBeenCalledTimes(1);
				expect(revokeObjectURL).toHaveBeenCalledWith("blob:naia-test-zip");
			} finally {
				URL.createObjectURL = origCreate;
				URL.revokeObjectURL = origRevoke;
			}
		});
	});
});
