// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
} from "../../lib/web-runtime/web-auth";
import {
	createMemoryWebFs,
	setWebFsForTests,
} from "../../lib/web-runtime/web-fs";
import { SettingsTab } from "../SettingsTab";
import { WebLogoutBackupModal } from "../WebLogoutBackupModal";
import { WebWorkspaceZipBackupSection } from "../WebWorkspaceZipBackupSection";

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

function gotoSettingsTab(tab: "profile" | "general" | "storage") {
	const btn = document.querySelector<HTMLButtonElement>(
		`[data-settings-tab="${tab}"]`,
	);
	expect(btn).not.toBeNull();
	fireEvent.click(btn as HTMLButtonElement);
}

describe("WebWorkspaceZipBackup UI & Logout Modal", () => {
	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		cleanup();
		localStorage.clear();
		vi.restoreAllMocks();
	});

	describe("WebWorkspaceZipBackupSection", () => {
		it("exports OPFS workspace to ZIP and triggers download with status count", async () => {
			const blob = new Blob([new Uint8Array([80, 75, 5, 6])], {
				type: "application/zip",
			});
			const onExport = vi.fn().mockResolvedValue({
				blob,
				filename: "naia-workspace-backup-20261202-120000.zip",
				fileCount: 3,
				totalBytes: 128,
			});
			const onDownload = vi.fn();

			render(
				<WebWorkspaceZipBackupSection
					onExport={onExport}
					onDownload={onDownload}
				/>,
			);

			fireEvent.click(screen.getByTestId("web-zip-backup-export"));
			await waitFor(() => {
				expect(onExport).toHaveBeenCalledTimes(1);
				expect(onDownload).toHaveBeenCalledWith(
					blob,
					"naia-workspace-backup-20261202-120000.zip",
				);
			});
			expect(
				screen.getByTestId("web-zip-backup-status").textContent,
			).toContain("3");
		});

		it("shows empty notice when no user OPFS files exist to export", async () => {
			const onExport = vi.fn().mockResolvedValue({
				blob: new Blob([]),
				filename: "naia-workspace-backup-20261202-120000.zip",
				fileCount: 0,
				totalBytes: 0,
			});
			const onDownload = vi.fn();

			render(
				<WebWorkspaceZipBackupSection
					onExport={onExport}
					onDownload={onDownload}
				/>,
			);

			fireEvent.click(screen.getByTestId("web-zip-backup-export"));
			await waitFor(() => {
				expect(onExport).toHaveBeenCalledTimes(1);
			});
			expect(onDownload).not.toHaveBeenCalled();
			expect(
				screen.getByTestId("web-zip-backup-status").textContent,
			).toContain("백업할");
		});

		it("imports selected ZIP file and displays restored file count", async () => {
			const zipBytes = zipSync({ "work/restored.md": strToU8("# Restored") });
			const onImport = vi
				.fn()
				.mockResolvedValue({ restoredCount: 2, skippedCount: 0 });

			render(<WebWorkspaceZipBackupSection onImport={onImport} />);

			const input = screen.getByTestId(
				"web-zip-backup-import-input",
			) as HTMLInputElement;
			const file = new File([zipBytes], "backup.zip", {
				type: "application/zip",
			});
			fireEvent.change(input, { target: { files: [file] } });

			await waitFor(() => {
				expect(onImport).toHaveBeenCalledTimes(1);
			});
			expect(
				screen.getByTestId("web-zip-backup-status").textContent,
			).toContain("2");
		});
	});

	describe("WebLogoutBackupModal", () => {
		it("downloads ZIP, then clears OPFS, then completes logout on 'ZIP 저장 후 로그아웃'", async () => {
			const order: string[] = [];
			const blob = new Blob([new Uint8Array([1, 2, 3])], {
				type: "application/zip",
			});
			const exportZip = vi.fn().mockImplementation(async () => {
				order.push("export");
				return {
					blob,
					filename: "naia-workspace-backup-20261202-120000.zip",
					fileCount: 2,
					totalBytes: 64,
				};
			});
			const downloadZip = vi.fn().mockImplementation(() => {
				order.push("download");
			});
			const clearWorkspace = vi.fn().mockImplementation(async () => {
				order.push("clear");
			});
			const onCompleteLogout = vi.fn().mockImplementation(async () => {
				order.push("logout");
			});
			const onClose = vi.fn();

			render(
				<WebLogoutBackupModal
					open={true}
					onClose={onClose}
					onCompleteLogout={onCompleteLogout}
					exportZip={exportZip}
					downloadZip={downloadZip}
					clearWorkspace={clearWorkspace}
				/>,
			);

			expect(screen.getByTestId("web-logout-backup-modal")).toBeTruthy();
			fireEvent.click(screen.getByTestId("web-logout-backup-and-clear"));

			await waitFor(() => {
				expect(onCompleteLogout).toHaveBeenCalledTimes(1);
			});
			expect(order).toEqual(["export", "download", "clear", "logout"]);
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("fail-closed: aborts without clearing OPFS or logging out when ZIP export throws", async () => {
			const exportZip = vi
				.fn()
				.mockRejectedValue(new Error("disk_quota_exceeded"));
			const downloadZip = vi.fn();
			const clearWorkspace = vi.fn();
			const onCompleteLogout = vi.fn();
			const onClose = vi.fn();

			render(
				<WebLogoutBackupModal
					open={true}
					onClose={onClose}
					onCompleteLogout={onCompleteLogout}
					exportZip={exportZip}
					downloadZip={downloadZip}
					clearWorkspace={clearWorkspace}
				/>,
			);

			fireEvent.click(screen.getByTestId("web-logout-backup-and-clear"));

			await waitFor(() => {
				expect(
					screen.getByTestId("web-logout-backup-error").textContent,
				).toContain("disk_quota_exceeded");
			});
			expect(downloadZip).not.toHaveBeenCalled();
			expect(clearWorkspace).not.toHaveBeenCalled();
			expect(onCompleteLogout).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
		});

		it("clears OPFS and logs out without downloading on '저장 없이 삭제 후 로그아웃'", async () => {
			const order: string[] = [];
			const exportZip = vi.fn();
			const downloadZip = vi.fn();
			const clearWorkspace = vi.fn().mockImplementation(async () => {
				order.push("clear");
			});
			const onCompleteLogout = vi.fn().mockImplementation(async () => {
				order.push("logout");
			});
			const onClose = vi.fn();

			render(
				<WebLogoutBackupModal
					open={true}
					onClose={onClose}
					onCompleteLogout={onCompleteLogout}
					exportZip={exportZip}
					downloadZip={downloadZip}
					clearWorkspace={clearWorkspace}
				/>,
			);

			fireEvent.click(screen.getByTestId("web-logout-clear-only"));

			await waitFor(() => {
				expect(onCompleteLogout).toHaveBeenCalledTimes(1);
			});
			expect(exportZip).not.toHaveBeenCalled();
			expect(downloadZip).not.toHaveBeenCalled();
			expect(order).toEqual(["clear", "logout"]);
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("closes without deleting or logging out on '취소'", () => {
			const clearWorkspace = vi.fn();
			const onCompleteLogout = vi.fn();
			const onClose = vi.fn();

			render(
				<WebLogoutBackupModal
					open={true}
					onClose={onClose}
					onCompleteLogout={onCompleteLogout}
					clearWorkspace={clearWorkspace}
				/>,
			);

			fireEvent.click(screen.getByTestId("web-logout-cancel"));
			expect(onClose).toHaveBeenCalledTimes(1);
			expect(clearWorkspace).not.toHaveBeenCalled();
			expect(onCompleteLogout).not.toHaveBeenCalled();
		});
	});

	describe("SettingsTab integration", () => {
		it("renders local ZIP backup buttons in Storage in Web mode and hides them in Desktop mode", () => {
			setWebAssetsModeForTests(true);
			const { unmount } = render(<SettingsTab />);
			gotoSettingsTab("storage");
			expect(screen.getByTestId("web-zip-backup-export")).toBeTruthy();
			expect(screen.getByTestId("web-zip-backup-import-btn")).toBeTruthy();
			expect(screen.getByTestId("web-zip-backup-import-input")).toBeTruthy();
			unmount();

			setWebAssetsModeForTests(false);
			render(<SettingsTab />);
			gotoSettingsTab("general");
			expect(screen.queryByTestId("web-zip-backup-export")).toBeNull();
			expect(screen.queryByTestId("web-zip-backup-import-btn")).toBeNull();
		});

		it("opens web-logout-backup-modal when logging out in Web mode with user OPFS files, and skips modal when OPFS has no user files", async () => {
			setWebAssetsModeForTests(true);
			localStorage.setItem("naia-adk-path", "opfs://naia-adk");
			localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-web-test-key");
			localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user@test.local");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					provider: "nextain",
					model: "deepseek-v4-flash",
					naiaKey: "gw-web-test-key",
					naiaUserId: "user@test.local",
				}),
			);

			// Case 1: OPFS has user files -> modal opens
			const fsWithFiles = createMemoryWebFs();
			await fsWithFiles.writeBytes("naia-adk/work/my-doc.md", "# Important");
			setWebFsForTests(fsWithFiles);

			const { unmount } = render(<SettingsTab />);
			gotoSettingsTab("profile");
			const logoutBtn = await screen.findByRole("button", { name: "로그아웃" });
			fireEvent.click(logoutBtn);

			await waitFor(() => {
				expect(screen.getByTestId("web-logout-backup-modal")).toBeTruthy();
			});

			// Cancel closes modal and keeps file
			fireEvent.click(screen.getByTestId("web-logout-cancel"));
			expect(screen.queryByTestId("web-logout-backup-modal")).toBeNull();
			expect(await fsWithFiles.exists("naia-adk/work/my-doc.md")).toBe(true);
			unmount();

			// Case 2: OPFS has NO user files -> skips modal, shows standard confirm
			const emptyFs = createMemoryWebFs();
			setWebFsForTests(emptyFs);
			render(<SettingsTab />);
			gotoSettingsTab("profile");
			const logoutBtn2 = await screen.findByRole("button", {
				name: "로그아웃",
			});
			fireEvent.click(logoutBtn2);

			await waitFor(() => {
				expect(
					document.querySelector(".reset-confirm-app .settings-reset-btn"),
				).not.toBeNull();
			});
			expect(screen.queryByTestId("web-logout-backup-modal")).toBeNull();
		});
	});
});
