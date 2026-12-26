// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ThemePreviewArtwork } from "../ThemePreviewArtwork";

const original = URL;
const revoke = vi.fn();
const create = vi.fn((blob: Blob) => "blob:" + blob.type + "/" + blob.size);
beforeEach(() => {
	vi.stubGlobal("URL", class extends original {
		static createObjectURL = create;
		static revokeObjectURL = revoke;
	});
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

function tinyWebmBytes(width: number, height: number): Uint8Array {
	const vint = (n: number) => new Uint8Array([0x80 | n]);
	const el = (id: number[], body: Uint8Array) => {
		const out = new Uint8Array(id.length + 1 + body.byteLength);
		out.set(id, 0);
		out.set(vint(body.byteLength), id.length);
		out.set(body, id.length + 1);
		return out;
	};
	const cat = (...parts: Uint8Array[]) => {
		const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
		let off = 0;
		for (const p of parts) { out.set(p, off); off += p.byteLength; }
		return out;
	};
	const u16 = (v: number) => new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
	const keyframe = (() => {
		const bits = [
			1, 0, 0, 0, 0, 0, 1, 0,
			...[0x49, 0x83, 0x42].flatMap((b) => Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1)),
			0, 0, 0, 0,
			...Array.from({ length: 16 }, (_, i) => ((width - 1) >> (15 - i)) & 1),
			...Array.from({ length: 16 }, (_, i) => ((height - 1) >> (15 - i)) & 1),
		];
		const out = new Uint8Array(Math.ceil(bits.length / 8));
		for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= 1 << (7 - (i & 7));
		return out;
	})();
	const ebml = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], strToU8("webm")));
	const info = el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], new Uint8Array([0x0f, 0x42, 0x40])));
	const video = el([0xe0], cat(el([0xb0], u16(width)), el([0xba], u16(height))));
	const track = el([0xae], cat(el([0xd7], new Uint8Array([1])), el([0x83], new Uint8Array([1])), el([0x86], strToU8("V_VP9")), video));
	const tracks = el([0x16, 0x54, 0xae, 0x6b], track);
	const block = el([0xa3], cat(new Uint8Array([0x81, 0x00, 0x00, 0x80]), keyframe));
	const cluster = el([0x1f, 0x43, 0xb6, 0x75], cat(el([0xe7], new Uint8Array([0])), block));
	return cat(ebml, el([0x18, 0x53, 0x80, 0x67], cat(info, tracks, cluster)));
}

const idleClipBytes = tinyWebmBytes(320, 480);
const nvaBytes = zipSync({
	"manifest.json": strToU8(JSON.stringify({
		nva_version: "0.2", canvas: { width: 320, height: 480 },
		animations: {
			idle: { clip: "idle.webm", loop: true, can_talk: false },
			talking: { clip: "talk.webm", loop: true, can_talk: true },
		},
	})),
	"idle.webm": idleClipBytes,
	"talk.webm": idleClipBytes,
});
const bundle = {
	nvaBytes,
	theme: { backgroundVideo: "night.webp" },
	backgrounds: ["day.webp", "night.webp"].map((file, i) => ({
		id: file, label: file, file, mediaType: "image" as const, bytes: new Uint8Array(i + 1),
	})),
};

it("previews the selected file and idle clip, then releases both when closed", async () => {
	const expectedVideoUrl = `blob:video/webm/${idleClipBytes.byteLength}`;
	const { container, unmount } = render(<ThemePreviewArtwork bundle={bundle} />);
	await waitFor(() => expect(container.querySelector("video")?.getAttribute("src")).toBe(expectedVideoUrl));
	expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:image/webp/2");
	unmount();
	expect(revoke).toHaveBeenCalledWith("blob:image/webp/2");
	expect(revoke).toHaveBeenCalledWith(expectedVideoUrl);
});

it("does not replace absent or corrupt media with a stock scene or stale assets", async () => {
	const { container, rerender } = render(<ThemePreviewArtwork bundle={bundle} />);
	await waitFor(() => expect(container.querySelector("video")).toBeTruthy());
	rerender(<ThemePreviewArtwork bundle={{ ...bundle, backgrounds: [], nvaBytes: new Uint8Array(0) }} />);
	expect(container.querySelector("img,video")).toBeNull();
	expect(revoke).toHaveBeenCalledTimes(2);
});

it("withholds avatar preview when declared clip digest is stale", async () => {
	const staleNva = zipSync({
		"manifest.json": strToU8(JSON.stringify({
			nva_version: "0.2", canvas: { width: 320, height: 480 },
			animations: {
				idle: { clip: "idle.webm", loop: true, can_talk: false, sha256: "0".repeat(64) },
			},
		})),
		"idle.webm": strToU8("idle"),
	});
	const { container } = render(<ThemePreviewArtwork bundle={{ ...bundle, nvaBytes: staleNva }} />);
	await waitFor(() => expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:image/webp/2"));
	await new Promise((r) => setTimeout(r, 20));
	expect(container.querySelector("video")).toBeNull();
});
