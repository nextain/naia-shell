import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppCenterProps } from "../../lib/app-registry";
import { emitWebEvent } from "../../lib/web-runtime/event-bus";
import { AxDocsPanel } from "./AxDocsPanel";
import { AxSchedulePanel } from "./AxSchedulePanel";
import { AxVibePreviewPanel } from "./AxVibePreviewPanel";
import "./ax-dashboard.css";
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
	downloadAxFile,
	ensureAxSeedData,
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

type AxTabId = "schedule" | "docs" | "vibe";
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

function currentNotificationPermission(): NotificationPermission | "unsupported" {
	if (typeof Notification === "undefined") return "unsupported";
	return Notification.permission;
}

export default function AxDashboardApp({ naia }: AppCenterProps) {
	const [activeTab, setActiveTab] = useState<AxTabId>("schedule");
	const [scheduleScope, setScheduleScope] = useState<"today" | "week" | "all">("all");
	const [allSchedules, setAllSchedules] = useState<AxScheduleItem[]>([]);
	const [visibleSchedules, setVisibleSchedules] = useState<AxScheduleItem[]>([]);
	const [dueAlerts, setDueAlerts] = useState<AxReminderAlert[]>([]);
	const [docs, setDocs] = useState<AxDocEntry[]>([]);
	const [vibeFiles, setVibeFiles] = useState<AxDocEntry[]>([]);
	const [docQuery, setDocQuery] = useState("");
	const [docBuffer, setDocBufferState] = useState<AxEditorBuffer>(EMPTY_BUFFER);
	const [vibeBuffer, setVibeBufferState] = useState<AxEditorBuffer>(EMPTY_BUFFER);
	const [agentsMd, setAgentsMd] = useState<AxAgentsMdSummary>({
		exists: false,
		content: "",
		referencedPaths: [],
	});
	const [notice, setNotice] = useState<string | null>(null);
	const [notificationPermission, setNotificationPermission] = useState<
		NotificationPermission | "unsupported"
	>(currentNotificationPermission);

	const notifiedKeysRef = useRef<Set<string>>(new Set());
	// Synchronous buffer refs keep selectedPath, ownerPath, content, dirty, and
	// status coupled across async reads, saves, downloads, and refresh waves.
	const docBufferRef = useRef<AxEditorBuffer>(EMPTY_BUFFER);
	const vibeBufferRef = useRef<AxEditorBuffer>(EMPTY_BUFFER);
	const setDocBuffer = useCallback((next: AxEditorBuffer) => {
		docBufferRef.current = next;
		setDocBufferState(next);
	}, []);
	const setVibeBuffer = useCallback((next: AxEditorBuffer) => {
		vibeBufferRef.current = next;
		setVibeBufferState(next);
	}, []);
	const selectedDocPath = docBuffer.selectedPath;
	const docContent = docBuffer.content;
	const docDirty = docBuffer.dirty;
	const selectedVibePath = vibeBuffer.selectedPath;
	const vibeContent = vibeBuffer.content;
	const vibeDirty = vibeBuffer.dirty;
	// Edit revision counters: only the save whose snapshot (path + revision) is
	// still current may clear the dirty flag, so keystrokes typed mid-save are
	// never marked as saved nor overwritten by a stale re-read.
	const docEditRevRef = useRef(0);
	const vibeEditRevRef = useRef(0);
	// Read generation counters: only the latest selection (or auto-select) read
	// may apply its result, so a late response for file A never overwrites the
	// editor showing file B or text typed while the read was in flight.
	const docReadSeqRef = useRef(0);
	const vibeReadSeqRef = useRef(0);
	const isEditSnapshotCurrent = (
		kind: "doc" | "vibe",
		path: string,
		rev: number,
	) => {
		const buf = kind === "vibe" ? vibeBufferRef.current : docBufferRef.current;
		const curRev =
			kind === "vibe" ? vibeEditRevRef.current : docEditRevRef.current;
		return buf.selectedPath === path && buf.ownerPath === path && curRev === rev;
	};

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

	const refreshAll = useCallback(async () => {
		const [allItems, scopedItems, docList, vibeList, agentsSummary] =
			await Promise.all([
				listScheduleItems({ scope: "all" }),
				listScheduleItems({ scope: scheduleScope }),
				listAxFiles("docs", docQuery),
				listAxFiles("vibe"),
				readAgentsMdSummary(),
			]);

		setAllSchedules(allItems);
		setVisibleSchedules(scopedItems);
		setDocs(docList);
		setVibeFiles(vibeList);
		setAgentsMd(agentsSummary);

		const alerts = checkDueReminders(allItems);
		setDueAlerts(alerts);
		fireBrowserNotifications(alerts);

		// Check latest doc selection right before refreshing or auto-selecting
		const currentDoc = docBufferRef.current;
		if (currentDoc.selectedPath) {
			if (
				!currentDoc.dirty &&
				currentDoc.status === "ready" &&
				currentDoc.ownerPath === currentDoc.selectedPath &&
				!isBinaryAxFileName(currentDoc.selectedPath)
			) {
				const readPath = currentDoc.selectedPath;
				const readSeq = docReadSeqRef.current;
				const readRev = docEditRevRef.current;
				try {
					const text = await readAxDoc(readPath);
					if (
						readSeq === docReadSeqRef.current &&
						isEditSnapshotCurrent("doc", readPath, readRev) &&
						!docBufferRef.current.dirty
					) {
						if (text !== null) {
							setDocBuffer({
								selectedPath: readPath,
								ownerPath: readPath,
								content: text,
								dirty: false,
								status: "ready",
								errorMessage: null,
							});
						} else {
							setDocBuffer({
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
		} else if (docList.length > 0) {
			const first = docList[0].path;
			const readSeq = ++docReadSeqRef.current;
			const revBefore = docEditRevRef.current;
			if (isBinaryAxFileName(first)) {
				setDocBuffer({
					selectedPath: first,
					ownerPath: first,
					content: `(바이너리 파일: ${docList[0].name}, ${docList[0].size} bytes — 다운로드 버튼으로 원본 파일을 받을 수 있습니다.)`,
					dirty: false,
					status: "ready",
					errorMessage: null,
				});
			} else {
				setDocBuffer({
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
						readSeq === docReadSeqRef.current &&
						docBufferRef.current.selectedPath === first &&
						docEditRevRef.current === revBefore
					) {
						if (text !== null) {
							setDocBuffer({
								selectedPath: first,
								ownerPath: first,
								content: text,
								dirty: false,
								status: "ready",
								errorMessage: null,
							});
						} else {
							setDocBuffer({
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
						readSeq === docReadSeqRef.current &&
						docBufferRef.current.selectedPath === first &&
						docEditRevRef.current === revBefore
					) {
						setDocBuffer({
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
		setDocBuffer,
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

	// BroadcastChannel sync + focus refresh + 30s reminder check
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

	// Register Naia tool handlers so desktop & web bridge calls refresh UI
	useEffect(() => {
		const unsubscribers = AX_TOOL_NAMES.map((toolName) =>
			naia.onToolCall(toolName, async (args) => {
				const result = await executeAxTool(toolName, args);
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
		agentsMd,
	]);

	// Handlers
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

	const handleCheckRemindersNow = () => {
		const alerts = checkDueReminders(allSchedules);
		setDueAlerts(alerts);
		fireBrowserNotifications(alerts);
		if (alerts.length > 0) {
			setNotice(`현재 알림 대상 일정 ${alerts.length}건이 있습니다.`);
		} else {
			setNotice("지금 울릴 예정 일정 알림이 없습니다.");
		}
	};

	const handleRequestNotificationPermission = () => {
		if (typeof Notification === "undefined") return;
		void Notification.requestPermission().then((perm) => {
			setNotificationPermission(perm);
			setNotice(
				perm === "granted"
					? "브라우저 일정 알림이 활성화되었습니다."
					: "브라우저 알림 권한이 허용되지 않았습니다.",
			);
		});
	};

	const handleSelectDoc = async (path: string) => {
		const prev = docBufferRef.current;
		const readSeq = ++docReadSeqRef.current;
		const revAtSelect = docEditRevRef.current;
		const sameOwnedFile =
			prev.selectedPath === path &&
			prev.ownerPath === path &&
			prev.status === "ready";
		if (!sameOwnedFile) {
			setDocBuffer({
				selectedPath: path,
				ownerPath: null,
				content: "",
				dirty: false,
				status: "loading",
				errorMessage: null,
			});
		}
		if (isBinaryAxFileName(path)) {
			try {
				const file = await readAxFileBytes(path);
				if (
					readSeq === docReadSeqRef.current &&
					docBufferRef.current.selectedPath === path &&
					docEditRevRef.current === revAtSelect
				) {
					if (file) {
						setDocBuffer({
							selectedPath: path,
							ownerPath: path,
							content: `(바이너리 파일: ${file.fileName}, ${file.bytes.byteLength} bytes — 다운로드 버튼으로 원본 파일을 받을 수 있습니다.)`,
							dirty: false,
							status: "ready",
							errorMessage: null,
						});
					} else {
						setDocBuffer({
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
					readSeq === docReadSeqRef.current &&
					docBufferRef.current.selectedPath === path &&
					docEditRevRef.current === revAtSelect
				) {
					const msg = error instanceof Error ? error.message : String(error);
					setDocBuffer({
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
			return;
		}
		try {
			const text = await readAxDoc(path);
			if (
				readSeq === docReadSeqRef.current &&
				docBufferRef.current.selectedPath === path &&
				docEditRevRef.current === revAtSelect
			) {
				if (text !== null) {
					setDocBuffer({
						selectedPath: path,
						ownerPath: path,
						content: text,
						dirty: false,
						status: "ready",
						errorMessage: null,
					});
				} else {
					setDocBuffer({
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
				readSeq === docReadSeqRef.current &&
				docBufferRef.current.selectedPath === path &&
				docEditRevRef.current === revAtSelect
			) {
				const msg = error instanceof Error ? error.message : String(error);
				setDocBuffer({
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

	const handleSaveDoc = async () => {
		const buf = docBufferRef.current;
		if (!buf.selectedPath || !isBufferSaveableForPath(buf, buf.selectedPath)) {
			return;
		}
		const savePath = buf.selectedPath;
		const saveText = buf.content;
		const saveRev = docEditRevRef.current;
		try {
			await writeAxDoc(savePath, saveText);
		} catch (error) {
			setNotice(
				`저장 실패: ${savePath} — ${error instanceof Error ? error.message : String(error)} (초안은 유지됩니다. 다시 시도해 주세요.)`,
			);
			return;
		}
		if (isEditSnapshotCurrent("doc", savePath, saveRev)) {
			setDocBuffer({
				...docBufferRef.current,
				dirty: false,
			});
		}
		setNotice(`저장 완료: ${savePath}`);
		await refreshAll();
	};

	const handleCreateDoc = async (fileName: string) => {
		const relPath = `${AX_DOCS_DIR}/${fileName}`;
		const title = fileName.replace(/\.[^.]+$/, "");
		const initial = `# ${title}\n\n`;
		await writeAxDoc(relPath, initial);
		docReadSeqRef.current += 1;
		setDocBuffer({
			selectedPath: relPath,
			ownerPath: relPath,
			content: initial,
			dirty: false,
			status: "ready",
			errorMessage: null,
		});
		setNotice(`문서를 생성했습니다: ${fileName}`);
		await refreshAll();
	};

	const handleUploadDoc = async (file: File) => {
		const isBinary = isBinaryAxFileName(file.name);
		const payload = isBinary
			? new Uint8Array(await file.arrayBuffer())
			: await file.text();
		const uploaded = await uploadAxFile(file.name, payload, "docs");
		docReadSeqRef.current += 1;
		setDocBuffer({
			selectedPath: uploaded.path,
			ownerPath: uploaded.path,
			content: isBinary
				? `(바이너리 파일: ${uploaded.fileName}, ${uploaded.size} bytes — 다운로드 버튼으로 원본 파일을 받을 수 있습니다.)`
				: (payload as string),
			dirty: false,
			status: "ready",
			errorMessage: null,
		});
		setNotice(`원본 파일명으로 업로드 완료: ${uploaded.fileName}`);
		await refreshAll();
	};

	const handleDownloadDoc = async (path: string) => {
		const buf = docBufferRef.current;
		if (buf.dirty && isBufferSaveableForPath(buf, path)) {
			const saveRev = docEditRevRef.current;
			await writeAxDoc(path, buf.content);
			if (isEditSnapshotCurrent("doc", path, saveRev)) {
				setDocBuffer({
					...docBufferRef.current,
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

	const handleDeleteDoc = async (path: string) => {
		await deleteAxDoc(path);
		if (docBufferRef.current.selectedPath === path) {
			docReadSeqRef.current += 1;
			setDocBuffer(EMPTY_BUFFER);
		}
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
		const buf = docBufferRef.current;
		if (buf.dirty && isBufferSaveableForPath(buf, docPath)) {
			const saveRev = docEditRevRef.current;
			await writeAxDoc(docPath, buf.content);
			if (isEditSnapshotCurrent("doc", docPath, saveRev)) {
				setDocBuffer({
					...docBufferRef.current,
					dirty: false,
				});
			}
		}
		const created = await createWebPreviewFromDoc(docPath);
		vibeReadSeqRef.current += 1;
		setVibeBuffer({
			selectedPath: created.path,
			ownerPath: created.path,
			content: created.html,
			dirty: false,
			status: "ready",
			errorMessage: null,
		});
		setActiveTab("vibe");
		setNotice(`웹페이지 미리보기를 생성했습니다: ${created.path}`);
		await refreshAll();
	};

	const handleDocContentChange = (val: string) => {
		const cur = docBufferRef.current;
		if (
			!cur.selectedPath ||
			cur.status === "missing" ||
			cur.status === "error" ||
			isBinaryAxFileName(cur.selectedPath)
		) {
			return;
		}
		docEditRevRef.current += 1;
		setDocBuffer({
			selectedPath: cur.selectedPath,
			ownerPath: cur.selectedPath,
			content: val,
			dirty: true,
			status: "ready",
			errorMessage: null,
		});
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

	const handleSendCurrentScreenToNaia = () => {
		if (activeTab === "schedule") {
			emitPromptRequest(
				`[AX 대시보드 - 일정·알림] 현재 등록된 일정 ${allSchedules.length}건, 알림 대기 ${dueAlerts.length}건입니다. 오늘 일정을 요약하고 우선순위를 정리해 주세요.`,
			);
		} else if (activeTab === "docs" && selectedDocPath) {
			emitPromptRequest(
				`[AX 대시보드 - 문서·지식] 현재 열린 문서 \`${selectedDocPath}\`를 읽고 핵심 내용을 정리·보강해 주세요.`,
			);
		} else if (activeTab === "vibe" && selectedVibePath) {
			emitPromptRequest(
				`[AX 대시보드 - 웹 미리보기] 현재 열린 파일 \`${selectedVibePath}\`의 UI/동작을 개선할 수 있는 제안을 해 주세요.`,
			);
		} else {
			emitPromptRequest("[AX 대시보드] 현재 로컬 AX 워크스페이스 상태를 확인해 주세요.");
		}
	};

	const linkedSchedulesForDoc = useMemo(
		() =>
			selectedDocPath
				? allSchedules.filter((item) => item.docPath === selectedDocPath)
				: [],
		[allSchedules, selectedDocPath],
	);

	return (
		<div className="ax-dashboard" data-testid="ax-dashboard-root">
			<header className="ax-dashboard__header">
				<nav className="ax-dashboard__tabs" aria-label="AX 대시보드 탭">
					<button
						type="button"
						className={`ax-dashboard__tab${activeTab === "schedule" ? " ax-dashboard__tab--active" : ""}`}
						data-testid="ax-tab-schedule"
						onClick={() => setActiveTab("schedule")}
					>
						📅 일정·알림
						{dueAlerts.length > 0 && (
							<span className="ax-dashboard__badge" data-testid="ax-due-badge">
								{dueAlerts.length}
							</span>
						)}
					</button>
					<button
						type="button"
						className={`ax-dashboard__tab${activeTab === "docs" ? " ax-dashboard__tab--active" : ""}`}
						data-testid="ax-tab-docs"
						onClick={() => setActiveTab("docs")}
					>
						📄 문서·지식
					</button>
					<button
						type="button"
						className={`ax-dashboard__tab${activeTab === "vibe" ? " ax-dashboard__tab--active" : ""}`}
						data-testid="ax-tab-vibe"
						onClick={() => setActiveTab("vibe")}
					>
						🌐 웹 미리보기
					</button>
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
						<div key={`${alert.item.id}-${alert.occurrenceKey}`} className="ax-reminder-row">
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
				{activeTab === "schedule" && (
					<AxSchedulePanel
						items={visibleSchedules}
						docs={docs}
						scope={scheduleScope}
						onScopeChange={setScheduleScope}
						onUpsert={handleUpsertSchedule}
						onToggleStatus={handleToggleScheduleStatus}
						onDelete={handleDeleteSchedule}
						onOpenDoc={(path) => {
							setActiveTab(path.startsWith(`${AX_VIBE_DIR}/`) ? "vibe" : "docs");
							if (path.startsWith(`${AX_VIBE_DIR}/`)) {
								void handleSelectVibe(path);
							} else {
								void handleSelectDoc(path);
							}
						}}
						onRunWithNaia={(item) => {
							const docNote = item.docPath ? ` (연결 문서: \`${item.docPath}\`)` : "";
							emitPromptRequest(
								`일정 "${item.title}" (${item.start})${docNote}을(를) 실행하거나 관련 초안을 작성해 주세요.`,
							);
						}}
						onCheckRemindersNow={handleCheckRemindersNow}
						notificationPermission={notificationPermission}
						onRequestNotificationPermission={handleRequestNotificationPermission}
					/>
				)}

				{activeTab === "docs" && (
					<AxDocsPanel
						docs={docs}
						selectedPath={selectedDocPath}
						contentOwnerPath={docBuffer.ownerPath}
						contentStatus={docBuffer.status}
						contentError={docBuffer.errorMessage}
						content={docContent}
						dirty={docDirty}
						searchQuery={docQuery}
						linkedSchedules={linkedSchedulesForDoc}
						agentsMd={agentsMd}
						onSearchChange={setDocQuery}
						onSelectDoc={(path) => void handleSelectDoc(path)}
						onContentChange={handleDocContentChange}
						onSave={handleSaveDoc}
						onCreateDoc={handleCreateDoc}
						onUploadFile={handleUploadDoc}
						onDownloadDoc={handleDownloadDoc}
						onDeleteDoc={handleDeleteDoc}
						onReflectToAgentsMd={handleReflectToAgentsMd}
						onAskNaiaOrganize={(path) =>
							emitPromptRequest(
								`문서 \`${path}\`의 내용을 읽고 핵심 요약과 누락된 항목을 보강해 저장해 주세요. 완료 후 AGENTS.md 반영 여부도 알려주세요.`,
							)
						}
						onConvertToWebPreview={handleConvertDocToWebPreview}
					/>
				)}

				{activeTab === "vibe" && (
					<AxVibePreviewPanel
						files={vibeFiles}
						selectedPath={selectedVibePath}
						contentOwnerPath={vibeBuffer.ownerPath}
						contentStatus={vibeBuffer.status}
						contentError={vibeBuffer.errorMessage}
						content={vibeContent}
						dirty={vibeDirty}
						onSelectFile={(path) => void handleSelectVibe(path)}
						onContentChange={handleVibeContentChange}
						onSave={handleSaveVibe}
						onCreateHtml={handleCreateHtml}
						onUploadFile={handleUploadVibe}
						onDownloadFile={handleDownloadVibe}
						onDeleteFile={handleDeleteVibe}
						onRequestEditWithNaia={(path) =>
							emitPromptRequest(
								`\`${path}\` 파일을 읽고 더 깔끔하고 사용하기 쉽게 수정해 주세요.`,
							)
						}
					/>
				)}
			</div>
		</div>
	);
}
