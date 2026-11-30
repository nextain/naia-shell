// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../i18n";
import { setWebAssetsModeForTests } from "../web-assets";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";

// --- Mocks for WebRuntimeHarnessBar / Settings / AxDashboard ---
vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));

const pushContextSpy = vi.fn();
let capturedEmbedAdapter: Record<string, unknown> | null = null;

vi.mock("@naia-adk/dashboard/embed", () => ({
	AxDashboardEmbed: ({ adapter }: { adapter: Record<string, unknown> }) => {
		capturedEmbedAdapter = adapter;
		return <div data-testid="mock-ax-embed" />;
	},
}));

vi.mock("virtual:ax-embed-css", () => ({
	default: "",
}));

const {
	executeBgmSkillSpy,
	isKioskDemoMock,
	isWebAuthMock,
	loadConfigMock,
} = vi.hoisted(() => ({
	executeBgmSkillSpy: vi.fn().mockResolvedValue({ ok: true }),
	isKioskDemoMock: vi.fn(() => false),
	isWebAuthMock: vi.fn(() => true),
	loadConfigMock: vi.fn(() => ({ provider: "nextain" })),
}));

vi.mock("../../bgm-skill", () => ({
	executeBgmSkill: (...args: unknown[]) => executeBgmSkillSpy(...args),
	isBgmSkillName: () => false,
}));

vi.mock("../../kiosk-demo/flag", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../kiosk-demo/flag")>();
	return {
		...actual,
		isKioskDemo: () => isKioskDemoMock(),
	};
});

vi.mock("../web-auth", () => ({
	isWebAuthenticated: () => isWebAuthMock(),
	getWebSession: () => null,
	subscribeWebAuth: () => () => {},
}));

vi.mock("../../config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../config")>();
	return {
		...actual,
		loadConfig: () => loadConfigMock(),
	};
});

import AxDashboardApp from "../../../apps/ax-dashboard/AxDashboardApp";
import { addDocNote, listDocNotes } from "../../../apps/ax-dashboard/ax-opfs-adapter";
import { createOpfsEmbedAdapter } from "../../../apps/ax-dashboard/embed-adapter";
import { ProactiveSpeechSettingsSection } from "../../../components/ProactiveSpeechSettingsSection";
import { WebRuntimeHarnessBar } from "../../../components/WebRuntimeHarnessBar";
import { useAppStore } from "../../../stores/app";
import { createAgentBridge } from "../agent-bridge";

describe("Wave 4 Step 2 CEO-QA polish regression tests", () => {
	beforeEach(() => {
		setLocale("ko");
		setWebAssetsModeForTests(true);
		setWebFsForTests(createMemoryWebFs());
		pushContextSpy.mockReset();
		executeBgmSkillSpy.mockReset();
		capturedEmbedAdapter = null;
		isKioskDemoMock.mockReturnValue(false);
		isWebAuthMock.mockReturnValue(true);
		loadConfigMock.mockReturnValue({ provider: "nextain" });
		useAppStore.setState({ activeApp: null, requestedSettingsTab: null });
	});

	afterEach(() => {
		setWebAssetsModeForTests(false);
		setWebFsForTests(null);
		vi.useRealTimers();
	});

	it("2.1a: createOpfsEmbedAdapter exposes docs.toggleNoteDone backed by toggleDocNoteDone", async () => {
		const fs = createMemoryWebFs();
		const docPath = "work/docs/welcome.md";
		const added = await addDocNote(docPath, { text: "Check item", author: "user" }, fs);
		expect(added.status).toBe("open");

		const adapter = createOpfsEmbedAdapter({ fs }) as unknown as {
			docs: {
				toggleNoteDone?: (path: string, noteId: string) => Promise<void>;
			};
		};
		expect(typeof adapter.docs.toggleNoteDone).toBe("function");

		await adapter.docs.toggleNoteDone!(docPath, added.id);
		const after = await listDocNotes(docPath, fs);
		expect(after.find((n) => n.id === added.id)?.status).toBe("resolved");
	});

	it("2.1b: AxDashboardApp wires adapter.onActiveDocChange to pushContext", () => {
		const naia = {
			pushContext: pushContextSpy,
			onToolCall: () => () => {},
		};
		render(<AxDashboardApp naia={naia as never} />);
		expect(capturedEmbedAdapter).toBeTruthy();
		const onActiveDocChange = capturedEmbedAdapter?.onActiveDocChange as
			| ((info: { tab: string; docPath: string | null }) => void)
			| undefined;
		expect(typeof onActiveDocChange).toBe("function");

		pushContextSpy.mockClear();
		act(() => {
			onActiveDocChange!({ tab: "docs", docPath: "work/docs/plan.md" });
		});
		expect(pushContextSpy).toHaveBeenCalledWith({
			type: "ax-dashboard",
			data: { activeTab: "docs", activeDocPath: "work/docs/plan.md" },
		});
	});

	it("2.2: Radio DJ does NOT auto-start BGM playback after 5 seconds on boot", async () => {
		vi.useFakeTimers();
		isKioskDemoMock.mockReturnValue(true);
		const bridge = createAgentBridge({
			createWorker: () => ({ postMessage() {}, addEventListener() {} }),
			emit: vi.fn(),
		});
		bridge.start({ model: null });
		bridge.sendLine(
			JSON.stringify({
				type: "configure_speech_profile",
				requestId: "req-dj-boot",
				profile: { profile: "personal_radio_dj" },
			}),
		);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(executeBgmSkillSpy).not.toHaveBeenCalled();
	});

	it("2.3: hides '행사 소개' (exhibition_intro) option in Web mode, keeps it in Desktop mode", () => {
		setWebAssetsModeForTests(true);
		const webView = render(
			<ProactiveSpeechSettingsSection
				mode="all"
				value={{
					profile: "disabled",
					timezone: "Asia/Seoul",
					weatherConsented: false,
				}}
				onSave={() => true}
			/>,
		);
		const webSelect = screen.getByTestId("proactive-speech-profile") as HTMLSelectElement;
		const webValues = Array.from(webSelect.options).map((o) => o.value);
		expect(webValues).not.toContain("exhibition_intro");
		webView.unmount();

		setWebAssetsModeForTests(false);
		render(
			<ProactiveSpeechSettingsSection
				mode="all"
				value={{
					profile: "disabled",
					timezone: "Asia/Seoul",
					weatherConsented: false,
				}}
				onSave={() => true}
			/>,
		);
		const desktopSelect = screen.getByTestId("proactive-speech-profile") as HTMLSelectElement;
		const desktopValues = Array.from(desktopSelect.options).map((o) => o.value);
		expect(desktopValues).toContain("exhibition_intro");
	});

	it("2.5: clicking top-bar '클라우드 두뇌' opens Settings directly on the 'brain' tab", () => {
		render(<WebRuntimeHarnessBar />);
		const badge = screen.getByTestId("web-brain-status-badge");
		expect(badge.textContent).toBe(t("harnessBar.cloudBrain"));

		fireEvent.click(badge);
		const state = useAppStore.getState();
		expect(state.activeApp).toBe("settings");
		expect(state.requestedSettingsTab).toBe("brain");
	});
});
