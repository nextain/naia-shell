#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { status, publicStatus, stop, startBackground, logs, probeHostForUrl, drainAndRelease, openDashboard } from "./daemon-cli.mjs";
import { fileURLToPath } from "node:url";
import {
	BRIDGE_VERSION,
	buildBridgeConnectUrl,
	createBridgeServer,
	createServiceManager,
	createFileMemoryStore,
	createRelayBridgeClient,
	createTurnMemoryHooks,
	hashPairingCode,
	normalizeAllowedHost,
	openUrlInBrowser,
	parseAllowedHostsEnv,
	resolveEffectiveWorkspaceAllow,
	validateCatalogUrl,
	validateHttpUrl,
	LeaseManager,
	loadAccountBinding,
	loadOrCreateBridgeIdentity,
	resolveBridgeConfigPath, loadBridgeConfig, saveBridgeConfig, validateBridgeConfig,
	resolveEffectiveConfig, resolveConsoleLeaseMode, resolveLaunchMode, runSetupWizard, startLiveConsole,
	acquireDaemonLock, releaseDaemonLock, writeDaemonRuntimeState, writeControlToken, getProcessStartMarker, isManagedBackgroundMode,
} from "../dist/index.js";

export function formatHostForUrl(host) {
	if (typeof host === "string" && host.includes(":") && !host.startsWith("[")) {
		return `[${host}]`;
	}
	return host;
}

export function formatHelpText() {
	return [
		"Usage: naia-bridge [start|stop|restart|status|logs|setup|service|open] [options]",
		"  tool <list|invoke>                   Discover or invoke Shell tools for the active turn",
		"  open [--app] [--print-url] [--dev] [--state-dir <dir>] Open the local dashboard",
		"  setup                                Run interactive setup",
		"  service <install|uninstall|enable|disable|start|stop|status> Manage OS service",
		"  --print / --enable / --start / --purge Service action options",
		"  --background                         Start a detached daemon",
		"  --service-mode / --daemon-worker     Run as a managed process",
		"  --force / --timeout-ms <n>           Stop escalation and timeout",
		"  --json / --follow / --lines <n>      Status and log output options",
		"",
		"Options:",
		"  --interactive                        Start interactive console or setup",
		"  --no-interactive                     Disable interactive mode",
		"  --config <path>                      Use an explicit configuration file",
		"  --host <host>                        Bind host (default: 127.0.0.1)",
		"  --allow-host <host>                  Extra allowed Host header IP or hostname (repeatable;",
		"                                       env: NAIA_BRIDGE_ALLOWED_HOSTS comma-separated)",
		"  --port <port>                        Bind port (default: 3940, 0 for ephemeral)",
		"  --state-dir <dir>                    State directory path",
		"  --workspace-allow <dir>              Allowed workspace directory (repeatable; default: Documents/Naia)",
		"  --ssh-allow <target>                 Allowed SSH target (repeatable)",
		"  --origin-allow <origin>              Extra allowed CORS origin (repeatable)",
		"  --allow-lan-openai                   Allow non-loopback local-openai endpoints",
		"  --allow-lan-voice                    Allow non-loopback local voice endpoints",
		"  --allow-non-loopback-bind            Allow binding to non-loopback host",
		"  --require-approval                   Require approval for gated actions (default)",
		"  --no-require-approval                Disable approval requirement",
		"  --allow-auto-approve                 Allow CLI auto-approve flags when requested",
		"                                       (env: NAIA_BRIDGE_ALLOW_AUTO_APPROVE=1)",
		"  --allow-exec                         Enable local command execution tool",
		"  --allow-browser                      Enable local browser CDP tool",
		"  --allow-browser-loopback-ports <csv> Allowed loopback ports for browser tool",
		"  --browser-cdp-url <url>              Chrome/Chromium CDP endpoint URL",
		"  --print-ready-json                   Print ready JSON line to stdout (sidecar mode)",
		"  --app-url <url>                      Web app base URL for the Connect URL (default: https://www.naia.land/app)",
		"  --web-dist-dir <dir>                 Serve local dist-web bundle on loopback /app (env: NAIA_BRIDGE_WEB_DIST_DIR)",
		"  --offline                            Offline mode: disable outbound relay by default and prefer local /app URL",
		"  --dev                                Dev mode: Connect URL defaults to https://dev.naia.land/app and",
		"                                       state lives in a separate naia-bridge-dev directory",
		"                                       (--app-url / --state-dir still win when given)",
		"  --open                               Open the Connect URL in the browser",
		"  --no-open                            Never open the browser automatically",
		"  --app                                Launch browser in Chrome/Edge --app window mode (env: NAIA_BRIDGE_OPEN_APP=1)",
		"  --no-app                             Disable --app window mode (use default browser tab)",
		"  --relay-url <url>                    Outbound relay WebSocket URL (default: wss://api.naia.land; --dev: wss://api-dev.naia.land)",
		"  --no-relay                           Disable default outbound WSS relay (listener settings unchanged; env: NAIA_BRIDGE_NO_RELAY=1)",
		"  --account-token <token>              Naia account Bearer token for automatic Account Master registration",
		"                                       (env: NAIA_BRIDGE_ACCOUNT_TOKEN)",
		"  --device-name <name>                 Friendly device name for this bridge (default: hostname)",
		"  --bridge-id <id>                     Explicit bridge ID for relay mode",
		"  --adapters-config <path>             Path to declarative CLI adapters JSON",
		"  --catalog-url <url>                  Remote managed-LLM catalog JSON URL",
		"  -h, --help                           Show this help message and exit",
		"",
	].join("\n");
}

