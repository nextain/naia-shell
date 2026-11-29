// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@naia-adk/dashboard/embed", () => ({
	AxDashboardEmbed: () => <div data-testid="mock-ax-embed" />,
}));
vi.mock("virtual:ax-embed-css", () => ({ default: "" }));
vi.mock("../AxVibeHost", () => ({
	AxVibeHost: ({ initialPath }: { initialPath: string | null }) => (
		<div data-testid="mock-ax-vibe-host" data-path={initialPath ?? ""} />
	),
}));
vi.mock("../ax-store", () => ({
	ensureAxSeedData: vi.fn().mockResolvedValue(undefined),
	subscribeAxWorkspaceChanges: vi.fn(() => () => {}),
	createWebPreviewFromDoc: vi.fn().mockResolvedValue({ path: "work/vibe/a.html" }),
}));
vi.mock("../ax-tools", () => ({
	AX_TOOL_NAMES: [],
	executeAxTool: vi.fn(),
}));
vi.mock("../embed-adapter", () => ({
	createOpfsEmbedAdapter: () => ({
		docs: { listTree: vi.fn() },
		work: { loadLedger: vi.fn() },
		schedule: { loadSchedule: vi.fn() },
		decisions: { loadDecisions: vi.fn() },
	}),
	emitAxPromptRequest: vi.fn(),
}));

import AxDashboardApp from "../AxDashboardApp";
import { consumePendingAxVibePath, requestAxVibeOpen } from "../ax-vibe-open";

const mockNaia = {
	onToolCall: vi.fn(() => () => {}),
	pushContext: vi.fn(),
} as unknown as Parameters<typeof AxDashboardApp>[0]["naia"];

describe("AxDashboardApp vibe preview open (Fix 1)", () => {
	beforeEach(() => {
		consumePendingAxVibePath();
	});

	afterEach(() => {
		cleanup();
		consumePendingAxVibePath();
	});

	it("consumes a pending vibe path queued before mount", () => {
		requestAxVibeOpen("work/vibe/queued.html");
		render(<AxDashboardApp naia={mockNaia} />);

		const host = screen.getByTestId("mock-ax-vibe-host");
		expect(host.getAttribute("data-path")).toBe("work/vibe/queued.html");
	});

	it("opens AxVibeHost when naia-ax-open-vibe fires while mounted", () => {
		render(<AxDashboardApp naia={mockNaia} />);
		expect(screen.queryByTestId("mock-ax-vibe-host")).toBeNull();

		act(() => {
			requestAxVibeOpen("work/vibe/live.html");
		});

		const host = screen.getByTestId("mock-ax-vibe-host");
		expect(host.getAttribute("data-path")).toBe("work/vibe/live.html");
	});
});
