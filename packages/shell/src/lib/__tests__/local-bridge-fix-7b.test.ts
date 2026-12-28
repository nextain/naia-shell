import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- pure ESM build script without .d.ts
import { resolveMasWebAgentDir } from "../../../scripts/stage-runtime.mjs";
import {
	LOCAL_BRIDGE_APPROVAL_SESSION_ID,
	createChatCodeApprovalManager,
	isSessionAutoApprovalForbidden,
} from "../web-runtime/chat-code-approval";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHELL_ROOT = resolve(HERE, "../../..");
const REPO_ROOT = resolve(SHELL_ROOT, "../..");

describe("B-FIX-7B [R5-C2]: local-bridge approval UI & Spec §2.4 session auto-approve block", () => {
	it("forbids session-wide auto-approval for local-bridge while preserving it for normal web sessions", async () => {
		expect(isSessionAutoApprovalForbidden(LOCAL_BRIDGE_APPROVAL_SESSION_ID)).toBe(true);
		expect(isSessionAutoApprovalForbidden("web-session-1")).toBe(false);

		const manager = createChatCodeApprovalManager();

		// 1. Request a local-bridge approval
		const first = await manager.requestApproval({
			sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
			requestId: "req-lb-1",
			toolCallId: "tc-lb-1",
			toolName: "bridge_exec",
			args: { command: "rm", args: ["-rf", "./tmp"] },
			summary: "Run rm -rf ./tmp",
		});

		// Attempting approveAllInSession on local-bridge must be rejected and leave pending active
		const sessionAttempt = await manager.approveAllInSession(
			LOCAL_BRIDGE_APPROVAL_SESSION_ID,
		);
		expect(sessionAttempt).toEqual({
			handled: false,
			approved: false,
			reason: "rejected",
		});
		expect(manager.isSessionAutoApproved(LOCAL_BRIDGE_APPROVAL_SESSION_ID)).toBe(false);
		expect(manager.getActivePending()?.id).toBe(first.pending.id);

		// Explicit human-turn approval with the exact code still succeeds
		const submitRes = await manager.submitChatTurn({
			role: "user",
			text: first.pending.code,
		});
		expect(submitRes.approved).toBe(true);
		const firstOutcome = await first.decision;
		expect(firstOutcome.approved).toBe(true);

		// 2. Subsequent local-bridge request must NOT auto-approve
		const second = await manager.requestApproval({
			sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
			requestId: "req-lb-2",
			toolCallId: "tc-lb-2",
			toolName: "bridge_exec",
			args: { command: "git", args: ["push", "--force"] },
			summary: "Run git push --force",
		});
		expect(manager.getActivePending()?.id).toBe(second.pending.id);
		expect(second.pending.consumed).toBe(false);
		await manager.cancelPending("cancelled");

		// 3. Non-bridge session still supports session auto-approval
		const webFirst = await manager.requestApproval({
			sessionId: "web-session-1",
			requestId: "req-web-1",
			toolCallId: "tc-web-1",
			toolName: "write_file",
			args: { path: "AGENTS.md", content: "hi" },
		});
		const webAll = await manager.approveAllInSession("web-session-1");
		expect(webAll.approved).toBe(true);
		expect(manager.isSessionAutoApproved("web-session-1")).toBe(true);
		expect((await webFirst.decision).approved).toBe(true);

		const webSecond = await manager.requestApproval({
			sessionId: "web-session-1",
			requestId: "req-web-2",
			toolCallId: "tc-web-2",
			toolName: "write_file",
			args: { path: "AGENTS.md", content: "hi again" },
		});
		expect((await webSecond.decision).approved).toBe(true);
	});

	it("renders ChatApprovalCard and allows code submission for local-bridge on desktop without onAllowSession", () => {
		const chatArea = readFileSync(
			resolve(SHELL_ROOT, "src/components/ChatArea.tsx"),
			"utf8",
		);
		expect(chatArea).toContain("LOCAL_BRIDGE_APPROVAL_SESSION_ID");
		expect(chatArea).toContain(
			"pendingChatApproval?.sessionId === LOCAL_BRIDGE_APPROVAL_SESSION_ID",
		);
		expect(chatArea).toMatch(
			/onAllowSession=\{\s*pendingChatApproval\.sessionId ===\s*LOCAL_BRIDGE_APPROVAL_SESSION_ID\s*\?\s*undefined/s,
		);
		expect(chatArea).toContain(
			"activePendingApproval?.sessionId === LOCAL_BRIDGE_APPROVAL_SESSION_ID",
		);
	});
});

describe("B-FIX-7B [R5-H3]: MAS UI gates, local-bridge exemption, and usesWebAgentCore() switches", () => {
	it("fixes offerCloudRecovery, MAS nextain login gate, secure key check, local-bridge exemption, and BGM mode checks in ChatArea", () => {
		const chatArea = readFileSync(
			resolve(SHELL_ROOT, "src/components/ChatArea.tsx"),
			"utf8",
		);
		expect(chatArea).toContain("offerCloudRecovery={isWebMode() && !isKioskDemo()}");
		expect(chatArea).not.toContain("offerCloudRecovery={!isKioskDemo()}");
		expect(chatArea).toContain(
			'if (getWebChatEngine() === "local-bridge") return false;',
		);
		expect(chatArea).toContain(
			'const isLocalBridgeEngine = webChatEngine === "local-bridge" && !isKioskDemo();',
		);
		expect(chatArea).toContain("else if (isDesktopWebCore()) {\n\t\t\t\tsetShowNoAuthModal(true);");
		expect(chatArea).toContain('chunk.code === "PROVIDER_AUTH_EXPIRED"');
		expect(chatArea).toContain("void getNaiaKeySecure()");
		expect(chatArea).toContain("if (!usesWebAgentCore()) return false;");
	});

	it("switches BgmPlayer and SettingsTab web-core gates from MODE==='web' / isWebMode() to usesWebAgentCore()", () => {
		const bgmPlayer = readFileSync(
			resolve(SHELL_ROOT, "src/components/BgmPlayer.tsx"),
			"utf8",
		);
		expect(bgmPlayer).toContain("if (!usesWebAgentCore()) return false;");
		expect(bgmPlayer).toContain("setVideoLive(!usesWebAgentCore());");

		const settingsTab = readFileSync(
			resolve(SHELL_ROOT, "src/components/SettingsTab.tsx"),
			"utf8",
		);
		expect(settingsTab).toContain(
			'(usesWebAgentCore() ? "vrm" : "naia-video-avatar")',
		);
		expect(settingsTab).toContain(
			'existing?.sttProvider ?? (usesWebAgentCore() ? "web-speech" : "")',
		);
		expect(settingsTab).toMatch(
			/if \(usesWebAgentCore\(\)\) \{[\s\S]{0,160}if \(ttsProvider === "pulip"\)/,
		);
		expect(settingsTab).toMatch(/!usesWebAgentCore\(\) \|\|\s*typeof window === "undefined"/s);
		expect(settingsTab).toMatch(
			/data-testid="stt-provider-section"[\s\S]{0,160}\{usesWebAgentCore\(\) \? \(/,
		);
	});
});

describe("B-FIX-7B [R5-H1]: MAS webAgentCommit separation & .pkg packaging", () => {
	it("resolves NAIA_WEB_AGENT_DIR to ../naia-agent-web and never falls back to ../naia-agent", () => {
		const fakeRepo = "/tmp/fake-naia-shell";
		const onlyAgentExists = (p: string) => p.endsWith("/naia-agent");
		expect(resolveMasWebAgentDir({}, fakeRepo, onlyAgentExists)).toBe("");

		const webAgentExists = (p: string) => p.endsWith("/naia-agent-web");
		expect(resolveMasWebAgentDir({}, fakeRepo, webAgentExists)).toBe(
			resolve(fakeRepo, "../naia-agent-web"),
		);

		expect(
			resolveMasWebAgentDir(
				{ NAIA_WEB_AGENT_DIR: "/custom/naia-agent-web" },
				fakeRepo,
				() => false,
			),
		).toBe("/custom/naia-agent-web");
	});

	it("checks out webAgentCommit into ../naia-agent-web and builds MAS .pkg via productbuild in build-installers.yml", () => {
		const workflow = readFileSync(
			resolve(REPO_ROOT, ".github/workflows/build-installers.yml"),
			"utf8",
		);
		const masStart = workflow.indexOf("\n  mas:\n");
		const msixStart = workflow.indexOf("\n  msix:\n");
		expect(masStart).toBeGreaterThan(-1);
		expect(msixStart).toBeGreaterThan(masStart);
		const masJob = workflow.slice(masStart, msixStart);

		expect(masJob).toContain('require("./packages/shell/agent-pairing.json").agentCommit');
		expect(masJob).toContain('require("./packages/shell/agent-pairing.json").webAgentCommit');
		expect(masJob).toContain("git init ../naia-agent-web");
		expect(masJob).toContain("NAIA_WEB_AGENT_DIR: ${{ github.workspace }}/../naia-agent-web");
		expect(masJob).toContain(
			"NAIA_AGENT_PROTO_DIR: ${{ github.workspace }}/../naia-agent/src/main/adapters/grpc",
		);
		expect(masJob).toContain("productbuild");
		expect(masJob).toContain("packages/shell/src-tauri/target/release/bundle/mas/*.pkg");
	});
});
