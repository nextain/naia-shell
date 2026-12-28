import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LOG_PATH = resolve(homedir(), ".naia", "logs", "naia.log");
const SESSION_MARKER = "[Naia] === Session started ===";
const HANDSHAKE_MARKER = "[Naia] agent-core gRPC @";
const NODE_MARKER = "[Naia] node = ";
const BGM_READY_MARKER = "[Naia] BGM server ready @";
const WEB_CORE_ACTIVE_MARKER = "[Naia] Desktop Web+Bridge core active";
const BRIDGE_READY_MARKER = "[Naia] naia-bridge sidecar ready @http://127.0.0.1:";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function stripWinVerbatim(p) {
	return typeof p === "string" ? p.replace(/^\\\\\?\\/, "") : p;
}

export function formatLogTail(logPath, maxLines = 25) {
	if (!logPath || !existsSync(logPath)) {
		return "(naia.log 없음)";
	}
	try {
		const lines = readFileSync(logPath, "utf8")
			.split(/\r?\n/)
			.filter((line) => line.length > 0);
		if (lines.length === 0) {
			return "(naia.log 비어 있음)";
		}
		return lines.slice(-maxLines).join("\n");
	} catch (error) {
		return `(naia.log 읽기 실패: ${error instanceof Error ? error.message : String(error)})`;
	}
}

export function inspectInstalledSession(
	logText,
	resourceDir,
	minimumPriorSessions = 0,
	{ mode = "auto" } = {},
) {
	const lines = logText.split(/\r?\n/);
	let sessionStart = -1;
	let sessionCount = 0;
	for (let index = 0; index < lines.length; index += 1) {
		if (lines[index].includes(SESSION_MARKER)) {
			sessionStart = index;
			sessionCount += 1;
		}
	}
	if (sessionStart < 0 || sessionCount <= minimumPriorSessions) {
		return { ok: false, reason: "이번 실행의 새 session marker 없음" };
	}

	const session = lines.slice(sessionStart + 1);
	const webCoreActive = session.some((line) =>
		line.includes(WEB_CORE_ACTIVE_MARKER),
	);
	const effectiveMode =
		mode === "web-core" || (mode === "auto" && webCoreActive)
			? "web-core"
			: "legacy";

	const nodePaths = session
		.filter((line) => line.includes(NODE_MARKER))
		.map((line) =>
			line.slice(line.indexOf(NODE_MARKER) + NODE_MARKER.length).trim(),
		);
	const root = resolve(stripWinVerbatim(resourceDir));
	const isBundledNode = (nodePath) => {
		const normalized = stripWinVerbatim(nodePath);
		if (!isAbsolute(normalized)) return false;
		const rel = relative(root, resolve(normalized));
		return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
	};

	if (effectiveMode === "web-core") {
		const bridgeReady = session.some((line) =>
			line.includes(BRIDGE_READY_MARKER),
		);
		if (!webCoreActive) {
			return {
				ok: false,
				reason: "Desktop Web+Bridge core active 로그 없음",
				nodePaths,
			};
		}
		if (!bridgeReady) {
			return {
				ok: false,
				reason: "naia-bridge sidecar readiness 없음",
				nodePaths,
			};
		}
		if (nodePaths.length < 1) {
			return {
				ok: false,
				reason: `node 관측 줄 ${nodePaths.length}개(<1)`,
				nodePaths,
			};
		}
		if (!nodePaths.every(isBundledNode)) {
			return {
				ok: false,
				reason: `번들 밖 node 사용: ${nodePaths.join(", ")}`,
				nodePaths,
			};
		}
		return { ok: true, mode: "web-core", nodePaths };
	}

	const handshake = session.some((line) => line.includes(HANDSHAKE_MARKER));
	const bgmReady = session.some((line) => line.includes(BGM_READY_MARKER));
	const allBundled =
		nodePaths.length >= 2 && nodePaths.every(isBundledNode);

	if (!handshake)
		return { ok: false, reason: "agent-core gRPC handshake 없음" };
	if (!bgmReady)
		return { ok: false, reason: "BGM sidecar readiness 없음" };
	if (nodePaths.length < 2) {
		return {
			ok: false,
			reason: `node 관측 줄 ${nodePaths.length}개(<2)`,
			nodePaths,
		};
	}
	if (!allBundled) {
		return {
			ok: false,
			reason: `번들 밖 node 사용: ${nodePaths.join(", ")}`,
			nodePaths,
		};
	}
	return { ok: true, mode: "legacy", nodePaths };
}

