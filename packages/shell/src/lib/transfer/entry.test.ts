// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { downloadWebTransfer, loadTransfer } from "./entry";
import {
	createMemoryWebFs,
	setWebFsForTests,
} from "../web-runtime/web-fs";

describe("UT-TRANSFER-10 browser export adapter", () => {
	afterEach(() => {
		setWebFsForTests(null);
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	function seedMemory(entries: Record<string, Uint8Array | string>) {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		return (async () => {
			for (const [path, data] of Object.entries(entries)) {
				await fs.writeBytes(
					path,
					typeof data === "string" ? new TextEncoder().encode(data) : data,
				);
			}
		})();
	}

	function stubDownload() {
		const seen: Blob[] = [];
		const BrowserURL = URL;
		class TestURL extends BrowserURL {
			static createObjectURL = vi.fn().mockImplementation((blob: Blob) => {
				seen.push(blob);
				return "blob:transfer";
			});
			static revokeObjectURL = vi.fn();
		}
		vi.stubGlobal("URL", TestURL);
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		return { seen, TestURL, click };
	}

	it("UT-TRANSFER-13 exports bounded reads as an in-memory Blob ZIP", async () => {
		vi.useFakeTimers();
		await seedMemory({
			"naia-adk/docs/large.txt": new Uint8Array(150_000),
			"naia-adk/docs/service-secret.txt": new Uint8Array(8),
			"naia-adk/conversations/u-current/chat.jsonl": new Uint8Array(8),
			"naia-adk/conversations/u-other/private.jsonl": new Uint8Array(8),
			"naia-adk/naia-settings/config.json": new Uint8Array(4),
		});
		const { seen, TestURL, click } = stubDownload();
		const seenPaths: string[] = [];
		const chunks: number[] = [];
		const transfer = {
			createArchive: async (
				source: { list: () => Promise<string[]>; read: (path: string) => AsyncIterable<Uint8Array> },
				output: { write: (chunk: Uint8Array) => Promise<void> },
			) => {
				seenPaths.push(...await source.list());
				for (const path of seenPaths) {
					for await (const chunk of source.read(path)) chunks.push(chunk.length);
				}
				await output.write(new Uint8Array([1, 2]));
			},
		};
		await downloadWebTransfer(transfer as never, "naia-adk/conversations/u-current");
		expect(seenPaths.sort()).toEqual(["conversations/chat.jsonl", "docs/large.txt", "naia-settings/config.json"]);
		expect(Math.max(...chunks)).toBeLessThanOrEqual(64 * 1024);
		expect(chunks.filter((n) => n > 1000)).toEqual([65536, 65536, 18928]);
		expect(click).toHaveBeenCalledOnce();
		expect(seen).toHaveLength(1);
		expect(seen[0]).toBeInstanceOf(Blob);
		expect(seen[0].type).toBe("application/zip");
		await vi.advanceTimersByTimeAsync(59_999);
		expect(TestURL.revokeObjectURL).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(TestURL.revokeObjectURL).toHaveBeenCalledWith("blob:transfer");
	});

	it("produces a ZIP from workspace files with settings sanitized", async () => {
		await seedMemory({
			"naia-adk/naia-settings/config.json": JSON.stringify({ theme: "dark", serviceToken: "should-not-export" }),
		});
		const { seen, click } = stubDownload();
		await downloadWebTransfer(await loadTransfer(), "naia-adk/conversations");
		expect(click).toHaveBeenCalledOnce();
		expect(seen).toHaveLength(1);
		const bytes = new Uint8Array(await seen[0].arrayBuffer());
		const zip = unzipSync(bytes);
		expect(JSON.parse(strFromU8(zip["files/naia-settings/config.json"]))).toEqual({ theme: "dark" });
		expect(JSON.parse(strFromU8(zip["manifest.json"])).fileCount).toBe(1);
	});

	it("creates no object URL when archive creation fails", async () => {
		await seedMemory({});
		const { TestURL } = stubDownload();
		const createArchive = vi.fn().mockRejectedValue(new Error("failure"));
		await expect(downloadWebTransfer({ createArchive } as never, "naia-adk/conversations")).rejects.toThrow("failure");
		expect(TestURL.createObjectURL).not.toHaveBeenCalled();
		expect(TestURL.revokeObjectURL).not.toHaveBeenCalled();
	});

	it("UT-TRANSFER-13 revokes the URL immediately if download fails", async () => {
		await seedMemory({});
		const { TestURL } = stubDownload();
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
			throw new Error("click failed");
		});
		await expect(
			downloadWebTransfer({ createArchive: vi.fn() } as never, "conversations"),
		).rejects.toThrow("click failed");
		expect(TestURL.revokeObjectURL).toHaveBeenCalledWith("blob:transfer");
	});
});
