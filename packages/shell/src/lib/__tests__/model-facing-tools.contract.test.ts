import { describe, expect, it } from "vitest";
import { useAppStore } from "../../stores/app";
import { appRegistry } from "../app-registry";
import {
	MODEL_FACING_TOOL_KEEP_LIST,
	SHELL_RESERVED_TOOL_NAMES,
	filterModelFacingTools,
	isModelFacingToolAllowed,
	makeModelToolBoundary,
} from "../model-facing-tools";

const TestCenter = () => null;

describe("model-facing tool contract", () => {
	it("keeps one exact, duplicate-free model-facing list", () => {
		expect(new Set(MODEL_FACING_TOOL_KEEP_LIST).size).toBe(
			MODEL_FACING_TOOL_KEEP_LIST.length,
		);
		expect([...MODEL_FACING_TOOL_KEEP_LIST]).toEqual([
			"get_time",
			"get_weather",
			"memo_list",
			"memo_get",
			"memo_save",
			"skill_memory_recall",
			"skill_memory_save",
			"skill_memory_search",
			"skill_kb_compile",
			"skill_kb_search",
			"skill_knowledge_ask",
			"skill_knowledge_search",
			"skill_knowledge_graph",
			"skill_knowledge_scope",
			"skill_knowledge_store",
			"list_dir",
			"read_file",
			"skill_youtube_bgm",
			"skill_browser_navigate",
			"skill_browser_back",
			"skill_browser_forward",
			"skill_browser_reload",
			"skill_browser_click",
			"skill_browser_fill",
			"skill_browser_scroll",
			"skill_browser_press",
			"skill_browser_snapshot",
			"skill_browser_get_text",
			"skill_tab_screenshot",
			"skill_browser_eval",
			"skill_workspace_get_sessions",
			"skill_workspace_open_file",
			"skill_workspace_get_open_file",
			"skill_workspace_edit_open_file",
			"skill_workspace_close_file",
			"skill_workspace_set_surface",
			"skill_workspace_focus_space",
			"skill_workspace_terminal_exec",
			"skill_workspace_get_terminal_output",
			"skill_ax_schedule_list",
			"skill_ax_schedule_upsert",
			"skill_ax_schedule_complete",
			"skill_ax_schedule_delete",
			"skill_ax_doc_list",
			"skill_ax_doc_read",
			"skill_ax_doc_write",
			"skill_ax_doc_rename",
			"skill_ax_doc_delete",
			"skill_ax_doc_note_add",
			"skill_ax_hwp_read",
			"skill_ax_hwpx_fill",
			"skill_ax_xlsx_read",
			"skill_ax_xlsx_write",
			"skill_ax_pptx_read",
			"skill_ax_pptx_write",
			"skill_ax_page_publish",
			"skill_appstore_list",
			"skill_appstore_open",
			"skill_appstore_install",
			"skill_appstore_uninstall",
			"skill_open_app",
			"submit_bug_report",
			"delegate_agent",
		]);
	});

	it("keeps both registered AX Hangul document tools enabled on a chat turn", async () => {
		const { AX_DASHBOARD_DESCRIPTOR } = await import("../../apps/ax-dashboard/index");
		const tools = AX_DASHBOARD_DESCRIPTOR.tools ?? [];
		const names = ["skill_ax_hwp_read", "skill_ax_hwpx_fill"];
		expect(filterModelFacingTools(tools).map(({ name }) => name)).toEqual(
			tools.map(({ name }) => name),
		);
		const boundary = makeModelToolBoundary({ fetchTools: async () => tools });
		expect((await boundary.resolve()).disabledSkills).toEqual([]);
		expect(names.every((name) => isModelFacingToolAllowed(name))).toBe(true);
	});

	it("removes direct work tools from every assembled list", () => {
		const incoming = [
			...MODEL_FACING_TOOL_KEEP_LIST.map((name) => ({ name })),
			{ name: "shell_exec" },
			{ name: "write_file" },
			{ name: "github_list_issues" },
			{ name: "github_get_issue" },
			{ name: "obsidian_list_notes" },
			{ name: "obsidian_read_note" },
			{ name: "obsidian_search" },
			{ name: "skill_example_from_adk" },
			{ name: "notify" },
			{ name: "mcp__server__tool" },
			{ name: "skill_environment" },
			{ name: "env_browser_navigate" },
			{ name: "skill_workspace_execute" },
			{ name: "skill_workspace_write_file" },
		];

		expect(filterModelFacingTools(incoming).map((tool) => tool.name)).toEqual(
			MODEL_FACING_TOOL_KEEP_LIST,
		);
	});

	it("does not infer permission from a tool prefix", () => {
		expect(isModelFacingToolAllowed("skill_browser_navigate")).toBe(true);
		expect(isModelFacingToolAllowed("skill_browser_delete_everything")).toBe(
			false,
		);
		expect(isModelFacingToolAllowed("skill_knowledge_search")).toBe(true);
		expect(isModelFacingToolAllowed("skill_knowledge_store")).toBe(true);
		expect(isModelFacingToolAllowed("skill_knowledge_delete")).toBe(false);
		expect(isModelFacingToolAllowed("skill_knowledge_compile")).toBe(false);
		expect(isModelFacingToolAllowed("skill_memory_recall")).toBe(true);
		expect(isModelFacingToolAllowed("skill_memory_save")).toBe(true);
		expect(isModelFacingToolAllowed("memory_save")).toBe(false);
		expect(isModelFacingToolAllowed("skill_memory_delete")).toBe(false);
		expect(isModelFacingToolAllowed("delegate_agent")).toBe(true);
		expect(isModelFacingToolAllowed("skill_open_app")).toBe(true);
		expect(SHELL_RESERVED_TOOL_NAMES.has("skill_open_app")).toBe(true);
		expect(isModelFacingToolAllowed("skill_blackjack_tutor")).toBe(false);
		expect(isModelFacingToolAllowed("skill_blackjack_delete_everything")).toBe(
			false,
		);
	});

	it("allows only the active Rust-verified installed app's declared skill tools", async () => {
		const tool = {
			name: "skill_store_tarot",
			description: "Tarot",
			parameters: { type: "object" as const },
		};
		const storeBlackjackTool = {
			name: "skill_blackjack_tutor",
			description: "Blackjack tutor",
		};
		appRegistry.register({
			id: "signed-tarot-contract-test",
			name: "Tarot",
			center: TestCenter,
			source: "installed",
			storeSignatureVerified: true,
			tools: [tool, storeBlackjackTool],
		});
		try {
			useAppStore.getState().setActiveApp("signed-tarot-contract-test");
			expect(filterModelFacingTools([tool]).map(({ name }) => name)).toEqual([
				"skill_store_tarot",
			]);
			expect(isModelFacingToolAllowed(storeBlackjackTool.name)).toBe(true);
			const activeBoundary = makeModelToolBoundary({
				fetchTools: async () => [tool],
			});
			expect((await activeBoundary.resolve()).disabledSkills).toEqual([]);
			useAppStore.getState().setActiveApp(null);
			expect(filterModelFacingTools([tool])).toEqual([]);
			expect(isModelFacingToolAllowed(storeBlackjackTool.name)).toBe(false);
			const inactiveBoundary = makeModelToolBoundary({
				fetchTools: async () => [tool],
			});
			expect((await inactiveBoundary.resolve()).disabledSkills).toEqual([
				"skill_store_tarot",
			]);
			useAppStore.getState().setActiveApp("signed-tarot-contract-test");
			appRegistry.unregister("signed-tarot-contract-test");
			expect(filterModelFacingTools([tool])).toEqual([]);
			useAppStore.getState().setActiveApp("unsigned-test");
			appRegistry.register({
				id: "unsigned-test",
				name: "Unsigned",
				center: TestCenter,
				source: "installed",
				storeSignatureVerified: false,
				tools: [tool],
			});
			expect(filterModelFacingTools([tool])).toEqual([]);
		} finally {
			useAppStore.getState().setActiveApp(null);
			appRegistry.unregister("signed-tarot-contract-test");
			appRegistry.unregister("unsigned-test");
		}
	});

	it("does not let unsigned side-loads own the legacy blackjack tool", () => {
		const sideLoadedTool = {
			name: "skill_side_loaded_game",
			description: "Side loaded game tool",
		};
		const legacyBlackjackTool = {
			name: "skill_blackjack_tutor",
			description: "Blackjack tutor",
		};
		appRegistry.register({
			id: "side-loaded-contract-test",
			name: "Side loaded",
			center: TestCenter,
			source: "installed",
			storeSignatureVerified: false,
			tools: [sideLoadedTool, legacyBlackjackTool],
		});
		try {
			useAppStore.getState().setActiveApp("side-loaded-contract-test");
			expect(filterModelFacingTools([sideLoadedTool])).toEqual([]);
			expect(isModelFacingToolAllowed("skill_blackjack_tutor")).toBe(false);
		} finally {
			useAppStore.getState().setActiveApp(null);
			appRegistry.unregister("side-loaded-contract-test");
		}
		expect(isModelFacingToolAllowed("skill_blackjack_tutor")).toBe(false);
	});

	it("workspace app tools stay inside the keep list", async () => {
		const { WORKSPACE_TOOLS } = await import("../../apps/workspace/index");
		expect(filterModelFacingTools(WORKSPACE_TOOLS).map((t) => t.name)).toEqual(
			WORKSPACE_TOOLS.map((t) => t.name),
		);
		expect(
			WORKSPACE_TOOLS.every((tool) => isModelFacingToolAllowed(tool.name)),
		).toBe(true);
	});
});
