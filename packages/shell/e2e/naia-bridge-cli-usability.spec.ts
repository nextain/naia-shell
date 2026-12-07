import fs from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	type RealBridgeHarness,
	startRealBridgeHarness,
} from "./helpers/naia-bridge-e2e-helper";

const isWebE2EEnabled =
	process.env.NAIA_E2E_WEB === "1" ||
	(process.env.PLAYWRIGHT_SERVER_COMMAND ?? "").includes(":web");

test.skip(
	!isWebE2EEnabled,
	"NAIA Bridge CLI usability E2E runs against the real web shell (NAIA_E2E_WEB=1 or PLAYWRIGHT_SERVER_COMMAND with :web)",
);

async function bootWebShell(page: Page): Promise<Error[]> {
	const pageErrors: Error[] = [];
	page.on("pageerror", (err) => {
		pageErrors.push(err);
	});

	await page.goto("/");
	await expect(page.locator("html")).toHaveAttribute("data-naia-web", "true", {
		timeout: 30_000,
	});
	await expect(page.locator('[data-app-ready="true"]')).toBeAttached({
		timeout: 30_000,
	});
	await expect(page.locator(".splash-screen")).toHaveCount(0, {
		timeout: 30_000,
	});
	await expect(page.locator(".naia-chat-area .chat-input")).toBeVisible({
		timeout: 30_000,
	});
	await expect(page.locator(".app-bar-settings")).toBeVisible({
		timeout: 30_000,
	});

	return pageErrors;
}

async function openSettingsTab(
	page: Page,
	tab: "general" | "brain",
): Promise<void> {
	const tabBtn = page.locator(`[data-settings-tab="${tab}"]`);
	if (!(await tabBtn.isVisible().catch(() => false))) {
		await page.locator(".app-bar-settings").click();
	}
	await expect(tabBtn).toBeVisible({ timeout: 10_000 });
	await tabBtn.click();
}

async function closeSettings(page: Page): Promise<void> {
	const activeSettingsBtn = page.locator(".app-bar-settings--active");
	if (await activeSettingsBtn.isVisible().catch(() => false)) {
		await activeSettingsBtn.click();
	}
	await expect(page.locator(".naia-chat-area .chat-input")).toBeVisible({
		timeout: 10_000,
	});
}

async function pairAndSelectAdapterViaUi(
	page: Page,
	opts: {
		baseUrl: string;
		pairingCode: string;
		adapterId: string;
	},
): Promise<void> {
	await openSettingsTab(page, "general");

	const urlInput = page.getByTestId("local-bridge-url");
	await expect(urlInput).toBeVisible({ timeout: 10_000 });
	await urlInput.fill(opts.baseUrl);

	await page.getByTestId("local-bridge-probe-btn").click();
	await expect(page.getByTestId("local-bridge-health-status")).toContainText(
		"연결됨",
		{ timeout: 10_000 },
	);
	await expect(page.getByTestId("local-bridge-adapters-list")).toContainText(
		`${opts.adapterId}: 사용 가능`,
		{ timeout: 10_000 },
	);

	await page.getByTestId("local-bridge-pair-code").fill(opts.pairingCode);
	await page.getByTestId("local-bridge-pair-btn").click();
	await expect(page.getByTestId("local-bridge-pair-status")).toContainText(
		"페어링됨",
		{ timeout: 10_000 },
	);
	await expect(page.getByTestId("local-bridge-pair-status")).toContainText(
		"페어링 완료",
		{ timeout: 10_000 },
	);

	// Verify capabilities probed from real naia-bridge (--allow-exec)
	await expect(
		page.getByTestId("local-bridge-capabilities-list"),
	).toContainText("로컬 명령 실행(exec): 활성", { timeout: 10_000 });

	// Switch to Brain tab and choose the real CLI adapter
	await openSettingsTab(page, "brain");
	await expect(page.getByTestId("local-bridge-brain-status")).toContainText(
		"연결됨 (페어링 완료)",
		{ timeout: 10_000 },
	);

	const adapterSelect = page.getByTestId("local-bridge-adapter");
	await expect(adapterSelect).toBeVisible({ timeout: 10_000 });
	await expect(
		adapterSelect.locator(`option[value="${opts.adapterId}"]`),
	).toBeAttached({ timeout: 10_000 });
	await adapterSelect.selectOption(opts.adapterId);
	await expect(adapterSelect).toHaveValue(opts.adapterId);

	await closeSettings(page);
}

