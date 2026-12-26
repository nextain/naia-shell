// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
	classifyAttachmentKind,
	MasterAttachmentError,
	MasterAttachmentsClient,
	MAX_ATTACHMENT_BYTES,
	MAX_WSS_RELAY_ATTACHMENT_BYTES,
	validateAttachmentForUpload,
} from "../master-attachments-client";
import {
	createLocalBridgeMasterSyncTransport,
	type MasterBridgeRpcRequest,
	type MasterBridgeRpcResponse,
	type MasterBridgeRpcTransport,
} from "../master-bridge-sync";

function createMockTransport(
	handler: (
		req: MasterBridgeRpcRequest,
	) => Promise<MasterBridgeRpcResponse> | MasterBridgeRpcResponse,
): {
	transport: MasterBridgeRpcTransport;
	requests: MasterBridgeRpcRequest[];
} {
	const requests: MasterBridgeRpcRequest[] = [];
	const transport: MasterBridgeRpcTransport = {
		async request(req) {
			requests.push(req);
			return await handler(req);
		},
	};
	return { transport, requests };
}

function indexOfBytes(
	haystack: Uint8Array,
	needle: Uint8Array,
	fromIndex = 0,
): number {
	if (needle.byteLength === 0) return fromIndex;
	const limit = haystack.byteLength - needle.byteLength;
	for (let i = Math.max(0, fromIndex); i <= limit; i++) {
		let matched = true;
		for (let j = 0; j < needle.byteLength; j++) {
			if (haystack[i + j] !== needle[j]) {
				matched = false;
				break;
			}
		}
		if (matched) return i;
	}
	return -1;
}

/**
 * Mirrors Slice M1's UTF-8 multipart/form-data single-file parser so tests
 * verify exact wire compatibility (header, boundary, UTF-8 filename, raw bytes).
 */
