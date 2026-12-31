// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasPersonaSettingsChanged } from "../../../components/SettingsTab";
import {
	deleteCustomBrowserVoiceModel,
	uploadCustomBrowserVoiceModel,
} from "../../tts/custom-browser-voice-store";
import { saveLocalBridgeConfig } from "../local-bridge-client";
import {
	RELAY_CHUNK_BYTES,
	createLocalBridgeWebFs,
} from "../local-bridge-fs";
import { WEB_ADK_OPFS_DIR } from "../web-adk-path";
import * as webFsMod from "../web-fs";
import type { WebFs, WebFsActionOptions, WebFsWriteOptions } from "../web-fs";
import {
	WEB_SETTINGS_VRM_DIR,
	importWebSettingsAsset,
} from "../web-settings-assets";

function makeMinimalVrmFile(name = "hero.vrm", size = 20): File {
	const buf = new Uint8Array(size);
	// "glTF" + version 2 + total length
	buf[0] = 0x67;
	buf[1] = 0x6c;
	buf[2] = 0x54;
	buf[3] = 0x46;
	buf[4] = 2;
	buf[8] = size & 0xff;
	buf[9] = (size >> 8) & 0xff;
	return new File([buf], name, { type: "model/gltf-binary" });
}

describe("Wave 2C: Relay 8 MiB chunked Bridge FS read/write", () => {
	beforeEach(() => {
		localStorage.clear();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:4190",
			adapter: "claude",
			persistToken: false,
			transportMode: "relay",
		});
	});

	afterEach(() => {
		webFsMod.setLocalBridgeWebFs(null);
		localStorage.clear();
	});

	it("readBytes reassembles >16 MiB files in 8 MiB slices over Relay", async () => {
		// 17 MiB + 123 bytes -> 3 chunks (8 MiB, 8 MiB, 1 MiB + 123 B)
		const totalSize = 17 * 1024 * 1024 + 123;
		const source = new Uint8Array(totalSize);
		for (let i = 0; i < totalSize; i += 4096) {
			source[i] = (i / 4096) & 0xff;
		}
		source[totalSize - 1] = 0xab;

		const requestedSlices: Array<{ offset: number; length: number }> = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			expect(url.pathname).toBe("/v1/fs/read");
			expect(url.searchParams.get("format")).toBe("raw");
			const offset = Number(url.searchParams.get("offset"));
			const length = Number(url.searchParams.get("length"));
			requestedSlices.push({ offset, length });
			const slice = source.subarray(offset, Math.min(offset + length, totalSize));
			return new Response(slice, {
				status: 200,
				headers: {
					"Content-Type": "application/octet-stream",
					"X-Naia-File-Size": String(totalSize),
					"X-Naia-Slice-Offset": String(offset),
				},
			});
		});

		const fs = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:4190",
			getToken: () => "test-token",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});

		const result = await fs.readBytes!("naia-settings/nva-files/alpha.nva");
		expect(result).not.toBeNull();
		expect(result!.byteLength).toBe(totalSize);
		expect(requestedSlices).toEqual([
			{ offset: 0, length: RELAY_CHUNK_BYTES },
			{ offset: RELAY_CHUNK_BYTES, length: RELAY_CHUNK_BYTES },
			{ offset: RELAY_CHUNK_BYTES * 2, length: totalSize - RELAY_CHUNK_BYTES * 2 },
		]);
		expect(result![0]).toBe(source[0]);
		expect(result![RELAY_CHUNK_BYTES]).toBe(source[RELAY_CHUNK_BYTES]);
		expect(result![totalSize - 1]).toBe(0xab);
	});

	it("readBytes in http mode falls back to chunked read on HTTP 413", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:4190",
			adapter: "claude",
			persistToken: false,
			transportMode: "http",
		});
		const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
		let calls = 0;
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			calls += 1;
			const url = new URL(String(input));
			if (url.searchParams.get("offset") === null) {
				return new Response("payload too large", { status: 413 });
			}
			return new Response(payload, {
				status: 200,
				headers: {
					"Content-Type": "application/octet-stream",
					"X-Naia-File-Size": String(payload.byteLength),
					"X-Naia-Slice-Offset": "0",
				},
			});
		});
		const fs = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:4190",
			getToken: () => "test-token",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const out = await fs.readBytes!("naia-settings/nva-files/big.nva");
		expect(calls).toBe(2);
		expect(Array.from(out!)).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it("writeBytes uploads >16 MiB files in sequential 8 MiB chunks via /v1/fs/write-chunk with strict ack validation", async () => {
		const totalSize = 17 * 1024 * 1024 + 55;
		const payload = new Uint8Array(totalSize);
		payload[0] = 0x11;
		payload[RELAY_CHUNK_BYTES] = 0x22;
		payload[totalSize - 1] = 0x33;

		const received: Array<{
			pathname: string;
			uploadId: string;
			offset: number;
			final: string;
			userAction: string | null;
			bytes: Uint8Array;
		}> = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const headers = new Headers(init?.headers);
			const body = init?.body as Uint8Array;
			const uploadId = url.searchParams.get("uploadId") ?? "";
			const offset = Number(url.searchParams.get("offset"));
			const finalFlag = url.searchParams.get("final") ?? "";
			const relPath = url.searchParams.get("path") ?? "";
			received.push({
				pathname: url.pathname,
				uploadId,
				offset,
				final: finalFlag,
				userAction: headers.get("x-naia-user-action"),
				bytes: new Uint8Array(body),
			});
			const responseBody =
				finalFlag === "1"
					? { ok: true, path: relPath, bytes: offset + body.byteLength }
					: { ok: true, uploadId, offset: offset + body.byteLength };
			return new Response(JSON.stringify(responseBody), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});

		const fs = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:4190",
			getToken: () => "test-token",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});

		await fs.writeBytes("naia-settings/nva-files/alpha.nva", payload, {
			userInitiated: true,
		});

		expect(received.length).toBe(3);
		expect(received.every((r) => r.pathname === "/v1/fs/write-chunk")).toBe(true);
		expect(received[0].uploadId.length).toBeGreaterThanOrEqual(8);
		expect(received[1].uploadId).toBe(received[0].uploadId);
		expect(received[2].uploadId).toBe(received[0].uploadId);
		expect(received.map((r) => ({ offset: r.offset, final: r.final, len: r.bytes.byteLength, ua: r.userAction }))).toEqual([
			{ offset: 0, final: "0", len: RELAY_CHUNK_BYTES, ua: "1" },
			{ offset: RELAY_CHUNK_BYTES, final: "0", len: RELAY_CHUNK_BYTES, ua: "1" },
			{ offset: RELAY_CHUNK_BYTES * 2, final: "1", len: totalSize - RELAY_CHUNK_BYTES * 2, ua: "1" },
		]);
		expect(received[0].bytes[0]).toBe(0x11);
		expect(received[1].bytes[0]).toBe(0x22);
		expect(received[2].bytes[received[2].bytes.byteLength - 1]).toBe(0x33);
	});

	it("older pre-Wave 2C bridge returning 404/405/413 or legacy 200 {ok:true} fails at chunk 0, sends zero subsequent chunks, never overwrites target, and triggers OPFS fallback", async () => {
		const payload = new Uint8Array(RELAY_CHUNK_BYTES + 1024);
		const cases: Array<{ label: string; respond: () => Response }> = [
			{ label: "404 Not Found", respond: () => new Response("not found", { status: 404 }) },
			{ label: "405 Method Not Allowed", respond: () => new Response("method not allowed", { status: 405 }) },
			{ label: "413 Payload Too Large", respond: () => new Response("too large", { status: 413 }) },
			{
				label: "200 { ok: true } without uploadId/offset",
				respond: () =>
					new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
			},
		];

		for (const testCase of cases) {
			const bridgeDisk = new Map<string, string>([
				["naia-settings/nva-files/old-bridge.nva", "existing-intact-content"],
			]);
			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = new URL(String(input));
				expect(url.pathname).toBe("/v1/fs/write-chunk");
				expect(url.searchParams.get("offset")).toBe("0");
				// Simulate older bridge: never touches bridgeDisk on /v1/fs/write-chunk
				return testCase.respond();
			});
			const fs = createLocalBridgeWebFs({
				baseUrl: () => "http://127.0.0.1:4190",
				getToken: () => "test-token",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			});
			await expect(
				fs.writeBytes("naia-settings/nva-files/old-bridge.nva", payload, {
					userInitiated: true,
				}),
			).rejects.toThrow("local_bridge_relay_file_too_large");
			expect(fetchImpl).toHaveBeenCalledTimes(1);
			expect(bridgeDisk.get("naia-settings/nva-files/old-bridge.nva")).toBe(
				"existing-intact-content",
			);
		}
	});

	it("intermediate chunk (offset > 0) errors throw local_bridge_fs_http_* or local_bridge_fs_chunk_ack_invalid without masking as relay_file_too_large", async () => {
		const payload = new Uint8Array(RELAY_CHUNK_BYTES * 2 + 1024);

		for (const status of [400, 413, 500]) {
			const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = new URL(String(input));
				const offset = Number(url.searchParams.get("offset"));
				const uploadId = url.searchParams.get("uploadId") ?? "";
				const body = init?.body as Uint8Array;
				if (offset === 0) {
					return new Response(
						JSON.stringify({ ok: true, uploadId, offset: body.byteLength }),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response("mid-upload failure", { status });
			});
			const fs = createLocalBridgeWebFs({
				baseUrl: () => "http://127.0.0.1:4190",
				getToken: () => "test-token",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			});
			await expect(
				fs.writeBytes("naia-settings/nva-files/mid-fail.nva", payload, {
					userInitiated: true,
				}),
			).rejects.toThrow(`local_bridge_fs_http_${status}`);
			expect(fetchImpl).toHaveBeenCalledTimes(2);
		}

		// Final chunk ack mismatch -> local_bridge_fs_chunk_ack_invalid
		const badFinalFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const offset = Number(url.searchParams.get("offset"));
			const uploadId = url.searchParams.get("uploadId") ?? "";
			const finalFlag = url.searchParams.get("final");
			const body = init?.body as Uint8Array;
			if (finalFlag === "0") {
				return new Response(
					JSON.stringify({ ok: true, uploadId, offset: offset + body.byteLength }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true, bytes: 123 }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
		const fsBadFinal = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:4190",
			getToken: () => "test-token",
			fetchImpl: badFinalFetch as unknown as typeof fetch,
		});
		await expect(
			fsBadFinal.writeBytes("naia-settings/nva-files/bad-ack.nva", payload, {
				userInitiated: true,
			}),
		).rejects.toThrow("local_bridge_fs_chunk_ack_invalid");
	});

	it("importWebSettingsAsset falls back to OPFS when real LocalBridgeWebFs hits 404 on /v1/fs/write-chunk (older bridge) even when options.fs === getWebFs()", async () => {
		const opfsWrites: string[] = [];
		const bridgeFetchCalls: string[] = [];
		const bridgeFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			bridgeFetchCalls.push(`${url.pathname}?${url.searchParams.toString()}`);
			if (url.pathname === "/v1/fs/exists") {
				return new Response(JSON.stringify({ ok: true, exists: false }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.pathname === "/v1/fs/mkdir") {
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.pathname === "/v1/fs/write-chunk") {
				return new Response("Not Found", { status: 404 });
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
		const bridgeFs = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:4190",
			getToken: () => "test-token",
			fetchImpl: bridgeFetch as unknown as typeof fetch,
		});
		const opfsFiles = new Map<string, Uint8Array>();
		const opfsDirs = new Set<string>();
		const ensureOpfsDirAncestors = (fullPath: string) => {
			const parts = fullPath.split("/").filter(Boolean);
			let acc = "";
			for (const p of parts) {
				acc = acc ? `${acc}/${p}` : p;
				opfsDirs.add(acc);
			}
		};
		const makeDirHandle = (prefix: string): FileSystemDirectoryHandle =>
			({
				kind: "directory",
				name: prefix.split("/").pop() ?? "",
				async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (opts?.create) {
						ensureOpfsDirAncestors(fullPath);
						return makeDirHandle(fullPath);
					}
					if (!opfsDirs.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					return makeDirHandle(fullPath);
				},
				async getFileHandle(name: string, opts?: { create?: boolean }) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (!opts?.create && !opfsFiles.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					return {
						kind: "file",
						name,
						async createWritable() {
							const chunks: Uint8Array[] = [];
							return {
								async write(data: BufferSource | Blob | string) {
									if (ArrayBuffer.isView(data)) {
										chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
									}
								},
								async close() {
									const merged = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
									let off = 0;
									for (const c of chunks) {
										merged.set(c, off);
										off += c.byteLength;
									}
									opfsFiles.set(fullPath, merged);
									opfsWrites.push(fullPath);
								},
								async abort() {},
							};
						},
					} as unknown as FileSystemFileHandle;
				},
				async *entries() {},
			}) as unknown as FileSystemDirectoryHandle;

		const origStorage = navigator.storage;
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: async () => makeDirHandle("") },
		});

		try {
			webFsMod.setLocalBridgeWebFs(bridgeFs);
			const saved = await importWebSettingsAsset(
				"vrm-files",
				makeMinimalVrmFile("handoff.vrm", RELAY_CHUNK_BYTES + 256),
				{ fs: webFsMod.getWebFs() },
			);
			expect(saved).toBe(`${WEB_SETTINGS_VRM_DIR}/handoff.vrm`);
			expect(
				bridgeFetchCalls.filter((c) => c.startsWith("/v1/fs/write-chunk")).length,
			).toBe(1);
			expect(opfsWrites).toContain(
				`${WEB_ADK_OPFS_DIR}/naia-settings/vrm-files/handoff.vrm`,
			);
		} finally {
			Object.defineProperty(navigator, "storage", {
				configurable: true,
				value: origStorage,
			});
		}
	});
});

