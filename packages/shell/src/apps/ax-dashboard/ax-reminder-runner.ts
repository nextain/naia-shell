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
	/** Called when polling or acknowledging reminders fails (defaults to console.warn). */
	onError?: (error: unknown, context: "check" | "acknowledge") => void;
	/** Whether to also fire browser Notification API when permitted (default: true). */
	enableBrowserNotification?: boolean;
}

export interface AxReminderWatcherHandle {
	checkNow(): Promise<AxReminderAlert[]>;
	acknowledge(id: string, occurrenceKey: string): Promise<void>;
	stop(): void;
}

const MIN_FIRED_KEY_TTL_MS = 24 * 60 * 60 * 1000;

function alertDedupeKey(alert: AxReminderAlert): string {
	return `${alert.item.id}:${alert.occurrenceKey}`;
}

export function formatReminderLocalTime(occurrenceKey: string): string {
	const trimmed = occurrenceKey.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
		return `${trimmed} 00:00`;
	}
	const d = new Date(trimmed);
	if (Number.isNaN(d.getTime())) return occurrenceKey;
	const yyyy = d.getFullYear();
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function formatReminderBody(alert: AxReminderAlert): string {
	const localTime = formatReminderLocalTime(alert.occurrenceKey);
	if (alert.minutesUntilStart > 0) {
		return `${alert.minutesUntilStart}분 후 시작 (${localTime})`;
	}
	return `일정 시작 시간입니다 (${localTime})`;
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
 * Dedupes fired occurrences in memory (with TTL pruning) so repeated ticks
 * never spam the user, and safely emits optional Web Notifications when permitted.
 */
export function startAxReminderWatcher(
	options: AxReminderWatcherOptions = {},
): AxReminderWatcherHandle {
	const intervalMs = Math.max(1_000, options.intervalMs ?? 30_000);
	const graceWindowMinutes = options.graceWindowMinutes ?? 60;
	const firedKeyTtlMs = Math.max(
		graceWindowMinutes * 60_000 * 2,
		MIN_FIRED_KEY_TTL_MS,
	);
	const getNow = options.now ?? (() => new Date());
	const enableBrowserNotification = options.enableBrowserNotification !== false;
	const firedKeys = new Map<string, number>();
	let stopped = false;
	let inFlight = false;

	const reportError = (err: unknown, context: "check" | "acknowledge") => {
		if (options.onError) {
			options.onError(err, context);
		} else {
			console.warn(`[ax-reminder] failed to ${context} reminder:`, err);
		}
	};

	const pruneFiredKeys = (nowMs: number) => {
		for (const [key, recordedAt] of firedKeys.entries()) {
			if (nowMs - recordedAt > firedKeyTtlMs) {
				firedKeys.delete(key);
			}
		}
	};

	const checkNow = async (): Promise<AxReminderAlert[]> => {
		if (stopped || inFlight) return [];
		inFlight = true;
		try {
			const now = getNow();
			const nowMs = now.getTime();
			pruneFiredKeys(nowMs);
			const items = await listScheduleItems({}, options.fs);
			const due = checkDueReminders(items, now, graceWindowMinutes);
			const fresh: AxReminderAlert[] = [];
			for (const alert of due) {
				const key = alertDedupeKey(alert);
				if (firedKeys.has(key)) continue;
				firedKeys.set(key, nowMs);
				fresh.push(alert);
				if (enableBrowserNotification) {
					dispatchBrowserNotification(alert);
				}
			}
			if (fresh.length > 0 && !stopped) {
				options.onAlerts?.(fresh);
			}
			return fresh;
		} catch (err) {
			reportError(err, "check");
			return [];
		} finally {
			inFlight = false;
		}
	};

	const acknowledge = async (
		id: string,
		occurrenceKey: string,
	): Promise<void> => {
		const key = `${id}:${occurrenceKey}`;
		const now = getNow();
		firedKeys.set(key, now.getTime());
		try {
			await acknowledgeReminder(id, occurrenceKey, options.fs, now);
		} catch (err) {
			firedKeys.delete(key);
			reportError(err, "acknowledge");
			throw err;
		}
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
