import { describe, expect, it } from "vitest";
import { createVivariMountHost } from "../vivari-mount";
import { createMemoryWebFs } from "../web-fs";

const DENIED_PATHS = [
	"/ax/secret.bin",
	"/workspace/docs/../x",
	"/workspace/docs//x",
	"/workspace\\docs/x",
	"/workspace/docs/a\0b",
	"workspace/docs/x",
	"/workspace/docs",
	"/workspace/other/x",
	"/workspace/docs/./x",
];

describe("vivari mount student document path (stage evidence, memory fs)", () => {
	it("round-trips nested, spaced and unicode names and lists them sorted", async () => {
		const fs = createMemoryWebFs();
		const host = createVivariMountHost({ fs });
		const bytes = new TextEncoder().encode("비식별 샘플");
		await host.write("/workspace/docs/sub/dir/nested 한글.txt", bytes);
		await host.write("/workspace/docs/b.md", "text");
		await host.write("/workspace/docs/a.md", "text");
		expect(
			await host.readBytes("/workspace/docs/sub/dir/nested 한글.txt"),
		).toEqual(bytes);
		expect(await host.list("/workspace/docs")).toEqual(["a.md", "b.md", "sub"]);
		expect(await host.list("/workspace/docs/")).toEqual([
			"a.md",
			"b.md",
			"sub",
		]);
		expect(await host.list("/workspace/vibe")).toEqual([]);
	});

	it("shows a shell-side edit to a fresh guest host", async () => {
		const fs = createMemoryWebFs();
		await createVivariMountHost({ fs }).write("/workspace/docs/n.md", "v1");
		await fs.writeBytes(
			"naia-adk/work/docs/n.md",
			new TextEncoder().encode("v2"),
		);
		const next = createVivariMountHost({ fs });
		expect(await next.read("/workspace/docs/n.md")).toBe("v2");
		expect(
			new TextDecoder().decode(
				(await next.readBytes("/workspace/docs/n.md")) ?? new Uint8Array(),
			),
		).toBe("v2");
	});

	it("denies unsafe paths for read, readBytes and write without creating files", async () => {
		const fs = createMemoryWebFs();
		const host = createVivariMountHost({ fs });
		for (const path of DENIED_PATHS) {
			await expect(host.read(path)).rejects.toThrow(/vivari_mount_denied/);
			await expect(host.readBytes(path)).rejects.toThrow(/vivari_mount_denied/);
			await expect(host.write(path, "x")).rejects.toThrow(
				/vivari_mount_denied/,
			);
		}
		expect(fs.snapshot()).toEqual({});
	});

	it("returns null for a missing file or directory", async () => {
		const host = createVivariMountHost({ fs: createMemoryWebFs() });
		expect(await host.readBytes("/workspace/docs/none.bin")).toBeNull();
		expect(await host.readBytes("/workspace/docs/nodir/none.bin")).toBeNull();
		expect(await host.read("/workspace/docs/none.bin")).toBeNull();
	});
});
