import * as fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as net from "node:net";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

export interface DaemonRuntimeState {
  version: 1;
  instanceId: string;
  lockId: string;
  pid: number;
  processStartMarker: string;
  bridgeVersion: string;
  protocolVersion: "control-api/v1";
  host: string;
  port: number;
  controlBaseUrl: string;
  dashboardUrl: string;
  controlTokenStorage: "file" | "keychain";
  controlTokenPath?: string;
  configPath: string;
  startedAt: string;
  updatedAt: string;
  mode: "background" | "foreground" | "service" | "sidecar";
  dev: boolean;
}
export interface DaemonLockRecord {
  lockId: string;
  pid: number;
  startMarker: string;
  createdAt: number;
}
export function resolveBridgeStateDir(
  opts: {
    stateDir?: string;
    dev?: boolean;
    homeDir?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  } = {},
): string {
  const env = opts.env ?? process.env;
  const name = opts.dev ? "naia-bridge-dev" : "naia-bridge";
  return (
    opts.stateDir ??
    (env.XDG_STATE_HOME
      ? path.join(env.XDG_STATE_HOME, name)
      : path.join(opts.homeDir ?? os.homedir(), ".local", "state", name))
  );
}
export async function atomicWritePrivateFile(
  target: string,
  content: string,
): Promise<void> {
  const dir = path.dirname(target);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(
    dir,
    `.${path.basename(target)}-${process.pid}-${randomBytes(3).toString("hex")}.tmp`,
  );
  let renamed = false;
  let created = false;
  try {
    const h = await fs.open(tmp, "wx", 0o600);
    created = true;
    try {
      await h.writeFile(content, "utf8");
      await h.sync();
    } finally {
      await h.close();
    }
    if (process.platform !== "win32") await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, target);
    renamed = true;
    if (process.platform !== "win32") {
      try {
        const d = await fs.open(dir, "r");
        try {
          await d.sync();
        } finally {
          await d.close();
        }
      } catch {
        /* directory sync unsupported */
      }
    }
  } finally {
    if (created && !renamed) await fs.unlink(tmp).catch(() => {});
  }
}
export async function atomicWritePrivateJson(
  target: string,
  value: unknown,
): Promise<void> {
  await atomicWritePrivateFile(target, JSON.stringify(value) + "\n");
}
async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}
export async function writeDaemonRuntimeState(
  dir: string,
  state: DaemonRuntimeState,
  deps: ProcessDeps = {},
): Promise<void> {
  const allowed = new Set([
    "version",
    "instanceId",
    "lockId",
    "pid",
    "processStartMarker",
    "bridgeVersion",
    "protocolVersion",
    "host",
    "port",
    "controlBaseUrl",
    "dashboardUrl",
    "controlTokenStorage",
    "controlTokenPath",
    "configPath",
    "startedAt",
    "updatedAt",
    "mode",
    "dev",
  ]);
  if (Object.keys(state).some((k) => !allowed.has(k)))
    throw new Error("unexpected runtime field");
  for (const value of [state.controlBaseUrl, state.dashboardUrl]) {
    const u = new URL(value);
    if (u.username || u.password || value.includes("?") || value.includes("#"))
      throw new Error("runtime URL must not contain credentials or parameters");
  }
  const file = path.join(dir, "runtime.json");
  const old = await readJson<DaemonRuntimeState>(file);
  if (old && old.instanceId !== state.instanceId) {
    const lock = await readJson<DaemonLockRecord>(
      path.join(dir, "daemon.lock"),
    );
    const sameProcess =
      old.pid === state.pid &&
      old.processStartMarker === state.processStartMarker;
    const alive =
      sameProcess &&
      lock?.lockId === state.lockId &&
      old.lockId !== state.lockId
        ? "dead"
        : await checkProcessAlive(old.pid, old.processStartMarker, deps);
    if (
      (lock && lock.lockId !== state.lockId) ||
      (alive !== "dead" && alive !== "recycled")
    )
      throw new Error("runtime owned by another active instance");
  }
  await atomicWritePrivateJson(file, state);
}
export async function writeControlToken(
  dir: string,
  token = randomBytes(32).toString("hex"),
): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("invalid control token");
  await atomicWritePrivateFile(path.join(dir, "control.token"), token);
  return token;
}
export async function readControlToken(dir: string): Promise<string> {
  const token = (
    await fs.readFile(path.join(dir, "control.token"), "utf8")
  ).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("invalid control token");
  return token;
}
export interface ProcessDeps {
  platform?: NodeJS.Platform;
  readFile?: (path: string) => Promise<string>;
  kill?: (pid: number, signal: 0) => unknown;
  marker?: (pid: number) => Promise<string>;
}
export async function getProcessStartMarker(
  pid: number,
  deps: ProcessDeps = {},
): Promise<string> {
  if (!Number.isSafeInteger(pid) || pid <= 0)
    throw new RangeError("Invalid PID");
  if (deps.marker) return deps.marker(pid);
  const platform = deps.platform ?? process.platform;
  if (platform === "linux") {
    const stat = await (deps.readFile
      ? deps.readFile(`/proc/${pid}/stat`)
      : fs.readFile(`/proc/${pid}/stat`, "utf8"));
    const end = stat.lastIndexOf(")");
    if (end < 0) throw new Error("invalid proc stat");
    const marker = stat
      .slice(end + 1)
      .trim()
      .split(/\s+/)[19];
    if (!marker) throw new Error("invalid proc stat");
    return marker;
  }
  const exec = promisify(execFileCallback);
  const result =
    platform === "win32"
      ? await exec(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CreationDate`,
          ],
          { shell: false },
        )
      : await exec("ps", ["-o", "lstart=", "-p", String(pid)], {
          shell: false,
        });
  return result.stdout.trim();
}
export async function checkProcessAlive(
  pid: number,
  expected: string,
  deps: ProcessDeps = {},
): Promise<"dead" | "alive_eperm" | "alive_match" | "recycled"> {
  if (!Number.isSafeInteger(pid) || pid <= 0)
    throw new RangeError("Invalid PID");
  try {
    (deps.kill ?? process.kill)(pid, 0);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "dead";
    if (code === "EPERM" || code === "EACCES") return "alive_eperm";
    throw e;
  }
  try {
    const marker = await getProcessStartMarker(pid, deps);
    return !marker ? "dead" : marker === expected ? "alive_match" : "recycled";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ESRCH") return "dead";
    if (code === "EPERM" || code === "EACCES") return "alive_eperm";
    throw e;
  }
}
export function resolveLockStrategy(
  platform: NodeJS.Platform,
): "layer_a_abstract" | "layer_a_pipe" | "layer_b_file" {
  return platform === "linux"
    ? "layer_a_abstract"
    : platform === "win32"
      ? "layer_a_pipe"
      : "layer_b_file";
}
export interface DaemonLockHandle {
  lockPath: string;
  lockId: string;
  ino: number;
  dev: number;
  ipcServer?: net.Server;
}
export interface DaemonLockOptions {
  platform?: NodeJS.Platform;
  processDeps?: ProcessDeps;
  probeStatus?: (
    runtime: DaemonRuntimeState,
    token: string | undefined,
  ) => Promise<boolean>;
  link?: typeof fs.link;
  createServer?: () => net.Server;
  open?: typeof fs.open;
}
export type DaemonLockResult =
  | { status: "acquired"; handle: DaemonLockHandle }
  | { status: "already_running" | "unresponsive"; runtime?: DaemonRuntimeState }
  | { status: "lock_error"; error: unknown }
  | {
      status: "lock_stale_manual_clear";
      lockPath: string;
      ageMs: number;
      reason: string;
      pid?: number;
      startMarker?: string;
    };
function validRecord(r: DaemonLockRecord | undefined): r is DaemonLockRecord {
  return (
    !!r &&
    Number.isSafeInteger(r.pid) &&
    r.pid > 0 &&
    typeof r.startMarker === "string" &&
    !!r.startMarker
  );
}
export async function acquireDaemonLock(
  dir: string,
  options: DaemonLockOptions = {},
): Promise<DaemonLockResult> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(dir, "daemon.lock");
  const strategy = resolveLockStrategy(options.platform ?? process.platform);
  let server: net.Server | undefined;
  const probe = async (): Promise<DaemonLockResult> => {
    const runtime = await readJson<DaemonRuntimeState>(
      path.join(dir, "runtime.json"),
    );
    let token: string | undefined;
    try {
      token = await readControlToken(dir);
    } catch {}
    try {
      if (
        runtime &&
        options.probeStatus &&
        (await options.probeStatus(runtime, token))
      )
        return { status: "already_running", runtime };
    } catch {}
    return { status: "unresponsive", runtime };
  };
  const existing = async (): Promise<DaemonLockResult> => {
    const stat = await fs.lstat(lockPath).catch(() => undefined);
    const record = await readJson<DaemonLockRecord>(lockPath);
    const ageMs = stat ? Math.max(0, Date.now() - stat.mtimeMs) : 0;
    if (!validRecord(record))
      return {
        status: "lock_stale_manual_clear",
        lockPath,
        ageMs,
        reason: "unverified_or_empty_lock",
      };
    const alive = await checkProcessAlive(
      record.pid,
      record.startMarker,
      options.processDeps,
    );
    if (alive === "alive_eperm") return { status: "unresponsive" };
    if (alive === "alive_match") return probe();
    return {
      status: "lock_stale_manual_clear",
      lockPath,
      ageMs,
      pid: record.pid,
      startMarker: record.startMarker,
      reason: "stale_lock_manual_clear_required",
    };
  };
  try {
    if (strategy !== "layer_b_file") {
      const key = createHash("sha256")
        .update(realpathSync(dir))
        .digest("hex")
        .slice(0, 16);
      const endpoint =
        strategy === "layer_a_abstract"
          ? `\0naia-bridge-${key}`
          : `\\\\.\\pipe\\naia-bridge-${key}`;
      server = (options.createServer ?? net.createServer)();
      try {
        await new Promise<void>((resolve, reject) => {
          server!.once("error", reject);
          server!.listen(endpoint, () => {
            server!.removeListener("error", reject);
            resolve();
          });
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") return probe();
        return { status: "lock_error", error: e };
      }
      const record = await readJson<DaemonLockRecord>(lockPath);
      if (validRecord(record)) {
        const alive = await checkProcessAlive(
          record.pid,
          record.startMarker,
          options.processDeps,
        );
        if (alive === "alive_match" || alive === "alive_eperm") {
          await new Promise<void>((resolve) => server!.close(() => resolve()));
          server = undefined;
          return probe();
        }
      }
    }
    const lockId = randomUUID();
    const record: DaemonLockRecord = {
      lockId,
      pid: process.pid,
      startMarker: await getProcessStartMarker(
        process.pid,
        options.processDeps,
      ),
      createdAt: Date.now(),
    };
    if (!record.startMarker) throw new Error("missing start marker");
    const tmp = `${lockPath}.tmp.${lockId}`;
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      const h = await (options.open ?? fs.open)(tmp, "wx", 0o600);
      try {
        await h.writeFile(JSON.stringify(record));
        await h.sync();
        stat = await h.stat();
      } finally {
        await h.close();
      }
      if (strategy !== "layer_b_file") await fs.rename(tmp, lockPath);
      else {
        try {
          await (options.link ?? fs.link)(tmp, lockPath);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === "EEXIST") return await existing();
          if (!["EXDEV", "EPERM", "ENOSYS"].includes(code ?? "")) throw e;
          try {
            const h2 = await fs.open(lockPath, "wx", 0o600);
            try {
              await h2.writeFile(JSON.stringify(record));
              await h2.sync();
              stat = await h2.stat();
            } finally {
              await h2.close();
            }
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "EEXIST")
              return await existing();
            throw err;
          }
        }
      }
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
    const actual = await fs.lstat(lockPath).catch(() => undefined);
    const readback = await readJson<DaemonLockRecord>(lockPath);
    if (
      !actual ||
      actual.ino !== stat.ino ||
      (process.platform !== "win32" && actual.dev !== stat.dev) ||
      readback?.lockId !== lockId
    ) {
      if (strategy === "layer_b_file")
        return {
          status: "lock_stale_manual_clear",
          lockPath,
          ageMs: actual ? Math.max(0, Date.now() - actual.mtimeMs) : 0,
          reason: "post_acquire_verification_failed",
        };
      throw new Error("lock ownership verification failed");
    }
    return {
      status: "acquired",
      handle: {
        lockPath,
        lockId,
        ino: actual.ino,
        dev: actual.dev,
        ipcServer: server,
      },
    };
  } catch (error) {
    if (server?.listening)
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    return { status: "lock_error", error };
  }
}
export async function releaseDaemonLock(
  handle: DaemonLockHandle,
  opts: { instanceId: string; unlink?: typeof fs.unlink },
): Promise<void> {
  const dir = path.dirname(handle.lockPath);
  try {
    const runtime = await readJson<DaemonRuntimeState>(
      path.join(dir, "runtime.json"),
    );
    const stat = await fs.lstat(handle.lockPath).catch(() => undefined);
    const record = await readJson<DaemonLockRecord>(handle.lockPath);
    const ownsLock = Boolean(
      stat &&
      stat.ino === handle.ino &&
      (process.platform === "win32" || stat.dev === handle.dev) &&
      record?.lockId === handle.lockId
    );
    if (ownsLock && (runtime?.instanceId === opts.instanceId || !runtime)) {
      if (runtime) await (opts.unlink ?? fs.unlink)(path.join(dir, "runtime.json")).catch(() => {});
      await (opts.unlink ?? fs.unlink)(path.join(dir, "control.token")).catch(() => {});
    }
    if (ownsLock)
      await (opts.unlink ?? fs.unlink)(handle.lockPath).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
  } finally {
    if (handle.ipcServer?.listening)
      await new Promise<void>((resolve) =>
        handle.ipcServer!.close(() => resolve()),
      );
  }
}
export function isManagedBackgroundMode(
  opts: { daemonWorker?: boolean; serviceMode?: boolean },
  env?: NodeJS.ProcessEnv,
): boolean {
  return Boolean(
    opts.daemonWorker ||
    opts.serviceMode ||
    env?.NAIA_BRIDGE_SERVICE_MODE === "1",
  );
}
