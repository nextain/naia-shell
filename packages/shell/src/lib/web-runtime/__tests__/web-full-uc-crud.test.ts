import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	addDocNote,
	appendDecisionRecord,
	deleteWorkLedgerCard,
	listDecisionRecords,
	listDocNotes,
	listWorkLedgerCards,
	toggleDocNoteDone,
	updateWorkLedgerCardStatus,
	upsertWorkLedgerCard,
} from "../../../apps/ax-dashboard/ax-opfs-adapter";
import {
	acknowledgeReminder,
	doesItemOccurOnDate,
	listScheduleItems,
	upsertScheduleItem,
} from "../../../apps/ax-dashboard/ax-store";
import { AX_TOOL_NAMES } from "../../../apps/ax-dashboard/ax-tool-specs";
import { createOpfsEmbedAdapter } from "../../../apps/ax-dashboard/embed-adapter";
import { isModelFacingToolAllowed } from "../../model-facing-tools";
import { routeCommand } from "../router";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import {
	createVivariWorkspaceDispatcher,
	createVivariWorkspaceHandler,
} from "../vivari-workspace-rpc";
import { WEB_ADK_PATH } from "../web-adk-path";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import {
	appendWebConversationMessages,
	handleWebWorkspaceCommand,
} from "../web-workspace-commands";

