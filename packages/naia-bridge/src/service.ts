import { execFile as nodeExecFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRIDGE_VERSION } from "./server.js";

export type ServiceAction = "install" | "uninstall" | "enable" | "disable" | "start" | "stop";
export interface ServiceActionOptions { printOnly?: boolean; purge?: boolean; enable?: boolean; start?: boolean }
export interface ServiceCommand { file: string; args: string[] }
export interface ServiceActionResult { ok: boolean; action: ServiceAction; printed?: boolean; definitionPath: string | null; definitionContent?: string; commands: ServiceCommand[]; backend?: ServiceStatus["backend"]; error?: string }
export interface ServiceStatus {
 platform: "linux" | "darwin" | "win32" | "unsupported";
 backend: "systemd-user" | "launchd" | "schtasks" | "startup-vbs" | "none";
 serviceName: string; definitionPath: string | null; installed: boolean; autostartEnabled: boolean; running: boolean; daemonReachable: boolean;
 installedExecPath: string | null; installedVersion: string | null; currentVersion: string; versionMismatch: boolean; execPathMissing: boolean; lingerEnabled?: boolean; warnings: string[];
}
export interface ServiceManager { status(): Promise<ServiceStatus>; runAction(action: ServiceAction, options?: ServiceActionOptions): Promise<ServiceActionResult> }
export interface ServiceManagerOptions {
 platform?: NodeJS.Platform | "unsupported"; homeDir?: string; xdgConfigHome?: string; appData?: string; user?: string; uid?: number;
 nodeExecPath?: string; bridgeEntryPath?: string; configPath?: string; stateDir: string; dev?: boolean; currentVersion?: string; resolveRealPath?: boolean;
 execFile?: (file: string, args: string[], options: { shell: false }) => Promise<{ stdout?: string; stderr?: string } | string | void>;
 probeDaemonReachable?: () => boolean | Promise<boolean>;
}
export interface ServiceDefinitionOptions { nodeExecPath: string; bridgeEntryPath: string; stateDir: string; configPath?: string; dev?: boolean; currentVersion: string; serviceName?: string }
const valid = (value: string): string => { if (/[\x00-\x1f\x7f]/.test(value)) throw new Error("Control characters are not allowed"); return value; };
export const escapeSystemdArg = (value: string): string => `"${valid(value).replace(/%/g, "%%").replace(/\$/g, "$$$$").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
export const escapeXml = (value: string): string => valid(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
export const escapeVbsString = (value: string): string => valid(value).replace(/"/g, '""');
const argsFor = (o: ServiceDefinitionOptions) => [o.nodeExecPath, o.bridgeEntryPath, "start", "--service-mode", "--no-interactive", ...(o.dev ? ["--dev"] : []), ...(o.configPath ? ["--config", o.configPath] : []), "--state-dir", o.stateDir];
const winQuote = (s: string) => `"${valid(s).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
export function renderSystemdUnit(o: ServiceDefinitionOptions): string {
 const log = valid(path.join(o.stateDir, "daemon.log")).replace(/%/g, "%%");
 return `# X-Naia-Bridge-Version: ${valid(o.currentVersion)}\n[Unit]\nDescription=NAIA Master Bridge\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart=${argsFor(o).map(escapeSystemdArg).join(" ")}\nRestart=on-failure\nRestartSec=5\nNoNewPrivileges=true\nUMask=0077\nEnvironment=NAIA_BRIDGE_SERVICE_MODE=1\nStandardInput=null\nStandardOutput=append:${log}\nStandardError=append:${log}\n\n[Install]\nWantedBy=default.target\n`;
}
export function renderLaunchdPlist(o: ServiceDefinitionOptions): string {
 const str = (s: string) => `<string>${escapeXml(s)}</string>`;
 return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key>${str(o.serviceName ?? (o.dev ? "land.naia.bridge.dev" : "land.naia.bridge"))}\n<key>ProgramArguments</key><array>${argsFor(o).map(str).join("")}</array>\n<key>EnvironmentVariables</key><dict><key>NAIA_BRIDGE_SERVICE_MODE</key>${str("1")}</dict>\n<key>X-Naia-Bridge-Version</key>${str(o.currentVersion)}\n<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n<key>ProcessType</key>${str("Background")}<key>ThrottleInterval</key><integer>5</integer><key>Umask</key><integer>63</integer>\n<key>StandardInPath</key>${str("/dev/null")}<key>StandardOutPath</key>${str(path.join(o.stateDir, "daemon.log"))}<key>StandardErrorPath</key>${str(path.join(o.stateDir, "daemon.log"))}\n</dict></plist>\n`;
}
export function renderWindowsTaskXml(o: ServiceDefinitionOptions): string {
 const args = argsFor(o);
 return `<?xml version="1.0" encoding="UTF-16"?>\n<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Description>NAIA Master Bridge (X-Naia-Bridge-Version: ${escapeXml(o.currentVersion)})</Description></RegistrationInfo><Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers><Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><Hidden>true</Hidden><Enabled>true</Enabled><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure><ExecutionTimeLimit>PT0S</ExecutionTimeLimit></Settings><Actions Context="Author"><Exec><Command>${escapeXml(args[0])}</Command><Arguments>${escapeXml(args.slice(1).map(winQuote).join(" "))}</Arguments></Exec></Actions></Task>\n`;
}
export function renderWindowsStartupVbs(o: ServiceDefinitionOptions): string {
 const command = argsFor(o).map(winQuote).join(" ");
 return `' X-Naia-Bridge-Version: ${valid(o.currentVersion)}\n' X-Naia-Bridge-Exec: ${valid(o.nodeExecPath)}\nSet WshShell = CreateObject("WScript.Shell")\nWshShell.Environment("PROCESS")("NAIA_BRIDGE_SERVICE_MODE") = "1"\nWshShell.Run "${escapeVbsString(command)}", 0, False\n`;
}
const defaultExec: NonNullable<ServiceManagerOptions["execFile"]> = (file, args, opts) => new Promise((resolve, reject) => nodeExecFile(file, args, opts, (err, stdout, stderr) => err ? reject(err) : resolve({ stdout, stderr })));
const unxml = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ({amp:"&",lt:"<",gt:">",quot:'"',apos:"'"})[e] ?? "");
const output = (v: Awaited<ReturnType<NonNullable<ServiceManagerOptions["execFile"]>>>) => typeof v === "string" ? v : v?.stdout ?? "";
const parseCsv = (input: string): string[][] => {
 const rows: string[][] = []; let row: string[] = [], field = "", quoted = false;
 for (let i = 0; i < input.length; i++) {
  const c = input[i];
  if (c === '"') { if (quoted && input[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
  else if (c === "," && !quoted) { row.push(field); field = ""; }
  else if ((c === "\n" || c === "\r") && !quoted) { if (c === "\r" && input[i + 1] === "\n") i++; row.push(field); if (row.some(Boolean)) rows.push(row); row = []; field = ""; }
  else field += c;
 }
 if (field || row.length) { row.push(field); rows.push(row); } return rows;
};
export function createServiceManager(options: ServiceManagerOptions): ServiceManager {
 const platform = (["linux", "darwin", "win32"].includes(options.platform ?? process.platform) ? options.platform ?? process.platform : "unsupported") as ServiceStatus["platform"];
 const resolvePath = (p: string, real = false) => { const result = path.resolve(valid(p)); if (!real || !options.resolveRealPath) return result; let ancestor = result; const tail: string[] = []; for (;;) { try { return valid(path.join(realpathSync(ancestor), ...tail)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; const parent = path.dirname(ancestor); if (parent === ancestor) return result; tail.unshift(path.basename(ancestor)); ancestor = parent; } } };
 const home = resolvePath(options.homeDir ?? os.homedir());
 const stateDir = resolvePath(options.stateDir, true);
 const def: ServiceDefinitionOptions = { nodeExecPath: resolvePath(options.nodeExecPath ?? process.execPath, true), bridgeEntryPath: resolvePath(options.bridgeEntryPath ?? fileURLToPath(new URL("../bin/naia-bridge.mjs", import.meta.url)), true), stateDir, configPath: options.configPath ? resolvePath(options.configPath, true) : undefined, dev: options.dev, currentVersion: valid(options.currentVersion ?? BRIDGE_VERSION) };
 const name = platform === "linux" ? `naia-bridge${options.dev ? "-dev" : ""}.service` : platform === "darwin" ? `land.naia.bridge${options.dev ? ".dev" : ""}` : `NaiaBridge${options.dev ? "Dev" : ""}`;
 def.serviceName = name;
 const vbsPath = path.join(resolvePath(options.appData ?? process.env.APPDATA ?? path.join(home, "AppData", "Roaming")), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", `${name}.vbs`);
 const disabledVbsPath = `${vbsPath}.disabled`;
 const definitionPath = platform === "linux" ? path.join(resolvePath(options.xdgConfigHome ?? process.env.XDG_CONFIG_HOME ?? path.join(home, ".config")), "systemd", "user", name) : platform === "darwin" ? path.join(home, "Library", "LaunchAgents", `${name}.plist`) : null;
 const backend: ServiceStatus["backend"] = platform === "linux" ? "systemd-user" : platform === "darwin" ? "launchd" : platform === "win32" ? "schtasks" : "none";
 const content = platform === "linux" ? renderSystemdUnit(def) : platform === "darwin" ? renderLaunchdPlist(def) : platform === "win32" ? renderWindowsTaskXml(def) : "";
 const exec = options.execFile ?? defaultExec;
 const run = async (c: ServiceCommand) => output(await exec(c.file, c.args, { shell: false }));
 const command = (file: string, ...args: string[]): ServiceCommand => ({ file, args });
 const gui = `gui/${options.uid ?? process.getuid?.() ?? 0}`;
 const unit = `${gui}/${name}`;
 const plan = (action: ServiceAction, opts: ServiceActionOptions, temp: string): ServiceCommand[] => {
  if (platform === "linux") { const sc = (...args: string[]) => command("systemctl", "--user", ...args); switch (action) { case "install": return [sc("daemon-reload"), ...(opts.enable ? [sc("enable", ...(opts.start ? ["--now"] : []), name)] : opts.start ? [sc("start", name)] : [])]; case "uninstall": return [sc("disable", "--now", name), sc("daemon-reload")]; case "enable": return [sc("enable", ...(opts.start ? ["--now"] : []), name)]; case "disable": return [sc("disable", ...(opts.start ? ["--now"] : []), name)]; default: return [sc(action, name)]; } }
  if (platform === "darwin") { const lc = (...args: string[]) => command("launchctl", ...args); switch (action) { case "install": return [...(opts.enable ? [lc("enable", unit)] : []), ...(opts.start ? [lc("bootstrap", gui, definitionPath!)] : [])]; case "uninstall": return [lc("bootout", unit), lc("disable", unit)]; case "enable": return [lc("enable", unit)]; case "disable": return [lc("disable", unit)]; case "start": return [lc("kickstart", "-k", unit)]; case "stop": return [lc("bootout", unit)]; } }
  if (platform === "win32") { const st = (...args: string[]) => command("schtasks", ...args); switch (action) { case "install": return [st("/Create", "/TN", name, "/XML", temp, "/F"), ...(!opts.enable ? [st("/Change", "/TN", name, "/DISABLE")] : []), ...(opts.start ? [st("/Run", "/TN", name)] : [])]; case "uninstall": return [st("/End", "/TN", name), st("/Delete", "/TN", name, "/F")]; case "enable": case "disable": return [st("/Change", "/TN", name, action === "enable" ? "/ENABLE" : "/DISABLE")]; case "start": return [st("/Run", "/TN", name)]; case "stop": return [st("/End", "/TN", name)]; } }
  return [];
 };
 return {
  async status() {
   let installed = false, enabled = false, running = false, manifest = "", actualPath = definitionPath; let actualBackend: ServiceStatus["backend"] = backend; const warnings: string[] = []; let lingerEnabled: boolean | undefined;
   const attempt = async (c: ServiceCommand) => { try { return await run(c); } catch { return null; } };
   if (platform === "linux" || platform === "darwin") { try { manifest = await readFile(definitionPath!, "utf8"); installed = true; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    if (platform === "linux") { enabled = (await attempt(command("systemctl", "--user", "is-enabled", name)))?.trim() === "enabled"; running = (await attempt(command("systemctl", "--user", "is-active", name)))?.trim() === "active"; const linger = await attempt(command("loginctl", "show-user", valid(options.user ?? os.userInfo().username), "-p", "Linger")); if (/Linger=(yes|no)/.test(linger ?? "")) { lingerEnabled = /Linger=yes/.test(linger!); if (!lingerEnabled) warnings.push("Run 'sudo loginctl enable-linger $USER' to keep Master Bridge running after logout."); } }
    else { const info = await attempt(command("launchctl", "print", unit)); running = info !== null && /state\s*=\s*running/i.test(info); const disabled = await attempt(command("launchctl", "print-disabled", gui)); enabled = installed && disabled !== null && !new RegExp(`"${name.replace(/\./g, "\\.")}"\\s*=>\\s*(?:true|disabled|1)`, "i").test(disabled); }
   } else if (platform === "win32") { const xml = await attempt(command("schtasks", "/Query", "/TN", name, "/XML")); if (xml !== null) { installed = true; manifest = xml; actualPath = null; const info = await attempt(command("schtasks", "/Query", "/TN", name, "/FO", "CSV", "/V")); enabled = !/<Enabled>\s*false\s*<\/Enabled>/i.test(xml); const rows = parseCsv(info ?? ""); const headers = rows[0]?.map(h => h.trim().toLowerCase()) ?? []; const row = rows[1] ?? []; const si = headers.indexOf("status"), ei = headers.indexOf("scheduled task state"); running = si >= 0 && row[si]?.trim().toLowerCase() === "running"; if (ei >= 0 && row[ei]) enabled = row[ei].trim().toLowerCase() === "enabled"; } else { try { manifest = await readFile(vbsPath, "utf8"); installed = true; enabled = true; actualBackend = "startup-vbs"; actualPath = vbsPath; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; } } }
   if (platform === "win32" && !installed && existsSync(disabledVbsPath)) { manifest = await readFile(disabledVbsPath, "utf8"); installed = true; enabled = false; actualBackend = "startup-vbs"; actualPath = disabledVbsPath; }
   if (platform === "win32" && !installed) actualBackend = "none";
   let version: string | null = null, executable: string | null = null;
   if (platform === "linux") { version = manifest.match(/^# X-Naia-Bridge-Version: (.*)$/m)?.[1] ?? null; const raw = manifest.match(/^ExecStart="((?:\\.|[^"])*)"/m)?.[1]; executable = raw ? raw.replace(/\\([\\"])/g, "$1").replace(/%%/g, "%").replace(/\$\$/g, "$") : null; }
   if (platform === "darwin") { version = manifest.match(/<key>X-Naia-Bridge-Version<\/key>\s*<string>(.*?)<\/string>/s)?.[1] ?? null; executable = manifest.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>(.*?)<\/string>/s)?.[1] ?? null; if (version) version = unxml(version); if (executable) executable = unxml(executable); }
   if (platform === "win32") { version = manifest.match(/X-Naia-Bridge-Version: ([^\r\n<)]*)/)?.[1] ?? null; executable = actualBackend === "startup-vbs" ? manifest.match(/^' X-Naia-Bridge-Exec: (.*)$/m)?.[1] ?? null : manifest.match(/<Command>(.*?)<\/Command>/s)?.[1] ?? null; if (version) version = unxml(version); if (executable && actualBackend === "schtasks") executable = unxml(executable); }
   let reachable = false; try { reachable = await options.probeDaemonReachable?.() ?? false; } catch { warnings.push("Daemon reachability probe failed."); }
   return { platform, backend: actualBackend, serviceName: name, definitionPath: actualPath, installed, autostartEnabled: enabled, running, daemonReachable: reachable, installedExecPath: executable, installedVersion: version, currentVersion: def.currentVersion, versionMismatch: installed && version !== def.currentVersion, execPathMissing: installed && !!executable && !existsSync(executable), ...(lingerEnabled === undefined ? {} : { lingerEnabled }), warnings };
  },
  async runAction(action, opts = {}) {
   const temp = path.join(stateDir, "tmp", `naia-bridge-${randomUUID()}.xml`); const commands = plan(action, opts, temp); const result: ServiceActionResult = { ok: true, action, definitionPath, definitionContent: content, commands, backend };
   if (opts.printOnly) return { ...result, printed: true };
   if (platform === "unsupported") return { ...result, ok: false, error: "Unsupported platform" };
   try {
    if (action === "install" && platform !== "win32") { await mkdir(path.dirname(definitionPath!), { recursive: true, mode: 0o700 }); await mkdir(stateDir, { recursive: true, mode: 0o700 }); await writeFile(definitionPath!, content, { mode: platform === "darwin" ? 0o644 : 0o600 }); }
    let fallback = platform === "win32" && (existsSync(vbsPath) || existsSync(disabledVbsPath));
    if (platform === "win32" && action === "install") { await mkdir(path.dirname(temp), { recursive: true, mode: 0o700 }); try { await writeFile(temp, `\ufeff${content}`, { encoding: "utf16le", mode: 0o600, flag: "wx" }); try { await run(commands[0]); fallback = false; } catch (e) { if (!/access.*denied|denied.*access|policy|eacces|eperm/i.test(String(e))) throw e; fallback = true; await mkdir(path.dirname(vbsPath), { recursive: true }); const target = opts.enable ? vbsPath : disabledVbsPath; await rm(target === vbsPath ? disabledVbsPath : vbsPath, { force: true }); await writeFile(target, renderWindowsStartupVbs(def), { mode: 0o600 }); } } finally { await unlink(temp).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; }); } if (!fallback) { await rm(vbsPath, { force: true }); await rm(disabledVbsPath, { force: true }); for (const c of commands.slice(1)) await run(c); } result.backend = fallback ? "startup-vbs" : "schtasks"; result.definitionPath = fallback ? (opts.enable ? vbsPath : disabledVbsPath) : null; result.definitionContent = fallback ? renderWindowsStartupVbs(def) : content; }
    else if (platform === "win32" && fallback) { result.backend = "startup-vbs"; result.definitionPath = existsSync(vbsPath) ? vbsPath : disabledVbsPath; if (action === "uninstall") { for (const c of commands) await run(c).catch(() => {}); await rm(vbsPath, { force: true }); await rm(disabledVbsPath, { force: true }); result.definitionPath = null; } else if (action === "disable" && existsSync(vbsPath)) { await rename(vbsPath, disabledVbsPath); result.definitionPath = disabledVbsPath; } else if (action === "enable" && existsSync(disabledVbsPath)) { await rename(disabledVbsPath, vbsPath); result.definitionPath = vbsPath; } else if (action === "start" || action === "stop") throw new Error("Startup fallback cannot start or stop an existing process"); }
    else if (action === "uninstall") {
     if (platform === "linux") { await run(commands[0]).catch(() => {}); await rm(definitionPath!, { force: true }); await run(commands[1]).catch(() => {}); }
     else if (platform === "darwin") { try { await run(commands[0]); } catch { await run(command("launchctl", "unload", definitionPath!)).catch(() => {}); } await run(commands[1]).catch(() => {}); await rm(definitionPath!, { force: true }); }
     else { for (const c of commands) await run(c).catch(() => {}); await rm(vbsPath, { force: true }); await rm(disabledVbsPath, { force: true }); }
    } else {
     if (platform === "darwin" && action === "start") { try { await run(command("launchctl", "print", unit)); } catch { try { await run(command("launchctl", "bootstrap", gui, definitionPath!)); } catch { await run(command("launchctl", "load", definitionPath!)); } } }
     for (const c of commands) { if (platform === "darwin" && (c.args[0] === "bootstrap" || c.args[0] === "bootout")) { try { await run(c); } catch { await run(command("launchctl", c.args[0] === "bootstrap" ? "load" : "unload", definitionPath!)); } } else await run(c); }
    }
    if (action === "uninstall" && opts.purge) for (const entry of ["config.json", "identity.json", "pairings.json", "audit.jsonl", "runtime.json", "control.token", "daemon.lock", "daemon.log", "tmp"]) await rm(path.join(stateDir, entry), { force: true, recursive: entry === "tmp" });
   } catch (e) { return { ...result, ok: false, error: e instanceof Error ? e.message : String(e) }; }
   return result;
  },
 };
}
