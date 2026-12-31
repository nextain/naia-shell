import { describe, expect, it, vi } from "vitest";
import type { PendingMultimodalAttachment } from "../../components/MultimodalAttachmentBar";
import {
	extractClipboardImageFiles,
	preparePendingAttachmentsForTurn,
	validateAndBuildPendingAttachments,
} from "../multimodal-attachment-prep";

function makePending(
	overrides: Partial<PendingMultimodalAttachment> & {
		file: File;
		kind: PendingMultimodalAttachment["kind"];
	},
): PendingMultimodalAttachment {
	return {
		id: overrides.id ?? "att-1",
		file: overrides.file,
		name: overrides.name ?? overrides.file.name,
		size: overrides.size ?? overrides.file.size,
		mime: overrides.mime ?? overrides.file.type,
		kind: overrides.kind,
		previewUrl: overrides.previewUrl,
	};
}

describe("multimodal-attachment-prep", () => {
	it("prepares an image into wire-safe AttachmentRef and base64 PreparedInlineImage", async () => {
		const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const file = new File([pngBytes], "screen.png", { type: "image/png" });
		const pending = makePending({ id: "img-1", file, kind: "image" });

		const prepared = await preparePendingAttachmentsForTurn([pending], {
			resizeImage: async () => null,
		});

		expect(prepared.inlineImages).toHaveLength(1);
		expect(prepared.inlineImages[0]).toMatchObject({
			id: "img-1",
			kind: "image",
			mimeType: "image/png",
			name: "screen.png",
			sizeBytes: pngBytes.byteLength,
		});
		expect(prepared.inlineImages[0].dataBase64).toBe(
			Buffer.from(pngBytes).toString("base64"),
		);

		expect(prepared.attachmentRefs).toHaveLength(1);
		expect(prepared.attachmentRefs[0]).toEqual({
			id: "img-1",
			kind: "image",
			mimeType: "image/png",
			sizeBytes: pngBytes.byteLength,
			localRef: prepared.inlineImages[0].localRef,
			name: "screen.png",
		});
		// Ensure wire ref has zero base64 payload
		expect("dataBase64" in prepared.attachmentRefs[0]).toBe(false);
		expect(prepared.badges).toHaveLength(1);
		expect(prepared.badges[0].name).toBe("screen.png");
	});

	it("uses resized/converted image result when resizeImage returns one (e.g. GIF -> PNG)", async () => {
		const gifFile = new File([new Uint8Array([0x47, 0x49, 0x46, 0x38])], "anim.gif", {
			type: "image/gif",
		});
		const prepared = await preparePendingAttachmentsForTurn(
			[makePending({ id: "gif-1", file: gifFile, kind: "image" })],
			{
				resizeImage: async () => ({
					mimeType: "image/png",
					dataBase64: "iVBORw0KGgo=",
					sizeBytes: 8,
				}),
			},
		);

		expect(prepared.inlineImages).toHaveLength(1);
		expect(prepared.inlineImages[0].mimeType).toBe("image/png");
		expect(prepared.inlineImages[0].dataBase64).toBe("iVBORw0KGgo=");
		expect(prepared.attachmentRefs[0].mimeType).toBe("image/png");
	});

	it("does NOT mislabel raw GIF bytes as image/png when canvas transcoding returns null", async () => {
		const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
		const gifFile = new File([gifBytes], "anim.gif", {
			type: "image/gif",
		});
		const prepared = await preparePendingAttachmentsForTurn(
			[makePending({ id: "gif-fallback", file: gifFile, kind: "image" })],
			{
				resizeImage: async () => null,
			},
		);

		expect(prepared.inlineImages).toHaveLength(0);
		expect(prepared.attachmentRefs).toHaveLength(0);
		expect(prepared.contextText).toContain("[첨부 이미지: anim.gif (image/gif");
		expect(prepared.contextText).toContain("메타데이터만 전달됨");
	});

	it("extracts video keyframes into inlineImages and emits structured metadata note", async () => {
		const mp4File = new File([new Uint8Array(407 * 1024)], "minho-all.mp4", {
			type: "video/mp4",
		});
		const prepared = await preparePendingAttachmentsForTurn(
			[makePending({ id: "vid-1", file: mp4File, kind: "video" })],
			{
				extractVideoKeyframes: async () => ({
					frames: [
						{ mimeType: "image/jpeg", dataBase64: "Rk1B", sizeBytes: 3, timestampSec: 0.5 },
						{ mimeType: "image/jpeg", dataBase64: "Rk1C", sizeBytes: 3, timestampSec: 1.5 },
						{ mimeType: "image/jpeg", dataBase64: "Rk1D", sizeBytes: 3, timestampSec: 2.5 },
					],
					durationSec: 3.0,
					width: 1280,
					height: 720,
				}),
			},
		);

		expect(prepared.inlineImages).toHaveLength(3);
		expect(prepared.attachmentRefs).toHaveLength(3);
		expect(prepared.inlineImages.every((f) => f.mimeType === "image/jpeg")).toBe(true);
		expect(prepared.inlineImages[0].name).toBe("minho-all.mp4#frame1.jpg");
		expect(prepared.contextText).toContain("[첨부 동영상: minho-all.mp4");
		expect(prepared.contextText).toContain("3.0초, 1280×720");
		expect(prepared.contextText).toContain("대표 프레임 3장, 오디오 트랙 미전사");
	});

	it("falls back cleanly to metadata note when video decoding fails or times out", async () => {
		const mp4File = new File([new Uint8Array(2048)], "broken.mp4", {
			type: "video/mp4",
		});
		const prepared = await preparePendingAttachmentsForTurn(
			[makePending({ id: "vid-err", file: mp4File, kind: "video" })],
			{
				extractVideoKeyframes: async () => ({
					frames: [],
					durationSec: null,
					width: null,
					height: null,
					unsupportedReason: "timeout-or-decode-error",
				}),
			},
		);

		expect(prepared.inlineImages).toHaveLength(0);
		expect(prepared.attachmentRefs).toHaveLength(0);
		expect(prepared.contextText).toContain("[첨부 동영상: broken.mp4");
		expect(prepared.contextText).toContain("메타데이터만 전달됨");
	});

	it("inlines bounded UTF-8 text documents and appends metadata for audio/binary docs", async () => {
		const textContent = "hello world\n".repeat(20);
		const txtFile = new File([textContent], "notes.md", { type: "text/markdown" });
		const bigTextFile = new File(["A".repeat(400)], "big.txt", { type: "text/plain" });
		const audioFile = new File([new Uint8Array(1024)], "clip.mp3", { type: "audio/mpeg" });
		const pdfFile = new File([new Uint8Array(4096)], "report.pdf", { type: "application/pdf" });

		const prepared = await preparePendingAttachmentsForTurn(
			[
				makePending({ id: "doc-1", file: txtFile, kind: "file" }),
				makePending({ id: "doc-2", file: bigTextFile, kind: "file" }),
				makePending({ id: "aud-1", file: audioFile, kind: "audio" }),
				makePending({ id: "pdf-1", file: pdfFile, kind: "file" }),
			],
			{
				maxTextFileBytes: 120,
				maxTotalTextBytes: 300,
			},
		);

		expect(prepared.contextText).toContain("[첨부 파일: notes.md");
		expect(prepared.contextText).toContain("hello world");
		expect(prepared.contextText).toContain("[첨부 파일: big.txt");
		expect(prepared.contextText).toContain("만 포함)");
		expect(prepared.contextText).toContain("[첨부 오디오: clip.mp3");
		expect(prepared.contextText).toContain("[첨부 문서: report.pdf");
	});

	it("extracts clipboard image files with deterministic names and ignores plain text paste", () => {
		const unnamedPng = new File([new Uint8Array([1, 2, 3])], "", {
			type: "image/png",
		});
		const clipboardWithImage = {
			items: [
				{
					kind: "file",
					type: "image/png",
					getAsFile: () => unnamedPng,
				},
			],
			files: [],
		} as unknown as DataTransfer;

		const extracted = extractClipboardImageFiles(
			clipboardWithImage,
			() => 1700000000000,
		);
		expect(extracted).toHaveLength(1);
		expect(extracted[0].name).toBe("pasted-image-1700000000000.png");

		const plainTextClipboard = {
			items: [{ kind: "string", type: "text/plain", getAsFile: () => null }],
			files: [],
		} as unknown as DataTransfer;
		expect(extractClipboardImageFiles(plainTextClipboard)).toEqual([]);
	});

	it("validates accepted files and blocks dangerous extensions via validateAndBuildPendingAttachments", async () => {
		const validPng = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "ok.png", {
			type: "image/png",
		});
		const validMp4 = new File([new Uint8Array([0x00, 0x00, 0x00, 0x18])], "clip.mp4", {
			type: "video/mp4",
		});
		const badExe = new File([new Uint8Array([0x4d, 0x5a])], "malware.exe", {
			type: "application/octet-stream",
		});

		const createPreviewUrl = vi.fn(() => "blob:mock-preview");
		const result = await validateAndBuildPendingAttachments(
			[validPng, validMp4, badExe],
			{ createPreviewUrl },
		);

		expect(result.accepted).toHaveLength(2);
		expect(result.accepted[0]).toMatchObject({
			name: "ok.png",
			kind: "image",
			previewUrl: "blob:mock-preview",
		});
		expect(result.accepted[1]).toMatchObject({
			name: "clip.mp4",
			kind: "video",
			previewUrl: undefined,
		});
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toMatch(/malware\.exe|errorBlockedExt/);
	});
});
