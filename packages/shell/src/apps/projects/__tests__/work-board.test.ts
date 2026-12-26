import { afterEach, describe, expect, it, vi } from "vitest";
import { createVivariWorkspaceHandler } from "../../../lib/web-runtime/vivari-workspace-rpc";
import { type WebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import {
	readWorkLedgerStore,
	upsertWorkLedgerCard,
} from "../../ax-dashboard/ax-opfs-adapter";
import {
	type AxScheduleItem,
	readScheduleStore,
	upsertScheduleItem,
} from "../../ax-dashboard/ax-store";
import {
	agenda,
	buildSnapshot,
	loadWork,
	localDue,
	moveMonth,
} from "../work-board";

function memory() {
	const files = new Map<string, string>();
	const fs: WebFs = {
		readText: async (path) => files.get(path) ?? null,
		writeBytes: async (path, value) => {
			files.set(
				path,
				typeof value === "string" ? value : new TextDecoder().decode(value),
			);
		},
		ensureDir: async () => {},
		exists: async (path) => files.has(path),
	};
	return { fs, files };
}

describe("UC-WEB-WORK-1219", () => {
	afterEach(() => setWebFsForTests(null));

	it("tracks harness task registration and completion without copying meetings into work", async () => {
		const { fs } = memory();
		setWebFsForTests(fs);
		const authorizeWrite = vi.fn(async () => true);
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		await upsertWorkLedgerCard(
			{
				id: "a",
				title: "Review",
				role: "Ada",
				status: "waiting_human",
				due: "2028-02-29",
			},
			fs,
		);
		const created = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_upsert",
			args: {
				id: "b",
				title: "Draft",
				kind: "task",
				status: "doing",
				start: "2028-02-29T12:00",
			},
		})) as { output: string; isError: boolean };
		expect(created.isError).toBe(false);
		await upsertScheduleItem(
			{
				id: "c",
				title: "Meeting",
				kind: "schedule",
				start: "2028-02-29T15:00",
			},
			fs,
		);
		const snapshot = await loadWork();
		expect(snapshot.tasks.map((task) => [task.title, task.status])).toEqual([
			["Review", "waiting"],
			["Draft", "active"],
		]);
		expect(snapshot.tasks[1].scheduled).toBe("2028-02-29T12:00");
		expect(snapshot.tasks[1].due).toBeNull();
		const day = agenda(snapshot, new Date(2028, 1, 29));
		expect(day.deadlines.map((item) => item.title)).toEqual(["Review"]);
		expect(day.events.map((item) => item.title)).toEqual(["Draft", "Meeting"]);
		const completed = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_schedule_complete",
			args: { id: JSON.parse(created.output).item.id, status: "done" },
		})) as { isError: boolean };
		expect(completed.isError).toBe(false);
		expect(authorizeWrite).toHaveBeenCalledTimes(2);
		const reloaded = await loadWork();
		expect(reloaded.tasks.map((task) => task.status)).toEqual([
			"waiting",
			"done",
		]);
		expect(agenda(reloaded, new Date(2028, 1, 29)).events[0].status).toBe(
			"done",
		);
	});
	it("preserves all-day deadlines and localizes timed deadlines", () => {
		expect(localDue("2028-02-29")).toBe("2028-02-29");
		expect(localDue(new Date(2028, 1, 29, 23, 45).toISOString())).toBe(
			"2028-02-29T23:45",
		);
		expect(localDue("bad date")).toBeNull();
	});
	it("uses the existing monthly recurrence rule and spans more than one day", () => {
		const item: AxScheduleItem = {
			id: "m",
			kind: "routine",
			status: "todo",
			start: "2028-01-31",
			repeat: "monthly",
			title: "Month close",
			updatedAt: "2028-01-01",
		};
		const snapshot = buildSnapshot(
			[],
			[
				item,
				{
					...item,
					id: "v",
					title: "Trip",
					repeat: "none",
					start: "2028-02-28",
					end: "2028-03-01",
				},
			],
		);
		const february = moveMonth(new Date(2028, 0, 31), 1);
		expect(february.getDate()).toBe(29);
		expect(agenda(snapshot, february).events.map((e) => e.id)).toEqual([
			"m",
			"v",
		]);
		expect(agenda(snapshot, new Date(2028, 2, 2)).events).toEqual([]);
		expect(moveMonth(new Date(2027, 11, 31), 1).getFullYear()).toBe(2028);
	});
	it("distinguishes an absent file from a damaged one and leaves the latter untouched", async () => {
		const { fs, files } = memory();
		expect((await readWorkLedgerStore(fs, { strict: true })).items).toEqual([]);
		files.set("naia-adk/.ax/work-ledger.json", "{");
		files.set("naia-adk/.ax/schedule.json", "{}");
		await expect(readWorkLedgerStore(fs, { strict: true })).rejects.toThrow();
		await expect(readScheduleStore(fs, { strict: true })).rejects.toThrow();
		expect(files.get("naia-adk/.ax/work-ledger.json")).toBe("{");
		expect(files.get("naia-adk/.ax/schedule.json")).toBe("{}");
		files.set("naia-adk/.ax/work-ledger.json", "");
		files.set("naia-adk/.ax/schedule.json", '{"items":[null]}');
		await expect(readWorkLedgerStore(fs, { strict: true })).rejects.toThrow();
		await expect(readScheduleStore(fs, { strict: true })).rejects.toThrow();
	});
});
