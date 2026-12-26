import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadBridgeConfig, resolveBridgeConfigPath, resolveEffectiveConfig, saveBridgeConfig, validateBridgeConfig, type BridgeConfigV1 } from "../src/config.js";

const config = (): BridgeConfigV1 => ({ version: 1, host: "127.0.0.1", port: 0, allowNonLoopbackBind: false, workspaceAllow: [path.join(os.tmpdir(), "workspace")], sshAllow: [], originAllow: [], requireApproval: true, allowAutoApprove: false, allowExec: false, allowBrowser: false, allowBrowserLoopbackPorts: [], allowLanOpenAi: false, voiceEnabled: true, allowLanVoice: false, relayEnabled: false, appUrl: "https://www.naia.land/app", autoOpenBrowser: false, updatedAt: "2026-12-20T00:00:00Z" });
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))); });
async function tempDir() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-config-test-")); dirs.push(dir); return dir; }

describe("config paths", () => {
 it("resolves platform defaults, overrides, and dev isolation", () => {
  expect(resolveBridgeConfigPath({ platform: "linux", homeDir: "/home/a", env: {} })).toBe("/home/a/.config/naia-bridge/config.json");
  expect(resolveBridgeConfigPath({ platform: "freebsd", homeDir: "/a", env: { XDG_CONFIG_HOME: "/xdg" }, dev: true })).toBe("/xdg/naia-bridge-dev/config.json");
  expect(resolveBridgeConfigPath({ platform: "darwin", homeDir: "/a", env: {} })).toBe("/a/Library/Application Support/naia-bridge/config.json");
  expect(resolveBridgeConfigPath({ platform: "win32", homeDir: "C:\\Users\\a", env: {} })).toBe("C:\\Users\\a\\AppData\\Roaming\\naia-bridge\\config.json");
  expect(resolveBridgeConfigPath({ platform: "win32", homeDir: "C:\\a", env: { APPDATA: "D:\\Data" }, dev: true })).toBe("D:\\Data\\naia-bridge-dev\\config.json");
 });
});
describe("strict validation", () => {
 it.each(["pairingCode", "token", "apiKey", "secret", "password", "bin", "env", "TOKEN"])("rejects %s at both levels", async (key) => {
  await expect(validateBridgeConfig({ ...config(), [key]: "sensitive" })).rejects.toThrow(key);
  await expect(validateBridgeConfig({ ...config(), selectedModel: { id: "model", [key]: "sensitive" } })).rejects.toThrow(key);
 });
 it.each([{ port: -1 }, { port: 65536 }, { port: 1.5 }, { host: "0.0.0.0" }, { selectedModel: { id: " " } }, { workspaceAllow: [path.parse(process.cwd()).root] }, { relayUrl: "ws://example.com" }, { appUrl: "https://example.com/?token=hidden" }])("rejects invalid fields %o", async (change) => {
  await expect(validateBridgeConfig({ ...config(), ...change })).rejects.toThrow();
 });
 it("accepts explicit non-loopback bind, allowedHosts, and valid local voice and relay", async () => {
  await expect(validateBridgeConfig({ ...config(), host: "0.0.0.0", allowNonLoopbackBind: true, allowedHosts: ["100.91.187.24", "pc-bazzite.ts.net"], localVoiceBaseUrl: "http://127.0.0.1:8080", relayUrl: "wss://example.com" })).resolves.toBeDefined();
  await expect(validateBridgeConfig({ ...config(), allowedHosts: ["*"] })).rejects.toThrow(/Invalid allowedHosts/);
  await expect(validateBridgeConfig({ ...config(), allowedHosts: ["http://100.91.187.24"] })).rejects.toThrow(/Invalid allowedHosts/);
  await expect(validateBridgeConfig({ ...config(), allowedHosts: ["100.91.187.24\r\n"] })).rejects.toThrow(/Invalid allowedHosts/);
 });
});
describe("persistence", () => {
 it("writes atomically with private permissions and no temporary files", async () => {
  const dir = await tempDir(); const file = path.join(dir, "nested", "config.json");
  await saveBridgeConfig(file, config());
  expect((await loadBridgeConfig(file)).config).toEqual(config());
  if (process.platform !== "win32") expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  expect(await fs.readdir(path.dirname(file))).toEqual(["config.json"]);
  await expect(saveBridgeConfig(file, { ...config(), token: "secret" })).rejects.toThrow();
  expect(await fs.readdir(path.dirname(file))).toEqual(["config.json"]);
  expect((await loadBridgeConfig(file)).config).toEqual(config());
 });
 it("leaves corrupt files untouched and reports missing files", async () => {
  const dir = await tempDir(); const file = path.join(dir, "config.json");
  expect(await loadBridgeConfig(file)).toEqual({ exists: false, config: null });
  const original = '{"token":"secret"'; await fs.writeFile(file, original, { mode: 0o600 });
  expect(await loadBridgeConfig(file)).toMatchObject({ exists: true, config: null, error: "Invalid JSON" });
  expect(await fs.readFile(file, "utf8")).toBe(original);
 });
 it.skipIf(process.platform === "win32")("tightens loose permissions and reports warning", async () => {
  const file = path.join(await tempDir(), "config.json"); await fs.writeFile(file, JSON.stringify(config())); await fs.chmod(file, 0o644);
  expect(await loadBridgeConfig(file)).toMatchObject({ exists: true, config: config(), warning: expect.any(String) });
  expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
 });
});
describe("precedence", () => {
 it("isolates ambient config unless interactive or explicitly opted in", () => {
  const opts = { defaults: { port: 1, host: "default" }, savedConfig: { port: 2, host: "saved" }, envOverrides: { port: 3 }, cliOverrides: { port: 4 }, configPath: "/ambient" };
  expect(resolveEffectiveConfig({ ...opts, mode: "non_interactive" })).toEqual({ port: 4, host: "default" });
  expect(resolveEffectiveConfig({ ...opts, mode: "wizard" })).toEqual({ port: 4, host: "saved" });
  expect(resolveEffectiveConfig({ ...opts, mode: "console" })).toEqual({ port: 4, host: "saved" });
  expect(resolveEffectiveConfig({ ...opts, mode: "non_interactive", explicitConfigPath: "/explicit" })).toEqual({ port: 4, host: "saved" });
  expect(resolveEffectiveConfig({ ...opts, cliOverrides: {}, mode: "console" }).port).toBe(3);
 });
});
