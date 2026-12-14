import { describe, expect, it } from "vitest";
import { isLocalBridgeWebFsActive } from "../web-fs";
import { setLocalBridgeWebFs, getWebFs } from "../web-fs";
import { createLocalBridgeWebFs } from "../local-bridge-fs";

describe("local bridge workspace filesystem", () => {
  it("selects the bridge filesystem without OPFS and requests the workspace root path directly", async () => {
    const fetchImpl = async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("/v1/fs/list?path=");
      expect(String(input)).not.toContain("naia-adk");
      return new Response(JSON.stringify({ entries: ["docs"], items: [{ name: "docs", kind: "directory" }] }), { status: 200 });
    };
    const fs = createLocalBridgeWebFs({ baseUrl: () => "http://bridge", getToken: () => "token", fetchImpl: fetchImpl as typeof fetch });
    setLocalBridgeWebFs(fs);
    expect(isLocalBridgeWebFsActive()).toBe(true);
    expect(getWebFs()).toBe(fs);
    await expect(fs.listEntries?.("")).rejects.toThrow();
  });
});
