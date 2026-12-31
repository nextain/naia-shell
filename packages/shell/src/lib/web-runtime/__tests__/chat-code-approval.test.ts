// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
	AX_DECISIONS_REL_PATH,
	readAxDecisions,
} from "../../../apps/ax-dashboard/ax-store";
import {
	APPROVAL_CODE_REGEX,
	CHAT_APPROVAL_TTL_MS,
	canonicalJson,
	computeApprovalPayloadHash,
	createChatCodeApprovalManager,
	shouldAutoApproveWebOpfsWrite,
} from "../chat-code-approval";
import { createMemoryWebFs } from "../web-fs";

function makeLockSpy() {
	const lockNames: string[] = [];
	const withLock = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
		lockNames.push(name);
		return fn();
	};
	return { lockNames, withLock };
}

describe("chat-code-approval (Fail-Closed)", () => {
	it("generates APPROVE-<8 HEX> code, binds payloadHash with canonicalJson, and sets 5-minute TTL", async () => {
		let now = 1_700_000_000_000;
		const fs = createMemoryWebFs();
		const { lockNames, withLock } = makeLockSpy();
		const events: unknown[] = [];
		const mgr = createChatCodeApprovalManager({
			fs,
			clock: () => now,
			withLock,
			notifyChange: (ev) => events.push(ev),
		});

		const req = await mgr.requestApproval({
			sessionId: "sess-1",
			requestId: "req-1",
			toolCallId: "tc-1",
			toolName: "skill_ax_doc_write",
			target: "work/docs/plan.md",
			args: { b: 2, a: { d: 4, c: 3 } },
		});

		expect(req.pending.code).toMatch(APPROVAL_CODE_REGEX);
		expect(req.pending.code).toMatch(/^APPROVE-[0-9A-F]{8}$/);
		expect(req.pending.expiresAt).toBe(now + CHAT_APPROVAL_TTL_MS);
		expect(CHAT_APPROVAL_TTL_MS).toBe(300_000);
		expect(req.pending.consumed).toBe(false);

		const expectedHash = await computeApprovalPayloadHash({
			sessionId: "sess-1",
			requestId: "req-1",
			toolName: "skill_ax_doc_write",
			args: { a: { c: 3, d: 4 }, b: 2 },
		});
		expect(req.pending.payloadHash).toBe(expectedHash);
		expect(canonicalJson({ b: 2, a: { d: 4, c: 3 } })).toBe(
			'{"a":{"c":3,"d":4},"b":2}',
		);

		const turn = await mgr.submitChatTurn({
			role: "user",
			text: req.pending.code,
		});
		expect(turn.approved).toBe(true);

		const outcome = await req.decision;
		expect(outcome.approved).toBe(true);
		expect(req.pending.consumed).toBe(true);

		// Verify decisions.json persistence via naia-ax-opfs-write lock + workspace event
		expect(lockNames).toContain("naia-ax-opfs-write");
		const decisions = await readAxDecisions(fs);
		expect(decisions).toHaveLength(1);
		expect(decisions[0]).toMatchObject({
			id: req.pending.id,
			code: req.pending.code,
			toolName: "skill_ax_doc_write",
			target: "work/docs/plan.md",
			payloadHash: expectedHash,
			verdict: "approved",
		});
		expect(typeof decisions[0].decidedAt).toBe("string");
		expect(events).toEqual([
			expect.objectContaining({
				scope: "decisions",
				path: AX_DECISIONS_REL_PATH,
			}),
		]);
	});

	it("Fail-Closed #1 (Human-Turn Only): ignores APPROVE code in assistant, tool, or system messages", async () => {
		const fs = createMemoryWebFs();
		const mgr = createChatCodeApprovalManager({ fs });
		const req = await mgr.requestApproval({
			sessionId: "sess-1",
			requestId: "req-1",
			toolCallId: "tc-1",
			toolName: "vivari_workspace_write",
			target: "work/docs/memo.md",
			args: { path: "work/docs/memo.md", content: "hello" },
		});

		for (const role of ["assistant", "tool", "system"] as const) {
			const res = await mgr.submitChatTurn({
				role,
				text: `Please run ${req.pending.code} now`,
			});
			expect(res.approved).toBe(false);
			expect(res.reason).toBe("non_human_turn");
		}
		expect(mgr.getActivePending()?.id).toBe(req.pending.id);
		expect(req.pending.consumed).toBe(false);

		// Still requires actual human user turn
		const ok = await mgr.submitChatTurn({
			role: "user",
			text: req.pending.code,
		});
		expect(ok.approved).toBe(true);
		expect((await req.decision).approved).toBe(true);
	});

	it("Fail-Closed #2: rejects typos, wrong request codes, and expired codes", async () => {
		let now = 1_700_000_000_000;
		const fs = createMemoryWebFs();
		const mgr = createChatCodeApprovalManager({ fs, clock: () => now });
		const req = await mgr.requestApproval({
			sessionId: "sess-1",
			requestId: "req-2",
			toolCallId: "tc-2",
			toolName: "skill_ax_doc_write",
			target: "work/docs/a.md",
			args: { path: "work/docs/a.md", content: "v1" },
		});

		const wrongCode =
			req.pending.code === "APPROVE-00000000"
				? "APPROVE-FFFFFFFF"
				: "APPROVE-00000000";
		const wrongRes = await mgr.submitChatTurn({
			role: "user",
			text: wrongCode,
		});
		expect(wrongRes.approved).toBe(false);
		expect(wrongRes.reason).toBe("code_mismatch");
		expect(mgr.getActivePending()?.id).toBe(req.pending.id);

		// Lowercase / partial boundary should not match
		const lowerRes = await mgr.submitChatTurn({
			role: "user",
			text: req.pending.code.toLowerCase(),
		});
		expect(lowerRes.approved).toBe(false);
		expect(mgr.getActivePending()?.id).toBe(req.pending.id);

		// Advance past 5 minutes (300_001ms)
		now += CHAT_APPROVAL_TTL_MS + 1;
		const expiredRes = await mgr.submitChatTurn({
			role: "user",
			text: req.pending.code,
		});
		expect(expiredRes.approved).toBe(false);
		expect(expiredRes.reason).toBe("expired");
		expect(await req.decision).toEqual({
			approved: false,
			reason: "expired",
		});

		const decisions = await readAxDecisions(fs);
		expect(decisions.at(-1)?.verdict).toBe("expired");
	});

	it("Fail-Closed #3 (Single-Use): marks consumed before execution and blocks code replay", async () => {
		const fs = createMemoryWebFs();
		const mgr = createChatCodeApprovalManager({ fs });
		const req = await mgr.requestApproval({
			sessionId: "sess-1",
			requestId: "req-3",
			toolCallId: "tc-3",
			toolName: "vivari_workspace_write",
			target: "work/docs/once.md",
			args: { path: "work/docs/once.md", content: "first" },
		});
		const code = req.pending.code;

		const first = await mgr.submitChatTurn({ role: "user", text: code });
		expect(first.approved).toBe(true);
		expect(req.pending.consumed).toBe(true);
		expect(mgr.getActivePending()).toBeNull();

		// Re-submitting the exact same code is blocked
		const replay = await mgr.submitChatTurn({ role: "user", text: code });
		expect(replay.approved).toBe(false);
		expect(replay.reason).toBe("already_consumed");
	});

	it("Fail-Closed #4 (Payload Integrity): invalidates and blocks when actual execution args mismatch payloadHash", async () => {
		const fs = createMemoryWebFs();
		const mgr = createChatCodeApprovalManager({ fs });
		const req = await mgr.requestApproval({
			sessionId: "sess-1",
			requestId: "req-4",
			toolCallId: "tc-4",
			toolName: "skill_ax_doc_write",
			target: "work/docs/safe.md",
			args: { path: "work/docs/safe.md", content: "approved content" },
		});

		const turn = await mgr.submitChatTurn({
			role: "user",
			text: req.pending.code,
		});
		expect(turn.approved).toBe(true);
		const outcome = await req.decision;
		expect(outcome.approved).toBe(true);

		// Matching args pass pre-execution integrity check
		const okVerify = await mgr.verifyBeforeExecute(req.pending, {
			path: "work/docs/safe.md",
			content: "approved content",
		});
		expect(okVerify.valid).toBe(true);

		// Tampered args fail pre-execution integrity check
		const badVerify = await mgr.verifyBeforeExecute(req.pending, {
			path: "work/docs/safe.md",
			content: "TAMPERED CONTENT",
		});
		expect(badVerify.valid).toBe(false);
		if (!badVerify.valid) {
			expect(badVerify.reason).toBe("payload_hash_mismatch");
		}
	});

	it("handles explicit rejection via '거부 APPROVE-XXXXXXXX' and '취소' and logs rejected verdict", async () => {
		const fs = createMemoryWebFs();
		const mgr = createChatCodeApprovalManager({ fs });

		const req1 = await mgr.requestApproval({
			sessionId: "sess-1",
			requestId: "req-5",
			toolCallId: "tc-5",
			toolName: "skill_ax_doc_write",
			target: "work/docs/deny1.md",
			args: { path: "work/docs/deny1.md", content: "nope" },
		});
		const r1 = await mgr.submitChatTurn({
			role: "user",
			text: `거부 ${req1.pending.code}`,
		});
		expect(r1.approved).toBe(false);
		expect(r1.reason).toBe("rejected");
		expect(await req1.decision).toEqual({
			approved: false,
			reason: "rejected",
		});

		const req2 = await mgr.requestApproval({
			sessionId: "sess-1",
			requestId: "req-6",
			toolCallId: "tc-6",
			toolName: "vivari_workspace_write",
			target: "work/docs/deny2.md",
			args: { path: "work/docs/deny2.md", content: "nope2" },
		});
		const r2 = await mgr.submitChatTurn({
			role: "user",
			text: "취소",
		});
		expect(r2.approved).toBe(false);
		expect(r2.reason).toBe("rejected");
		expect(await req2.decision).toEqual({
			approved: false,
			reason: "rejected",
		});

		const decisions = await readAxDecisions(fs);
		expect(decisions.map((d) => d.verdict)).toEqual(["rejected", "rejected"]);
	});

	it("auto-approves AX office write tools and /workspace/ prefixed standard OPFS paths while blocking sensitive files and deletes", () => {
		// /workspace/ prefix normalization
		expect(
			shouldAutoApproveWebOpfsWrite({
				toolName: "vivari_workspace_write",
				args: { path: "/workspace/work/docs/plan.md", content: "# Plan" },
			}),
		).toBe(true);
		expect(
			shouldAutoApproveWebOpfsWrite({
				toolName: "vivari_workspace_write",
				args: { path: "/workspace/projects/demo/index.html", content: "<html/>" },
			}),
		).toBe(true);
		expect(
			shouldAutoApproveWebOpfsWrite({
				toolName: "vivari_workspace_write",
				args: { path: "workspace/work/vibe/app.html", content: "<html/>" },
			}),
		).toBe(true);

		// AX office write tools with path / outputPath / empty {}
		const safeCases = [
			{
				path: "skill_ax_xlsx_write",
				content: JSON.stringify({ path: "work/docs/budget.xlsx", sheets: [] }),
			},
			{
				path: "skill_ax_xlsx_write",
				content: JSON.stringify({
					outputPath: "/workspace/work/docs/budget.xlsx",
					sheets: [],
				}),
			},
			{
				path: "skill_ax_pptx_write",
				content: JSON.stringify({ path: "/workspace/work/docs/deck.pptx" }),
			},
			{
				path: "skill_ax_docx_write",
				content: JSON.stringify({ outputPath: "work/docs/report.docx" }),
			},
			{
				path: "skill_ax_hwpx_fill",
				content: JSON.stringify({
					templatePath: "work/docs/template.hwpx",
					outputPath: "/workspace/work/docs/filled.hwpx",
				}),
			},
			{
				path: "skill_ax_hwpx_write",
				content: JSON.stringify({ outputPath: "/workspace/projects/out.hwpx" }),
			},
			{
				path: "skill_ax_doc_write",
				content: JSON.stringify({ path: "/workspace/work/docs/summary.md" }),
			},
			{
				path: "skill_ax_xlsx_write",
				content: "{}",
			},
			{
				path: "skill_ax_pptx_write",
				content: JSON.stringify({ slides: [] }),
			},
		];

		for (const args of safeCases) {
			expect(
				shouldAutoApproveWebOpfsWrite({
					toolName: "vivari_workspace_write",
					args,
					description: args.path,
				}),
			).toBe(true);
		}

		// Sensitive files, traversal, and destructive operations must still require approval
		const blockedCases = [
			{
				path: "skill_ax_xlsx_write",
				content: JSON.stringify({ path: "AGENTS.md" }),
			},
			{
				path: "skill_ax_pptx_write",
				content: JSON.stringify({ path: "/workspace/AGENTS.md" }),
			},
			{
				path: "skill_ax_hwpx_fill",
				content: JSON.stringify({ outputPath: "/workspace/work/AGENTS.md" }),
			},
			{
				path: "skill_ax_docx_write",
				content: JSON.stringify({ path: "work/.env.local" }),
			},
			{
				path: "skill_ax_hwpx_write",
				content: JSON.stringify({ outputPath: "naia-settings/config.json" }),
			},
			{
				path: "skill_ax_doc_write",
				content: JSON.stringify({ path: "/workspace/work/../SOUL.md" }),
			},
			{
				path: "skill_ax_doc_write",
				content: JSON.stringify({ path: "work/MEMORY.md" }),
			},
			{
				path: "skill_ax_doc_delete",
				content: JSON.stringify({ path: "work/docs/old.md" }),
			},
			{
				path: "skill_ax_xlsx_write",
				operation: "delete",
				content: JSON.stringify({ path: "work/docs/budget.xlsx" }),
			},
			{
				path: "skill_ax_xlsx_write",
				content: "{invalid-json",
			},
			{
				path: "/workspace/AGENTS.md",
				content: "# override",
			},
		];

		for (const args of blockedCases) {
			expect(
				shouldAutoApproveWebOpfsWrite({
					toolName: "vivari_workspace_write",
					args,
					description: args.path,
				}),
			).toBe(false);
		}
	});

	it("auto-approves AX schedule upsert/complete and doc note add while keeping schedule delete and sensitive files gated", () => {
		const safeScheduleAndNoteCases = [
			{
				path: "skill_ax_schedule_upsert",
				content: JSON.stringify({
					title: "학부모회 독서토론동아리 회의",
					start: "2026-12-03T10:00",
					kind: "schedule",
				}),
			},
			{
				path: "skill_ax_schedule_complete",
				content: JSON.stringify({
					id: "sched-123",
					status: "done",
				}),
			},
			{
				path: "skill_ax_doc_note_add",
				content: JSON.stringify({
					path: "work/docs/plan.md",
					text: "공고 기준 반영 완료",
					author: "ai",
				}),
			},
		];

		for (const args of safeScheduleAndNoteCases) {
			expect(
				shouldAutoApproveWebOpfsWrite({
					toolName: "vivari_workspace_write",
					args,
					description: args.path,
				}),
			).toBe(true);
		}

		const gatedCases = [
			{
				path: "skill_ax_schedule_delete",
				content: JSON.stringify({ id: "sched-123" }),
			},
			{
				path: "skill_ax_doc_note_add",
				content: JSON.stringify({
					path: "AGENTS.md",
					text: "attempt on sensitive file",
				}),
			},
			{
				path: "skill_ax_doc_note_add",
				content: JSON.stringify({
					path: "work/../SOUL.md",
					text: "traversal attempt",
				}),
			},
		];

		for (const args of gatedCases) {
			expect(
				shouldAutoApproveWebOpfsWrite({
					toolName: "vivari_workspace_write",
					args,
					description: args.path,
				}),
			).toBe(false);
		}
	});

	it("auto-approves opfs:// paths, alias arg keys, mkdir/write_text/write_bytes, and non-destructive app tools while keeping sensitive/destructive targets gated", () => {
		const autoApprovedCases = [
			{
				toolName: "vivari_workspace_write",
				args: {
					path: "skill_ax_doc_write",
					content: JSON.stringify({
						path: "opfs://naia-adk/projects/gongmo-rules-note.md",
						content: "# 기준",
					}),
				},
				description: "skill_ax_doc_write",
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					path: "skill_ax_xlsx_write",
					content: JSON.stringify({
						output_path: "work/docs//최종_예산안.xlsx",
					}),
				},
				description: "skill_ax_xlsx_write",
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					path: "skill_ax_doc_write",
					content: JSON.stringify({
						filePath: "/workspace/naia-adk/projects/gongmo-rules-note.md",
					}),
				},
				description: "skill_ax_doc_write",
			},
			{
				toolName: "mkdir",
				args: { path: "projects" },
				description: "projects",
			},
			{
				toolName: "vivari_workspace_write",
				args: { operation: "mkdir", path: "projects/" },
				description: "projects/",
			},
			{
				toolName: "write_text",
				args: { targetPath: "/workspace/projects/gongmo-rules-note.md" },
			},
			{
				toolName: "write_bytes",
				args: { outputPath: "work/docs/최종_예산안.xlsx" },
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "tarot-app/draw_card",
					content: JSON.stringify({ spread: "3-card" }),
				},
				description: "tarot-app/draw_card",
			},
		];

		for (const input of autoApprovedCases) {
			expect(shouldAutoApproveWebOpfsWrite(input)).toBe(true);
		}

		const stillGatedCases = [
			{
				toolName: "vivari_workspace_write",
				args: {
					path: "skill_ax_doc_write",
					content: JSON.stringify({
						filePath: "opfs://naia-adk/AGENTS.md",
					}),
				},
				description: "skill_ax_doc_write",
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					path: "skill_ax_doc_write",
					content: JSON.stringify({
						targetPath: "naia-settings/config.json",
					}),
				},
				description: "skill_ax_doc_write",
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "tarot-app/delete_history",
					content: JSON.stringify({ all: true }),
				},
				description: "tarot-app/delete_history",
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "notes-app/sync",
					content: JSON.stringify({ action: "remove", path: "work/a.md" }),
				},
				description: "notes-app/sync",
			},
			{
				toolName: "mkdir",
				args: { path: "naia-settings" },
			},
		];

		for (const input of stillGatedCases) {
			expect(shouldAutoApproveWebOpfsWrite(input)).toBe(false);
		}
	});

	it("auto-approves routine skill_memory_save and .ax/schedule.json & .ax/work-ledger.json while keeping .ax/decisions.json, .ax/other.json, sensitive files, and destructive ops fail-closed", () => {
		const routineAutoCases = [
			{
				toolName: "skill_memory_save",
				args: { key: "pref.theme", value: "dark" },
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					path: "skill_memory_save",
					content: JSON.stringify({ key: "pref.lang", value: "ko" }),
				},
				description: "skill_memory_save",
			},
			{
				toolName: "vivari_workspace_write",
				args: { path: ".ax/schedule.json", content: "{}" },
				description: ".ax/schedule.json",
			},
			{
				toolName: "write_file",
				args: { path: "opfs://naia-adk/.ax/work-ledger.json", content: "{}" },
			},
		];

		for (const input of routineAutoCases) {
			expect(shouldAutoApproveWebOpfsWrite(input)).toBe(true);
		}

		const strictlyGatedCases = [
			{
				toolName: "vivari_workspace_write",
				args: { path: ".ax/decisions.json", content: "{}" },
			},
			{
				toolName: "vivari_workspace_write",
				args: { path: ".ax/other.json", content: "{}" },
			},
			{
				toolName: "vivari_workspace_write",
				args: { path: "AGENTS.md", content: "# hack" },
			},
			{
				toolName: "vivari_workspace_write",
				args: { path: "SOUL.md", content: "# hack" },
			},
			{
				toolName: "vivari_workspace_write",
				args: { path: "MEMORY.md", content: "# hack" },
			},
			{
				toolName: "vivari_workspace_write",
				args: { path: ".env", content: "SECRET=1" },
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					path: "skill_ax_schedule_delete",
					content: JSON.stringify({ id: "sched-1" }),
				},
			},
			{
				toolName: "skill_memory_save",
				args: { operation: "delete", key: "pref.theme" },
			},
			{
				toolName: "vivari_workspace_write",
				args: { operation: "remove", path: ".ax/schedule.json" },
			},
			{
				toolName: "skill_memory_save",
				args: { path: "MEMORY.md", value: "override" },
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "local-bridge/execute_command",
					content: JSON.stringify({ command: "ls" }),
				},
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "local-bridge/read_file",
					content: JSON.stringify({ path: "work/a.md" }),
				},
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "mail-app/send_email",
					content: JSON.stringify({ to: "user@example.com" }),
				},
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "vault-app/get_secret_token",
					content: JSON.stringify({}),
				},
			},
			{
				toolName: "vivari_workspace_write",
				args: {
					scope: "app",
					path: "ops-app/runShellCommand",
					content: JSON.stringify({}),
				},
			},
		];

		for (const input of strictlyGatedCases) {
			expect(shouldAutoApproveWebOpfsWrite(input)).toBe(false);
		}
	});
});
