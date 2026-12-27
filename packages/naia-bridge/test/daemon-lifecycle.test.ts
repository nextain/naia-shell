import { it, expect, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, appendFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getProcessStartMarker } from "../src/daemon.js";
import { acquireDaemonLock, releaseDaemonLock, writeDaemonRuntimeState, writeControlToken } from "../dist/index.js";
import { stop, drainAndRelease, probeHostForUrl } from "../bin/daemon-cli.mjs";

const entry = fileURLToPath(new URL("../bin/naia-bridge.mjs", import.meta.url));
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitRuntime(dir: string) {
  for (let i = 0; i < 100; i++) { try { return JSON.parse(await readFile(path.join(dir, "runtime.json"), "utf8")); } catch { await delay(100); } }
  throw new Error("runtime not ready");
}
function cli(dir: string, ...args: string[]) { return spawnSync(process.execPath, [entry, ...args, "--state-dir", dir], { encoding: "utf8", timeout: 15000 }); }

it.each([["--service-mode"], ["--daemon-worker"], []])("managed mode %j survives EOF and SIGHUP and cleans up", async (...flags) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-service-"));
  const child = spawn(process.execPath, [entry, "start", ...flags, "--state-dir", dir, "--port", "0", "--no-open", "--no-relay"], { stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, NAIA_BRIDGE_SERVICE_MODE: flags.length ? "0" : "1" } });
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

