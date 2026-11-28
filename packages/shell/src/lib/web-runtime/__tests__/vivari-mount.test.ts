import { describe, expect, it } from "vitest";
import { createMemoryWebFs } from "../web-fs";
import {
	VIVARI_MOUNTS,
	createVivariMountHost,
	resolveVivariMountPath,
} from "../vivari-mount";

describe("vivari mount contract", () => {
	it("exposes only work/docs and work/vibe", () => {
		expect(VIVARI_MOUNTS.map((mount) => mount.guest).sort()).toEqual([
			"/workspace/docs",
			"/workspace/vibe",
		]);
	});

	it("maps guest paths onto the shared naia-adk OPFS tree", () => {
		expect(resolveVivariMountPath("/workspace/docs/a.md")).toBe(
			"naia-adk/work/docs/a.md",
		);
		expect(resolveVivariMountPath("/workspace/vibe/app/index.html")).toBe(
			"naia-adk/work/vibe/app/index.html",
		);
	});

	it.each([
		"/workspace",
		"/workspace/other/a.md",
		"/workspace/docs/../vibe/a.md",
		"/workspace/docs/../../ax/x",
		"/workspace/docs//a.md",
		"/workspace/docs/./a.md",
		"/workspace/docsx/a.md",
		"/ax/config.json",
		"/etc/passwd",
		"work/docs/a.md",
		"/workspace/docs/a\\b.md",
		"/workspace/docs/a\0b.md",
		"/workspace/docs",
	])("denies %j", (path) => {
		expect(() => resolveVivariMountPath(path)).toThrow(/vivari_mount_denied/);
	});

	it("reads, writes and lists through the host contract only", async () => {
		const fs = createMemoryWebFs();
		const host = createVivariMountHost({ fs });
		await host.write("/workspace/docs/a.md", "hello");
		expect(await fs.readText("naia-adk/work/docs/a.md")).toBe("hello");
		expect(await host.read("/workspace/docs/a.md")).toBe("hello");
		expect(await host.list("/workspace/docs/")).toEqual(["a.md"]);
		await fs.writeBytes("naia-adk/work/vibe/b.txt", "shell side");
		expect(await host.read("/workspace/vibe/b.txt")).toBe("shell side");
		expect(await host.read("/workspace/vibe/missing.txt")).toBeNull();
	});

	it("never touches the filesystem for a denied path", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/ax/secret.json", "secret");
		const host = createVivariMountHost({ fs });
		await expect(host.read("/ax/secret.json")).rejects.toThrow(
			/vivari_mount_denied/,
		);
		await expect(host.write("/workspace/other/x", "x")).rejects.toThrow(
			/vivari_mount_denied/,
		);
		expect(await fs.exists("naia-adk/workspace")).toBe(false);
	});
});
