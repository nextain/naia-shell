// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { WebOpfsCloudBackupSection } from "../WebOpfsCloudBackupSection";
import { SettingsTab } from "../SettingsTab";

const { mockInvoke } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
	save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openPath: vi.fn(),
	openUrl: vi.fn(),
}));

describe("WebOpfsCloudBackupSection (Phase 1 MVP UI)", () => {
	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("renders 2 primary buttons (클라우드 백업, 클라우드 복원), size/credits, grace warning, and delete button when slot exists", async () => {
		const fetchMeta = vi.fn().mockResolvedValue({
			exists: true,
			size_bytes: 524_288_000, // 500 MB
			sha256: "b".repeat(64),
			updated_at: "2026-11-30T08:00:00Z",
			quota_bytes: 5 * 1024 * 1024 * 1024,
			est_monthly_credits: 15,
			est_daily_credits: 1,
			est_restore_credits: 90,
			grace_expires_at: "2026-12-30T00:00:00Z",
		});

		render(
			<WebOpfsCloudBackupSection
				authenticated={true}
				loadMeta={fetchMeta}
				onBackup={vi.fn()}
				onRestore={vi.fn()}
				onDelete={vi.fn()}
			/>,
		);

		await waitFor(() => {
			expect(fetchMeta).toHaveBeenCalledTimes(1);
		});

		expect(screen.getByRole("button", { name: "클라우드 백업" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "클라우드 복원" })).toBeTruthy();
		expect(
			screen.getByRole("button", { name: "클라우드 백업 삭제" }),
		).toBeTruthy();

		const status = screen.getByTestId("opfs-cloud-backup-status").textContent ?? "";
		expect(status).toContain("500.0 MB");
		expect(status).toContain("15");
		expect(status).toContain("90");
		expect(status).toContain("30 C/GB·월");
		expect(status).toContain("180 C/GB");

		expect(
			screen.getByTestId("opfs-cloud-backup-grace-warning").textContent,
		).toContain("2026-12-30");
	});

	it("requires passphrase before calling backup or restore", async () => {
		const onBackup = vi.fn();
		const onRestore = vi.fn();

		render(
			<WebOpfsCloudBackupSection
				authenticated={true}
				loadMeta={vi.fn().mockResolvedValue({
					exists: false,
					size_bytes: 0,
					sha256: null,
					updated_at: null,
					quota_bytes: 5 * 1024 * 1024 * 1024,
					est_monthly_credits: 0,
					est_daily_credits: 0,
					est_restore_credits: 0,
					grace_expires_at: null,
				})}
				onBackup={onBackup}
				onRestore={onRestore}
				onDelete={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "클라우드 백업" }));
		expect(onBackup).not.toHaveBeenCalled();
		expect(screen.getByRole("alert").textContent).toContain("패스프레이즈");

		fireEvent.click(screen.getByRole("button", { name: "클라우드 복원" }));
		expect(onRestore).not.toHaveBeenCalled();

		// Enter passphrase and trigger backup
		fireEvent.change(screen.getByTestId("opfs-cloud-backup-passphrase"), {
			target: { value: "my-recovery-phrase" },
		});
		fireEvent.click(screen.getByRole("button", { name: "클라우드 백업" }));

		await waitFor(() => {
			expect(onBackup).toHaveBeenCalledWith("my-recovery-phrase");
		});
	});

	it("renders inside SettingsTab General tab in Web mode only and hides in Desktop mode", () => {
		// Web mode: visible in General tab
		setWebAssetsModeForTests(true);
		render(<SettingsTab />);
		const generalBtn = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="general"]',
		);
		expect(generalBtn).not.toBeNull();
		fireEvent.click(generalBtn as HTMLButtonElement);
		expect(screen.getByTestId("opfs-cloud-backup-section")).toBeTruthy();

		// Desktop mode: hidden
		cleanup();
		setWebAssetsModeForTests(false);
		render(<SettingsTab />);
		const desktopGeneralBtn = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="general"]',
		);
		expect(desktopGeneralBtn).not.toBeNull();
		fireEvent.click(desktopGeneralBtn as HTMLButtonElement);
		expect(screen.queryByTestId("opfs-cloud-backup-section")).toBeNull();
	});
});
