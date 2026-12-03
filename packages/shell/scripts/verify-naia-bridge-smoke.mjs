#!/usr/bin/env node
/**
 * Runtime smoke gate for the bundled `naia-bridge` sidecar.
 *
 * Launches `<node> <entry> --host 127.0.0.1 --port 0 --print-ready-json --state-dir <tmp>`,
 * verifies the first stdout JSON line reports `type === "ready"` on loopback with
 * an ephemeral port and 6-digit pairingCode, closes stdin (EOF), and asserts clean exit 0.
 * Raw pairingCode values are never printed to stdout/stderr.
 */
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function parseReadyLine(line) {
	const trimmed = String(line ?? "").trim();
	if (!trimmed) {
		throw new Error("[naia-bridge-smoke] empty ready JSON line");
	}
	let parsed;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		throw new Error("[naia-bridge-smoke] invalid ready JSON output");
	}
	if (parsed?.type !== "ready") {
		throw new Error(
			`[naia-bridge-smoke] expected ready payload type="ready", got ${JSON.stringify(parsed?.type)}`,
		);
	}
	if (
		parsed.host !== "127.0.0.1" &&
		parsed.host !== "localhost" &&
		parsed.host !== "::1"
	) {
		throw new Error(
			`[naia-bridge-smoke] non-loopback host in ready payload: ${JSON.stringify(parsed.host)}`,
		);
	}
	if (
		!Number.isInteger(parsed.port) ||
		parsed.port <= 0 ||
		parsed.port > 65535
	) {
		throw new Error(
			`[naia-bridge-smoke] invalid ephemeral port in ready payload: ${JSON.stringify(parsed.port)}`,
		);
	}
	if (
		typeof parsed.pairingCode !== "string" ||
		!/^\d{6}$/.test(parsed.pairingCode)
	) {
		throw new Error(
			"[naia-bridge-smoke] ready payload missing valid 6-digit pairingCode",
		);
	}
	return parsed;
}

export async function verifyNaiaBridgeSmoke({
	nodeBin,
	entryScript,
	stateDir,
	timeoutMs = 15_000,
}) {
	if (!nodeBin) {
		throw new Error("[naia-bridge-smoke] --node is required");
	}
	if (!entryScript || !existsSync(entryScript)) {
		throw new Error(
			`[naia-bridge-smoke] entry script not found: ${entryScript}`,
		);
	}

	const ownTempDir = !stateDir;
	const resolvedStateDir = stateDir
		? resolve(stateDir)
		: mkdtempSync(resolve(tmpdir(), "naia-bridge-smoke-"));
	mkdirSync(resolvedStateDir, { recursive: true });

	try {
		return await new Promise((resolvePromise, rejectPromise) => {
			let settled = false;
			let stdoutBuf = "";
			let stderrBuf = "";
			let readyPayload = null;

			const child = spawn(
				nodeBin,
				[
					entryScript,
					"--host",
					"127.0.0.1",
					"--port",
					"0",
					"--print-ready-json",
					"--state-dir",
					resolvedStateDir,
				],
				{
					stdio: ["pipe", "pipe", "pipe"],
					windowsHide: true,
					shell: false,
				},
			);

			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				try {
					child.kill();
				} catch {
					// ignore cleanup error
				}
				rejectPromise(
					new Error(
						`[naia-bridge-smoke] timeout after ${timeoutMs}ms (ready=${Boolean(readyPayload)}, stderr=${stderrBuf.trim()})`,
					),
				);
			}, timeoutMs);

			const finishErr = (err) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				try {
					if (child.exitCode === null) child.kill();
				} catch {
					// ignore cleanup error
				}
				rejectPromise(err);
			};

			child.on("error", (err) => {
				finishErr(
					new Error(
						`[naia-bridge-smoke] failed to spawn sidecar: ${err.message}`,
					),
				);
			});

			child.stderr.on("data", (chunk) => {
				stderrBuf += chunk.toString("utf8");
			});

			child.stdout.on("data", (chunk) => {
				if (readyPayload || settled) return;
				stdoutBuf += chunk.toString("utf8");
				const nl = stdoutBuf.indexOf("\n");
				if (nl === -1) return;
				const firstLine = stdoutBuf.slice(0, nl);
				try {
					readyPayload = parseReadyLine(firstLine);
				} catch (err) {
					finishErr(err);
					return;
				}
				// Trigger clean stdin-EOF shutdown.
				child.stdin.end();
			});

			child.on("close", (code, signal) => {
				if (settled) return;
				clearTimeout(timer);
				if (!readyPayload) {
					settled = true;
					rejectPromise(
						new Error(
							`[naia-bridge-smoke] process exited before ready JSON (code=${code}, signal=${signal}, stderr=${stderrBuf.trim()})`,
						),
					);
					return;
				}
				if (code !== 0) {
					settled = true;
					rejectPromise(
						new Error(
							`[naia-bridge-smoke] sidecar did not exit cleanly after stdin EOF (code=${code}, signal=${signal}, stderr=${stderrBuf.trim()})`,
						),
					);
					return;
				}
				settled = true;
				resolvePromise({
					ready: readyPayload,
					exitCode: code,
					stderr: stderrBuf.trim(),
				});
			});
		});
	} finally {
		if (ownTempDir) {
			rmSync(resolvedStateDir, { recursive: true, force: true });
		}
	}
}

function parseCliArgs(argv) {
	const values = {};
	for (let i = 0; i < argv.length; i += 2) {
		const key = argv[i]?.replace(/^--/, "");
		const value = argv[i + 1];
		if (!key || value === undefined) {
			throw new Error(
				"usage: node scripts/verify-naia-bridge-smoke.mjs --node <path> --entry <path> [--state-dir <path>] [--timeout-ms <ms>]",
			);
		}
		values[key] = value;
	}
	return values;
}

function safeRealpath(p) {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
}

const invoked = process.argv[1]
	? pathToFileURL(safeRealpath(resolve(process.argv[1]))).href
	: "";
if (invoked === import.meta.url) {
	const args = parseCliArgs(process.argv.slice(2));
	verifyNaiaBridgeSmoke({
		nodeBin: args.node,
		entryScript: resolve(args.entry),
		stateDir: args["state-dir"],
		timeoutMs: args["timeout-ms"]
			? Number.parseInt(args["timeout-ms"], 10)
			: undefined,
	})
		.then((result) => {
			console.log(
				`[naia-bridge-smoke] PASS type=${result.ready.type} host=${result.ready.host} port=${result.ready.port} exit=${result.exitCode}`,
			);
		})
		.catch((err) => {
			console.error(err instanceof Error ? err.message : err);
			process.exitCode = 1;
		});
}
