// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	resetUiPreferencesForTests,
} from "../../lib/ui-preferences";
import { useAppStore } from "../../stores/app";
import { AvatarConversationSettings } from "../AvatarConversationSettings";

describe("AvatarConversationSettings (UC-WEB-COMPANION-1219)", () => {
	beforeEach(() => {
		resetUiPreferencesForTests();
		localStorage.clear();
		useAppStore.setState({ aiInterferenceEnabled: false });
	});

	afterEach(() => {
		cleanup();
		resetUiPreferencesForTests();
		localStorage.clear();
	});

	it("uses the same interference state and keeps the switch in place", () => {
		render(<AvatarConversationSettings />);
		const toggle = screen.getByRole("switch");
		expect(toggle).toHaveAttribute("aria-checked", "false");
		fireEvent.click(toggle);
		expect(useAppStore.getState().aiInterferenceEnabled).toBe(true);
		expect(toggle).toHaveAttribute("aria-checked", "true");
		fireEvent.click(toggle);
		expect(useAppStore.getState().aiInterferenceEnabled).toBe(false);
	});

	it("retains the selected chat layout after reopening settings", () => {
		const { unmount } = render(<AvatarConversationSettings />);
		fireEvent.click(screen.getByTestId("avatar-mode-workspace"));
		expect(screen.getByTestId("avatar-mode-workspace")).toHaveAttribute("aria-pressed", "true");
		unmount();
		render(<AvatarConversationSettings />);
		expect(screen.getByTestId("avatar-mode-workspace")).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByTestId("avatar-mode-app"));
		expect(screen.getByTestId("avatar-mode-app")).toHaveAttribute("aria-pressed", "true");
	});
});
