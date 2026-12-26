import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	BridgeAttachmentError,
	type BridgeAttachmentMeta,
	type BridgeServerHandle,
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	MAX_BRIDGE_ATTACHMENT_BYTES,
	MasterAttachmentsStore,
	MasterLeaseClientTracker,
	parseMultipartAttachment,
	type RelayBridgeClientHandle,
	type RelayServerHandle,
	validateBridgeAttachment,
} from "../src/index.js";

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		await cleanups.pop()?.();
	}
});

async function makeTempDir(prefix = "naia-master-attachments-"): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
	return dir;
}

// Valid magic-byte fixtures
const PNG_BYTES = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.from("0123456789ABCDEF-png-payload-bytes"),
]);
const JPEG_BYTES = Buffer.concat([
	Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
	Buffer.from("jpeg-body-bytes"),
]);
const GIF_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;");
const WEBP_BYTES = Buffer.concat([
	Buffer.from("RIFF", "ascii"),
	Buffer.from([0x10, 0x00, 0x00, 0x00]),
	Buffer.from("WEBP", "ascii"),
	Buffer.from("VP8 payload"),
]);
const MP4_BYTES = Buffer.concat([
	Buffer.from([0x00, 0x00, 0x00, 0x18]),
	Buffer.from("ftypisom", "ascii"),
	Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz"),
]);
const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const ZIP_BYTES = Buffer.concat([
	Buffer.from([0x50, 0x4b, 0x03, 0x04]),
	Buffer.from("zip-archive-bytes"),
]);
const OLE2_BYTES = Buffer.concat([
	Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
	Buffer.from("ole2-doc-bytes"),
]);
const WEBM_BYTES = Buffer.concat([
	Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
	Buffer.from("webm-audio-bytes"),
]);
const OGG_BYTES = Buffer.from("OggS\x00\x02ogg-audio-payload");
const MP3_BYTES = Buffer.concat([Buffer.from("ID3"), Buffer.from("mp3-frames")]);
const WAV_BYTES = Buffer.concat([
	Buffer.from("RIFF", "ascii"),
	Buffer.from([0x24, 0x00, 0x00, 0x00]),
	Buffer.from("WAVE", "ascii"),
	Buffer.from("fmt wav-body"),
]);

function sha256Hex(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

function buildMultipartBody(
	boundary: string,
	files: Array<{ fieldName?: string; filename: string; contentType?: string; data: Buffer }>,
): Buffer {
	const chunks: Buffer[] = [];
	for (const file of files) {
		chunks.push(
			Buffer.from(
				`--${boundary}\r\n` +
					`Content-Disposition: form-data; name="${file.fieldName ?? "file"}"; filename="${file.filename}"\r\n` +
					`Content-Type: ${file.contentType ?? "application/octet-stream"}\r\n\r\n`,
				"utf8",
			),
		);
		chunks.push(file.data);
		chunks.push(Buffer.from("\r\n", "utf8"));
	}
	chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
	return Buffer.concat(chunks);
}

async function startBridge(
	extra: Partial<Parameters<typeof createBridgeServer>[0]> = {},
) {
	const dir = await makeTempDir();
	const stateDir = extra.stateDir ?? path.join(dir, "state");
	const handle: BridgeServerHandle = await createBridgeServer({
		stateDir,
		port: 0,
		...extra,
	});
	cleanups.push(() => handle.close());
	const baseUrl = `http://127.0.0.1:${handle.port}`;

	async function pairDevice(metadata?: {
		deviceName?: string;
		platform?: "pc" | "mobile" | "web";
	}) {
		const { code } = handle.pairingStore.generateCode();
		const res = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code, ...metadata }),
		});
		expect(res.status).toBe(200);
		return (await res.json()) as {
			token: string;
			tokenId: string;
			expiresAt: number;
		};
	}

	const primary = await pairDevice({ deviceName: "Primary PC", platform: "pc" });

	const authedFetch = (
		route: string,
		init: RequestInit = {},
		bearer = primary.token,
	) =>
		fetch(`${baseUrl}${route}`, {
			...init,
			headers: {
				authorization: `Bearer ${bearer}`,
				...init.headers,
			},
		});

	return { dir, stateDir, handle, baseUrl, primary, pairDevice, authedFetch };
}

