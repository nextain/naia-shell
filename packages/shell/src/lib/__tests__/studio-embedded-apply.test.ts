// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { STAGE1_HOSTED_BY_ID } from "../app-catalog";
import {
	MAX_LOCAL_STUDIO_NVA_BYTES,
	MAX_WEB_STUDIO_NVA_BYTES,
	STUDIO_EMBEDDED_APPLY_NVA_EVENT,
	STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT,
	STUDIO_EMBEDDED_EXPORT_NCT_EVENT,
	dispatchStudioEmbeddedApply,
	hasValidZipHeader,
	isAllowedStudioOrigin,
	parseStudioEmbeddedMessage,
	resolveStudioEmbedUrl,
	validateStudioNvaDownloadUrl,
} from "../studio-embedded-apply";
import { isStudioNvaApplyRequest } from "../studio-nva-apply-request";

function makeFakeZipBytes(extra = 16): Uint8Array {
	const bytes = new Uint8Array(4 + extra);
	bytes[0] = 0x50; // P
	bytes[1] = 0x4b; // K
	bytes[2] = 0x03;
	bytes[3] = 0x04;
	return bytes;
}

describe("land.naia.studio Stage-1 catalog registration", () => {
	it("registers land.naia.studio as a free nativeBuiltIn keepAlive app", () => {
		const spec = STAGE1_HOSTED_BY_ID.get("land.naia.studio");
		expect(spec).toBeDefined();
		expect(spec?.nativeBuiltIn).toBe(true);
		expect(spec?.defaultPriceCredits).toBe(0);
		expect(spec?.freeWithoutLogin).toBe(false);
		expect(spec?.manifest.id).toBe("land.naia.studio");
		expect(spec?.manifest.name).toBe("아바타 & 테마");
		expect(spec?.manifest.names).toEqual({
			ko: "아바타 & 테마",
			en: "Avatars & Themes",
		});
		expect(spec?.manifest.keepAlive).toBe(true);
	});
});

describe("isAllowedStudioOrigin", () => {
	it("accepts production, dev, and local development origins", () => {
		expect(isAllowedStudioOrigin("https://www.naia.land")).toBe(true);
		expect(isAllowedStudioOrigin("https://dev.naia.land")).toBe(true);
		expect(isAllowedStudioOrigin("http://localhost:3000")).toBe(true);
		expect(isAllowedStudioOrigin("http://127.0.0.1:5173")).toBe(true);
	});

	it("rejects untrusted, insecure, malformed, and spoofing origins", () => {
		expect(isAllowedStudioOrigin("http://www.naia.land")).toBe(false);
		expect(isAllowedStudioOrigin("http://dev.naia.land")).toBe(false);
		expect(isAllowedStudioOrigin("https://evil.example")).toBe(false);
		expect(isAllowedStudioOrigin("https://www.naia.land.evil.example")).toBe(
			false,
		);
		expect(isAllowedStudioOrigin("https://not-naia.land")).toBe(false);
		expect(isAllowedStudioOrigin("null")).toBe(false);
		expect(isAllowedStudioOrigin("")).toBe(false);
		expect(isAllowedStudioOrigin("javascript:alert(1)")).toBe(false);
		expect(isAllowedStudioOrigin("https://www.naia.land/studio")).toBe(false);
	});
});

describe("resolveStudioEmbedUrl", () => {
	it("builds embed=shell URL for dev and prod and falls back on untrusted baseOrigin", () => {
		expect(
			resolveStudioEmbedUrl({ environment: "production", locale: "ko" }),
		).toBe("https://www.naia.land/ko/studio?embed=shell");
		expect(
			resolveStudioEmbedUrl({ environment: "development", locale: "en" }),
		).toBe("https://dev.naia.land/en/studio?embed=shell");
		expect(
			resolveStudioEmbedUrl({
				environment: "development",
				locale: "ko",
				baseOrigin: "https://evil.example",
			}),
		).toBe("https://dev.naia.land/ko/studio?embed=shell");
	});
});

