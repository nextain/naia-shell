import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const BRIDGE_BIN = path.join(REPO_ROOT, "packages/naia-bridge/bin/naia-bridge.mjs");

export interface BridgeReadyPayload {
	type: "ready";
	host: string;
	port: number;
	pairingCode: string;
}

export interface CliInvocationRecord {
	timestamp: number;
	adapterTag: string;
	argv: string[];
	resumeSessionId: string | null;
	sessionId: string;
	prompt: string;
}

export interface RealBridgeHarness {
	tmpRoot: string;
	stateDir: string;
	workspaceDir: string;
	invocationsLogPath: string;
	sessionsFilePath: string;
	host: string;
	port: number;
	baseUrl: string;
	pairingCode: string;
	readInvocations: () => Promise<CliInvocationRecord[]>;
	restart: () => Promise<{ baseUrl: string; port: number; pairingCode: string }>;
	stop: () => Promise<void>;
	cleanup: () => Promise<void>;
}

/**
 * Generates a deterministic Node.js CLI script that behaves like a real
 * headless coding CLI (Claude Code / Codex / Gemini CLI):
 * - Reads user prompt from stdin
 * - Emits JSONL session metadata (`session_id`) so naia-bridge captures it
 * - Streams chunked output tokens over stdout with realistic pacing
 * - Persists multi-turn conversation history keyed by `sessionId`
 * - Supports `--resume <sessionId>` for multi-turn continuity verification
 * - Supports `SLOW_STREAM` for real mid-stream `/v1/chat/abort` cancellation
 * - Supports `WRITE_WORKSPACE_FILE:<name>:<content>` & `READ_WORKSPACE_FILE:<name>`
 */
function buildMockCliScriptSource(): string {
	return `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
let stateFile = "";
let workspaceDir = "";
let logFile = "";
let adapterTag = "mock-cli";
let resumeSessionId = null;

for (let i = 0; i < argv.length; i++) {
	const arg = argv[i];
	const next = argv[i + 1];
	if (arg === "--state" && next) {
		stateFile = next;
		i += 1;
	} else if (arg === "--workspace" && next) {
		workspaceDir = next;
		i += 1;
	} else if (arg === "--log" && next) {
		logFile = next;
		i += 1;
	} else if (arg === "--tag" && next) {
		adapterTag = next;
		i += 1;
	} else if (arg === "--resume" && next) {
		resumeSessionId = next;
		i += 1;
	}
}

let aborted = false;
process.on("SIGTERM", () => {
	aborted = true;
	process.exit(143);
});
process.on("SIGINT", () => {
	aborted = true;
	process.exit(130);
});

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) {
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8").trim();
}

function loadSessions() {
	if (!stateFile) return {};
	try {
		return JSON.parse(fs.readFileSync(stateFile, "utf8"));
	} catch {
		return {};
	}
}

function saveSessions(sessions) {
	if (!stateFile) return;
	fs.writeFileSync(stateFile, JSON.stringify(sessions, null, 2), "utf8");
}

function appendLog(record) {
	if (!logFile) return;
	fs.appendFileSync(logFile, JSON.stringify(record) + "\\n", "utf8");
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
	const rawPrompt = await readStdin();
	const promptLines = rawPrompt
		.split(/\\r?\\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	const prompt = promptLines[promptLines.length - 1] ?? rawPrompt;
	const sessions = loadSessions();

	let sessionId = resumeSessionId;
	let resumed = false;
	if (sessionId && sessions[sessionId]) {
		resumed = true;
	} else {
		const nextIndex = Object.keys(sessions).length + 1;
		sessionId = "sess-" + adapterTag + "-" + String(nextIndex).padStart(3, "0");
		sessions[sessionId] = { turns: [] };
	}

	const priorTurns = Array.isArray(sessions[sessionId].turns)
		? [...sessions[sessionId].turns]
		: [];
	sessions[sessionId].turns.push(prompt);
	saveSessions(sessions);

	appendLog({
		timestamp: Date.now(),
		adapterTag,
		argv,
		resumeSessionId,
		sessionId,
		prompt,
	});

	// Emit session metadata line so naia-bridge extracts sessionId for SSE done event
	process.stdout.write(JSON.stringify({ type: "session", session_id: sessionId }) + "\\n");

	if (prompt.includes("SLOW_STREAM")) {
		process.stdout.write("ADAPTER=" + adapterTag + " SLOW_STREAM_STARTED (" + sessionId + ")\\n");
		for (let step = 1; step <= 80; step++) {
			if (aborted) return;
			await sleep(150);
			if (aborted) return;
			process.stdout.write("chunk-" + step + " ");
		}
		process.stdout.write("\\nSLOW_STREAM_FINISHED\\n");
		return;
	}

	const writeMatch = prompt.match(/WRITE_WORKSPACE_FILE:([^:\\s]+):(.+)/);
	if (writeMatch && workspaceDir) {
		const relName = path.basename(writeMatch[1]);
		const content = writeMatch[2].trim();
		const target = path.join(workspaceDir, relName);
		fs.writeFileSync(target, content, "utf8");
		process.stdout.write("ADAPTER=" + adapterTag + " WROTE_FILE=" + relName + " CONTENT=" + content + "\\n");
		return;
	}

	const readMatch = prompt.match(/READ_WORKSPACE_FILE:([^:\\s]+)/);
	if (readMatch && workspaceDir) {
		const relName = path.basename(readMatch[1]);
		const target = path.join(workspaceDir, relName);
		const content = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "<MISSING>";
		process.stdout.write("ADAPTER=" + adapterTag + " READ_FILE=" + relName + " CONTENT=" + content + "\\n");
		return;
	}

	const chunks = [
		"ADAPTER=" + adapterTag + " ",
		"SESSION=" + sessionId + " ",
		"RESUMED=" + String(resumed) + " ",
		"TURN=" + String(sessions[sessionId].turns.length) + " ",
	];
	if (priorTurns.length > 0) {
		chunks.push("RECALLED_PREV=" + priorTurns[0] + " ");
	}
	chunks.push("REPLY_TO=" + prompt + "\\n");

	for (const chunk of chunks) {
		if (aborted) return;
		process.stdout.write(chunk);
		await sleep(30);
	}
}

main().catch((err) => {
	process.stderr.write("mock-cli error: " + (err instanceof Error ? err.message : String(err)) + "\\n");
	process.exit(1);
});
`;
}

