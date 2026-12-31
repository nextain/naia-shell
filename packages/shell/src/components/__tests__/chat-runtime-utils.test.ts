import { afterEach, describe, expect, it } from "vitest";
import { appRegistry } from "../../lib/app-registry";
import { useAppStore } from "../../stores/app";
import { buildEnvironmentSegments } from "../chat-runtime-utils";

afterEach(() => {
	appRegistry.unregister("land.naia.llm-atlas");
	appRegistry.unregister("land.naia.slides");
	useAppStore.setState({ activeApp: null });
});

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

	it("includes Installed apps metadata segment with localized names, descriptions, active flag, and active guide", () => {
		const Dummy = () => null;
		appRegistry.register({
			id: "land.naia.llm-atlas",
			name: "LLM Atlas",
			names: { ko: "LLM 아틀라스", en: "LLM Atlas" },
			descriptions: {
				ko: "8단계 3D 인터랙티브 LLM 구조 학습 앱",
				en: "8-step interactive 3D LLM visualizer",
			},
			context: "Use skill_atlas_set_step to jump between steps 1 and 8.",
			source: "installed",
			center: Dummy,
		});
		appRegistry.register({
			id: "land.naia.slides",
			name: "Slides",
			names: { ko: "슬라이드" },
			descriptions: { ko: "발표 슬라이드 앱" },
			context: "Inactive app guide should be omitted",
			source: "installed",
			center: Dummy,
		});
		useAppStore.setState({ activeApp: "land.naia.llm-atlas" });

		const segments = buildEnvironmentSegments({ locale: "ko-KR" }, "normal", true, new Date(2026, 11, 22));
		const installedSeg = segments.find(
			(s) => s.kind === "app" && s.entries.some((e) => e.type === "Installed apps"),
		);
		expect(installedSeg).toBeDefined();
		const entry = installedSeg?.kind === "app"
			? installedSeg.entries.find((e) => e.type === "Installed apps")
			: undefined;
		expect(entry?.data).toMatchObject({
			activeAppId: "land.naia.llm-atlas",
		});
		const apps = (entry?.data as { apps: Array<Record<string, unknown>> }).apps;
		expect(apps).toContainEqual({
			id: "land.naia.llm-atlas",
			name: "LLM 아틀라스",
			description: "8단계 3D 인터랙티브 LLM 구조 학습 앱",
			active: true,
			guide: "Use skill_atlas_set_step to jump between steps 1 and 8.",
		});
		expect(apps).toContainEqual({
			id: "land.naia.slides",
			name: "슬라이드",
			description: "발표 슬라이드 앱",
			active: false,
		});
	});
});