describe("validateStudioNvaDownloadUrl", () => {
	it("accepts https URLs on allowed domains within runtime size limits", () => {
		const webRes = validateStudioNvaDownloadUrl(
			"https://dev.naia.land/api/studio/avatars/av-123/bundle.nva?sig=abc",
			{ runtime: "web", contentLengthBytes: 50 * 1024 * 1024 },
		);
		expect(webRes.ok).toBe(true);
		if (webRes.ok) {
			expect(webRes.maxBytes).toBe(MAX_WEB_STUDIO_NVA_BYTES);
		}

		const desktopRes = validateStudioNvaDownloadUrl(
			"https://api.naia.land/v1/studio/avatars/av-123.nva",
			{ runtime: "desktop", contentLengthBytes: 250 * 1024 * 1024 },
		);
		expect(desktopRes.ok).toBe(true);
		if (desktopRes.ok) {
			expect(desktopRes.maxBytes).toBe(MAX_LOCAL_STUDIO_NVA_BYTES);
		}
	});

	it("rejects non-https, untrusted domains, path traversal, and oversized payloads", () => {
		expect(
			validateStudioNvaDownloadUrl("http://dev.naia.land/bundle.nva").ok,
		).toBe(false);
		expect(
			validateStudioNvaDownloadUrl("https://evil.example/bundle.nva").ok,
		).toBe(false);
		expect(
			validateStudioNvaDownloadUrl(
				"https://dev.naia.land/api/studio/../../secret.nva",
			).ok,
		).toBe(false);
		expect(
			validateStudioNvaDownloadUrl(
				"https://dev.naia.land/api/studio/%2e%2e/secret.nva",
			).ok,
		).toBe(false);
		expect(
			validateStudioNvaDownloadUrl("https://dev.naia.land/api/studio/a\\b.nva")
				.ok,
		).toBe(false);
		expect(
			validateStudioNvaDownloadUrl("https://user:pass@dev.naia.land/bundle.nva")
				.ok,
		).toBe(false);

		const overWeb = validateStudioNvaDownloadUrl(
			"https://dev.naia.land/api/studio/big.nva",
			{ runtime: "web", contentLengthBytes: MAX_WEB_STUDIO_NVA_BYTES + 1 },
		);
		expect(overWeb).toEqual({ ok: false, reason: "size_limit_exceeded" });

		const overDesktop = validateStudioNvaDownloadUrl(
			"https://dev.naia.land/api/studio/huge.nva",
			{
				runtime: "desktop",
				contentLengthBytes: MAX_LOCAL_STUDIO_NVA_BYTES + 1,
			},
		);
		expect(overDesktop).toEqual({ ok: false, reason: "size_limit_exceeded" });
	});
});

describe("parseStudioEmbeddedMessage", () => {
	it("parses naia-studio:apply-nva from an allowed origin", () => {
		const msg = parseStudioEmbeddedMessage({
			origin: "https://dev.naia.land",
			data: {
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "avatar-01",
				requestId: "req-100",
				downloadUrl: "https://dev.naia.land/api/studio/avatars/avatar-01.nva",
				displayName: "Naia Light",
			},
		});
		expect(msg).toEqual({
			type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
			avatarId: "avatar-01",
			requestId: "req-100",
			environment: "development",
			downloadUrl: "https://dev.naia.land/api/studio/avatars/avatar-01.nva",
			displayName: "Naia Light",
		});
	});

	it("parses reserved naia-studio:export-nct from an allowed origin", () => {
		const msg = parseStudioEmbeddedMessage({
			origin: "https://www.naia.land",
			data: {
				type: STUDIO_EMBEDDED_EXPORT_NCT_EVENT,
				bundleId: "nct-bundle-01",
				avatarId: "avatar-01",
				displayName: "Starter Pack",
			},
		});
		expect(msg).toEqual({
			type: STUDIO_EMBEDDED_EXPORT_NCT_EVENT,
			bundleId: "nct-bundle-01",
			avatarId: "avatar-01",
			displayName: "Starter Pack",
		});
	});

	it("ignores untrusted origins, unknown types, and path-traversal IDs", () => {
		expect(
			parseStudioEmbeddedMessage({
				origin: "https://evil.example",
				data: {
					type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
					avatarId: "avatar-01",
					requestId: "req-1",
				},
			}),
		).toBeNull();

		expect(
			parseStudioEmbeddedMessage({
				origin: "https://dev.naia.land",
				data: {
					type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
					avatarId: "../escape",
					requestId: "req-2",
				},
			}),
		).toBeNull();

		expect(
			parseStudioEmbeddedMessage({
				origin: "https://dev.naia.land",
				data: { type: "unknown:event", avatarId: "avatar-01" },
			}),
		).toBeNull();
	});
});