describe("master-attachments fail-closed validation & multipart parser", () => {
	it("accepts valid magic bytes across images, video, audio, documents, and UTF-8 text/JSON", () => {
		const cases: Array<{
			name: string;
			data: Buffer;
			mime: string;
			kind: "image" | "video" | "audio" | "file";
		}> = [
			{ name: "photo.png", data: PNG_BYTES, mime: "image/png", kind: "image" },
			{ name: "pic.jpg", data: JPEG_BYTES, mime: "image/jpeg", kind: "image" },
			{ name: "anim.gif", data: GIF_BYTES, mime: "image/gif", kind: "image" },
			{ name: "sticker.webp", data: WEBP_BYTES, mime: "image/webp", kind: "image" },
			{ name: "clip.mp4", data: MP4_BYTES, mime: "video/mp4", kind: "video" },
			{ name: "voice.m4a", data: MP4_BYTES, mime: "audio/mp4", kind: "audio" },
			{ name: "voice.webm", data: WEBM_BYTES, mime: "audio/webm", kind: "audio" },
			{ name: "voice.ogg", data: OGG_BYTES, mime: "audio/ogg", kind: "audio" },
			{ name: "track.mp3", data: MP3_BYTES, mime: "audio/mpeg", kind: "audio" },
			{ name: "clip.wav", data: WAV_BYTES, mime: "audio/wav", kind: "audio" },
			{ name: "report.pdf", data: PDF_BYTES, mime: "application/pdf", kind: "file" },
			{ name: "archive.zip", data: ZIP_BYTES, mime: "application/zip", kind: "file" },
			{
				name: "sheet.xlsx",
				data: ZIP_BYTES,
				mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				kind: "file",
			},
			{
				name: "doc.hwpx",
				data: ZIP_BYTES,
				mime: "application/hwp+zip",
				kind: "file",
			},
			{ name: "legacy.doc", data: OLE2_BYTES, mime: "application/msword", kind: "file" },
			{ name: "legacy.hwp", data: OLE2_BYTES, mime: "application/x-hwp", kind: "file" },
			{
				name: "notes.txt",
				data: Buffer.from("Hello Naia 한글 텍스트\n", "utf8"),
				mime: "text/plain",
				kind: "file",
			},
			{
				name: "readme.md",
				data: Buffer.from("# Title\n\nBody\n", "utf8"),
				mime: "text/markdown",
				kind: "file",
			},
			{
				name: "data.json",
				data: Buffer.from(JSON.stringify({ ok: true, count: 3 }), "utf8"),
				mime: "application/json",
				kind: "file",
			},
		];

		for (const tc of cases) {
			const result = validateBridgeAttachment(tc.name, tc.data);
			expect(result, tc.name).toEqual({
				mime: tc.mime,
				kind: tc.kind,
				sha256: sha256Hex(tc.data),
				size: tc.data.length,
			});
		}
	});

	it("rejects magic-byte spoofs, dangerous double extensions, forbidden types, traversal names, and >25 MiB payloads", () => {
		const expectErr = (
			fn: () => unknown,
			expectedStatus: number,
			label: string,
		) => {
			let caught: unknown;
			try {
				fn();
			} catch (err) {
				caught = err;
			}
			expect(caught, label).toBeInstanceOf(BridgeAttachmentError);
			expect((caught as BridgeAttachmentError).status, label).toBe(expectedStatus);
		};

		// Spoofed PNG with plain text bytes
		expectErr(
			() => validateBridgeAttachment("fake.png", Buffer.from("not a png at all")),
			400,
			"spoofed png",
		);
		// Spoofed txt with MZ / ELF / PDF / ZIP magic bytes
		expectErr(
			() => validateBridgeAttachment("pe.txt", Buffer.from("MZhello")),
			400,
			"MZ spoof in txt",
		);
		expectErr(
			() =>
				validateBridgeAttachment(
					"elf.txt",
					Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("elf")]),
				),
			400,
			"ELF spoof in txt",
		);
		// Invalid JSON
		expectErr(
			() => validateBridgeAttachment("broken.json", Buffer.from("{not-json")),
			400,
			"invalid json",
		);
		// Dangerous double extensions
		expectErr(
			() => validateBridgeAttachment("photo.exe.png", PNG_BYTES),
			400,
			"double ext .exe.png",
		);
		expectErr(
			() => validateBridgeAttachment("payload.html.pdf", PDF_BYTES),
			400,
			"double ext .html.pdf",
		);
		expectErr(
			() => validateBridgeAttachment("script.js.txt", Buffer.from("hi")),
			400,
			"double ext .js.txt",
		);
		// Disallowed extensions (.svg, .html, .exe)
		expectErr(
			() => validateBridgeAttachment("icon.svg", Buffer.from("<svg/>")),
			400,
			"svg forbidden",
		);
		expectErr(
			() => validateBridgeAttachment("page.html", Buffer.from("<html></html>")),
			400,
			"html forbidden",
		);
		// Path traversal and invalid filenames
		for (const badName of [
			"../a.png",
			"dir/a.png",
			"dir\\a.png",
			".hidden.png",
			"trailing.",
			" leading.png",
			"a:b.png",
			"a%20b.png",
			"bad\x00.png",
			"",
			`${"a".repeat(252)}.png`,
		]) {
			expectErr(
				() => validateBridgeAttachment(badName, PNG_BYTES),
				400,
				`bad filename: ${JSON.stringify(badName)}`,
			);
		}

		// Exceeds 25 MiB -> 413
		const oversized = Buffer.alloc(MAX_BRIDGE_ATTACHMENT_BYTES + 1, 0x41);
		expectErr(
			() => validateBridgeAttachment("huge.txt", oversized),
			413,
			">25 MiB rejected with 413",
		);
	});

	it("parses single-file multipart payloads and rejects malformed or multi-file uploads", () => {
		const boundary = "----NaiaTestBoundary1234";
		const body = buildMultipartBody(boundary, [
			{ filename: "photo.png", contentType: "image/png", data: PNG_BYTES },
		]);
		const parsed = parseMultipartAttachment(
			`multipart/form-data; boundary=${boundary}`,
			body,
		);
		expect(parsed.name).toBe("photo.png");
		expect(parsed.data.equals(PNG_BYTES)).toBe(true);

		// Multi-file rejected
		const multiBody = buildMultipartBody(boundary, [
			{ filename: "a.png", data: PNG_BYTES },
			{ filename: "b.png", data: PNG_BYTES },
		]);
		expect(() =>
			parseMultipartAttachment(`multipart/form-data; boundary=${boundary}`, multiBody),
		).toThrow(BridgeAttachmentError);

		// Spoofed multipart content rejected
		const spoofedBody = buildMultipartBody(boundary, [
			{ filename: "fake.png", contentType: "image/png", data: Buffer.from("plain text") },
		]);
		expect(() =>
			parseMultipartAttachment(`multipart/form-data; boundary=${boundary}`, spoofedBody),
		).toThrow(BridgeAttachmentError);
	});
});

