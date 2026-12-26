// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAdkStatus, resetWebAdkStatusForTests } from "../../lib/web-runtime/web-adk-status";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { resetWebModelStatusForTests } from "../../lib/web-runtime/web-model-status";
import { resetUiPreferencesForTests } from "../../lib/ui-preferences";
import { useAppStore } from "../../stores/app";
import { useAvatarStore } from "../../stores/avatar";
import { useCascadeAvatarStore } from "../../stores/cascade-avatar";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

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

const LEGACY = <div data-testid="legacy-header-controls" />;

describe("ChatArea companion header (UC-WEB-COMPANION-1219)", () => {
	beforeEach(() => {
		localStorage.setItem("naia-adk-path", "/tmp/chat-companion-test");
		resetWebModelStatusForTests();
		resetWebAdkStatusForTests();
		setWebAdkStatus({ phase: "ready" });
		resetUiPreferencesForTests();
		useAppStore.setState({ aiInterferenceEnabled: false });
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		useChatStore.setState(useChatStore.getInitialState());
		useAvatarStore.setState(useAvatarStore.getInitialState());
		useCascadeAvatarStore.setState(useCascadeAvatarStore.getInitialState());
		useAppStore.setState({ activeApp: null });
		resetWebModelStatusForTests();
		resetWebAdkStatusForTests();
		setWebAssetsModeForTests(null);
		resetUiPreferencesForTests();
	});

	it("web: replaces header controls with one overflow, keeps tabs and new chat", () => {
		setWebAssetsModeForTests(true);
		const { container } = render(<ChatArea headerControls={LEGACY} />);
		expect(
			screen.queryByTestId("legacy-header-controls"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("ai-bar-interference-btn"),
		).not.toBeInTheDocument();
		expect(screen.queryByTestId("ai-bar-tts-btn")).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("ai-bar-proactive-btn"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("toggle-avatar-visibility"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("chat-header-overflow-btn"),
		).not.toBeInTheDocument();
		expect(
			container.querySelector('[data-chat-tab="chat"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-chat-tab="history"]'),
		).not.toBeNull();
		expect(container.querySelector(".new-chat-btn")).not.toBeNull();
	});

	it("web: avatar controls do not compete with conversation actions", () => {
		setWebAssetsModeForTests(true);
		render(<ChatArea headerControls={LEGACY} />);
		expect(screen.queryByTestId("avatar-interference")).toBeNull();
		expect(screen.queryByTestId("avatar-mode-app")).toBeNull();
	});

	it("non-web: keeps the passed header controls and shows no overflow", () => {
		setWebAssetsModeForTests(false);
		render(<ChatArea headerControls={LEGACY} />);
		expect(screen.getByTestId("legacy-header-controls")).toBeInTheDocument();
		expect(
			screen.queryByTestId("chat-header-overflow-btn"),
		).not.toBeInTheDocument();
	});
});
