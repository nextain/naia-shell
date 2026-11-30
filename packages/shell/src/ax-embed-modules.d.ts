// Ambient types for the single-source embed (resolved from NAIA_WEB_ADK_REPO by vite.config.ts).
declare module "virtual:ax-embed-css" {
	const css: string;
	export default css;
}

declare module "@naia-adk/dashboard/embed" {
	import type { ComponentType, ReactNode } from "react";
	import type { DocNoteItem } from "./apps/ax-dashboard/docs/kinds";
	import type { DocTreeNode } from "./apps/ax-dashboard/docs/markdown";
	import type { LedgerCardItem } from "./apps/ax-dashboard/work/work-ledger-view";

	export type EmbedTabId = "docs" | "work" | "schedule" | "decisions";
	export const EMBED_TABS: readonly EmbedTabId[];
	export interface EmbedScheduleItem {
		id: string;
		title: string;
		start: string;
		end: string;
		allDay: boolean;
		memo: string;
		repeat?: "none" | "daily" | "weekly" | "monthly";
		weekdays?: number[];
		beforeMinutes?: number;
		docPath?: string;
	}
	export interface EmbedDecisionEntry {
		id: string;
		code: string;
		toolName: string;
		target: string;
		payloadHash: string;
		verdict: string;
		decidedAt: string;
	}
	export interface EmbedLedger {
		items: LedgerCardItem[];
		summary: {
			total: number;
			todoCount: number;
			open: number;
			waiting_human: number;
			escalated_human: number;
			done: number;
			dropped: number;
			overdue: number;
			processing?: number;
		};
		maxSubagents?: number | null;
	}
	export interface AxDashboardAdapter {
		docs: {
			listTree(): Promise<DocTreeNode[]>;
			readDoc(path: string): Promise<string>;
			writeDoc?(path: string, content: string): Promise<void>;
			listNotes?(path: string): Promise<DocNoteItem[]>;
			addNote?(path: string, note: string): Promise<void>;
			toggleNoteDone?(path: string, noteId: string): Promise<void>;
			onUploadFile?(files: FileList | File[]): Promise<void> | void;
			onDownloadDoc?(path: string): Promise<void> | void;
		};
		work: { loadLedger(): Promise<EmbedLedger> };
		schedule: {
			loadSchedule(): Promise<EmbedScheduleItem[]>;
			saveScheduleItem?(item: EmbedScheduleItem): Promise<void>;
			deleteScheduleItem?(id: string): Promise<void>;
		};
		decisions: {
			loadDecisions(): Promise<EmbedDecisionEntry[]>;
			recordDecision?(entry: EmbedDecisionEntry): Promise<void>;
		};
		onPromptAgent?(prompt: { text: string; docPath?: string; section?: string }): void;
		onOpenHtmlPreview?(target: { path: string; url?: string; content?: string }): void;
		onActiveDocChange?(info: { tab: EmbedTabId; docPath: string | null }): void;
		renderDocExtra?(docPath: string): ReactNode;
	}
	export interface AxDashboardEmbedProps {
		adapter: AxDashboardAdapter;
		locale?: "ko" | "en";
		initialTab?: EmbedTabId;
		className?: string;
	}
	export const AxDashboardEmbed: ComponentType<AxDashboardEmbedProps>;
}