describe("HTTP /v1/attachments upload, persistence, serving, Range streaming, quota, fencing & delete", () => {
	it("uploads via multipart/form-data and application/octet-stream, persists across restart, and never leaks host paths", async () => {
		const dir = await makeTempDir();
		const stateDir = path.join(dir, "state");
		let nowMs = 1_700_000_000_000;

		const ctx = await startBridge({ stateDir, now: () => nowMs });

		// 1. Upload PNG via multipart/form-data (client lies with text/plain Content-Type, server sniffs image/png)
		const boundary = "----NaiaMultipartUpload";
		const multipartBody = buildMultipartBody(boundary, [
			{ filename: "capture.png", contentType: "text/plain", data: PNG_BYTES },
		]);
		const res1 = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": `multipart/form-data; boundary=${boundary}`,
			},
			body: new Uint8Array(multipartBody),
		});
		expect(res1.status).toBe(201);
		const raw1 = await res1.text();
		expect(raw1).not.toContain(stateDir);
		expect(raw1).not.toContain(dir);
		expect(raw1).not.toContain("master-attachments");
		const meta1 = JSON.parse(raw1) as BridgeAttachmentMeta;
		expect(meta1).toMatchObject({
			name: "capture.png",
			mime: "image/png",
			size: PNG_BYTES.length,
			sha256: sha256Hex(PNG_BYTES),
			kind: "image",
			deviceId: ctx.primary.tokenId,
			masterEpoch: 0,
			url: `/v1/attachments/${meta1.id}`,
		});

		// 2. Upload MP4 via application/octet-stream + x-attachment-filename
		nowMs += 5_000;
		const res2 = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": "application/octet-stream",
				"x-attachment-filename": "demo.mp4",
			},
			body: new Uint8Array(MP4_BYTES),
		});
		expect(res2.status).toBe(201);
		const raw2 = await res2.text();
		expect(raw2).not.toContain(stateDir);
		const meta2 = JSON.parse(raw2) as BridgeAttachmentMeta;
		expect(meta2).toMatchObject({
			name: "demo.mp4",
			mime: "video/mp4",
			size: MP4_BYTES.length,
			sha256: sha256Hex(MP4_BYTES),
			kind: "video",
			url: `/v1/attachments/${meta2.id}`,
		});

		// Verify 0o600 permissions on index.json and blob
		const indexStat = await fs.stat(ctx.handle.masterAttachmentsStore.indexFilePath);
		expect(indexStat.mode & 0o777).toBe(0o600);
		const blobStat = await fs.stat(
			path.join(ctx.handle.masterAttachmentsStore.blobsDir, meta1.id),
		);
		expect(blobStat.mode & 0o777).toBe(0o600);

		// GET /v1/attachments returns newest first with no host path
		const listRes = await ctx.authedFetch("/v1/attachments");
		expect(listRes.status).toBe(200);
		const rawList = await listRes.text();
		expect(rawList).not.toContain(stateDir);
		const listed = JSON.parse(rawList) as { attachments: BridgeAttachmentMeta[] };
		expect(listed.attachments.map((a) => a.id)).toEqual([meta2.id, meta1.id]);

		// Restart store: new instance reads persisted index + blobs
		const restarted = new MasterAttachmentsStore({ stateDir });
		const restartedList = await restarted.listAttachments();
		expect(restartedList.map((a) => a.id)).toEqual([meta2.id, meta1.id]);
		const readBack = await restarted.readAttachmentRange(meta1.id);
		expect(readBack.data.equals(PNG_BYTES)).toBe(true);

		// Reject spoofed upload over HTTP with 400
		const badRes = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": "application/octet-stream",
				"x-attachment-filename": "spoof.png",
			},
			body: new Uint8Array(Buffer.from("plain text not png")),
		});
		expect(badRes.status).toBe(400);
		const badText = await badRes.text();
		expect(badText).not.toContain(stateDir);
	});

	it("serves inline headers for PNG/MP4/legacy audio/mp4, attachment disposition for PDF/ZIP, 206 Range streaming, 416 bad range, and 404 on missing disk blob", async () => {
		const ctx = await startBridge();

		const uploadRaw = async (filename: string, bytes: Buffer) => {
			const res = await ctx.authedFetch("/v1/attachments", {
				method: "POST",
				headers: {
					"content-type": "application/octet-stream",
					"x-attachment-filename": filename,
				},
				body: new Uint8Array(bytes),
			});
			expect(res.status).toBe(201);
			return (await res.json()) as BridgeAttachmentMeta;
		};

		const pngMeta = await uploadRaw("image.png", PNG_BYTES);
		const mp4Meta = await uploadRaw("video.mp4", MP4_BYTES);
		const pdfMeta = await uploadRaw("manual.pdf", PDF_BYTES);
		const zipMeta = await uploadRaw("bundle.zip", ZIP_BYTES);

		// PNG -> inline + nosniff + Accept-Ranges + ETag
		const pngRes = await ctx.authedFetch(pngMeta.url);
		expect(pngRes.status).toBe(200);
		expect(pngRes.headers.get("content-type")).toBe("image/png");
		expect(pngRes.headers.get("content-disposition")).toBe("inline");
		expect(pngRes.headers.get("x-content-type-options")).toBe("nosniff");
		expect(pngRes.headers.get("accept-ranges")).toBe("bytes");
		expect(pngRes.headers.get("etag")).toBe(`"${pngMeta.sha256}"`);
		expect(Buffer.from(await pngRes.arrayBuffer()).equals(PNG_BYTES)).toBe(true);

		// MP4 -> inline + Range 206 Partial Content
		const mp4Full = await ctx.authedFetch(mp4Meta.url);
		expect(mp4Full.status).toBe(200);
		expect(mp4Full.headers.get("content-type")).toBe("video/mp4");
		expect(mp4Full.headers.get("content-disposition")).toBe("inline");

		const mp4Range = await ctx.authedFetch(mp4Meta.url, {
			headers: { range: "bytes=4-15" },
		});
		expect(mp4Range.status).toBe(206);
		expect(mp4Range.headers.get("content-type")).toBe("video/mp4");
		expect(mp4Range.headers.get("content-disposition")).toBe("inline");
		expect(mp4Range.headers.get("x-content-type-options")).toBe("nosniff");
		expect(mp4Range.headers.get("accept-ranges")).toBe("bytes");
		expect(mp4Range.headers.get("etag")).toBe(`"${mp4Meta.sha256}"`);
		expect(mp4Range.headers.get("content-range")).toBe(
			`bytes 4-15/${MP4_BYTES.length}`,
		);
		const rangeBuf = Buffer.from(await mp4Range.arrayBuffer());
		expect(rangeBuf.equals(MP4_BYTES.subarray(4, 16))).toBe(true);

		// Suffix range bytes=-10
		const suffixRange = await ctx.authedFetch(mp4Meta.url, {
			headers: { range: "bytes=-10" },
		});
		expect(suffixRange.status).toBe(206);
		expect(suffixRange.headers.get("content-range")).toBe(
			`bytes ${MP4_BYTES.length - 10}-${MP4_BYTES.length - 1}/${MP4_BYTES.length}`,
		);
		expect(
			Buffer.from(await suffixRange.arrayBuffer()).equals(
				MP4_BYTES.subarray(MP4_BYTES.length - 10),
			),
		).toBe(true);

		// Bad ranges -> 416 with Content-Range: bytes */<size>
		for (const badRange of [
			`bytes=${MP4_BYTES.length + 10}-${MP4_BYTES.length + 20}`,
			"bytes=10-5",
			"bytes=0-3, 5-8",
			"items=0-5",
			"bytes=-0",
		]) {
			const badRes = await ctx.authedFetch(mp4Meta.url, {
				headers: { range: badRange },
			});
			expect(badRes.status, badRange).toBe(416);
			expect(badRes.headers.get("content-range"), badRange).toBe(
				`bytes */${MP4_BYTES.length}`,
			);
		}

		// PDF & ZIP -> Content-Disposition: attachment; filename="..."
		const pdfRes = await ctx.authedFetch(pdfMeta.url);
		expect(pdfRes.status).toBe(200);
		expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
		expect(pdfRes.headers.get("content-disposition")).toBe(
			'attachment; filename="manual.pdf"',
		);
		expect(pdfRes.headers.get("x-content-type-options")).toBe("nosniff");

		const zipRes = await ctx.authedFetch(zipMeta.url);
		expect(zipRes.status).toBe(200);
		expect(zipRes.headers.get("content-type")).toBe("application/zip");
		expect(zipRes.headers.get("content-disposition")).toBe(
			'attachment; filename="bundle.zip"',
		);

		// Legacy audio/mp4 + .mp4 filename normalized to video/mp4 + inline
		const legacyIndex = JSON.parse(
			await fs.readFile(ctx.handle.masterAttachmentsStore.indexFilePath, "utf8"),
		) as { version: 1; attachments: BridgeAttachmentMeta[] };
		const legacyEntry = legacyIndex.attachments.find((a) => a.id === mp4Meta.id)!;
		legacyEntry.mime = "audio/mp4";
		await fs.writeFile(
			ctx.handle.masterAttachmentsStore.indexFilePath,
			`${JSON.stringify(legacyIndex, null, 2)}\n`,
			{ mode: 0o600 },
		);
		const restartedBridge = await startBridge({ stateDir: ctx.stateDir });
		const legacyRes = await restartedBridge.authedFetch(mp4Meta.url);
		expect(legacyRes.status).toBe(200);
		expect(legacyRes.headers.get("content-type")).toBe("video/mp4");
		expect(legacyRes.headers.get("content-disposition")).toBe("inline");

		// Missing disk blob (ENOENT) -> 404 attachment_not_found without leaking path
		await fs.unlink(
			path.join(ctx.handle.masterAttachmentsStore.blobsDir, pngMeta.id),
		);
		const missingRes = await ctx.authedFetch(pngMeta.url);
		expect(missingRes.status).toBe(404);
		const missingText = await missingRes.text();
		expect(JSON.parse(missingText)).toMatchObject({
			error: "attachment_not_found",
		});
		expect(missingText).not.toContain(ctx.stateDir);

		// Non-ASCII filename via multipart gets RFC 5987 safe Content-Disposition
		const koBoundary = "----NaiaKoFilenameBoundary";
		const koBody = buildMultipartBody(koBoundary, [
			{ filename: "보고서.pdf", contentType: "application/pdf", data: PDF_BYTES },
		]);
		const koUp = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: { "content-type": `multipart/form-data; boundary=${koBoundary}` },
			body: new Uint8Array(koBody),
		});
		expect(koUp.status).toBe(201);
		const koMeta = (await koUp.json()) as BridgeAttachmentMeta;
		const koGet = await ctx.authedFetch(koMeta.url);
		expect(koGet.status).toBe(200);
		expect(koGet.headers.get("content-disposition")).toBe(
			`attachment; filename="___.pdf"; filename*=UTF-8''${encodeURIComponent("보고서.pdf")}`,
		);

		// Unauthorized without Bearer token -> 401
		const unauth = await fetch(`${ctx.baseUrl}/v1/attachments`);
		expect(unauth.status).toBe(401);
	});

	it("serializes concurrent uploads against quota without leaving orphan blobs", async () => {
		const ctx = await startBridge({
			masterAttachmentsQuotaBytes: PNG_BYTES.length + 5,
		});

		const [r1, r2] = await Promise.all([
			ctx.authedFetch("/v1/attachments", {
				method: "POST",
				headers: {
					"content-type": "application/octet-stream",
					"x-attachment-filename": "race-1.png",
				},
				body: new Uint8Array(PNG_BYTES),
			}),
			ctx.authedFetch("/v1/attachments", {
				method: "POST",
				headers: {
					"content-type": "application/octet-stream",
					"x-attachment-filename": "race-2.png",
				},
				body: new Uint8Array(PNG_BYTES),
			}),
		]);

		const statuses = [r1.status, r2.status].sort();
		expect(statuses).toEqual([201, 413]);

		const blobFiles = await fs.readdir(ctx.handle.masterAttachmentsStore.blobsDir);
		expect(blobFiles).toHaveLength(1);
	});

	it("enforces quota (413), master lease fencing (503/409), device_revoked (403), and DELETE freeing quota", async () => {
		let nowMs = 10_000;
		const tracker = new MasterLeaseClientTracker({
			nowMonoMs: () => nowMs,
			nowWallMs: () => nowMs,
			role: "master",
			accountId: "acct-att-1",
		});
		const seq = tracker.beginHeartbeat(4);
		tracker.handleAck({
			heartbeatSeq: seq,
			masterEpoch: 4,
			serverRemainingMs: 30_000,
			leaseTtlMs: 30_000,
		});

		const ctx = await startBridge({
			masterAttachmentsQuotaBytes: PNG_BYTES.length + 10,
			opfsAccountScoped: true,
			opfsMasterLease: () => ({
				masterEpoch: tracker.masterEpoch,
				role: "master",
				assertActiveMasterLease: () => tracker.assertActiveMasterLease(),
			}),
		});

		// Stale master epoch -> 409 stale_master_epoch
		const staleEpochRes = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": "application/octet-stream",
				"x-attachment-filename": "first.png",
				"x-master-epoch": "3",
			},
			body: new Uint8Array(PNG_BYTES),
		});
		expect(staleEpochRes.status).toBe(409);
		expect(await staleEpochRes.json()).toMatchObject({
			error: "stale_master_epoch",
			currentMasterEpoch: 4,
		});

		// Matching epoch -> 201
		const okRes = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": "application/octet-stream",
				"x-attachment-filename": "first.png",
				"x-master-epoch": "4",
			},
			body: new Uint8Array(PNG_BYTES),
		});
		expect(okRes.status).toBe(201);
		const firstMeta = (await okRes.json()) as BridgeAttachmentMeta;
		expect(firstMeta.masterEpoch).toBe(4);

		// Second upload exceeds quota -> 413 attachment_quota_exceeded
		const quotaRes = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": "application/octet-stream",
				"x-attachment-filename": "second.png",
				"x-master-epoch": "4",
			},
			body: new Uint8Array(PNG_BYTES),
		});
		expect(quotaRes.status).toBe(413);
		expect(await quotaRes.json()).toMatchObject({
			error: "attachment_quota_exceeded",
		});

		// DELETE with stale epoch -> 409 stale_master_epoch
		const delStale = await ctx.authedFetch(firstMeta.url, {
			method: "DELETE",
			headers: { "x-master-epoch": "2" },
		});
		expect(delStale.status).toBe(409);
		expect(await delStale.json()).toMatchObject({
			error: "stale_master_epoch",
			currentMasterEpoch: 4,
		});

		// DELETE with valid epoch -> 200 { ok: true, id } + removes blob + frees quota
		const delOk = await ctx.authedFetch(firstMeta.url, {
			method: "DELETE",
			headers: { "x-master-epoch": "4" },
		});
		expect(delOk.status).toBe(200);
		expect(await delOk.json()).toEqual({ ok: true, id: firstMeta.id });

		// Blob removed on disk & GET returns 404
		await expect(
			fs.stat(path.join(ctx.handle.masterAttachmentsStore.blobsDir, firstMeta.id)),
		).rejects.toThrow();
		const getDeleted = await ctx.authedFetch(firstMeta.url);
		expect(getDeleted.status).toBe(404);

		// Upload succeeds now that quota was freed
		const afterFreeRes = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": "application/octet-stream",
				"x-attachment-filename": "second.png",
				"x-master-epoch": "4",
			},
			body: new Uint8Array(PNG_BYTES),
		});
		expect(afterFreeRes.status).toBe(201);
		const secondMeta = (await afterFreeRes.json()) as BridgeAttachmentMeta;

		// Expire lease -> POST and DELETE both fail with 503 master_lease_expired (retryable: true)
		nowMs += 35_000;
		const expiredUpload = await ctx.authedFetch("/v1/attachments", {
			method: "POST",
			headers: {
				"content-type": "application/octet-stream",
				"x-attachment-filename": "third.png",
				"x-master-epoch": "4",
			},
			body: new Uint8Array(PNG_BYTES),
		});
		expect(expiredUpload.status).toBe(503);
		expect(await expiredUpload.json()).toMatchObject({
			error: "master_lease_expired",
			retryable: true,
		});

		const expiredDelete = await ctx.authedFetch(secondMeta.url, {
			method: "DELETE",
			headers: { "x-master-epoch": "4" },
		});
		expect(expiredDelete.status).toBe(503);
		expect(await expiredDelete.json()).toMatchObject({
			error: "master_lease_expired",
			retryable: true,
		});

		// Revoked device -> 403 device_revoked
		const mobile = await ctx.pairDevice({
			deviceName: "Pixel 9",
			platform: "mobile",
		});
		await ctx.handle.pairingStore.revokeDevice(mobile.tokenId);
		const revokedRes = await ctx.authedFetch(
			"/v1/attachments",
			{ method: "GET" },
			mobile.token,
		);
		expect(revokedRes.status).toBe(403);
		expect(await revokedRes.json()).toMatchObject({
			error: "device_revoked",
		});
	});
});

