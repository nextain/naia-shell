// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockLoadConfigWithSecrets = vi.fn();
const mockLoadConfig = vi.fn();
const mockSaveConfig = vi.fn();
const mockWriteNaiaUiConfig = vi.fn();

vi.mock("../../lib/config", async () => {
	const actual =
		await vi.importActual<typeof import("../../lib/config")>(
			"../../lib/config",
		);
	return {
		...actual,
		loadConfig: (...args: unknown[]) => mockLoadConfig(...args),
		loadConfigWithSecrets: (...args: unknown[]) =>
			mockLoadConfigWithSecrets(...args),
		saveConfig: (...args: unknown[]) => mockSaveConfig(...args),
	};
});

vi.mock("../../lib/adk-store", () => ({
	getAdkPath: () => null,
	writeNaiaUiConfig: (...args: unknown[]) =>
		mockWriteNaiaUiConfig(...args),
}));

import {
	clearCameraActions,
	registerCameraActions,
} from "../../lib/avatar/camera-actions";
import { t } from "../../lib/i18n";
import {
	resetUiPreferencesForTests,
	setStoredAvatarVisible,
} from "../../lib/ui-preferences";
import { useAppStore } from "../../stores/app";
import { AvatarCompanionControls } from "../AvatarCompanionControls";

const baseConfig = {
	provider: "nextain" as const,
	model: "test",
	apiKey: "",
	ttsEnabled: true,
	proactiveSpeechProfile: "personal_radio_dj" as const,
	proactiveSpeechPermitted: false,
};

describe("AvatarCompanionControls (UC-WEB-COMPANION-1219)", () => {
	beforeEach(() => {
		resetUiPreferencesForTests();
		localStorage.clear();
		clearCameraActions();
		useAppStore.setState({ ttsEnabled: true, aiInterferenceEnabled: true });
		mockWriteNaiaUiConfig.mockResolvedValue(true);
		mockLoadConfigWithSecrets.mockResolvedValue({ ...baseConfig });
		mockLoadConfig.mockReturnValue({ ...baseConfig });
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		resetUiPreferencesForTests();
		clearCameraActions();
		localStorage.clear();
	});

	it("offers rotation only for a 3D avatar and retains video pan and zoom", () => {
		const { rerender } = render(<AvatarCompanionControls canRotate={false} />);
		expect(screen.queryByTestId("companion-avatar-rotate")).toBeNull();
		expect(screen.getByTestId("companion-avatar-pan")).toBeTruthy();
		expect(screen.getByTestId("companion-avatar-zoom-in")).toBeTruthy();
		rerender(<AvatarCompanionControls canRotate />);
		expect(screen.getByTestId("companion-avatar-rotate")).toBeTruthy();
	});

	it("renders every moved control with its real label", () => {
		render(<AvatarCompanionControls />);
		expect(
			screen.getByTestId("avatar-companion-controls"),
		).toBeInTheDocument();
		for (const testId of [
			"companion-avatar-visibility",
			"companion-avatar-zoom-in",
			"companion-avatar-zoom-out",
			"companion-avatar-pan",
			"companion-avatar-rotate",
			"companion-avatar-reset",
			"companion-avatar-tts",
			"companion-avatar-proactive",
		]) {
			const button = screen.getByTestId(testId);
			expect(button.tagName).toBe("BUTTON");
			expect(button.getAttribute("aria-label")?.length).toBeGreaterThan(0);
		}
		expect(screen.getByTestId("companion-avatar-visibility")).toHaveTextContent(
			t("ai.avatarHide"),
		);
	});

	it("toggles avatar visibility through the same stored preference", () => {
		setStoredAvatarVisible(true);
		render(<AvatarCompanionControls />);
		const toggle = screen.getByTestId("companion-avatar-visibility");
		expect(toggle).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-pressed", "false");
		expect(toggle).toHaveTextContent(t("ai.avatarShow"));
		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-pressed", "true");
	});

	it("drives zoom and reset through the shared camera actions", () => {
		const zoom = vi.fn();
		const reset = vi.fn();
		const save = vi.fn();
		registerCameraActions({
			zoom,
			reset,
			save,
			pan: () => {},
			rotate: () => {},
		});
		render(<AvatarCompanionControls />);
		fireEvent.click(screen.getByTestId("companion-avatar-zoom-in"));
		expect(zoom).toHaveBeenCalledWith(0.1);
		fireEvent.click(screen.getByTestId("companion-avatar-zoom-out"));
		expect(zoom).toHaveBeenCalledWith(-0.1);
		fireEvent.click(screen.getByTestId("companion-avatar-reset"));
		expect(reset).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalled();
	});

	it("toggles TTS through the store and persists the config", () => {
		render(<AvatarCompanionControls />);
		const tts = screen.getByTestId("companion-avatar-tts");
		expect(tts).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(tts);
		expect(useAppStore.getState().ttsEnabled).toBe(false);
		expect(mockSaveConfig).toHaveBeenCalledWith(
			expect.objectContaining({ ttsEnabled: false }),
		);
		expect(tts).toHaveAttribute("aria-pressed", "false");
	});

	it("toggles proactive speech permission and blocks when no profile is set", async () => {
		render(<AvatarCompanionControls />);
		const proactive = screen.getByTestId("companion-avatar-proactive");
		await waitFor(() =>
			expect(proactive).toHaveAttribute("data-proactive-state", "off"),
		);
		fireEvent.click(proactive);
		await waitFor(() => {
			expect(mockWriteNaiaUiConfig).toHaveBeenCalledWith(
				expect.objectContaining({ proactiveSpeechPermitted: true }),
			);
		});

		mockLoadConfigWithSecrets.mockResolvedValue({
			...baseConfig,
			proactiveSpeechProfile: "disabled",
		});
		cleanup();
		render(<AvatarCompanionControls />);
		await waitFor(() => {
			expect(
				screen.getByTestId("companion-avatar-proactive"),
			).toBeDisabled();
		});
	});
});