export async function verifyInstalledSmoke({
	binary,
	resourceDir,
	timeoutMs = 120_000,
	logPath = LOG_PATH,
	mode = "auto",
}) {
	if (!existsSync(binary)) {
		throw new Error(`[installed-smoke] 바이너리 없음: ${binary}`);
	}
	const priorSessions = existsSync(logPath)
		? readFileSync(logPath, "utf8")
				.split(/\r?\n/)
				.filter((line) => line.includes(SESSION_MARKER)).length
		: 0;
	const child = spawn(binary, [], {
		cwd: dirname(binary),
		env: { ...process.env },
		stdio: "ignore",
		windowsHide: true,
		detached: process.platform !== "win32",
	});
	const deadline = Date.now() + timeoutMs;
	let lastReason = "로그 대기 중";
	try {
		while (Date.now() < deadline) {
			if (existsSync(logPath)) {
				const result = inspectInstalledSession(
					readFileSync(logPath, "utf8"),
					resourceDir,
					priorSessions,
					{ mode },
				);
				if (result.ok) return result;
				lastReason = result.reason;
				const minNodes = mode === "web-core" ? 1 : 2;
				if (
					result.nodePaths?.length >= minNodes &&
					lastReason.startsWith("번들 밖")
				) {
					throw new Error(`[installed-smoke] ${lastReason}`);
				}
			}
			if (child.exitCode !== null) {
				const tail = formatLogTail(logPath);
				throw new Error(
					`[installed-smoke] 프로세스 조기 종료 code=${child.exitCode}: ${lastReason}\n--- naia.log tail ---\n${tail}`,
				);
			}
			await sleep(1_000);
		}
		const tail = formatLogTail(logPath);
		throw new Error(
			`[installed-smoke] ${timeoutMs}ms timeout: ${lastReason}\n--- naia.log tail ---\n${tail}`,
		);
	} finally {
		if (child.exitCode === null) {
			if (process.platform === "win32") {
				spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
					stdio: "ignore",
					windowsHide: true,
				});
			} else {
				try {
					process.kill(-child.pid, "SIGTERM");
				} catch {
					child.kill("SIGTERM");
				}
			}
		}
	}
}

function parseArgs(argv) {
	const values = {};
	for (let index = 0; index < argv.length; index += 2) {
		const key = argv[index]?.replace(/^--/, "");
		const value = argv[index + 1];
		if (!key || value === undefined) {
			throw new Error(
				"usage: node scripts/verify-installed-smoke.mjs --binary <path> --resource-dir <path> [--timeout-ms <ms>] [--mode <auto|legacy|web-core>]",
			);
		}
		values[key] = value;
	}
	return values;
}

const invoked = process.argv[1]
	? pathToFileURL(resolve(process.argv[1])).href
	: "";
if (invoked === import.meta.url) {
	const args = parseArgs(process.argv.slice(2));
	verifyInstalledSmoke({
		binary: resolve(args.binary),
		resourceDir: resolve(args["resource-dir"]),
		timeoutMs: args["timeout-ms"]
			? Number.parseInt(args["timeout-ms"], 10)
			: undefined,
		mode: args.mode ?? "auto",
	})
		.then((result) => {
			console.log(
				`[installed-smoke] PASS handshake + bundled node ${result.nodePaths.length}줄`,
			);
		})
		.catch((error) => {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		});
}
