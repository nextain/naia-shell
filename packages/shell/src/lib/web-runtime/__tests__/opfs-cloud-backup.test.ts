import { describe, expect, it } from "vitest";
import {
	OPFS_BACKUP_MAX_BYTES,
	OpfsBackupError,
	createEncryptedOpfsBackup,
	decryptOpfsArchive,
	encryptOpfsArchive,
	gzipCompress,
	packOpfsArchive,
	restoreEncryptedOpfsBackup,
	sha256Hex,
} from "../opfs-cloud-backup";
import { createMemoryWebFs, isCanonicalAxPath } from "../web-fs";

describe("opfs-cloud-backup (Zero-Knowledge archive + WebCrypto)", () => {
	it("round-trips OPFS workspace files (work, ax, conversations, naia-settings) with PBKDF2 + AES-256-GCM + SHA-256", async () => {
		const srcFs = createMemoryWebFs();
		const binaryPayload = new Uint8Array([0, 1, 2, 127, 128, 255, 42]);

		await srcFs.writeBytes("naia-adk/work/docs/plan.md", "# Phase 1 Plan\n안녕하세요");
		await srcFs.writeBytes("naia-adk/work/assets/blob.bin", binaryPayload);
		await srcFs.writeBytes("naia-adk/ax/schedule.json", '{"items":[1,2]}');
		await srcFs.writeBytes(
			"naia-adk/conversations/u-test/session-1.jsonl",
			'{"role":"user","text":"hello"}\n',
		);
		await srcFs.writeBytes(
			"naia-adk/naia-settings/config.json",
			'{"locale":"ko"}',
		);
		// Files outside the 4 workspace backup roots should not be packed.
		await srcFs.writeBytes("naia-adk/tmp/ignore.txt", "temp-only");

		const backup = await createEncryptedOpfsBackup("correct-horse-battery-staple", {
			fs: srcFs,
			pbkdf2Iterations: 10_000,
		});

		expect(backup.fileCount).toBe(5);
		expect(backup.sizeBytes).toBe(backup.envelope.byteLength);
		expect(backup.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(await sha256Hex(backup.envelope)).toBe(backup.sha256);

		// Envelope must start with magic NAIABKP1 + version 1
		expect(new TextDecoder().decode(backup.envelope.slice(0, 8))).toBe("NAIABKP1");
		expect(backup.envelope[8]).toBe(1);

		// Ciphertext must not leak plaintext strings
		const rawAscii = new TextDecoder("latin1").decode(backup.envelope);
		expect(rawAscii).not.toContain("Phase 1 Plan");
		expect(rawAscii).not.toContain("session-1.jsonl");

		// Restore into a fresh OPFS instance with pre-existing stale file
		const dstFs = createMemoryWebFs();
		await dstFs.writeBytes("naia-adk/work/stale.txt", "should-be-cleared");

		const restored = await restoreEncryptedOpfsBackup(
			backup.envelope,
			"correct-horse-battery-staple",
			{
				fs: dstFs,
				expectedSha256: backup.sha256,
			},
		);

		expect(restored.fileCount).toBe(5);
		expect(await dstFs.readText("naia-adk/work/docs/plan.md")).toBe(
			"# Phase 1 Plan\n안녕하세요",
		);
		expect(await dstFs.readBytes?.("naia-adk/work/assets/blob.bin")).toEqual(
			binaryPayload,
		);
		expect(await dstFs.readText("naia-adk/ax/schedule.json")).toBe(
			'{"items":[1,2]}',
		);
		expect(
			await dstFs.readText("naia-adk/conversations/u-test/session-1.jsonl"),
		).toBe('{"role":"user","text":"hello"}\n');
		expect(await dstFs.readText("naia-adk/naia-settings/config.json")).toBe(
			'{"locale":"ko"}',
		);
		expect(await dstFs.exists("naia-adk/work/stale.txt")).toBe(false);
		expect(await dstFs.exists("naia-adk/tmp/ignore.txt")).toBe(false);
	});

	it("rejects wrong passphrase cleanly without mutating existing OPFS state", async () => {
		const srcFs = createMemoryWebFs();
		await srcFs.writeBytes("naia-adk/work/note.md", "secret note");

		const backup = await createEncryptedOpfsBackup("right-passphrase", {
			fs: srcFs,
			pbkdf2Iterations: 10_000,
		});

		const dstFs = createMemoryWebFs();
		await dstFs.writeBytes("naia-adk/work/existing.md", "keep-me-intact");
		const beforeSnapshot = dstFs.snapshot();

		await expect(
			restoreEncryptedOpfsBackup(backup.envelope, "wrong-passphrase", {
				fs: dstFs,
				expectedSha256: backup.sha256,
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupError && err.code === "DECRYPTION_FAILED",
		);

		// Existing OPFS must be completely untouched
		expect(dstFs.snapshot()).toEqual(beforeSnapshot);
	});

	it("rejects SHA-256 mismatch before decrypting", async () => {
		const srcFs = createMemoryWebFs();
		await srcFs.writeBytes("naia-adk/work/note.md", "hello");

		const backup = await createEncryptedOpfsBackup("my-pass", {
			fs: srcFs,
			pbkdf2Iterations: 10_000,
		});

		await expect(
			decryptOpfsArchive(backup.envelope, "my-pass", {
				expectedSha256: "0".repeat(64),
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupError && err.code === "HASH_MISMATCH",
		);
	});

	it("enforces the 5 GiB compressed size limit before returning an uploadable envelope", async () => {
		expect(OPFS_BACKUP_MAX_BYTES).toBe(5 * 1024 * 1024 * 1024);

		const srcFs = createMemoryWebFs();
		await srcFs.writeBytes("naia-adk/work/big.txt", "a".repeat(2048));

		await expect(
			createEncryptedOpfsBackup("pass-1234", {
				fs: srcFs,
				maxBytes: 32,
				pbkdf2Iterations: 10_000,
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupError && err.code === "SIZE_LIMIT_EXCEEDED",
		);
	});

	it("rejects empty passphrase", async () => {
		const srcFs = createMemoryWebFs();
		await srcFs.writeBytes("naia-adk/work/a.txt", "data");

		await expect(
			createEncryptedOpfsBackup("   ", {
				fs: srcFs,
				pbkdf2Iterations: 10_000,
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupError && err.code === "EMPTY_PASSPHRASE",
		);
	});

	it("normalizes canonical .ax/ paths consistently across prefixes, slashes, and case", () => {
		expect(isCanonicalAxPath(".ax/schedule.json")).toBe(true);
		expect(isCanonicalAxPath(".ax/work-ledger.json")).toBe(true);
		expect(isCanonicalAxPath("/.ax/schedule.json")).toBe(true);
		expect(isCanonicalAxPath("naia-adk/.ax/schedule.json")).toBe(true);
		expect(isCanonicalAxPath("/naia-adk/.ax/work-ledger.json")).toBe(true);
		expect(isCanonicalAxPath("opfs://naia-adk/.ax/schedule.json")).toBe(true);
		expect(isCanonicalAxPath("OPFS://NAIA-ADK\\.AX\\WORK-LEDGER.JSON")).toBe(
			true,
		);
		expect(isCanonicalAxPath("naia-adk/ax/schedule.json")).toBe(false);
		expect(isCanonicalAxPath("work/.ax/schedule.json")).toBe(false);
		expect(isCanonicalAxPath("naia-adk/.ax/other.json")).toBe(false);
		expect(isCanonicalAxPath("")).toBe(false);
	});

	it("rejects malformed archives with duplicate canonical .ax/ paths before wiping existing workspace files", async () => {
		const duplicatePacked = packOpfsArchive([
			{
				path: "naia-adk/.ax/schedule.json",
				data: new TextEncoder().encode('{"version":1,"items":[{"id":"1"}]}'),
			},
			{
				path: "naia-adk/.ax/schedule.json",
				data: new TextEncoder().encode('{"version":1,"items":[{"id":"2"}]}'),
			},
		]);
		const compressed = await gzipCompress(duplicatePacked);
		const { envelope, sha256 } = await encryptOpfsArchive(
			compressed,
			"dup-pass",
			{ pbkdf2Iterations: 10_000 },
		);

		const dstFs = createMemoryWebFs();
		await dstFs.writeBytes("naia-adk/work/keep.md", "must-not-be-wiped");
		await dstFs.writeBytes(
			"naia-adk/.ax/schedule.json",
			'{"version":1,"items":[{"id":"existing"}]}',
		);
		const before = dstFs.snapshot();

		await expect(
			restoreEncryptedOpfsBackup(envelope, "dup-pass", {
				fs: dstFs,
				expectedSha256: sha256,
				clearBeforeRestore: true,
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupError && err.code === "UNSUPPORTED_ARCHIVE",
		);
		expect(dstFs.snapshot()).toEqual(before);
	});
});
