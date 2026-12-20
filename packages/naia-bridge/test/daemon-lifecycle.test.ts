import { it, expect } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getProcessStartMarker } from "../src/daemon.js";

const entry = fileURLToPath(new URL("../bin/naia-bridge.mjs", import.meta.url));
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitRuntime(dir: string) {
  for (let i = 0; i < 100; i++) { try { return JSON.parse(await readFile(path.join(dir, "runtime.json"), "utf8")); } catch { await delay(100); } }
  throw new Error("runtime not ready");
}
function cli(dir: string, ...args: string[]) { return spawnSync(process.execPath, [entry, ...args, "--state-dir", dir], { encoding: "utf8", timeout: 15000 }); }

it.each([["--service-mode"], ["--daemon-worker"], []])("managed mode %j survives EOF and SIGHUP and cleans up", async (...flags) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-service-"));
  const child = spawn(process.execPath, [entry, "start", ...flags, "--state-dir", dir, "--port", "0", "--no-open"], { stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, NAIA_BRIDGE_SERVICE_MODE: flags.length ? "0" : "1" } });
  const exited = new Promise<number | null>(resolve => child.once("exit", resolve));
  try {
    await waitRuntime(dir);
    await delay(2100);
    expect(child.exitCode).toBeNull();
    child.kill("SIGHUP"); await delay(200); expect(child.exitCode).toBeNull();
    child.kill("SIGTERM"); expect(await exited).toBe(0);
    for (const name of ["runtime.json", "daemon.lock", "control.token"]) await expect(access(path.join(dir, name))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { child.kill("SIGKILL"); await rm(dir, { recursive: true, force: true }); }
}, 15000);

it("starts once in background, reports version mismatch, and stops idempotently", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-bg-"));
  try {
    const first = cli(dir, "start", "--background", "--port", "0", "--no-open"); expect(first.status, first.stderr).toBe(0);
    const runtime = await waitRuntime(dir);
    const second = cli(dir, "start", "--background", "--port", "0"); expect(second.status, second.stderr).toBe(0);
    expect((await waitRuntime(dir)).pid).toBe(runtime.pid);
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify({ ...runtime, bridgeVersion: "old-version" }));
    const result = cli(dir, "status", "--json"); expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ running: true, versionMismatch: true, pid: runtime.pid });
    expect(result.stdout).not.toContain(await readFile(path.join(dir, "control.token"), "utf8"));
    const stopped = cli(dir, "stop", "--timeout-ms", "10000"); expect(stopped.status, stopped.stderr).toBe(0);
    expect(cli(dir, "stop").status).toBe(0); expect(cli(dir, "status", "--json").status).toBe(3);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

it("never signals a recycled process", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-recycled-"));
  try {
    const marker = await getProcessStartMarker(process.pid);
    await writeFile(path.join(dir, "daemon.lock"), JSON.stringify({ pid: process.pid, lockId: "x", startMarker: marker + "wrong" }));
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify({ pid: process.pid, lockId: "x", processStartMarker: marker + "wrong" }));
    expect(cli(dir, "stop", "--force").status).toBe(0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
