import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createVivariMountHost } from "../vivari-mount";
import {
	type WebFsDirectoryHandle,
	type WebFsFileHandle,
	createMemoryWebFs,
	createOpfsWebFs,
} from "../web-fs";

function sha256Hex(data: Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

function binarySample(): Uint8Array {
	const bytes = new Uint8Array(512);
	for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 37 + 11) & 0xff;
	bytes.set([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28], 0);
	return bytes;
}

function createMockOpfsRoot(): WebFsDirectoryHandle {
	const files = new Map<string, Uint8Array>();
	function dir(prefix: string): WebFsDirectoryHandle {
		return {
			async getDirectoryHandle(name) {
				return dir(`${prefix}${name}/`);
			},
			async getFileHandle(name, options) {
				const key = `${prefix}${name}`;
				if (!files.has(key) && !options?.create) {
					throw new DOMException("missing", "NotFoundError");
				}
				const handle: WebFsFileHandle = {
					async getFile() {
						const stored = files.get(key) ?? new Uint8Array();
						return {
							text: async () => new TextDecoder().decode(stored),
							arrayBuffer: async () =>
								stored.buffer.slice(
									stored.byteOffset,
									stored.byteOffset + stored.byteLength,
								) as ArrayBuffer,
						};
					},
					async createWritable() {
						return {
							async write(data) {
								if (typeof data === "string") {
									files.set(key, new TextEncoder().encode(data));
								} else {
									files.set(key, new Uint8Array(await data.arrayBuffer()));
								}
							},
							async close() {},
						};
					},
				};
				return handle;
			},
			async removeEntry() {},
		};
	}
	return dir("");
}

describe("vivari mount binary-safe read", () => {
	it("returns the exact bytes the guest wrote (memory fs)", async () => {
		const host = createVivariMountHost({ fs: createMemoryWebFs() });
		const source = binarySample();
		await host.write("/workspace/docs/sample.bin", source);
		const back = await host.readBytes("/workspace/docs/sample.bin");
		expect(back).not.toBeNull();
		expect(sha256Hex(back ?? new Uint8Array())).toBe(sha256Hex(source));
		expect(await host.readBytes("/workspace/docs/none.bin")).toBeNull();
	});

	it("returns the exact bytes through the OPFS file system (mock handles)", async () => {
		const root = createMockOpfsRoot();
		const fs = createOpfsWebFs(async () => root);
		const host = createVivariMountHost({ fs });
		const source = binarySample();
		await host.write("/workspace/vibe/app/sample.bin", source);
		const back = await host.readBytes("/workspace/vibe/app/sample.bin");
		expect(sha256Hex(back ?? new Uint8Array())).toBe(sha256Hex(source));
		const text = await host.read("/workspace/vibe/app/sample.bin");
		expect(sha256Hex(new TextEncoder().encode(text ?? ""))).not.toBe(
			sha256Hex(source),
		);
	});

	it("denies byte reads outside the mounted workspace", async () => {
		const host = createVivariMountHost({ fs: createMemoryWebFs() });
		await expect(host.readBytes("/ax/secret.bin")).rejects.toThrow(
			/vivari_mount_denied/,
		);
		await expect(host.readBytes("/workspace/docs/../x")).rejects.toThrow(
			/vivari_mount_denied/,
		);
	});
});
