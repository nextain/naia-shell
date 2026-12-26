import { describe, expect, it } from "vitest";
import {
	advanceAlarms,
	dateDifference,
	nextAlarm,
	resolveAlarm,
	type ClockAlarm,
} from "../clock-store";

describe("clock alarm timing", () => {
	const base = new Date(2026, 11, 20, 8, 0, 0);
	const alarm: ClockAlarm = {
		id: "1",
		name: "Wake",
		time: "08:01",
		days: [],
		enabled: true,
		nextAt: base.getTime() + 60000,
		ringing: false,
	};
	it("fires once, snoozes exactly five minutes, then dismisses a one-time alarm", () => {
		const data = { zones: [], alarms: [alarm] };
		const first = advanceAlarms(data, alarm.nextAt);
		expect(first.fired).toBe(true);
		expect(advanceAlarms(first.data, alarm.nextAt + 1000).fired).toBe(false);
		const snoozed = resolveAlarm(first.data.alarms[0], alarm.nextAt, true);
		expect(snoozed.nextAt).toBe(alarm.nextAt + 300000);
		expect(
			advanceAlarms({ zones: [], alarms: [snoozed] }, snoozed.nextAt).fired,
		).toBe(true);
		expect(
			resolveAlarm({ ...snoozed, ringing: true }, snoozed.nextAt, false)
				.enabled,
		).toBe(false);
	});
	it("moves a weekly alarm to the next selected weekday and skips old missed alarms", () => {
		const monday = nextAlarm("08:01", [1], base);
		expect(new Date(monday).getDay()).toBe(1);
		const weekly = { ...alarm, days: [1], nextAt: base.getTime() - 7200000 };
		const result = advanceAlarms(
			{ zones: [], alarms: [weekly] },
			base.getTime(),
		);
		expect(result.fired).toBe(false);
		expect(result.data.alarms[0].nextAt).toBe(monday);
		expect(
			resolveAlarm({ ...weekly, ringing: true }, base.getTime(), false).nextAt,
		).toBe(monday);
	});
	it("calculates calendar day differences across midnight and rejects invalid time", () => {
		expect(
			dateDifference(new Date("2026-12-20T23:30:00Z"), "Pacific/Kiritimati"),
		).toBeGreaterThanOrEqual(0);
		expect(() => nextAlarm("25:00", [], base)).toThrow();
	});
	it("skips a nonexistent daylight-saving local time and finds the next weekly occurrence", () => {
		const previous = process.env.TZ;
		process.env.TZ = "America/New_York";
		try {
			const next = new Date(nextAlarm("02:30", [0], new Date(2026, 2, 1, 3)));
			expect([next.getMonth(), next.getDate(), next.getHours()]).toEqual([
				2, 15, 2,
			]);
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	});
});
