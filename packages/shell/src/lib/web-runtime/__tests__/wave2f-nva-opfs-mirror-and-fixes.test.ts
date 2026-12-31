// @vitest-environment jsdom
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearAvatarThumbnailCache,
	readWebNvaThumbnailUrl,
} from "../../avatar-thumbnails";
import { Logger } from "../../logger";
import { WssRelayTransport } from "../../wss-relay-transport";
import { webAdkOpfsPath } from "../web-adk-path";
import * as webFsMod from "../web-fs";
import type { WebFs } from "../web-fs";
import {
	clearWebUploadedNvaManifestMetaCache,
	isCustomUploadedNvaFileName,
	loadWebUploadedNvaArchive,
	readWebUploadedNvaManifestMeta,
	saveWebUploadedNvaArchive,
} from "../web-nva-archive";
import { importWebSettingsAsset } from "../web-settings-assets";

/** Minimal valid 1x1 PNG bytes for thumbnail tests. */
const TINY_PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
	0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
	0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x00, 0x02, 0x00,
	0x00, 0x05, 0x00, 0x01, 0xe2, 0x26, 0x05, 0x9b, 0x00, 0x00, 0x00, 0x00,
	0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function tinyWebmBytes(width = 720, height = 1280): Uint8Array {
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
		for (const p of parts) {
			out.set(p, off);
			off += p.byteLength;
		}
		return out;
	};
	const u16 = (v: number) => new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
	const keyframe = (() => {
		const bits = [
			1, 0, 0, 0, 0, 0, 1, 0,
			...[0x49, 0x83, 0x42].flatMap((b) =>
				Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1),
			),
			0, 0, 0, 0,
			...Array.from({ length: 16 }, (_, i) => ((width - 1) >> (15 - i)) & 1),
			...Array.from({ length: 16 }, (_, i) => ((height - 1) >> (15 - i)) & 1),
		];
		const out = new Uint8Array(Math.ceil(bits.length / 8));
		for (let i = 0; i < bits.length; i++) {
			if (bits[i]) out[i >> 3] |= 1 << (7 - (i & 7));
		}
		return out;
	})();
	const ebml = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], strToU8("webm")));
	const info = el(
		[0x15, 0x49, 0xa9, 0x66],
		el([0x2a, 0xd7, 0xb1], new Uint8Array([0x0f, 0x42, 0x40])),
	);
	const video = el([0xe0], cat(el([0xb0], u16(width)), el([0xba], u16(height))));
	const track = el(
		[0xae],
		cat(
			el([0xd7], new Uint8Array([1])),
			el([0x83], new Uint8Array([1])),
			el([0x86], strToU8("V_VP9")),
			video,
		),
	);
	const tracks = el([0x16, 0x54, 0xae, 0x6b], track);
	const block = el([0xa3], cat(new Uint8Array([0x81, 0x00, 0x00, 0x80]), keyframe));
	const cluster = el([0x1f, 0x43, 0xb6, 0x75], cat(el([0xe7], new Uint8Array([0])), block));
	return cat(ebml, el([0x18, 0x53, 0x80, 0x67], cat(info, tracks, cluster)));
}

function makeTestNvaZip(displayName = "알파 아바타"): Uint8Array {
	const manifest = {
		nva_version: "0.2",
		name: displayName,
		displayName,
		canvas: { width: 720, height: 1280, fps: 24 },
		animations: {
			idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
		},
		thumbnail: "thumbnail.png",
	};
	return new Uint8Array(
		zipSync({
			"manifest.json": strToU8(JSON.stringify(manifest)),
			"clips/idle.webm": tinyWebmBytes(720, 1280),
			"thumbnail.png": TINY_PNG,
		}),
	);
}