test.describe("NAIA Bridge + Real Web Shell CLI Usability E2E", () => {
	let harness: RealBridgeHarness | null = null;

	test.beforeEach(async () => {
		harness = await startRealBridgeHarness();
	});

	test.afterEach(async () => {
		if (harness) {
			await harness.cleanup();
			harness = null;
		}
	});

	test("Journey 1 — Discovery & 6-digit Pairing UX switches brain engine cleanly to local-bridge", async ({
		page,
	}) => {
		expect(harness).not.toBeNull();
		const bridge = harness!;
		const pageErrors = await bootWebShell(page);

		await pairAndSelectAdapterViaUi(page, {
			baseUrl: bridge.baseUrl,
			pairingCode: bridge.pairingCode,
			adapterId: "mock-cli",
		});

		// Verify browser state reflects active local-bridge engine + stored config + token
		const engineState = await page.evaluate(async () => {
			const engineMod = await import(
				"/src/lib/web-runtime/web-engine-select.ts"
			);
			const clientMod = await import(
				"/src/lib/web-runtime/local-bridge-client.ts"
			);
			return {
				engine: engineMod.getWebChatEngine(),
				tokenPresent: Boolean(clientMod.getLocalBridgeToken()),
				config: clientMod.loadLocalBridgeConfig(),
			};
		});

		expect(engineState.engine).toBe("local-bridge");
		expect(engineState.tokenPresent).toBe(true);
		expect(engineState.config.baseUrl).toBe(bridge.baseUrl);
		expect(engineState.config.adapter).toBe("mock-cli");
		expect(pageErrors).toHaveLength(0);
	});

	test("Journey 2A — Real CLI SSE Streaming & Mid-Stream Abort (/v1/chat/abort)", async ({
		page,
	}) => {
		test.setTimeout(90_000);
		expect(harness).not.toBeNull();
		const bridge = harness!;
		const pageErrors = await bootWebShell(page);

		await pairAndSelectAdapterViaUi(page, {
			baseUrl: bridge.baseUrl,
			pairingCode: bridge.pairingCode,
			adapterId: "mock-cli",
		});

		const chatArea = page.locator(".naia-chat-area");
		const input = page.locator(".naia-chat-area .chat-input");

		// Turn 1: Real chunked SSE streaming from real CLI child process
		await expect(input).toBeEnabled({ timeout: 5_000 });
		await input.fill("STREAM_SMOKE_ALPHA");
		await input.press("Enter");

		await expect(chatArea).toContainText("ADAPTER=mock-cli", { timeout: 15_000 });
		await expect(chatArea).toContainText("SESSION=sess-mock-cli-001", {
			timeout: 15_000,
		});
		await expect(chatArea).toContainText("REPLY_TO=STREAM_SMOKE_ALPHA", {
			timeout: 15_000,
		});
		await expect(page.locator(".chat-cancel-btn")).toHaveCount(0, {
			timeout: 15_000,
		});

		// Mid-Stream Abort: start a long-streaming turn and click Stop/Cancel
		const abortResponsePromise = page.waitForResponse(
			(res) =>
				res.url().includes("/v1/chat/abort") &&
				res.request().method() === "POST",
			{ timeout: 15_000 },
		);

		await input.fill("SLOW_STREAM abort check");
		await input.press("Enter");

		await expect(chatArea).toContainText("SLOW_STREAM_STARTED", {
			timeout: 15_000,
		});
		const cancelBtn = page.locator(".chat-cancel-btn");
		await expect(cancelBtn).toBeVisible({ timeout: 5_000 });
		await cancelBtn.click();

		const abortRes = await abortResponsePromise;
		expect(abortRes.status()).toBe(200);
		const abortBody = (await abortRes.json()) as {
			ok?: boolean;
			aborted?: boolean;
		};
		expect(abortBody.ok).toBe(true);

		// Chat returns to ready state without hanging and never finishes the aborted stream
		await expect(cancelBtn).toHaveCount(0, { timeout: 10_000 });
		await expect(chatArea).not.toContainText("SLOW_STREAM_FINISHED");

		// Subsequent turn works cleanly after abort
		await expect(input).toBeEnabled({ timeout: 5_000 });
		await input.fill("POST_ABORT_HEALTH_CHECK");
		await input.press("Enter");
		await expect(chatArea).toContainText("REPLY_TO=POST_ABORT_HEALTH_CHECK", {
			timeout: 15_000,
		});
		await expect(page.locator(".chat-cancel-btn")).toHaveCount(0, {
			timeout: 15_000,
		});

		expect(pageErrors).toHaveLength(0);
	});

	test("Journey 2B — Real CLI Multi-Turn sessionId Continuity (done.sessionId -> --resume)", async ({
		page,
	}) => {
		test.setTimeout(90_000);
		expect(harness).not.toBeNull();
		const bridge = harness!;
		const pageErrors = await bootWebShell(page);

		await pairAndSelectAdapterViaUi(page, {
			baseUrl: bridge.baseUrl,
			pairingCode: bridge.pairingCode,
			adapterId: "mock-cli",
		});

		const chatArea = page.locator(".naia-chat-area");
		const input = page.locator(".naia-chat-area .chat-input");

		// Turn 1: Send initial prompt with a secret token
		await expect(input).toBeEnabled({ timeout: 5_000 });
		await input.fill("Remember secret token BLUE-ORCHID-42");
		await input.press("Enter");

		await expect(chatArea).toContainText("ADAPTER=mock-cli", { timeout: 15_000 });
		await expect(chatArea).toContainText("SESSION=sess-mock-cli-001", {
			timeout: 15_000,
		});
		await expect(chatArea).toContainText(
			"REPLY_TO=Remember secret token BLUE-ORCHID-42",
			{ timeout: 15_000 },
		);

		// Wait until Turn 1 streaming completes (cancel button gone)
		await expect(page.locator(".chat-cancel-btn")).toHaveCount(0, {
			timeout: 15_000,
		});

		// Turn 2: Follow-up turn must pass the SAME sessionId back to the CLI adapter
		await expect(input).toBeEnabled({ timeout: 5_000 });
		await input.fill("Recall the secret token from Turn 1");
		await input.press("Enter");

		await expect(chatArea).toContainText("RESUMED=true", { timeout: 15_000 });
		await expect(chatArea).toContainText("TURN=2", { timeout: 15_000 });
		await expect(chatArea).toContainText(
			"RECALLED_PREV=Remember secret token BLUE-ORCHID-42",
			{ timeout: 15_000 },
		);
		await expect(page.locator(".chat-cancel-btn")).toHaveCount(0, {
			timeout: 15_000,
		});

		// Verify on the real CLI process log that Turn 2 received Turn 1's sessionId
		const invocationsAfterTurn2 = await bridge.readInvocations();
		expect(invocationsAfterTurn2.length).toBeGreaterThanOrEqual(2);
		expect(invocationsAfterTurn2[0].sessionId).toBe("sess-mock-cli-001");
		expect(invocationsAfterTurn2[1].resumeSessionId).toBe("sess-mock-cli-001");
		expect(invocationsAfterTurn2[1].sessionId).toBe("sess-mock-cli-001");

		expect(pageErrors).toHaveLength(0);
	});

	test("Journey 3 — High-Risk Approval UX (--require-approval HTTP 202): Approve & Deny without Allow-for-session", async ({
		page,
	}) => {
		expect(harness).not.toBeNull();
		const bridge = harness!;
		const pageErrors = await bootWebShell(page);

		await pairAndSelectAdapterViaUi(page, {
			baseUrl: bridge.baseUrl,
			pairingCode: bridge.pairingCode,
			adapterId: "mock-cli",
		});

		const input = page.locator(".naia-chat-area .chat-input");
		const approvalCard = page.getByTestId("chat-approval-card");
		const approvalCodeEl = page.getByTestId("chat-approval-code");
		const allowSessionBtn = page.getByTestId("chat-approval-allow-session");

		// --- Part A: Approve path ---
		// Trigger a real high-risk POST /v1/exec through the shell's default bridge approval handler
		const approveExecPromise = page.evaluate(
			async ({ baseUrl, cwd }) => {
				const capMod = await import(
					"/src/lib/web-runtime/local-bridge-capabilities.ts"
				);
				const clientMod = await import(
					"/src/lib/web-runtime/local-bridge-client.ts"
				);
				return await capMod.runLocalBridgeExec(
					{
						command: "node",
						args: ["-e", "console.log('EXEC_APPROVED_TOKEN_99')"],
						cwd,
					},
					{
						baseUrl,
						onApprovalRequired: clientMod.createDefaultBridgeApprovalHandler({
							baseUrl,
						}),
					},
				);
			},
			{ baseUrl: bridge.baseUrl, cwd: bridge.workspaceDir },
		);

		// NAIA Web Shell must render <ChatApprovalCard /> with NO "Allow for session" button
		await expect(approvalCard).toBeVisible({ timeout: 15_000 });
		await expect(allowSessionBtn).toHaveCount(0);
		const approveCode = (await approvalCodeEl.textContent())?.trim() ?? "";
		expect(approveCode).toMatch(/^APPROVE-[A-Z0-9]+$/);

		// User types the one-time APPROVE code into the real chat input
		await input.fill(approveCode);
		await input.press("Enter");

		const execResult = await approveExecPromise;
		expect(execResult.ok).toBe(true);
		expect(execResult.exitCode).toBe(0);
		expect(execResult.stdout.trim()).toBe("EXEC_APPROVED_TOKEN_99");
		await expect(approvalCard).toHaveCount(0, { timeout: 10_000 });

		// --- Part B: Deny path ---
		const sentinelFile = path.join(bridge.workspaceDir, "deny-sentinel.txt");
		expect(fs.existsSync(sentinelFile)).toBe(false);

		const denyExecPromise = page.evaluate(
			async ({ baseUrl, cwd, sentinel }) => {
				const capMod = await import(
					"/src/lib/web-runtime/local-bridge-capabilities.ts"
				);
				const clientMod = await import(
					"/src/lib/web-runtime/local-bridge-client.ts"
				);
				try {
					await capMod.runLocalBridgeExec(
						{
							command: "node",
							args: [
								"-e",
								`require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'SHOULD_NOT_EXIST')`,
							],
							cwd,
						},
						{
							baseUrl,
							onApprovalRequired: clientMod.createDefaultBridgeApprovalHandler({
								baseUrl,
							}),
						},
					);
					return { denied: false, message: "unexpectedly_succeeded" };
				} catch (err) {
					return {
						denied: true,
						message: err instanceof Error ? err.message : String(err),
					};
				}
			},
			{
				baseUrl: bridge.baseUrl,
				cwd: bridge.workspaceDir,
				sentinel: sentinelFile,
			},
		);

		await expect(approvalCard).toBeVisible({ timeout: 15_000 });
		await expect(allowSessionBtn).toHaveCount(0);
		const denyCode = (await approvalCodeEl.textContent())?.trim() ?? "";
		expect(denyCode).toMatch(/^APPROVE-[A-Z0-9]+$/);

		// User explicitly denies in chat input
		await input.fill(`거부 ${denyCode}`);
		await input.press("Enter");

		const denyResult = await denyExecPromise;
		expect(denyResult.denied).toBe(true);
		expect(denyResult.message.toLowerCase()).toContain("denied");
		await expect(approvalCard).toHaveCount(0, { timeout: 10_000 });

		// Zero execution verified on disk
		expect(fs.existsSync(sentinelFile)).toBe(false);
		expect(pageErrors).toHaveLength(0);
	});

	test("Journey 4 — Workspace FS, Adapter Switching, and Disconnect/Revoke/Re-Pair Recovery UX", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		expect(harness).not.toBeNull();
		const bridge = harness!;
		const pageErrors = await bootWebShell(page);

		await pairAndSelectAdapterViaUi(page, {
			baseUrl: bridge.baseUrl,
			pairingCode: bridge.pairingCode,
			adapterId: "mock-cli",
		});

		// 1. Verify /v1/adapters lists both real CLI adapters as available
		const adaptersRes = await page.evaluate(async (baseUrl) => {
			const clientMod = await import(
				"/src/lib/web-runtime/local-bridge-client.ts"
			);
			return await clientMod.fetchLocalBridgeAdapters(baseUrl);
		}, bridge.baseUrl);
		expect(adaptersRes.ok).toBe(true);
		const adapterIds = adaptersRes.adapters
			.filter((a) => a.available)
			.map((a) => a.id);
		expect(adapterIds).toContain("mock-cli");
		expect(adapterIds).toContain("mock-cli-alt");

		// 2. Verify workspace FS read/write inside temp workspace (with 202 approval UX!) and fail-closed path escape rejection
		const fsApprovalCard = page.getByTestId("chat-approval-card");
		const fsApprovalCodeEl = page.getByTestId("chat-approval-code");
		const fsChatInput = page.locator(".naia-chat-area .chat-input");
		const fsCheckPromise = page.evaluate(async (baseUrl) => {
			const fsMod = await import("/src/lib/web-runtime/local-bridge-fs.ts");
			const clientMod = await import(
				"/src/lib/web-runtime/local-bridge-client.ts"
			);
			const webFs = fsMod.createLocalBridgeWebFs({ baseUrl: () => baseUrl });
			const seedText = await webFs.readText("seed-note.txt");
			await webFs.writeBytes("e2e-bridge-fs.txt", "BRIDGE_FS_WRITE_OK");
			const readBack = await webFs.readText("e2e-bridge-fs.txt");

			// Direct HTTP path-escape attempt against naia-bridge must be rejected (400/403)
			const token = clientMod.getLocalBridgeToken();
			const escapeRes = await fetch(
				`${baseUrl}/v1/fs/read?path=${encodeURIComponent("../outside-escape.txt")}`,
				{
					headers: { Authorization: `Bearer ${token ?? ""}` },
				},
			);
			return {
				seedText,
				readBack,
				escapeStatus: escapeRes.status,
			};
		}, bridge.baseUrl);

		// Under --require-approval, writing a workspace file must trigger <ChatApprovalCard />
		await expect(fsApprovalCard).toBeVisible({ timeout: 15_000 });
		const fsApproveCode = (await fsApprovalCodeEl.textContent())?.trim() ?? "";
		expect(fsApproveCode).toMatch(/^APPROVE-[A-Z0-9]+$/);
		await fsChatInput.fill(fsApproveCode);
		await fsChatInput.press("Enter");
		const fsCheck = await fsCheckPromise;
		await expect(fsApprovalCard).toHaveCount(0, { timeout: 10_000 });

		expect(fsCheck.seedText).toBe("WORKSPACE_SEED_ALPHA_2026");
		expect(fsCheck.readBack).toBe("BRIDGE_FS_WRITE_OK");
		expect(fsCheck.escapeStatus).toBeGreaterThanOrEqual(400);
		expect(
			fs.readFileSync(
				path.join(bridge.workspaceDir, "e2e-bridge-fs.txt"),
				"utf8",
			),
		).toBe("BRIDGE_FS_WRITE_OK");

		// 3. Verify CLI adapter can write a real file in workspace & switch adapter to mock-cli-alt
		const chatArea = page.locator(".naia-chat-area");
		const input = page.locator(".naia-chat-area .chat-input");

		await input.fill("WRITE_WORKSPACE_FILE:cli-output.txt:CLI_WROTE_THIS_OK");
		await input.press("Enter");
		await expect(chatArea).toContainText(
			"ADAPTER=mock-cli WROTE_FILE=cli-output.txt CONTENT=CLI_WROTE_THIS_OK",
			{ timeout: 15_000 },
		);
		expect(
			fs.readFileSync(path.join(bridge.workspaceDir, "cli-output.txt"), "utf8"),
		).toBe("CLI_WROTE_THIS_OK");
		await expect(page.locator(".chat-cancel-btn")).toHaveCount(0, {
			timeout: 15_000,
		});

		// Switch adapter in Settings -> Brain tab to mock-cli-alt
		await openSettingsTab(page, "brain");
		const adapterSelect = page.getByTestId("local-bridge-adapter");
		await expect(
			adapterSelect.locator('option[value="mock-cli-alt"]'),
		).toBeAttached({ timeout: 10_000 });
		await adapterSelect.selectOption("mock-cli-alt");
		await expect(adapterSelect).toHaveValue("mock-cli-alt");
		await closeSettings(page);

		await input.fill("ADAPTER_SWITCH_PING");
		await input.press("Enter");
		await expect(chatArea).toContainText("ADAPTER=mock-cli-alt", { timeout: 15_000 });
		await expect(chatArea).toContainText("REPLY_TO=ADAPTER_SWITCH_PING", {
			timeout: 15_000,
		});
		await expect(page.locator(".chat-cancel-btn")).toHaveCount(0, {
			timeout: 15_000,
		});

		// 4. Disconnect / Revoke clears bridge state cleanly in UI
		await openSettingsTab(page, "general");
		await page.getByTestId("local-bridge-revoke-btn").click();
		await expect(page.getByTestId("local-bridge-pair-status")).toContainText(
			"미연결",
			{ timeout: 10_000 },
		);
		await expect(page.getByTestId("local-bridge-pair-status")).toContainText(
			"연결 해제됨",
			{ timeout: 10_000 },
		);

		const stateAfterRevoke = await page.evaluate(async () => {
			const engineMod = await import(
				"/src/lib/web-runtime/web-engine-select.ts"
			);
			const clientMod = await import(
				"/src/lib/web-runtime/local-bridge-client.ts"
			);
			return {
				engine: engineMod.getWebChatEngine(),
				tokenPresent: Boolean(clientMod.getLocalBridgeToken()),
			};
		});
		expect(stateAfterRevoke.engine).not.toBe("local-bridge");
		expect(stateAfterRevoke.tokenPresent).toBe(false);

		// 5. Restart naia-bridge for a fresh single-use 6-digit pairing code and re-pair cleanly
		const fresh = await bridge.restart();
		await pairAndSelectAdapterViaUi(page, {
			baseUrl: fresh.baseUrl,
			pairingCode: fresh.pairingCode,
			adapterId: "mock-cli",
		});

		await input.fill("POST_REPAIR_CLI_READY");
		await input.press("Enter");
		await expect(chatArea).toContainText("ADAPTER=mock-cli", { timeout: 15_000 });
		await expect(chatArea).toContainText("REPLY_TO=POST_REPAIR_CLI_READY", {
			timeout: 15_000,
		});
		await expect(page.locator(".chat-cancel-btn")).toHaveCount(0, {
			timeout: 15_000,
		});

		expect(pageErrors).toHaveLength(0);
	});
});
