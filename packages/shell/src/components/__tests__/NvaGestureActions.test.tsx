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
import { NvaGestureActions } from "../NvaGestureActions";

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

	it("R21-1 omits the redundant visual caption pill in web mode while keeping the screen-reader legend and localizes bundled gesture labels", async () => {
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
		useCascadeAvatarStore.getState().setRenderer({} as never);
		render(<NvaGestureActions />);

		const group = screen.getByRole("group", { name: "Avatar gestures" });
		expect(group.querySelector(".nva-gesture-actions__caption")).toBeNull();
		expect(group.querySelector(".nva-gesture-actions__legend")).toHaveTextContent(
			"Avatar gestures",
		);
		expect(
			screen.getByRole("button", { name: "Warm Greeting (Alt+1)" }),
		).toBeVisible();
		expect(
			screen.getByRole("button", { name: "Starlight Cheer (Alt+2)" }),
		).toBeVisible();
		expect(
			screen.getByRole("button", { name: "특별 회전 (Alt+3)" }),
		).toBeVisible();
	});

	it("places accessible action buttons directly beside the chat input", () => {
		registerCameraActions({
			getGestureActions: () => [
				{ key: "wave", label: "Welcome" },
				{ key: "cheer", label: "Starry cheer" },
			],
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		const { container } = render(
			<div className="chat-column">
				<NvaGestureActions />
				<div className="chat-input-bar" />
			</div>,
		);

		const group = screen.getByRole("group", { name: "Avatar gestures" });
		const inputBar = container.querySelector(".chat-input-bar");
		expect(group.parentElement).toBe(inputBar?.parentElement);
		expect(group.compareDocumentPosition(inputBar!)).toBe(
			Node.DOCUMENT_POSITION_FOLLOWING,
		);
		const welcome = screen.getByRole("button", { name: "Welcome (Alt+1)" });
		expect(welcome.getAttribute("title")).toBe("Welcome (Alt+1)");
		expect(
			screen.getByRole("button", { name: "Starry cheer (Alt+2)" }),
		).toBeDefined();
	});

	it("records a manual action only after playback starts", async () => {
		const playAction = vi.fn().mockResolvedValue(true);
		const onManualAction = vi.fn();
		registerCameraActions({
			getGestureActions: () => [{ key: "wave", label: "Welcome" }],
			playAction,
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		render(<NvaGestureActions onManualAction={onManualAction} />);

		fireEvent.click(screen.getByRole("button", { name: "Welcome (Alt+1)" }));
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

		fireEvent.click(screen.getByRole("button", { name: "Welcome (Alt+1)" }));
		await waitFor(() => expect(playAction).toHaveBeenCalledWith("wave"));
		expect(onManualAction).not.toHaveBeenCalled();
	});

	it("updates the action list when the active renderer changes", () => {
		registerCameraActions({
			getGestureActions: () => [{ key: "wave", label: "Welcome" }],
		});
		useCascadeAvatarStore.getState().setRenderer({} as never);
		render(<NvaGestureActions />);
		expect(
			screen.getByRole("button", { name: "Welcome (Alt+1)" }),
		).toBeDefined();

		act(() => {
			registerCameraActions({
				getGestureActions: () => [{ key: "cheer", label: "Starry cheer" }],
			});
			useCascadeAvatarStore.getState().setRenderer({} as never);
		});
		expect(screen.queryByRole("button", { name: /Welcome/ })).toBeNull();
		expect(
			screen.getByRole("button", { name: "Starry cheer (Alt+1)" }),
		).toBeDefined();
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
