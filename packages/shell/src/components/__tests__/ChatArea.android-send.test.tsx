// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	act,
	cleanup,
	createEvent,
	fireEvent,
	render,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isNewCore, sendChatMessage } from "../../lib/chat-service";
import { setWebAdkStatus, resetWebAdkStatusForTests } from "../../lib/web-runtime/web-adk-status";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { resetWebModelStatusForTests, setWebModelStatus } from "../../lib/web-runtime/web-model-status";
import { WEB_LLM_FALLBACK_F32 } from "../../lib/web-runtime/webllm-model";
import { useAppStore } from "../../stores/app";
import { useAvatarStore } from "../../stores/avatar";
import { useCascadeAvatarStore } from "../../stores/cascade-avatar";
import { useChatStore } from "../../stores/chat";
import { AppMainContent, type AppMainContentProps } from "../AppMainContent";
import { ChatArea, modelToolBoundary } from "../ChatArea";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => ({
		isMaximized: vi.fn().mockResolvedValue(false),
		maximize: vi.fn(),
		unmaximize: vi.fn(),
		minimize: vi.fn(),
		close: vi.fn(),
		startDragging: vi.fn(),
	}),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn().mockResolvedValue({
		get: vi.fn().mockResolvedValue(null),
		set: vi.fn().mockResolvedValue(undefined),
		delete: vi.fn().mockResolvedValue(undefined),
	}),
}));
vi.mock("../../lib/chat-service", () => ({
	sendChatMessage: vi.fn().mockResolvedValue(undefined),
	cancelChat: vi.fn().mockResolvedValue(undefined),
	directToolCall: vi.fn().mockResolvedValue({ success: false }),
	fetchAgentSkills: vi.fn().mockResolvedValue([]),
	sendAppSkills: vi.fn().mockResolvedValue(true),
	sendAppSkillsClear: vi.fn().mockResolvedValue(true),
	sendApprovalResponse: vi.fn().mockResolvedValue(undefined),
	sendAppToolResult: vi.fn().mockResolvedValue(undefined),
	configureSpeechProfile: vi.fn().mockResolvedValue(undefined),
	yieldSpeechActivity: vi.fn().mockResolvedValue(undefined),
	controlSpeechActivity: vi.fn().mockResolvedValue(undefined),
	stopSpeechActivity: vi.fn().mockResolvedValue(undefined),
	isNewCore: vi.fn(() => false),
}));
vi.mock("../../lib/gateway-sessions", () => ({
	getGatewayHistory: vi.fn().mockResolvedValue([]),
	resetGatewaySession: vi.fn().mockResolvedValue(true),
	patchGatewaySession: vi.fn().mockResolvedValue(true),
}));
vi.mock("../../lib/bgm-sidecar-url", () => ({
	ensureBgmSidecar: vi.fn().mockResolvedValue("http://localhost:18791"),
	bgmSidecarBaseUrl: () => "http://localhost:18791",
	BGM_SIDECAR_BASE_URL: "http://localhost:18791",
}));
vi.mock("../AppBar", () => ({
	AppBar: () => <div data-testid="mock-app-bar" />,
}));
vi.mock("../AiControlBar", () => ({
	AiControlBar: () => <div data-testid="mock-ai-control-bar" />,
}));
vi.mock("../DeferredChatArea", () => ({
	DeferredChatArea: () => <div data-testid="mock-chat-area" />,
}));
vi.mock("../DeferredAdkSetupScreen", () => ({
	DeferredAdkSetupScreen: () => <div data-testid="mock-adk-setup" />,
}));
vi.mock("../DeferredOnboardingWizard", () => ({
	DeferredOnboardingWizard: () => <div data-testid="mock-onboarding" />,
}));
vi.mock("../AvatarCanvas", () => ({
	AvatarCanvas: () => <div data-testid="mock-avatar-canvas" />,
}));
vi.mock("../VideoAvatarCanvas", () => ({
	VideoAvatarCanvas: () => <div data-testid="mock-video-avatar-canvas" />,
}));

