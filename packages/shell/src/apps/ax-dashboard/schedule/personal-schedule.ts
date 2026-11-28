import type { AxScheduleItem } from "../ax-store";

export interface PersonalScheduleItem {
	id: string;
	title: string;
	start: string;
	end: string;
	allDay: boolean;
	memo?: string;
	docPath?: string;
	kind?: "schedule" | "task" | "routine";
	status?: "todo" | "doing" | "done";
	repeat?: "none" | "daily" | "weekly";
	reminderMinutesBefore?: number;
}

export function axScheduleToPersonalItem(
	item: AxScheduleItem,
): PersonalScheduleItem {
	return {
		id: item.id,
		title: item.title,
		start: item.start,
		end: item.end ?? item.start,
		allDay: item.allDay ?? !item.start.includes("T"),
		memo: item.memo,
		docPath: item.docPath,
		kind: item.kind,
		status: item.status,
		repeat: item.repeat,
		reminderMinutesBefore: item.reminderMinutesBefore,
	};
}

export function extractDateOnly(raw: string): string {
	const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
	return match ? match[1] : new Date().toISOString().slice(0, 10);
}
