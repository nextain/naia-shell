#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	BRIDGE_VERSION,
	buildBridgeConnectUrl,
	createBridgeServer,
	createFileMemoryStore,
	createRelayBridgeClient,
	createTurnMemoryHooks,
	hashPairingCode,
	openUrlInBrowser,
	resolveEffectiveWorkspaceAllow,
	validateHttpUrl,
	LeaseManager,
	loadOrCreateBridgeIdentity,
} from "../dist/index.js";

export function formatHostForUrl(host) {
	if (typeof host === "string" && host.includes(":") && !host.startsWith("[")) {
		return `[${host}]`;
	}
	return host;
}

export function formatHelpText() {
	return [
		"Usage: naia-bridge [start] [options]",
		"",
		"Options:",
		"  --host <host>                        Bind host (default: 127.0.0.1)",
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
		"  --dev                                Dev mode: Connect URL defaults to https://dev.naia.land/app and",
		"                                       state lives in a separate naia-bridge-dev directory",
		"                                       (--app-url / --state-dir still win when given)",
		"  --open                               Open the Connect URL in the browser",
		"  --no-open                            Never open the browser automatically",
		"  --relay-url <url>                    Outbound relay WebSocket URL",
		"  --bridge-id <id>                     Explicit bridge ID for relay mode",
		"  --adapters-config <path>             Path to declarative CLI adapters JSON",
		"  -h, --help                           Show this help message and exit",
		"",
	].join("\n");
}

const PROD_APP_URL = "https://www.naia.land/app";
const DEV_APP_URL = "https://dev.naia.land/app";

export function parseArgs(argv, env = process.env) {
	const envAllowAutoApprove =
		env?.NAIA_BRIDGE_ALLOW_AUTO_APPROVE === "1" ||
		env?.NAIA_BRIDGE_ALLOW_AUTO_APPROVE === "true";
	const opts = {
		help: false,
		host: "127.0.0.1",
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
		dev: false,
		open: undefined,
		relayUrl: "",
		bridgeId: "",
		adaptersConfig: "",
	};

	let appUrlExplicit = false;
	const startIndex = argv[0] === "start" ? 1 : 0;
	for (let i = startIndex; i < argv.length; i++) {
		const arg = argv[i];
		const next = argv[i + 1];
		switch (arg) {
			case "--host":
				if (next !== undefined) {
					opts.host = next;
					i += 1;
				}
				break;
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
					i += 1;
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
			case "--relay-url":
				if (next !== undefined) {
					opts.relayUrl = next;
					i += 1;
				}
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
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	if (opts.dev && !appUrlExplicit) {
		opts.appUrl = DEV_APP_URL;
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

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		process.stdout.write(formatHelpText());
		return;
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
	const handle = await createBridgeServer({
		host: opts.host,
		port: opts.port,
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
	});

	const baseUrl = `http://${formatHostForUrl(handle.host)}:${handle.port}`;
	let relayClient = null;
	if (opts.relayUrl) {
		const identity = await loadOrCreateBridgeIdentity(opts.stateDir);
		const bridgeId = opts.bridgeId || identity.bridgeId;
		relayClient = createRelayBridgeClient({
			relayUrl: opts.relayUrl,
			bridgeId,
			identity,
			pairingStore: handle.pairingStore,
			executionManager: handle.executionManager,
			turnHooks,
			workspaceAllow: opts.workspaceAllow,
			requireApproval: opts.requireApproval,
			approvalCoordinator: handle.approvalCoordinator,
			pairingCodeHash: hashPairingCode(handle.pairingCode),
			localBaseUrl: baseUrl,
		});
		if (!opts.printReadyJson) {
			process.stderr.write(
				`naia-bridge outbound relay connecting to ${opts.relayUrl} (bridgeId=${bridgeId})\n`,
			);
		}
	}

	const connectUrl = buildBridgeConnectUrl(
		opts.relayUrl
			? {
					appUrl: opts.appUrl,
					relayUrl: opts.relayUrl,
					bridgeId: relayClient ? relayClient.bridgeId : opts.bridgeId,
					pairingCode: handle.pairingCode,
				}
			: {
					appUrl: opts.appUrl,
					baseUrl,
					pairingCode: handle.pairingCode,
				},
	);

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
				...(relayClient ? { bridgeId: relayClient.bridgeId } : {}),
			})}\n`,
		);
	} else {
		process.stderr.write(
			`naia-bridge v${BRIDGE_VERSION} listening on ${baseUrl}\n`,
		);
		process.stderr.write(`Workspace (${ws.source}): ${opts.workspaceAllow[0]}\n`);
		process.stderr.write(`Connect URL: ${connectUrl}\n`);
		process.stderr.write(`Pairing code (10m TTL, single-use): ${handle.pairingCode}\n`);
	}

	const shouldAutoOpen =
		opts.open === true ||
		(opts.open !== false &&
			!opts.printReadyJson &&
			Boolean(process.stderr.isTTY || process.stdout.isTTY) &&
			!process.env.CI);
	if (shouldAutoOpen) {
		try {
			openUrlInBrowser(connectUrl);
		} catch {
			// Best-effort: never crash the daemon when no browser is available.
		}
	}

	let shuttingDown = false;
	const shutdown = async () => {
		if (shuttingDown) return;
		shuttingDown = true;
		if (relayClient) {
			await relayClient.close();
		}
		await handle.close();
		process.exit(0);
	};

	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());

	// [M8] In sidecar mode (or piped stdin), exit cleanly when stdin reaches EOF
	if (opts.printReadyJson || !process.stdin.isTTY) {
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
	main().catch((err) => {
		process.stderr.write(
			`naia-bridge fatal: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exit(1);
	});
}