async function spawnBridgeProcess(opts: {
	stateDir: string;
	workspaceDir: string;
	allowedOrigins: string[];
}): Promise<{ child: ChildProcess; ready: BridgeReadyPayload }> {
	if (!fs.existsSync(BRIDGE_BIN)) {
		throw new Error(`naia-bridge binary not found at ${BRIDGE_BIN}`);
	}
	const args = [
		BRIDGE_BIN,
		"--host",
		"127.0.0.1",
		"--port",
		"0",
		"--print-ready-json",
		"--state-dir",
		opts.stateDir,
		"--workspace-allow",
		opts.workspaceDir,
		"--allow-exec",
		"--require-approval",
	];
	for (const origin of opts.allowedOrigins) {
		args.push("--origin-allow", origin);
	}

	const child = spawn(process.execPath, args, {
		cwd: REPO_ROOT,
		stdio: ["pipe", "pipe", "pipe"],
		env: {
			...process.env,
			NAIA_BRIDGE_WORKSPACE: opts.workspaceDir,
		},
	});

	const ready = await new Promise<BridgeReadyPayload>((resolve, reject) => {
		let stdoutBuf = "";
		let stderrBuf = "";
		const timer = setTimeout(() => {
			reject(
				new Error(
					`Timed out waiting for naia-bridge ready JSON. stdout=${stdoutBuf} stderr=${stderrBuf}`,
				),
			);
		}, 15_000);

		child.stdout?.on("data", (chunk: Buffer) => {
			stdoutBuf += chunk.toString("utf8");
			const lines = stdoutBuf.split(/\r?\n/);
			stdoutBuf = lines.pop() ?? "";
			for (const line of lines) {
				const trimmed = line.trim();
				if (!trimmed.startsWith("{")) continue;
				try {
					const parsed = JSON.parse(trimmed) as Partial<BridgeReadyPayload>;
					if (
						parsed.type === "ready" &&
						typeof parsed.host === "string" &&
						typeof parsed.port === "number" &&
						typeof parsed.pairingCode === "string"
					) {
						clearTimeout(timer);
						resolve(parsed as BridgeReadyPayload);
						return;
					}
				} catch {
					// ignore non-JSON lines
				}
			}
		});

		child.stderr?.on("data", (chunk: Buffer) => {
			stderrBuf += chunk.toString("utf8");
		});

		child.once("exit", (code, signal) => {
			clearTimeout(timer);
			reject(
				new Error(
					`naia-bridge exited before ready (code=${String(code)}, signal=${String(signal)}). stderr=${stderrBuf}`,
				),
			);
		});
	});

	return { child, ready };
}

async function stopChildProcess(child: ChildProcess | null): Promise<void> {
	if (!child || child.exitCode !== null || child.killed) {
		return;
	}
	await new Promise<void>((resolve) => {
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
				// ignore
			}
			resolve();
		}, 5_000);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve();
		});
		try {
			child.stdin?.end();
			child.kill("SIGTERM");
		} catch {
			clearTimeout(timer);
			resolve();
		}
	});
}