describe("WSS relay end-to-end /v1/attachments roundtrip", () => {
	it("uploads a PNG and reads it back (full and Range 206) over real relay-server + relay-client", async () => {
		const dir = await makeTempDir("naia-attachments-relay-");
		const relay: RelayServerHandle = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
		});
		cleanups.push(() => relay.close());

		let relayClient: RelayBridgeClientHandle | null = null;
		const bridge = await createBridgeServer({
			stateDir: path.join(dir, "state"),
			port: 0,
			opfsAccountScoped: true,
			controlApiOptions: {
				configPath: path.join(dir, "config.json"),
				getRelayClient: () => relayClient,
			},
		});
		cleanups.push(() => bridge.close());

		const { code } = bridge.pairingStore.generateCode();
		relayClient = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: bridge.pairingStore,
			executionManager: bridge.executionManager,
			pairingCode: code,
			accountId: "acct-attachments-relay-e2e",
			role: "master",
			localBaseUrl: `http://127.0.0.1:${bridge.port}`,
		});
		cleanups.push(() => relayClient!.close());
		await relayClient.ready;

		const ws = new WebSocket(
			`${relay.url}/relay/client?bridgeId=${encodeURIComponent(relayClient.bridgeId)}`,
		);
		cleanups.push(async () => {
			ws.close();
		});

		const frames: Array<Record<string, unknown>> = [];
		const waiters: Array<(frame: Record<string, unknown>) => void> = [];
		ws.addEventListener("message", (ev) => {
			const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
			const waiter = waiters.shift();
			if (waiter) waiter(frame);
			else frames.push(frame);
		});
		const nextFrame = (): Promise<Record<string, unknown>> => {
			const existing = frames.shift();
			if (existing) return Promise.resolve(existing);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(
					() => reject(new Error("Timed out waiting for relay frame")),
					5_000,
				);
				waiters.push((frame) => {
					clearTimeout(timer);
					resolve(frame);
				});
			});
		};

		await new Promise<void>((resolve, reject) => {
			ws.addEventListener("open", () => resolve(), { once: true });
			ws.addEventListener("error", (err) => reject(err), { once: true });
		});

		// 1. Pair over WSS relay
		ws.send(
			JSON.stringify({
				type: "client_pair",
				bridgeId: relayClient.bridgeId,
				code,
			}),
		);
		const pairResult = await nextFrame();
		expect(pairResult.type).toBe("client_pair_result");
		expect(pairResult.ok).toBe(true);
		const token = pairResult.token as string;

		// 2. POST /v1/attachments (application/octet-stream + x-attachment-filename) via WSS relay RPC
		ws.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-upload-png",
				method: "POST",
				path: "/v1/attachments",
				token,
				headers: {
					"content-type": "application/octet-stream",
					"x-attachment-filename": "relay-photo.png",
					"x-master-epoch": "1",
				},
				bodyEncoding: "base64",
				body: PNG_BYTES.toString("base64"),
			}),
		);
		const uploadRes = await nextFrame();
		expect(uploadRes).toMatchObject({
			type: "rpc_response",
			requestId: "req-upload-png",
			status: 201,
		});
		const uploaded = uploadRes.body as BridgeAttachmentMeta;
		expect(uploaded).toMatchObject({
			name: "relay-photo.png",
			mime: "image/png",
			size: PNG_BYTES.length,
			sha256: sha256Hex(PNG_BYTES),
			kind: "image",
			masterEpoch: 1,
			url: `/v1/attachments/${uploaded.id}`,
		});
		expect(JSON.stringify(uploaded)).not.toContain(dir);

		// 3. GET /v1/attachments/:id full download via WSS relay RPC
		ws.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-download-png",
				method: "GET",
				path: uploaded.url,
				token,
			}),
		);
		const downloadRes = await nextFrame();
		expect(downloadRes).toMatchObject({
			type: "rpc_response",
			requestId: "req-download-png",
			status: 200,
			bodyEncoding: "base64",
		});
		const dlHeaders = downloadRes.headers as Record<string, string>;
		expect(dlHeaders["content-type"]).toBe("image/png");
		expect(dlHeaders["content-disposition"]).toBe("inline");
		expect(dlHeaders["x-content-type-options"]).toBe("nosniff");
		expect(dlHeaders["accept-ranges"]).toBe("bytes");
		expect(dlHeaders.etag).toBe(`"${uploaded.sha256}"`);
		const downloadedBytes = Buffer.from(downloadRes.body as string, "base64");
		expect(downloadedBytes.equals(PNG_BYTES)).toBe(true);

		// 4. GET /v1/attachments/:id with Range header via WSS relay RPC
		ws.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-range-png",
				method: "GET",
				path: uploaded.url,
				token,
				headers: {
					range: "bytes=0-7",
				},
			}),
		);
		const rangeRes = await nextFrame();
		expect(rangeRes).toMatchObject({
			type: "rpc_response",
			requestId: "req-range-png",
			status: 206,
			bodyEncoding: "base64",
		});
		const rangeHeaders = rangeRes.headers as Record<string, string>;
		expect(rangeHeaders["content-range"]).toBe(`bytes 0-7/${PNG_BYTES.length}`);
		expect(
			Buffer.from(rangeRes.body as string, "base64").equals(
				PNG_BYTES.subarray(0, 8),
			),
		).toBe(true);

		// 5. DELETE /v1/attachments/:id via WSS relay RPC
		ws.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-delete-png",
				method: "DELETE",
				path: uploaded.url,
				token,
				headers: {
					"x-master-epoch": "1",
				},
			}),
		);
		const deleteRes = await nextFrame();
		expect(deleteRes).toMatchObject({
			type: "rpc_response",
			requestId: "req-delete-png",
			status: 200,
			body: {
				ok: true,
				id: uploaded.id,
			},
		});
	});
});