const PROD_APP_URL = "https://www.naia.land/app";
const DEV_APP_URL = "https://dev.naia.land/app";
const DEFAULT_PROD_RELAY_URL = "wss://api.naia.land";
const DEFAULT_DEV_RELAY_URL = "wss://api-dev.naia.land";

export function parseArgs(argv, env = process.env) {
	const envAllowAutoApprove =
		env?.NAIA_BRIDGE_ALLOW_AUTO_APPROVE === "1" ||
		env?.NAIA_BRIDGE_ALLOW_AUTO_APPROVE === "true";
	const envNoRelay =
		env?.NAIA_BRIDGE_NO_RELAY === "1" ||
		env?.NAIA_BRIDGE_NO_RELAY === "true";
	const envAllowedHosts = parseAllowedHostsEnv(env?.NAIA_BRIDGE_ALLOWED_HOSTS);
	const envOpenApp = env?.NAIA_BRIDGE_OPEN_APP === "1";
	const envWebDistDir = typeof env?.NAIA_BRIDGE_WEB_DIST_DIR === "string"
		? env.NAIA_BRIDGE_WEB_DIST_DIR.trim()
		: "";
	const opts = {
		subcommand: ["start", "setup", "stop", "status", "restart", "logs", "service", "open"].includes(argv[0]) ? argv[0] : "",
		explicitInteractive: false, explicitNoInteractive: false, configPath: "",
		hasExplicitRuntimeFlags: false, explicitFlags: {}, envOverrides: {},
		help: false, daemonWorker: false, serviceMode: false, background: false, force: false, json: false, follow: false, noDaemonLock: false, timeoutMs: 10000, lines: 50,
		host: "127.0.0.1",
		allowedHosts: [...envAllowedHosts],
		port: 3940,
		stateDir: "",
		workspaceAllow: [],
		sshAllow: [],
		originAllow: [],
		allowLanOpenAi: false,
		allowLanVoice: false,
		allowNonLoopbackBind: false,
		requireApproval: true,
		allowAutoApprove: envAllowAutoApprove,
		allowExec: false,
		allowBrowser: false,
		allowBrowserLoopbackPorts: [],
		browserCdpUrl: "",
		printReadyJson: false,
		appUrl: PROD_APP_URL,
		appUrlExplicit: false,
		webDistDir: envWebDistDir,
		offline: false,
		dev: false,
		open: undefined,
		appMode: envOpenApp,
		relayEnabled: !envNoRelay,
		relayUrl: "",
		accountToken: env?.NAIA_BRIDGE_ACCOUNT_TOKEN || "",
		deviceName: "",
		bridgeId: "",
		adaptersConfig: "",
		catalogUrl: env.NAIA_BRIDGE_CATALOG_URL || "",
	};

	if (["1", "true", "0", "false"].includes(env?.NAIA_BRIDGE_ALLOW_AUTO_APPROVE)) opts.envOverrides.allowAutoApprove = envAllowAutoApprove;
	if (["1", "true"].includes(env?.NAIA_BRIDGE_NO_RELAY)) {
		opts.envOverrides.relayEnabled = false;
	}
	if (env?.NAIA_BRIDGE_ALLOWED_HOSTS !== undefined && env.NAIA_BRIDGE_ALLOWED_HOSTS !== "") opts.envOverrides.allowedHosts = [...envAllowedHosts];
	let appUrlExplicit = false;
	let relayUrlExplicit = false;
	let relayExplicit = false;
	if (opts.subcommand === "service") {
		opts.serviceAction = argv[1];
		if (!["install", "uninstall", "enable", "disable", "start", "stop", "status"].includes(opts.serviceAction) && !argv.includes("--help") && !argv.includes("-h")) throw new Error("Usage: naia-bridge service <install|uninstall|enable|disable|start|stop|status>");
	}
	const startIndex = opts.subcommand === "service" && opts.serviceAction && !opts.serviceAction.startsWith("-") ? 2 : opts.subcommand ? 1 : 0;
	const fields = { "--host": "host", "--allow-host": "allowedHosts", "--port": "port", "--workspace-allow": "workspaceAllow", "--ssh-allow": "sshAllow", "--origin-allow": "originAllow", "--allow-lan-openai": "allowLanOpenAi", "--allow-lan-voice": "allowLanVoice", "--allow-non-loopback-bind": "allowNonLoopbackBind", "--require-approval": "requireApproval", "--no-require-approval": "requireApproval", "--allow-auto-approve": "allowAutoApprove", "--allow-exec": "allowExec", "--allow-browser": "allowBrowser", "--allow-browser-loopback-ports": "allowBrowserLoopbackPorts", "--browser-cdp-url": "browserCdpUrl", "--app-url": "appUrl", "--relay-url": "relayUrl", "--adapters-config": "adaptersConfig", "--open": "autoOpenBrowser", "--no-open": "autoOpenBrowser" };
	for (let i = startIndex; i < argv.length; i++) {
		const arg = argv[i];
		const next = argv[i + 1];
		if (arg.startsWith("--timeout-ms=")) {
			const value = arg.slice("--timeout-ms=".length);
			if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error("Invalid --timeout-ms value");
			opts.timeoutMs = Number(value);
			opts.hasExplicitRuntimeFlags = true;
			continue;
		}
		if (!["--interactive", "--no-interactive", "--config", "-h", "--help"].includes(arg)) opts.hasExplicitRuntimeFlags = true;
		switch (arg) {
			case "--print-url": opts.printUrl = true; break;
			case "--print": opts.printOnly = true; break;
			case "--enable": opts.enable = true; break;
			case "--start": opts.start = true; break;
			case "--purge": opts.purge = true; break;
			case "--daemon-worker": opts.daemonWorker = true; break;
			case "--service-mode": opts.serviceMode = true; break;
			case "--background": opts.background = true; break;
			case "--force": opts.force = true; break;
			case "--json": opts.json = true; break;
			case "--follow": opts.follow = true; break;
			case "--no-daemon-lock": opts.noDaemonLock = true; break;
			case "--timeout-ms":
			case "--lines": {
				if (!next || !/^\d+$/.test(next) || !Number.isSafeInteger(Number(next))) throw new Error(`Invalid ${arg} value`);
				if (arg === "--lines") opts.lines = Math.min(1000, Math.max(1, Number(next)));
				else opts.timeoutMs = Number(next);
				i++; break;
			}
			case "--interactive": opts.explicitInteractive = true; break;
			case "--no-interactive": opts.explicitNoInteractive = true; break;
			case "--config":
				if (!next || next.startsWith("-")) throw new Error("Missing --config value");
				opts.configPath = next; i += 1; break;
			case "--host":
				if (next !== undefined) {
					opts.host = next;
					i += 1;
				}
				break;
			case "--allow-host": {
				if (next === undefined || next.startsWith("-")) {
					throw new Error("Missing --allow-host value");
				}
				const normalized = normalizeAllowedHost(next);
				if (!normalized) {
					throw new Error(`Invalid --allow-host value: ${next}`);
				}
				if (!opts.allowedHosts.includes(normalized)) {
					opts.allowedHosts.push(normalized);
				}
				i += 1;
				break;
			}
			case "--port":
				if (next !== undefined) {
					const parsed = Number(next);
					if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
						throw new Error(`Invalid --port value: ${next}`);
					}
					opts.port = parsed;
					i += 1;
				}
				break;
			case "--state-dir":
				if (next !== undefined) {
					opts.stateDir = next;
					i += 1;
				}
				break;
			case "--workspace-allow":
				if (next !== undefined) {
					opts.workspaceAllow.push(next);
					i += 1;
				}
				break;
			case "--ssh-allow":
				if (next !== undefined) {
					opts.sshAllow.push(next);
					i += 1;
				}
				break;
			case "--origin-allow":
				if (next !== undefined) {
					opts.originAllow.push(next);
					i += 1;
				}
				break;
			case "--allow-lan-openai":
				opts.allowLanOpenAi = true;
				break;
			case "--allow-lan-voice":
				opts.allowLanVoice = true;
				break;
			case "--allow-non-loopback-bind":
				opts.allowNonLoopbackBind = true;
				break;
			case "-h":
			case "--help":
				opts.help = true;
				break;
			case "--require-approval":
				opts.requireApproval = true;
				break;
			case "--no-require-approval":
				opts.requireApproval = false;
				break;
			case "--allow-auto-approve":
				opts.allowAutoApprove = true;
				break;
			case "--allow-exec":
				opts.allowExec = true;
				break;
			case "--allow-browser":
				opts.allowBrowser = true;
				break;
			case "--allow-browser-loopback-ports":
				if (next !== undefined) {
					for (const part of next.split(",")) {
						const trimmed = part.trim();
						if (!trimmed) continue;
						const parsed = Number(trimmed);
						if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
							throw new Error(`Invalid --allow-browser-loopback-ports value: ${next}`);
						}
						opts.allowBrowserLoopbackPorts.push(parsed);
					}
					i += 1;
				}
				break;
			case "--browser-cdp-url":
				if (next !== undefined) {
					opts.browserCdpUrl = next;
					i += 1;
				}
				break;
			case "--print-ready-json":
				opts.printReadyJson = true;
				break;
			case "--app-url":
				if (next !== undefined) {
					opts.appUrl = validateHttpUrl(next);
					appUrlExplicit = true;
					opts.appUrlExplicit = true;
					i += 1;
				}
				break;
			case "--web-dist-dir":
				if (!next || next.startsWith("-")) {
					throw new Error("Missing --web-dist-dir value");
				}
				opts.webDistDir = next;
				i += 1;
				break;
			case "--offline":
				opts.offline = true;
				break;
			case "--relay":
				if (!envNoRelay) {
					opts.relayEnabled = true;
					opts.explicitFlags.relayEnabled = true;
					relayExplicit = true;
				}
				break;
			case "--dev":
				opts.dev = true;
				break;
			case "--open":
				opts.open = true;
				break;
			case "--no-open":
				opts.open = false;
				break;
			case "--app":
				opts.appMode = true;
				break;
			case "--no-app":
				opts.appMode = false;
				break;
			case "--relay-url":
				if (next !== undefined) {
					if (!envNoRelay) {
						opts.relayUrl = next;
						opts.relayEnabled = true;
						opts.explicitFlags.relayUrl = next;
						opts.explicitFlags.relayEnabled = true;
						relayUrlExplicit = true;
					}
					i += 1;
				}
				break;
			case "--no-relay":
				opts.relayEnabled = false;
				opts.relayUrl = "";
				opts.explicitFlags.relayEnabled = false;
				break;
			case "--account-token":
				if (!next || next.startsWith("-")) {
					throw new Error("Missing --account-token value");
				}
				opts.accountToken = next;
				i += 1;
				break;
			case "--device-name":
				if (!next || next.startsWith("-")) {
					throw new Error("Missing --device-name value");
				}
				opts.deviceName = next;
				i += 1;
				break;
			case "--bridge-id":
				if (next !== undefined) {
					opts.bridgeId = next;
					i += 1;
				}
				break;
			case "--adapters-config":
				if (next !== undefined) {
					opts.adaptersConfig = next;
					i += 1;
				}
				break;
			case "--catalog-url":
				if (next === undefined) {
					throw new Error("Missing value for --catalog-url");
				}
				opts.catalogUrl = validateCatalogUrl(next).toString();
				i += 1;
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
		const field = fields[arg];
		if (field && !(envNoRelay && arg === "--relay-url")) {
			const value = field === "autoOpenBrowser" ? opts.open : opts[field];
			const valueFlags = ["--host", "--allow-host", "--port", "--workspace-allow", "--ssh-allow", "--origin-allow", "--allow-browser-loopback-ports", "--browser-cdp-url", "--app-url", "--relay-url", "--adapters-config"];
			if (!valueFlags.includes(arg) || next !== undefined) opts.explicitFlags[field] = value;
			if (arg === "--relay-url" && next !== undefined) opts.explicitFlags.relayEnabled = true;
		}
	}

	if (opts.offline && !relayExplicit) {
		opts.relayEnabled = false;
		opts.relayUrl = "";
		opts.explicitFlags.relayEnabled = false;
		delete opts.explicitFlags.relayUrl;
	}
	if (opts.dev && !appUrlExplicit) {
		opts.appUrl = DEV_APP_URL;
	}
	if (opts.relayEnabled && !relayUrlExplicit) {
		opts.relayUrl = opts.dev ? DEFAULT_DEV_RELAY_URL : DEFAULT_PROD_RELAY_URL;
	} else if (!opts.relayEnabled) {
		opts.relayUrl = "";
	}
	if (!opts.stateDir) {
		// Dev keeps its own identity/pairing state so it never mixes with prod.
		const stateName = opts.dev ? "naia-bridge-dev" : "naia-bridge";
		const xdgState = process.env.XDG_STATE_HOME;
		opts.stateDir = xdgState
			? path.join(xdgState, stateName)
			: path.join(os.homedir(), ".local", "state", stateName);
	}
	return opts;
}

