import { describe, it, expect } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as net from "node:net";
import { createHash } from "node:crypto";
import {
  acquireDaemonLock,
  releaseDaemonLock,
  resolveBridgeStateDir,
  getProcessStartMarker,
  checkProcessAlive,
  writeControlToken,
  readControlToken,
  writeDaemonRuntimeState,
  isManagedBackgroundMode,
  resolveLockStrategy,
  type DaemonRuntimeState,
} from "../src/daemon.js";

it("does not write a lock when the process start marker is empty", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-empty-marker-"));
  try {
    const result = await acquireDaemonLock(dir, { processDeps: { marker: async () => "" } });
    expect(result.status).toBe("lock_error");
    if (result.status === "lock_error") expect(String(result.error)).toContain("missing start marker");
    await expect(fs.stat(path.join(dir, "daemon.lock"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

const validState: DaemonRuntimeState = {
  version: 1, instanceId: "new-winner", lockId: "lock", pid: process.pid,
  processStartMarker: "current", bridgeVersion: "1", protocolVersion: "control-api/v1",
  host: "127.0.0.1", port: 4321, controlBaseUrl: "http://127.0.0.1:4321/",
  dashboardUrl: "http://127.0.0.1:4321/", controlTokenStorage: "file",
  configPath: "config", startedAt: "now", updatedAt: "now", mode: "background", dev: false,
};

async function assertSocketAvailable(dir: string) {
  const key = createHash("sha256").update(await fs.realpath(dir)).digest("hex").slice(0, 16);
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(`\0naia-bridge-${key}`, resolve));
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
}

it("handles process exit, permission errors, and invalid PIDs", async () => {
  const error = (code: string) => Object.assign(new Error(code), { code });
  for (const [code, result] of [
    ["ENOENT", "dead"],
    ["ESRCH", "dead"],
    ["EACCES", "alive_eperm"],
    ["EPERM", "alive_eperm"],
  ] as const) {
    expect(
      await checkProcessAlive(123, "marker", {
        kill: () => {},
        marker: async () => {
          throw error(code);
        },
      }),
    ).toBe(result);
  }
  expect(
    await checkProcessAlive(123, "marker", {
      kill: () => {
        throw error("ESRCH");
      },
    }),
  ).toBe("dead");
  expect(
    await checkProcessAlive(123, "marker", {
      kill: () => {
        throw error("EPERM");
      },
    }),
  ).toBe("alive_eperm");
  expect(
    await checkProcessAlive(123, "marker", {
      kill: () => {},
      marker: async () => "",
    }),
  ).toBe("dead");
  expect(
    await checkProcessAlive(123, "marker", {
      kill: () => {},
      marker: async () => "marker",
    }),
  ).toBe("alive_match");
  expect(
    await checkProcessAlive(123, "marker", {
      kill: () => {},
      marker: async () => "other",
    }),
  ).toBe("recycled");
  await expect(
    getProcessStartMarker(-1, { platform: "win32" }),
  ).rejects.toThrow("Invalid PID");
  for (const pid of [0, -1, 1.5, NaN]) {
    await expect(checkProcessAlive(pid, "")).rejects.toBeInstanceOf(RangeError);
    await expect(getProcessStartMarker(pid)).rejects.toBeInstanceOf(RangeError);
  }
});

it("identifies managed modes and lock strategies", () => {
  expect(resolveLockStrategy("linux")).toBe("layer_a_abstract");
  expect(resolveLockStrategy("win32")).toBe("layer_a_pipe");
  expect(resolveLockStrategy("darwin")).toBe("layer_b_file");
  expect(isManagedBackgroundMode({})).toBe(false);
  expect(isManagedBackgroundMode({ daemonWorker: true })).toBe(true);
  expect(isManagedBackgroundMode({ serviceMode: true })).toBe(true);
  expect(isManagedBackgroundMode({}, { NAIA_BRIDGE_SERVICE_MODE: "1" })).toBe(
    true,
  );
});

it("replaces dead predecessor runtime but protects a successor", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
  try {
    const state: DaemonRuntimeState = {
      version: 1,
      instanceId: "old",
      lockId: "old-lock",
      pid: 123,
      processStartMarker: "old",
      bridgeVersion: "1",
      protocolVersion: "control-api/v1",
      host: "localhost",
      port: 1,
      controlBaseUrl: "http://localhost:1",
      dashboardUrl: "http://localhost:1",
      controlTokenStorage: "file",
      configPath: "config",
      startedAt: "now",
      updatedAt: "now",
      mode: "background",
      dev: false,
    };
    await writeDaemonRuntimeState(dir, state);
    const next = { ...state, instanceId: "new", lockId: "new-lock", pid: 124 };
    await fs.writeFile(
      path.join(dir, "daemon.lock"),
      JSON.stringify({ lockId: "new-lock" }),
    );
    const dead = {
      kill: () => {
        throw Object.assign(new Error(), { code: "ESRCH" });
      },
    };
    await writeDaemonRuntimeState(dir, next, dead);
    expect(
      JSON.parse(await fs.readFile(path.join(dir, "runtime.json"), "utf8"))
        .instanceId,
    ).toBe("new");
    if (process.platform !== "win32")
      expect((await fs.stat(path.join(dir, "runtime.json"))).mode & 0o777).toBe(
        0o600,
      );
    await fs.writeFile(
      path.join(dir, "daemon.lock"),
      JSON.stringify({ lockId: "successor" }),
    );
    await expect(writeDaemonRuntimeState(dir, state, dead)).rejects.toThrow(
      "runtime owned by another active instance",
    );
    for (const url of [
      "http://user:pass@localhost",
      "http://localhost/?token=redacted",
      "http://localhost/#token",
    ]) {
      await expect(
        writeDaemonRuntimeState(dir, { ...next, dashboardUrl: url }),
      ).rejects.toThrow();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("daemon runtime", () => {
  it("preserves baseline paths", () => {
    for (const platform of ["linux", "darwin", "win32"] as const)
      expect(
        resolveBridgeStateDir({
          platform,
          homeDir: "/home/a",
          env: {},
          dev: true,
        }),
      ).toBe(path.join("/home/a", ".local", "state", "naia-bridge-dev"));
  });
  it("parses proc names with parentheses", async () => {
    const fields = ["S", ...Array(18).fill("0"), "12345"];
    expect(
      await getProcessStartMarker(1, {
        platform: "linux",
        readFile: async () => `1 (a ) b) ${fields.join(" ")}`,
      }),
    ).toBe("12345");
  });
  it("enforces exclusive linux locking and cleanup", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
    try {
      await fs.writeFile(
        path.join(dir, "daemon.lock"),
        JSON.stringify({
          lockId: "old",
          pid: 99999999,
          startMarker: "old",
          createdAt: 1,
        }),
      );
      await fs.writeFile(path.join(dir, "runtime.json"), JSON.stringify({ ...validState, instanceId: "old-dead", lockId: "old", pid: 99999999, processStartMarker: "old" }));
      const results = await Promise.all(
        Array.from({ length: 10 }, () => acquireDaemonLock(dir)),
      );
      const winners = results.filter((r) => r.status === "acquired");
      expect(winners).toHaveLength(1);
      const winner = winners[0];
      if (winner.status !== "acquired") throw new Error("missing winner");
      await writeDaemonRuntimeState(dir, { ...validState, lockId: winner.handle.lockId });
      expect(JSON.parse(await fs.readFile(path.join(dir, "runtime.json"), "utf8")).instanceId).toBe("new-winner");
      if (process.platform !== "win32") expect((await fs.stat(path.join(dir, "runtime.json"))).mode & 0o777).toBe(0o600);
      expect(results.filter((r) => r.status === "unresponsive")).toHaveLength(
        9,
      );
      expect(
        (await fs.readdir(dir)).filter((name) => name.startsWith("daemon.lock.tmp.")),
      ).toEqual([]);
      await releaseDaemonLock(winner.handle, { instanceId: "x" });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
  it("fails closed for corrupt file lock", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
    try {
      await fs.writeFile(path.join(dir, "daemon.lock"), "");
      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          acquireDaemonLock(dir, { platform: "darwin" }),
        ),
      );
      expect(results.every((r) => r.status === "lock_stale_manual_clear")).toBe(
        true,
      );
      expect(
        (await fs.readdir(dir)).filter((name) => name.includes(".reap")),
      ).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
  it("stores token privately and rejects extra runtime fields", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
    try {
      const token = await writeControlToken(dir);
      expect(await readControlToken(dir)).toBe(token);
      if (process.platform !== "win32")
        expect(
          (await fs.stat(path.join(dir, "control.token"))).mode & 0o777,
        ).toBe(0o600);
      await expect(
        writeDaemonRuntimeState(dir, { token } as never),
      ).rejects.toThrow();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
describe("lock ownership", () => {
  it.each([
    ["dead", "ESRCH", "lock_stale_manual_clear"],
    ["denied", "EPERM", "unresponsive"],
    ["recycled", "recycled", "lock_stale_manual_clear"],
  ])("preserves a %s Layer B lock", async (_name, code, expected) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
    try {
      const lock = path.join(dir, "daemon.lock");
      const content = JSON.stringify({
        lockId: "old",
        pid: 123,
        startMarker: "old",
        createdAt: 1,
      });
      await fs.writeFile(lock, content);
      const result = await acquireDaemonLock(dir, {
        platform: "darwin",
        processDeps: {
          kill: () => {
            if (code !== "recycled") {
              throw Object.assign(new Error(code), { code });
            }
          },
          marker: async () => "new",
        },
      });
      expect(result.status).toBe(expected);
      expect(await fs.readFile(lock, "utf8")).toBe(content);
      expect(
        (await fs.readdir(dir)).filter((name) => name.includes(".reap")),
      ).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to overwrite a live owner", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
    try {
      const lock = path.join(dir, "daemon.lock");
      const content = JSON.stringify({
        pid: process.pid,
        startMarker: await getProcessStartMarker(process.pid),
        lockId: "other",
        createdAt: Date.now(),
      });
      await fs.writeFile(lock, content);
      expect((await acquireDaemonLock(dir)).status).toBe("unresponsive");
      if (process.platform === "linux") await assertSocketAvailable(dir);
      expect((await acquireDaemonLock(dir, { processDeps: { kill: () => { throw Object.assign(new Error("denied"), { code: "EPERM" }); } } })).status).toBe("unresponsive");
      if (process.platform === "linux") await assertSocketAvailable(dir);
      expect(await fs.readFile(lock, "utf8")).toBe(content);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
  it("uses exclusive file fallback and preserves its owner", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
    try {
      const link = async () => {
        throw Object.assign(new Error("unsupported"), { code: "EXDEV" });
      };
      const first = await acquireDaemonLock(dir, { platform: "darwin", link });
      expect(first.status).toBe("acquired");
      if (first.status !== "acquired") throw new Error("missing lock");
      expect(
        (await acquireDaemonLock(dir, { platform: "darwin", link })).status,
      ).toBe("unresponsive");
      expect(
        JSON.parse(await fs.readFile(path.join(dir, "daemon.lock"), "utf8"))
          .lockId,
      ).toBe(first.handle.lockId);
      await releaseDaemonLock(first.handle, { instanceId: "x" });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
  it("preserves successor runtime and token", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
    try {
      const first = await acquireDaemonLock(dir);
      if (first.status !== "acquired") throw new Error("missing lock");
      await fs.writeFile(
        path.join(dir, "runtime.json"),
        JSON.stringify({ instanceId: "successor" }),
      );
      await fs.writeFile(path.join(dir, "control.token"), "successor");
      await releaseDaemonLock(first.handle, { instanceId: "old" });
      expect(await fs.readFile(path.join(dir, "control.token"), "utf8")).toBe(
        "successor",
      );
      expect(
        JSON.parse(await fs.readFile(path.join(dir, "runtime.json"), "utf8"))
          .instanceId,
      ).toBe("successor");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

it("releases owned files before the lock and closes IPC last; tolerates missing files", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
  try {
    const acquired = await acquireDaemonLock(dir);
    if (acquired.status !== "acquired" || !acquired.handle.ipcServer) throw new Error("missing IPC lock");
    await writeDaemonRuntimeState(dir, { ...validState, lockId: acquired.handle.lockId });
    await writeControlToken(dir);
    const events: string[] = [];
    const server = acquired.handle.ipcServer;
    const close = server.close.bind(server);
    server.close = ((...args: Parameters<typeof server.close>) => { events.push("close"); return close(...args); }) as typeof server.close;
    await releaseDaemonLock(acquired.handle, { instanceId: validState.instanceId, unlink: async (file) => { events.push(path.basename(String(file))); await fs.unlink(file); } });
    expect(events).toEqual(["runtime.json", "control.token", "daemon.lock", "close"]);
    const next = await acquireDaemonLock(dir);
    if (next.status !== "acquired" || !next.handle.ipcServer) throw new Error("missing IPC lock");
    await fs.unlink(next.handle.lockPath);
    await expect(releaseDaemonLock(next.handle, { instanceId: "gone" })).resolves.toBeUndefined();
    expect(next.handle.ipcServer.listening).toBe(false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

it("removes owned runtime and token after the lock file is unlinked", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-unlinked-"));
  try {
    const acquired = await acquireDaemonLock(dir);
    if (acquired.status !== "acquired") throw new Error("missing lock");
    await writeDaemonRuntimeState(dir, { ...validState, lockId: acquired.handle.lockId });
    await writeControlToken(dir);
    await fs.unlink(acquired.handle.lockPath);
    await releaseDaemonLock(acquired.handle, { instanceId: validState.instanceId });
    for (const file of ["runtime.json", "control.token", "daemon.lock"]) await expect(fs.stat(path.join(dir, file))).rejects.toMatchObject({ code: "ENOENT" });
    expect(acquired.handle.ipcServer?.listening).toBe(false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

it("fails closed on non-address-in-use IPC errors", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
  try {
    const server = net.createServer();
    server.listen = (() => { queueMicrotask(() => server.emit("error", Object.assign(new Error("denied"), { code: "EACCES" }))); return server; }) as typeof server.listen;
    expect((await acquireDaemonLock(dir, { platform: "linux", createServer: () => server })).status).toBe("lock_error");
    await expect(fs.stat(path.join(dir, "daemon.lock"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

it("finishes IPC listen before creating the temporary lock", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
  try {
    const events: string[] = [];
    const server = net.createServer();
    const listen = server.listen.bind(server);
    server.listen = ((endpoint: string, callback: () => void) => listen(endpoint, () => { events.push("listen"); callback(); })) as typeof server.listen;
    const open: typeof fs.open = async (...args) => { events.push(path.basename(String(args[0]))); return fs.open(...args); };
    const result = await acquireDaemonLock(dir, { platform: "linux", createServer: () => server, open });
    if (result.status !== "acquired") throw new Error(`lock: ${result.status}`);
    expect(events[0]).toBe("listen");
    expect(events[1]).toMatch(/^daemon\.lock\.tmp\./);
    await releaseDaemonLock(result.handle, { instanceId: "none" });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

it("rejects URL secrets and preserves identity and pairing files", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-daemon-"));
  try {
    const files = ["identity.json", "pairings.json"];
    for (const file of files) await fs.writeFile(path.join(dir, file), `original ${file}\n`);
    const result = await acquireDaemonLock(dir);
    if (result.status !== "acquired") throw new Error("missing lock");
    const state = { ...validState, lockId: result.handle.lockId };
    for (const field of ["dashboardUrl", "controlBaseUrl"] as const) for (const url of ["http://u:p@127.0.0.1:4321/", "http://127.0.0.1:4321/?token=[REDACTED]", "http://127.0.0.1:4321/#secret"]) await expect(writeDaemonRuntimeState(dir, { ...state, [field]: url })).rejects.toThrow();
    await writeDaemonRuntimeState(dir, state);
    await writeControlToken(dir);
    await releaseDaemonLock(result.handle, { instanceId: state.instanceId });
    for (const file of files) expect(await fs.readFile(path.join(dir, file), "utf8")).toBe(`original ${file}\n`);
    expect(resolveBridgeStateDir({ homeDir: "/home/a", env: {} })).toBe(path.join("/home/a", ".local", "state", "naia-bridge"));
    expect(resolveBridgeStateDir({ env: { XDG_STATE_HOME: "/state" } })).toBe(path.join("/state", "naia-bridge"));
    expect(resolveBridgeStateDir({ stateDir: "/explicit", env: { XDG_STATE_HOME: "/state" } })).toBe("/explicit");
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
