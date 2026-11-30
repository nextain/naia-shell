import { describe, expect, it, vi } from "vitest";
import {
	OpfsBackupError,
	createEncryptedOpfsBackup,
} from "../opfs-cloud-backup";
import {
	OpfsBackupApiError,
	deleteOpfsBackup,
	downloadAndRestoreOpfsBackup,
	getOpfsBackupMeta,
	uploadEncryptedOpfsBackup,
} from "../opfs-cloud-backup-api";
import { createMemoryWebFs } from "../web-fs";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("opfs-cloud-backup-api (/v1/opfs-backup/* client)", () => {
	it("fetches 1-slot metadata via GET /v1/opfs-backup/meta with bearer auth", async () => {
		const metaPayload = {
			exists: true,
			size_bytes: 1048576,
			sha256: "a".repeat(64),
			updated_at: "2026-11-30T08:00:00Z",
			quota_bytes: 5 * 1024 * 1024 * 1024,
			est_monthly_credits: 1,
			est_daily_credits: 1,
			est_restore_credits: 1,
			grace_expires_at: null,
		};
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
			jsonResponse(metaPayload),
		);

		const meta = await getOpfsBackupMeta({
			baseUrl: "https://api-dev.naia.land/",
			authToken: "naia-test-token",
			fetchImpl,
		});

		expect(meta).toEqual(metaPayload);
		expect(fetchImpl).toHaveBeenCalledWith(
			"https://api-dev.naia.land/v1/opfs-backup/meta",
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: "Bearer naia-test-token",
				}),
			}),
		);
	});

	it("runs full upload flow: upload-url -> SAS PUT with x-ms-blob-type: BlockBlob -> commit", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/readme.md", "hello cloud");

		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const committedMeta = {
			exists: true,
			size_bytes: 200,
			sha256: "",
			updated_at: "2026-11-30T08:05:00Z",
			quota_bytes: 5 * 1024 * 1024 * 1024,
			est_monthly_credits: 1,
			est_daily_credits: 1,
			est_restore_credits: 1,
			grace_expires_at: null,
		};

		const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			calls.push({ url, init });
			if (url.endsWith("/v1/opfs-backup/upload-url")) {
				return jsonResponse({
					upload_id: "upl-123",
					upload_url: "https://blob.example/container/staging.enc?sig=abc",
					expires_at: "2026-11-30T08:15:00Z",
				});
			}
			if (url.startsWith("https://blob.example/")) {
				return new Response(null, { status: 201 });
			}
			if (url.endsWith("/v1/opfs-backup/commit")) {
				const parsed = JSON.parse(String(init?.body)) as {
					upload_id: string;
					sha256: string;
				};
				committedMeta.sha256 = parsed.sha256;
				return jsonResponse(committedMeta);
			}
			throw new Error(`unexpected url: ${url}`);
		});

		const progressEvents: Array<{ loaded: number; total: number }> = [];
		const result = await uploadEncryptedOpfsBackup("my-secret-pass", {
			fs,
			pbkdf2Iterations: 10_000,
			onProgress: (p) => progressEvents.push(p),
			deps: {
				baseUrl: "https://api-dev.naia.land",
				authToken: "tok-1",
				fetchImpl,
			},
		});

		expect(result.meta.exists).toBe(true);
		expect(result.fileCount).toBe(1);
		expect(calls.map((c) => c.url)).toEqual([
			"https://api-dev.naia.land/v1/opfs-backup/upload-url",
			"https://blob.example/container/staging.enc?sig=abc",
			"https://api-dev.naia.land/v1/opfs-backup/commit",
		]);

		// Verify SAS PUT headers
		const putHeaders = new Headers(calls[1].init?.headers);
		expect(calls[1].init?.method).toBe("PUT");
		expect(putHeaders.get("x-ms-blob-type")).toBe("BlockBlob");
		expect(putHeaders.get("Content-Type")).toBe("application/octet-stream");
		// Must not send gateway Authorization header to Azure SAS URL
		expect(putHeaders.get("Authorization")).toBeNull();

		// Verify commit body
		const commitBody = JSON.parse(String(calls[2].init?.body));
		expect(commitBody).toEqual({
			upload_id: "upl-123",
			sha256: result.sha256,
		});
		expect(progressEvents.length).toBeGreaterThanOrEqual(1);
		expect(progressEvents.at(-1)?.loaded).toBe(result.sizeBytes);
	});

	it("runs full download flow and rejects SHA-256 mismatch before restoring", async () => {
		const srcFs = createMemoryWebFs();
		await srcFs.writeBytes("naia-adk/work/doc.md", "restored content");
		const backup = await createEncryptedOpfsBackup("restore-pass", {
			fs: srcFs,
			pbkdf2Iterations: 10_000,
		});

		// 1) Happy path download + restore
		const okFetch = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith("/v1/opfs-backup/download-url")) {
				return jsonResponse({
					download_url: "https://blob.example/container/slot.enc?sig=get1",
					size_bytes: backup.sizeBytes,
					sha256: backup.sha256,
					charged_credits: 2,
				});
			}
			if (url.startsWith("https://blob.example/")) {
				return new Response(new Uint8Array(backup.envelope), { status: 200 });
			}
			throw new Error(`unexpected url: ${url}`);
		});

		const dstFs = createMemoryWebFs();
		const restored = await downloadAndRestoreOpfsBackup("restore-pass", {
			fs: dstFs,
			deps: {
				baseUrl: "https://api-dev.naia.land",
				authToken: "tok-1",
				fetchImpl: okFetch,
			},
		});
		expect(restored.fileCount).toBe(1);
		expect(restored.chargedCredits).toBe(2);
		expect(await dstFs.readText("naia-adk/work/doc.md")).toBe(
			"restored content",
		);

		// 2) Tampered blob fails SHA-256 check and does NOT mutate OPFS
		const tampered = new Uint8Array(backup.envelope);
		tampered[tampered.length - 1] ^= 0xff;
		const badFetch = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith("/v1/opfs-backup/download-url")) {
				return jsonResponse({
					download_url: "https://blob.example/container/slot.enc?sig=get2",
					size_bytes: backup.sizeBytes,
					sha256: backup.sha256,
					charged_credits: 2,
				});
			}
			return new Response(tampered, { status: 200 });
		});

		const protectedFs = createMemoryWebFs();
		await protectedFs.writeBytes("naia-adk/work/keep.md", "untouched");
		await expect(
			downloadAndRestoreOpfsBackup("restore-pass", {
				fs: protectedFs,
				deps: {
					baseUrl: "https://api-dev.naia.land",
					authToken: "tok-1",
					fetchImpl: badFetch,
				},
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				(err instanceof OpfsBackupApiError || err instanceof OpfsBackupError) &&
				err.code === "HASH_MISMATCH",
		);
		expect(await protectedFs.readText("naia-adk/work/keep.md")).toBe(
			"untouched",
		);
	});

	it("deletes 1-slot backup via DELETE /v1/opfs-backup", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(null, { status: 204 }),
		);

		await deleteOpfsBackup({
			baseUrl: "https://api-dev.naia.land",
			authToken: "tok-del",
			fetchImpl,
		});

		expect(fetchImpl).toHaveBeenCalledWith(
			"https://api-dev.naia.land/v1/opfs-backup",
			expect.objectContaining({
				method: "DELETE",
				headers: expect.objectContaining({
					Authorization: "Bearer tok-del",
				}),
			}),
		);
	});

	it("maps 402 insufficient credits, 413 payload too large, and 401 unauthorized to clear errors", async () => {
		const makeFetch = (status: number) =>
			vi.fn<typeof fetch>().mockResolvedValueOnce(
				jsonResponse({ detail: "error" }, status),
			);

		await expect(
			getOpfsBackupMeta({
				baseUrl: "https://api-dev.naia.land",
				authToken: "tok",
				fetchImpl: makeFetch(402),
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupApiError &&
				err.status === 402 &&
				err.code === "INSUFFICIENT_CREDITS" &&
				err.message.includes("크레딧"),
		);

		await expect(
			getOpfsBackupMeta({
				baseUrl: "https://api-dev.naia.land",
				authToken: "tok",
				fetchImpl: makeFetch(413),
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupApiError &&
				err.status === 413 &&
				err.code === "PAYLOAD_TOO_LARGE",
		);

		await expect(
			getOpfsBackupMeta({
				baseUrl: "https://api-dev.naia.land",
				authToken: "tok",
				fetchImpl: makeFetch(401),
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupApiError &&
				err.status === 401 &&
				err.code === "UNAUTHORIZED",
		);
	});

	it("rejects >5 GiB backup before making any API call", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/a.txt", "x".repeat(512));
		const fetchImpl = vi.fn<typeof fetch>();

		await expect(
			uploadEncryptedOpfsBackup("pass", {
				fs,
				maxBytes: 16,
				pbkdf2Iterations: 10_000,
				deps: {
					baseUrl: "https://api-dev.naia.land",
					authToken: "tok",
					fetchImpl,
				},
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof OpfsBackupError && err.code === "SIZE_LIMIT_EXCEEDED",
		);
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
