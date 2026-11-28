import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppCenterProps } from "../../lib/app-registry";
import { Logger } from "../../lib/logger";
import { emitWebEvent } from "../../lib/web-runtime/event-bus";
import { downloadAxFile } from "./ax-download";
import "./ax-dashboard.css";
import {
	type AxWorkCardUpsertInput,
	addDocNote,
	deleteWorkLedgerCard,
	listDecisionRecords,
	listDocNotes,
	listWorkLedgerCards,
	toggleDocNoteDone,
	updateWorkLedgerCardStatus,
	upsertWorkLedgerCard,
} from "./ax-opfs-adapter";
import {
	AX_DOCS_DIR,
	AX_PROMPT_REQUEST_EVENT,
	AX_VIBE_DIR,
	type AxAgentsMdSummary,
	type AxDocEntry,
	type AxReminderAlert,
	type AxScheduleItem,
	type AxScheduleStatus,
	type AxScheduleUpsertInput,
	acknowledgeReminder,
	appendDocRefToAgentsMd,
	checkDueReminders,
	completeScheduleItem,
	createWebPreviewFromDoc,
	deleteAxDoc,
	deleteScheduleItem,
	ensureAxSeedData,
	isAxHwpFileName,
	isBinaryAxFileName,
	isDocReflectedInAgentsMd,
	listAxFiles,
	listScheduleItems,
	readAgentsMdSummary,
	readAxDoc,
	readAxFileBytes,
	subscribeAxWorkspaceChanges,
	uploadAxFile,
	upsertScheduleItem,
	writeAxDoc,
} from "./ax-store";
import { AX_TOOL_NAMES, executeAxTool } from "./ax-tools";
import { DecisionList } from "./decisions/DecisionList";
import { DecisionsBadge } from "./decisions/DecisionsBadge";
import type { AxDecisionRecord } from "./decisions/decisions";
import { DocsView } from "./docs/DocsView";
import type { DocNoteItem } from "./docs/kinds";
import {
	type ActiveFourTabId,
	visibleTopNavTabs,
} from "./nav-tabs";
import { ScheduleView } from "./schedule/ScheduleView";
import { WorkBoard } from "./work/WorkBoard";
import type { LedgerCardItem, LedgerStatus } from "./work/work-ledger-view";

type AxDocDraft = { content: string };
type AxEditorStatus = "idle" | "loading" | "ready" | "missing" | "error";

interface AxEditorBuffer {
	/** Currently selected file path in the sidebar/toolbar. */
	selectedPath: string | null;
	/** File path whose content is currently loaded in `content`. */
	ownerPath: string | null;
	content: string;
	dirty: boolean;
	status: AxEditorStatus;
	errorMessage: string | null;
}

const EMPTY_BUFFER: AxEditorBuffer = {
	selectedPath: null,
	ownerPath: null,
	content: "",
	dirty: false,
	status: "idle",
	errorMessage: null,
};

function isBufferSaveableForPath(buf: AxEditorBuffer, path: string): boolean {
	return (
		buf.selectedPath === path &&
		buf.ownerPath === path &&
		buf.status === "ready" &&
		!isBinaryAxFileName(path)
	);
}

