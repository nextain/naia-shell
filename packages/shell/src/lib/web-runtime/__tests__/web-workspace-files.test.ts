import { afterEach, describe, expect, it, vi } from "vitest";
import * as webFs from "../web-fs";
import {
	getWebWorkspaceFile,
	importWebWorkspaceFile,
} from "../web-workspace-files";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("browser workspace file access", () => {
	it("reads only an ADK file through its directory handles", async () => {
		const file = new File(["hello"], "test.txt");
		const nested = {
			getFileHandle: vi.fn().mockResolvedValue({ getFile: async () => file }),
		};
		const adk = { getDirectoryHandle: vi.fn().mockResolvedValue(nested) };
		const root = { getDirectoryHandle: vi.fn().mockResolvedValue(adk) };
		vi.stubGlobal("navigator", { storage: { getDirectory: async () => root } });
		const loaded = await getWebWorkspaceFile("opfs://naia-adk/docs/test.txt");
		expect(loaded.name).toBe("test.txt");
		expect(await loaded.text()).toBe("hello");
		expect(root.getDirectoryHandle).toHaveBeenCalledWith("naia-adk", {
			create: false,
		});
		expect(adk.getDirectoryHandle).toHaveBeenCalledWith("docs", {
			create: false,
		});
	});

	it.each([
		"/etc/passwd",
		"opfs://naia-adk/../secret",
		"opfs://naia-adk/a//b",
		"opfs://naia-adk/a\\b",
	])("rejects escaping paths: %s", async (path) => {
		await expect(getWebWorkspaceFile(path)).rejects.toThrow(
			"web_workspace_invalid_path",
		);
	});

	it("evaluates chooseDestination inside the cross-tab import lock and preserves existing bytes", async () => {
		const files = new Map<string, Uint8Array>();
		const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xaa]);
		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xbb, 0xcc]);
		files.set("luna__v1.nva", new Uint8Array(bytesA));
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async (p, data) => {
				files.set(
					p.split("/").pop()!,
					typeof data === "string"
						? new TextEncoder().encode(data)
						: new Uint8Array(data),
				);
			},
			exists: async (p) => files.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () =>
				[...files.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		const lockNames: string[] = [];
		let lockChain = Promise.resolve();
		vi.stubGlobal("navigator", {
			locks: {
				request: async (name: string, fn: () => Promise<unknown>) => {
					lockNames.push(name);
					const next = lockChain.then(fn, fn);
					lockChain = next.then(
						() => undefined,
						() => undefined,
					);
					return next;
				},
			},
		});

		const saved = await importWebWorkspaceFile(
			{ path: "opfs://naia-adk/naia-settings/nva-files" },
			new File([bytesB], "luna__v1.nva", {
				type: "application/octet-stream",
			}),
			{
				replace: true,
				chooseDestination: async (exists) => {
					if (!(await exists("luna__v1.nva"))) return "luna__v1.nva";
					return "luna__v1___alt.nva";
				},
			},
		);

		expect(lockNames).toEqual(["naia-web-workspace-file-import"]);
		expect(saved).toBe(
			"opfs://naia-adk/naia-settings/nva-files/luna__v1___alt.nva",
		);
		expect(files.get("luna__v1.nva")).toEqual(bytesA);
		expect(files.get("luna__v1___alt.nva")).toEqual(bytesB);
	});

	it("rejects traversal or wrong-extension destinations returned by chooseDestination", async () => {
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: vi.fn(),
			exists: async () => false,
			ensureDir: async () => {},
			listItems: async () => [],
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		await expect(
			importWebWorkspaceFile(
				{ path: "opfs://naia-adk/naia-settings/nva-files" },
				new File([new Uint8Array([1])], "ok.nva"),
				{ chooseDestination: async () => "../escape.nva" },
			),
		).rejects.toThrow("Invalid workspace import destination");
		await expect(
			importWebWorkspaceFile(
				{ path: "opfs://naia-adk/naia-settings/nva-files" },
				new File([new Uint8Array([1])], "ok.nva"),
				{ chooseDestination: async () => "bad.txt" },
			),
		).rejects.toThrow("Invalid workspace import destination");
		expect(mockFs.writeBytes).not.toHaveBeenCalled();
	});
});
