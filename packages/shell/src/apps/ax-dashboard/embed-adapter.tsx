// Thin OPFS-backed host adapter for the single-source `@naia-adk/dashboard/embed` shell.
import type {
	AxDashboardAdapter,
	EmbedDecisionEntry,
	EmbedLedger,
	EmbedScheduleItem,
} from "@naia-adk/dashboard/embed";
import type { ReactNode } from "react";
import type { NaiaContextBridge } from "../../lib/app-registry";
import type { WebFs } from "../../lib/web-runtime/web-fs";
import { emitWebEvent } from "../../lib/web-runtime/event-bus";
import { AxDocClassroomActions } from "./AxDocExtra";
import { downloadAxFile } from "./ax-download";
import {
	addDocNote,
	appendDecisionRecord,
	buildDocTreeFromEntries,
	listDecisionRecords,
	listDocNotes,
	listWorkLedgerCards,
	toggleDocNoteDone,
} from "./ax-opfs-adapter";
import {
	AX_ALLOWED_PREFIXES,
	AX_PROMPT_REQUEST_EVENT,
	type AxScheduleItem,
	deleteScheduleItem,
	listAxFiles,
	listScheduleItems,
	readAxDoc,
	uploadAxFile,
	upsertScheduleItem,
	validateAxRelativePath,
	writeAxDoc,
} from "./ax-store";
import type { DocTreeNode } from "./docs/markdown";
import type { LedgerCardItem } from "./work/work-ledger-view";

export interface OpfsEmbedAdapterDeps {
	fs?: WebFs;
	naia?: Pick<NaiaContextBridge, "pushContext">;
	/** Open an OPFS html/doc in AxVibePreviewPanel. */
	openPreviewPanel?: (path: string) => void;
	/** Open a Vivari SW HTTP bridge URL (`/preview/<port>/`). */
	openPreviewUrl?: (url: string) => void;
	renderDocExtra?: (docPath: string) => ReactNode;
	onNotice?: (message: string) => void;
}

export function summarizeLedger(items: LedgerCardItem[]): EmbedLedger["summary"] {
	const count = (status: string) => items.filter((i) => i.status === status).length;
	const open = count("open");
	const waiting = count("waiting_human");
	const escalated = count("escalated_human");
	return {
		total: items.length,
		todoCount: open + waiting + escalated,
		open,
		waiting_human: waiting,
		escalated_human: escalated,
		done: count("done"),
		dropped: count("dropped"),
		overdue: 0,
	};
}

export function findDefaultOpenDocPath(
	tree: readonly DocTreeNode[],
): string | null {
	const findByName = (
		nodes: readonly DocTreeNode[],
		targetLower: string,
	): string | null => {
		for (const node of nodes) {
			if (node.type === "file" && node.name.toLowerCase() === targetLower) {
				return node.path;
			}
		}
		for (const node of nodes) {
			if (node.type === "directory" && node.children?.length) {
				const nested = findByName(node.children, targetLower);
				if (nested) return nested;
			}
		}
		return null;
	};
	return findByName(tree, "index.md") ?? findByName(tree, "welcome.md");
}

export function formatAxDocMemoPrompt(docPath: string, note: string): string {
	const trimmed = note.trim();
	return `[문서 메모] 문서 \`${docPath}\`에 새 메모가 등록되었습니다:\n\n> ${trimmed}\n\n채팅으로 바로 피드백을 답변해 주시고, 필요하면 \`skill_ax_doc_note_add\` 도구로 이 문서에 답변 메모(author: "ai")도 남겨 주세요.`;
}

export function emitAxPromptRequest(prompt: string, autoSend = false): void {
	emitWebEvent(AX_PROMPT_REQUEST_EVENT, { prompt, autoSend });
	if (typeof window !== "undefined") {
		window.dispatchEvent(
			new CustomEvent("naia-ax-prompt-request", { detail: { prompt, autoSend } }),
		);
	}
}

const toEmbedSchedule = (i: AxScheduleItem): EmbedScheduleItem => ({
	id: i.id,
	title: i.title,
	start: i.start,
	end: i.end ?? i.start,
	allDay: Boolean(i.allDay),
	memo: i.memo ?? "",
	...(i.repeat !== undefined ? { repeat: i.repeat } : {}),
	...(i.weekdays && i.weekdays.length > 0 ? { weekdays: i.weekdays } : {}),
	...(i.reminderMinutesBefore !== undefined ? { beforeMinutes: i.reminderMinutesBefore } : {}),
	...(i.docPath ? { docPath: i.docPath } : {}),
});