it("preserves diagnostics while redacting secrets in log output", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-logs-"));
  try {
    await writeFile(path.join(dir, "daemon.log"), "old line\nnaia-bridge fatal: EADDRINUSE\nbootstrapCode=abc naia_ctrl=xyz token=foo\nCookie: session=abc\nSet-Cookie: session=sethidden\nX-Naia-Control-Token: hidden\n");
    await writeFile(path.join(dir, "audit.jsonl"), JSON.stringify({ timestamp: "2026-12-20", event: "server_start", method: "GET", path: "/health", status: 200, error: "fatal detail", token: "abc123", bootstrapCode: "boot", naia_ctrl: "ctrl", controlToken: "control", cookie: "cookie", authorization: "auth", secret: "secret", password: "password", "X-Naia-Custom": "customvalue" }) + "\n");
    const result = cli(dir, "logs", "--lines", "5");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("naia-bridge fatal: EADDRINUSE");
    expect(result.stdout).not.toContain("old line");
    const audit = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    expect(audit["X-Naia-Custom"]).toBe("[REDACTED]");
    expect(audit).toMatchObject({ timestamp: "2026-12-20", event: "server_start", method: "GET", path: "/health", status: 200, error: "fatal detail", token: "[REDACTED]", bootstrapCode: "[REDACTED]", naia_ctrl: "[REDACTED]", controlToken: "[REDACTED]", cookie: "[REDACTED]", authorization: "[REDACTED]", secret: "[REDACTED]", password: "[REDACTED]" });
    for (const secret of ["abc123", "session=abc", "sethidden", "hidden", "=foo", "=xyz", "=abc"]) expect(result.stdout).not.toContain(secret);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("redacts secrets split across writes when following logs", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-follow-"));
  const file = path.join(dir, "daemon.log");
  await writeFile(file, "ready\n");
  const child = spawn(process.execPath, [entry, "logs", "--follow", "--state-dir", dir]);
  let output = "";
  child.stdout.on("data", chunk => { output += chunk.toString(); });
  try {
    for (let i = 0; i < 100 && !output.includes("ready"); i++) await delay(50);
    expect(output).toContain("ready");
    await appendFile(file, "bootstrapCode=split");
    await delay(700);
    expect(output).not.toContain("split");
    await appendFile(file, "secret\n");
    for (let i = 0; i < 100 && !output.includes("[REDACTED]"); i++) await delay(50);
    expect(output).toContain("bootstrapCode=[REDACTED]");
    expect(output).not.toContain("splitsecret");
  } finally { child.kill(); await new Promise(resolve => child.once("exit", resolve)); await rm(dir, { recursive: true, force: true }); }
}, 15000);

it("starts and reattaches via IPv6 and restarts with stop-only flags stripped", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-ipv6-"));
  try {
    const args = ["--host", "::1", "--port", "0", "--no-open", "--no-relay"];
    let result = cli(dir, "start", "--background", ...args); expect(result.status, result.stderr).toBe(0);
    const first = await waitRuntime(dir);
    expect(JSON.parse(cli(dir, "status", "--json").stdout)).toMatchObject({ running: true, host: "::1", pid: first.pid });
    result = cli(dir, "start", "--background", ...args); expect(result.status, result.stderr).toBe(0); expect(result.stdout).toMatch(/Already running/);
    result = cli(dir, "start", ...args); expect(result.status, result.stderr).toBe(0); expect(result.stdout).toMatch(/Already running/);
    result = cli(dir, "restart", "--background", "--background", "--force", "--timeout-ms", "2000", "--timeout-ms=2000", ...args); expect(result.status, result.stderr).toBe(0);
    const second = await waitRuntime(dir); expect(second.pid).not.toBe(first.pid);
    expect(JSON.parse(cli(dir, "status", "--json").stdout)).toMatchObject({ running: true, pid: second.pid });
    result = cli(dir, "stop"); expect(result.status, result.stderr).toBe(0);
    for (const file of ["runtime.json", "control.token", "daemon.lock"]) await expect(access(path.join(dir, file))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { cli(dir, "stop", "--force"); await rm(dir, { recursive: true, force: true }); }
}, 30000);

it("refuses to signal a process whose identity cannot be checked", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-eperm-"));
  try {
    await writeFile(path.join(dir, "daemon.lock"), JSON.stringify({ pid: 12345, lockId: "x", startMarker: "marker" }));
    await writeFile(path.join(dir, "runtime.json"), JSON.stringify({ pid: 12345, lockId: "x", processStartMarker: "marker" }));
    const kill = vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("denied"), { code: "EPERM" }); });
    try { await expect(stop(dir, true, 0)).rejects.toThrow(/refusing to signal/); expect(kill.mock.calls.every(call => !call[1] || call[1] === 0)).toBe(true); }
    finally { kill.mockRestore(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("keeps shutdown headroom for owned lock cleanup after a full drain deadline", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naia-drain-"));
  try {
    const lock = await acquireDaemonLock(dir); if (lock.status !== "acquired") throw new Error("missing lock");
    await writeDaemonRuntimeState(dir, { instanceId: "owner", lockId: lock.handle.lockId, pid: process.pid, processStartMarker: "marker", bridgeVersion: "test", mode: "daemon", host: "127.0.0.1", port: 1, startedAt: new Date().toISOString(), dashboardUrl: "http://127.0.0.1:1/", controlBaseUrl: "http://127.0.0.1:1/" });
    await writeControlToken(dir);
    vi.useFakeTimers();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("premature exit"); }) as typeof process.exit);
    try {
      const operation = drainAndRelease({ drainAndClose: ({ graceMs }: { graceMs: number }) => new Promise(resolve => setTimeout(resolve, graceMs + 2000)) }, undefined, () => releaseDaemonLock(lock.handle, { instanceId: "owner" }));
      await vi.advanceTimersByTimeAsync(7000); await operation;
      expect(exit).not.toHaveBeenCalled();
      for (const file of ["runtime.json", "control.token", "daemon.lock"]) await expect(access(path.join(dir, file))).rejects.toMatchObject({ code: "ENOENT" });
      expect(lock.handle.ipcServer?.listening).toBe(false);
    } finally { exit.mockRestore(); vi.useRealTimers(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("formats probe hosts", () => {
  for (const host of ["::", "[::]", "::1", "[::1]"]) expect(probeHostForUrl(host)).toBe("[::1]");
  expect(probeHostForUrl("")).toBe("127.0.0.1"); expect(probeHostForUrl("0.0.0.0")).toBe("127.0.0.1");
  expect(probeHostForUrl("2001:db8::1")).toBe("[2001:db8::1]"); expect(probeHostForUrl("localhost")).toBe("localhost");
});