export async function startRealBridgeHarness(opts?: {
	allowedOrigins?: string[];
}): Promise<RealBridgeHarness> {
	const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "naia-bridge-e2e-"));
	const stateDir = path.join(tmpRoot, "state");
	const workspaceDir = path.join(tmpRoot, "workspace");
	const binDir = path.join(tmpRoot, "bin");
	await fsp.mkdir(stateDir, { recursive: true });
	await fsp.mkdir(workspaceDir, { recursive: true });
	await fsp.mkdir(binDir, { recursive: true });

	const mockCliPath = path.join(binDir, "mock-cli.mjs");
	const sessionsFilePath = path.join(tmpRoot, "cli-sessions.json");
	const invocationsLogPath = path.join(tmpRoot, "cli-invocations.jsonl");

	await fsp.writeFile(mockCliPath, buildMockCliScriptSource(), {
		encoding: "utf8",
		mode: 0o755,
	});
	await fsp.chmod(mockCliPath, 0o755);

	// Seed a workspace file so both FS endpoints and CLI can read it
	await fsp.writeFile(
		path.join(workspaceDir, "seed-note.txt"),
		"WORKSPACE_SEED_ALPHA_2026",
		"utf8",
	);

	// Register deterministic declarative CLI adapters via stateDir/cli-adapters.json
	const adaptersConfig = {
		adapters: [
			{
				id: "mock-cli",
				displayName: "Mock Real CLI",
				command: mockCliPath,
				args: [
					"--state",
					sessionsFilePath,
					"--workspace",
					workspaceDir,
					"--log",
					invocationsLogPath,
					"--tag",
					"mock-cli",
				],
				resumeArgs: [
					"--state",
					sessionsFilePath,
					"--workspace",
					workspaceDir,
					"--log",
					invocationsLogPath,
					"--tag",
					"mock-cli",
					"--resume",
					"{{sessionId}}",
				],
				stdinMode: "text",
				outputFormat: "jsonl",
			},
			{
				id: "mock-cli-alt",
				displayName: "Mock Alt CLI",
				command: mockCliPath,
				args: [
					"--state",
					sessionsFilePath,
					"--workspace",
					workspaceDir,
					"--log",
					invocationsLogPath,
					"--tag",
					"mock-cli-alt",
				],
				resumeArgs: [
					"--state",
					sessionsFilePath,
					"--workspace",
					workspaceDir,
					"--log",
					invocationsLogPath,
					"--tag",
					"mock-cli-alt",
					"--resume",
					"{{sessionId}}",
				],
				stdinMode: "text",
				outputFormat: "jsonl",
			},
		],
	};
	await fsp.writeFile(
		path.join(stateDir, "cli-adapters.json"),
		JSON.stringify(adaptersConfig, null, 2),
		"utf8",
	);

	const defaultPort = process.env.PLAYWRIGHT_PORT || "1420";
	const allowedOrigins = opts?.allowedOrigins ?? [
		`http://localhost:${defaultPort}`,
		`http://127.0.0.1:${defaultPort}`,
	];

	let { child, ready } = await spawnBridgeProcess({
		stateDir,
		workspaceDir,
		allowedOrigins,
	});

	const harness: RealBridgeHarness = {
		tmpRoot,
		stateDir,
		workspaceDir,
		invocationsLogPath,
		sessionsFilePath,
		host: ready.host,
		port: ready.port,
		baseUrl: `http://${ready.host}:${ready.port}`,
		pairingCode: ready.pairingCode,
		async readInvocations(): Promise<CliInvocationRecord[]> {
			try {
				const raw = await fsp.readFile(invocationsLogPath, "utf8");
				return raw
					.split(/\r?\n/)
					.map((line) => line.trim())
					.filter(Boolean)
					.map((line) => JSON.parse(line) as CliInvocationRecord);
			} catch {
				return [];
			}
		},
		async restart() {
			await stopChildProcess(child);
			const next = await spawnBridgeProcess({
				stateDir,
				workspaceDir,
				allowedOrigins,
			});
			child = next.child;
			ready = next.ready;
			harness.host = ready.host;
			harness.port = ready.port;
			harness.baseUrl = `http://${ready.host}:${ready.port}`;
			harness.pairingCode = ready.pairingCode;
			return {
				baseUrl: harness.baseUrl,
				port: harness.port,
				pairingCode: harness.pairingCode,
			};
		},
		async stop() {
			await stopChildProcess(child);
			child = null;
		},
		async cleanup() {
			await stopChildProcess(child);
			child = null;
			await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
		},
	};

	return harness;
}