const toEmbedDecision = (d: Awaited<ReturnType<typeof listDecisionRecords>>[number]): EmbedDecisionEntry => ({
	id: d.id,
	code: d.code,
	toolName: d.toolName,
	target: d.target,
	payloadHash: d.payloadHash,
	verdict: String(d.verdict),
	decidedAt: d.decidedAt,
});

export function createOpfsEmbedAdapter(deps: OpfsEmbedAdapterDeps = {}): AxDashboardAdapter {
	const { fs } = deps;
	const guarded = (path: string): string =>
		validateAxRelativePath(path, { allowedPrefixes: AX_ALLOWED_PREFIXES });
	const prompt = (text: string) => emitAxPromptRequest(text);

	return {
		docs: {
			async listTree() {
				return buildDocTreeFromEntries(await listAxFiles("docs", undefined, fs));
			},
			async readDoc(path) {
				const text = await readAxDoc(guarded(path), fs);
				if (text === null) throw new Error(`ax_doc_not_found: ${path}`);
				return text;
			},
			async writeDoc(path, content) {
				await writeAxDoc(guarded(path), content, fs);
			},
			async listNotes(path) {
				return listDocNotes(guarded(path), fs);
			},
			async addNote(path, note) {
				const safePath = guarded(path);
				await addDocNote(safePath, { text: note, author: "user" }, fs);
				deps.naia?.pushContext({
					type: "ax-dashboard",
					data: { activeTab: "docs", docPath: safePath, note: note.trim() },
				});
				emitAxPromptRequest(formatAxDocMemoPrompt(safePath, note), true);
			},
			async toggleNoteDone(path, noteId) {
				await toggleDocNoteDone(guarded(path), noteId, fs);
			},
			async onUploadFile(files) {
				for (const file of Array.from(files)) {
					const bytes = new Uint8Array(await file.arrayBuffer());
					await uploadAxFile(file.name, bytes, "docs", undefined, fs);
				}
			},
			async onDownloadDoc(path) {
				await downloadAxFile(guarded(path), fs);
			},
		},
		work: {
			async loadLedger() {
				const items = await listWorkLedgerCards(fs);
				return { items, summary: summarizeLedger(items) };
			},
		},
		schedule: {
			async loadSchedule() {
				return (await listScheduleItems({ scope: "all" }, fs)).map(toEmbedSchedule);
			},
			async saveScheduleItem(item) {
				await upsertScheduleItem(
					{
						id: item.id,
						title: item.title,
						start: item.start,
						end: item.end,
						allDay: item.allDay,
						memo: item.memo,
						repeat: item.repeat,
						weekdays: item.weekdays,
						reminderMinutesBefore: item.beforeMinutes ?? null,
						docPath: item.docPath ?? null,
					},
					fs,
				);
			},
			async deleteScheduleItem(id) {
				await deleteScheduleItem(id, fs);
			},
		},
		decisions: {
			async loadDecisions() {
				return (await listDecisionRecords(fs)).map(toEmbedDecision);
			},
			async recordDecision(entry) {
				await appendDecisionRecord(entry, fs);
			},
		},
		onPromptAgent({ text, docPath, section }) {
			deps.naia?.pushContext({
				type: "ax-dashboard",
				data: {
					activeTab: "docs",
					...(docPath ? { activeDocPath: docPath } : {}),
					docPath,
					section,
					selection: text,
				},
			});
			prompt(
				`[문서 선택 요청]${docPath ? ` 문서 \`${docPath}\`` : ""}${section ? ` (${section})` : ""}의 다음 발췌 내용을 검토·보강해 주세요:\n\n> ${text}`,
			);
		},
		onOpenHtmlPreview({ path, url }) {
			if (url) {
				deps.openPreviewUrl?.(url);
				return;
			}
			deps.openPreviewPanel?.(path);
		},
		renderDocExtra(docPath) {
			if (deps.renderDocExtra) return deps.renderDocExtra(docPath);
			return (
				<AxDocClassroomActions
					docPath={docPath}
					onPreview={(p) => deps.openPreviewPanel?.(p)}
					onPrompt={prompt}
				/>
			);
		},
	};
}
