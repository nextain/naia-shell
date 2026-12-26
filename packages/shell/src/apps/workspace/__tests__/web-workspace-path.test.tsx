// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppCenterProps } from "../../../lib/app-registry";
import { setLocale, t } from "../../../lib/i18n";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../../lib/web-runtime/web-adk-status";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { WEB_BGM_MUSIC_CHANGED_EVENT } from "../../../lib/web-runtime/web-bgm-music";
import {
	getWebWorkspaceFile,
	importWebWorkspaceFile,
	openWebWorkspaceImportRoot,
} from "../../../lib/web-runtime/web-workspace-files";
import {
	createMemoryWebFs,
	setWebFsForTests,
} from "../../../lib/web-runtime/web-fs";
import WebWorkspace, {
	isVisibleWebWorkspaceEntry,
	sortWebWorkspaceEntries,
} from "../WebWorkspace";
import { DeferredHerdrWorkspaceCenterArea } from "../index";

describe("web workspace path", () => {
	afterEach(() => {
		cleanup();
		localStorage.removeItem("naia-adk-path");
		setWebAssetsModeForTests(null);
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		resetWebAdkStatusForTests();
		setWebFsForTests(null);
	});

	async function installImportStorage(files: Record<string, string>) {
		let failWrite: Error | null = null;
		const memory = createMemoryWebFs();
		const wrapped = {
			...memory,
			async writeBytes(path: string, data: string | Uint8Array): Promise<void> {
				if (failWrite) throw failWrite;
				return memory.writeBytes(path, data);
			},
		};
		setWebFsForTests(wrapped);
		// The explorer readiness probe only needs storage to exist; all
		// file I/O goes through the memory WebFs above.
		vi.stubGlobal("navigator", {
			storage: { getDirectory: async () => ({}) },
		});
		for (const [path, text] of Object.entries(files)) {
			await memory.writeBytes(`naia-adk/work/${path}`, text);
		}
		setWebAdkStatus({ phase: "ready" });
		return {
			failWrite: () => { failWrite = new DOMException("Storage full", "QuotaExceededError"); },
			allowWrite: () => { failWrite = null; },
			snapshot: () => memory.snapshot(),
		};
	}

	it("auto-selects work/ as the default import root, uses 업로드/Upload label, removes standalone choose-folder/write-note buttons, and preserves a same-name file", async () => {
		await setLocale("ko");
		const incoming = new File(["new"], "회의.txt");
		await installImportStorage({ "회의.txt": "original" });
		const { container } = render(<WebWorkspace />);

		expect(screen.queryByRole("button", { name: "작업 폴더 선택" })).toBeNull();
		expect(screen.queryByRole("button", { name: "다음 단계 쓰기" })).toBeNull();
		expect(
			await screen.findByTestId("web-workspace-import-destination"),
		).toHaveTextContent("저장 위치 work");
		const upload = screen.getByRole("button", { name: "업로드" });
		await waitFor(() => expect(upload).toBeEnabled());
		fireEvent.click(upload);
		fireEvent.change(container.querySelector('input[type="file"]')!, {
			target: { files: [incoming] },
		});
		expect(await screen.findByRole("button", { name: /회의 \(2\)\.txt/ })).toBeVisible();
		expect(await (await getWebWorkspaceFile("opfs://naia-adk/work/회의.txt")).text()).toBe("original");
		expect(await (await getWebWorkspaceFile("opfs://naia-adk/work/회의 (2).txt")).text()).toBe("new");

		await setLocale("en");
		expect(t("webExplorer.importFile")).toBe("Upload");
	});

	it("uses work/ as default import root while keeping projects/ compatibility", async () => {
		const { isWebWorkspaceImportDirectory, WEB_WORKSPACE_IMPORT_ROOT } =
			await import("../../../lib/web-runtime/web-workspace-files");
		expect(WEB_WORKSPACE_IMPORT_ROOT).toBe("opfs://naia-adk/work");
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/work")).toBe(true);
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/work/docs")).toBe(true);
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/projects")).toBe(true);
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/projects/demo")).toBe(true);
	});

	it("keeps existing data after a failed work-folder write and blocks other destinations", async () => {
		const leftover = "12a34b56-2080-4000-8000-123456789000";
		const userFileName = `.naia-workspace-import-${leftover}`;
		const storage = await installImportStorage({
			"memo.txt": "original",
			[userFileName]: "old",
			[leftover]: "also a user file",
		});
		const before = storage.snapshot();
		const target = await openWebWorkspaceImportRoot();
		const incoming = new File(["new"], "memo.txt");
		expect(isVisibleWebWorkspaceEntry(userFileName, "opfs://naia-adk/work")).toBe(true);
		expect(await (await getWebWorkspaceFile(`opfs://naia-adk/work/${userFileName}`)).text()).toBe("old");
		await expect(
			importWebWorkspaceFile({ ...target, path: "opfs://naia-adk/naia-settings" }, incoming),
		).rejects.toMatchObject({ name: "InvalidCharacterError" });
		storage.failWrite();
		await expect(importWebWorkspaceFile(target, incoming)).rejects.toMatchObject({
			name: "QuotaExceededError",
		});
		expect(storage.snapshot()).toEqual(before);
	});

	it("R34 refreshes an open bgm-musics folder when music is added and removed", async () => {
		await setLocale("ko");
		await installImportStorage({});
		const { getWebFs } = await import("../../../lib/web-runtime/web-fs");
		render(<WebWorkspace />);
		fireEvent.click(await screen.findByText("naia-settings", { selector: "summary" }));
		fireEvent.click(await screen.findByText("bgm-musics", { selector: "summary" }));
		expect(await screen.findByText(/아직 음악이 없습니다/)).toBeVisible();

		await getWebFs().writeBytes("naia-adk/naia-settings/bgm-musics/새 노래.wav", "audio");
		act(() => { window.dispatchEvent(new Event(WEB_BGM_MUSIC_CHANGED_EVENT)); });
		expect(await screen.findByRole("button", { name: /새 노래\.wav/ })).toBeVisible();
		await getWebFs().removeFile?.("naia-adk/naia-settings/bgm-musics/새 노래.wav");
		act(() => { window.dispatchEvent(new Event(WEB_BGM_MUSIC_CHANGED_EVENT)); });
		expect(await screen.findByText(/아직 음악이 없습니다/)).toBeVisible();
	});

	it("surfaces a stale import target as a NotFoundError", async () => {
		await installImportStorage({});
		const memory = createMemoryWebFs();
		setWebFsForTests({
			...memory,
			ensureDir: async () => {
				throw new DOMException("import target gone", "NotFoundError");
			},
		});
		await expect(
			importWebWorkspaceFile({ path: "opfs://naia-adk/work" }, new File(["x"], "a.txt")),
		).rejects.toMatchObject({ name: "NotFoundError" });
	});

	it("shows the configured browser workspace path", () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		render(<DeferredHerdrWorkspaceCenterArea {...({} as AppCenterProps)} />);
		expect(screen.getByTestId("web-workspace-path")).toHaveTextContent("opfs://naia-adk");
	});

	it("does not display a stale native path as a browser workspace", () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-adk-path", "/native/stale");
		render(<DeferredHerdrWorkspaceCenterArea {...({} as AppCenterProps)} />);
		expect(screen.queryByTestId("web-workspace-path")).toBeNull();
	});

	it("FR-WEB-KIOSK-R3.5~8 removes online button, rewords offline label, filters internal ADK files, and exposes knowledge tab + resizer in kiosk mode", async () => {
		await setLocale("ko");
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");

		for (const hidden of [
			"naia-settings",
			"projects",
			"CLAUDE.md",
			"GEMINI.md",
			"README.md",
			"agents-rules-detail.json",
			"persona",
			"conversations",
			"kiosk-demo",
			".bundle",
		]) {
			expect(isVisibleWebWorkspaceEntry(hidden, "opfs://naia-adk", true)).toBe(
				false,
			);
		}
		for (const allowedRoot of [
			"AGENTS.md",
			"rules",
			"memory",
			"knowledge",
			".agents",
			".users",
			"slides",
		]) {
			expect(
				isVisibleWebWorkspaceEntry(allowedRoot, "opfs://naia-adk", true),
			).toBe(true);
		}
		expect(
			sortWebWorkspaceEntries(
				[
					{ name: "slides", kind: "directory" },
					{ name: "knowledge", kind: "directory" },
					{ name: "memory", kind: "directory" },
				],
				"opfs://naia-adk",
				true,
			).map((e) => e.name),
		).toEqual(["memory", "knowledge", "slides"]);
		expect(
			isVisibleWebWorkspaceEntry("naia.md", "opfs://naia-adk/knowledge", true),
		).toBe(true);
		await expect(
			getWebWorkspaceFile("opfs://naia-adk/.bundle/knowledge/naia.md"),
		).rejects.toThrow("web_workspace_invalid_path");

		await expect(
			getWebWorkspaceFile("opfs://naia-adk/.agents/skills/manage-discord-sessions/SKILL.md"),
		).rejects.toThrow("web_workspace_invalid_path");
		await expect(
			getWebWorkspaceFile("opfs://naia-adk/CLAUDE.md"),
		).rejects.toThrow("web_workspace_invalid_path");
		await expect(
			getWebWorkspaceFile("opfs://naia-adk/knowledge/../naia-settings/x.json"),
		).rejects.toThrow("web_workspace_invalid_path");

		render(<WebWorkspace />);
		expect(screen.queryByRole("button", { name: "업로드" })).toBeNull();
		expect(
			screen.getByTestId("web-workspace-tab-offline"),
		).toHaveTextContent("OPFS");
		expect(screen.queryByText(/온라인/)).toBeNull();

		// 지식은 knowledge 폴더 하나로만 보인다: 탐색기에 따로 둔 "지식" 탭은 없다.
		expect(screen.queryByTestId("web-workspace-tab-knowledge")).toBeNull();
		expect(screen.queryByTestId("web-workspace-knowledge-list")).toBeNull();

		// AGENTS.md (지나가 실제로 읽는 글) is open by default in the viewer when WebWorkspace mounts in kiosk mode
		expect(screen.getByTestId("web-workspace-resizer")).toBeInTheDocument();
		const viewer = screen.getByTestId("web-workspace-viewer");
		const barCode = viewer.querySelector(".web-workspace-viewer-bar code");
		expect(barCode?.textContent).toBe("AGENTS.md");
		expect(barCode?.getAttribute("title")).toBe(
			"opfs://naia-adk/AGENTS.md",
		);
	});

	it("defaults file explorer to closed on mobile portrait and allows toggling open and closed", async () => {
		await setLocale("ko");
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const origInnerWidth = window.innerWidth;
		const origInnerHeight = window.innerHeight;
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 412,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 915,
		});
		try {
			render(<WebWorkspace />);
			// Closed by default on mobile portrait when a file is open
			expect(screen.queryByTestId("web-workspace-tree")).toBeNull();
			const toggleBtn = screen.getByTestId("web-workspace-tree-toggle");
			expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

			// Open file explorer — duplicate toggle button hides while sidebar is open
			fireEvent.click(toggleBtn);
			expect(screen.getByTestId("web-workspace-tree")).toBeInTheDocument();
			expect(screen.queryByTestId("web-workspace-tree-toggle")).toBeNull();

			// Collapse via tree header button — toggle button reappears to reopen explorer
			fireEvent.click(screen.getByTestId("web-workspace-tree-collapse"));
			expect(screen.queryByTestId("web-workspace-tree")).toBeNull();
			expect(screen.getByTestId("web-workspace-tree-toggle")).toHaveAttribute(
				"aria-expanded",
				"false",
			);
		} finally {
			Object.defineProperty(window, "innerWidth", {
				configurable: true,
				value: origInnerWidth,
			});
			Object.defineProperty(window, "innerHeight", {
				configurable: true,
				value: origInnerHeight,
			});
		}
	});

	it("does not mutate layout storage keys when toggling explorer and closes explorer tree when switching to portrait orientation", async () => {
		await setLocale("ko");
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");

		localStorage.setItem("naia:layoutOrientation", "landscape");
		localStorage.setItem("naia:chatHeightRatio", "0.64");
		localStorage.setItem("naia:naiaWidth", "280");
		localStorage.setItem("naia:chatMode", "workspace");
		localStorage.setItem("naia:railCollapsed", "true");

		const { container } = render(<WebWorkspace />);
		// On desktop landscape, explorer starts open so duplicate viewer-bar toggle is not rendered
		expect(container.querySelector(".web-workspace--tree-open")).not.toBeNull();
		expect(screen.queryByTestId("web-workspace-tree-toggle")).toBeNull();

		// Collapse explorer via sidebar header button, then reopen via viewer-bar toggle
		fireEvent.click(screen.getByTestId("web-workspace-tree-collapse"));
		expect(container.querySelector(".web-workspace--tree-closed")).not.toBeNull();
		const reopenBtn = screen.getByTestId("web-workspace-tree-toggle");
		expect(reopenBtn).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(reopenBtn);
		expect(container.querySelector(".web-workspace--tree-open")).not.toBeNull();
		expect(screen.queryByTestId("web-workspace-tree-toggle")).toBeNull();

		// Switching orientation to portrait closes the explorer tree so the viewer fills 100%
		act(() => {
			window.dispatchEvent(
				new CustomEvent("naia:layout-orientation-change", {
					detail: "portrait",
				}),
			);
		});
		expect(screen.getByTestId("web-workspace-tree-toggle")).toHaveAttribute(
			"aria-expanded",
			"false",
		);
		expect(container.querySelector(".web-workspace--tree-closed")).not.toBeNull();

		// All user layout settings remain intact
		expect(localStorage.getItem("naia:layoutOrientation")).toBe("landscape");
		expect(localStorage.getItem("naia:chatHeightRatio")).toBe("0.64");
		expect(localStorage.getItem("naia:naiaWidth")).toBe("280");
		expect(localStorage.getItem("naia:chatMode")).toBe("workspace");
		expect(localStorage.getItem("naia:railCollapsed")).toBe("true");
	});

	it("R17 imports an .nva file into work/ through the path-based WebFs and shows binary preview instead of text editor", async () => {
		await setLocale("ko");
		await installImportStorage({});

		const nvaIncoming = new File(["PK\x03\x04binary-nva"], "내 아바타.nva", {
			type: "application/zip",
		});
		const { container } = render(<WebWorkspace />);
		expect(
			await screen.findByTestId("web-workspace-import-destination"),
		).toHaveTextContent("저장 위치 work");
		const upload = screen.getByRole("button", { name: "업로드" });
		await waitFor(() => expect(upload).toBeEnabled());
		fireEvent.click(upload);
		fireEvent.change(container.querySelector('input[type="file"]')!, {
			target: { files: [nvaIncoming] },
		});

		const uploadedRow = await screen.findByRole("button", {
			name: /내 아바타\.nva/,
		});
		expect(uploadedRow).toBeVisible();
		const stored = await getWebWorkspaceFile("opfs://naia-adk/work/내 아바타.nva");
		expect(stored.name).toBe("내 아바타.nva");
		expect(await stored.text()).toBe("PK\x03\x04binary-nva");

		fireEvent.click(uploadedRow);
		expect(await screen.findByText(/미리 볼 수 없습니다/)).toBeVisible();
		expect(screen.getByRole("button", { name: "내려받기" })).toBeVisible();
	});
});
