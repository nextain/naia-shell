// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WEB_WORKSPACE_OPEN_FILE_EVENT } from "../../apps/workspace/WebWorkspace";
import { setLocale, t } from "../../lib/i18n";
import {
	setWebAssetsModeForTests,
} from "../../lib/web-runtime/web-assets";
import {
	createMemoryWebFs,
	setWebFsForTests,
} from "../../lib/web-runtime/web-fs";
import { useAppStore } from "../../stores/app";
import { SettingsTab } from "../SettingsTab";
import { WebPushSettings } from "../WebPushSettings";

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

describe("Settings > General Web QA fixes", () => {
	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
		useAppStore.getState().setActiveApp(null);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		cleanup();
		localStorage.clear();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.clearAllMocks();
	});

	describe("1. Remove duplicate Web Account block from General tab", () => {
		it("does not render duplicate web-account-section in General tab while keeping OPFS storage info and Profile account", () => {
			setWebAssetsModeForTests(true);
			render(<SettingsTab />);

			// Profile tab retains NAIA account management
			gotoSettingsTab("profile");
			expect(screen.getByTestId("profile-naia-login")).toBeTruthy();

			// Storage and notifications are separate destinations in web settings.
			gotoSettingsTab("general");
			fireEvent.click(document.querySelector<HTMLButtonElement>('[data-general-page="notifications"]')!);
			expect(screen.getByTestId("web-push-settings")).toBeTruthy();
			expect(screen.queryByTestId("web-account-section")).toBeNull();
			gotoSettingsTab("storage");
			expect(
				screen.getByTestId("web-storage-persist-section"),
			).toBeTruthy();
			expect(screen.queryByTestId("web-account-section")).toBeNull();
			expect(screen.queryByText("나이아 웹 계정")).toBeNull();
		});
	});

	describe("2. Clean up Web Notifications label and permission flow", () => {
		it("removes (실험적) / (experimental) from webPush.title in ko and en locales", async () => {
			await setLocale("ko");
			expect(t("webPush.title")).toBe("웹 알림");
			expect(t("webPush.title")).not.toContain("실험적");

			await setLocale("en");
			expect(t("webPush.title")).toBe("Web notifications");
			expect(t("webPush.title").toLowerCase()).not.toContain(
				"experimental",
			);
		});

		it("calls Notification.requestPermission() when permission is default and does not show denied help until denied", async () => {
			await setLocale("ko");
			const requestPermission = vi.fn().mockResolvedValue("granted");
			vi.stubGlobal("Notification", {
				permission: "default",
				requestPermission,
			});
			vi.stubGlobal("PushManager", class {});
			vi.stubGlobal("navigator", {
				serviceWorker: {
					ready: Promise.resolve({
						pushManager: {
							getSubscription: vi.fn().mockResolvedValue(null),
							subscribe: vi.fn(),
						},
					}),
				},
			});

			render(<WebPushSettings />);
			fireEvent.click(screen.getByText("웹 알림"));
			expect(screen.queryByTestId("web-push-denied-help")).toBeNull();

			fireEvent.click(screen.getByText("알림 설정"));
			await waitFor(() => {
				expect(requestPermission).toHaveBeenCalledTimes(1);
			});
			expect(screen.queryByTestId("web-push-denied-help")).toBeNull();
		});

		it("shows clear blocked guidance (including in-app reminder note) only when permission is denied", async () => {
			await setLocale("ko");
			const requestPermission = vi.fn().mockResolvedValue("denied");
			vi.stubGlobal("Notification", {
				permission: "denied",
				requestPermission,
			});
			vi.stubGlobal("PushManager", class {});
			vi.stubGlobal("navigator", {
				serviceWorker: {
					ready: Promise.resolve({
						pushManager: {
							getSubscription: vi.fn().mockResolvedValue(null),
							subscribe: vi.fn(),
						},
					}),
				},
			});

			render(<WebPushSettings />);
			fireEvent.click(screen.getByText("웹 알림"));
			const help = screen.getByTestId("web-push-denied-help");
			expect(help.textContent).toContain("브라우저에서 알림이 차단되어 있습니다");
			expect(help.textContent).toContain("앱 내 일정 알림 배너");
		});
	});

	describe("3. Agent Logs in Web mode: open in Explorer + retention & clear", () => {
		it("opens agent logs directory in Explorer, persists retention setting, prunes old logs, and clears logs", async () => {
			await setLocale("ko");
			setWebAssetsModeForTests(true);
			const memFs = createMemoryWebFs();
			const datedLog = (daysAgo: number) => {
				const day = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
				return `naia-adk/logs/agent-${day}.log`;
			};
			const currentLog = datedLog(1), oldLog = datedLog(30);
			await memFs.writeBytes(
				currentLog,
				"[2026-11-30T00:00:00Z] [INFO] latest agent log\n",
			);
			await memFs.writeBytes(
				oldLog,
				"[2026-10-01T00:00:00Z] [INFO] old agent log\n",
			);
			setWebFsForTests(memFs);

			const openedPaths: string[] = [];
			const onOpenFile = (ev: Event) => {
				const detail = (ev as CustomEvent<{ path?: string }>).detail;
				if (detail?.path) openedPaths.push(detail.path);
			};
			window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenFile);

			try {
				render(<SettingsTab />);
				gotoSettingsTab("general");
				fireEvent.click(document.querySelector<HTMLButtonElement>('[data-general-page="logs"]')!);

				// Stats show 2 log files initially
				await waitFor(() => {
					expect(
						screen.getByTestId("web-log-stats").textContent,
					).toContain("2");
				});

				// Clicking Agent Logs open button navigates Explorer to logs path
				fireEvent.click(
					screen.getByTestId("log-viewer-open-explorer-btn"),
				);
				await waitFor(() => {
					expect(useAppStore.getState().activeApp).toBe("workspace");
					expect(openedPaths.length).toBeGreaterThan(0);
					expect(openedPaths[0]).toMatch(
						/^opfs:\/\/naia-adk\/logs\//,
					);
				});

				// Changing retention to 7d persists in localStorage and prunes the old log
				const retentionSelect = screen.getByTestId(
					"web-log-retention-select",
				) as HTMLSelectElement;
				fireEvent.change(retentionSelect, { target: { value: "7d" } });
				expect(localStorage.getItem("naia-web-log-retention")).toBe(
					"7d",
				);
				await waitFor(() => {
					expect(
						screen.getByTestId("web-log-stats").textContent,
					).toContain("1");
				});
				expect(
					await memFs.exists(oldLog),
				).toBe(false);
				expect(
					await memFs.exists(currentLog),
				).toBe(true);

				// Clicking Clear logs removes remaining logs and updates stats to 0
				fireEvent.click(screen.getByTestId("web-log-clear-btn"));
				await waitFor(() => {
					expect(
						screen.getByTestId("web-log-stats").textContent,
					).toContain("0");
				});
				expect(
					await memFs.exists(currentLog),
				).toBe(false);
			} finally {
				window.removeEventListener(
					WEB_WORKSPACE_OPEN_FILE_EVENT,
					onOpenFile,
				);
			}
		});
	});
});
