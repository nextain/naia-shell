// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { BackgroundVariants } from "../BackgroundVariants";

const image = "/backgrounds/naia-starlight-lake.webp";
const video = "/backgrounds/naia-starlight-lake-live.mp4";
const files = [video, image];
afterEach(cleanup);

it("asks to change only on a deliberate switch and reflects the stored value", () => {
	const choose = vi.fn();
	const row = (active: string, busy: boolean) => (
		<BackgroundVariants active={active} paths={files} busy={busy} onSelect={choose} />
	);
	const ui = render(row(image, false));
	const motion = ui.getByTestId("background-variant-video");
	const still = ui.getByTestId("background-variant-image");
	expect(still.getAttribute("aria-pressed")).toBe("true");
	fireEvent.click(still);
	expect(choose).not.toHaveBeenCalled();
	fireEvent.click(motion);
	expect(choose).toHaveBeenCalledWith(video);
	ui.rerender(row(image, true));
	fireEvent.click(motion);
	expect(choose).toHaveBeenCalledTimes(1);
	expect(still.getAttribute("aria-pressed")).toBe("true");
	ui.rerender(row(video, false));
	expect(motion.getAttribute("aria-pressed")).toBe("true");
	fireEvent.click(still);
	expect(choose).toHaveBeenLastCalledWith(image);
});

it("does not substitute a file uploaded by the user", () => {
	const ui = render(<BackgroundVariants paths={files} active={"work" + image} busy={false} onSelect={vi.fn()} />);
	expect(ui.queryByRole("group")).toBeNull();
});
