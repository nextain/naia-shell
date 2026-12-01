// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoopContextBridge } from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import {
	deleteWorkLedgerCard,
	listWorkLedgerCards,
	upsertWorkLedgerCard,
} from "../ax-opfs-adapter";
import {
	AX_DECISIONS_REL_PATH,
	AX_SCHEDULE_REL_PATH,
	appendAxDecision,
	deleteScheduleItem,
	ensureAxSeedData,
	listScheduleItems,
	readAxDecisions,
	readAxDoc,
	upsertScheduleItem,
} from "../ax-store";

describe("Wave 4.19: AX Dashboard 3-tab layout (일정 / 작업 / 결정, no 문서)", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("removes 문서 tab, orders tabs as 일정 -> 작업 -> 결정, and defaults to 일정", async () => {
		render(<AxDashboardApp naia={new NoopContextBridge()} />);

		await waitFor(() => {
			expect(screen.getByTestId("embed-schedule-month-label")).toBeInTheDocument();
		});

		expect(screen.queryByTestId("embed-tab-docs")).toBeNull();

		const tabs = screen.getAllByRole("tab");
		expect(tabs.map((el) => el.getAttribute("data-testid"))).toEqual([
			"embed-tab-schedule",
			"embed-tab-work",
			"embed-tab-decisions",
		]);
		expect(tabs.map((el) => el.textContent?.trim())).toEqual([
			"일정",
			"작업",
			"결정",
		]);
		expect(tabs[0]).toHaveAttribute("aria-selected", "true");

		// Wait for initial async seed remount (ensureAxSeedData -> setRev) to settle before clicking tabs
		await waitFor(
			async () => {
				expect(await readAxDoc("work/index.md", fs)).not.toBeNull();
				expect(screen.getByTestId("embed-schedule-month-label")).toBeInTheDocument();
			},
			{ timeout: 5000 },
		);

		// Switch to 작업 and 결정 tabs cleanly
		await waitFor(
			() => {
				const workTab = screen.getByTestId("embed-tab-work");
				if (workTab.getAttribute("aria-selected") !== "true") {
					fireEvent.click(workTab);
				}
				expect(screen.getByTestId("embed-tab-work")).toHaveAttribute(
					"aria-selected",
					"true",
				);
				expect(screen.getByTestId("embed-work-summary")).toBeInTheDocument();
			},
			{ timeout: 5000 },
		);

		await waitFor(
			() => {
				const decisionsTab = screen.getByTestId("embed-tab-decisions");
				if (decisionsTab.getAttribute("aria-selected") !== "true") {
					fireEvent.click(decisionsTab);
				}
				expect(screen.getByTestId("embed-decisions-summary")).toBeInTheDocument();
			},
			{ timeout: 5000 },
		);
		expect(screen.queryByTestId("embed-tab-docs")).toBeNull();
	});
});

describe("Wave 4.19: ax/ -> .ax/ hidden state & work/index.md unification", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("stores schedule/decisions in .ax/ without seeding top-level ax/ and seeds work/index.md", async () => {
		expect(AX_SCHEDULE_REL_PATH).toBe(".ax/schedule.json");
		expect(AX_DECISIONS_REL_PATH).toBe(".ax/decisions.json");

		await ensureAxSeedData(fs);

		const rootEntries = (await fs.listEntries?.("naia-adk")) ?? [];
		expect(rootEntries).not.toContain("ax");
		expect(rootEntries).toContain("work");

		const indexContent = await readAxDoc("work/index.md", fs);
		expect(indexContent).not.toBeNull();
		expect(indexContent).toContain("#");
	});

	it("supports schedule/work/decision CRUD under .ax/ and falls back to legacy ax/ JSON reads", async () => {
		// Legacy ax/ fallback before any .ax/ write
		await fs.writeBytes(
			"naia-adk/ax/schedule.json",
			JSON.stringify({
				version: 1,
				agentId: "naia",
				updatedAt: "2026-12-01T00:00:00Z",
				items: [
					{
						id: "legacy-s1",
						title: "레거시 일정",
						kind: "schedule",
						status: "todo",
						start: "2026-12-01T09:00",
						updatedAt: "2026-12-01T00:00:00Z",
					},
				],
			}),
		);
		await fs.writeBytes(
			"naia-adk/ax/decisions.json",
			JSON.stringify({
				version: 1,
				updatedAt: "2026-12-01T00:00:00Z",
				items: [
					{
						id: "legacy-d1",
						code: "APPROVE-LEGACY01",
						toolName: "write",
						target: "work/a.md",
						payloadHash: "h1",
						verdict: "approved",
						decidedAt: "2026-12-01T00:00:00Z",
					},
				],
			}),
		);
		await fs.writeBytes(
			"naia-adk/ax/work-ledger.json",
			JSON.stringify({
				version: 1,
				updatedAt: "2026-12-01T00:00:00Z",
				items: [{ id: "legacy-w1", title: "레거시 작업", status: "open" }],
			}),
		);

		expect((await listScheduleItems({ scope: "all" }, fs)).map((i) => i.id)).toContain(
			"legacy-s1",
		);
		expect((await readAxDecisions(fs)).map((d) => d.code)).toContain("APPROVE-LEGACY01");
		expect((await listWorkLedgerCards(fs)).map((w) => w.id)).toContain("legacy-w1");

		// New writes go to .ax/
		const createdSched = await upsertScheduleItem(
			{ title: "신규 일정", start: "2026-12-02T10:00" },
			fs,
		);
		expect(await fs.readText("naia-adk/.ax/schedule.json")).toContain("신규 일정");
		await deleteScheduleItem(createdSched.id, fs);

		const createdCard = await upsertWorkLedgerCard({ title: "신규 작업" }, fs);
		expect(await fs.readText("naia-adk/.ax/work-ledger.json")).toContain("신규 작업");
		expect(await deleteWorkLedgerCard(createdCard.id, fs)).toBe(true);

		await appendAxDecision(
			{
				id: "new-d1",
				code: "APPROVE-NEW00001",
				toolName: "skill_ax_doc_write",
				target: "work/index.md",
				payloadHash: "h2",
				verdict: "approved",
				decidedAt: "2026-12-02T00:00:00Z",
			},
			{ fs },
		);
		expect(await fs.readText("naia-adk/.ax/decisions.json")).toContain("APPROVE-NEW00001");
	});
});