function stubVideoDecoder() {
	vi.stubGlobal(
		"URL",
		class extends URL {
			static override createObjectURL = vi.fn(() => "blob:wave2f-test");
			static override revokeObjectURL = vi.fn();
		},
	);
	vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
	vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(function (
		this: HTMLMediaElement,
	) {
		queueMicrotask(() => {
			Object.defineProperty(this, "readyState", { value: 4, configurable: true });
			Object.defineProperty(this, "videoWidth", { value: 720, configurable: true });
			Object.defineProperty(this, "videoHeight", { value: 1280, configurable: true });
			this.onloadeddata?.(new Event("loadeddata"));
		});
	});
}

function createMemoryFs(label: string): {
	fs: WebFs;
	files: Map<string, Uint8Array>;
	readCalls: string[];
	writeCalls: string[];
} {
	const files = new Map<string, Uint8Array>();
	const readCalls: string[] = [];
	const writeCalls: string[] = [];
	const norm = (p: string) => p.replace(/^\/+/, "").replace(/\/+$/, "");

	const fs: WebFs = {
		async exists(path) {
			const key = norm(path);
			if (files.has(key)) return true;
			const prefix = `${key}/`;
			for (const k of files.keys()) {
				if (k.startsWith(prefix)) return true;
			}
			return false;
		},
		async ensureDir() {},
		async readText(path) {
			const key = norm(path);
			readCalls.push(key);
			const bytes = files.get(key);
			if (!bytes) throw new DOMException(`Not found (${label}): ${key}`, "NotFoundError");
			return new TextDecoder().decode(bytes);
		},
		async readBytes(path) {
			const key = norm(path);
			readCalls.push(key);
			const bytes = files.get(key);
			if (!bytes) throw new DOMException(`Not found (${label}): ${key}`, "NotFoundError");
			return bytes.slice();
		},
		async writeBytes(path, data) {
			const key = norm(path);
			writeCalls.push(key);
			const bytes =
				typeof data === "string"
					? new TextEncoder().encode(data)
					: data instanceof Uint8Array
						? data.slice()
						: new Uint8Array(data);
			files.set(key, bytes);
		},
		async removeFile(path) {
			files.delete(norm(path));
		},
		async listEntries(dir) {
			const prefix = `${norm(dir)}/`;
			const out = new Set<string>();
			for (const k of files.keys()) {
				if (k.startsWith(prefix)) {
					const rest = k.slice(prefix.length);
					const head = rest.split("/")[0];
					if (head) out.add(head);
				}
			}
			return Array.from(out);
		},
		async listItems(dir) {
			const prefix = `${norm(dir)}/`;
			const out = new Map<string, "file" | "directory">();
			for (const k of files.keys()) {
				if (k.startsWith(prefix)) {
					const rest = k.slice(prefix.length);
					const parts = rest.split("/");
					if (parts[0]) {
						out.set(parts[0], parts.length > 1 ? "directory" : "file");
					}
				}
			}
			return Array.from(out.entries()).map(([name, kind]) => ({ name, kind }));
		},
	};
	return { fs, files, readCalls, writeCalls };
}