describe("dispatchStudioEmbeddedApply", () => {
	it("normalizes desktop apply to StudioNvaApplyRequest and delivers to desktop queue", async () => {
		const enqueueDesktopRequest = vi.fn();
		const result = await dispatchStudioEmbeddedApply(
			{
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "avatar-desktop-1",
				requestId: "req-desk-1",
				environment: "production",
			},
			{ isWeb: false, enqueueDesktopRequest },
		);

		expect(result.ok).toBe(true);
		expect(result.runtime).toBe("desktop");
		expect(enqueueDesktopRequest).toHaveBeenCalledTimes(1);
		const passed = enqueueDesktopRequest.mock.calls[0]?.[0];
		expect(isStudioNvaApplyRequest(passed)).toBe(true);
		expect(passed).toEqual({
			requestId: "req-desk-1",
			avatarId: "avatar-desktop-1",
			environment: "production",
		});
	});

	it("dispatches window custom event for desktop host when enqueueDesktopRequest is omitted", async () => {
		const received: unknown[] = [];
		const handler = (ev: Event) => {
			received.push((ev as CustomEvent).detail);
		};
		window.addEventListener(STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT, handler);
		try {
			const result = await dispatchStudioEmbeddedApply(
				{
					type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
					avatarId: "avatar-desktop-2",
					requestId: "req-desk-2",
					environment: "development",
				},
				{ isWeb: false },
			);
			expect(result.ok).toBe(true);
			expect(received).toEqual([
				{
					requestId: "req-desk-2",
					avatarId: "avatar-desktop-2",
					environment: "development",
				},
			]);
		} finally {
			window.removeEventListener(STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT, handler);
		}
	});

	it("downloads, validates ZIP header, writes to OPFS, and binds avatar in web runtime", async () => {
		const zipBytes = makeFakeZipBytes(32);
		expect(hasValidZipHeader(zipBytes)).toBe(true);
		expect(hasValidZipHeader(new Uint8Array([0x00, 0x01, 0x02, 0x03]))).toBe(
			false,
		);

		const fetchImpl = vi.fn(
			async () =>
				new Response(zipBytes as BodyInit, {
					status: 200,
					headers: { "Content-Length": String(zipBytes.byteLength) },
				}),
		) as unknown as typeof fetch;
		const writeOpfsNva = vi.fn(async () => {});
		const bindWebAvatar = vi.fn(async () => {});

		const result = await dispatchStudioEmbeddedApply(
			{
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "avatar-web-1",
				requestId: "req-web-1",
				environment: "development",
				downloadUrl:
					"https://dev.naia.land/api/studio/avatars/avatar-web-1.nva",
			},
			{ isWeb: true, fetchImpl, writeOpfsNva, bindWebAvatar },
		);

		expect(result).toEqual({
			ok: true,
			runtime: "web",
			opfsPath: "naia-adk/naia-settings/nva-files/avatar-web-1.nva",
			modelName: "avatar-web-1.nva",
			byteLength: zipBytes.byteLength,
		});
		expect(writeOpfsNva).toHaveBeenCalledWith("avatar-web-1.nva", zipBytes);
		expect(bindWebAvatar).toHaveBeenCalledWith("avatar-web-1.nva");
	});

	it("rejects non-ZIP payloads in web runtime without writing to OPFS", async () => {
		const notZip = new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e]);
		const fetchImpl = vi.fn(
			async () => new Response(notZip as BodyInit, { status: 200 }),
		) as unknown as typeof fetch;
		const writeOpfsNva = vi.fn(async () => {});
		const bindWebAvatar = vi.fn(async () => {});

		const result = await dispatchStudioEmbeddedApply(
			{
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "avatar-bad-zip",
				requestId: "req-web-bad",
				environment: "development",
				downloadUrl:
					"https://dev.naia.land/api/studio/avatars/avatar-bad-zip.nva",
			},
			{ isWeb: true, fetchImpl, writeOpfsNva, bindWebAvatar },
		);

		expect(result).toEqual({
			ok: false,
			runtime: "web",
			error: "invalid_zip_header",
		});
		expect(writeOpfsNva).not.toHaveBeenCalled();
		expect(bindWebAvatar).not.toHaveBeenCalled();
	});

	it("rejects redirected responses whose final response.url points to an untrusted host", async () => {
		const zipBytes = makeFakeZipBytes(16);
		const fetchImpl = vi.fn(async () => {
			const response = new Response(zipBytes as BodyInit, {
				status: 200,
				headers: { "Content-Length": String(zipBytes.byteLength) },
			});
			Object.defineProperty(response, "url", {
				value: "https://evil.example/hijacked.nva",
				configurable: true,
			});
			return response;
		}) as unknown as typeof fetch;
		const writeOpfsNva = vi.fn(async () => {});
		const bindWebAvatar = vi.fn(async () => {});

		const result = await dispatchStudioEmbeddedApply(
			{
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "avatar-redirect-evil",
				requestId: "req-redirect-evil",
				environment: "development",
				downloadUrl:
					"https://dev.naia.land/api/studio/avatars/avatar-redirect-evil.nva",
			},
			{ isWeb: true, fetchImpl, writeOpfsNva, bindWebAvatar },
		);

		expect(result).toEqual({
			ok: false,
			runtime: "web",
			error: "untrusted_download_host",
		});
		expect(writeOpfsNva).not.toHaveBeenCalled();
		expect(bindWebAvatar).not.toHaveBeenCalled();
	});

	it("rejects web downloads whose Content-Length header exceeds the 200 MiB web cap before reading body", async () => {
		const arrayBufferSpy = vi.fn(
			async () => makeFakeZipBytes(8).buffer as ArrayBuffer,
		);
		const fetchImpl = vi.fn(async () => {
			const response = new Response(makeFakeZipBytes(8) as BodyInit, {
				status: 200,
				headers: { "Content-Length": String(400 * 1024 * 1024) },
			});
			response.arrayBuffer = arrayBufferSpy;
			return response;
		}) as unknown as typeof fetch;
		const writeOpfsNva = vi.fn(async () => {});
		const bindWebAvatar = vi.fn(async () => {});

		const result = await dispatchStudioEmbeddedApply(
			{
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "avatar-oversized-header",
				requestId: "req-oversized-header",
				environment: "development",
				downloadUrl:
					"https://dev.naia.land/api/studio/avatars/avatar-oversized-header.nva",
			},
			{ isWeb: true, fetchImpl, writeOpfsNva, bindWebAvatar },
		);

		expect(result).toEqual({
			ok: false,
			runtime: "web",
			error: "size_limit_exceeded",
		});
		expect(arrayBufferSpy).not.toHaveBeenCalled();
		expect(writeOpfsNva).not.toHaveBeenCalled();
		expect(bindWebAvatar).not.toHaveBeenCalled();
	});

	it("aborts streaming web download when cumulative chunk size exceeds cap without Content-Length", async () => {
		let pulledChunks = 0;
		let cancelled = false;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulledChunks += 1;
				if (pulledChunks <= 5) {
					controller.enqueue(
						pulledChunks === 1
							? makeFakeZipBytes(6) // 10 bytes
							: new Uint8Array(10),
					);
				} else {
					controller.close();
				}
			},
			cancel() {
				cancelled = true;
			},
		});
		const fetchImpl = vi.fn(
			async () => new Response(stream, { status: 200 }),
		) as unknown as typeof fetch;
		const writeOpfsNva = vi.fn(async () => {});
		const bindWebAvatar = vi.fn(async () => {});

		const result = await dispatchStudioEmbeddedApply(
			{
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "avatar-stream-over",
				requestId: "req-stream-over",
				environment: "development",
				downloadUrl:
					"https://dev.naia.land/api/studio/avatars/avatar-stream-over.nva",
			},
			{
				isWeb: true,
				fetchImpl,
				writeOpfsNva,
				bindWebAvatar,
				maxWebBytes: 16,
			},
		);

		expect(result).toEqual({
			ok: false,
			runtime: "web",
			error: "size_limit_exceeded",
		});
		expect(cancelled).toBe(true);
		expect(pulledChunks).toBeLessThan(5);
		expect(writeOpfsNva).not.toHaveBeenCalled();
		expect(bindWebAvatar).not.toHaveBeenCalled();
	});
});
