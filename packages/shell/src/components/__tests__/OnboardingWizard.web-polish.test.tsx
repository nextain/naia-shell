// @vitest-environment jsdom
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const eventListeners = vi.hoisted(
	() => new Map<string, (event: { payload: unknown }) => void>(),
);
const secureStore = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue(null),
	set: vi.fn().mockResolvedValue(undefined),
	delete: vi.fn().mockResolvedValue(undefined),
}));
const importWebSettingsAssetMock = vi.hoisted(() =>
	vi.fn().mockResolvedValue("opfs://naia-adk/naia-settings/background/custom.png"),
);
const readWebSettingsAssetBlobMock = vi.hoisted(() =>
	vi.fn().mockResolvedValue(new Blob(["png"], { type: "image/png" })),
);

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn((command: string) => {
		if (command === "read_local_binary") {
			return Promise.reject(new Error("desktop_only: read_local_binary"));
		}
		if (command === "list_naia_assets") {
			return Promise.reject(new Error("desktop_only: list_naia_assets"));
		}
		if (command === "secure_store_get") return Promise.resolve(null);
		if (command === "read_naia_ui_config") return Promise.resolve("{}");
		return Promise.resolve(true);
	}),
	convertFileSrc: vi.fn((path: string) => path),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(
		(event: string, handler: (event: { payload: unknown }) => void) => {
			eventListeners.set(event, handler);
			return Promise.resolve(() => eventListeners.delete(event));
		},
	),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn().mockResolvedValue(secureStore),
}));

vi.mock("../../lib/chat-service", () => ({
	activateNaiaLlm: vi.fn().mockResolvedValue({ available: true }),
	sendAuthUpdate: vi.fn().mockResolvedValue(undefined),
	sendAuthUpdateStrict: vi.fn().mockResolvedValue(undefined),
	reloadAgentSettings: vi.fn().mockResolvedValue(undefined),
	// Production web mode runs with isNewCore() = true
	isNewCore: () => true,
}));

vi.mock("../../lib/onboarding-core", () => ({
	completeOnboardingNewCore: vi.fn().mockResolvedValue(undefined),
	makeOnboardingSession: vi.fn(() => ({
		// In web mode, core.assets() hits desktop-only list_naia_assets and returns empty
		assets: vi.fn().mockResolvedValue([]),
		submit: vi.fn().mockResolvedValue({ step: "welcome" }),
		onNaiaAuthCallback: vi.fn().mockResolvedValue({ step: "provider" }),
		currentStep: () => "welcome",
		completeWith: vi.fn().mockResolvedValue(undefined),
	})),
}));

vi.mock("../../lib/web-runtime/web-settings-assets", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../lib/web-runtime/web-settings-assets")
		>();
	return {
		...actual,
		isWebSettingsAssetImportSupported: () => true,
		listWebBackgroundPaths: vi.fn().mockResolvedValue([]),
		importWebSettingsAsset: importWebSettingsAssetMock,
		readWebSettingsAssetBlob: readWebSettingsAssetBlobMock,
	};
});

vi.mock("../../lib/i18n", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../lib/i18n")>();
	return { ...actual, getLocale: () => "ko" as const };
});

vi.mock("../VrmPreview", () => ({
	VrmPreview: ({ modelPath }: { modelPath: string }) => (
		<div data-testid="vrm-preview" data-model={modelPath} />
	),
}));

import { setLocale } from "../../lib/i18n";
import {
	WEB_NVA_ASSETS,
	setWebAssetsModeForTests,
} from "../../lib/web-runtime/web-assets";
import { useAvatarStore } from "../../stores/avatar";
import { useChatStore } from "../../stores/chat";
import { OnboardingWizard } from "../OnboardingWizard";

const SHELL_PUBLIC_DIR = resolve(__dirname, "../../../public");

async function flushMicrotasks(count = 8) {
	await act(async () => {
		for (let i = 0; i < count; i++) {
			await Promise.resolve();
		}
	});
}

function clickNext() {
	const btn = screen.getByTestId("onboarding-next");
	fireEvent.click(btn);
	act(() => {
		vi.advanceTimersByTime(350);
	});
}

function clickBack() {
	const btn = screen.getByTestId("onboarding-back");
	fireEvent.click(btn);
	act(() => {
		vi.advanceTimersByTime(50);
	});
}

async function advanceToStep(
	target: "character" | "background" | "provider",
) {
	// welcome -> agentName -> userName -> speechStyle -> character -> background -> provider
	const stepsToClick =
		target === "character" ? 4 : target === "background" ? 5 : 6;
	for (let i = 0; i < stepsToClick; i++) {
		clickNext();
		await flushMicrotasks(4);
	}
}

