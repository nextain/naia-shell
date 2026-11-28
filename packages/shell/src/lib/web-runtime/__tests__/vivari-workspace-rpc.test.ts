import { describe, expect, it, vi } from "vitest";
import {
	createVivariWorkspaceDispatcher,
	createVivariWorkspaceHandler,
} from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

const authorizeWrite = async () => true;

describe("Vivari workspace requests", () => {
	it("writes exact bytes to the shell and reads shell edits without a guest copy", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		const path = "/workspace/docs/수업/sample.bin";
		const hostPath = "naia-adk/work/docs/수업/sample.bin";
		const original = Uint8Array.of(0, 255, 128, 195, 40);
		await expect(
			handle({ operation: "write", path, base64: "AP+Awyg=" }),
		).resolves.toEqual({ bytes: 5 });
		expect(await fs.readBytes?.(hostPath)).toEqual(original);
		await fs.writeBytes(hostPath, Uint8Array.of(255, 0, 255));
		await expect(handle({ operation: "read", path })).resolves.toEqual({
			base64: "/wD/",
		});
		await expect(
			handle({ operation: "list", path: "/workspace/docs/수업" }),
		).resolves.toEqual({ entries: ["sample.bin"] });
	});

	it("reads and writes text and distinguishes empty from missing files", async () => {
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
		});
		const path = "/workspace/vibe/예시.html";
		await expect(handle({ operation: "read", path })).resolves.toEqual({
			base64: null,
		});
		await expect(
			handle({ operation: "write", path, text: "한글" }),
		).resolves.toEqual({ bytes: 6 });
		await expect(
			handle({ operation: "read", path, encoding: "utf8" }),
		).resolves.toEqual({ text: "한글" });
		await handle({ operation: "write", path, text: "" });
		await expect(handle({ operation: "read", path })).resolves.toEqual({
			base64: "",
		});
	});

	it("rejects out-of-scope and malformed operations without touching files", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		for (const path of [
			"/ax/schedule.json",
			"/workspace/docs/../vibe/a.md",
			"/workspace/docs//a.md",
			"/workspace/docs/.internal/a.md",
			"/workspace/docs/a\nb",
			"/workspace/docs/a\\b.md",
			"/workspace/docs",
		]) {
			await expect(
				handle({ operation: "write", path, text: "x" }),
			).rejects.toThrow(/vivari_mount_denied/);
		}
		const path = "/workspace/docs/a.md";
		for (const request of [
			null,
			{ operation: "delete", path },
			{ operation: "read", path, encoding: "latin1" },
			{ operation: "write", path, text: "x", base64: "eA==" },
			{ operation: "write", path, base64: "not base64!" },
		]) {
			await expect(handle(request)).rejects.toThrow(
				"vivari_workspace_invalid_request",
			);
		}
		expect(fs.snapshot()).toEqual({});
	});

	it("limits writes by decoded bytes and leaves an existing file intact", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		const path = "/workspace/docs/a.md";
		const content = "한".repeat(174_763);
		await handle({ operation: "write", path, text: "existing" });
		for (const payload of [
			{ text: content },
			{ base64: Buffer.alloc(512 * 1024 + 1).toString("base64") },
		]) {
			await expect(
				handle({ operation: "write", path, ...payload }),
			).rejects.toThrow("vivari_workspace_file_too_large");
		}
		await expect(fs.readText("naia-adk/work/docs/a.md")).resolves.toBe(
			"existing",
		);
	});

	it("locks before writing and announces a completed OPFS change", async () => {
		const fs = createMemoryWebFs();
		const path = "/workspace/docs/a.md";
		const hostPath = "naia-adk/work/docs/a.md";
		const notify = vi.fn(async () => fs.readText(hostPath));
		const withLock = vi.fn(async <T>(name: string, job: () => Promise<T>) => {
			expect(name).toBe("naia-ax-opfs-write");
			await expect(fs.readText(hostPath)).resolves.toBeNull();
			return job();
		});
		const handle = createVivariWorkspaceHandler({
			fs,
			withLock,
			notify,
			authorizeWrite,
		});
		await handle({ operation: "write", path, text: "saved" });
		expect(withLock).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledExactlyOnceWith({
			scope: "work/docs",
			path: "work/docs/a.md",
		});
		await expect(notify.mock.results[0]?.value).resolves.toBe("saved");
	});
});

describe("Vivari workspace stdout dispatch", () => {
	it("correlates workspace replies without consuming Codex results or events", async () => {
		const fs = createMemoryWebFs();
		const authorizeWrite = vi.fn(async () => true);
		const dispatch = createVivariWorkspaceDispatcher({ fs, authorizeWrite });
		const path = "/workspace/docs/a.md";
		const request = { operation: "write", path, text: "saved" };
		await expect(
			dispatch({ method: "turn/completed" }),
		).resolves.toBeUndefined();
		await expect(
			dispatch({
				id: 1,
				method: "guest/workspace",
				params: { id: "workspace-1", request },
			}),
		).resolves.toBeUndefined();
		await expect(
			dispatch({
				method: "guest/workspace",
				params: { id: "workspace-1", request },
			}),
		).resolves.toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", result: { bytes: 5 } },
		});
		expect(authorizeWrite).toHaveBeenCalledExactlyOnceWith(
			{ scope: "work/docs", path: "work/docs/a.md" },
			{ content: "saved" },
		);
		expect(await fs.readText("naia-adk/work/docs/a.md")).toBe("saved");
	});

	it("keeps the file unchanged when the host does not approve a write", async () => {
		const fs = createMemoryWebFs();
		const path = "/workspace/docs/a.md";
		const dispatch = createVivariWorkspaceDispatcher({ fs });
		await expect(
			dispatch({
				method: "guest/workspace",
				params: {
					id: "workspace-1",
					request: { operation: "write", path, text: "x" },
				},
			}),
		).resolves.toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});
		expect(fs.snapshot()).toEqual({});
	});

	it("drops an approved write if its guest closes while it waits for the shared lock", async () => {
		const fs = createMemoryWebFs();
		const controller = new AbortController();
		const dispatch = createVivariWorkspaceDispatcher({
			fs,
			signal: controller.signal,
			authorizeWrite: async () => true,
			withLock: async (_name, job) => {
				controller.abort();
				return job();
			},
		});
		await expect(
			dispatch({
				method: "guest/workspace",
				params: {
					id: "workspace-1",
					request: {
						operation: "write",
						path: "/workspace/docs/a.md",
						text: "x",
					},
				},
			}),
		).resolves.toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});
		expect(fs.snapshot()).toEqual({});
	});
});
