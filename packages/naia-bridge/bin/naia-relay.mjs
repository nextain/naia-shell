#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRelayServer } from "../dist/index.js";

export function parseRelayArgs(argv) {
	const opts = {
		host: "127.0.0.1",
		port: 3941,
		originAllow: [],
		trustProxyCidrs: [],
		maxFrameBytes: undefined,
		maxClientsPerBridge: undefined,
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
			case "--print-ready-json":
				opts.printReadyJson = true;
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	return opts;
}

async function main() {
	const opts = parseRelayArgs(process.argv.slice(2));
	const handle = await createRelayServer({
		host: opts.host,
		port: opts.port,
		extraAllowedOrigins: opts.originAllow,
		...(opts.trustProxyCidrs.length > 0 ? { trustProxyCidrs: opts.trustProxyCidrs } : {}),
		...(opts.maxFrameBytes !== undefined ? { maxFrameBytes: opts.maxFrameBytes } : {}),
		...(opts.maxClientsPerBridge !== undefined
			? { maxClientsPerBridge: opts.maxClientsPerBridge }
			: {}),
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