function baseAppMainContentProps(
	overrides: Partial<AppMainContentProps> = {},
): AppMainContentProps {
	return {
		activeApp: null,
		announcements: [],
		appInstallRequest: null,
		appTitle: "Naia",
		avatarProvider: "vrm",
		chatModeOverride: "app",
		chatDragRef: { current: null },
		chatHeight: 280,
		chatVisible: true,
		configSaveError: null,
		handleNaiaWidthPointerDown: vi.fn(),
		handleNaiaWidthPointerMove: vi.fn(),
		handleNaiaWidthPointerUp: vi.fn(),
		naiaVisible: true,
		naiaWidth: 320,
		nvaModel: "naia",
		onAdkSetupComplete: vi.fn(),
		onOnboardingComplete: vi.fn(),
		railCollapsed: false,
		setAnnouncements: vi.fn(),
		setAppInstallRequest: vi.fn(),
		setChatHeight: vi.fn(),
		setChatMode: vi.fn(),
		setChatVisible: vi.fn(),
		setShowAppInstall: vi.fn(),
		setShowUpdatePrompt: vi.fn(),
		setUpdateInfo: vi.fn(),
		showAdkSetup: false,
		showAppInstall: false,
		showOnboarding: false,
		showSplash: false,
		showUpdatePrompt: false,
		toggleNaia: vi.fn(),
		toggleRailCollapsed: vi.fn(),
		uiMode: "app",
		updateInfo: null,
		...overrides,
	};
}