describe("Wave 2F: OPFS mirror, Korean NVA filenames, Settings local-cache-only guard & chunked RPC timer reset", () => {
	let opfsMem: ReturnType<typeof createMemoryFs>;
	let bridgeMem: ReturnType<typeof createMemoryFs>;

	beforeEach(() => {
		opfsMem = createMemoryFs("opfs");
		bridgeMem = createMemoryFs("bridge");
		stubVideoDecoder();
		webFsMod.setWebFsForTests(null);
		vi.spyOn(webFsMod, "getOpfsWebFs").mockReturnValue(opfsMem.fs);
		webFsMod.setLocalBridgeWebFs(bridgeMem.fs);
		clearWebUploadedNvaManifestMetaCache();
		clearAvatarThumbnailCache();
	});

	afterEach(() => {
		webFsMod.setLocalBridgeWebFs(null);
		webFsMod.setWebFsForTests(null);
		clearWebUploadedNvaManifestMetaCache();
		clearAvatarThumbnailCache();
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("accepts Korean/Unicode custom NVA filenames while rejecting unsafe names", async () => {
		expect(isCustomUploadedNvaFileName("알파.nva")).toBe(true);
		expect(isCustomUploadedNvaFileName("나의 아바타_v1.nva")).toBe(true);
		expect(isCustomUploadedNvaFileName("opfs://naia-adk/naia-settings/nva-files/알파.nva")).toBe(
			true,
		);

		expect(isCustomUploadedNvaFileName(".hidden.nva")).toBe(false);
		expect(isCustomUploadedNvaFileName("알파..nva")).toBe(false);
		expect(isCustomUploadedNvaFileName("../알파.nva")).toBe(false);
		expect(isCustomUploadedNvaFileName("알파\x00.nva")).toBe(false);
		expect(isCustomUploadedNvaFileName(`${"가".repeat(126)}.nva`)).toBe(false);

		const bytes = makeTestNvaZip("알파");
		const savedRel = await saveWebUploadedNvaArchive("알파.nva", bytes);
		expect(savedRel).toBe(`${webAdkOpfsPath("naia-settings/nva-files")}/알파.nva`);
		expect(opfsMem.files.get(savedRel)?.byteLength).toBe(bytes.byteLength);
	});

	it("mirrors bridge NVA imports into local OPFS and survives OPFS quota failure", async () => {
		const nvaBytes = makeTestNvaZip("스튜디오 알파");
		const file = new File([nvaBytes as BlobPart], "studio-alpha.nva", {
			type: "application/zip",
		});

		const savedPath = await importWebSettingsAsset("nva-files", file);
		expect(savedPath).toContain("studio-alpha.nva");
		const leaf = savedPath.split("/").pop()!;
		const relPath = `${webAdkOpfsPath("naia-settings/nva-files")}/${leaf}`;

		// Both bridge and local OPFS received exact bytes
		expect(bridgeMem.files.get(relPath)?.byteLength).toBe(nvaBytes.byteLength);
		expect(opfsMem.files.get(relPath)?.byteLength).toBe(nvaBytes.byteLength);

		// Now simulate OPFS QuotaExceededError during mirror: bridge import must still succeed
		const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
		vi.spyOn(opfsMem.fs, "writeBytes").mockRejectedValueOnce(
			new DOMException("Quota exceeded", "QuotaExceededError"),
		);
		const file2 = new File([nvaBytes as BlobPart], "studio-beta.nva", {
			type: "application/zip",
		});
		const savedPath2 = await importWebSettingsAsset("nva-files", file2);
		expect(savedPath2).toContain("studio-beta.nva");
		const leaf2 = savedPath2.split("/").pop()!;
		expect(
			bridgeMem.files.get(`${webAdkOpfsPath("naia-settings/nva-files")}/${leaf2}`)?.byteLength,
		).toBe(nvaBytes.byteLength);
		expect(warnSpy).toHaveBeenCalledWith(
			"WebSettingsAssets",
			"Best-effort local OPFS mirror of imported NVA failed",
			expect.objectContaining({ bytes: nvaBytes.byteLength }),
		);
	});

	it("caches bridge-fetched NVA into local OPFS on first load so reload hits OPFS with 0 bridge reads", async () => {
		const nvaBytes = makeTestNvaZip("알파");
		const relPath = `${webAdkOpfsPath("naia-settings/nva-files")}/알파.nva`;
		bridgeMem.files.set(relPath, nvaBytes);

		// First load: OPFS miss -> bridge read -> mirrored into OPFS
		const loaded1 = await loadWebUploadedNvaArchive("알파.nva");
		expect(loaded1).not.toBeNull();
		expect(bridgeMem.readCalls).toEqual([relPath]);
		expect(opfsMem.files.get(relPath)?.byteLength).toBe(nvaBytes.byteLength);

		// Second load (simulating reload): instant OPFS hit, 0 additional bridge reads
		bridgeMem.readCalls.length = 0;
		const loaded2 = await loadWebUploadedNvaArchive("알파.nva");
		expect(loaded2).not.toBeNull();
		expect(bridgeMem.readCalls).toEqual([]);
	});

	it("prevents Settings metadata & thumbnail lookups from pulling uncached bridge NVAs and avoids negative-cache poisoning", async () => {
		const nvaBytes = makeTestNvaZip("알파 원격");
		const relPath = `${webAdkOpfsPath("naia-settings/nva-files")}/알파.nva`;
		bridgeMem.files.set(relPath, nvaBytes);

		// Before OPFS cache exists: Settings meta & thumbnail must NOT hit remote bridge
		const metaBefore = await readWebUploadedNvaManifestMeta("알파.nva");
		const thumbBefore = await readWebNvaThumbnailUrl("알파.nva");
		expect(metaBefore).toBeNull();
		expect(thumbBefore).toBeNull();
		expect(bridgeMem.readCalls).toEqual([]);

		// Once archive is cached in local OPFS, both succeed without cache poisoning
		opfsMem.files.set(relPath, nvaBytes);
		const metaAfter = await readWebUploadedNvaManifestMeta("알파.nva");
		const thumbAfter = await readWebNvaThumbnailUrl("알파.nva");
		expect(metaAfter?.displayName).toBe("알파 원격");
		expect(thumbAfter).toBe("blob:wave2f-test");
		expect(bridgeMem.readCalls).toEqual([]);
	});

	it("resets per-RPC timeout when rpc_response_chunk frames arrive in WssRelayTransport", async () => {
		vi.useFakeTimers();

		const listeners = new Map<string, Array<(ev: unknown) => void>>();
		let lastRequestId = "";

		const mockSocket = {
			readyState: WebSocket.OPEN,
			addEventListener(type: string, cb: (ev: unknown) => void) {
				const arr = listeners.get(type) ?? [];
				arr.push(cb);
				listeners.set(type, arr);
			},
			send(raw: string) {
				const frame = JSON.parse(raw) as { type?: string; requestId?: string };
				if (frame.type === "rpc_request" && frame.requestId) {
					lastRequestId = frame.requestId;
				}
			},
			close() {},
		} as unknown as WebSocket;

		const emit = (type: string, ev: unknown = {}) => {
			for (const cb of listeners.get(type) ?? []) cb(ev);
		};

		const transport = new WssRelayTransport({
			relayUrl: "wss://relay.example.test",
			bridgeId: "bridge-test-1",
			bearerToken: "tok",
			autoReconnect: false,
			heartbeatIntervalMs: 0,
			webSocketFactory: () => mockSocket,
		});

		const connectPromise = transport.connect();
		emit("open");
		await connectPromise;

		const rpcPromise = transport.request(
			{ method: "GET", path: "/v1/fs/read?path=big.nva&format=raw" },
			{ timeoutMs: 1_000 },
		);
		expect(lastRequestId).toBeTruthy();

		// Send chunked header + 3 chunks spaced 700ms apart (total 2100ms > 1000ms timeout)
		emit("message", {
			data: JSON.stringify({
				type: "rpc_response",
				requestId: lastRequestId,
				status: 200,
				headers: {},
				bodyEncoding: "chunked",
			}),
		});

		await vi.advanceTimersByTimeAsync(700);
		emit("message", {
			data: JSON.stringify({
				type: "rpc_response_chunk",
				requestId: lastRequestId,
				chunk_index: 0,
				chunk_total: 3,
				dataBase64: btoa("AAA"),
				eof: false,
			}),
		});

		await vi.advanceTimersByTimeAsync(700);
		emit("message", {
			data: JSON.stringify({
				type: "rpc_response_chunk",
				requestId: lastRequestId,
				chunk_index: 1,
				chunk_total: 3,
				dataBase64: btoa("BBB"),
				eof: false,
			}),
		});

		await vi.advanceTimersByTimeAsync(700);
		emit("message", {
			data: JSON.stringify({
				type: "rpc_response_chunk",
				requestId: lastRequestId,
				chunk_index: 2,
				chunk_total: 3,
				dataBase64: btoa("CCC"),
				eof: true,
			}),
		});

		const res = await rpcPromise;
		expect(res.status).toBe(200);
		expect(new TextDecoder().decode(res.bodyBytes)).toBe("AAABBBCCC");
	});
});
