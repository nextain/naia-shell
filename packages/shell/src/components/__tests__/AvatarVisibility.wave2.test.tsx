// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockLoadConfigWithSecrets = vi.fn();
const mockWriteNaiaUiConfig = vi.fn();

vi.mock("../../lib/config", async () => {
	const actual =
		await vi.importActual<typeof import("../../lib/config")>(
			"../../lib/config",
		);
	return {
		...actual,
		loadConfig: vi.fn(),
		loadConfigWithSecrets: (...args: unknown[]) =>
			mockLoadConfigWithSecrets(...args),
		saveConfig: vi.fn(),
	};
});

vi.mock("../../lib/adk-store", () => ({
	getAdkPath: () => null,
	writeNaiaUiConfig: (...args: unknown[]) => mockWriteNaiaUiConfig(...args),
}));

import { useAppStore } from "../../stores/app";
import {
	getStoredAvatarVisible,
	resetUiPreferencesForTests,
	setStoredAvatarVisible,
} from "../../lib/ui-preferences";
import { AiControlBar } from "../AiControlBar";

const baseConfig = {
	provider: "nextain" as const,
	model: "test",
	apiKey: "",
	ttsEnabled: true,
	proactiveSpeechProfile: "personal_radio_dj" as const,
};

describe("avatar visibility preference", () => {
	beforeEach(() => {
		resetUiPreferencesForTests();
		localStorage.clear();
		useAppStore.setState({ ttsEnabled: true, aiInterferenceEnabled: true });
		mockWriteNaiaUiConfig.mockResolvedValue(true);
		mockLoadConfigWithSecrets.mockResolvedValue(baseConfig);
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		resetUiPreferencesForTests();
		localStorage.clear();
	});

	it("기본값은 보이기(true)이며 선택이 영속된다", () => {
		expect(getStoredAvatarVisible()).toBe(true);
		setStoredAvatarVisible(false);
		expect(getStoredAvatarVisible()).toBe(false);
		setStoredAvatarVisible(true);
		expect(getStoredAvatarVisible()).toBe(true);
		expect(localStorage.getItem("naia-avatar-visible")).toBe("1");
	});

	it("AiControlBar에 접근 쉬운 아바타 토글이 있다", () => {
		render(<AiControlBar />);
		const toggle = screen.getByTestId("toggle-avatar-visibility");
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-pressed")).toBe("false");
		expect(getStoredAvatarVisible()).toBe(false);
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		expect(getStoredAvatarVisible()).toBe(true);
	});
});
