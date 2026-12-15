import { afterEach, describe, expect, it } from "vitest";
import { getWebFs, isLocalBridgeWebFsActive, setLocalBridgeWebFs } from "../web-fs";
import { createLocalBridgeWebFs } from "../local-bridge-fs";
import { getWebWorkspaceFile } from "../web-workspace-files";
import { WEB_ADK_PATH } from "../web-adk-path";

afterEach(() => setLocalBridgeWebFs(null));

describe("local bridge workspace filesystem", () => {
  it("selects the bridge filesystem without OPFS and requests the workspace root path directly", async () => {
    const seen: string[] = [];
    const fetchImpl = async (input: RequestInfo | URL) => {
      seen.push(String(input));
      expect(String(input)).toContain("/v1/fs/list?path=");
      expect(String(input)).not.toContain("naia-adk");
      return new Response(JSON.stringify({ entries: ["docs"], items: [{ name: "docs", kind: "directory" }] }), { status: 200 });
    };
    const fs = createLocalBridgeWebFs({ baseUrl: () => "http://bridge", getToken: () => "token", fetchImpl: fetchImpl as typeof fetch });
    setLocalBridgeWebFs(fs);
    expect(isLocalBridgeWebFsActive()).toBe(true);
    expect(getWebFs()).toBe(fs);
    // Empty root path queries `/v1/fs/list?path=` (no `workspace` mapping).
    await expect(fs.listEntries?.("")).resolves.toEqual(["docs"]);
    await expect(fs.listItems?.("")).resolves.toEqual([{ name: "docs", kind: "directory" }]);
    expect(seen.every((url) => new URL(url).searchParams.get("path") === "")).toBe(true);
  });

  it("reads PC workspace files without OPFS prefixes", async () => {
    const fetchImpl = async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("/v1/fs/read?path=");
      expect(String(input)).not.toContain("naia-adk");
      return new Response(JSON.stringify({ found: true, dataBase64: btoa("bridge file") }), { status: 200 });
    };
    const fs = createLocalBridgeWebFs({ baseUrl: () => "http://bridge", getToken: () => "token", fetchImpl: fetchImpl as typeof fetch });
    setLocalBridgeWebFs(fs);
    await expect(getWebWorkspaceFile(`${WEB_ADK_PATH}/work/docs/readme.md`)).resolves.toMatchObject({ name: "readme.md" });
    // PC workspace contract: any safe root-relative path is readable.
    await expect(getWebWorkspaceFile(`${WEB_ADK_PATH}/docs/readme.md`)).resolves.toMatchObject({ name: "readme.md" });
    await expect(getWebWorkspaceFile(`${WEB_ADK_PATH}/README.md`)).resolves.toMatchObject({ name: "README.md" });
    await expect(getWebWorkspaceFile(`${WEB_ADK_PATH}/../escape.md`)).rejects.toThrow("web_workspace_invalid_path");
    await expect(getWebWorkspaceFile("/etc/passwd")).rejects.toThrow("web_workspace_invalid_path");
  });
});