function parseM1MultipartUpload(
	contentTypeHeader: string | undefined,
	body: unknown,
): {
	boundary: string;
	fieldName: string;
	filename: string;
	partContentType: string;
	bytes: Uint8Array;
} {
	expect(typeof contentTypeHeader).toBe("string");
	const ctMatch = /^multipart\/form-data;\s*boundary=([^\s;]+)$/i.exec(
		contentTypeHeader ?? "",
	);
	expect(ctMatch).not.toBeNull();
	const boundary = ctMatch![1];

	expect(body).toBeInstanceOf(Uint8Array);
	const raw = body as Uint8Array;
	const encoder = new TextEncoder();
	const decoder = new TextDecoder("utf-8", { fatal: true });

	const startDelim = encoder.encode(`--${boundary}\r\n`);
	const headerSep = encoder.encode("\r\n\r\n");
	const endDelim = encoder.encode(`\r\n--${boundary}--\r\n`);

	expect(indexOfBytes(raw, startDelim, 0)).toBe(0);
	const headerEnd = indexOfBytes(raw, headerSep, startDelim.byteLength);
	expect(headerEnd).toBeGreaterThan(startDelim.byteLength);

	const headerText = decoder.decode(
		raw.subarray(startDelim.byteLength, headerEnd),
	);
	const payloadStart = headerEnd + headerSep.byteLength;
	const payloadEnd = indexOfBytes(raw, endDelim, payloadStart);
	expect(payloadEnd).toBeGreaterThanOrEqual(payloadStart);
	expect(payloadEnd + endDelim.byteLength).toBe(raw.byteLength);

	const dispMatch =
		/^Content-Disposition:\s*form-data;\s*name="([^"]+)";\s*filename="([^"]+)"$/im.exec(
			headerText,
		);
	expect(dispMatch).not.toBeNull();

	const partCtMatch = /^Content-Type:\s*(.+)$/im.exec(headerText);
	expect(partCtMatch).not.toBeNull();

	return {
		boundary,
		fieldName: dispMatch![1],
		filename: dispMatch![2],
		partContentType: partCtMatch![1].trim(),
		bytes: raw.slice(payloadStart, payloadEnd),
	};
}

describe("classifyAttachmentKind", () => {
	it("classifies MIME types and extensions into image, video, audio, and file", () => {
		expect(classifyAttachmentKind("image/png")).toBe("image");
		expect(classifyAttachmentKind("image/jpeg; charset=binary")).toBe("image");
		expect(classifyAttachmentKind(".webp")).toBe("image");
		expect(classifyAttachmentKind("screenshot.GIF")).toBe("image");

		expect(classifyAttachmentKind("video/mp4")).toBe("video");
		expect(classifyAttachmentKind("video/webm")).toBe("video");
		expect(classifyAttachmentKind("demo.mp4")).toBe("video");

		expect(classifyAttachmentKind("audio/mpeg")).toBe("audio");
		expect(classifyAttachmentKind("audio/mp4")).toBe("audio");
		expect(classifyAttachmentKind("audio/webm")).toBe("audio");
		expect(classifyAttachmentKind(".webm")).toBe("audio");
		expect(classifyAttachmentKind("voice.webm")).toBe("audio");
		expect(classifyAttachmentKind("voice.m4a")).toBe("audio");
		expect(classifyAttachmentKind(".mp3")).toBe("audio");
		expect(classifyAttachmentKind("clip.wav")).toBe("audio");
		expect(classifyAttachmentKind("track.ogg")).toBe("audio");

		expect(classifyAttachmentKind("application/pdf")).toBe("file");
		expect(classifyAttachmentKind("report.pdf")).toBe("file");
		expect(classifyAttachmentKind("sheet.xlsx")).toBe("file");
		expect(classifyAttachmentKind("doc.hwpx")).toBe("file");
		expect(classifyAttachmentKind("archive.zip")).toBe("file");
		expect(classifyAttachmentKind("")).toBe("file");
	});
});

describe("validateAttachmentForUpload", () => {
	const sampleBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

	it("accepts allowed image, video, audio (.webm as audio/webm), and document files including benign multi-dot and Korean names", () => {
		const png = validateAttachmentForUpload({
			name: "capture.v2.final.png",
			bytes: sampleBytes,
		});
		expect(png).toEqual({
			ok: true,
			name: "capture.v2.final.png",
			extension: "png",
			kind: "image",
			inferredMime: "image/png",
			size: 4,
		});

		const korean = validateAttachmentForUpload({
			name: "사진-테스트.png",
			bytes: sampleBytes,
		});
		expect(korean.ok).toBe(true);
		if (korean.ok) {
			expect(korean.name).toBe("사진-테스트.png");
			expect(korean.kind).toBe("image");
		}

		const webm = validateAttachmentForUpload({
			name: "memo.webm",
			bytes: sampleBytes,
		});
		expect(webm).toEqual({
			ok: true,
			name: "memo.webm",
			extension: "webm",
			kind: "audio",
			inferredMime: "audio/webm",
			size: 4,
		});

		const pdf = validateAttachmentForUpload({
			name: "design-spec.pdf",
			bytes: sampleBytes,
		});
		expect(pdf.ok).toBe(true);
		if (pdf.ok) {
			expect(pdf.kind).toBe("file");
			expect(pdf.inferredMime).toBe("application/pdf");
		}
	});

	it.each([
		"payload.exe.png",
		"dropper.bat.jpg",
		"runner.sh.txt",
		"xss.html.pdf",
		"vector.svg.webp",
		"script.js.png",
		"macro.docm.pdf",
		"sheet.xlsm.png",
		"deck.pptm.txt",
		"macro.docm",
		"sheet.xlsm",
		"deck.pptm",
		"malware.exe",
		"icon.svg",
	])("blocks dangerous single or double extension (%s)", (filename) => {
		const res = validateAttachmentForUpload({
			name: filename,
			bytes: sampleBytes,
		});
		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.code).toBe("dangerous_extension");
		}
	});

	it("enforces empty file, 25 MiB HTTP limit, and ~16 MiB WSS relay ceiling", () => {
		const empty = validateAttachmentForUpload({
			name: "photo.png",
			bytes: new Uint8Array(0),
		});
		expect(empty.ok).toBe(false);
		if (!empty.ok) {
			expect(empty.code).toBe("empty_file");
		}

		const httpOversized = validateAttachmentForUpload({
			name: "huge.mp4",
			bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
			transportMode: "http",
		});
		expect(httpOversized.ok).toBe(false);
		if (!httpOversized.ok) {
			expect(httpOversized.code).toBe("file_too_large");
		}

		const relayAllowed = validateAttachmentForUpload({
			name: "mobile-clip.mp4",
			bytes: new Uint8Array(MAX_WSS_RELAY_ATTACHMENT_BYTES),
			transportMode: "relay",
		});
		expect(relayAllowed.ok).toBe(true);

		const relayOversized = validateAttachmentForUpload({
			name: "mobile-clip.mp4",
			bytes: new Uint8Array(MAX_WSS_RELAY_ATTACHMENT_BYTES + 1),
			transportMode: "relay",
		});
		expect(relayOversized.ok).toBe(false);
		if (!relayOversized.ok) {
			expect(relayOversized.code).toBe("file_too_large");
		}

		// Same size (>16 MiB, <=25 MiB) succeeds over direct HTTP
		const httpOverRelay = validateAttachmentForUpload({
			name: "desktop-clip.mp4",
			bytes: new Uint8Array(MAX_WSS_RELAY_ATTACHMENT_BYTES + 1),
			transportMode: "http",
		});
		expect(httpOverRelay.ok).toBe(true);

		// Custom maxBytes ceiling is also enforced
		const customCap = validateAttachmentForUpload({
			name: "small.png",
			bytes: new Uint8Array(1025),
			maxBytes: 1024,
		});
		expect(customCap.ok).toBe(false);
		if (!customCap.ok) {
			expect(customCap.code).toBe("file_too_large");
		}
	});

	it("blocks path traversal, leading/trailing dots, colons, percent signs, >255 chars, control chars, and unsupported extensions", () => {
		const over255 = `${"a".repeat(252)}.png`; // 256 chars
		for (const badName of [
			"../secret.png",
			"dir/photo.png",
			"dir\\photo.png",
			".foo.png",
			".hidden.txt",
			"photo.png.",
			"photo.",
			"drive:photo.png",
			"a:b.png",
			"encoded%20name.png",
			"%2e%2e.png",
			"bad\x00.png",
			"bad\n.png",
			"   ",
			over255,
		]) {
			const res = validateAttachmentForUpload({
				name: badName,
				bytes: sampleBytes,
			});
			expect(res.ok).toBe(false);
			if (!res.ok) {
				expect(res.code).toBe("invalid_filename");
			}
		}

		// Exactly 255 characters is allowed
		const exact255 = `${"a".repeat(251)}.png`;
		expect(exact255.length).toBe(255);
		expect(
			validateAttachmentForUpload({
				name: exact255,
				bytes: sampleBytes,
			}).ok,
		).toBe(true);

		const unsupported = validateAttachmentForUpload({
			name: "bundle.tar",
			bytes: sampleBytes,
		});
		expect(unsupported.ok).toBe(false);
		if (!unsupported.ok) {
			expect(unsupported.code).toBe("unsupported_extension");
		}
	});
});

