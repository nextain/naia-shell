#!/usr/bin/env node
/**
 * Unified Web UC Regression Runner (Wave 1 + Wave 2 + Wave 3).
 *
 * Runs Vitest across the full Web runtime, Codex guest/RPC, TTS pipeline,
 * chat thinking layout, visual-agent slug, pure-browser `.xlsx`/`.pptx` office
 * tools, 15-UC CRUD matrix, AX reminder banner, and model-facing tool contract.
 *
 * Usage:
 *   node packages/shell/scripts/run-web-uc-regression.mjs [--list] [extra vitest args...]
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const shellDir = path.resolve(__dirname, "..");

export const WEB_UC_REGRESSION_TESTS = [
	// Wave 1 & Wave 2: Codex guest, workspace RPC, engine/wiring, TTS, thinking layout, /app/<slug>
	"src/lib/web-runtime/__tests__/vivari-guest-app-server.test.ts",
	"src/lib/web-runtime/__tests__/vivari-workspace-rpc-m1m2.test.ts",
	"src/lib/web-runtime/__tests__/vivari-codex-engine.test.ts",
	"src/lib/web-runtime/__tests__/vivari-codex-wiring.test.ts",
	"src/lib/tts/__tests__/sentence-pipeline.test.ts",
	"src/components/__tests__/ChatArea.thinking-layout.test.tsx",
	"src/lib/web-runtime/__tests__/visual-agent-slug.test.ts",
	// Wave 3: pure-browser xlsx/pptx tools, 15-UC CRUD matrix, AX reminder banner & shell host, tool contracts
	"src/apps/ax-dashboard/__tests__/ax-office.test.ts",
	"src/lib/web-runtime/__tests__/web-full-uc-crud.test.ts",
	"src/apps/ax-dashboard/__tests__/ax-reminder-banner.test.tsx",
	"src/components/__tests__/AppMainContent.ax-reminder.test.tsx",
	"src/lib/__tests__/model-facing-tools.contract.test.ts",
	"src/lib/web-runtime/__tests__/vivari-adk-skills.test.ts",
	// Wave 4: 9 CEO-QA branches + Step-2 polish
	"src/components/__tests__/VideoAvatarCanvas.web.test.tsx",
	"src/apps/ax-dashboard/__tests__/ax-ux-memo-ai.test.tsx",
	"src/components/__tests__/AppMainContent.mobile-ax-menu.test.tsx",
	"src/apps/ax-dashboard/__tests__/ax-dashboard-context-tracking.test.tsx",
	"src/components/__tests__/ChatArea.user-message-order.test.tsx",
	"src/lib/web-runtime/__tests__/vivari-codex-turn-context.test.ts",
	"src/lib/web-runtime/__tests__/web-ceo-qa-store-term.test.tsx",
	"src/apps/workspace/__tests__/WebVivariTerminalPanel.test.tsx",
	"src/apps/workspace/__tests__/explorer-print-ui.test.tsx",
	"src/components/__tests__/AppBar.test.tsx",
	"src/lib/__tests__/app-bar-order.test.ts",
	"src/components/__tests__/AboutSection.ui.test.tsx",
	"src/components/__tests__/WebCreditChip.test.tsx",
	"src/components/__tests__/SettingsTab.general-web-qa.test.tsx",
	"src/components/__tests__/WebPushSettings.test.tsx",
	"src/components/__tests__/SettingsTab.web-cleanup2.test.tsx",
	"src/lib/web-runtime/__tests__/web-reset.test.ts",
	"src/lib/web-runtime/__tests__/web-wave4-polish.test.tsx",
	"src/apps/workspace/__tests__/WebWorkspace.import-click.test.tsx",
	"src/components/__tests__/WebRuntimeHarnessBar.test.tsx",
];

function main() {
	const extraArgs = process.argv.slice(2);
	if (extraArgs.includes("--list")) {
		for (const rel of WEB_UC_REGRESSION_TESTS) {
			console.log(rel);
		}
		process.exit(0);
	}

	const missing = WEB_UC_REGRESSION_TESTS.filter(
		(rel) => !existsSync(path.join(shellDir, rel)),
	);
	if (missing.length > 0) {
		console.error(
			`[web-uc-regression] FAIL: missing ${missing.length} test file(s):`,
		);
		for (const rel of missing) {
			console.error(`  - ${rel}`);
		}
		process.exit(1);
	}

	const startedAt = Date.now();
	console.log(
		`[web-uc-regression] Running ${WEB_UC_REGRESSION_TESTS.length} Web UC regression test suites (Wave 1 + Wave 2 + Wave 3)...`,
	);

	const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
	const result = spawnSync(
		pnpmCmd,
		["exec", "vitest", "run", ...WEB_UC_REGRESSION_TESTS, ...extraArgs],
		{
			cwd: shellDir,
			stdio: "inherit",
			env: process.env,
		},
	);

	const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
	if (result.error) {
		console.error(
			`[web-uc-regression] FAIL: failed to launch vitest: ${result.error.message}`,
		);
		process.exit(1);
	}
	const status = result.status ?? 1;
	if (status !== 0) {
		console.error(
			`[web-uc-regression] FAIL: exit=${status} (${WEB_UC_REGRESSION_TESTS.length} suites, ${elapsedSec}s)`,
		);
		process.exit(status);
	}

	console.log(
		`[web-uc-regression] PASS: all ${WEB_UC_REGRESSION_TESTS.length}/${WEB_UC_REGRESSION_TESTS.length} Web UC regression suites passed (${elapsedSec}s).`,
	);
}

const isDirectRun =
	process.argv[1] &&
	path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
	main();
}
