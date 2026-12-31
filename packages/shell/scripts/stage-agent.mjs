#!/usr/bin/env node
/**
 * stage-agent — naia-agent(분리 repo)를 데스크톱 배포 번들용으로 `src-tauri/agent/` 에 스테이징.
 *
 * 왜 필요한가:
 *   tauri 번들은 agent 의 `dist` + prod `node_modules` 를 resource 로 싣는다. 그런데 sibling repo 의
 *   전체 node_modules(dev 포함, pnpm `.pnpm` 중첩 레이아웃)를 그대로 실으면 Windows MAX_PATH(260자)
 *   초과로 makensis(NSIS)가 파일 열기에 실패한다 — 예: `@browserbasehq/stagehand`(claude-agent-sdk 의
 *   deep dev-transitive)의 `dist/evals/.../*.d.ts`. 옛 `prune-nsis.py` 가 이 프루닝을 했으나 미이식이었다.
 *
 *   해결 = **prod-only + hoisted(평탄) 레이아웃**으로 deploy. dev-transitive(stagehand 등) 제거 +
 *   `.pnpm` 중첩 완화 → 실측 최대경로 < 260. (이 스크립트가 prune-nsis.py 의 의도를 대체한다.)
 *
 * 단계: ① agent install + build  ② 임시 workspace 로 `pnpm deploy --prod --node-linker=hoisted`
 *       → `src-tauri/agent/{package.json, scripts, node_modules}`(추적파일+prod deps)
 *       ③ 빌드된 `dist/` 복사(deploy 는 gitignore 라 dist 미포함).
 *
 * 번들 엔트리: production 엔트리 = `scripts/builds/agent-stdio-entry.mjs`(dev 와 동일). Rust(lib.rs)가
 *   resource_dir/agent 에서 이 파일을 node 로 spawn → 엔트리가 `../../dist/main/**` + `node_modules` 사용.
 *
 * Windows에서는 deploy 뒤 better-sqlite3를 번들 Node 버전에 맞춰 다시 빌드하고, 그 정확한 node.exe로
 * require smoke를 통과시킨 뒤에만 패키징한다. protobufjs는 순수 JavaScript 경로다.
 *
 * cwd = packages/shell (package.json 스크립트/ tauri beforeBuildCommand 기준).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	REQUIRED_AGENT_COMMIT,
	REQUIRED_MEMORY_COMMIT,
	REQUIRED_MEMORY_VERSION,
	REQUIRED_PROTO_SHA256,
} from "./agent-pairing.mjs";
import { runProjectPnpm } from "./package-manager.mjs";
import { validateMemoryCheckout } from "./validate-memory-checkout.mjs";

const SHELL = process.cwd(); // packages/shell
const STAGE = resolve(SHELL, "src-tauri/agent");
// Hash text after CRLF normalization: the paired checkout may use a different
// Windows git autocrlf setting while still containing the identical proto.

function die(message) {
	console.error(message);
	process.exit(1);
}

function gitOutput(dir, args) {
	try {
		return execFileSync("git", ["-C", dir, ...args], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return null;
	}
}

function gitRootForPath(path, isFile) {
	const dir = isFile ? dirname(resolve(path)) : resolve(path);
	const root = gitOutput(dir, ["rev-parse", "--show-toplevel"]);
	if (!root) die(`[stage-agent] path is not inside a git checkout: ${path}`);
	return root.replaceAll("\\", "/");
}

function sha256File(path) {
	return createHash("sha256")
		.update(readFileSync(path, "utf8").replace(/\r\n/g, "\n"))
		.digest("hex");
}

function normalizePath(path) {
	return resolve(path).replaceAll("\\", "/");
}

export function verifyPairedMemoryCheckout(memoryDir, stage, options = {}) {
	const problem = validateMemoryCheckout(
		memoryDir,
		REQUIRED_MEMORY_COMMIT,
		REQUIRED_MEMORY_VERSION,
		options,
	);
	if (problem) {
		throw new Error(
			`[stage-agent] paired naia-memory ${problem} (${stage}): ${memoryDir}`,
		);
	}
}

function runStageAgentMain() {
const AGENT_SCRIPT = process.env.NAIA_AGENT_SCRIPT;
const AGENT_PROTO_DIR = process.env.NAIA_AGENT_PROTO_DIR;
if (!AGENT_SCRIPT || !AGENT_PROTO_DIR) {
	die(
		"[stage-agent] NAIA_AGENT_SCRIPT and NAIA_AGENT_PROTO_DIR are required; run through stage-runtime paired gate",
	);
}
const AGENT = gitRootForPath(AGENT_SCRIPT, true);
const protoRoot = gitRootForPath(AGENT_PROTO_DIR, false);
if (AGENT !== protoRoot) {
	die(
		`[stage-agent] NAIA_AGENT_SCRIPT and NAIA_AGENT_PROTO_DIR must come from the same checkout: ${AGENT} !== ${protoRoot}`,
	);
}
if (
	normalizePath(AGENT_SCRIPT) !==
	normalizePath(resolve(AGENT, "scripts/builds/agent-stdio-entry.mjs"))
) {
	die(
		`[stage-agent] NAIA_AGENT_SCRIPT must be scripts/builds/agent-stdio-entry.mjs from paired checkout: ${AGENT_SCRIPT}`,
	);
}
if (
	normalizePath(AGENT_PROTO_DIR) !==
	normalizePath(resolve(AGENT, "src/main/adapters/grpc"))
) {
	die(
		`[stage-agent] NAIA_AGENT_PROTO_DIR must be src/main/adapters/grpc from paired checkout: ${AGENT_PROTO_DIR}`,
	);
}
if (gitOutput(AGENT, ["rev-parse", "HEAD"]) !== REQUIRED_AGENT_COMMIT) {
	die(
		`[stage-agent] paired naia-agent checkout must be exactly ${REQUIRED_AGENT_COMMIT}: ${AGENT}`,
	);
}
if (
	gitOutput(AGENT, [
		"status",
		"--porcelain",
		"--",
		"scripts/builds/agent-stdio-entry.mjs",
	]) !== ""
) {
	die(`[stage-agent] paired naia-agent entrypoint must be clean: ${AGENT}`);
}
if (
	gitOutput(AGENT, [
		"status",
		"--porcelain",
		"--",
		"src/main/adapters/grpc/naia_agent.proto",
	]) !== ""
) {
	die(`[stage-agent] paired naia-agent proto must be clean: ${AGENT}`);
}
// Twin of stage-runtime's isCleanPorcelainIgnoringRecovery: ignore
// request-contract crash-recovery leases under
// .agents/session-contracts/.recovery/ (pure runtime artifact, never source,
// cannot affect the built agent) that a concurrent tool call can drop in.
function checkoutDirtyIgnoringRecovery(dir) {
	const porcelain = gitOutput(dir, ["status", "--porcelain"]);
	if (porcelain == null) return true;
	return porcelain
		.split("\n")
		.filter((line) => line.trim() !== "")
		.some(
			(line) =>
				!/\.agents[\\/]session-contracts[\\/]\.recovery[\\/]/.test(line),
		);
}

if (checkoutDirtyIgnoringRecovery(AGENT)) {
	die(`[stage-agent] paired naia-agent checkout must be clean: ${AGENT}`);
}
if (
	sha256File(resolve(AGENT_PROTO_DIR, "naia_agent.proto")) !==
	REQUIRED_PROTO_SHA256
) {
	die(
		`[stage-agent] paired naia-agent proto SHA256 must be ${REQUIRED_PROTO_SHA256}: ${AGENT_PROTO_DIR}`,
	);
}

function assertPairedCheckoutStillClean(stage) {
	if (checkoutDirtyIgnoringRecovery(AGENT)) {
		die(
			`[stage-agent] paired naia-agent checkout became dirty after ${stage}: ${AGENT}`,
		);
	}
	if (
		sha256File(resolve(AGENT_PROTO_DIR, "naia_agent.proto")) !==
		REQUIRED_PROTO_SHA256
	) {
		die(
			`[stage-agent] paired naia-agent proto changed after ${stage}: ${AGENT_PROTO_DIR}`,
		);
	}
	if (gitOutput(AGENT, ["rev-parse", "HEAD"]) !== REQUIRED_AGENT_COMMIT) {
		die(
			`[stage-agent] paired naia-agent commit changed after ${stage}: ${AGENT}`,
		);
	}
}

const AGENT_LOCAL_DEPENDENCIES = [
	{
		name: "@naia/kb-compiler",
		path: resolve(AGENT, "../naia-kb-compiler"),
		output: "dist/index.js",
	},
	{
		name: "@nextain/naia-memory",
		path: resolve(AGENT, "../naia-memory"),
		output: "dist/memory/index.js",
	},
];

if (!existsSync(AGENT)) {
	console.error(
		`[stage-agent] ❌ agent repo 없음: ${AGENT}\n  → naia-os 와 naia-agent 를 같은 부모 폴더 아래 형제로 clone 했는지 확인하세요.`,
	);
	process.exit(1);
}

const MEMORY = resolve(AGENT, "../naia-memory");
function assertPairedMemoryCheckout(stage) {
	try {
		verifyPairedMemoryCheckout(MEMORY, stage);
	} catch (err) {
		die(err instanceof Error ? err.message : String(err));
	}
}
assertPairedMemoryCheckout("before build");

function runPnpm(args, cwd) {
	runProjectPnpm(args, cwd);
}

console.log(`[stage-agent] agent = ${AGENT}`);
for (const dependency of AGENT_LOCAL_DEPENDENCIES) {
	if (!existsSync(resolve(dependency.path, "package.json"))) {
		console.error(
			`[stage-agent] required local dependency missing: ${dependency.name} (${dependency.path})`,
		);
		process.exit(1);
	}
	console.log(`[stage-agent] dependency build: ${dependency.name}`);
	runPnpm(
		["--ignore-workspace", "install", "--frozen-lockfile"],
		dependency.path,
	);
	runPnpm(["--ignore-workspace", "run", "build"], dependency.path);
	if (dependency.path === MEMORY) {
		assertPairedMemoryCheckout("after install/build");
	}
	if (!existsSync(resolve(dependency.path, dependency.output))) {
		console.error(
			`[stage-agent] dependency output missing: ${dependency.name}/${dependency.output}`,
		);
		process.exit(1);
	}
}

console.log("[stage-agent] ① agent install + build");
runPnpm(["--ignore-workspace", "install", "--frozen-lockfile"], AGENT);
runPnpm(["--ignore-workspace", "run", "build"], AGENT);
assertPairedCheckoutStillClean("agent install/build");

console.log(`[stage-agent] ② deploy (prod, hoisted) → ${STAGE}`);
const wsFile = resolve(AGENT, "pnpm-workspace.yaml");
const hadWs = existsSync(wsFile); // standalone repo 면 임시 생성 후 정리
try {
	if (!hadWs)
		writeFileSync(
			wsFile,
			"packages:\n  - '.'\n\ninjectWorkspacePackages: true\n",
		);
	if (existsSync(STAGE)) rmSync(STAGE, { recursive: true, force: true });
	runPnpm(
		[
			"--filter=@nextain/naia-agent",
			"--config.node-linker=hoisted",
			"deploy",
			"--prod",
			STAGE,
		],
		AGENT,
	);
} finally {
	if (!hadWs && existsSync(wsFile)) rmSync(wsFile, { force: true });
}
assertPairedCheckoutStillClean("agent deploy");

console.log("[stage-agent] ③ dist 복사 (deploy 는 dist gitignore 라 미포함)");
const dist = resolve(AGENT, "dist");
// 실 엔트리(scripts/builds/agent-stdio-entry.mjs)가 import 하는 빌드 출력 = dist/main/**.
// agent tsc 는 rootDir=src · outDir=dist → dist/main/...(dist/index.js 아님).
if (!existsSync(resolve(dist, "main/composition/index.js"))) {
	console.error(
		`[stage-agent] ❌ agent dist/main 빌드 산출 없음(build 실패?): ${dist}`,
	);
	process.exit(1);
}
cpSync(dist, resolve(STAGE, "dist"), { recursive: true });

// TypeScript does not copy non-code assets. grpc-server.js resolves the proto
// beside its compiled module first, so the deploy stage must place it there.
const grpcProto = resolve(AGENT, "src/main/adapters/grpc/naia_agent.proto");
const stagedGrpcProto = resolve(
	STAGE,
	"dist/main/adapters/grpc/naia_agent.proto",
);
cpSync(grpcProto, stagedGrpcProto);
assertPairedCheckoutStillClean("dist/proto copy");

const sourceEntrypoint = resolve(AGENT, "scripts/builds/agent-stdio-entry.mjs");
const stagedEntrypoint = resolve(STAGE, "scripts/builds/agent-stdio-entry.mjs");
if (sha256File(stagedGrpcProto) !== REQUIRED_PROTO_SHA256) {
	die(
		`[stage-agent] staged proto SHA256 must be ${REQUIRED_PROTO_SHA256}: ${stagedGrpcProto}`,
	);
}
if (sha256File(stagedEntrypoint) !== sha256File(sourceEntrypoint)) {
	die(
		`[stage-agent] staged agent entrypoint hash does not match paired source: ${stagedEntrypoint}`,
	);
}

// 스테이징 검증 — 번들 resource(agent/{scripts,dist,node_modules,package.json})가 참조하는
// 실 엔트리·deps 가 전부 실재해야. production 엔트리 = scripts/builds/agent-stdio-entry.mjs
// (dev 와 동일; Rust 가 resource_dir 에서 이 파일을 node 로 spawn → GRPC_LISTENING 핸드셰이크).
if (process.platform === "win32") {
	const bundledNode = resolve(SHELL, "src-tauri/resources/node.exe");
	const matrix = JSON.parse(
		readFileSync(resolve(SHELL, "src-tauri/platform-matrix.json"), "utf8"),
	);
	if (!existsSync(bundledNode))
		die(
			`[stage-agent] bundled Node must exist before native ABI rebuild: ${bundledNode}`,
		);
		runProjectPnpm(["rebuild", "better-sqlite3"], STAGE, {
			...process.env,
			npm_config_runtime: "node",
			npm_config_target: matrix.node.version,
		});
	const sqliteEntry = resolve(STAGE, "node_modules/better-sqlite3");
	execFileSync(
		bundledNode,
		[
			"-e",
			`require(${JSON.stringify(sqliteEntry)}); process.stdout.write(process.versions.modules)`,
		],
		{ stdio: "inherit" },
	);
}

for (const p of [
	"scripts/builds/agent-stdio-entry.mjs",
	"dist/main/composition/index.js",
	"dist/main/adapters/grpc/naia_agent.proto",
	"package.json",
	"node_modules/@grpc/grpc-js",
	"node_modules/@naia/kb-compiler",
	"node_modules/@nextain/naia-memory",
]) {
	if (!existsSync(resolve(STAGE, p))) {
		console.error(`[stage-agent] ❌ 스테이징 검증 실패 — 누락: ${p}`);
		process.exit(1);
	}
}
console.log(`[stage-agent] ✅ 스테이징 완료: ${STAGE}`);
}

const isMain =
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runStageAgentMain();