const DEFAULT_HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>새 웹 페이지</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; background: #0f172a; color: #f8fafc; }
  button { padding: 8px 14px; border-radius: 8px; border: 0; background: #38bdf8; color: #0f172a; font-weight: 700; cursor: pointer; }
</style>
</head>
<body>
  <h1>개인 AX 인터랙티브 페이지</h1>
  <p>나이아에게 이 페이지 수정을 요청해 보세요.</p>
  <button type="button" id="btn">클릭 테스트 (0)</button>
  <script>
    let count = 0;
    document.getElementById("btn")?.addEventListener("click", (e) => {
      count += 1;
      e.currentTarget.textContent = "클릭 테스트 (" + count + ")";
    });
  </script>
</body>
</html>
`;

function nextStatus(status: AxScheduleStatus): AxScheduleStatus {
	if (status === "todo") return "doing";
	if (status === "doing") return "done";
	return "todo";
}

export default function AxDashboardApp({ naia }: AppCenterProps) {
	const [activeTab, setActiveTab] = useState<ActiveFourTabId>("docs");
	const [scheduleScope, setScheduleScope] = useState<"today" | "week" | "all">(
		"all",
	);
	const [allSchedules, setAllSchedules] = useState<AxScheduleItem[]>([]);
	const [visibleSchedules, setVisibleSchedules] = useState<AxScheduleItem[]>([]);
	const [dueAlerts, setDueAlerts] = useState<AxReminderAlert[]>([]);
	const [workCards, setWorkCards] = useState<LedgerCardItem[]>([]);
	const [decisions, setDecisions] = useState<AxDecisionRecord[]>([]);
	const [docs, setDocs] = useState<AxDocEntry[]>([]);
	const [vibeFiles, setVibeFiles] = useState<AxDocEntry[]>([]);
	const [docQuery, setDocQuery] = useState("");
	const [selectedDocPath, setSelectedDocPath] = useState<string | null>(null);
	const [docContent, setDocContent] = useState("");
	const [docError, setDocError] = useState<string | null>(null);
	const [docLoading, setDocLoading] = useState(false);
	const [docDirty, setDocDirty] = useState(false);
	const [docNotes, setDocNotes] = useState<DocNoteItem[]>([]);
	const [showVibePreview, setShowVibePreview] = useState(false);
	const [vibeBuffer, setVibeBufferState] = useState<AxEditorBuffer>(EMPTY_BUFFER);
	const [agentsMd, setAgentsMd] = useState<AxAgentsMdSummary>({
		exists: false,
		content: "",
		referencedPaths: [],
	});
	const [notice, setNotice] = useState<string | null>(null);

	const notifiedKeysRef = useRef<Set<string>>(new Set());
	const docDraftsRef = useRef(new Map<string, AxDocDraft>());
	const loadedDocRef = useRef<{ path: string; content: string } | null>(null);
	const selectedDocRef = useRef<string | null>(null);
	const docRequestRef = useRef(0);
	const refreshRequestRef = useRef(0);
	// Synchronous buffer refs keep selectedPath, ownerPath, content, dirty, and
	// status coupled across async reads, saves, downloads, and refresh waves.
	const vibeBufferRef = useRef<AxEditorBuffer>(EMPTY_BUFFER);
	const setVibeBuffer = useCallback((next: AxEditorBuffer) => {
		vibeBufferRef.current = next;
		setVibeBufferState(next);
	}, []);
	const selectedVibePath = vibeBuffer.selectedPath;
	const vibeContent = vibeBuffer.content;
	const vibeDirty = vibeBuffer.dirty;
	// Edit revision counters: only the save whose snapshot (path + revision) is
	// still current may clear the dirty flag, so keystrokes typed mid-save are
	// never marked as saved nor overwritten by a stale re-read.
	const vibeEditRevRef = useRef(0);
	// Read generation counters: only the latest selection (or auto-select) read
	// may apply its result, so a late response for file A never overwrites the
	// editor showing file B or text typed while the read was in flight.
	const vibeReadSeqRef = useRef(0);
	const isEditSnapshotCurrent = (
		_kind: "vibe",
		path: string,
		rev: number,
	) => {
		const buf = vibeBufferRef.current;
		return (
			buf.selectedPath === path &&
			buf.ownerPath === path &&
			vibeEditRevRef.current === rev
		);
	};

	const navTabs = useMemo(() => visibleTopNavTabs(false, false, "ko"), []);

	const emitPromptRequest = useCallback((prompt: string, autoSend = false) => {
		emitWebEvent(AX_PROMPT_REQUEST_EVENT, { prompt, autoSend });
		if (typeof window !== "undefined") {
			window.dispatchEvent(
				new CustomEvent("naia-ax-prompt-request", {
					detail: { prompt, autoSend },
				}),
			);
		}
		setNotice("나이아 채팅으로 요청을 전달했습니다.");
	}, []);

	const fireBrowserNotifications = useCallback((alerts: AxReminderAlert[]) => {
		if (
			typeof Notification === "undefined" ||
			Notification.permission !== "granted"
		) {
			return;
		}
		for (const alert of alerts) {
			const key = `${alert.item.id}:${alert.occurrenceKey}`;
			if (notifiedKeysRef.current.has(key)) continue;
			notifiedKeysRef.current.add(key);
			try {
				new Notification(`나이아 일정 알림: ${alert.item.title}`, {
					body:
						alert.minutesUntilStart > 0
							? `${alert.minutesUntilStart}분 후 시작 (${alert.item.start.replace("T", " ")})`
							: `일정 시간입니다 (${alert.item.start.replace("T", " ")})`,
				});
			} catch {
				// ignore browser notification errors
			}
		}
	}, []);

	const loadDoc = useCallback(async (path: string) => {
		const request = ++docRequestRef.current;
		const isCurrent = () =>
			docRequestRef.current === request &&
			selectedDocRef.current === path &&
			!docDraftsRef.current.has(path);
		try {
			let content: string | null;
			if (isBinaryAxFileName(path) && !isAxHwpFileName(path)) {
				const file = await readAxFileBytes(path);
				content = file
					? `바이너리 파일 (${file.bytes.byteLength} bytes)`
					: null;
			} else {
				content = await readAxDoc(path);
			}
			if (content === null) throw new Error("파일을 찾을 수 없습니다.");
			const notes = await listDocNotes(path);
			if (isCurrent()) {
				loadedDocRef.current = isBinaryAxFileName(path)
					? null
					: { path, content };
				setDocContent(content);
				setDocNotes(notes);
				setDocError(null);
			}
		} catch (err) {
			if (isCurrent()) {
				loadedDocRef.current = null;
				setDocContent("");
				const label = isAxHwpFileName(path)
					? "한글 파일 읽기 실패"
					: "문서 읽기 실패";
				setDocError(
					`${label}: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		} finally {
			if (isCurrent()) setDocLoading(false);
		}
	}, []);

	const selectDoc = useCallback(
		(path: string | null) => {
			const draft = path === null ? undefined : docDraftsRef.current.get(path);
			selectedDocRef.current = path;
			loadedDocRef.current = null;
			docRequestRef.current += 1;
			setSelectedDocPath(path);
			setDocContent(draft?.content ?? "");
			setDocDirty(draft !== undefined);
			setDocError(null);
			setDocLoading(path !== null && draft === undefined);
			if (path && !draft) return loadDoc(path);
			if (path) {
				void listDocNotes(path).then((notes) => {
					if (selectedDocRef.current === path) setDocNotes(notes);
				});
			} else {
				setDocNotes([]);
			}
		},
		[loadDoc],
	);

	const refreshAll = useCallback(async () => {
		const request = ++refreshRequestRef.current;
		const docRequest = docRequestRef.current;
		const path = selectedDocRef.current;
		const [
			allItems,
			scopedItems,
			docList,
			vibeList,
			agentsSummary,
			cards,
			decisionList,
		] = await Promise.all([
			listScheduleItems({ scope: "all" }),
			listScheduleItems({ scope: scheduleScope }),
			listAxFiles("docs", docQuery),
			listAxFiles("vibe"),
			readAgentsMdSummary(),
			listWorkLedgerCards(),
			listDecisionRecords(),
		]);

		if (request !== refreshRequestRef.current) return;
		setAllSchedules(allItems);
		setVisibleSchedules(scopedItems);
		setDocs(docList);
		setVibeFiles(vibeList);
		setAgentsMd(agentsSummary);
		setWorkCards(cards);
		setDecisions(decisionList);

		const alerts = checkDueReminders(allItems);
		setDueAlerts(alerts);
		fireBrowserNotifications(alerts);

		if (docRequest === docRequestRef.current) {
			if (path) {
				if (!docDraftsRef.current.has(path)) void loadDoc(path);
			} else if (docList.length > 0) {
				void selectDoc(docList[0].path);
			}
		}

		// Re-read latest vibe selection AFTER the doc read above so a user click
		// during refreshAll is never overwritten by auto-select.
		const currentVibe = vibeBufferRef.current;
		if (currentVibe.selectedPath) {
			if (
				!currentVibe.dirty &&
				currentVibe.status === "ready" &&
				currentVibe.ownerPath === currentVibe.selectedPath &&
				!isBinaryAxFileName(currentVibe.selectedPath)
			) {
				const readPath = currentVibe.selectedPath;
				const readSeq = vibeReadSeqRef.current;
				const readRev = vibeEditRevRef.current;
				try {
					const text = await readAxDoc(readPath);
					if (
						readSeq === vibeReadSeqRef.current &&
						isEditSnapshotCurrent("vibe", readPath, readRev) &&
						!vibeBufferRef.current.dirty
					) {
						if (text !== null) {
							setVibeBuffer({
								selectedPath: readPath,
								ownerPath: readPath,
								content: text,
								dirty: false,
								status: "ready",
								errorMessage: null,
							});
						} else {
							setVibeBuffer({
								selectedPath: readPath,
								ownerPath: null,
								content: "",
								dirty: false,
								status: "missing",
								errorMessage: "파일을 찾을 수 없거나 삭제되었습니다.",
							});
						}
					}
				} catch {
					// Ignore transient background refresh read errors
				}
			}
		} else if (vibeList.length > 0) {
			const first = vibeList[0].path;
			const readSeq = ++vibeReadSeqRef.current;
			const revBefore = vibeEditRevRef.current;
			setVibeBuffer({
				selectedPath: first,
				ownerPath: null,
				content: "",
				dirty: false,
				status: "loading",
				errorMessage: null,
			});
			try {
				const text = await readAxDoc(first);
				if (
					readSeq === vibeReadSeqRef.current &&
					vibeBufferRef.current.selectedPath === first &&
					vibeEditRevRef.current === revBefore
				) {
					if (text !== null) {
						setVibeBuffer({
							selectedPath: first,
							ownerPath: first,
							content: text,
							dirty: false,
							status: "ready",
							errorMessage: null,
						});
					} else {
						setVibeBuffer({
							selectedPath: first,
							ownerPath: null,
							content: "",
							dirty: false,
							status: "missing",
							errorMessage: "파일을 찾을 수 없거나 삭제되었습니다.",
						});
					}
				}
			} catch (error) {
				if (
					readSeq === vibeReadSeqRef.current &&
					vibeBufferRef.current.selectedPath === first &&
					vibeEditRevRef.current === revBefore
				) {
					setVibeBuffer({
						selectedPath: first,
						ownerPath: null,
						content: "",
						dirty: false,
						status: "error",
						errorMessage: `파일을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`,
					});
				}
			}
		}
	}, [
		scheduleScope,
		docQuery,
		fireBrowserNotifications,
		loadDoc,
		selectDoc,
		setVibeBuffer,
	]);

	// Initial seed & load
	useEffect(() => {
		let cancelled = false;
		void (async () => {
			await ensureAxSeedData();
			if (!cancelled) {
				await refreshAll();
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [refreshAll]);

	// Workspace change sync + focus refresh + reminder check
	useEffect(() => {
		const unsubscribeSync = subscribeAxWorkspaceChanges(() => {
			void refreshAll();
		});
		const onFocus = () => {
			void refreshAll();
		};
		window.addEventListener("focus", onFocus);
		const reminderTimer = window.setInterval(() => {
			setAllSchedules((prev) => {
				const alerts = checkDueReminders(prev);
				setDueAlerts(alerts);
				fireBrowserNotifications(alerts);
				return prev;
			});
		}, 30_000);
		return () => {
			unsubscribeSync();
			window.removeEventListener("focus", onFocus);
			window.clearInterval(reminderTimer);
		};
	}, [refreshAll, fireBrowserNotifications]);

	// Register Naia tool handlers
	useEffect(() => {
		const unsubscribers = AX_TOOL_NAMES.map((toolName) =>
			naia.onToolCall(toolName, async (args) => {
				const result = await executeAxTool(toolName, args);
				if (result.isError) throw new Error(result.output);
				await refreshAll();
				return result.output;
			}),
		);
		return () => {
			for (const unsub of unsubscribers) unsub();
		};
	}, [naia, refreshAll]);

	// Push live context to Naia system prompt
	const todaySummary = useMemo(
		() =>
			allSchedules.slice(0, 10).map((i) => ({
				id: i.id,
				title: i.title,
				kind: i.kind,
				status: i.status,
				start: i.start,
				repeat: i.repeat,
				docPath: i.docPath,
			})),
		[allSchedules],
	);

	useEffect(() => {
		const selectedDocName = selectedDocPath?.split("/").pop() ?? "";
		naia.pushContext({
			type: "ax-dashboard",
			data: {
				activeTab,
				selectedDocPath,
				selectedVibePath,
				todayItemsSummary: todaySummary,
				dueRemindersCount: dueAlerts.length,
				workCardsCount: workCards.length,
				decisionsCount: decisions.length,
				agentsMdReflected:
					selectedDocPath !== null
						? isDocReflectedInAgentsMd(
								selectedDocPath,
								selectedDocName,
								agentsMd,
							)
						: false,
			},
		});
	}, [
		naia,
		activeTab,
		selectedDocPath,
		selectedVibePath,
		todaySummary,
		dueAlerts.length,
		workCards.length,
		decisions.length,
		agentsMd,
	]);

	// Schedule handlers
	const handleUpsertSchedule = async (input: AxScheduleUpsertInput) => {
		await upsertScheduleItem(input);
		setNotice(`일정을 저장했습니다: ${input.title}`);
		await refreshAll();
	};

	const handleToggleScheduleStatus = async (item: AxScheduleItem) => {
		await completeScheduleItem(item.id, nextStatus(item.status));
		await refreshAll();
	};

	const handleDeleteSchedule = async (id: string) => {
		await deleteScheduleItem(id);
		setNotice("일정을 삭제했습니다.");
		await refreshAll();
	};

	const handleAcknowledgeAlert = async (alert: AxReminderAlert) => {
		await acknowledgeReminder(alert.item.id, alert.occurrenceKey);
		await refreshAll();
	};

	// Work ledger handlers
	const handleUpsertWorkCard = async (input: AxWorkCardUpsertInput) => {
		await upsertWorkLedgerCard(input);
		setNotice(`작업 카드를 저장했습니다: ${input.title}`);
		await refreshAll();
	};

	const handleUpdateWorkStatus = async (id: string, status: LedgerStatus) => {
		await updateWorkLedgerCardStatus(id, status);
		await refreshAll();
	};

	const handleDeleteWorkCard = async (id: string) => {
		await deleteWorkLedgerCard(id);
		setNotice("작업 카드를 삭제했습니다.");
		await refreshAll();
	};

	// Document draft & revision pinning
	const saveDocDraft = async (
		path: string,
	): Promise<{ ok: true; content?: string } | { ok: false }> => {
		const draft = docDraftsRef.current.get(path);
		if (!draft) {
			const content =
				!isBinaryAxFileName(path) && loadedDocRef.current?.path === path
					? loadedDocRef.current.content
					: undefined;
			return { ok: true, content };
		}
		Logger.debug("AxDashboardApp", "Saving document edit", { path });
		try {
			await writeAxDoc(path, draft.content);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			Logger.debug("AxDashboardApp", "Document save failed", { path });
			setNotice(`문서 저장 실패: ${path} — ${message}`);
			return { ok: false };
		}
		if (docDraftsRef.current.get(path) === draft) {
			docDraftsRef.current.delete(path);
			if (selectedDocRef.current === path) {
				loadedDocRef.current = isBinaryAxFileName(path)
					? null
					: { path, content: draft.content };
				setDocDirty(false);
			}
		} else {
			Logger.debug("AxDashboardApp", "Saved document edit was superseded", {
				path,
			});
		}
		return { ok: true, content: draft.content };
	};

	const handleSaveDoc = async () => {
		if (!selectedDocPath || isBinaryAxFileName(selectedDocPath)) return;
		const result = await saveDocDraft(selectedDocPath);
		if (!result.ok) return;
		if (
			selectedDocRef.current === selectedDocPath &&
			!docDraftsRef.current.has(selectedDocPath)
		) {
			setNotice(`저장 완료: ${selectedDocPath}`);
		}
		await refreshAll();
	};

	const handleCreateDoc = async (fileName: string) => {
		if (isBinaryAxFileName(fileName)) {
			setNotice("바이너리 원본은 파일 업로드로 추가해 주세요.");
			return;
		}
		const relPath = `${AX_DOCS_DIR}/${fileName}`;
		const title = fileName.replace(/\.[^.]+$/, "");
		const replacedDraft = docDraftsRef.current.get(relPath);
		await writeAxDoc(relPath, `# ${title}\n\n`);
		if (docDraftsRef.current.get(relPath) === replacedDraft) {
			docDraftsRef.current.delete(relPath);
		}
		await selectDoc(relPath);
		setNotice(`문서를 생성했습니다: ${fileName}`);
		await refreshAll();
	};

	const handleUploadDoc = async (file: File) => {
		const isBinary = isBinaryAxFileName(file.name);
		const payload = isBinary
			? new Uint8Array(await file.arrayBuffer())
			: await file.text();
		const uploaded = await uploadAxFile(file.name, payload, "docs");
		await selectDoc(uploaded.path);
		setNotice(`원본 파일명으로 업로드 완료: ${uploaded.fileName}`);
		await refreshAll();
	};

	const handleDownloadDoc = async (path: string) => {
		const result = await saveDocDraft(path);
		if (!result.ok) return;
		const downloaded = await downloadAxFile(path, undefined, result.content);
		setNotice(
			`다운로드 시작: ${downloaded.fileName} (${downloaded.size} bytes)`,
		);
	};

	const handleDeleteDoc = async (path: string) => {
		await deleteAxDoc(path);
		docDraftsRef.current.delete(path);
		if (loadedDocRef.current?.path === path) loadedDocRef.current = null;
		if (selectedDocRef.current === path) selectDoc(null);
		setNotice(`삭제 완료: ${path}`);
		await refreshAll();
	};

	const handleReflectToAgentsMd = async (docPath: string) => {
		const res = await appendDocRefToAgentsMd(docPath, "사용자 승인 문서");
		setNotice(
			res.updated
				? `AGENTS.md에 반영했습니다: ${docPath}`
				: `이미 AGENTS.md에 반영된 문서입니다: ${docPath}`,
		);
		await refreshAll();
	};

	const handleConvertDocToWebPreview = async (docPath: string) => {
		if (isBinaryAxFileName(docPath)) return;
		const result = await saveDocDraft(docPath);
		if (!result.ok) return;
		const created = await createWebPreviewFromDoc(
			docPath,
			undefined,
			result.content,
		);
		vibeReadSeqRef.current += 1;
		setVibeBuffer({
			selectedPath: created.path,
			ownerPath: created.path,
			content: created.html,
			dirty: false,
			status: "ready",
			errorMessage: null,
		});
		setActiveTab("docs");
		setShowVibePreview(true);
		setNotice(`웹페이지 미리보기를 생성했습니다: ${created.path}`);
		await refreshAll();
	};

	const handleVibeContentChange = (val: string) => {
		const cur = vibeBufferRef.current;
		if (
			!cur.selectedPath ||
			cur.status === "missing" ||
			cur.status === "error" ||
			isBinaryAxFileName(cur.selectedPath)
		) {
			return;
		}
		vibeEditRevRef.current += 1;
		setVibeBuffer({
			selectedPath: cur.selectedPath,
			ownerPath: cur.selectedPath,
			content: val,
			dirty: true,
			status: "ready",
			errorMessage: null,
		});
	};

	const handleSelectVibe = async (path: string) => {
		const prev = vibeBufferRef.current;
		const readSeq = ++vibeReadSeqRef.current;
		const revAtSelect = vibeEditRevRef.current;
		const sameOwnedFile =
			prev.selectedPath === path &&
			prev.ownerPath === path &&
			prev.status === "ready";
		if (!sameOwnedFile) {
			setVibeBuffer({
				selectedPath: path,
				ownerPath: null,
				content: "",
				dirty: false,
				status: "loading",
				errorMessage: null,
			});
		}
		try {
			const text = await readAxDoc(path);
			if (
				readSeq === vibeReadSeqRef.current &&
				vibeBufferRef.current.selectedPath === path &&
				vibeEditRevRef.current === revAtSelect
			) {
				if (text !== null) {
					setVibeBuffer({
						selectedPath: path,
						ownerPath: path,
						content: text,
						dirty: false,
						status: "ready",
						errorMessage: null,
					});
				} else {
					setVibeBuffer({
						selectedPath: path,
						ownerPath: null,
						content: "",
						dirty: false,
						status: "missing",
						errorMessage: "파일을 찾을 수 없거나 삭제되었습니다.",
					});
					setNotice(`파일을 찾을 수 없거나 삭제되었습니다: ${path}`);
				}
			}
		} catch (error) {
			if (
				readSeq === vibeReadSeqRef.current &&
				vibeBufferRef.current.selectedPath === path &&
				vibeEditRevRef.current === revAtSelect
			) {
				const msg = error instanceof Error ? error.message : String(error);
				setVibeBuffer({
					selectedPath: path,
					ownerPath: null,
					content: "",
					dirty: false,
					status: "error",
					errorMessage: `파일을 읽지 못했습니다: ${msg}`,
				});
				setNotice(`파일을 읽지 못했습니다: ${path} — ${msg}`);
			}
		}
	};

	const handleSaveVibe = async () => {
		const buf = vibeBufferRef.current;
		if (!buf.selectedPath || !isBufferSaveableForPath(buf, buf.selectedPath)) {
			return;
		}
		const savePath = buf.selectedPath;
		const saveText = buf.content;
		const saveRev = vibeEditRevRef.current;
		try {
			await writeAxDoc(savePath, saveText);
		} catch (error) {
			setNotice(
				`저장 실패: ${savePath} — ${error instanceof Error ? error.message : String(error)} (초안은 유지됩니다. 다시 시도해 주세요.)`,
			);
			return;
		}
		if (isEditSnapshotCurrent("vibe", savePath, saveRev)) {
			setVibeBuffer({
				...vibeBufferRef.current,
				dirty: false,
			});
		}
		setNotice(`저장 완료: ${savePath}`);
		await refreshAll();
	};

	const handleCreateHtml = async (fileName: string) => {
		if (isBinaryAxFileName(fileName)) {
			setNotice("바이너리 원본은 파일 업로드로 추가해 주세요.");
			return;
		}
		const relPath = `${AX_VIBE_DIR}/${fileName}`;
		await writeAxDoc(relPath, DEFAULT_HTML_TEMPLATE);
		vibeReadSeqRef.current += 1;
		setVibeBuffer({
			selectedPath: relPath,
			ownerPath: relPath,
			content: DEFAULT_HTML_TEMPLATE,
			dirty: false,
			status: "ready",
			errorMessage: null,
		});
		setNotice(`HTML 파일을 생성했습니다: ${fileName}`);
		await refreshAll();
	};

	const handleUploadVibe = async (file: File) => {
		const isBinary = isBinaryAxFileName(file.name);
		const payload = isBinary
			? new Uint8Array(await file.arrayBuffer())
			: await file.text();
		const uploaded = await uploadAxFile(file.name, payload, "vibe");
		vibeReadSeqRef.current += 1;
		setVibeBuffer({
			selectedPath: uploaded.path,
			ownerPath: uploaded.path,
			content: isBinary
				? `(바이너리 파일: ${uploaded.fileName}, ${uploaded.size} bytes)`
				: (payload as string),
			dirty: false,
			status: "ready",
			errorMessage: null,
		});
		setNotice(`원본 파일명으로 업로드 완료: ${uploaded.fileName}`);
		await refreshAll();
	};

	const handleDownloadVibe = async (path: string) => {
		const buf = vibeBufferRef.current;
		if (buf.dirty && isBufferSaveableForPath(buf, path)) {
			const saveRev = vibeEditRevRef.current;
			await writeAxDoc(path, buf.content);
			if (isEditSnapshotCurrent("vibe", path, saveRev)) {
				setVibeBuffer({
					...vibeBufferRef.current,
					dirty: false,
				});
			}
		}
		try {
			const downloaded = await downloadAxFile(path);
			setNotice(
				`다운로드 시작: ${downloaded.fileName} (${downloaded.size} bytes)`,
			);
		} catch (error) {
			setNotice(
				`다운로드 실패: ${path} — ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	};

	const handleDeleteVibe = async (path: string) => {
		await deleteAxDoc(path);
		if (vibeBufferRef.current.selectedPath === path) {
			vibeReadSeqRef.current += 1;
			setVibeBuffer(EMPTY_BUFFER);
		}
		setNotice(`삭제 완료: ${path}`);
		await refreshAll();
	};

	const handleOpenDocFromAnyTab = (path: string) => {
		if (path.startsWith(`${AX_VIBE_DIR}/`)) {
			setActiveTab("docs");
			setShowVibePreview(true);
			void handleSelectVibe(path);
			return;
		}
		setShowVibePreview(false);
		setActiveTab("docs");
		void selectDoc(path);
	};

	const handleAskSelection = (docPath: string, selection: string) => {
		naia.pushContext({
			type: "ax-dashboard",
			data: {
				activeTab: "docs",
				docPath,
				selection,
			},
		});
		emitPromptRequest(
			`[문서 선택 요청] 문서 \`${docPath}\`의 다음 발췌 내용을 검토·보강해 주세요:\n\n> ${selection}`,
		);
	};

	const handleAddDocNote = async (
		docPath: string,
		quote: string,
		text: string,
	) => {
		await addDocNote(docPath, { quote, text });
		const updated = await listDocNotes(docPath);
		if (selectedDocRef.current === docPath) setDocNotes(updated);
		setNotice("문서 메모를 저장했습니다.");
	};

	const handleToggleDocNoteDone = async (docPath: string, noteId: string) => {
		await toggleDocNoteDone(docPath, noteId);
		const updated = await listDocNotes(docPath);
		if (selectedDocRef.current === docPath) setDocNotes(updated);
	};

	const handleSendCurrentScreenToNaia = () => {
		if (activeTab === "docs" && selectedDocPath) {
			emitPromptRequest(
				`[AX 대시보드 - 문서] 현재 열린 문서 \`${selectedDocPath}\`를 읽고 핵심 내용을 정리·보강해 주세요.`,
			);
		} else if (activeTab === "work") {
			emitPromptRequest(
				`[AX 대시보드 - 작업] 현재 등록된 작업 카드 ${workCards.length}건의 우선순위와 다음 액션을 정리해 주세요.`,
			);
		} else if (activeTab === "schedule") {
			emitPromptRequest(
				`[AX 대시보드 - 일정] 현재 등록된 일정 ${allSchedules.length}건, 알림 대기 ${dueAlerts.length}건입니다. 오늘 일정을 요약해 주세요.`,
			);
		} else if (activeTab === "decisions") {
			emitPromptRequest(
				`[AX 대시보드 - 결정] 현재 기록된 결정·승인 이력 ${decisions.length}건을 요약해 주세요.`,
			);
		} else {
			emitPromptRequest(
				"[AX 대시보드] 현재 로컬 AX 워크스페이스 상태를 확인해 주세요.",
			);
		}
	};

	const linkedSchedulesForDoc = useMemo(
		() =>
			selectedDocPath
				? allSchedules.filter((item) => item.docPath === selectedDocPath)
				: [],
		[allSchedules, selectedDocPath],
	);

	const linkedWorkCardsForDoc = useMemo(
		() =>
			selectedDocPath
				? workCards.filter((card) =>
						card.resultLinks.some(
							(l) =>
								l.path === selectedDocPath ||
								l.displayPath === selectedDocPath,
						),
					)
				: [],
		[workCards, selectedDocPath],
	);

	return (
		<div className="ax-dashboard" data-testid="ax-dashboard-root">
			<header className="ax-dashboard__header">
				<nav className="ax-dashboard__tabs" aria-label="AX 대시보드 탭">
					{navTabs.map((tab) => {
						const id = tab.id as ActiveFourTabId;
						const active = activeTab === id;
						return (
							<button
								key={id}
								type="button"
								className={`ax-dashboard__tab${active ? " ax-dashboard__tab--active" : ""}`}
								data-testid={`ax-tab-${id}`}
								onClick={() => {
									setActiveTab(id);
									if (id === "docs") setShowVibePreview(false);
								}}
							>
								{tab.label}
								{id === "schedule" && dueAlerts.length > 0 && (
									<span
										className="ax-dashboard__badge"
										data-testid="ax-due-badge"
									>
										{dueAlerts.length}
									</span>
								)}
								{id === "decisions" && (
									<DecisionsBadge count={decisions.length} />
								)}
							</button>
						);
					})}
				</nav>

				<div className="ax-dashboard__actions">
					<button
						type="button"
						className="ax-btn"
						onClick={() => void refreshAll()}
					>
						↻ 새로고침
					</button>
					<button
						type="button"
						className="ax-btn ax-btn--primary"
						onClick={handleSendCurrentScreenToNaia}
					>
						현재 화면 나이아에게 보내기
					</button>
				</div>
			</header>

			{dueAlerts.length > 0 && (
				<div
					className="ax-dashboard__reminder-banner"
					role="alert"
					data-testid="ax-reminder-banner"
				>
					{dueAlerts.map((alert) => (
						<div
							key={`${alert.item.id}-${alert.occurrenceKey}`}
							className="ax-reminder-row"
						>
							<span>
								🔔 <strong>{alert.item.title}</strong> (
								{alert.item.start.replace("T", " ")}) —{" "}
								{alert.minutesUntilStart > 0
									? `${alert.minutesUntilStart}분 전 알림`
									: "일정 시간이 되었습니다"}
							</span>
							<div className="ax-dashboard__actions">
								<button
									type="button"
									className="ax-btn"
									onClick={() => void handleAcknowledgeAlert(alert)}
								>
									알림 확인
								</button>
								<button
									type="button"
									className="ax-btn ax-btn--primary"
									onClick={() =>
										void completeScheduleItem(alert.item.id, "done").then(() =>
											refreshAll(),
										)
									}
								>
									완료 처리
								</button>
							</div>
						</div>
					))}
				</div>
			)}

			{notice && (
				<div className="ax-dashboard__notice" role="status">
					<span>{notice}</span>
					<button
						type="button"
						className="ax-btn"
						onClick={() => setNotice(null)}
					>
						닫기
					</button>
				</div>
			)}

			<div className="ax-dashboard__body">
				{activeTab === "docs" && (
					<DocsView
						docs={docs}
						vibeFiles={vibeFiles}
						selectedPath={selectedDocPath}
						content={docContent}
						error={docError}
						loading={docLoading}
						dirty={docDirty}
						searchQuery={docQuery}
						linkedSchedules={linkedSchedulesForDoc}
						linkedWorkCards={linkedWorkCardsForDoc}
						docNotes={docNotes}
						agentsMd={agentsMd}
						showVibePreview={showVibePreview}
						selectedVibePath={selectedVibePath}
						vibeContent={vibeContent}
						vibeOwnerPath={vibeBuffer.ownerPath}
						vibeStatus={vibeBuffer.status}
						vibeError={vibeBuffer.errorMessage}
						vibeDirty={vibeDirty}
						onCloseVibePreview={() => setShowVibePreview(false)}
						onOpenVibePreview={() => setShowVibePreview(true)}
						onSelectVibe={(path) => void handleSelectVibe(path)}
						onVibeContentChange={handleVibeContentChange}
						onSaveVibe={handleSaveVibe}
						onCreateVibe={handleCreateHtml}
						onUploadVibe={handleUploadVibe}
						onDownloadVibe={handleDownloadVibe}
						onDeleteVibe={handleDeleteVibe}
						onAskNaiaEditVibe={(path) =>
							emitPromptRequest(
								`\`${path}\` 파일을 읽고 더 깔끔하고 사용하기 쉽게 수정해 주세요.`,
							)
						}
						onSearchChange={setDocQuery}
						onSelectDoc={(path) => void selectDoc(path)}
						onContentChange={(val) => {
							if (!selectedDocPath || isBinaryAxFileName(selectedDocPath))
								return;
							docRequestRef.current += 1;
							if (loadedDocRef.current?.path === selectedDocPath) {
								loadedDocRef.current = null;
							}
							docDraftsRef.current.set(selectedDocPath, { content: val });
							setDocContent(val);
							setDocDirty(true);
						}}
						onSave={handleSaveDoc}
						onCreateDoc={handleCreateDoc}
						onUploadFile={handleUploadDoc}
						onDownloadDoc={handleDownloadDoc}
						onDeleteDoc={handleDeleteDoc}
						onReflectToAgentsMd={handleReflectToAgentsMd}
						onAskNaiaOrganize={(path) =>
							emitPromptRequest(
								isAxHwpFileName(path)
									? `skill_ax_hwp_read로 \`${path}\`의 본문과 붙임 표를 읽고, 검토할 내용을 별도 Markdown 문서로 저장해 주세요.`
									: `문서 \`${path}\`의 내용을 읽고 핵심 요약과 누락된 항목을 보강해 저장해 주세요. 완료 후 AGENTS.md 반영 여부도 알려주세요.`,
							)
						}
						onAskSelection={handleAskSelection}
						onAddDocNote={handleAddDocNote}
						onToggleDocNoteDone={handleToggleDocNoteDone}
						onAskNaiaNote={(docPath, note) =>
							emitPromptRequest(
								`[문서 메모 요청] 문서 \`${docPath}\`의 메모를 반영해 주세요:\n${note.quote ? `> ${note.quote}\n\n` : ""}${note.body}`,
							)
						}
						onConvertToWebPreview={handleConvertDocToWebPreview}
						onOpenWorkTab={() => setActiveTab("work")}
						onOpenScheduleTab={() => setActiveTab("schedule")}
					/>
				)}

				{activeTab === "work" && (
					<WorkBoard
						items={workCards}
						docs={docs}
						onUpsertCard={handleUpsertWorkCard}
						onUpdateStatus={handleUpdateWorkStatus}
						onDeleteCard={handleDeleteWorkCard}
						onOpenDoc={handleOpenDocFromAnyTab}
						onAskNaiaWork={(card) =>
							emitPromptRequest(
								`[작업 카드 요청] "${card.title}" (${card.status}) 작업을 진행하거나 결과 문서를 갱신해 주세요.${card.note ? `\n메모: ${card.note}` : ""}`,
							)
						}
					/>
				)}

				{activeTab === "schedule" && (
					<ScheduleView
						allItems={allSchedules}
						visibleItems={visibleSchedules}
						scope={scheduleScope}
						docs={docs}
						onScopeChange={setScheduleScope}
						onSaveItem={handleUpsertSchedule}
						onToggleStatus={handleToggleScheduleStatus}
						onDeleteItem={handleDeleteSchedule}
						onOpenDoc={handleOpenDocFromAnyTab}
					/>
				)}

				{activeTab === "decisions" && (
					<DecisionList
						items={decisions}
						onOpenDoc={handleOpenDocFromAnyTab}
					/>
				)}
			</div>
		</div>
	);
}
