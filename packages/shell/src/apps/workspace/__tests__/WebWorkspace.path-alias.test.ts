// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
	WEB_WORKSPACE_OPEN_FILE_EVENT,
	normalizeKioskWorkspaceFilePath,
	openWebWorkspaceFile,
} from "../WebWorkspace";

describe("WebWorkspace path alias normalization", () => {
	it("normalizes /workspace/vibe/, vibe/, /workspace/docs/, and docs/ aliases to opfs://naia-adk/work/*", () => {
		expect(
			normalizeKioskWorkspaceFilePath(
				"/workspace/vibe/fieldtrip-dashboard.html",
			),
		).toBe("opfs://naia-adk/work/vibe/fieldtrip-dashboard.html");
		expect(
			normalizeKioskWorkspaceFilePath("vibe/fieldtrip-dashboard.html"),
		).toBe("opfs://naia-adk/work/vibe/fieldtrip-dashboard.html");
		expect(
			normalizeKioskWorkspaceFilePath("/workspace/docs/최종_예산안.xlsx"),
		).toBe("opfs://naia-adk/work/docs/최종_예산안.xlsx");
		expect(normalizeKioskWorkspaceFilePath("docs/공고.hwp")).toBe(
			"opfs://naia-adk/work/docs/공고.hwp",
		);
		expect(
			normalizeKioskWorkspaceFilePath(
				"opfs://naia-adk/vibe/budget-dashboard.html",
			),
		).toBe("opfs://naia-adk/work/vibe/budget-dashboard.html");
		expect(normalizeKioskWorkspaceFilePath("naia-adk/docs/a.hwpx")).toBe(
			"opfs://naia-adk/work/docs/a.hwpx",
		);
	});

	it("preserves canonical work/* and root ADK paths", () => {
		expect(normalizeKioskWorkspaceFilePath("work/docs/plan.md")).toBe(
			"opfs://naia-adk/work/docs/plan.md",
		);
		expect(
			normalizeKioskWorkspaceFilePath("opfs://naia-adk/work/vibe/a.html"),
		).toBe("opfs://naia-adk/work/vibe/a.html");
		expect(normalizeKioskWorkspaceFilePath("AGENTS.md")).toBe(
			"opfs://naia-adk/AGENTS.md",
		);
	});

	it("dispatches normalized opfs://naia-adk/work/* path from openWebWorkspaceFile", () => {
		const opened: string[] = [];
		const onOpen = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpen);
		try {
			openWebWorkspaceFile("/workspace/docs/최종_예산안.xlsx");
			openWebWorkspaceFile("vibe/fieldtrip-dashboard.html");
			expect(opened).toEqual([
				"opfs://naia-adk/work/docs/최종_예산안.xlsx",
				"opfs://naia-adk/work/vibe/fieldtrip-dashboard.html",
			]);
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpen);
		}
	});
});