describe("Wave 2B r1 fix: SettingsTab persona change guard", () => {
	it("returns false when saving unrelated settings (voice/theme/model) without persona edits", () => {
		const persisted = {
			agentName: "루나",
			userName: "대표님",
			honorific: "대표님",
			speechStyle: "polite" as const,
			persona: "차분한 비서",
			personaDisabled: false,
			ttsVoice: "old-voice",
			uiPreferences: {
				b2cUserPersona: "차분한 비서",
				b2cPersonaFields: {
					personality: "차분함",
					tone: "해요체",
					rules: "",
					greeting: "안녕하세요",
					direct: "",
				},
				b2cPersonaUpdatedAt: 1796600000000,
			},
		};
		const next = {
			...persisted,
			ttsVoice: "new-voice",
			uiPreferences: {
				...persisted.uiPreferences,
				b2cPersonaFields: {
					greeting: "안녕하세요",
					tone: "해요체",
					personality: "차분함",
				},
			},
		};
		expect(hasPersonaSettingsChanged(persisted, next)).toBe(false);
	});

	it("returns true when any persona field changes", () => {
		const base = {
			agentName: "루나",
			userName: "대표님",
			honorific: "대표님",
			speechStyle: "polite" as const,
			persona: "차분한 비서",
			personaDisabled: false,
			uiPreferences: {
				b2cUserPersona: "차분한 비서",
				b2cPersonaFields: { personality: "차분함" },
			},
		};
		expect(hasPersonaSettingsChanged(base, { ...base, agentName: "나이아" })).toBe(true);
		expect(hasPersonaSettingsChanged(base, { ...base, userName: "준" })).toBe(true);
		expect(hasPersonaSettingsChanged(base, { ...base, honorific: "님" })).toBe(true);
		expect(hasPersonaSettingsChanged(base, { ...base, speechStyle: "casual" })).toBe(true);
		expect(hasPersonaSettingsChanged(base, { ...base, persona: "활발한 비서" })).toBe(true);
		expect(hasPersonaSettingsChanged(base, { ...base, personaDisabled: true })).toBe(true);
		expect(
			hasPersonaSettingsChanged(base, {
				...base,
				uiPreferences: { ...base.uiPreferences, b2cUserPersona: "새 페르소나" },
			}),
		).toBe(true);
		expect(
			hasPersonaSettingsChanged(base, {
				...base,
				uiPreferences: {
					...base.uiPreferences,
					b2cPersonaFields: { personality: "활발함" },
				},
			}),
		).toBe(true);
	});
});