let daemonLock;
let daemonInstance;
function buildServiceManager(opts) {
	return createServiceManager({ nodeExecPath: process.execPath, bridgeEntryPath: fileURLToPath(import.meta.url), stateDir: opts.stateDir, configPath: opts.configPath ? path.resolve(opts.configPath) : undefined, dev: opts.dev, currentVersion: BRIDGE_VERSION, resolveRealPath: true, probeDaemonReachable: async () => {
		try { const s = await status(opts.stateDir); if (!s.running) return false; if (!s.host || !s.port) return true; return (await fetch(`http://${probeHostForUrl(s.host)}:${s.port}/health`, { signal: AbortSignal.timeout(500) })).ok; } catch { return false; }
	} });
}
export function finalizeEffectiveBridgeConfig(effective) {
	const next = { ...effective };
	if (!next.relayEnabled) {
		delete next.relayUrl;
	}
	return next;
}

export async function startBridgeServerWithPortFallback(
	createServerFn,
	serverOptions,
	{ explicitPort = false, stderr = process.stderr } = {},
) {
	if (explicitPort) {
		return await createServerFn(serverOptions);
	}
	const initialPort = serverOptions.port ?? 3940;
	const candidates = [initialPort];
	for (let p = initialPort + 1; p <= initialPort + 10; p += 1) {
		candidates.push(p);
	}
	candidates.push(0);

	for (let idx = 0; idx < candidates.length; idx += 1) {
		const candidatePort = candidates[idx];
		try {
			const handle = await createServerFn({ ...serverOptions, port: candidatePort });
			if (idx > 0) {
				stderr.write(
					`Port ${initialPort} is already in use; switched to http://${formatHostForUrl(handle.host)}:${handle.port}\n`,
				);
			}
			return handle;
		} catch (err) {
			if (err && err.code === "EADDRINUSE" && idx < candidates.length - 1) {
				continue;
			}
			throw err;
		}
	}
	throw new Error("Failed to bind bridge server port");
}

