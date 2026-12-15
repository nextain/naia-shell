// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { routeCommand } from "../router";
import { createLocalBridgeWebFs } from "../local-bridge-fs";
import { getWebWorkspaceFile } from "../web-workspace-files";
import { writeWebAdkFile } from "../web-adk-edit";
import * as webFsModule from "../web-fs";
import * as bridgeFsModule from "../local-bridge-fs";
import { WEB_ADK_PATH } from "../web-adk-path";

const webFsAny = webFsModule as unknown as {
	setLocalBridgeWebFs: typeof webFsModule.setLocalBridgeWebFs;
	subscribeLocalBridgeWebFs?: (
		listener: (fs: unknown) => void,
	) => () => void;
};
const bridgeFsAny = bridgeFsModule as unknown as {
	normalizeBridgeWorkspaceRel?: (raw: unknown) => string | null;
};

function makeBridge(fetchImpl: (input: RequestInfo | URL) => Promise<Response>) {
	return createLocalBridgeWebFs({
		baseUrl: () => "http://bridge",
		getToken: () => "token",
		fetchImpl: fetchImpl as typeof fetch,
	});
}

afterEach(() => {
	webFsModule.setLocalBridgeWebFs(null);
	vi.restoreAllMocks();
});

describe("BLOCKER #1: bridge root listing queries empty path", () => {
	it("queries /v1/fs/list?path= (empty) for the workspace root", async () => {
		const paths: Array<string | null> = [];
		const fs = makeBridge(async (input) => {
			const url = new URL(String(input));
			paths.push(url.searchParams.get("path"));
			return new Response(
				JSON.stringify({
					entries: ["README.md"],
					items: [{ name: "README.md", kind: "file" }],
				}),
				{ status: 200 },
			);
		});
		webFsAny.setLocalBridgeWebFs(fs);
		await expect(fs.listEntries?.("")).resolves.toEqual(["README.md"]);
		await expect(fs.listItems?.("")).resolves.toEqual([
			{ name: "README.md", kind: "file" },
		]);
		expect(paths).toEqual(["", ""]);
	});

	it("resolves opfs://naia-adk root aliases to the workspace root", async () => {
		const paths: Array<string | null> = [];
		const fs = makeBridge(async (input) => {
			const url = new URL(String(input));
			paths.push(url.searchParams.get("path"));
			return new Response(
				JSON.stringify({
					entries: ["docs"],
					items: [{ name: "docs", kind: "directory" }],
				}),
				{ status: 200 },
			);
		});
		webFsAny.setLocalBridgeWebFs(fs);
		await expect(fs.listItems?.("opfs://naia-adk")).resolves.toEqual([
			{ name: "docs", kind: "directory" },
		]);
		expect(paths).toEqual([""]);
	});

	it("router workspace_list_dirs lists the bridge root without workspace/ prefix", async () => {
		const paths: Array<string | null> = [];
		const fs = makeBridge(async (input) => {
			const url = new URL(String(input));
			if (url.pathname === "/v1/fs/list") {
				paths.push(url.searchParams.get("path"));
				return new Response(
					JSON.stringify({
						entries: ["README.md", "docs"],
						items: [
							{ name: "README.md", kind: "file" },
							{ name: "docs", kind: "directory" },
						],
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({ found: false }), { status: 200 });
		});
		webFsAny.setLocalBridgeWebFs(fs);
		const entries = (await routeCommand("workspace_list_dirs", {
			parent: "opfs://naia-adk",
		})) as Array<{ name: string; path: string; is_dir: boolean }>;
		expect(paths).toEqual([""]);
		expect(entries).toEqual([
			{ name: "docs", path: `${WEB_ADK_PATH}/docs`, is_dir: true },
			{ name: "README.md", path: `${WEB_ADK_PATH}/README.md`, is_dir: false },
		]);
	});
});

describe("BLOCKER #2: bridge read/write across the PC workspace root", () => {
	function pcBridge() {
		return makeBridge(async (input) => {
			const url = new URL(String(input));
			if (url.pathname === "/v1/fs/read") {
				const rel = url.searchParams.get("path") ?? "";
				if (rel === "README.md" || rel === "docs/note.md" || rel === "src/foo.ts") {
					return new Response(
						JSON.stringify({ found: true, dataBase64: btoa(`body:${rel}`) }),
						{ status: 200 },
					);
				}
				return new Response(JSON.stringify({ found: false }), { status: 200 });
			}
			if (url.pathname === "/v1/fs/write") {
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response(JSON.stringify({ found: false }), { status: 200 });
		});
	}

	it("reads PC workspace files outside work/ and projects/", async () => {
		webFsAny.setLocalBridgeWebFs(pcBridge());
		await expect(
			getWebWorkspaceFile(`${WEB_ADK_PATH}/README.md`),
		).resolves.toMatchObject({ name: "README.md" });
		await expect(
			getWebWorkspaceFile(`${WEB_ADK_PATH}/docs/note.md`),
		).resolves.toMatchObject({ name: "note.md" });
		await expect(
			getWebWorkspaceFile(`${WEB_ADK_PATH}/src/foo.ts`),
		).resolves.toMatchObject({ name: "foo.ts" });
	});

	it("writes PC workspace files outside work/ and projects/", async () => {
		const written: string[] = [];
		const fs = makeBridge(async (input, init) => {
			const url = new URL(String(input));
			if (url.pathname === "/v1/fs/write") {
				const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string };
				written.push(body.path ?? "");
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response(JSON.stringify({ found: false }), { status: 200 });
		});
		webFsAny.setLocalBridgeWebFs(fs);
		await expect(
			writeWebAdkFile(`${WEB_ADK_PATH}/docs/note.md`, "hello", fs),
		).resolves.toBeUndefined();
		await expect(
			writeWebAdkFile(`${WEB_ADK_PATH}/README.md`, "hi", fs),
		).resolves.toBeUndefined();
		expect(written).toEqual(["docs/note.md", "README.md"]);
	});

	it("still blocks traversal, absolute paths, control chars, and NUL", async () => {
		webFsAny.setLocalBridgeWebFs(pcBridge());
		await expect(
			getWebWorkspaceFile(`${WEB_ADK_PATH}/../secret`),
		).rejects.toThrow("web_workspace_invalid_path");
		await expect(getWebWorkspaceFile("/etc/passwd")).rejects.toThrow(
			"web_workspace_invalid_path",
		);
		await expect(
			writeWebAdkFile(`${WEB_ADK_PATH}/../secret`, "x"),
		).rejects.toThrow("web_workspace_write_not_allowed");
		const normalize = bridgeFsAny.normalizeBridgeWorkspaceRel;
		expect(typeof normalize).toBe("function");
		expect(normalize?.("../escape.md")).toBeNull();
		expect(normalize?.("/etc/passwd")).toBeNull();
		expect(normalize?.("")).toBeNull();
		expect(normalize?.("a\0b")).toBeNull();
		expect(normalize?.("docs/note.md")).toBe("docs/note.md");
		expect(normalize?.("README.md")).toBe("README.md");
		expect(normalize?.("opfs://naia-adk/docs/note.md")).toBe("docs/note.md");
	});
});

describe("BLOCKER #3: bridge connect/disconnect notification", () => {
	it("notifies subscribers on setLocalBridgeWebFs connect and disconnect", async () => {
		expect(typeof webFsAny.subscribeLocalBridgeWebFs).toBe("function");
		const seen: unknown[] = [];
		const subscribe = webFsAny.subscribeLocalBridgeWebFs as (
			listener: (fs: unknown) => void,
		) => () => void;
		const unsubscribe = subscribe((fs) => {
			seen.push(fs);
		});
		try {
			const fs = makeBridge(async () => {
				return new Response(JSON.stringify({ entries: [] }), { status: 200 });
			});
			webFsModule.setLocalBridgeWebFs(fs);
			webFsModule.setLocalBridgeWebFs(null);
			expect(seen).toEqual([fs, null]);
		} finally {
			unsubscribe();
		}
		const seenAfter: unknown[] = [];
		const unsubscribe2 = subscribe((fs) => {
			seenAfter.push(fs);
		});
		unsubscribe2();
		webFsModule.setLocalBridgeWebFs(
			makeBridge(async () => {
				return new Response(JSON.stringify({ entries: [] }), { status: 200 });
			}),
		);
		webFsModule.setLocalBridgeWebFs(null);
		expect(seenAfter).toEqual([]);
	});
});
