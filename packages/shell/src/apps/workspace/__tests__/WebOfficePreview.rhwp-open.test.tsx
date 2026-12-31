// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRegistry } from "../../../lib/app-registry";
import { setLocale } from "../../../lib/i18n";
import * as webWorkspaceFiles from "../../../lib/web-runtime/web-workspace-files";
import { useAppStore } from "../../../stores/app";
import {
	NAIA_WORD_APP_ID,
	RHWP_APP_ID,
	RHWP_MAX_FILE_BYTES,
	RHWP_OPEN_FILE_EVENT,
	WorkspaceOfficePreview,
	type PendingRhwpFilePayload,
} from "../WebOfficePreview";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));

describe("WorkspaceOfficePreview — [한글 뷰어(rhwp)로 열기]", () => {
	const hwpxPath = "opfs://naia-adk/work/docs/01-simple-official-memo.hwpx";
	const hwpPath = "opfs://naia-adk/work/docs/legacy-memo.hwp";
	const hwpxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]);

	beforeEach(async () => {
		await setLocale("ko");
		for (const app of appRegistry.list()) {
			appRegistry.unregister(app.id);
		}
		useAppStore.getState().setActiveApp("workspace");
		delete window.__NAIA_PENDING_RHWP_FILE__;
		vi.spyOn(webWorkspaceFiles, "getWebWorkspaceFile").mockResolvedValue(
			new File([hwpxBytes], "01-simple-official-memo.hwpx", {
				type: "application/vnd.hancom.hwpx",
			}),
		);
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		delete window.__NAIA_PENDING_RHWP_FILE__;
		for (const app of appRegistry.list()) {
			appRegistry.unregister(app.id);
		}
	});

	it("shows the rhwp button on .hwpx and .hwp files and hides it on .xlsx, .docx, and .pptx", async () => {
		const { rerender } = render(<WorkspaceOfficePreview path={hwpxPath} />);
		const hwpxBtn = await screen.findByTestId("web-office-open-in-rhwp");
		expect(hwpxBtn.textContent).toBe("한글 뷰어(rhwp)로 열기");
		expect(hwpxBtn.getAttribute("data-track-id")).toBe(
			"web.web-office-preview.web-office-open-in-rhwp",
		);

		rerender(<WorkspaceOfficePreview path={hwpPath} />);
		expect(await screen.findByTestId("web-office-open-in-rhwp")).toBeTruthy();

		for (const other of [
			"opfs://naia-adk/work/sheet.xlsx",
			"opfs://naia-adk/work/report.docx",
			"opfs://naia-adk/work/deck.pptx",
		]) {
			rerender(<WorkspaceOfficePreview path={other} />);
			expect(screen.queryByTestId("web-office-open-in-rhwp")).toBeNull();
		}
	});

	it("shows clear localized inline error when land.naia.office-rhwp is not installed", async () => {
		render(<WorkspaceOfficePreview path={hwpxPath} />);
		fireEvent.click(await screen.findByTestId("web-office-open-in-rhwp"));

		const alert = await screen.findByTestId("web-office-rhwp-error");
		expect(alert.getAttribute("role")).toBe("alert");
		expect(alert.textContent).toContain("한글 뷰어(rhwp) 앱이 설치되어 있지 않습니다");
		expect(useAppStore.getState().activeApp).toBe("workspace");
		expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
	});

	it("rejects empty files and files exceeding 25 MiB", async () => {
		appRegistry.register({
			id: RHWP_APP_ID,
			name: "나이아 오피스 (HWP)",
			source: "installed",
			htmlEntry: "/hosted-apps/land.naia.office-rhwp/index.html",
			center: () => null,
		});

		vi.spyOn(webWorkspaceFiles, "getWebWorkspaceFile").mockResolvedValueOnce(
			new File([], "empty.hwpx"),
		);
		const { rerender } = render(<WorkspaceOfficePreview path={hwpxPath} />);
		// Wait for initial effect read, then override for click
		await waitFor(() => {
			expect(webWorkspaceFiles.getWebWorkspaceFile).toHaveBeenCalled();
		});
		vi.spyOn(webWorkspaceFiles, "getWebWorkspaceFile").mockResolvedValueOnce(
			new File([], "empty.hwpx"),
		);
		fireEvent.click(await screen.findByTestId("web-office-open-in-rhwp"));
		const emptyAlert = await screen.findByTestId("web-office-rhwp-error");
		expect(emptyAlert.textContent).toContain("빈 파일");
		expect(useAppStore.getState().activeApp).toBe("workspace");
		expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();

		const oversizedBlob = {
			type: "application/vnd.hancom.hwpx",
			arrayBuffer: async () => new ArrayBuffer(RHWP_MAX_FILE_BYTES + 1),
		} as unknown as File;
		rerender(<WorkspaceOfficePreview path={hwpPath} />);
		await waitFor(() => {
			expect(screen.queryByTestId("web-office-rhwp-error")).toBeNull();
		});
		vi.spyOn(webWorkspaceFiles, "getWebWorkspaceFile").mockResolvedValueOnce(
			oversizedBlob,
		);
		fireEvent.click(await screen.findByTestId("web-office-open-in-rhwp"));
		const bigAlert = await screen.findByTestId("web-office-rhwp-error");
		expect(bigAlert.textContent).toContain("25MB");
		expect(useAppStore.getState().activeApp).toBe("workspace");
		expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
	});

	it("stores pending payload, dispatches naia:rhwp-open-file, and switches activeApp when installed", async () => {
		appRegistry.register({
			id: RHWP_APP_ID,
			name: "나이아 오피스 (HWP)",
			source: "installed",
			htmlEntry: "/hosted-apps/land.naia.office-rhwp/index.html",
			center: () => null,
		});

		const events: PendingRhwpFilePayload[] = [];
		const onOpen = (ev: Event) => {
			events.push((ev as CustomEvent<PendingRhwpFilePayload>).detail);
		};
		window.addEventListener(RHWP_OPEN_FILE_EVENT, onOpen);
		try {
			render(<WorkspaceOfficePreview path={hwpxPath} />);
			fireEvent.click(await screen.findByTestId("web-office-open-in-rhwp"));

			await waitFor(() => {
				expect(useAppStore.getState().activeApp).toBe(RHWP_APP_ID);
			});
			expect(screen.queryByTestId("web-office-rhwp-error")).toBeNull();
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeDefined();
			expect(window.__NAIA_PENDING_RHWP_FILE__?.path).toBe(hwpxPath);
			expect(window.__NAIA_PENDING_RHWP_FILE__?.name).toBe(
				"01-simple-official-memo.hwpx",
			);
			expect(window.__NAIA_PENDING_RHWP_FILE__?.mime).toBe(
				"application/vnd.hancom.hwpx",
			);
			expect(
				Array.from(window.__NAIA_PENDING_RHWP_FILE__?.bytes ?? []),
			).toEqual(Array.from(hwpxBytes));
			expect(events).toHaveLength(1);
			expect(events[0]?.name).toBe("01-simple-official-memo.hwpx");
		} finally {
			window.removeEventListener(RHWP_OPEN_FILE_EVENT, onOpen);
		}
	});
});