describe("Android Chrome mobile chat send hotfix", () => {
	const originalVisualViewport = window.visualViewport;

	beforeEach(() => {
		localStorage.setItem("naia-adk-path", "/tmp/chat-android-send-test");
		modelToolBoundary.reset();
		resetWebModelStatusForTests();
		resetWebAdkStatusForTests();
		setWebAdkStatus({ phase: "ready" });
		vi.mocked(sendChatMessage).mockClear();
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		modelToolBoundary.reset();
		useChatStore.setState(useChatStore.getInitialState());
		useAvatarStore.setState(useAvatarStore.getInitialState());
		useCascadeAvatarStore.setState(useCascadeAvatarStore.getInitialState());
		useAppStore.setState({ activeApp: null });
		resetWebModelStatusForTests();
		setWebAssetsModeForTests(null);
		vi.unstubAllEnvs();
		document.documentElement.style.zoom = "";
		document.documentElement.style.removeProperty("--naia-vh");
		document.documentElement.style.removeProperty("--mobile-viewport-bottom");
		Object.defineProperty(window, "visualViewport", {
			configurable: true,
			writable: true,
			value: originalVisualViewport,
		});
	});

	it("sets enterKeyHint='send' on textarea.chat-input", () => {
		const { container } = render(<ChatArea />);
		const textarea = container.querySelector<HTMLTextAreaElement>(
			"textarea.chat-input",
		);
		expect(textarea).not.toBeNull();
		expect(textarea?.getAttribute("enterkeyhint")).toBe("send");
	});

	it("prevents default on pointerdown and mousedown for .chat-send-btn (send and cancel)", () => {
		const { container } = render(<ChatArea />);
		const textarea = container.querySelector<HTMLTextAreaElement>(
			"textarea.chat-input",
		)!;
		fireEvent.change(textarea, { target: { value: "안녕" } });

		const sendBtn = container.querySelector<HTMLButtonElement>(".chat-send-btn")!;
		expect(sendBtn).not.toBeNull();
		expect(sendBtn.disabled).toBe(false);

		const pointerDownEvt = createEvent.pointerDown(sendBtn, {
			bubbles: true,
			cancelable: true,
		});
		fireEvent(sendBtn, pointerDownEvt);
		expect(pointerDownEvt.defaultPrevented).toBe(true);

		const mouseDownEvt = createEvent.mouseDown(sendBtn, {
			bubbles: true,
			cancelable: true,
		});
		fireEvent(sendBtn, mouseDownEvt);
		expect(mouseDownEvt.defaultPrevented).toBe(true);

		// Also verify cancel button (■) during streaming
		act(() => {
			useChatStore.setState({ isStreaming: true });
		});
		const cancelBtn = container.querySelector<HTMLButtonElement>(
			".chat-send-btn.chat-cancel-btn",
		)!;
		expect(cancelBtn).not.toBeNull();

		const cancelPointerDown = createEvent.pointerDown(cancelBtn, {
			bubbles: true,
			cancelable: true,
		});
		fireEvent(cancelBtn, cancelPointerDown);
		expect(cancelPointerDown.defaultPrevented).toBe(true);

		const cancelMouseDown = createEvent.mouseDown(cancelBtn, {
			bubbles: true,
			cancelable: true,
		});
		fireEvent(cancelBtn, cancelMouseDown);
		expect(cancelMouseDown.defaultPrevented).toBe(true);
	});

	it("reads live DOM value (Korean IME composition) from inputRef on .chat-send-btn click and clears textarea", async () => {
		vi.stubEnv("MODE", "web");
		vi.mocked(isNewCore).mockReturnValue(true);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: WEB_LLM_FALLBACK_F32 }),
		);
		setWebAdkStatus({ phase: "ready" });
		setWebModelStatus({
			phase: "ready",
			model: WEB_LLM_FALLBACK_F32,
			progress: 1,
		});

		const { container } = render(<ChatArea />);
		const textarea = container.querySelector<HTMLTextAreaElement>(
			"textarea.chat-input",
		)!;
		// React state has partial pre-composition value, enabling send button
		fireEvent.change(textarea, { target: { value: "안녕하세" } });
		// Simulate Android Korean IME live DOM value ahead of React state
		textarea.value = "안녕하세요";

		const sendBtn = container.querySelector<HTMLButtonElement>(".chat-send-btn")!;
		expect(sendBtn.disabled).toBe(false);

		fireEvent.click(sendBtn);

		await waitFor(() => {
			expect(sendChatMessage).toHaveBeenCalledTimes(1);
		});
		expect(vi.mocked(sendChatMessage).mock.calls[0]?.[0]).toMatchObject({
			message: "안녕하세요",
		});
		expect(textarea.value).toBe("");
		localStorage.removeItem("naia-config");
	});

	it("pins .chat-input-bar with position: sticky and hides .nva-gesture-actions on focus in mobile portrait CSS", () => {
		const cssPath = resolve(__dirname, "../../styles/web-mode.css");
		const css = readFileSync(cssPath, "utf8");

		expect(css).toMatch(
			/\[data-naia-mobile="true"\]:not\(\[data-layout-orientation="landscape"\]\)\s+\.chat-input-bar\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;[^}]*\}/s,
		);
		expect(css).toMatch(
			/\[data-naia-mobile="true"\]:not\(\[data-layout-orientation="landscape"\]\)\s+\.chat-app:has\(\.chat-input:focus\)\s+\.nva-gesture-actions\s*\{[^}]*display:\s*none;[^}]*\}/s,
		);
	});

	it("syncs --naia-vh in AppMainContent on visualViewport resize and cleans up on unmount", () => {
		const listeners = new Map<string, Set<EventListener>>();
		const fakeViewport = {
			height: 915,
			offsetTop: 0,
			addEventListener: vi.fn((type: string, cb: EventListener) => {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)!.add(cb);
			}),
			removeEventListener: vi.fn((type: string, cb: EventListener) => {
				listeners.get(type)?.delete(cb);
			}),
		};
		Object.defineProperty(window, "visualViewport", {
			configurable: true,
			writable: true,
			value: fakeViewport,
		});
		document.documentElement.style.zoom = "1";

		const { unmount } = render(<AppMainContent {...baseAppMainContentProps()} />);
		expect(document.documentElement.style.getPropertyValue("--naia-vh")).toBe(
			"9.15px",
		);

		// Soft keyboard opens on Android Chrome: 412x915 -> 412x480
		fakeViewport.height = 480;
		act(() => {
			for (const cb of listeners.get("resize") ?? []) {
				cb(new Event("resize"));
			}
		});
		expect(document.documentElement.style.getPropertyValue("--naia-vh")).toBe(
			"4.8px",
		);

		unmount();
		expect(document.documentElement.style.getPropertyValue("--naia-vh")).toBe("");
	});
});