async function main() {
	if (process.argv[2] === "tool") { const { runShellToolCli } = await import("../dist/shell-tools-cli.js"); process.exitCode = await runShellToolCli(process.argv.slice(3)); return; }
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		process.stdout.write(formatHelpText());
		return;
	}
	if (opts.subcommand === "service") {
		const svc = buildServiceManager(opts);
		if (opts.serviceAction === "status") { const s = await svc.status(); console.log(opts.json ? JSON.stringify(s) : JSON.stringify(s, null, 2)); return; }
		const res = await svc.runAction(opts.serviceAction, { printOnly: opts.printOnly, enable: opts.enable, start: opts.start, purge: opts.purge });
		if (opts.json) console.log(JSON.stringify(res));
		else if (opts.printOnly) { if (res.definitionContent) console.log(res.definitionContent); for (const c of res.commands) console.log([c.file, ...c.args].map(x => JSON.stringify(x)).join(" ")); }
		else console.log(JSON.stringify({ action: res.action, backend: res.backend, definitionPath: res.definitionPath, ok: res.ok, error: res.error }, null, 2));
		if (!res.ok) { if (!opts.json) console.error(res.error); process.exitCode = 1; } return;
	}
	const managed = isManagedBackgroundMode(opts, process.env);
	if (opts.subcommand === "open") { await openDashboard(opts.stateDir, { printUrl: opts.printUrl, appMode: opts.appMode }); return; }
	if (opts.subcommand === "status") { const s = await status(opts.stateDir); console.log(opts.json ? JSON.stringify(publicStatus(s)) : JSON.stringify(publicStatus(s), null, 2)); process.exitCode = s.running ? 0 : 3; return; }
	if (opts.subcommand === "logs") { await logs(opts.stateDir, opts.lines, opts.follow); return; }
	if (opts.subcommand === "stop" || opts.subcommand === "restart") { await stop(opts.stateDir, opts.force, opts.timeoutMs); if (opts.subcommand === "stop") return; }
	if (opts.background) { await startBackground(opts.stateDir, process.argv.slice(2), fileURLToPath(import.meta.url)); return; }
	if (!opts.printReadyJson && !opts.noDaemonLock) {
		const acquired = await acquireDaemonLock(opts.stateDir, { probeStatus: async runtime => {
			const s = await status(opts.stateDir);
			if (!s.running || s.instanceId !== runtime.instanceId) return false;
			try { return (await fetch(`http://${probeHostForUrl(runtime.host)}:${runtime.port}/health`, { signal: AbortSignal.timeout(500) })).ok; } catch { return false; }
		} });
		if (acquired.status === "already_running") { const s = await status(opts.stateDir); console.log(`Already running: pid ${s.pid}, port ${s.port}, version ${s.version}${s.versionMismatch ? " (version mismatch; restart recommended)" : ""}`); return; }
		if (acquired.status !== "acquired") throw new Error(`Daemon lock: ${acquired.status}`);
		daemonLock = acquired.handle;
		daemonInstance = crypto.randomUUID();
	}
	const defaultConfigPath = resolveBridgeConfigPath({ dev: opts.dev });
	const targetConfigPath = opts.configPath ? path.resolve(opts.configPath) : defaultConfigPath;
	const candidate = !managed && !opts.configPath && process.stdin.isTTY && process.stdout.isTTY && !process.env.CI && !opts.printReadyJson && !opts.explicitNoInteractive && (opts.explicitInteractive || (!opts.subcommand && !opts.hasExplicitRuntimeFlags));
	let loaded;
	// The loader tightens permissions, so validate first to leave invalid files intact.
	async function readConfig() {
		let raw;
		try { raw = await fs.promises.readFile(targetConfigPath, "utf8"); }
		catch (error) { if (error.code === "ENOENT") return { exists: false, config: null }; throw error; }
		try { await validateBridgeConfig(JSON.parse(raw)); }
		catch (error) { throw new Error(`Invalid config: ${error instanceof SyntaxError ? "Invalid JSON" : error.message}`); }
		const result = await loadBridgeConfig(targetConfigPath);
		if (result.error) throw new Error(`Invalid config: ${result.error}`);
		if (result.warning) process.stderr.write(`${result.warning}\n`);
		return result;
	}
	if (opts.configPath) {
		loaded = await readConfig();
		if (!loaded.exists) throw new Error(`Config file not found: ${targetConfigPath}`);
	}
	const mode = managed ? "non_interactive" : resolveLaunchMode({ subcommand: opts.subcommand, stdinIsTTY: Boolean(process.stdin.isTTY), stdoutIsTTY: Boolean(process.stdout.isTTY), ciEnv: Boolean(process.env.CI), printReadyJson: opts.printReadyJson, explicitInteractive: opts.explicitInteractive, explicitNoInteractive: opts.explicitNoInteractive, configExists: opts.configPath ? Boolean(loaded?.exists) : Boolean(candidate && fs.existsSync(defaultConfigPath)), hasExplicitRuntimeFlags: opts.hasExplicitRuntimeFlags });
	if (mode !== "non_interactive" && !loaded) loaded = await readConfig();
	let savedConfig = loaded?.config;
	if (mode === "wizard") {
		const result = await runSetupWizard({ configPath: targetConfigPath, config: savedConfig ?? null });
		if (!result.saved) { if (daemonLock) { await releaseDaemonLock(daemonLock, { instanceId: daemonInstance }); daemonLock = null; } return; }
		savedConfig = result.config;
	}
	const defaults = { version: 1, host: opts.host, port: opts.port, allowNonLoopbackBind: opts.allowNonLoopbackBind, ...(opts.allowedHosts.length > 0 ? { allowedHosts: opts.allowedHosts } : {}), workspaceAllow: opts.workspaceAllow, sshAllow: opts.sshAllow, originAllow: opts.originAllow, requireApproval: opts.requireApproval, allowAutoApprove: false, allowExec: opts.allowExec, allowBrowser: opts.allowBrowser, allowBrowserLoopbackPorts: opts.allowBrowserLoopbackPorts, allowLanOpenAi: opts.allowLanOpenAi, voiceEnabled: true, allowLanVoice: opts.allowLanVoice, relayEnabled: opts.relayEnabled, ...(opts.relayUrl ? { relayUrl: opts.relayUrl } : {}), appUrl: opts.appUrl, autoOpenBrowser: false, updatedAt: new Date().toISOString() };
	const effective = finalizeEffectiveBridgeConfig(
		resolveEffectiveConfig({ mode, explicitConfigPath: opts.configPath || undefined, cliOverrides: opts.explicitFlags, envOverrides: opts.envOverrides, savedConfig, defaults }),
	);
	Object.assign(opts, effective);
	if (!effective.relayEnabled) opts.relayUrl = "";
	if (opts.explicitFlags.autoOpenBrowser !== undefined) opts.open = opts.explicitFlags.autoOpenBrowser;
	else if (savedConfig && (mode !== "non_interactive" || opts.configPath)) opts.open = effective.autoOpenBrowser;
	if (opts.webDistDir) {
		const resolvedWebDist = path.resolve(opts.webDistDir);
		let st;
		try {
			st = fs.statSync(resolvedWebDist);
		} catch {
			throw new Error(`Invalid --web-dist-dir "${opts.webDistDir}": directory not found`);
		}
		if (!st.isDirectory()) {
			throw new Error(`Invalid --web-dist-dir "${opts.webDistDir}": not a directory`);
		}
		const idxPath = path.join(resolvedWebDist, "index.html");
		if (!fs.existsSync(idxPath) || !fs.statSync(idxPath).isFile()) {
			throw new Error(`Invalid --web-dist-dir "${opts.webDistDir}": missing index.html`);
		}
		opts.webDistDir = resolvedWebDist;
	}
	const leaseManager = await LeaseManager.create({
		stateDir: opts.stateDir,
		fileName: "lease.json",
	});
	// R14: without --workspace-allow, use (and create) the default Documents/Naia folder.
	const ws = resolveEffectiveWorkspaceAllow(opts.workspaceAllow);
	opts.workspaceAllow = ws.workspaceAllow;
	const effectiveWorkspace = opts.workspaceAllow[0];
	const turnHooks = createTurnMemoryHooks({
		memoryStore: createFileMemoryStore({ stateDir: effectiveWorkspace }),
	});
	const controlToken = daemonLock ? await writeControlToken(opts.stateDir) : undefined;
	const identity = await loadOrCreateBridgeIdentity(opts.stateDir);
	const bridgeId = opts.bridgeId || identity.bridgeId;
	let relayClient = null;
	let controlShutdown = () => {};
	let runtimeState;
	const runtimeMode = opts.serviceMode || process.env.NAIA_BRIDGE_SERVICE_MODE === "1" ? "service" : opts.daemonWorker ? "background" : "foreground";
	const handle = await startBridgeServerWithPortFallback(
		createBridgeServer,
		{
			bridgeId,
			getRelayClient: () => relayClient,
			controlToken,
			...(controlToken ? { controlApiOptions: { serviceManager: buildServiceManager(opts), config: savedConfig ?? effective, runningConfig: effective, configPath: targetConfigPath, instanceId: daemonInstance, mode: runtimeMode, version: BRIDGE_VERSION, runningOverrides: { cli: opts.explicitFlags, env: opts.envOverrides }, getRelayClient: () => relayClient, shutdown: options => controlShutdown(options), onRebind: async (host, port) => { const base = `http://${probeHostForUrl(host)}:${port}`; relayClient?.setLocalBaseUrl(base); if (runtimeState) { runtimeState = { ...runtimeState, host, port, controlBaseUrl: base, dashboardUrl: `${base}/ui`, updatedAt: new Date().toISOString() }; await writeDaemonRuntimeState(opts.stateDir, runtimeState); } } } } : {}),
			host: opts.host,
			port: opts.port,
			initialSelectedModel: effective.selectedModel?.id,
			voiceEnabled: effective.voiceEnabled,
			localVoiceBaseUrl: effective.localVoiceBaseUrl,
			stateDir: opts.stateDir,
			workspaceDir: effectiveWorkspace,
			workspaceSource: ws.source,
			mcpStateDir: effectiveWorkspace,
			workspaceAllow: opts.workspaceAllow,
			sshAllow: opts.sshAllow,
			extraAllowedOrigins: opts.originAllow,
			allowLanOpenAi: opts.allowLanOpenAi,
			allowLanVoice: opts.allowLanVoice,
			allowNonLoopbackBind: opts.allowNonLoopbackBind,
			...(opts.allowedHosts?.length ? { allowedHosts: opts.allowedHosts } : {}),
			requireApproval: opts.requireApproval,
			allowAutoApprove: opts.allowAutoApprove,
			allowExec: opts.allowExec,
			allowBrowser: opts.allowBrowser,
			...(opts.allowBrowserLoopbackPorts.length > 0
				? { allowBrowserLoopbackPorts: opts.allowBrowserLoopbackPorts }
				: {}),
			leaseManager,
			turnHooks,
			...(opts.browserCdpUrl ? { browserCdpUrl: opts.browserCdpUrl } : {}),
			...(opts.adaptersConfig ? { adaptersConfigPath: opts.adaptersConfig } : {}),
			...(opts.catalogUrl ? { managedCatalogUrl: opts.catalogUrl } : {}),
			...(opts.webDistDir ? { webDistDir: opts.webDistDir } : {}),
		},
		{ explicitPort: opts.explicitFlags.port !== undefined },
	);

	const getCurrentBaseUrl = () =>
		`http://${formatHostForUrl(handle.host)}:${handle.port}`;
	const baseUrl = getCurrentBaseUrl();
	const controlBaseUrl = `http://${probeHostForUrl(handle.host)}:${handle.port}`;
	if (daemonLock) {
		const startedAt = new Date().toISOString();
		runtimeState = { version: 1, instanceId: daemonInstance, lockId: daemonLock.lockId, pid: process.pid, processStartMarker: await getProcessStartMarker(process.pid), bridgeVersion: BRIDGE_VERSION, protocolVersion: "control-api/v1", host: handle.host, port: handle.port, controlBaseUrl, dashboardUrl: `${controlBaseUrl}/ui`, controlTokenStorage: "file", controlTokenPath: path.join(opts.stateDir, "control.token"), configPath: targetConfigPath, startedAt, updatedAt: startedAt, mode: runtimeMode, dev: opts.dev };
		await writeDaemonRuntimeState(opts.stateDir, runtimeState);
	}
	if (effective.relayEnabled && opts.relayUrl) {
		const savedBinding = await loadAccountBinding(opts.stateDir);
		const effectiveAccountToken = opts.accountToken || savedBinding?.accountToken || undefined;
		const effectiveDeviceName = opts.deviceName || savedBinding?.deviceName || os.hostname();
		const effectivePlatform = savedBinding?.platform || "pc";
		relayClient = createRelayBridgeClient({
			relayUrl: opts.relayUrl,
			bridgeId,
			identity,
			...(effectiveAccountToken ? { accountToken: effectiveAccountToken, role: "auto" } : {}),
			deviceName: effectiveDeviceName,
			platform: effectivePlatform,
			pairingStore: handle.pairingStore,
			executionManager: handle.executionManager,
			turnHooks,
			workspaceAllow: opts.workspaceAllow,
			requireApproval: opts.requireApproval,
			approvalCoordinator: handle.approvalCoordinator,
			pairingCodeHash: hashPairingCode(handle.pairingCode),
			localBaseUrl: baseUrl,
		});
		relayClient.ready.catch(() => {});
		if (!opts.printReadyJson) {
			process.stderr.write(
				`naia-bridge outbound relay connecting to ${opts.relayUrl} (bridgeId=${bridgeId}${effectiveAccountToken ? ", account=bound" : ""})\n`,
			);
		}
	}

	const effectiveAppUrl =
		opts.webDistDir && (!opts.appUrlExplicit || opts.offline)
			? `http://127.0.0.1:${handle.port}/app`
			: opts.appUrl;

	const buildCurrentConnectUrl = (code) =>
		buildBridgeConnectUrl(
			relayClient
				? {
						appUrl: effectiveAppUrl,
						relayUrl: opts.relayUrl,
						bridgeId: relayClient.bridgeId,
						pairingCode: code,
					}
				: {
						appUrl: effectiveAppUrl,
						baseUrl: getCurrentBaseUrl(),
						pairingCode: code,
					},
		);
	const connectUrl = buildCurrentConnectUrl(handle.pairingCode);

	if (opts.printReadyJson) {
		process.stdout.write(
			`${JSON.stringify({
				type: "ready",
				version: BRIDGE_VERSION,
				host: handle.host,
				port: handle.port,
				pairingCode: handle.pairingCode,
				connectUrl,
				workspace: {
					count: opts.workspaceAllow.length,
					first: opts.workspaceAllow[0] ?? null,
					source: ws.source,
				},
				bridgeId: relayClient?.bridgeId ?? bridgeId,
			})}\n`,
		);
	} else {
		process.stderr.write(
			`naia-bridge v${BRIDGE_VERSION} listening on ${baseUrl}\n`,
		);
		const startupBootstrapCode = !managed && typeof handle.mintStartupBootstrapCode === "function"
			? handle.mintStartupBootstrapCode(10 * 60 * 1000)
			: null;
		process.stderr.write(
			`Dashboard URL: ${controlBaseUrl}/ui${startupBootstrapCode ? `#bootstrap=${startupBootstrapCode}` : ""}\n`,
		);
		process.stderr.write(`Workspace (${ws.source}): ${opts.workspaceAllow[0]}\n`);
		if (!managed) {
			process.stderr.write(`Connect URL: ${connectUrl}\n`);
			process.stderr.write(`Pairing code (10m TTL, single-use): ${handle.pairingCode}\n`);
			process.stderr.write(
				"Tip: Click Connect URL above to pair in 1 click, or open Dashboard URL and click '나이아 웹셸 바로 열기 · 연결'.\n",
			);
		}
	}

	const shouldAutoOpen = !managed && (
		opts.open === true ||
		(opts.open !== false && mode === "non_interactive" &&
			!opts.printReadyJson &&
			Boolean(process.stderr.isTTY || process.stdout.isTTY) &&
			!process.env.CI));
	if (shouldAutoOpen) {
		try {
			openUrlInBrowser(connectUrl, { appMode: opts.appMode });
		} catch {
			// Best-effort: never crash the daemon when no browser is available.
		}
	}

	let shuttingDown = false;
	let consoleHandle = null;
	const shutdown = async (controlOptions = {}) => {
		if (shuttingDown) return;
		shuttingDown = true;
		consoleHandle?.dispose();
		await drainAndRelease(handle, relayClient ?? undefined, async () => {
			if (daemonLock) { await releaseDaemonLock(daemonLock, { instanceId: daemonInstance }); daemonLock = null; }
		}, controlOptions.graceMs);
		if (controlOptions.restart) { try { await startBackground(opts.stateDir, process.argv.slice(2).filter(arg => arg !== "--daemon-worker"), fileURLToPath(import.meta.url)); } catch (error) { process.stderr.write(`Restart failed: ${error instanceof Error ? error.message : String(error)}\n`); process.exit(1); } }
		process.exit(0);
	};
	controlShutdown = shutdown;

	process.on("SIGINT", () => {
		if (shuttingDown) {
			handle.executionManager.abortAll();
			relayClient?.abortInFlight();
			consoleHandle?.dispose();
			process.exit(130);
		}
		void shutdown();
	});
	process.on("SIGTERM", () => void shutdown());
	if (mode !== "non_interactive") {
		consoleHandle = startLiveConsole({ config: effective, configPath: targetConfigPath, stateDir: opts.stateDir, baseUrl, version: BRIDGE_VERSION, bridgeId, listenHost: handle.host, listenPort: handle.port, getListenHost: () => handle.host, getListenPort: () => handle.port, updateRuntimeConfig: handle.updateRuntimeConfig, relayClient: relayClient ?? undefined, pairingStore: handle.pairingStore, pairingCode: handle.pairingCode, connectUrl, buildConnectUrl: buildCurrentConnectUrl, activeTurns: () => handle.executionManager.activeCount(), leaseMode: () => resolveConsoleLeaseMode({ bridgeId, relayClient, leaseManager }), onQuit: shutdown, saveConfig: saveBridgeConfig });
	}

	// [M8] In sidecar mode (or piped stdin), exit cleanly when stdin reaches EOF
	if (managed) { process.on("SIGHUP", () => {}); } else if (opts.printReadyJson || !process.stdin.isTTY) {
		process.stdin.resume();
		process.stdin.on("end", () => void shutdown());
		process.stdin.on("close", () => void shutdown());
	}
}

function isDirectExecution() {
	if (!process.argv[1]) return false;
	try {
		return (
			fs.realpathSync(path.resolve(process.argv[1])) ===
			fs.realpathSync(fileURLToPath(import.meta.url))
		);
	} catch {
		return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
	}
}

if (isDirectExecution()) {
	main().catch(async (err) => {
		if (daemonLock) await releaseDaemonLock(daemonLock, { instanceId: daemonInstance }).catch(() => {});
		process.stderr.write(
			`naia-bridge fatal: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exit(1);
	});
}
