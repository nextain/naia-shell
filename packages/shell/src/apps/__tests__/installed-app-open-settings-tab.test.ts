// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	APP_CONTEXT_CLEARED_MESSAGE,
	OPEN_SETTINGS_TAB_MESSAGE,
	installInstalledAppContextBridge,
} from "../generic-installed/installed-app-context-bridge";
import { useAppStore } from "../../stores/app";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/logger", () => ({
	Logger: { debug: vi.fn(), warn: vi.fn() },
}));

let dispose: (() => void) | undefined;
let frame: HTMLIFrameElement;

beforeEach(() => {
	useAppStore.setState({
		activeApp: "land.naia.charcard",
		activeAppContext: null,
		activeAppContextOwnerId: null,
		persistentAppContexts: {},
		requestedSettingsTab: null,
		requestedSettingsFocus: null,
		requestedReturnApp: null,
	});
	frame = document.createElement("iframe");
	frame.src = "https://asset.localhost/apps/land.naia.charcard/index.html";
	document.body.appendChild(frame);
	dispose = installInstalledAppContextBridge(frame, "land.naia.charcard");
});

afterEach(() => {
	dispose?.();
	frame.remove();
});

function pushSettingsTab(
	tab: unknown,
	extra: Record<string, unknown> = {},
	origin = "https://asset.localhost",
) {
	window.dispatchEvent(
		new MessageEvent("message", {
			source: frame.contentWindow,
			origin,
			data: { type: OPEN_SETTINGS_TAB_MESSAGE, tab, ...extra },
		}),
	);
}

describe("installed app open-settings-tab bridge (SP-K)", () => {
	it("preserves the same role behind settings and Home until the chat ends it", () => {
		const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
		useAppStore.getState().setActiveAppContext({
			type: "charcard", data: { character: "호수 탐정" },
		}, "land.naia.charcard");
		pushSettingsTab("avatar", { returnApp: "land.naia.charcard" });
		useAppStore.getState().setActiveApp(null);
		expect(post).not.toHaveBeenCalled();
		useAppStore.getState().setActiveApp("land.naia.charcard");
		expect(post).not.toHaveBeenCalled();
		useAppStore.getState().setActiveApp(null);
		useAppStore.getState().setActiveAppContext(null);
		expect(post).toHaveBeenCalledTimes(1);
		expect(post.mock.calls[0]?.[0]).toEqual({ type: APP_CONTEXT_CLEARED_MESSAGE });
		post.mockRestore();
	});

	it("opens an allowlisted settings tab from the active app frame", () => {
		pushSettingsTab("avatar");
		expect(useAppStore.getState().requestedSettingsTab).toBe("avatar");
		expect(useAppStore.getState().activeApp).toBe("settings");
	});

	it("carries a tab-matched focus and a trusted return app", () => {
		pushSettingsTab("persona", {
			focus: "theme-import",
			returnApp: "land.naia.charcard",
		});
		const state = useAppStore.getState();
		expect(state.requestedSettingsTab).toBe("persona");
		expect(state.requestedSettingsFocus).toBe("theme-import");
		expect(state.requestedReturnApp).toBe("land.naia.charcard");
		expect(state.activeApp).toBe("settings");
	});

	it("carries the avatar focus for the avatar tab", () => {
		pushSettingsTab("avatar", {
			focus: "nva-manage",
			returnApp: "land.naia.charcard",
		});
		const state = useAppStore.getState();
		expect(state.requestedSettingsTab).toBe("avatar");
		expect(state.requestedSettingsFocus).toBe("nva-manage");
		expect(state.requestedReturnApp).toBe("land.naia.charcard");
	});

	it("rejects tabs outside the allowlist without changing settings", () => {
		pushSettingsTab("connections");
		pushSettingsTab("persona\0");
		pushSettingsTab({ tab: "avatar" });
		pushSettingsTab(null);
		expect(useAppStore.getState().requestedSettingsTab).toBeNull();
		expect(useAppStore.getState().activeApp).toBe("land.naia.charcard");
	});

	it("carries the character-theme focus on the avatar tab (SP-K approved destination)", () => {
		pushSettingsTab("avatar", {
			focus: "theme-import",
			returnApp: "land.naia.charcard",
		});
		const state = useAppStore.getState();
		expect(state.requestedSettingsTab).toBe("avatar");
		expect(state.requestedSettingsFocus).toBe("theme-import");
		expect(state.requestedReturnApp).toBe("land.naia.charcard");
		expect(state.activeApp).toBe("settings");
	});

	it("rejects a mismatched focus, an unknown focus, or an untrusted return app", () => {
		pushSettingsTab("persona", { focus: "nva-manage" });
		pushSettingsTab("avatar", { focus: "everywhere" });
		pushSettingsTab("avatar", { returnApp: "land.naia.slides" });
		pushSettingsTab("persona", { returnApp: "land.naia.slides", focus: "theme-import" });
		const state = useAppStore.getState();
		expect(state.requestedSettingsTab).toBeNull();
		expect(state.requestedSettingsFocus).toBeNull();
		expect(state.requestedReturnApp).toBeNull();
		expect(state.activeApp).toBe("land.naia.charcard");
	});

	it("ignores requests from the wrong origin or an inactive app", () => {
		pushSettingsTab("avatar", {}, "https://evil.invalid");
		expect(useAppStore.getState().requestedSettingsTab).toBeNull();
		useAppStore.getState().setActiveApp("workspace");
		pushSettingsTab("avatar");
		expect(useAppStore.getState().requestedSettingsTab).toBeNull();
	});
});