describe("Wave 2C: Custom browser voice store passes userInitiated: true", () => {
	it("passes { userInitiated: true } on ensureDir, writeBytes, and removeFile", async () => {
		const ensureDirCalls: Array<{ path: string; opts?: WebFsActionOptions }> = [];
		const writeCalls: Array<{ path: string; opts?: WebFsWriteOptions }> = [];
		const removeCalls: Array<{ path: string; opts?: WebFsActionOptions }> = [];

		const mockFs: WebFs = {
			readText: async () => null,
			readBytes: async () => null,
			ensureDir: async (p, opts) => {
				ensureDirCalls.push({ path: p, opts });
			},
			writeBytes: async (p, _data, opts) => {
				writeCalls.push({ path: p, opts });
			},
			exists: async () => false,
			listEntries: async () => [],
			listItems: async () => [],
			removeFile: async (p, opts) => {
				removeCalls.push({ path: p, opts });
			},
		};

		const file = new File([new Uint8Array([0x08, 0x07, 0x12, 0x04])], "my-voice.onnx");
		const meta = await uploadCustomBrowserVoiceModel(file, {
			fs: mockFs,
			inspectBytes: async () => ({
				ok: true,
				inputNames: ["tokens", "style", "speed"],
				outputNames: ["audio"],
				supportsEmotion: false,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
			}),
		});

		expect(ensureDirCalls.length).toBeGreaterThan(0);
		for (const c of ensureDirCalls) {
			expect(c.opts?.userInitiated).toBe(true);
		}
		expect(writeCalls.length).toBe(2);
		for (const c of writeCalls) {
			expect(c.opts?.userInitiated).toBe(true);
		}

		await deleteCustomBrowserVoiceModel(meta.id, {
			fs: mockFs,
			onInvalidateModel: () => {},
		});
		expect(removeCalls.length).toBe(3);
		for (const c of removeCalls) {
			expect(c.opts?.userInitiated).toBe(true);
		}
	});
});
