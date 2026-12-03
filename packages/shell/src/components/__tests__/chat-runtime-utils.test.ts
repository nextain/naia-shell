import { describe, expect, it } from "vitest";
import { buildEnvironmentSegments } from "../chat-runtime-utils";

describe("P0-3a buildEnvironmentSegments prompt cache prefix stability", () => {
	it("omits minute-level HH:MM timestamps so segments stay byte-identical across minutes on the same local day", () => {
		const morning = new Date(2026, 11, 3, 9, 1, 0);
		const evening = new Date(2026, 11, 3, 18, 47, 59);

		const segMorning = buildEnvironmentSegments({}, "normal", true, morning);
		const segEvening = buildEnvironmentSegments({}, "normal", true, evening);

		expect(JSON.stringify(segMorning)).toBe(JSON.stringify(segEvening));

		const serialized = JSON.stringify(segMorning);
		// Must NOT embed HH:MM clock that busts prompt cache every 60 seconds
		expect(serialized).not.toMatch(/Current local time: \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
		expect(serialized).not.toContain("09:01");
		expect(serialized).not.toContain("18:47");
		// Must retain date YYYY-MM-DD and timezone offset for day-level orientation
		expect(serialized).toMatch(/2026-12-03/);
		expect(serialized).toMatch(/UTC[+-]\d{2}:\d{2}/);
	});
});
