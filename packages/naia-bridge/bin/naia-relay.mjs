#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	createAccountRequestVerifier,
	createRelayServer,
	FileMasterEpochStore,
	validateAccountVerifyUrl,
	validatePublicRelayUrl,
} from "../dist/index.js";

export function parseRelayArgs(argv, env = process.env) {
	const opts = {
		host: "127.0.0.1",
		port: 3941,
		originAllow: [],
		trustProxyCidrs: [],
		maxFrameBytes: undefined,
		maxClientsPerBridge: undefined,
		accountVerifyUrl: undefined,
		publicRelayUrl: undefined,
		epochStoreFile: undefined,
		printReadyJson: false,
	};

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
			case "--origin-allow":
				if (next !== undefined) {
					opts.originAllow.push(next);
					i += 1;
				}
				break;
			case "--trust-proxy-cidrs":
			case "--trust-proxy-cidr":
				if (next !== undefined) {
					for (const part of next.split(",")) {
						const trimmed = part.trim();
						if (trimmed) opts.trustProxyCidrs.push(trimmed);
					}
					i += 1;
				}
				break;
			case "--max-frame-bytes":
				if (next !== undefined) {
					const parsed = Number(next);
					if (!Number.isInteger(parsed) || parsed <= 0) {
						throw new Error(`Invalid --max-frame-bytes value: ${next}`);
					}
					opts.maxFrameBytes = parsed;
					i += 1;
				}
				break;
			case "--max-clients-per-bridge":
				if (next !== undefined) {
					const parsed = Number(next);
					if (!Number.isInteger(parsed) || parsed <= 0) {
						throw new Error(`Invalid --max-clients-per-bridge value: ${next}`);
					}
					opts.maxClientsPerBridge = parsed;
					i += 1;
				}
				break;
			case "--account-verify-url":
				if (next === undefined) {
					throw new Error("Missing value for --account-verify-url");
				}
				opts.accountVerifyUrl = next;
				i += 1;
				break;
			case "--public-relay-url":
				if (next === undefined) {
					throw new Error("Missing value for --public-relay-url");
				}
				opts.publicRelayUrl = next;
				i += 1;
				break;
			case "--epoch-store-file":
				if (next === undefined) {
					throw new Error("Missing value for --epoch-store-file");
				}
				opts.epochStoreFile = next;
				i += 1;
				break;
			case "--print-ready-json":
				opts.printReadyJson = true;
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	if (opts.accountVerifyUrl === undefined) {
		const envVerifyUrl = env?.NAIA_RELAY_ACCOUNT_VERIFY_URL;
		if (typeof envVerifyUrl === "string" && envVerifyUrl.trim().length > 0) {
			opts.accountVerifyUrl = envVerifyUrl;
		}
	}
	if (opts.publicRelayUrl === undefined) {
		const envPublicUrl = env?.NAIA_RELAY_PUBLIC_URL;
		if (typeof envPublicUrl === "string" && envPublicUrl.trim().length > 0) {
			opts.publicRelayUrl = envPublicUrl;
		}
	}
	if (opts.epochStoreFile === undefined) {
		const envEpochFile = env?.NAIA_RELAY_EPOCH_STORE_FILE;
		if (typeof envEpochFile === "string" && envEpochFile.trim().length > 0) {
			opts.epochStoreFile = envEpochFile;
		}
	}

	if (opts.accountVerifyUrl !== undefined) {
		opts.accountVerifyUrl = validateAccountVerifyUrl(opts.accountVerifyUrl);
	}
	if (opts.publicRelayUrl !== undefined) {
		opts.publicRelayUrl = validatePublicRelayUrl(opts.publicRelayUrl);
	}
	if (opts.epochStoreFile !== undefined) {
		const trimmedPath = opts.epochStoreFile.trim();
		if (trimmedPath.length === 0 || trimmedPath.includes("\0")) {
			throw new Error("Invalid --epoch-store-file value");
		}
		opts.epochStoreFile = path.resolve(trimmedPath);
	}

	return opts;
}

async function main() {
	const opts = parseRelayArgs(process.argv.slice(2));
	const verifyAccountRequest = opts.accountVerifyUrl
		? createAccountRequestVerifier(opts.accountVerifyUrl)
		: undefined;
	let masterEpochStore;
	if (opts.epochStoreFile) {
		masterEpochStore = new FileMasterEpochStore(opts.epochStoreFile);
		// Fail closed on startup if the configured epoch store path is corrupt or unreadable.
		masterEpochStore.getEpoch("__startup_check__");
	}

	const handle = await createRelayServer({
		host: opts.host,
		port: opts.port,
		extraAllowedOrigins: opts.originAllow,
		...(opts.trustProxyCidrs.length > 0 ? { trustProxyCidrs: opts.trustProxyCidrs } : {}),
		...(opts.maxFrameBytes !== undefined ? { maxFrameBytes: opts.maxFrameBytes } : {}),
		...(opts.maxClientsPerBridge !== undefined
			? { maxClientsPerBridge: opts.maxClientsPerBridge }
			: {}),
		...(verifyAccountRequest ? { verifyAccountRequest } : {}),
		...(opts.publicRelayUrl ? { publicRelayUrl: opts.publicRelayUrl } : {}),
		...(masterEpochStore ? { masterEpochStore } : {}),
	});

	if (opts.printReadyJson) {
		process.stdout.write(
			`${JSON.stringify({
				type: "ready",
				host: handle.host,
				port: handle.port,
				url: handle.url,
			})}\n`,
		);
	} else {
		process.stderr.write(`naia-relay listening on ${handle.url}\n`);
	}

	let shuttingDown = false;
	const shutdown = async () => {
		if (shuttingDown) return;
		shuttingDown = true;
		await handle.close();
		process.exit(0);
	};

	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());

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
			`naia-relay fatal: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exit(1);
	});
}