describe("OnboardingWizard Web Polish Regressions", () => {
	const originalCreateObjectURL = URL.createObjectURL;

	beforeEach(async () => {
		vi.useFakeTimers();
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		localStorage.clear();
		useChatStore.setState({ messages: [] });
		useAvatarStore.setState({
			isLoaded: false,
			modelPath: "",
			backgroundVideoUrl: "",
			backgroundMediaType: "",
		});
		window.history.replaceState({}, "", "/app/");
		URL.createObjectURL = vi.fn(() => "blob:mock-uploaded-bg");
		importWebSettingsAssetMock.mockClear();
		readWebSettingsAssetBlobMock.mockClear();
		Object.defineProperty(navigator, "gpu", {
			configurable: true,
			value: undefined,
		});
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		setWebAssetsModeForTests(null);
		window.history.replaceState({}, "", "/");
		URL.createObjectURL = originalCreateObjectURL;
	});

	it("1. renders real base-aware thumbnail images for all 5 built-in NVA cards matching files in public/", async () => {
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("character");

		const nvaButtons = screen
			.getAllByRole("button")
			.filter((btn) =>
				WEB_NVA_ASSETS.some(
					(id) =>
						btn.querySelector(".onboarding-step__avatar-label")?.textContent ===
						id,
				),
			);
		expect(nvaButtons).toHaveLength(WEB_NVA_ASSETS.length);

		for (const id of WEB_NVA_ASSETS) {
			const card = nvaButtons.find(
				(btn) =>
					btn.querySelector(".onboarding-step__avatar-label")?.textContent ===
					id,
			);
			expect(card, `missing NVA card for ${id}`).toBeTruthy();
			const img = card?.querySelector("img");
			expect(img, `expected <img> thumbnail for NVA card ${id}`).toBeTruthy();
			const src = img?.getAttribute("src") ?? "";
			expect(src, `expected /app/ base-aware src for ${id}`).toMatch(
				/^\/app\/nva\//,
			);
			const relPublicPath = src.replace(/^\/app\//, "");
			expect(
				existsSync(resolve(SHELL_PUBLIC_DIR, relPublicPath)),
				`expected public asset to exist on disk: ${relPublicPath}`,
			).toBe(true);
		}
	});

	it("2. shows loading indicator on clicked NVA card until avatar finishes loading (and has safe timeout fallback)", async () => {
		useAvatarStore.setState({ isLoaded: true });
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("character");

		const jinaCard = screen
			.getAllByRole("button")
			.find(
				(btn) =>
					btn.querySelector(".onboarding-step__avatar-label")?.textContent ===
					"jina",
			);
		expect(jinaCard).toBeTruthy();

		fireEvent.click(jinaCard!);
		expect(jinaCard?.getAttribute("aria-busy")).toBe("true");
		expect(jinaCard?.textContent).toContain("불러오는 중...");

		// Stage signals avatar ready
		act(() => {
			useAvatarStore.getState().setLoaded(true);
		});
		expect(jinaCard?.getAttribute("aria-busy")).not.toBe("true");
		expect(jinaCard?.textContent).not.toContain("불러오는 중...");

		// Click another card and verify timeout fallback clears loading state even if stage never responds
		const minhoCard = screen
			.getAllByRole("button")
			.find(
				(btn) =>
					btn.querySelector(".onboarding-step__avatar-label")?.textContent ===
					"minho",
			);
		expect(minhoCard).toBeTruthy();
		fireEvent.click(minhoCard!);
		expect(minhoCard?.getAttribute("aria-busy")).toBe("true");

		act(() => {
			vi.advanceTimersByTime(10_000);
		});
		expect(minhoCard?.getAttribute("aria-busy")).not.toBe("true");
	});

	it("3a. renders built-in web background presets under /app/ and supports selecting and uploading custom background", async () => {
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("background");

		const bgCards = screen.getAllByTestId("onboarding-bg-card");
		expect(bgCards.length).toBeGreaterThan(0);

		// Click first image preset card and verify it applies with /app/ base path
		const firstImageCard = bgCards.find((card) => card.querySelector("img"));
		expect(firstImageCard).toBeTruthy();
		const imgSrc = firstImageCard?.querySelector("img")?.getAttribute("src") ?? "";
		expect(imgSrc).toMatch(/^\/app\/backgrounds\//);

		fireEvent.click(firstImageCard!);
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(imgSrc);
		expect(useAvatarStore.getState().backgroundMediaType).toBe("image");

		// Upload custom background button + file input
		const uploadBtn = screen.getByTestId("onboarding-bg-upload");
		expect(uploadBtn.textContent).toContain("이미지 올리기");
		const fileInput = screen.getByTestId(
			"onboarding-bg-file-input",
		) as HTMLInputElement;
		const file = new File(["fake-png"], "custom.png", { type: "image/png" });
		fireEvent.change(fileInput, { target: { files: [file] } });
		await flushMicrotasks();

		expect(importWebSettingsAssetMock).toHaveBeenCalledWith("background", file);
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
			"blob:mock-uploaded-bg",
		);
	});

	it("3b. emits onboarding background greeting message only once even if re-entered", async () => {
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("background");

		const bgMessagesFirst = useChatStore
			.getState()
			.messages.filter((m) => m.content.includes("배경화면도 함께 골라볼까요?"));
		expect(bgMessagesFirst).toHaveLength(1);

		// Go back to character and forward to background again
		clickBack();
		clickNext();
		await flushMicrotasks();

		const bgMessagesAfterReenter = useChatStore
			.getState()
			.messages.filter((m) => m.content.includes("배경화면도 함께 골라볼까요?"));
		expect(bgMessagesAfterReenter).toHaveLength(1);
	});

	it("4a. shows Korean WebGPU guidance instead of desktop VRAM unknown copy in Web mode (supported and unsupported)", async () => {
		// Case A: WebGPU supported
		Object.defineProperty(navigator, "gpu", {
			configurable: true,
			value: {
				requestAdapter: vi.fn().mockResolvedValue({
					features: { has: () => true },
					info: { vendor: "test", architecture: "test", description: "test" },
				}),
			},
		});

		const { unmount } = render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("provider");

		expect(screen.getByText(/WebGPU 지원 감지됨/)).toBeTruthy();
		expect(screen.queryByText(/감지된 VRAM: 알 수 없음/)).toBeNull();
		expect(screen.queryByText(/직접 provider/)).toBeNull();
		unmount();

		// Case B: WebGPU unsupported
		Object.defineProperty(navigator, "gpu", {
			configurable: true,
			value: undefined,
		});
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("provider");

		expect(screen.getByText(/WebGPU 미지원 브라우저/)).toBeTruthy();
		expect(screen.queryByText(/감지된 VRAM: 알 수 없음/)).toBeNull();
		expect(screen.queryByText(/직접 provider/)).toBeNull();
	});

	it("4b. does not render a duplicate muted '다음' button above the primary Next button when logged in", async () => {
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem("naia-remote-key", "mock-naia-key");
		secureStore.get.mockResolvedValueOnce("mock-naia-key");
		const { invoke } = await import("@tauri-apps/api/core");
		vi.mocked(invoke).mockImplementationOnce((command: string) =>
			command === "secure_store_get"
				? Promise.resolve("mock-naia-key")
				: Promise.resolve(true),
		);
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("provider");

		const nextButtons = screen
			.getAllByRole("button")
			.filter((btn) => btn.textContent?.trim() === "다음");
		expect(nextButtons).toHaveLength(1);
		expect(nextButtons[0].getAttribute("data-testid")).toBe("onboarding-next");
	});

	it("5. renders NVA avatar cards before VRM avatar cards in DOM order", async () => {
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("character");

		const cards = Array.from(
			document.querySelectorAll(".onboarding-step__avatar-card"),
		);
		const badges = cards.map((card) =>
			card.querySelector(".onboarding-step__avatar-badge")?.textContent?.trim(),
		);
		const firstNvaIdx = badges.indexOf("NVA");
		const lastNvaIdx = badges.lastIndexOf("NVA");
		const firstVrmIdx = badges.indexOf("VRM");
		expect(firstNvaIdx).toBeGreaterThanOrEqual(0);
		expect(firstVrmIdx).toBeGreaterThan(lastNvaIdx);
	});

	it("6. defaults to animated autumn office at top and shows format badges without parenthesized animated text", async () => {
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();
		await advanceToStep("background");

		const bgCards = screen.getAllByTestId("onboarding-bg-card");
		expect(bgCards).toHaveLength(8);

		// First card is selected by default (naia-autumn-office-live.mp4)
		expect(bgCards[0].className).toContain("onboarding-step__bg-card--selected");
		expect(
			bgCards[0].querySelector(".onboarding-step__bg-label")?.textContent,
		).toBe("가을 사무실");
		expect(
			bgCards[0].querySelector(".onboarding-step__avatar-badge")?.textContent?.trim(),
		).toBe("MP4");

		const labels = bgCards.map(
			(card) => card.querySelector(".onboarding-step__bg-label")?.textContent ?? "",
		);
		for (const label of labels) {
			expect(label).not.toMatch(/\(움직이는 배경\)|\(움직임\)|\(animated/i);
			expect(label).not.toContain("새벽 도시");
			expect(label).not.toContain("작전실");
		}

		const badges = bgCards.map((card) =>
			card.querySelector(".onboarding-step__avatar-badge")?.textContent?.trim(),
		);
		expect(badges).toContain("MP4");
		expect(badges).toContain("WEBP");
		expect(badges.every((b) => b === "MP4" || b === "WEBP")).toBe(true);
	});

	it("7. renders shared PC OPFS plain-text storage warning and planned update notice on web onboarding welcome step", async () => {
		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();

		const notice = screen.getByTestId("onboarding-shared-pc-notice");
		expect(notice).toHaveTextContent(
			"공용 PC 안내: 작업 파일은 브라우저 로컬(OPFS)에 평문 저장됩니다.",
		);
		expect(notice).toHaveTextContent("[설정 > 초기화]");
		expect(notice).toHaveTextContent("계정별 공간 격리·암호화 업데이트 예정");
	});
});
