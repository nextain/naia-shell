// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import { AxReminderHost } from "../AxReminderHost";
import { listScheduleItems, upsertScheduleItem } from "../ax-store";

describe("AxReminderHost due schedule reminder banner", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		vi.stubGlobal("Notification", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		vi.useRealTimers();
		cleanup();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("renders an in-app reminder banner when a schedule becomes due and acknowledges it on dismiss", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.setSystemTime(new Date("2026-12-01T08:50:00"));

		const item = await upsertScheduleItem(
			{
				title: "매주 월요일 오전 9시 주간회의",
				kind: "routine",
				start: "2026-12-01T09:00",
				repeat: "weekly",
				reminderMinutesBefore: 10,
			},
			fs,
		);

		render(<AxReminderHost />);

		await waitFor(() => {
			expect(screen.getByTestId("ax-reminder-banner")).toBeInTheDocument();
		});
		expect(screen.getByTestId("ax-reminder-banner")).toHaveTextContent(
			"매주 월요일 오전 9시 주간회의",
		);

		await act(async () => {
			fireEvent.click(screen.getByTestId(`ax-reminder-ack-${item.id}`));
		});

		await waitFor(() => {
			expect(screen.queryByTestId("ax-reminder-banner")).toBeNull();
		});

		const updated = await listScheduleItems({}, fs);
		expect(updated[0].remindedAt).toBe("2026-12-01T09:00");
	});
});
