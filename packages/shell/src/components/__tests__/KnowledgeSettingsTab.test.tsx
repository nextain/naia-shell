// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => mockInvoke(...args),
}));

const mockOpen = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: (...args: unknown[]) => mockOpen(...args),
}));

vi.mock("../../lib/adk-store", () => ({ getAdkPath: () => "/adk" }));

import { KnowledgeSettingsTab } from "../KnowledgeSettingsTab";
import { createMemoryWebFs, setWebFsForTests } from "../../lib/web-runtime/web-fs";
import {
	WEB_KB_UPDATED_EVENT,
	handleWebKnowledgeCommand,
} from "../../lib/web-runtime/web-kb-bridge";

function defaultInvoke(empty = true) {
	return async (cmd: string) => {
		if (cmd === "read_naia_knowledge_config")
			return empty
				? ""
				: JSON.stringify({
						version: 1,
						scope: "default",
						sources: [{ path: "/docs/gov" }],
					});
		if (cmd === "read_naia_knowledge_kb") return "";
		return undefined;
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mockInvoke.mockImplementation(defaultInvoke(true));
});
afterEach(() => cleanup());

describe("KnowledgeSettingsTab (FR-KB-OS.5~8 — 설정 지식 탭 관리)", () => {
	it("초기: 빈 config → 스코프 default·소스 없음 안내·컴파일 비활성", async () => {
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-scope").textContent).toBe("default"),
		);
		expect(screen.queryByTestId("knowledge-source-list")).toBeNull();
		expect(
			(screen.getByTestId("knowledge-compile") as HTMLButtonElement).disabled,
		).toBe(true);
	});

	it("폴더 추가 → 목록 표시 + write_naia_knowledge_config 호출", async () => {
		mockOpen.mockResolvedValue("/docs/gov");
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-scope").textContent).toBe("default"),
		);

		fireEvent.click(screen.getByTestId("knowledge-add-folder"));

		await waitFor(() => {
			const list = screen.getByTestId("knowledge-source-list");
			expect(list.querySelector('[data-path="/docs/gov"]')).toBeTruthy();
		});
		expect(mockInvoke).toHaveBeenCalledWith(
			"write_naia_knowledge_config",
			expect.objectContaining({
				adkPath: "/adk",
				json: expect.stringContaining("/docs/gov"),
			}),
		);
		// 소스 생기면 컴파일 활성
		expect(
			(screen.getByTestId("knowledge-compile") as HTMLButtonElement).disabled,
		).toBe(false);
	});

	it("취소(다이얼로그 null) → 변경 없음", async () => {
		mockOpen.mockResolvedValue(null);
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-scope").textContent).toBe("default"),
		);
		fireEvent.click(screen.getByTestId("knowledge-add-folder"));
		await Promise.resolve();
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"write_naia_knowledge_config",
			expect.anything(),
		);
	});

	it("기존 소스 로드 → 제거 시 목록에서 사라지고 write 호출", async () => {
		mockInvoke.mockImplementation(defaultInvoke(false));
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(
				screen
					.getByTestId("knowledge-source-list")
					.querySelector('[data-path="/docs/gov"]'),
			).toBeTruthy(),
		);
		fireEvent.click(screen.getByTestId("knowledge-source-remove"));
		await waitFor(() =>
			expect(screen.queryByTestId("knowledge-source-list")).toBeNull(),
		);
		expect(mockInvoke).toHaveBeenCalledWith(
			"write_naia_knowledge_config",
			expect.anything(),
		);
	});

	it("컴파일 성공 → compile_knowledge 호출 후 상태(통계) 재조회", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_knowledge_config")
				return JSON.stringify({
					version: 1,
					scope: "default",
					sources: [{ path: "/docs/gov" }],
				});
			if (cmd === "read_naia_knowledge_kb")
				return JSON.stringify({
					version: 1,
					kb: {
						cards: [{ id: "c1", status: "accepted" }],
						entities: [{ id: "e1" }],
						relations: [],
					},
				});
			if (cmd === "compile_knowledge") return undefined;
			return undefined;
		});
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(
				screen
					.getByTestId("knowledge-source-list")
					.querySelector('[data-path="/docs/gov"]'),
			).toBeTruthy(),
		);
		fireEvent.click(screen.getByTestId("knowledge-compile"));
		await waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith("compile_knowledge", {
				adkPath: "/adk",
			}),
		);
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-status").textContent).toContain("1"),
		);
		expect(screen.getByTestId("knowledge-status").getAttribute("data-serve-ready")).toBe("1");
		expect(screen.getByTestId("knowledge-status").getAttribute("data-accepted")).toBe("1");
	});

	it("draft-only 컴파일 산출 → 검색 가능 수와 검증 수를 구분한다", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_knowledge_config")
				return JSON.stringify({
					version: 1,
					scope: "default",
					sources: [{ path: "/docs/gov" }],
				});
			if (cmd === "read_naia_knowledge_kb")
				return JSON.stringify({
					version: 1,
					kb: {
						cards: [
							{ id: "c1", status: "draft" },
							{ id: "c2", status: "draft" },
						],
						entities: [{ id: "e1" }],
						relations: [],
					},
				});
			return undefined;
		});
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-status").getAttribute("data-serve-ready")).toBe("2"),
		);
		const status = screen.getByTestId("knowledge-status");
		expect(status.getAttribute("data-cards")).toBe("2");
		expect(status.getAttribute("data-accepted")).toBe("0");
		expect(status.textContent).not.toBe("");
	});

	it("컴파일 미배선(커맨드 없음) → 정직한 unavailable 표기(UI 무붕괴)", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_knowledge_config")
				return JSON.stringify({
					version: 1,
					scope: "default",
					sources: [{ path: "/docs/gov" }],
				});
			if (cmd === "read_naia_knowledge_kb") return "";
			if (cmd === "compile_knowledge")
				throw new Error("Command compile_knowledge not found");
			return undefined;
		});
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(
				screen
					.getByTestId("knowledge-source-list")
					.querySelector('[data-path="/docs/gov"]'),
			).toBeTruthy(),
		);
		fireEvent.click(screen.getByTestId("knowledge-compile"));
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-compile-error")).toBeTruthy(),
		);
	});

	// ── K4: 컴파일된 kb(엔티티 있음) → '그래프 보기' 버튼 → 오버레이(평소엔 부하 0) ──
	it("컴파일된 kb(엔티티 있음) → '그래프 보기' 버튼 + 클릭 시 오버레이 열림", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_knowledge_config")
				return JSON.stringify({
					version: 1,
					scope: "default",
					sources: [{ path: "/docs/gov" }],
				});
			if (cmd === "read_naia_knowledge_kb")
				return JSON.stringify({
					version: 1,
					kb: {
						cards: [{ id: "c1", status: "accepted" }],
						entities: [
							{ id: "e1", name: "전입신고", type: "Topic" },
							{ id: "e2", name: "신분증", type: "Concept" },
						],
						relations: [{ from: "e1", to: "e2", type: "mentions" }],
					},
				});
			return undefined;
		});
		render(<KnowledgeSettingsTab />);
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-graph-open")).toBeTruthy(),
		);
		// 평소엔 오버레이 미마운트(렌더 안 함 = 부하 0)
		expect(screen.queryByTestId("knowledge-graph-overlay")).toBeNull();
		fireEvent.click(screen.getByTestId("knowledge-graph-open"));
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-graph-overlay")).toBeTruthy(),
		);
		// 닫기 → 오버레이 unmount(복귀)
		fireEvent.click(screen.getByTestId("knowledge-graph-close"));
		await waitFor(() =>
			expect(screen.queryByTestId("knowledge-graph-overlay")).toBeNull(),
		);
	});

	it("미컴파일(kb 부재) → 그래프 버튼 없음", async () => {
		render(<KnowledgeSettingsTab />); // 기본 mock: read_naia_knowledge_kb=""
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-scope").textContent).toBe("default"),
		);
		expect(screen.queryByTestId("knowledge-graph-open")).toBeNull();
	});

	it("FR-WEB-KIOSK-R3.7 키오스크 판에서 시연 지식 원고 21개 목록과 본문을 표시하고 폴더 추가/제거 단추를 숨긴다", async () => {
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		try {
			mockInvoke.mockImplementation(defaultInvoke(false));
			render(<KnowledgeSettingsTab />);
			await waitFor(() =>
				expect(screen.getByTestId("kiosk-knowledge-browser")).toBeTruthy(),
			);
			expect(screen.queryByTestId("knowledge-add-folder")).toBeNull();
			expect(screen.queryByTestId("knowledge-source-remove")).toBeNull();
			const list = screen.getByTestId("kiosk-knowledge-manuscript-list");
			expect(list.querySelectorAll("li").length).toBe(21);
			const naiaBtn = screen.getByTestId("kiosk-knowledge-item-naia.md");
			fireEvent.click(naiaBtn);
			const viewer = screen.getByTestId("kiosk-knowledge-manuscript-body");
			expect(viewer.textContent).toContain("나이아 서비스 소개");
			expect(viewer.querySelector(".workspace-editor__preview h1")?.textContent).toBe(
				"나이아 서비스 소개",
			);
			expect(viewer.querySelector("strong")?.style.whiteSpace).toBe("nowrap");
			expect(viewer.querySelector("code")?.style.whiteSpace).toBe("nowrap");
			expect(viewer.querySelector("pre")).toBeNull();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("웹 모드: 폴더 추가/제거를 숨기고 문서 올리기·자동 색인 목록·업로드 즉시 컴파일·naia:kb-updated 동기화를 지원한다", async () => {
		vi.stubEnv("MODE", "web");
		const memFs = createMemoryWebFs();
		await memFs.writeBytes(
			"naia-adk/work/docs/existing.md",
			"# Existing Guide\nWorkspace documents are automatically indexed.",
		);
		setWebFsForTests(memFs);
		mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
			if (
				cmd === "read_naia_knowledge_config" ||
				cmd === "write_naia_knowledge_config" ||
				cmd === "read_naia_knowledge_kb" ||
				cmd === "compile_knowledge"
			) {
				return handleWebKnowledgeCommand(cmd, args, memFs);
			}
			return undefined;
		});

		try {
			render(<KnowledgeSettingsTab />);
			await waitFor(() =>
				expect(screen.getByTestId("knowledge-web-upload-button")).toBeTruthy(),
			);
			expect(screen.queryByTestId("knowledge-add-folder")).toBeNull();
			expect(screen.queryByTestId("knowledge-source-remove")).toBeNull();

			await waitFor(() =>
				expect(screen.getByTestId("knowledge-web-doc-list").textContent).toContain(
					"work/docs/existing.md",
				),
			);

			const uploadInput = screen.getByTestId(
				"knowledge-web-upload-input",
			) as HTMLInputElement;
			const newDoc = new File(
				[
					[
						"# Product FAQ",
						"NAIA Shell compiles work/docs into a searchable knowledge graph.",
						"",
						"## Support",
						"Contact support@nextain.example for assistance.",
					].join("\n"),
				],
				"product-faq.md",
				{ type: "text/markdown" },
			);
			fireEvent.change(uploadInput, { target: { files: [newDoc] } });

			await waitFor(() =>
				expect(screen.getByTestId("knowledge-web-doc-list").textContent).toContain(
					"work/docs/product-faq.md",
				),
			);
			await waitFor(() =>
				expect(
					Number(
						screen
							.getByTestId("knowledge-status")
							.getAttribute("data-cards") || "0",
					),
				).toBeGreaterThan(0),
			);

			// External mutation + naia:kb-updated event refreshes list and stats automatically
			await memFs.writeBytes(
				"naia-adk/knowledge/external.md",
				"# External Note\nAdded from workspace or chat.",
			);
			await handleWebKnowledgeCommand("compile_knowledge", {}, memFs);
			window.dispatchEvent(
				new CustomEvent(WEB_KB_UPDATED_EVENT, {
					detail: { scope: "workspace", sources: 3, cards: 3 },
				}),
			);

			await waitFor(() =>
				expect(screen.getByTestId("knowledge-web-doc-list").textContent).toContain(
					"knowledge/external.md",
				),
			);
		} finally {
			setWebFsForTests(null);
			vi.unstubAllEnvs();
		}
	});

	it("[R6-H4] MAS 모드 컴파일: knowledge_read_sources 경로에 이미 knowledge/ 또는 외부 상대경로가 있으면 중복 knowledge/를 붙이지 않는다", async () => {
		vi.stubEnv("VITE_NAIA_MAS_WEB_CORE", "1");
		const memFs = createMemoryWebFs();
		setWebFsForTests(memFs);
		const readRelPaths: string[] = [];
		mockInvoke.mockImplementation(
			async (cmd: string, args?: Record<string, unknown>) => {
				if (cmd === "read_naia_knowledge_config") {
					return JSON.stringify({
						version: 1,
						scope: "workspace",
						sources: [{ path: "/adk/docs" }],
					});
				}
				if (cmd === "read_naia_knowledge_kb") return "";
				if (cmd === "knowledge_read_sources") {
					return ["knowledge/prefixed.md", "docs/external.md", "plain.md"];
				}
				if (cmd === "adk_read_file") {
					const relPath = String(args?.relPath ?? "");
					readRelPaths.push(relPath);
					if (relPath === "knowledge/prefixed.md") {
						return "# Prefixed\nPrefixed content";
					}
					if (relPath === "docs/external.md") {
						return "# External\nExternal source content";
					}
					if (relPath === "knowledge/plain.md") {
						return "# Plain\nPlain knowledge content";
					}
					return null;
				}
				if (cmd === "write_naia_knowledge_kb") return "naia-settings/knowledge/workspace/kb.json";
				return undefined;
			},
		);

		try {
			render(<KnowledgeSettingsTab />);
			await waitFor(() =>
				expect(
					(screen.getByTestId("knowledge-compile") as HTMLButtonElement).disabled,
				).toBe(false),
			);
			fireEvent.click(screen.getByTestId("knowledge-compile"));
			await waitFor(() =>
				expect(mockInvoke).toHaveBeenCalledWith(
					"write_naia_knowledge_kb",
					expect.objectContaining({ adkPath: "/adk", scope: "workspace" }),
				),
			);
			expect(readRelPaths).toContain("knowledge/prefixed.md");
			expect(readRelPaths).toContain("docs/external.md");
			expect(readRelPaths).toContain("knowledge/plain.md");
			expect(readRelPaths).not.toContain("knowledge/knowledge/prefixed.md");
			expect(readRelPaths).not.toContain("knowledge/docs/external.md");
		} finally {
			setWebFsForTests(null);
			vi.unstubAllEnvs();
		}
	});
});
