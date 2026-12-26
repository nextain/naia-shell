// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WidgetBar, WidgetSettings } from "../WidgetBar";
vi.mock("../WebCreditChip", () => ({
	WebCreditChip: () => <span data-testid="balance" />,
}));
afterEach(cleanup);
it("opens the clock independently of the schedule", async () => {
	const { useAppStore } = await import("../../stores/app");
	render(<WidgetBar />);
	const clock = screen.getByTestId("widget-clock").closest("button");
	expect(clock).toBeTruthy();
	fireEvent.click(clock!);
	expect(useAppStore.getState().activeApp).toBe("clock");
	useAppStore.getState().setActiveApp(null);
});
it("keeps credit opt-in, makes each widget controllable, and saves position separately", () => {
	render(
		<>
			<WidgetBar />
			<WidgetSettings />
		</>,
	);
	expect(screen.queryByTestId("balance")).toBeNull();
	expect(screen.getByTestId("widget-clock")).toBeTruthy();
	fireEvent.click(screen.getByTestId("widget-toggle-credits"));
	expect(screen.getByTestId("balance")).toBeTruthy();
	fireEvent.click(screen.getByTestId("widget-toggle-clock"));
	expect(screen.queryByTestId("widget-clock")).toBeNull();
	fireEvent.click(screen.getByTestId("widget-hidden"));
	fireEvent.click(screen.getByTestId("widget-right"));
	expect(
		JSON.parse(localStorage.getItem("naia-web-widgets-v1") || "{}"),
	).toMatchObject({
		clock: false,
		credits: true,
		music: "hidden",
		side: "right",
	});
	fireEvent.click(screen.getByTestId("widget-normal"));
	expect(screen.getByTestId("widget-right").getAttribute("aria-pressed")).toBe(
		"true",
	);
});
