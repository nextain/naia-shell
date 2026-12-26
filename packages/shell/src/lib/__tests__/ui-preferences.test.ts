// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getAdkPath: vi.fn<() => string | null>(() => null),
	writeNaiaUiConfig: vi.fn<
		(
			config: Record<string, unknown>,
			adkPath?: string | null,
		) => Promise<boolean>
	>(async () => true),
	loadConfig: vi.fn<() => Record<string, unknown> | null>(() => ({
		provider: "ollama",
	})),
	saveConfig: vi.fn<(config: Record<string, unknown>) => void>(),
}));

vi.mock("../adk-store", () => ({
	getAdkPath: mocks.getAdkPath,
	writeNaiaUiConfig: mocks.writeNaiaUiConfig,
}));
vi.mock("../config", () => ({
	loadConfig: mocks.loadConfig,
	saveConfig: mocks.saveConfig,
}));

import {
	UI_PREFERENCE_KEYS,
	getUiPreferencesSnapshot,
	hydrateUiPreferences,
	patchUiPreferences,
	resetUiPreferencesForTests,
	useUiPreference,
} from "../ui-preferences";

const ADK_ONE = "/tmp/adk-one";
const ADK_TWO = "/tmp/adk-two";

beforeEach(() => {
	localStorage.clear();
	resetUiPreferencesForTests();
	mocks.getAdkPath.mockReset();
	mocks.getAdkPath.mockReturnValue(ADK_ONE);
	mocks.writeNaiaUiConfig.mockReset();
	mocks.writeNaiaUiConfig.mockResolvedValue(true);
	mocks.loadConfig.mockReset();
	mocks.loadConfig.mockReturnValue({ provider: "ollama" });
	mocks.saveConfig.mockReset();
});