describe("MasterAttachmentsClient", () => {
	it("rejects dangerous double-extension, HTTP >25 MiB, and relay >16 MiB payloads before touching transport", async () => {
		const { transport, requests } = createMockTransport(() => ({
			status: 200,
			body: {},
		}));
		const httpClient = new MasterAttachmentsClient({ transport });
		const relayClient = new MasterAttachmentsClient({
			transport,
			transportMode: "relay",
		});

		await expect(
			httpClient.uploadAttachment({
				name: "evil.exe.png",
				bytes: new Uint8Array([1, 2, 3]),
			}),
		).rejects.toMatchObject({
			name: "MasterAttachmentError",
			code: "dangerous_extension",
		});

		await expect(
			httpClient.uploadAttachment({
				name: "macro.docm.pdf",
				bytes: new Uint8Array([1, 2, 3]),
			}),
		).rejects.toMatchObject({
			name: "MasterAttachmentError",
			code: "dangerous_extension",
		});

		await expect(
			httpClient.uploadAttachment({
				name: "video.mp4",
				bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
			}),
		).rejects.toMatchObject({
			name: "MasterAttachmentError",
			code: "file_too_large",
		});

		await expect(
			relayClient.uploadAttachment({
				name: "mobile-video.mp4",
				bytes: new Uint8Array(MAX_WSS_RELAY_ATTACHMENT_BYTES + 1),
			}),
		).rejects.toMatchObject({
			name: "MasterAttachmentError",
			code: "file_too_large",
		});

		expect(requests).toHaveLength(0);
	});

	it("uploads multipart/form-data binary Uint8Array with UTF-8/Korean filename and x-master-epoch header, lists, and deletes with x-master-epoch header", async () => {
		const payload = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x42,
		]);
		const koreanFilename = "사진-테스트.png";
		const { transport, requests } = createMockTransport((req) => {
			if (req.method === "POST" && req.path === "/v1/attachments") {
				expect(req.headers?.["x-master-epoch"]).toBe("7");
				const parsed = parseM1MultipartUpload(
					req.headers?.["content-type"],
					req.body,
				);
				expect(parsed.fieldName).toBe("file");
				expect(parsed.filename).toBe(koreanFilename);
				expect(parsed.partContentType).toBe("application/octet-stream");
				expect(Array.from(parsed.bytes)).toEqual(Array.from(payload));

				return {
					status: 201,
					body: {
						id: "att_abc123",
						name: koreanFilename,
						mime: "image/png",
						size: payload.byteLength,
						sha256: "deadbeef",
						kind: "image",
						createdAt: "2026-12-25T08:00:00.000Z",
						url: "/v1/attachments/att_abc123",
					},
				};
			}
			if (req.method === "GET" && req.path === "/v1/attachments") {
				return {
					status: 200,
					body: {
						attachments: [
							{
								id: "att_abc123",
								name: koreanFilename,
								mime: "image/png",
								size: payload.byteLength,
								sha256: "deadbeef",
								kind: "image",
								createdAt: "2026-12-25T08:00:00.000Z",
								url: "/v1/attachments/att_abc123",
							},
						],
					},
				};
			}
			if (req.method === "DELETE" && req.path === "/v1/attachments/att_abc123") {
				expect(req.path).not.toContain("?");
				expect(req.headers?.["x-master-epoch"]).toBe("7");
				return {
					status: 200,
					body: { ok: true, id: "att_abc123", deleted: true },
				};
			}
			return { status: 404, body: { error: "not_found" } };
		});

		const client = new MasterAttachmentsClient({
			transport,
			baseUrl: "http://127.0.0.1:3940/",
		});

		const uploaded = await client.uploadAttachment({
			name: koreanFilename,
			bytes: payload,
			masterEpoch: 7,
		});
		expect(uploaded).toEqual({
			id: "att_abc123",
			name: koreanFilename,
			mime: "image/png",
			size: payload.byteLength,
			sha256: "deadbeef",
			kind: "image",
			createdAt: "2026-12-25T08:00:00.000Z",
			url: "/v1/attachments/att_abc123",
		});

		expect(client.getAttachmentDownloadUrl("att_abc123")).toBe(
			"http://127.0.0.1:3940/v1/attachments/att_abc123",
		);
		expect(() => client.getAttachmentDownloadUrl("../etc/passwd")).toThrow(
			MasterAttachmentError,
		);

		const listed = await client.listAttachments();
		expect(listed).toHaveLength(1);
		expect(listed[0].id).toBe("att_abc123");

		const deleted = await client.deleteAttachment("att_abc123", {
			masterEpoch: 7,
		});
		expect(deleted).toEqual({
			ok: true,
			id: "att_abc123",
			deleted: true,
		});

		expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
			"POST /v1/attachments",
			"GET /v1/attachments",
			"DELETE /v1/attachments/att_abc123",
		]);
	});

	it("omits x-master-epoch when unspecified and sends 0 when masterEpoch is 0", async () => {
		const { transport, requests } = createMockTransport((req) => {
			if (req.method === "POST") {
				return {
					status: 201,
					body: {
						id: "att_zero",
						name: "note.txt",
						mime: "text/plain",
						size: 2,
						sha256: "abc",
						kind: "file",
						createdAt: "2026-12-25T08:00:00.000Z",
						url: "/v1/attachments/att_zero",
					},
				};
			}
			return { status: 200, body: { ok: true, id: "att_zero", deleted: true } };
		});

		const client = new MasterAttachmentsClient({ transport });
		await client.uploadAttachment({
			name: "note.txt",
			bytes: new Uint8Array([65, 66]),
		});
		await client.uploadAttachment({
			name: "note.txt",
			bytes: new Uint8Array([65, 66]),
			masterEpoch: 0,
		});
		await client.deleteAttachment("att_zero");
		await client.deleteAttachment("att_zero", { masterEpoch: 0 });

		expect(requests[0].headers?.["x-master-epoch"]).toBeUndefined();
		expect(requests[1].headers?.["x-master-epoch"]).toBe("0");
		expect(requests[2].headers?.["x-master-epoch"]).toBeUndefined();
		expect(requests[3].headers?.["x-master-epoch"]).toBe("0");
	});

	it("maps bridge error codes (403 device_revoked, 503 master_lease_expired, 409 stale_master_epoch, 413 / attachment_too_large / attachment_quota_exceeded)", async () => {
		let nextRes: MasterBridgeRpcResponse = {
			status: 503,
			body: { error: "master_lease_expired" },
		};
		const { transport } = createMockTransport(() => nextRes);
		const client = new MasterAttachmentsClient({ transport });

		await expect(client.listAttachments()).rejects.toMatchObject({
			code: "master_lease_expired",
			status: 503,
			retryable: true,
		});

		nextRes = { status: 403, body: { error: "device_revoked" } };
		await expect(client.deleteAttachment("att_1")).rejects.toMatchObject({
			code: "device_revoked",
			status: 403,
			retryable: false,
		});

		nextRes = { status: 409, body: { error: "stale_master_epoch" } };
		await expect(
			client.uploadAttachment({
				name: "note.txt",
				bytes: new Uint8Array([65, 66]),
			}),
		).rejects.toMatchObject({
			code: "stale_master_epoch",
			status: 409,
			retryable: true,
		});

		nextRes = {
			status: 413,
			body: { error: "attachment_too_large", message: "Too big" },
		};
		await expect(
			client.uploadAttachment({
				name: "note.txt",
				bytes: new Uint8Array([65, 66]),
			}),
		).rejects.toMatchObject({
			code: "file_too_large",
			status: 413,
			retryable: false,
		});

		nextRes = {
			status: 400,
			body: { error: "attachment_too_large" },
		};
		await expect(
			client.uploadAttachment({
				name: "note.txt",
				bytes: new Uint8Array([65, 66]),
			}),
		).rejects.toMatchObject({
			code: "file_too_large",
			status: 400,
			retryable: false,
		});

		nextRes = {
			status: 413,
			body: { error: "attachment_quota_exceeded" },
		};
		await expect(
			client.uploadAttachment({
				name: "note.txt",
				bytes: new Uint8Array([65, 66]),
			}),
		).rejects.toMatchObject({
			code: "file_too_large",
			status: 413,
			retryable: false,
		});
	});

	it("sends multipart POST and header-fenced DELETE through createLocalBridgeMasterSyncTransport", async () => {
		const rawBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xfe]);
		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const headers = (init?.headers ?? {}) as Record<string, string>;
				if (init?.method === "POST") {
					expect(url).toBe("http://127.0.0.1:3940/v1/attachments");
					expect(headers.Authorization).toBe("Bearer tok-pc");
					expect(headers["x-master-epoch"]).toBe("12");
					const parsed = parseM1MultipartUpload(
						headers["content-type"],
						init.body,
					);
					expect(parsed.filename).toBe("보고서-이미지.png");
					expect(Array.from(parsed.bytes)).toEqual(Array.from(rawBytes));
					return new Response(
						JSON.stringify({
							id: "att_99",
							name: "보고서-이미지.png",
							mime: "image/png",
							size: rawBytes.byteLength,
							sha256: "beef",
							kind: "image",
							createdAt: "2026-12-25T08:00:00.000Z",
							url: "/v1/attachments/att_99",
						}),
						{ status: 201, headers: { "Content-Type": "application/json" } },
					);
				}

				expect(url).toBe("http://127.0.0.1:3940/v1/attachments/att_99");
				expect(init?.method).toBe("DELETE");
				expect(headers["x-master-epoch"]).toBe("12");
				return new Response(
					JSON.stringify({ ok: true, id: "att_99", deleted: true }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			},
		);

		const transport = createLocalBridgeMasterSyncTransport({
			config: {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			},
			token: "tok-pc",
			fetchImpl: fetchMock as typeof fetch,
		});

		const client = new MasterAttachmentsClient({ transport });
		const uploaded = await client.uploadAttachment({
			name: "보고서-이미지.png",
			bytes: rawBytes,
			masterEpoch: 12,
		});
		expect(uploaded.id).toBe("att_99");

		const res = await client.deleteAttachment("att_99", { masterEpoch: 12 });
		expect(res).toEqual({ ok: true, id: "att_99", deleted: true });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
