// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const importWebSettingsAssetMock = vi.hoisted(() => vi.fn());
const readWebSettingsAssetBlobMock = vi.hoisted(() =>
	vi.fn().mockResolvedValue(new Blob(["mock"], { type: "application/octet-stream" })),
);
const secureStore = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue(null),
	set: vi.fn().mockResolvedValue(undefined),
	delete: vi.fn().mockResolvedValue(undefined),
}));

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
	listen: vi.fn(() => Promise.resolve(() => {})),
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

vi.mock("../../chat-service", () => ({
	activateNaiaLlm: vi.fn().mockResolvedValue({ available: true }),
	sendAuthUpdate: vi.fn().mockResolvedValue(undefined),
	sendAuthUpdateStrict: vi.fn().mockResolvedValue(undefined),
	reloadAgentSettings: vi.fn().mockResolvedValue(undefined),
	isNewCore: () => true,
}));

vi.mock("../../onboarding-core", () => ({
	completeOnboardingNewCore: vi.fn().mockResolvedValue(undefined),
	makeOnboardingSession: vi.fn(() => ({
		assets: vi.fn().mockResolvedValue([]),
		submit: vi.fn().mockResolvedValue({ step: "welcome" }),
		onNaiaAuthCallback: vi.fn().mockResolvedValue({ step: "provider" }),
		currentStep: () => "welcome",
		completeWith: vi.fn().mockResolvedValue(undefined),
	})),
}));

vi.mock("../web-settings-assets", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../web-settings-assets")>();
	return {
		...actual,
		isWebSettingsAssetImportSupported: () => true,
		listWebBackgroundPaths: vi.fn().mockResolvedValue([]),
		importWebSettingsAsset: importWebSettingsAssetMock,
		readWebSettingsAssetBlob: readWebSettingsAssetBlobMock,
	};
});

vi.mock("../../i18n", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../i18n")>();
	return { ...actual, getLocale: () => "ko" as const };
});

vi.mock("../../../components/VrmPreview", () => ({
	VrmPreview: ({ modelPath }: { modelPath: string }) => (
		<div data-testid="vrm-preview" data-model={modelPath} />
	),
}));

import { startAxReminderWatcher } from "../../../apps/ax-dashboard/ax-reminder-runner";
import { executeAxTool } from "../../../apps/ax-dashboard/ax-tools";
import { ChatMarkdown } from "../../../components/ChatMarkdown";
import { OnboardingWizard } from "../../../components/OnboardingWizard";
import { WebOpfsCloudBackupSection } from "../../../components/WebOpfsCloudBackupSection";
import { useAvatarStore } from "../../../stores/avatar";
import { useChatStore } from "../../../stores/chat";
import { setLocale } from "../../i18n";
import ko from "../../locales/ko";
import { setWebAssetsModeForTests } from "../web-assets";
import { createMemoryWebFs } from "../web-fs";

async function flushMicrotasks(count = 8) {
	await act(async () => {
		for (let i = 0; i < count; i++) {
			await Promise.resolve();
		}
	});
}

