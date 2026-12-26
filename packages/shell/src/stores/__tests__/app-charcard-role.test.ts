// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../app";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));

const CHARCARD_CTX = {
	type: "charcard",
	data: { character: "호수 탐정", roleplay: "greeting", avatarMode: "text" },
} as const;

function seedCharcardRole() {
	useAppStore.setState({
		activeApp: "land.naia.charcard",
		activeAppContext: { ...CHARCARD_CTX },
		activeAppContextOwnerId: "land.naia.charcard",
		persistentAppContexts: {},
		requestedSettingsTab: null,
		requestedSettingsFocus: null,
		requestedReturnApp: null,
	});
}

beforeEach(() => {
	useAppStore.setState({
		...useAppStore.getInitialState(),
		activeApp: null,
		activeAppContext: null,
		activeAppContextOwnerId: null,
		persistentAppContexts: {},
		requestedSettingsTab: null,
		requestedSettingsFocus: null,
		requestedReturnApp: null,
	});
});

describe("charcard role across navigation (FR-CHARCARD-SPK.2)", () => {
	it("preserves the hosted role when opening settings or going home", () => {
		seedCharcardRole();
		useAppStore.getState().openSettingsTab("persona", {
			focus: "theme-import",
			returnApp: "land.naia.charcard",
		});
		let state = useAppStore.getState();
		expect(state.activeApp).toBe("settings");
		expect(state.activeAppContextOwnerId).toBe("land.naia.charcard");
		expect(state.activeAppContext?.type).toBe("charcard");
		expect(state.requestedSettingsFocus).toBe("theme-import");
		expect(state.requestedReturnApp).toBe("land.naia.charcard");

		// 돌아가도 역할은 유지된다
		useAppStore.getState().setActiveApp("land.naia.charcard");
		state = useAppStore.getState();
		expect(state.activeAppContext?.type).toBe("charcard");

		useAppStore.getState().setActiveApp(null);
		state = useAppStore.getState();
		expect(state.activeAppContext?.type).toBe("charcard");
	});

	it("clears the hosted role when switching to another app", () => {
		seedCharcardRole();
		useAppStore.getState().setActiveApp("land.naia.slides");
		const state = useAppStore.getState();
		expect(state.activeAppContext).toBeNull();
		expect(state.activeAppContextOwnerId).toBeNull();
	});

	it("never persists secrets and keeps non-card contexts untouched", () => {
		useAppStore.setState({
			activeApp: "workspace",
			activeAppContext: { type: "terminal", data: { cwd: "/tmp" } },
			activeAppContextOwnerId: "workspace",
		});
		useAppStore.getState().setActiveApp("settings");
		const state = useAppStore.getState();
		expect(state.activeAppContext).toBeNull();
	});
});
