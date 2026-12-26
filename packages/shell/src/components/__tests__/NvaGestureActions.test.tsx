// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearCameraActions,
	registerCameraActions,
} from "../../lib/avatar/camera-actions";
import { useCascadeAvatarStore } from "../../stores/cascade-avatar";
import { NvaGestureActions, NvaIdleGestureEditor } from "../NvaGestureActions";

describe("NvaGestureActions", () => {
	beforeEach(() => {
		useCascadeAvatarStore.getState().setRenderer(null);
		clearCameraActions();
	});

	afterEach(() => {
		cleanup();
		useCascadeAvatarStore.getState().setRenderer(null);
		clearCameraActions();
		vi.unstubAllEnvs();
	});

	it("renders a compact popover toggle closed by default and localizes bundled gesture labels when opened", async () => {
		const { setLocale } = await import("../../lib/i18n");
		await setLocale("en");
		vi.stubEnv("MODE", "web");
		registerCameraActions({
			getGestureActions: () => [
				{ key: "greeting", label: "따뜻한 인사" },
				{ key: "happy", label: "별빛 응원" },
				{ key: "custom_spin", label: "특별 회전" },
			],
		});
		useCascadeAvatarStore.getState().setRenderer({
			getIdleGestureActions: () => [{ key: "greeting", label: "따뜻한 인사" }],
			setIdleGestureKeys: () => {},
		} as never);
		render(<NvaGestureActions />);

		const toggle = screen.getByTestId("nva-gesture-popover-toggle");
		expect(toggle).toHaveAttribute("aria-label", "Avatar gestures");
		expect(toggle).toHaveAttribute("aria-haspopup", "menu");
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByTestId("nva-gesture-popover")).toBeNull();
		expect(screen.queryByRole("button", { name: /Idle gestures|대기 반복 동작/ })).toBeNull();

		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		const popover = screen.getByTestId("nva-gesture-popover");
		expect(popover).toHaveAttribute("role", "menu");
		expect(screen.queryByRole("button", { name: /Idle gestures|대기 반복 동작/ })).toBeNull();
		expect(
			screen.getByRole("menuitem", { name: "Warm Greeting (Alt+1)" }),
		).toBeVisible();
		expect(
			screen.getByRole("menuitem", { name: "Starlight Cheer (Alt+2)" }),
		).toBeVisible();
		expect(
			screen.getByRole("menuitem", { name: "특별 회전 (Alt+3)" }),
		).toBeVisible();
	});

	it("renders NvaIdleGestureEditor only in settings and never inside NvaGestureActions", () => {
		const actions = [{ key: "wave", label: "Wave" }];
		registerCameraActions({ getGestureActions: () => actions });
		let keys = ["wave"];
		const { container } = render(
			<>
				<NvaIdleGestureEditor settings />
				<NvaGestureActions />
			</>,
		);
		expect(container.querySelector("dialog")).toBeNull();
		act(() =>
			useCascadeAvatarStore.getState().setRenderer({
				getIdleGestureActions: () => actions.filter((a) => keys.includes(a.key)),
				setIdleGestureKeys: (next: string[]) => {
					keys = next;
				},
			} as never),
		);
		const buttons = container.querySelectorAll("button[aria-haspopup=dialog]");
		expect(buttons).toHaveLength(1);
		const settingsButton = buttons[0]!;
		const dialog = settingsButton.nextElementSibling as HTMLDialogElement;
		dialog.showModal = () => dialog.setAttribute("open", "");
		fireEvent.click(settingsButton);
		const box = dialog.querySelector("input")!;
		expect(box.checked).toBe(keys.includes("wave"));
		fireEvent.click(box);
		dialog.removeAttribute("open");
		expect(keys).toEqual([]);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const kiosk = render(<NvaIdleGestureEditor settings />);
		expect(kiosk.container).toBeEmptyDOMElement();
	});

	it("edits the current renderer only and restores its default rotation in NvaIdleGestureEditor", async () => {
		const { setLocale } = await import("../../lib/i18n");
		await setLocale("en");
		const actions = [
			{ key: "wave", label: "Wave" },
			{ key: "idea", label: "Idea" },
		];
		registerCameraActions({ getGestureActions: () => actions });
		function avatar() {
			let keys = ["wave"];
			return {
				getIdleGestureActions: () =>
					actions.filter((action) => keys.includes(action.key)),
				setIdleGestureKeys: (next: string[] | null) => {
					keys = next ?? ["wave"];
				},
			};
		}
		const first = avatar();
		const switchTo = (renderer: ReturnType<typeof avatar>) =>
			act(() => {
				useCascadeAvatarStore.getState().setRenderer(renderer as never);
			});
		switchTo(first);
		render(<NvaIdleGestureEditor settings />);
		const dialog = document.querySelector("dialog")!;
		dialog.showModal = () => dialog.setAttribute("open", "");
		fireEvent.click(screen.getByRole("button", { name: /Idle gestures/ }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Idea" }));
		expect(first.getIdleGestureActions()).toEqual(actions);
		fireEvent.click(screen.getByText("Base idle only"));
		expect(first.getIdleGestureActions()).toEqual([]);
		switchTo(avatar());
		expect(screen.getByLabelText("Wave")).toBeChecked();
		switchTo(first);
		expect(screen.getByLabelText("Wave")).not.toBeChecked();
		fireEvent.click(screen.getByText("Reset"));
		expect(screen.getByLabelText("Wave")).toBeChecked();
		expect(screen.getByLabelText("Idea")).not.toBeChecked();
	});

	it("closes the popover on Escape key and outside click", () => {
		registerCameraActions({
			getGestureActions: () => [
				{ key: "wave", label: "Welcome" },
				{ key: "cheer", label: "Starry cheer" },
			],
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		render(
			<div>
				<div data-testid="outside">Outside</div>
				<NvaGestureActions />
			</div>,
		);

		const toggle = screen.getByTestId("nva-gesture-popover-toggle");
		fireEvent.click(toggle);
		expect(screen.getByTestId("nva-gesture-popover")).toBeVisible();

		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByTestId("nva-gesture-popover")).toBeNull();
		expect(toggle).toHaveAttribute("aria-expanded", "false");

		fireEvent.click(toggle);
		expect(screen.getByTestId("nva-gesture-popover")).toBeVisible();

		fireEvent.mouseDown(screen.getByTestId("outside"));
		expect(screen.queryByTestId("nva-gesture-popover")).toBeNull();
	});

	it("records a manual action only after playback starts and closes the popover", async () => {
		const playAction = vi.fn().mockResolvedValue(true);
		const onManualAction = vi.fn();
		registerCameraActions({
			getGestureActions: () => [{ key: "wave", label: "Welcome" }],
			playAction,
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		render(<NvaGestureActions onManualAction={onManualAction} />);

		fireEvent.click(screen.getByTestId("nva-gesture-popover-toggle"));
		fireEvent.click(screen.getByRole("menuitem", { name: "Welcome (Alt+1)" }));
		expect(screen.queryByTestId("nva-gesture-popover")).toBeNull();
		await waitFor(() => expect(onManualAction).toHaveBeenCalledWith("wave"));
		expect(onManualAction).toHaveBeenCalledWith("wave");
		expect(playAction).toHaveBeenCalledWith("wave");
	});

	it("does not record a manual action refused by the renderer", async () => {
		const playAction = vi.fn().mockResolvedValue(false);
		const onManualAction = vi.fn();
		registerCameraActions({
			getGestureActions: () => [{ key: "wave", label: "Welcome" }],
			playAction,
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		render(<NvaGestureActions onManualAction={onManualAction} />);

		fireEvent.click(screen.getByTestId("nva-gesture-popover-toggle"));
		fireEvent.click(screen.getByRole("menuitem", { name: "Welcome (Alt+1)" }));
		await waitFor(() => expect(playAction).toHaveBeenCalledWith("wave"));
		expect(onManualAction).not.toHaveBeenCalled();
	});

	it("updates the action list when the active renderer changes", () => {
		registerCameraActions({
			getGestureActions: () => [{ key: "wave", label: "Welcome" }],
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		render(<NvaGestureActions />);
		fireEvent.click(screen.getByTestId("nva-gesture-popover-toggle"));
		expect(
			screen.getByRole("menuitem", { name: "Welcome (Alt+1)" }),
		).toBeDefined();

		act(() => {
			registerCameraActions({
				getGestureActions: () => [{ key: "cheer", label: "Starry cheer" }],
			});
			useCascadeAvatarStore.getState().setRenderer({} as never);
		});
		expect(screen.queryByRole("menuitem", { name: /Welcome/ })).toBeNull();
		expect(
			screen.getByRole("menuitem", { name: "Starry cheer (Alt+1)" }),
		).toBeDefined();
	});

	it("moves focus into the portaled menu and supports ArrowDown/ArrowUp/Home/End/Enter/Escape/Tab navigation", async () => {
		const playAction = vi.fn().mockResolvedValue(true);
		const onManualAction = vi.fn();
		registerCameraActions({
			getGestureActions: () => [
				{ key: "wave", label: "Welcome" },
				{ key: "cheer", label: "Starry cheer" },
				{ key: "nod", label: "Warm nod" },
			],
			playAction,
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		const { container } = render(
			<NvaGestureActions onManualAction={onManualAction} />,
		);

		const toggle = screen.getByTestId("nva-gesture-popover-toggle");
		vi.spyOn(toggle, "getBoundingClientRect").mockReturnValue({
			x: 200,
			y: 300,
			top: 300,
			left: 200,
			right: 232,
			bottom: 332,
			width: 32,
			height: 32,
			toJSON: () => ({}),
		} as DOMRect);

		// Opening via click portals menu to document.body and focuses first menuitem
		fireEvent.click(toggle);
		const popover = screen.getByTestId("nva-gesture-popover");
		expect(container.contains(popover)).toBe(false);
		expect(document.body.contains(popover)).toBe(true);

		const items = screen.getAllByRole("menuitem");
		expect(items).toHaveLength(3);
		expect(document.activeElement).toBe(items[0]);

		// ArrowDown wraps around from last to first
		fireEvent.keyDown(popover, { key: "ArrowDown" });
		expect(document.activeElement).toBe(items[1]);
		fireEvent.keyDown(popover, { key: "ArrowDown" });
		expect(document.activeElement).toBe(items[2]);
		fireEvent.keyDown(popover, { key: "ArrowDown" });
		expect(document.activeElement).toBe(items[0]);

		// ArrowUp wraps around from first to last
		fireEvent.keyDown(popover, { key: "ArrowUp" });
		expect(document.activeElement).toBe(items[2]);

		// Home and End jump to first and last
		fireEvent.keyDown(popover, { key: "Home" });
		expect(document.activeElement).toBe(items[0]);
		fireEvent.keyDown(popover, { key: "End" });
		expect(document.activeElement).toBe(items[2]);

		// Escape closes menu and returns focus to trigger
		fireEvent.keyDown(popover, { key: "Escape" });
		expect(screen.queryByTestId("nva-gesture-popover")).toBeNull();
		expect(document.activeElement).toBe(toggle);

		// ArrowUp on trigger opens menu and focuses last item
		fireEvent.keyDown(toggle, { key: "ArrowUp" });
		const reopenedItems = screen.getAllByRole("menuitem");
		expect(document.activeElement).toBe(reopenedItems[2]);

		// Tab closes menu and returns focus to trigger
		fireEvent.keyDown(screen.getByTestId("nva-gesture-popover"), {
			key: "Tab",
		});
		expect(screen.queryByTestId("nva-gesture-popover")).toBeNull();
		expect(document.activeElement).toBe(toggle);

		// ArrowDown on trigger opens menu, ArrowDown moves to second item, Enter activates and restores focus
		fireEvent.keyDown(toggle, { key: "ArrowDown" });
		const navItems = screen.getAllByRole("menuitem");
		expect(document.activeElement).toBe(navItems[0]);
		fireEvent.keyDown(screen.getByTestId("nva-gesture-popover"), {
			key: "ArrowDown",
		});
		expect(document.activeElement).toBe(navItems[1]);
		fireEvent.keyDown(navItems[1]!, { key: "Enter" });
		expect(screen.queryByTestId("nva-gesture-popover")).toBeNull();
		expect(document.activeElement).toBe(toggle);
		await waitFor(() => expect(onManualAction).toHaveBeenCalledWith("cheer"));
		expect(playAction).toHaveBeenCalledWith("cheer");
	});

	it("scrolls focused menuitem into view with block nearest on initial open and ArrowDown/ArrowUp/Home/End navigation", () => {
		registerCameraActions({
			getGestureActions: () => [
				{ key: "wave", label: "Welcome" },
				{ key: "cheer", label: "Starry cheer" },
				{ key: "nod", label: "Warm nod" },
				{ key: "bow", label: "Polite bow" },
			],
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);

		const scrolled: Array<{ key: string | null; arg: unknown }> = [];
		const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
		HTMLElement.prototype.scrollIntoView = vi.fn(function (
			this: HTMLElement,
			arg?: ScrollIntoViewOptions | boolean,
		) {
			scrolled.push({
				key: this.getAttribute("data-nva-gesture-key"),
				arg,
			});
		});

		try {
			render(<NvaGestureActions />);
			const toggle = screen.getByTestId("nva-gesture-popover-toggle");

			// Initial open via click focuses first item and scrolls it into view
			fireEvent.click(toggle);
			const popover = screen.getByTestId("nva-gesture-popover");
			expect(scrolled).toEqual([{ key: "wave", arg: { block: "nearest" } }]);

			// ArrowDown
			scrolled.length = 0;
			fireEvent.keyDown(popover, { key: "ArrowDown" });
			expect(scrolled).toEqual([{ key: "cheer", arg: { block: "nearest" } }]);

			// End
			scrolled.length = 0;
			fireEvent.keyDown(popover, { key: "End" });
			expect(scrolled).toEqual([{ key: "bow", arg: { block: "nearest" } }]);

			// ArrowUp
			scrolled.length = 0;
			fireEvent.keyDown(popover, { key: "ArrowUp" });
			expect(scrolled).toEqual([{ key: "nod", arg: { block: "nearest" } }]);

			// Home
			scrolled.length = 0;
			fireEvent.keyDown(popover, { key: "Home" });
			expect(scrolled).toEqual([{ key: "wave", arg: { block: "nearest" } }]);

			// Close and reopen via ArrowUp on trigger focuses last item and scrolls it into view
			fireEvent.keyDown(popover, { key: "Escape" });
			scrolled.length = 0;
			fireEvent.keyDown(toggle, { key: "ArrowUp" });
			expect(scrolled).toEqual([{ key: "bow", arg: { block: "nearest" } }]);
		} finally {
			HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
		}
	});

	it("renders nothing for a non-NVA renderer or an empty action list", () => {
		registerCameraActions({ getGestureActions: () => [] });
		useCascadeAvatarStore.getState().setRenderer({} as never);
		const { rerender } = render(<NvaGestureActions />);
		expect(screen.queryByTestId("nva-gesture-actions")).toBeNull();

		useCascadeAvatarStore.getState().setRenderer(null);
		rerender(<NvaGestureActions />);
		expect(screen.queryByTestId("nva-gesture-actions")).toBeNull();
	});
});