describe("Wave 4.20h: gesture tag strip, timed schedule alarm, onboarding avatar upload & settings copy/cleanup", () => {
	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		localStorage.clear();
		importWebSettingsAssetMock.mockReset();
		readWebSettingsAssetBlobMock.mockClear();
		useChatStore.setState({ messages: [] });
		useAvatarStore.setState({
			isLoaded: false,
			modelPath: "",
			backgroundVideoUrl: "",
			backgroundMediaType: "",
		});
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		setWebAssetsModeForTests(null);
	});

	it("1. strips [[gesture:...]] tags in ChatMarkdown while preserving markdown newlines and spacing", () => {
		const input = [
			"[[gesture:greeting]] 안녕하세요! [[GESTURE : wave]] 반갑습니다.",
			"",
			"- 첫째 항목 [[gesture:nod]] 완료",
			"  - 중첩 항목 [[gesture:smile]] 유지",
		].join("\n");

		const { container } = render(<ChatMarkdown>{input}</ChatMarkdown>);
		const text = container.textContent ?? "";
		expect(text).not.toMatch(/\[\[\s*gesture/i);
		expect(text).toContain("안녕하세요! 반갑습니다.");
		expect(text).not.toContain("안녕하세요!  반갑습니다.");
		expect(container.querySelectorAll("li").length).toBeGreaterThanOrEqual(2);
		expect(text).toContain("첫째 항목 완료");
		expect(text).toContain("중첩 항목 유지");
	});

	it("2a. defaults reminderMinutesBefore to 0 for timed skill_ax_schedule_upsert when omitted", async () => {
		const fs = createMemoryWebFs();
		const now = () => new Date("2026-12-01T09:00:00+09:00");

		const timedRes = await executeAxTool(
			"skill_ax_schedule_upsert",
			{
				title: "오전 스탠드업",
				start: "2026-12-01T10:00",
			},
			{ fs, clock: now },
		);
		expect(timedRes.isError).toBeFalsy();
		const timedParsed = JSON.parse(timedRes.output) as {
			ok: boolean;
			item: { reminderMinutesBefore?: number };
		};
		expect(timedParsed.item.reminderMinutesBefore).toBe(0);

		const dateOnlyRes = await executeAxTool(
			"skill_ax_schedule_upsert",
			{
				title: "종일 일정",
				start: "2026-12-02",
			},
			{ fs, clock: now },
		);
		const dateOnlyParsed = JSON.parse(dateOnlyRes.output) as {
			item: { reminderMinutesBefore?: number };
		};
		expect(dateOnlyParsed.item.reminderMinutesBefore).toBeUndefined();

		const explicitRes = await executeAxTool(
			"skill_ax_schedule_upsert",
			{
				title: "사전 알림 일정",
				start: "2026-12-01T11:00",
				reminderMinutesBefore: 15,
			},
			{ fs, clock: now },
		);
		const explicitParsed = JSON.parse(explicitRes.output) as {
			item: { reminderMinutesBefore?: number };
		};
		expect(explicitParsed.item.reminderMinutesBefore).toBe(15);
	});

	it("2b. polls AX reminders every 10_000ms by default in startAxReminderWatcher", async () => {
		vi.useFakeTimers();
		const fs = createMemoryWebFs();
		let currentMs = new Date("2026-12-01T09:59:55+09:00").getTime();

		await executeAxTool(
			"skill_ax_schedule_upsert",
			{
				title: "10초 체크 테스트",
				start: "2026-12-01T10:00",
				reminderMinutesBefore: 0,
			},
			{ fs, clock: () => new Date(currentMs) },
		);

		const onAlerts = vi.fn();
		const watcher = startAxReminderWatcher({
			fs,
			now: () => new Date(currentMs),
			onAlerts,
			enableBrowserNotification: false,
		});

		try {
			await flushMicrotasks(6);
			expect(onAlerts).not.toHaveBeenCalled();

			// Advance clock past 10:00 and advance timers by 10_000ms (default poll interval)
			currentMs = new Date("2026-12-01T10:00:05+09:00").getTime();
			await act(async () => {
				vi.advanceTimersByTime(10_000);
			});
			await flushMicrotasks(6);

			expect(onAlerts).toHaveBeenCalledTimes(1);
			expect(onAlerts.mock.calls[0]?.[0]?.[0]?.item.title).toBe("10초 체크 테스트");
		} finally {
			watcher.stop();
		}
	});

	it("3. allows uploading custom .vrm and .nva avatars during OnboardingWizard character step", async () => {
		vi.useFakeTimers();
		importWebSettingsAssetMock
			.mockResolvedValueOnce("opfs://naia-adk/naia-settings/vrm-files/my-avatar.vrm")
			.mockResolvedValueOnce("opfs://naia-adk/naia-settings/nva-files/my-video.nva");

		render(<OnboardingWizard onComplete={vi.fn()} />);
		await flushMicrotasks();

		// Advance welcome -> agentName -> userName -> speechStyle -> character
		for (let i = 0; i < 4; i++) {
			fireEvent.click(screen.getByTestId("onboarding-next"));
			act(() => {
				vi.advanceTimersByTime(350);
			});
			await flushMicrotasks(4);
		}

		const uploadBtn = screen.getByTestId("onboarding-avatar-upload");
		expect(uploadBtn).toBeTruthy();

		const fileInput = screen.getByTestId(
			"onboarding-avatar-file-input",
		) as HTMLInputElement;
		expect(fileInput.accept).toContain(".vrm");
		expect(fileInput.accept).toContain(".nva");

		const vrmFile = new File(["vrm-bytes"], "my-avatar.vrm", {
			type: "application/octet-stream",
		});
		fireEvent.change(fileInput, { target: { files: [vrmFile] } });
		await flushMicrotasks();

		expect(importWebSettingsAssetMock).toHaveBeenCalledWith("vrm-files", vrmFile);
		expect(useAvatarStore.getState().modelPath).toBe(
			"opfs://naia-adk/naia-settings/vrm-files/my-avatar.vrm",
		);

		const nvaFile = new File(["nva-bytes"], "my-video.nva", {
			type: "application/octet-stream",
		});
		fireEvent.change(fileInput, { target: { files: [nvaFile] } });
		await flushMicrotasks();

		expect(importWebSettingsAssetMock).toHaveBeenCalledWith("nva-files", nvaFile);
	});

	it("4. updates cloud backup copy, coupon hint, OSS credits (no Herdr), and consolidates Data/Backup in General tab", () => {
		// 4a. WebOpfsCloudBackupSection plain Korean copy (no Zero-Knowledge jargon)
		const { container } = render(
			<WebOpfsCloudBackupSection
				authenticated={true}
				loadMeta={vi.fn().mockResolvedValue({
					exists: false,
					size_bytes: 0,
					sha256: null,
					updated_at: null,
					est_monthly_credits: 0,
					est_daily_credits: 0,
					est_restore_credits: 0,
					grace_expires_at: null,
				})}
			/>,
		);
		expect(container.textContent).not.toContain("Zero-Knowledge");
		expect(container.textContent).toContain(
			"비밀번호로 내 기기에서 직접 잠가서 저장합니다. 서버에도 비밀번호가 남지 않으므로 잊어버리면 복구할 수 없습니다.",
		);

		// 4b. Coupon hint/placeholder without 슬러그:키워드 jargon
		expect(ko["settings.couponHint"]).toBe(
			"쿠폰 코드를 입력해 크레딧을 충전하세요.",
		);
		expect(ko["settings.couponHint"]).not.toContain("슬러그");
		expect(ko["settings.couponPlaceholder"]).not.toContain("슬러그");

		// 4c. SettingsTab OSS licenses: Herdr removed, real package.json deps listed
		const settingsSrc = readFileSync(
			resolve(__dirname, "../../../components/SettingsTab.tsx"),
			"utf8",
		);
		expect(settingsSrc).not.toContain("Herdr");
		expect(settingsSrc).toContain("Three.js");
		expect(settingsSrc).toContain("@pixiv/three-vrm");
		expect(settingsSrc).toContain("Zustand");
		expect(settingsSrc).toContain("Mermaid");
		expect(settingsSrc).toContain("fflate");

		// 4d. Consolidated Data & Backup section under General tab (memory-transfer-export + WebOpfsCloudBackupSection)
		expect(settingsSrc).toContain('data-testid="settings-data-backup-section"');
		const dataBackupIdx = settingsSrc.indexOf(
			'data-testid="settings-data-backup-section"',
		);
		const transferIdx = settingsSrc.indexOf(
			'data-testid="memory-transfer-export"',
		);
		const cloudBackupIdx = settingsSrc.indexOf("<WebOpfsCloudBackupSection");
		expect(dataBackupIdx).toBeGreaterThan(-1);
		expect(transferIdx).toBeGreaterThan(dataBackupIdx);
		expect(cloudBackupIdx).toBeGreaterThan(dataBackupIdx);
	});
});
