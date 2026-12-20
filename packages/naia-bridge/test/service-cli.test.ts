import { afterEach, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const entry = fileURLToPath(new URL("../bin/naia-bridge.mjs", import.meta.url));
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
it("prints service plans and status without creating state", async () => {
 const dir = await mkdtemp(path.join(os.tmpdir(), "service-cli-")); dirs.push(dir);
 const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: path.join(dir, "xdg"), APPDATA: dir };
 const cli = (...args: string[]) => run(process.execPath, [entry, ...args], { env });
 const result = JSON.parse((await cli("service", "install", "--print", "--enable", "--start", "--state-dir", dir, "--config", path.join(dir, "config.json"), "--json")).stdout);
 expect(result.printed).toBe(true); for (const item of ["--service-mode", "--no-interactive", "--config", "NAIA_BRIDGE_SERVICE_MODE"]) expect(result.definitionContent).toContain(item);
 expect(await readdir(dir)).toEqual([]);
 const dev = JSON.parse((await cli("service", "install", "--print", "--dev", "--state-dir", dir, "--json")).stdout); expect(JSON.stringify(dev)).toMatch(/naia-bridge-dev|land\.naia\.bridge\.dev|NaiaBridgeDev/);
 const status = JSON.parse((await cli("service", "status", "--json", "--state-dir", dir)).stdout); expect(status).toMatchObject({ installed: false, running: false, currentVersion: expect.any(String) });
 for (const args of [["service"], ["service", "bogus"]]) await expect(cli(...args)).rejects.toThrow(/Usage/);
 expect((await cli("service", "--help")).stdout).toContain("service");
});