describe("WorkspaceOfficePreview — [나이아 워드로 열기] (land.naia.word)", () => {
	const docxPath = "opfs://naia-adk/work/docs/proposal.docx";
	const hwpxPath = "opfs://naia-adk/work/docs/01-simple-official-memo.hwpx";
	const hwpPath = "opfs://naia-adk/work/docs/legacy-memo.hwp";
	const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]);

	beforeEach(async () => {
		await setLocale("ko");
		for (const app of appRegistry.list()) {
			appRegistry.unregister(app.id);
		}
		useAppStore.getState().setActiveApp("workspace");
		delete window.__NAIA_PENDING_RHWP_FILE__;
		vi.spyOn(webWorkspaceFiles, "getWebWorkspaceFile").mockResolvedValue(
			new File([zipBytes], "proposal.docx", { type: "" }),
		);
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		delete window.__NAIA_PENDING_RHWP_FILE__;
		for (const app of appRegistry.list()) {
			appRegistry.unregister(app.id);
		}
	});

	it("opens .docx, .hwp, and .hwpx in land.naia.word when installed (preferring it over legacy rhwp)", async () => {
		appRegistry.register({
			id: RHWP_APP_ID,
			name: "나이아 오피스 (HWP)",
			source: "installed",
			htmlEntry: "/hosted-apps/land.naia.office-rhwp/index.html",
			center: () => null,
		});
		appRegistry.register({
			id: NAIA_WORD_APP_ID,
			name: "나이아 워드",
			source: "installed",
			htmlEntry: "/hosted-apps/land.naia.word/index.html",
			center: () => null,
		});

		const { rerender } = render(<WorkspaceOfficePreview path={docxPath} />);
		const wordBtn = await screen.findByTestId("web-office-open-in-word");
		expect(wordBtn.textContent).toBe("나이아 워드로 열기");
		expect(wordBtn.getAttribute("data-track-id")).toBe(
			"web.web-office-preview.web-office-open-in-word",
		);
		expect(screen.queryByTestId("web-office-open-in-rhwp")).toBeNull();

		fireEvent.click(wordBtn);
		await waitFor(() => {
			expect(useAppStore.getState().activeApp).toBe(NAIA_WORD_APP_ID);
		});
		expect(window.__NAIA_PENDING_RHWP_FILE__?.name).toBe("proposal.docx");
		expect(window.__NAIA_PENDING_RHWP_FILE__?.mime).toBe(
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		);
		expect(window.__NAIA_PENDING_RHWP_FILE__?.targetAppId).toBe(
			NAIA_WORD_APP_ID,
		);

		// Also prefers land.naia.word for .hwpx and .hwp when installed
		const readPending = () => window.__NAIA_PENDING_RHWP_FILE__;
		for (const targetPath of [hwpxPath, hwpPath]) {
			useAppStore.getState().setActiveApp("workspace");
			delete window.__NAIA_PENDING_RHWP_FILE__;
			rerender(<WorkspaceOfficePreview path={targetPath} />);
			const btn = await screen.findByTestId("web-office-open-in-word");
			fireEvent.click(btn);
			await waitFor(() => {
				expect(useAppStore.getState().activeApp).toBe(NAIA_WORD_APP_ID);
			});
			expect(readPending()?.targetAppId).toBe(NAIA_WORD_APP_ID);
		}
	});

	it("shows install prompt for .docx when land.naia.word is absent (even if legacy rhwp is installed)", async () => {
		appRegistry.register({
			id: RHWP_APP_ID,
			name: "나이아 오피스 (HWP)",
			source: "installed",
			htmlEntry: "/hosted-apps/land.naia.office-rhwp/index.html",
			center: () => null,
		});

		render(<WorkspaceOfficePreview path={docxPath} />);
		const wordBtn = await screen.findByTestId("web-office-open-in-word");
		fireEvent.click(wordBtn);

		const alert = await screen.findByTestId("web-office-rhwp-error");
		expect(alert.getAttribute("role")).toBe("alert");
		expect(alert.textContent).toContain("나이아 워드 앱이 설치되어 있지 않습니다");
		expect(useAppStore.getState().activeApp).toBe("workspace");
		expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
	});

	it("falls back to land.naia.office-rhwp for .hwp/.hwpx when land.naia.word is absent", async () => {
		appRegistry.register({
			id: RHWP_APP_ID,
			name: "나이아 오피스 (HWP)",
			source: "installed",
			htmlEntry: "/hosted-apps/land.naia.office-rhwp/index.html",
			center: () => null,
		});

		render(<WorkspaceOfficePreview path={hwpxPath} />);
		expect(screen.queryByTestId("web-office-open-in-word")).toBeNull();
		const rhwpBtn = await screen.findByTestId("web-office-open-in-rhwp");
		fireEvent.click(rhwpBtn);

		await waitFor(() => {
			expect(useAppStore.getState().activeApp).toBe(RHWP_APP_ID);
		});
		expect(window.__NAIA_PENDING_RHWP_FILE__?.targetAppId).toBe(RHWP_APP_ID);
	});
});