describe("ui preferences persistence", () => {
	it("migrates legacy values once and writes the render cache and ADK", async () => {
		localStorage.setItem("naia-chat-mode-v1", "workspace");
		localStorage.setItem("workspace-editor-zoom", "125");

		const result = await hydrateUiPreferences(null, {
			adkPath: ADK_ONE,
			canPersist: true,
		});

		expect(result).toEqual({ migrated: true, persisted: true });
		expect(getUiPreferencesSnapshot()).toEqual({
			[UI_PREFERENCE_KEYS.chatMode]: "workspace",
			[UI_PREFERENCE_KEYS.editorZoom]: 125,
		});
		expect(mocks.saveConfig).toHaveBeenCalledWith({
			provider: "ollama",
			uiPreferences: {
				[UI_PREFERENCE_KEYS.chatMode]: "workspace",
				[UI_PREFERENCE_KEYS.editorZoom]: 125,
			},
		});
		expect(mocks.writeNaiaUiConfig).toHaveBeenCalledWith(
			{
				uiPreferences: {
					[UI_PREFERENCE_KEYS.chatMode]: "workspace",
					[UI_PREFERENCE_KEYS.editorZoom]: 125,
				},
			},
			ADK_ONE,
		);
		expect(localStorage.getItem("naia-chat-mode-v1")).toBeNull();
		expect(localStorage.getItem("workspace-editor-zoom")).toBeNull();
	});

	it("migrates a valid update snooze and preserves it only in its ADK", async () => {
		const snooze = { version: "0.2.0", until: Date.UTC(2026, 8, 6) };
		localStorage.setItem("naia.updatePromptSnooze", JSON.stringify(snooze));

		const migrated = await hydrateUiPreferences(null, {
			adkPath: ADK_ONE,
			canPersist: true,
		});

		expect(migrated).toEqual({ migrated: true, persisted: true });
		expect(getUiPreferencesSnapshot()).toEqual({
			updatePromptSnooze: snooze,
		});
		expect(mocks.writeNaiaUiConfig).toHaveBeenCalledWith(
			{ uiPreferences: { updatePromptSnooze: snooze } },
			ADK_ONE,
		);
		expect(localStorage.getItem("naia.updatePromptSnooze")).toBeNull();

		resetUiPreferencesForTests();
		await hydrateUiPreferences(
			{ uiPreferences: { updatePromptSnooze: snooze } },
			{ adkPath: ADK_ONE, canPersist: true },
		);
		expect(getUiPreferencesSnapshot()).toEqual({
			updatePromptSnooze: snooze,
		});

		resetUiPreferencesForTests();
		await hydrateUiPreferences(
			{ uiPreferences: {} },
			{ adkPath: ADK_TWO, canPersist: true },
		);
		expect(getUiPreferencesSnapshot()).toEqual({});
	});

	it("does not migrate an invalid update snooze record", async () => {
		localStorage.setItem(
			"naia.updatePromptSnooze",
			JSON.stringify({ version: "0.2.0", until: "later" }),
		);

		const result = await hydrateUiPreferences(null, {
			adkPath: ADK_ONE,
			canPersist: true,
		});

		expect(result).toEqual({ migrated: false, persisted: false });
		expect(getUiPreferencesSnapshot()).toEqual({});
		expect(mocks.writeNaiaUiConfig).not.toHaveBeenCalled();
		expect(localStorage.getItem("naia.updatePromptSnooze")).not.toBeNull();
	});

	it("treats an existing empty ADK preference object as authoritative", async () => {
		localStorage.setItem("naia-chat-mode-v1", "workspace");

		const result = await hydrateUiPreferences(
			{ uiPreferences: {} },
			{ adkPath: ADK_ONE, canPersist: true },
		);

		expect(result).toEqual({ migrated: false, persisted: false });
		expect(getUiPreferencesSnapshot()).toEqual({});
		expect(mocks.writeNaiaUiConfig).not.toHaveBeenCalled();
		expect(localStorage.getItem("naia-chat-mode-v1")).toBeNull();
	});

	it("does not invent zero-valued numeric preferences from absent legacy keys", async () => {
		await hydrateUiPreferences(null, { adkPath: ADK_ONE, canPersist: false });

		expect(getUiPreferencesSnapshot()).toEqual({});
	});

	it("keeps NVA zoom at one for invalid saved values and persists only valid zoom", async () => {
		await hydrateUiPreferences(
			{ uiPreferences: { [UI_PREFERENCE_KEYS.nvaZoom]: 4 } },
			{ adkPath: ADK_ONE, canPersist: false },
		);
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaZoom]).toBe(1);

		await patchUiPreferences({ [UI_PREFERENCE_KEYS.nvaZoom]: 2.25 });
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaZoom]).toBe(2.25);

		await patchUiPreferences({ [UI_PREFERENCE_KEYS.nvaZoom]: Number.NaN });
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaZoom]).toBe(1);
	});

	it("keeps object fallbacks stable before an ADK preference is hydrated", () => {
		const fallback = { x: 0, y: 0 };
		const { result, rerender } = renderHook(() =>
			useUiPreference("missing", fallback),
		);

		expect(result.current).toBe(fallback);
		rerender();
		expect(result.current).toBe(fallback);
	});

	it("updates the config render cache and keeps the approved ADK path", async () => {
		await hydrateUiPreferences(
			{ uiPreferences: { [UI_PREFERENCE_KEYS.chatMode]: "app" } },
			{ adkPath: ADK_ONE, canPersist: true },
		);
		mocks.saveConfig.mockClear();
		mocks.writeNaiaUiConfig.mockClear();

		const write = patchUiPreferences({
			[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: true,
		});
		mocks.getAdkPath.mockReturnValue("/tmp/adk-two");
		await expect(write).resolves.toBe(true);

		expect(mocks.saveConfig).toHaveBeenCalledWith({
			provider: "ollama",
			uiPreferences: {
				[UI_PREFERENCE_KEYS.chatMode]: "app",
				[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: true,
			},
		});
		expect(mocks.writeNaiaUiConfig).toHaveBeenCalledWith(
			{
				uiPreferences: {
					[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: true,
				},
			},
			ADK_ONE,
		);
	});

	it("sends only the requested delta and preserves newer Studio cards, themes, voice, and unknown fields", async () => {
		await hydrateUiPreferences(
			{
				uiPreferences: {
					[UI_PREFERENCE_KEYS.chatMode]: "app",
					b2cCardLibrary: [{ id: "tab1", name: "TabLunaSplit" }],
					b2cNvaThemes: [{ id: "luna", ttsVoice: "naia-voice:tpl-jina" }],
				},
			},
			{ adkPath: ADK_ONE, canPersist: true },
		);
		const freshCards = [
			{ id: "tab1", name: "TabLunaSplit" },
			{ id: "tab2", name: "TabLunaBare" },
		];
		const freshThemes = [
			{ id: "luna", ttsVoice: "naia-voice:tpl-jina" },
			{ id: "luna__v1", ttsVoice: "naia-voice:cc0-ko-male-02" },
		];
		let localConfig: Record<string, unknown> = {
			provider: "nextain",
			uiPreferences: {
				[UI_PREFERENCE_KEYS.chatMode]: "app",
				b2cCardLibrary: freshCards,
				b2cNvaThemes: freshThemes,
				b2cActiveCardId: "tab2",
				unknownField: { nested: true },
			},
		};
		mocks.loadConfig.mockImplementation(() => localConfig);
		mocks.saveConfig.mockImplementation((cfg) => {
			localConfig = cfg;
		});
		mocks.writeNaiaUiConfig.mockClear();

		await expect(
			patchUiPreferences({ [UI_PREFERENCE_KEYS.workspaceRailCollapsed]: true }),
		).resolves.toBe(true);

		expect(mocks.writeNaiaUiConfig).toHaveBeenCalledWith(
			{
				uiPreferences: {
					[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: true,
				},
			},
			ADK_ONE,
		);
		expect(localConfig.uiPreferences).toEqual({
			[UI_PREFERENCE_KEYS.chatMode]: "app",
			[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: true,
			b2cCardLibrary: freshCards,
			b2cNvaThemes: freshThemes,
			b2cActiveCardId: "tab2",
			unknownField: { nested: true },
		});
	});

	it("preserves sibling localStorage writes and prevents older queued patches from rolling back newer same-key edits", async () => {
		let localConfig: Record<string, unknown> = {
			provider: "nextain",
			uiPreferences: {
				[UI_PREFERENCE_KEYS.chatMode]: "app",
				b2cCardLibrary: [{ id: "tab1", name: "TabLunaSplit" }],
			},
		};
		mocks.loadConfig.mockImplementation(() => localConfig);
		mocks.saveConfig.mockImplementation((cfg) => {
			localConfig = cfg;
		});
		await hydrateUiPreferences(
			{
				uiPreferences: {
					[UI_PREFERENCE_KEYS.chatMode]: "app",
					b2cCardLibrary: [{ id: "tab1", name: "TabLunaSplit" }],
				},
			},
			{ adkPath: ADK_ONE, canPersist: true },
		);

		const resolvers: Array<(ok: boolean) => void> = [];
		mocks.writeNaiaUiConfig.mockImplementation(
			() =>
				new Promise<boolean>((resolve) => {
					resolvers.push(resolve);
				}),
		);

		const p1 = patchUiPreferences({
			[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: true,
		});
		const p2 = patchUiPreferences({
			[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: false,
		});

		// Simulate a sibling localStorage write while both preference writes await the lock.
		localConfig = {
			provider: "nextain",
			uiPreferences: {
				[UI_PREFERENCE_KEYS.chatMode]: "app",
				b2cCardLibrary: [
					{ id: "tab1", name: "TabLunaSplit" },
					{ id: "tab2", name: "TabLunaBare" },
				],
				siblingFlag: "keep-me",
			},
		};

		resolvers[0](true);
		await expect(p1).resolves.toBe(true);
		expect(localConfig.uiPreferences).toEqual({
			[UI_PREFERENCE_KEYS.chatMode]: "app",
			b2cCardLibrary: [
				{ id: "tab1", name: "TabLunaSplit" },
				{ id: "tab2", name: "TabLunaBare" },
			],
			siblingFlag: "keep-me",
		});

		resolvers[1](true);
		await expect(p2).resolves.toBe(true);
		expect(localConfig.uiPreferences).toEqual({
			[UI_PREFERENCE_KEYS.chatMode]: "app",
			b2cCardLibrary: [
				{ id: "tab1", name: "TabLunaSplit" },
				{ id: "tab2", name: "TabLunaBare" },
			],
			siblingFlag: "keep-me",
			[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: false,
		});
		expect(getUiPreferencesSnapshot()).toMatchObject({
			[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: false,
			siblingFlag: "keep-me",
		});
	});

	it("forwards explicit undefined deletions as delta keys and preserves legacy keys on failed migration", async () => {
		await hydrateUiPreferences(
			{ uiPreferences: { [UI_PREFERENCE_KEYS.avatarCamera]: { x: 1 }, b2cActiveCardId: "tab1" } },
			{ adkPath: ADK_ONE, canPersist: true },
		);
		mocks.writeNaiaUiConfig.mockClear();

		await patchUiPreferences({ [UI_PREFERENCE_KEYS.avatarCamera]: undefined });
		expect(mocks.writeNaiaUiConfig).toHaveBeenCalledWith(
			{ uiPreferences: { [UI_PREFERENCE_KEYS.avatarCamera]: undefined } },
			ADK_ONE,
		);
		expect(getUiPreferencesSnapshot()).toEqual({ b2cActiveCardId: "tab1" });

		resetUiPreferencesForTests();
		localStorage.setItem("naia-chat-mode-v1", "workspace");
		mocks.writeNaiaUiConfig.mockResolvedValueOnce(false);
		const migrated = await hydrateUiPreferences(null, {
			adkPath: ADK_ONE,
			canPersist: true,
		});
		expect(migrated).toEqual({ migrated: true, persisted: false });
		expect(localStorage.getItem("naia-chat-mode-v1")).toBe("workspace");
	});
});
