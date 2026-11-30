import type { WebFs } from "../../lib/web-runtime/web-fs";
import {
	type AxReminderAlert,
	acknowledgeReminder,
	checkDueReminders,
	listScheduleItems,
} from "./ax-store";

export interface AxReminderWatcherOptions {
	fs?: WebFs;
	/** Polling interval in milliseconds (default: 30_000). */
	intervalMs?: number;
	/** Grace window in minutes after occurrence start (default: 60). */
	graceWindowMinutes?: number;
	/** Optional clock override for deterministic tests. */
	now?: () => Date;
	/** Called with newly due (deduped) alerts whenever reminders fire. */
	onAlerts?: (alerts: AxReminderAlert[]) => void;
	/** Whether to also fire browser Notification API when permitted (default: true). */
	enableBrowserNotification?: boolean;
}

export interface AxReminderWatcherHandle {
	checkNow(): Promise<AxReminderAlert[]>;
	acknowledge(id: string, occurrenceKey: string): Promise<void>;
	stop(): void;
}

function alertDedupeKey(alert: AxReminderAlert): string {
	return `${alert.item.id}:${alert.occurrenceKey}`;
}

function formatReminderBody(alert: AxReminderAlert): string {
	if (alert.minutesUntilStart > 0) {
		return `${alert.minutesUntilStart}분 후 시작 (${alert.occurrenceKey})`;
	}
	return `일정 시작 시간입니다 (${alert.occurrenceKey})`;
}

function dispatchBrowserNotification(alert: AxReminderAlert): void {
	if (typeof Notification === "undefined") return;
	try {
		if (Notification.permission !== "granted") return;
		new Notification(`일정 알림: ${alert.item.title}`, {
			body: formatReminderBody(alert),
			tag: alertDedupeKey(alert),
		});
	} catch {
		// Never crash if browser Notification API is restricted or throws.
	}
}

/**
 * Starts a timer-driven watcher for due AX schedule reminders in Web mode.
 * Dedupes fired occurrences in memory so repeated ticks never spam the user,
 * and safely emits optional Web Notifications when permitted.
 */
export function startAxReminderWatcher(
	options: AxReminderWatcherOptions = {},
): AxReminderWatcherHandle {
	const intervalMs = Math.max(1_000, options.intervalMs ?? 30_000);
	const graceWindowMinutes = options.graceWindowMinutes ?? 60;
	const getNow = options.now ?? (() => new Date());
	const enableBrowserNotification = options.enableBrowserNotification !== false;
	const firedKeys = new Set<string>();
	let stopped = false;
	let inFlight = false;

	const checkNow = async (): Promise<AxReminderAlert[]> => {
		if (stopped || inFlight) return [];
		inFlight = true;
		try {
			const items = await listScheduleItems({}, options.fs);
			const due = checkDueReminders(items, getNow(), graceWindowMinutes);
			const fresh: AxReminderAlert[] = [];
			for (const alert of due) {
				const key = alertDedupeKey(alert);
				if (firedKeys.has(key)) continue;
				firedKeys.add(key);
				fresh.push(alert);
				if (enableBrowserNotification) {
					dispatchBrowserNotification(alert);
				}
			}
			if (fresh.length > 0 && !stopped) {
				options.onAlerts?.(fresh);
			}
			return fresh;
		} catch {
			return [];
		} finally {
			inFlight = false;
		}
	};

	const acknowledge = async (
		id: string,
		occurrenceKey: string,
	): Promise<void> => {
		firedKeys.add(`${id}:${occurrenceKey}`);
		await acknowledgeReminder(id, occurrenceKey, options.fs, getNow());
	};

	void checkNow();
	const timer = setInterval(() => {
		void checkNow();
	}, intervalMs);

	return {
		checkNow,
		acknowledge,
		stop() {
			if (stopped) return;
			stopped = true;
			clearInterval(timer);
		},
	};
}
