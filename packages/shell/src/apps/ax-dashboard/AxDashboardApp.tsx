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
	const [selectedDocPath, setSelectedDocPath] = useState<string | null>(null);
	const [docContent, setDocContent] = useState("");
	const [docDirty, setDocDirty] = useState(false);
	const [selectedVibePath, setSelectedVibePath] = useState<string | null>(null);
	const [vibeContent, setVibeContent] = useState("");
	const [vibeDirty, setVibeDirty] = useState(false);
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
	const docDirtyRef = useRef(docDirty);
	const vibeDirtyRef = useRef(vibeDirty);
	docDirtyRef.current = docDirty;
	vibeDirtyRef.current = vibeDirty;
	// Edit revision counters: only the save whose snapshot (path + revision) is
	// still current may clear the dirty flag, so keystrokes typed mid-save are
	// never marked as saved nor overwritten by a stale re-read.
	const docEditRevRef = useRef(0);
	const vibeEditRevRef = useRef(0);
	const selectedDocPathRef = useRef(selectedDocPath);
	const selectedVibePathRef = useRef(selectedVibePath);
	selectedDocPathRef.current = selectedDocPath;
	selectedVibePathRef.current = selectedVibePath;
	// Read generation counters: only the latest selection (or auto-select) read
	// may apply its result, so a late response for file A never overwrites the
	// editor showing file B or text typed while the read was in flight.
	const docReadSeqRef = useRef(0);
	const vibeReadSeqRef = useRef(0);
	const isEditSnapshotCurrent = (
		kind: "doc" | "vibe",
		path: string,
		rev: number,
	) =>
		kind === "vibe"
			? selectedVibePathRef.current === path &&
				vibeEditRevRef.current === rev
			: selectedDocPathRef.current === path && docEditRevRef.current === rev;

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

		if (selectedDocPath) {
			if (!docDirtyRef.current && !isBinaryAxFileName(selectedDocPath)) {
				const readPath = selectedDocPath;
				const readRev = docEditRevRef.current;
				const text = await readAxDoc(readPath);
				if (
					text !== null &&
					isEditSnapshotCurrent("doc", readPath, readRev) &&
					!docDirtyRef.current
				) {
					setDocContent(text);
				}
			}
		} else if (docList.length > 0) {
			const first = docList[0].path;
			const readSeq = ++docReadSeqRef.current;
			const revBefore = docEditRevRef.current;
			setSelectedDocPath(first);
			if (isBinaryAxFileName(first)) {
				setDocContent(
					`(바이너리 파일: ${docList[0].name}, ${docList[0].size} bytes — 다운로드 버튼으로 원본 파일을 받을 수 있습니다.)`,
				);
				setDocDirty(false);
			} else {
				const text = await readAxDoc(first);
				if (
					text !== null &&
					readSeq === docReadSeqRef.current &&
					selectedDocPathRef.current === first &&
					docEditRevRef.current === revBefore
				) {
					setDocContent(text);
					setDocDirty(false);
				}
			}
		}

		if (selectedVibePath) {
			if (!vibeDirtyRef.current) {
				const readPath = selectedVibePath;
				const readRev = vibeEditRevRef.current;
				const text = await readAxDoc(readPath);
				if (
					text !== null &&
					isEditSnapshotCurrent("vibe", readPath, readRev) &&
					!vibeDirtyRef.current
				) {
					setVibeContent(text);
				}
			}
		} else if (vibeList.length > 0) {
			const first = vibeList[0].path;
			const readSeq = ++vibeReadSeqRef.current;
			const revBefore = vibeEditRevRef.current;
			setSelectedVibePath(first);
			const text = await readAxDoc(first);
			if (
				text !== null &&
				readSeq === vibeReadSeqRef.current &&
				selectedVibePathRef.current === first &&
				vibeEditRevRef.current === revBefore
			) {
				setVibeContent(text);
				setVibeDirty(false);
			}
		}
	}, [
		scheduleScope,
		docQuery,
		selectedDocPath,
		selectedVibePath,
		fireBrowserNotifications,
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
		const readSeq = ++docReadSeqRef.current;
		const revAtSelect = docEditRevRef.current;
		setSelectedDocPath(path);
		if (isBinaryAxFileName(path)) {
			const file = await readAxFileBytes(path);
			if (
				readSeq === docReadSeqRef.current &&
				selectedDocPathRef.current === path &&
				docEditRevRef.current === revAtSelect
			) {
				setDocContent(
					file
						? `(바이너리 파일: ${file.fileName}, ${file.bytes.byteLength} bytes — 다운로드 버튼으로 원본 파일을 받을 수 있습니다.)`
						: "",
				);
				setDocDirty(false);
			}
			return;
		}
		const text = await readAxDoc(path);
		if (
			text !== null &&
			readSeq === docReadSeqRef.current &&
			selectedDocPathRef.current === path &&
			docEditRevRef.current === revAtSelect
		) {
			setDocContent(text);
			setDocDirty(false);
		}
	};

	const handleSaveDoc = async () => {
		if (!selectedDocPath || isBinaryAxFileName(selectedDocPath)) return;
		const savePath = selectedDocPath;
		const saveText = docContent;
		const saveRev = docEditRevRef.current;
		try {
			await writeAxDoc(savePath, saveText);
		} catch (error) {
			setNotice(
				`저장 실패: ${savePath} — ${error instanceof Error ? error.message : String(error)} (초안은 유지됩니다. 다시 시도해 주세요.)`,
			);
			return;
		}
		if (isEditSnapshotCurrent("doc", savePath, saveRev)) setDocDirty(false);
		setNotice(`저장 완료: ${savePath}`);
		await refreshAll();
	};

	const handleCreateDoc = async (fileName: string) => {
		const relPath = `${AX_DOCS_DIR}/${fileName}`;
		const title = fileName.replace(/\.[^.]+$/, "");
		await writeAxDoc(relPath, `# ${title}\n\n`);
		setSelectedDocPath(relPath);
		setDocContent(`# ${title}\n\n`);
		setDocDirty(false);
		setNotice(`문서를 생성했습니다: ${fileName}`);
		await refreshAll();
	};

	const handleUploadDoc = async (file: File) => {
		const isBinary = isBinaryAxFileName(file.name);
		const payload = isBinary
			? new Uint8Array(await file.arrayBuffer())
			: await file.text();
		const uploaded = await uploadAxFile(file.name, payload, "docs");
		setSelectedDocPath(uploaded.path);
		setDocContent(
			isBinary
				? `(바이너리 파일: ${uploaded.fileName}, ${uploaded.size} bytes — 다운로드 버튼으로 원본 파일을 받을 수 있습니다.)`
				: (payload as string),
		);
		setDocDirty(false);
		setNotice(`원본 파일명으로 업로드 완료: ${uploaded.fileName}`);
		await refreshAll();
	};

	const handleDownloadDoc = async (path: string) => {
		if (docDirty && selectedDocPath === path && !isBinaryAxFileName(path)) {
			const saveRev = docEditRevRef.current;
			await writeAxDoc(path, docContent);
			if (isEditSnapshotCurrent("doc", path, saveRev)) setDocDirty(false);
		}
		const downloaded = await downloadAxFile(path);
		setNotice(`다운로드 시작: ${downloaded.fileName} (${downloaded.size} bytes)`);
	};

	const handleDeleteDoc = async (path: string) => {
		await deleteAxDoc(path);
		if (selectedDocPath === path) {
			setSelectedDocPath(null);
			setDocContent("");
			setDocDirty(false);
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
		if (docDirty && selectedDocPath === docPath) {
			const saveRev = docEditRevRef.current;
			await writeAxDoc(docPath, docContent);
			if (isEditSnapshotCurrent("doc", docPath, saveRev)) setDocDirty(false);
		}
		const created = await createWebPreviewFromDoc(docPath);
		setSelectedVibePath(created.path);
		setVibeContent(created.html);
		setVibeDirty(false);
		setActiveTab("vibe");
		setNotice(`웹페이지 미리보기를 생성했습니다: ${created.path}`);
		await refreshAll();
	};

	const handleDocContentChange = (val: string) => {
		docEditRevRef.current += 1;
		setDocContent(val);
		setDocDirty(true);
	};

	const handleVibeContentChange = (val: string) => {
		vibeEditRevRef.current += 1;
		setVibeContent(val);
		setVibeDirty(true);
	};

	const handleSelectVibe = async (path: string) => {
		const readSeq = ++vibeReadSeqRef.current;
		const revAtSelect = vibeEditRevRef.current;
		setSelectedVibePath(path);
		const text = await readAxDoc(path);
		if (
			text !== null &&
			readSeq === vibeReadSeqRef.current &&
			selectedVibePathRef.current === path &&
			vibeEditRevRef.current === revAtSelect
		) {
			setVibeContent(text);
			setVibeDirty(false);
		}
	};

	const handleSaveVibe = async () => {
		if (!selectedVibePath) return;
		const savePath = selectedVibePath;
		const saveText = vibeContent;
		const saveRev = vibeEditRevRef.current;
		try {
			await writeAxDoc(savePath, saveText);
		} catch (error) {
			setNotice(
				`저장 실패: ${savePath} — ${error instanceof Error ? error.message : String(error)} (초안은 유지됩니다. 다시 시도해 주세요.)`,
			);
			return;
		}
		if (isEditSnapshotCurrent("vibe", savePath, saveRev)) setVibeDirty(false);
		setNotice(`저장 완료: ${savePath}`);
		await refreshAll();
	};

	const handleCreateHtml = async (fileName: string) => {
		const relPath = `${AX_VIBE_DIR}/${fileName}`;
		await writeAxDoc(relPath, DEFAULT_HTML_TEMPLATE);
		setSelectedVibePath(relPath);
		setVibeContent(DEFAULT_HTML_TEMPLATE);
		setVibeDirty(false);
		setNotice(`HTML 파일을 생성했습니다: ${fileName}`);
		await refreshAll();
	};

	const handleUploadVibe = async (file: File) => {
		const isBinary = isBinaryAxFileName(file.name);
		const payload = isBinary
			? new Uint8Array(await file.arrayBuffer())
			: await file.text();
		const uploaded = await uploadAxFile(file.name, payload, "vibe");
		setSelectedVibePath(uploaded.path);
		setVibeContent(
			isBinary
				? `(바이너리 파일: ${uploaded.fileName}, ${uploaded.size} bytes)`
				: (payload as string),
		);
		setVibeDirty(false);
		setNotice(`원본 파일명으로 업로드 완료: ${uploaded.fileName}`);
		await refreshAll();
	};

	const handleDownloadVibe = async (path: string) => {
		if (vibeDirty && selectedVibePath === path && !isBinaryAxFileName(path)) {
			const saveRev = vibeEditRevRef.current;
			await writeAxDoc(path, vibeContent);
			if (isEditSnapshotCurrent("vibe", path, saveRev)) setVibeDirty(false);
		}
		const downloaded = await downloadAxFile(path);
		setNotice(`다운로드 시작: ${downloaded.fileName} (${downloaded.size} bytes)`);
	};

	const handleDeleteVibe = async (path: string) => {
		await deleteAxDoc(path);
		if (selectedVibePath === path) {
			setSelectedVibePath(null);
			setVibeContent("");
			setVibeDirty(false);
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
