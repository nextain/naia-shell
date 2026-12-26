import { getWebFs } from "../../lib/web-runtime/web-fs";
import { readWorkLedgerStore } from "../ax-dashboard/ax-opfs-adapter";
import {
	type AxScheduleItem,
	doesItemOccurOnDate,
	formatLocalDate,
	readScheduleStore,
} from "../ax-dashboard/ax-store";
import {
	type LedgerCardItem,
	sortLedgerCards,
} from "../ax-dashboard/work/work-ledger-view";

export const filters = ["all", "active", "waiting", "stopped", "done"] as const;
export type Filter = (typeof filters)[number];
export type Work = {
	key: string;
	title: string;
	owner: string;
	note: string;
	status: Exclude<Filter, "all">;
	due: string | null;
	scheduled: string | null;
};
export type Snapshot = { tasks: Work[]; events: AxScheduleItem[] };

// A date-only deadline stays on that day. Timestamps belong to the viewer's local day.
export function localDue(value: string | null) {
	if (!value || /^\d{4}-\d\d-\d\d$/.test(value)) return value;
	const d = new Date(value);
	if (!Number.isFinite(d.getTime())) return null;
	return `${formatLocalDate(d)}T${[d.getHours(), d.getMinutes()]
		.map((n) => String(n).padStart(2, "0"))
		.join(":")}`;
}

export function buildSnapshot(
	cards: LedgerCardItem[],
	events: AxScheduleItem[],
): Snapshot {
	const tasks: Work[] = sortLedgerCards(cards).map((card) => ({
		key: `work:${card.role}:${card.id}`,
		title: card.title,
		owner: [...new Set([card.role, card.workerName].filter(Boolean))].join(
			" · ",
		),
		note: card.note,
		status:
			card.status === "open"
				? "active"
				: card.status === "done"
					? "done"
					: card.status === "dropped"
						? "stopped"
						: "waiting",
		due: localDue(card.due),
		scheduled: null,
	}));
	// The personal harness also registers tasks via skill_ax_schedule_upsert.
	for (const item of events) {
		if (item.kind !== "task") continue;
		tasks.push({
			key: `schedule:${item.id}`,
			title: item.title,
			owner: "Naia",
			note: item.memo ?? "",
			status:
				item.status === "doing"
					? "active"
					: item.status === "done"
						? "done"
						: "waiting",
			due: null,
			scheduled: item.start,
		});
	}
	return {
		tasks,
		events: [...events].sort((a, b) => a.start.localeCompare(b.start)),
	};
}

export async function loadWork() {
	const fs = getWebFs();
	const [cards, events] = await Promise.all([
		readWorkLedgerStore(fs, { strict: true }),
		readScheduleStore(fs, { strict: true }),
	]);
	return buildSnapshot(cards.items, events.items);
}

export function agenda(snapshot: Snapshot, date: Date) {
	const day = formatLocalDate(date);
	return {
		deadlines: snapshot.tasks.filter((task) => task.due?.slice(0, 10) === day),
		events: snapshot.events.filter(
			(item) =>
				doesItemOccurOnDate(item, date) ||
				((!item.repeat || item.repeat === "none") &&
					item.end &&
					item.start.slice(0, 10) < day &&
					day <= item.end.slice(0, 10)),
		),
	};
}

export function moveMonth(date: Date, delta: number) {
	const first = new Date(date.getFullYear(), date.getMonth() + delta, 1);
	const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
	first.setDate(Math.min(last, date.getDate()));
	return first;
}