describe("Naia Web Shell Full UC CRUD Integration Matrix (UC-01..UC-15)", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		vi.useRealTimers();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	// ─── UC-01..05: AX Schedule CRUD + Recurring + Reminder Alerts ───────────

	it("UC-01: creates and lists AX schedules via workspace RPC with write approval enforcement", async () => {
		const denyDispatch = createVivariWorkspaceDispatcher({ fs });
		const denied = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_schedule_upsert",
					args: {
						title: "팀 주간 스탠드업",
						start: "2026-12-01T09:30",
						kind: "schedule",
						memo: "회의실 A",
					},
				},
			},
		});
		expect(denied).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});

		const authorizeWrite = vi.fn(async () => true);
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });

		const created = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				title: "팀 주간 스탠드업",
				start: "2026-12-01T09:30",
				end: "2026-12-01T10:00",
				kind: "schedule",
				reminderMinutesBefore: 10,
				memo: "회의실 A",
			},
		})) as { output: string; isError: boolean };
		expect(created.isError).toBe(false);
		const createdBody = JSON.parse(created.output) as {
			ok: boolean;
			item: { id: string; title: string; start: string };
		};
		expect(createdBody.ok).toBe(true);
		expect(createdBody.item.title).toBe("팀 주간 스탠드업");
		expect(authorizeWrite).toHaveBeenCalledTimes(1);

		const listed = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_list",
			args: { scope: "all" },
		})) as { output: string; isError: boolean };
		expect(listed.isError).toBe(false);
		const listedBody = JSON.parse(listed.output) as {
			count: number;
			items: Array<{ id: string; title: string }>;
		};
		expect(listedBody.count).toBe(1);
		expect(listedBody.items[0].id).toBe(createdBody.item.id);
	});

	it("UC-02: updates schedule fields and marks schedule complete via workspace RPC", async () => {
		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});

		const created = JSON.parse(
			(
				(await handle({
					operation: "ax_tool",
					tool: "skill_ax_schedule_upsert",
					args: {
						title: "분기 보고서 작성",
						kind: "task",
						start: "2026-12-02T14:00",
						memo: "초안",
					},
				})) as { output: string }
			).output,
		) as { item: { id: string } };

		const updated = JSON.parse(
			(
				(await handle({
					operation: "ax_tool",
					tool: "skill_ax_schedule_upsert",
					args: {
						id: created.item.id,
						title: "분기 보고서 최종 제출",
						start: "2026-12-02T16:00",
						end: "2026-12-02T17:00",
						docPath: "work/docs/q4-report.md",
						memo: "검토 완료 후 제출",
					},
				})) as { output: string }
			).output,
		) as {
			item: {
				id: string;
				title: string;
				start: string;
				end?: string;
				docPath?: string;
				memo?: string;
			};
		};
		expect(updated.item.id).toBe(created.item.id);
		expect(updated.item.title).toBe("분기 보고서 최종 제출");
		expect(updated.item.start).toBe("2026-12-02T16:00");
		expect(updated.item.end).toBe("2026-12-02T17:00");
		expect(updated.item.docPath).toBe("work/docs/q4-report.md");
		expect(updated.item.memo).toBe("검토 완료 후 제출");

		const completed = JSON.parse(
			(
				(await handle({
					operation: "ax_tool",
					tool: "skill_ax_schedule_complete",
					args: { id: created.item.id, status: "done" },
				})) as { output: string }
			).output,
		) as { item: { status: string } };
		expect(completed.item.status).toBe("done");

		const doneList = JSON.parse(
			(
				(await handle({
					operation: "ax_tool",
					tool: "skill_ax_schedule_list",
					args: { status: "done" },
				})) as { output: string }
			).output,
		) as { count: number; items: Array<{ id: string }> };
		expect(doneList.count).toBe(1);
		expect(doneList.items[0].id).toBe(created.item.id);
	});

	it("UC-03: supports recurring schedules (daily, weekly with weekdays/recurrence alias, monthly) and preserves repeat in embed adapter", async () => {
		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});

		// Weekly recurring schedule via `recurrence` alias + explicit weekdays (Mon=1, Wed=3)
		const weeklyRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				title: "매주 월요일 오전 9시 주간회의",
				kind: "routine",
				start: "2026-11-30T09:00", // Monday
				recurrence: "weekly",
				weekdays: [1, 3],
				reminderMinutesBefore: 10,
			},
		})) as { output: string; isError: boolean };
		expect(weeklyRes.isError).toBe(false);
		const weeklyItem = JSON.parse(weeklyRes.output).item;
		expect(weeklyItem.repeat).toBe("weekly");
		expect(weeklyItem.weekdays).toEqual([1, 3]);

		// Monthly recurring schedule on 31st -> clamps to Feb 28 on non-leap year
		const monthlyRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				title: "월말 정산 마감",
				kind: "routine",
				start: "2026-01-31T18:00",
				repeat: "monthly",
			},
		})) as { output: string; isError: boolean };
		expect(monthlyRes.isError).toBe(false);
		const monthlyItem = JSON.parse(monthlyRes.output).item;
		expect(monthlyItem.repeat).toBe("monthly");

		// Weekly occurs on Monday 2026-12-07 and Wednesday 2026-12-09, not Tuesday 2026-12-08
		expect(doesItemOccurOnDate(weeklyItem, new Date("2026-12-07T00:00:00"))).toBe(true);
		expect(doesItemOccurOnDate(weeklyItem, new Date("2026-12-09T00:00:00"))).toBe(true);
		expect(doesItemOccurOnDate(weeklyItem, new Date("2026-12-08T00:00:00"))).toBe(false);

		// Monthly occurs on 2026-02-28 (clamped from 31) and 2026-03-31, not 2026-02-27
		expect(doesItemOccurOnDate(monthlyItem, new Date("2026-02-28T00:00:00"))).toBe(true);
		expect(doesItemOccurOnDate(monthlyItem, new Date("2026-03-31T00:00:00"))).toBe(true);
		expect(doesItemOccurOnDate(monthlyItem, new Date("2026-02-27T00:00:00"))).toBe(false);

		// Embed adapter exposes repeat and preserves it on UI save
		const adapter = createOpfsEmbedAdapter({ fs });
		const loaded = await adapter.schedule.loadSchedule();
		const loadedWeekly = loaded.find((s) => s.id === weeklyItem.id);
		expect(loadedWeekly?.repeat).toBe("weekly");
		expect(loadedWeekly?.weekdays).toEqual([1, 3]);

		// Updating title via embed adapter without passing repeat must not wipe repeat
		await adapter.schedule.saveScheduleItem?.({
			...loadedWeekly!,
			title: "매주 월/수 주간회의 (수정)",
		});
		const afterSave = await listScheduleItems({}, fs);
		const persisted = afterSave.find((s) => s.id === weeklyItem.id);
		expect(persisted?.title).toBe("매주 월/수 주간회의 (수정)");
		expect(persisted?.repeat).toBe("weekly");
		expect(persisted?.weekdays).toEqual([1, 3]);

		// Finding #4: reject invalid repeat/recurrence, invalid weekdays, and weekdays on non-weekly; support explicit clear
		const badRepeat = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				title: "잘못된 반복",
				start: "2026-12-01T09:00",
				recurrence: "biweekly",
			},
		})) as { output: string; isError: boolean };
		expect(badRepeat.isError).toBe(true);

		const badWeekdays = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				title: "잘못된 요일",
				start: "2026-12-01T09:00",
				repeat: "weekly",
				weekdays: [1, 9],
			},
		})) as { output: string; isError: boolean };
		expect(badWeekdays.isError).toBe(true);

		const nonWeeklyWithWeekdays = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				title: "매일 일정에 요일 지정",
				start: "2026-12-01T09:00",
				repeat: "daily",
				weekdays: [1, 3],
			},
		})) as { output: string; isError: boolean };
		expect(nonWeeklyWithWeekdays.isError).toBe(true);

		const clearedWeekdaysRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				id: weeklyItem.id,
				title: "매주 월/수 주간회의 (요일 초기화)",
				start: "2026-11-30T09:00",
				repeat: "weekly",
				weekdays: [],
			},
		})) as { output: string; isError: boolean };
		expect(clearedWeekdaysRes.isError).toBe(false);
		expect(JSON.parse(clearedWeekdaysRes.output).item.weekdays).toBeUndefined();
	});

	it("UC-04: deletes AX schedule via skill_ax_schedule_delete with write approval enforcement", async () => {
		expect(AX_TOOL_NAMES).toContain("skill_ax_schedule_delete");
		expect(isModelFacingToolAllowed("skill_ax_schedule_delete")).toBe(true);

		const created = await upsertScheduleItem(
			{ title: "삭제할 일정", start: "2026-12-05T11:00" },
			fs,
		);

		// Must fail closed without authorizeWrite
		const denyDispatch = createVivariWorkspaceDispatcher({ fs });
		const denied = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_schedule_delete",
					args: { id: created.id },
				},
			},
		});
		expect(denied).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});

		// Succeeds with authorizeWrite
		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});
		const delRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_delete",
			args: { id: created.id },
		})) as { output: string; isError: boolean };
		expect(delRes.isError).toBe(false);
		expect(JSON.parse(delRes.output)).toMatchObject({
			ok: true,
			id: created.id,
			deleted: true,
		});

		// Second delete returns deleted: false cleanly
		const secondDel = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_delete",
			args: { id: created.id },
		})) as { output: string; isError: boolean };
		expect(secondDel.isError).toBe(false);
		expect(JSON.parse(secondDel.output)).toMatchObject({
			ok: true,
			id: created.id,
			deleted: false,
		});
		expect(await listScheduleItems({}, fs)).toHaveLength(0);
	});

	it("UC-05: fires due schedule reminder alerts on timer tick with dedupe and safe Notification API handling", async () => {
		const { startAxReminderWatcher } = await import(
			"../../../apps/ax-dashboard/ax-reminder-runner"
		);
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-01T08:45:00"));

		const item = await upsertScheduleItem(
			{
				title: "오전 9시 주간회의",
				kind: "routine",
				start: "2026-12-01T09:00",
				repeat: "weekly",
				reminderMinutesBefore: 10,
			},
			fs,
		);

		const notified: Array<{ title: string; body?: string }> = [];
		class MockNotification {
			static permission: NotificationPermission = "granted";
			constructor(title: string, options?: NotificationOptions) {
				notified.push({ title, body: options?.body });
			}
		}
		vi.stubGlobal("Notification", MockNotification);

		const fired: string[] = [];
		const watcher = startAxReminderWatcher({
			fs,
			intervalMs: 60_000,
			onAlerts: (alerts) => {
				for (const a of alerts) fired.push(`${a.item.id}:${a.occurrenceKey}`);
			},
		});

		// Initial check at 08:45 -> not due yet (trigger is 08:50)
		await vi.advanceTimersByTimeAsync(1_000);
		expect(fired).toHaveLength(0);
		expect(notified).toHaveLength(0);

		// Advance 5 minutes to 08:50 -> fires once
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(fired).toHaveLength(1);
		expect(fired[0]).toBe(`${item.id}:2026-12-01T09:00`);
		expect(notified).toHaveLength(1);
		expect(notified[0].title).toContain("오전 9시 주간회의");

		// Advance 2 more minutes -> deduped, must NOT spam
		await vi.advanceTimersByTimeAsync(2 * 60_000);
		expect(fired).toHaveLength(1);
		expect(notified).toHaveLength(1);

		// Acknowledge persists remindedAt so a fresh watcher also does not re-fire
		await acknowledgeReminder(item.id, "2026-12-01T09:00", fs);
		watcher.stop();

		// When Notification is denied / absent, watcher still runs without crashing
		vi.stubGlobal("Notification", undefined);
		const fired2: string[] = [];
		const watcher2 = startAxReminderWatcher({
			fs,
			intervalMs: 60_000,
			onAlerts: (alerts) => {
				for (const a of alerts) fired2.push(a.item.id);
			},
		});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fired2).toHaveLength(0);
		watcher2.stop();

		// Finding #2: checkNow reports errors via onError instead of silently swallowing,
		// and failed acknowledge un-marks firedKeys so the next check can re-alert.
		const errors: Array<{ context: string; message: string }> = [];
		const brokenFs = createMemoryWebFs();
		const retryItem = await upsertScheduleItem(
			{
				title: "재시도 알림 테스트",
				start: "2026-12-01T09:00",
				reminderMinutesBefore: 10,
			},
			brokenFs,
		);
		const readSpy = vi
			.spyOn(brokenFs, "readText")
			.mockRejectedValueOnce(new Error("opfs_read_boom"));
		const retryFired: string[] = [];
		const retryWatcher = startAxReminderWatcher({
			fs: brokenFs,
			intervalMs: 60_000,
			onError: (err, context) => {
				errors.push({
					context,
					message: err instanceof Error ? err.message : String(err),
				});
			},
			onAlerts: (alerts) => {
				for (const a of alerts) retryFired.push(`${a.item.id}:${a.occurrenceKey}`);
			},
		});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(errors).toEqual([{ context: "check", message: "opfs_read_boom" }]);
		readSpy.mockRestore();

		// Next tick succeeds and fires once
		await vi.advanceTimersByTimeAsync(60_000);
		expect(retryFired).toHaveLength(1);

		// Failed acknowledge rejects, calls onError, and un-marks firedKeys so next tick re-alerts
		const writeSpy = vi
			.spyOn(brokenFs, "writeBytes")
			.mockRejectedValueOnce(new Error("opfs_write_boom"));
		await expect(
			retryWatcher.acknowledge(retryItem.id, "2026-12-01T09:00"),
		).rejects.toThrow("opfs_write_boom");
		expect(errors).toContainEqual({
			context: "acknowledge",
			message: "opfs_write_boom",
		});
		writeSpy.mockRestore();

		await vi.advanceTimersByTimeAsync(60_000);
		expect(retryFired).toHaveLength(2);
		retryWatcher.stop();

		// Finding #5: weekly (explicit weekdays) and monthly (month-end clamp) recurring reminders fire
		const recurFs = createMemoryWebFs();
		await upsertScheduleItem(
			{
				title: "수요일 주간 스탠드업",
				start: "2026-11-30T09:00", // Mon
				repeat: "weekly",
				weekdays: [3], // Wed
				reminderMinutesBefore: 10,
			},
			recurFs,
		);
		await upsertScheduleItem(
			{
				title: "월말 정산 알림",
				start: "2026-01-31T18:00",
				repeat: "monthly",
				reminderMinutesBefore: 15,
			},
			recurFs,
		);
		vi.setSystemTime(new Date("2026-12-02T08:50:00")); // Wed
		const wedAlerts: string[] = [];
		const wedWatcher = startAxReminderWatcher({
			fs: recurFs,
			intervalMs: 60_000,
			onAlerts: (alerts) => {
				for (const a of alerts) wedAlerts.push(a.item.title);
			},
		});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(wedAlerts).toContain("수요일 주간 스탠드업");
		wedWatcher.stop();

		vi.setSystemTime(new Date("2026-02-28T17:45:00")); // Non-leap Feb 28 clamp
		const febAlerts: string[] = [];
		const febWatcher = startAxReminderWatcher({
			fs: recurFs,
			intervalMs: 60_000,
			onAlerts: (alerts) => {
				for (const a of alerts) febAlerts.push(a.item.title);
			},
		});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(febAlerts).toContain("월말 정산 알림");
		febWatcher.stop();
	});

	// ─── UC-06..09: AX Docs/Memos/Tasks/Decisions CRUD ───────────────────────

	it("UC-06: creates and reads AX doc/memo via workspace RPC with write approval", async () => {
		const denyDispatch = createVivariWorkspaceDispatcher({ fs });
		const denied = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_doc_write",
					args: { path: "work/docs/회의메모.md", content: "# 회의 메모\n핵심 안건" },
				},
			},
		});
		expect(denied).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});

		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});
		const writeRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_write",
			args: { path: "work/docs/회의메모.md", content: "# 회의 메모\n핵심 안건" },
		})) as { output: string; isError: boolean };
		expect(writeRes.isError).toBe(false);
		expect(JSON.parse(writeRes.output)).toMatchObject({
			ok: true,
			path: "work/docs/회의메모.md",
		});

		const readRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_read",
			args: { path: "work/docs/회의메모.md" },
		})) as { output: string; isError: boolean };
		expect(readRes.isError).toBe(false);
		expect(readRes.output).toBe("# 회의 메모\n핵심 안건");
	});

	it("UC-07: updates (overwrites) AX doc and filters via skill_ax_doc_list", async () => {
		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});
		await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_write",
			args: { path: "work/docs/memo-a.md", content: "# v1\n초안" },
		});
		await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_write",
			args: { path: "work/docs/memo-a.md", content: "# v2\n최종 업데이트 완료" },
		});
		await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_write",
			args: { path: "work/vibe/demo.html", content: "<h1>Demo</h1>" },
		});

		const readUpdated = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_read",
			args: { path: "work/docs/memo-a.md" },
		})) as { output: string; isError: boolean };
		expect(readUpdated.output).toContain("최종 업데이트 완료");

		const docsOnly = JSON.parse(
			(
				(await handle({
					operation: "ax_tool",
					tool: "skill_ax_doc_list",
					args: { scope: "docs", query: "최종" },
				})) as { output: string }
			).output,
		) as { count: number; files: Array<{ path: string }> };
		expect(docsOnly.count).toBe(1);
		expect(docsOnly.files[0].path).toBe("work/docs/memo-a.md");

		const vibeOnly = JSON.parse(
			(
				(await handle({
					operation: "ax_tool",
					tool: "skill_ax_doc_list",
					args: { scope: "vibe" },
				})) as { output: string }
			).output,
		) as { count: number; files: Array<{ path: string }> };
		expect(vibeOnly.count).toBe(1);
		expect(vibeOnly.files[0].path).toBe("work/vibe/demo.html");
	});

	it("UC-08: deletes AX doc via skill_ax_doc_delete with write approval & traversal guard", async () => {
		expect(AX_TOOL_NAMES).toContain("skill_ax_doc_delete");
		expect(isModelFacingToolAllowed("skill_ax_doc_delete")).toBe(true);

		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});
		await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_write",
			args: { path: "work/docs/temp-memo.md", content: "임시 메모" },
		});

		// Must fail closed without authorizeWrite
		const denyDispatch = createVivariWorkspaceDispatcher({ fs });
		const denied = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_doc_delete",
					args: { path: "work/docs/temp-memo.md" },
				},
			},
		});
		expect(denied).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});

		// Rejects path traversal
		const traversal = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_delete",
			args: { path: "../ax/schedule.json" },
		})) as { output: string; isError: boolean };
		expect(traversal.isError).toBe(true);

		// Deletes cleanly with approval
		const delRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_delete",
			args: { path: "work/docs/temp-memo.md" },
		})) as { output: string; isError: boolean };
		expect(delRes.isError).toBe(false);
		expect(JSON.parse(delRes.output)).toMatchObject({
			ok: true,
			path: "work/docs/temp-memo.md",
			deleted: true,
		});

		const readAfter = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_read",
			args: { path: "work/docs/temp-memo.md" },
		})) as { output: string; isError: boolean };
		expect(readAfter.isError).toBe(true);

		const listAfter = JSON.parse(
			(
				(await handle({
					operation: "ax_tool",
					tool: "skill_ax_doc_list",
					args: { scope: "docs" },
				})) as { output: string }
			).output,
		) as { files: Array<{ path: string }> };
		expect(listAfter.files.map((f) => f.path)).not.toContain(
			"work/docs/temp-memo.md",
		);

		// Finding #3: deleting an already-deleted/missing doc returns deleted: false
		const secondDelRes = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_doc_delete",
			args: { path: "work/docs/temp-memo.md" },
		})) as { output: string; isError: boolean };
		expect(secondDelRes.isError).toBe(false);
		expect(JSON.parse(secondDelRes.output)).toMatchObject({
			ok: true,
			path: "work/docs/temp-memo.md",
			deleted: false,
		});

		// Finding #3: missing fs.removeFile fails explicitly instead of silently reporting deleted: true
		const fsWithoutRemove = { ...fs, removeFile: undefined };
		const handleNoRm = createVivariWorkspaceHandler({
			fs: fsWithoutRemove,
			authorizeWrite: async () => true,
		});
		await handleNoRm({
			operation: "ax_tool",
			tool: "skill_ax_doc_write",
			args: { path: "work/docs/no-rm.md", content: "hello" },
		});
		const noRmRes = (await handleNoRm({
			operation: "ax_tool",
			tool: "skill_ax_doc_delete",
			args: { path: "work/docs/no-rm.md" },
		})) as { output: string; isError: boolean };
		expect(noRmRes.isError).toBe(true);
	});

	it("UC-09: supports AX work ledger tasks, decisions, and doc notes full CRUD", async () => {
		// Work Ledger CRUD
		const card = await upsertWorkLedgerCard(
			{
				title: "신규 온보딩 문서 정리",
				status: "open",
				due: "2026-12-10",
				note: "초안 작성 중",
				resultDocPath: "work/docs/onboarding.md",
			},
			fs,
		);
		expect((await listWorkLedgerCards(fs)).map((c) => c.id)).toContain(card.id);

		const doneCard = await updateWorkLedgerCardStatus(card.id, "done", fs);
		expect(doneCard?.status).toBe("done");
		expect(doneCard?.checkedAt).toBeTruthy();

		expect(await deleteWorkLedgerCard(card.id, fs)).toBe(true);
		expect(await listWorkLedgerCards(fs)).toHaveLength(0);

		// Decisions CRUD
		const decision = await appendDecisionRecord(
			{
				code: "APPROVE-UC09",
				toolName: "skill_ax_doc_write",
				target: "work/docs/onboarding.md",
				payloadHash: "sha256-abc",
				verdict: "approved",
			},
			fs,
		);
		const decisions = await listDecisionRecords(fs);
		expect(decisions.map((d) => d.id)).toContain(decision.id);

		// Doc Notes CRUD
		const note = await addDocNote(
			"work/docs/onboarding.md",
			{ quote: "핵심 섹션", text: "예시 추가 필요" },
			fs,
		);
		expect((await listDocNotes("work/docs/onboarding.md", fs))[0].status).toBe(
			"open",
		);
		await toggleDocNoteDone("work/docs/onboarding.md", note.id, fs);
		expect((await listDocNotes("work/docs/onboarding.md", fs))[0].status).toBe(
			"resolved",
		);
	});

	// ─── UC-10..11: Memory Full CRUD ─────────────────────────────────────────

	it("UC-10: performs full Memory CRUD round-trip (save -> list -> search -> delete -> verify gone)", async () => {
		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});

		const saved = (await handle({
			operation: "memory_save",
			content: "사용자는 매주 월요일 오전 9시에 아메리카노를 선호한다",
			category: "preference",
			source: "chat",
		})) as { fact: { id: string; content: string; category: string } };
		expect(saved.fact.id).toBeTruthy();
		expect(saved.fact.category).toBe("preference");

		const listed = (await handle({ operation: "memory_list" })) as {
			facts: Array<{ id: string; content: string }>;
		};
		expect(listed.facts).toHaveLength(1);
		expect(listed.facts[0].id).toBe(saved.fact.id);

		const searched = (await handle({
			operation: "memory_search",
			query: "아메리카노",
			limit: 5,
		})) as { facts: Array<{ id: string }> };
		expect(searched.facts).toHaveLength(1);
		expect(searched.facts[0].id).toBe(saved.fact.id);

		const deleted = (await handle({
			operation: "memory_delete",
			id: saved.fact.id,
		})) as { deleted: boolean };
		expect(deleted.deleted).toBe(true);

		const afterList = (await handle({ operation: "memory_list" })) as {
			facts: unknown[];
		};
		expect(afterList.facts).toHaveLength(0);
	});

	it("UC-11: rejects empty memory fact and handles missing memory delete cleanly", async () => {
		const dispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite: async () => true,
		});

		const emptyRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: { operation: "memory_save", content: "   " },
			},
		});
		expect(emptyRes).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "memory_fact_empty" },
		});

		const missingDel = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-2",
				request: { operation: "memory_delete", id: "non-existent-id" },
			},
		});
		expect(missingDel).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-2", result: { deleted: false } },
		});
	});

	// ─── UC-12..13: KB Round-Trip + ADK Skills ───────────────────────────────

	it("UC-12: compiles and searches workspace KB across knowledge/ and work/docs/ via RPC", async () => {
		await fs.writeBytes(
			"naia-adk/knowledge/architecture.md",
			"# 아키텍처 가이드\nNaia Web Shell은 브라우저 OPFS와 Vivari 샌드박스를 사용한다.",
		);
		await fs.writeBytes(
			"naia-adk/work/docs/runbook.md",
			"# 운영 런북\n반복일정 알림은 로컬 타이머로 동작한다.",
		);

		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});

		const sources = (await handle({ operation: "kb_sources" })) as {
			sources: Array<{ path: string }>;
		};
		expect(sources.sources.map((s) => s.path)).toEqual([
			"knowledge/architecture.md",
			"work/docs/runbook.md",
		]);

		const compiled = (await handle({
			operation: "kb_compile",
			scope: "workspace",
		})) as { scope: string; sources: number; cards: number };
		expect(compiled.scope).toBe("workspace");
		expect(compiled.sources).toBe(2);
		expect(compiled.cards).toBeGreaterThan(0);

		const search = (await handle({
			operation: "kb_search",
			query: "OPFS Vivari",
			scope: "workspace",
			limit: 5,
		})) as { totalCards: number; hits: Array<{ title: string; snippet: string }> };
		expect(search.totalCards).toBeGreaterThan(0);
		expect(search.hits.length).toBeGreaterThan(0);
		expect(search.hits[0].snippet).toContain("OPFS");
	});

	it("UC-13: lists and reads bundled ADK skills and advertises delete AX tools in developer instructions", async () => {
		await fs.writeBytes(
			"naia-adk/.agents/skills/schedule-helper/SKILL.md",
			"---\nname: schedule-helper\ndescription: Manage recurring schedules\n---\n# Schedule Helper",
		);
		await fs.writeBytes(
			"naia-adk/.agents/skills/doc-writer/SKILL.md",
			"---\nname: doc-writer\ndescription: Draft AX docs\n---\n# Doc Writer",
		);
		await fs.writeBytes("naia-adk/AGENTS.md", "# Naia Workspace\nAlways be concise.");

		const handle = createVivariWorkspaceHandler({ fs });

		const list = (await handle({ operation: "skill_list" })) as {
			skills: Array<{ name: string; description: string }>;
		};
		expect(list.skills.map((s) => s.name)).toEqual([
			"doc-writer",
			"schedule-helper",
		]);

		const read = (await handle({
			operation: "skill_read",
			name: "schedule-helper",
		})) as { skill: { name: string; content: string } | null };
		expect(read.skill?.content).toContain("# Schedule Helper");

		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).toContain("skill_ax_schedule_delete");
		expect(instructions).toContain("skill_ax_doc_delete");
		expect(instructions).toContain("schedule-helper");
	});

	// ─── UC-14..15: Workspace Explorer + System Info + Web Search + Conversations ───

	it("UC-14: lists /workspace mounts, reads/writes files, and supports workspace_list_dirs & workspace_list_files_recursive", async () => {
		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
		});

		await handle({
			operation: "write",
			path: "/workspace/docs/guide.md",
			text: "# Guide\nHello explorer",
		});
		await fs.writeBytes("naia-adk/ax/schedule.json", '{"version":1,"items":[]}');
		await fs.writeBytes(
			"naia-adk/conversations/s1.jsonl",
			'{"role":"user","content":"hi","timestamp":1000}\n',
		);

		const rootEntries = (await handle({
			operation: "list",
			path: "/workspace",
		})) as { entries: string[] };
		expect(rootEntries.entries).toEqual(
			expect.arrayContaining(["work", "ax", "conversations"]),
		);

		const workEntries = (await handle({
			operation: "list",
			path: "/workspace/work",
		})) as { entries: string[] };
		expect(workEntries.entries).toContain("docs");

		const axEntries = (await handle({
			operation: "list",
			path: "/workspace/ax",
		})) as { entries: string[] };
		expect(axEntries.entries).toContain("schedule.json");

		const convEntries = (await handle({
			operation: "list",
			path: "/workspace/conversations",
		})) as { entries: string[] };
		expect(convEntries.entries).toContain("s1.jsonl");

		const readBack = (await handle({
			operation: "read",
			path: "/workspace/docs/guide.md",
			encoding: "utf8",
		})) as { text: string | null };
		expect(readBack.text).toBe("# Guide\nHello explorer");

		const dirList = (await routeCommand("workspace_list_dirs", {
			path: WEB_ADK_PATH,
		})) as Array<{ name: string; is_dir: boolean }>;
		expect(dirList.map((e) => e.name)).toContain("work");

		const recursive = (await routeCommand("workspace_list_files_recursive", {
			root: WEB_ADK_PATH,
		})) as string[];
		expect(recursive.some((p) => p.endsWith("work/docs/guide.md"))).toBe(true);
	});

	it("UC-15: supports system_info, web_search, and conversation .jsonl persistence CRUD", async () => {
		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				results: [
					{
						title: "Naia Docs",
						url: "https://example.test/naia",
						snippet: "Web shell documentation",
					},
				],
			}),
		})) as unknown as typeof fetch;

		const handle = createVivariWorkspaceHandler({
			fs,
			fetch: mockFetch,
			webSearchUrl: "https://gateway.test/v1/web-search",
			apiKey: "uc15-bearer-key",
		});

		const sys = (await handle({ operation: "system_info" })) as {
			platform: string;
			conversationsDir: string;
			storage: { usageBytes: number | null };
		};
		expect(typeof sys.platform).toBe("string");
		expect(sys.conversationsDir).toContain("conversations");

		const search = (await handle({
			operation: "web_search",
			query: "Naia Web Shell",
			limit: 3,
		})) as { results: Array<{ title: string; url: string }>; source: string };
		expect(search.results).toHaveLength(1);
		expect(search.results[0].title).toBe("Naia Docs");
		expect(search.source).toBe("https://gateway.test/v1/web-search");
		expect(mockFetch).toHaveBeenCalledWith(
			"https://gateway.test/v1/web-search?q=Naia%20Web%20Shell&limit=3",
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Accept: "application/json",
					Authorization: "Bearer uc15-bearer-key",
				}),
			}),
		);

		// Conversation .jsonl persistence round-trip
		await appendWebConversationMessages(
			"uc-session-1",
			[
				{ role: "user", content: "반복일정 등록해줘", timestamp: 1700000001000 },
				{ role: "assistant", content: "등록했습니다.", timestamp: 1700000002000 },
			],
			fs,
		);

		const listedJson = (await handleWebWorkspaceCommand(
			"list_conversations",
			{ adkPath: WEB_ADK_PATH },
			fs,
		)) as string;
		const listed = JSON.parse(listedJson) as {
			sessions: Array<{ key: string; label: string; messageCount: number }>;
		};
		expect(listed.sessions).toHaveLength(1);
		expect(listed.sessions[0]).toMatchObject({
			key: "uc-session-1",
			label: "반복일정 등록해줘",
			messageCount: 2,
		});

		const rawJsonl = (await handleWebWorkspaceCommand(
			"read_conversation",
			{ adkPath: WEB_ADK_PATH, sessionId: "uc-session-1" },
			fs,
		)) as string;
		expect(rawJsonl).toContain("반복일정 등록해줘");
		expect(rawJsonl).toContain("등록했습니다.");

		await handleWebWorkspaceCommand(
			"delete_conversation",
			{ adkPath: WEB_ADK_PATH, sessionId: "uc-session-1" },
			fs,
		);
		const afterDel = JSON.parse(
			(await handleWebWorkspaceCommand(
				"list_conversations",
				{ adkPath: WEB_ADK_PATH },
				fs,
			)) as string,
		) as { sessions: unknown[] };
		expect(afterDel.sessions).toHaveLength(0);
	});
});
