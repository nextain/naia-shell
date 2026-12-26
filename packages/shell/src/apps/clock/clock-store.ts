export interface ClockAlarm {
	id: string;
	name: string;
	time: string;
	days: number[];
	enabled: boolean;
	nextAt: number;
	ringing: boolean;
}
export interface ClockData {
	zones: string[];
	alarms: ClockAlarm[];
}
const KEY = "naia-clock-v1";
const EVENT = "naia-clock-change";
export function readClock(): ClockData {
	const raw = localStorage.getItem(KEY);
	if (!raw) return { zones: [], alarms: [] };
	const value = JSON.parse(raw);
	if (
		!value ||
		!Array.isArray(value.zones) ||
		!Array.isArray(value.alarms) ||
		!value.zones.every((z: unknown) => {
			if (typeof z !== "string") return false;
			try {
				new Intl.DateTimeFormat("en", { timeZone: z });
				return true;
			} catch {
				return false;
			}
		}) ||
		!value.alarms.every(
			(a: ClockAlarm) =>
				a &&
				typeof a.id === "string" &&
				typeof a.name === "string" &&
				/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(a.time) &&
				Array.isArray(a.days) &&
				a.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
				typeof a.enabled === "boolean" &&
				Number.isFinite(a.nextAt) &&
				typeof a.ringing === "boolean",
		)
	)
		throw new Error("Invalid clock data");
	return value;
}
export function saveClock(data: ClockData) {
	localStorage.setItem(KEY, JSON.stringify(data));
	window.dispatchEvent(new Event(EVENT));
}
export function subscribeClock(fn: () => void) {
	window.addEventListener(EVENT, fn);
	const changed = (e: StorageEvent) => {
		if (!e.key || e.key === KEY) fn();
	};
	window.addEventListener("storage", changed);
	return () => {
		window.removeEventListener(EVENT, fn);
		window.removeEventListener("storage", changed);
	};
}
/** Next strictly future local occurrence. Date normalisation handles local DST transitions. */
export function nextAlarm(time: string, days: number[], now: Date): number {
	const [hour, minute] = time.split(":").map(Number);
	if (!/^\d\d:\d\d$/.test(time) || hour > 23 || minute > 59)
		throw new Error("Invalid time");
	for (let i = 0; i <= 14; i++) {
		const date = new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() + i,
			hour,
			minute,
		);
		if (date.getHours() !== hour || date.getMinutes() !== minute) continue;
		if (
			date.getTime() > now.getTime() &&
			(!days.length || days.includes(date.getDay()))
		)
			return date.getTime();
	}
	throw new Error("No valid occurrence");
}
export function advanceAlarms(
	data: ClockData,
	now: number,
): { data: ClockData; fired: boolean } {
	let fired = false;
	let changed = false;
	const alarms = data.alarms.map((a) => {
		if (!a.enabled || a.ringing || a.nextAt > now) return a;
		changed = true;
		if (now - a.nextAt <= 60 * 60 * 1000) {
			fired = true;
			return { ...a, ringing: true };
		}
		return a.days.length
			? { ...a, nextAt: nextAlarm(a.time, a.days, new Date(now)) }
			: { ...a, enabled: false };
	});
	return { data: changed ? { ...data, alarms } : data, fired };
}
export function resolveAlarm(
	a: ClockAlarm,
	now: number,
	snooze: boolean,
): ClockAlarm {
	if (snooze)
		return { ...a, ringing: false, enabled: true, nextAt: now + 300000 };
	return a.days.length
		? { ...a, ringing: false, nextAt: nextAlarm(a.time, a.days, new Date(now)) }
		: { ...a, ringing: false, enabled: false };
}
export function dateDifference(now: Date, zone: string): number {
	const day = (timeZone?: string) => {
		const parts = new Intl.DateTimeFormat("en-US", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		}).formatToParts(now);
		const n = (type: string) =>
			Number(parts.find((p) => p.type === type)?.value);
		return Date.UTC(n("year"), n("month") - 1, n("day")) / 86400000;
	};
	return day(zone) - day();
}
