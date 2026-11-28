import { type ChangeEvent, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
	AX_DOCS_DIR,
	type AxAgentsMdSummary,
	type AxDocEntry,
	type AxScheduleItem,
	isDocReflectedInAgentsMd,
} from "./ax-store";

interface AxDocsPanelProps {
	docs: AxDocEntry[];
	selectedPath: string | null;
	contentOwnerPath?: string | null;
	contentStatus?: "idle" | "loading" | "ready" | "missing" | "error";
	contentError?: string | null;
	content: string;
	dirty: boolean;
	searchQuery: string;
	linkedSchedules: AxScheduleItem[];
	agentsMd: AxAgentsMdSummary;
	onSearchChange: (q: string) => void;
	onSelectDoc: (path: string) => void;
	onContentChange: (value: string) => void;
	onSave: () => Promise<void>;
	onCreateDoc: (fileName: string) => Promise<void>;
	onUploadFile: (file: File) => Promise<void>;
	onDownloadDoc: (path: string) => Promise<void>;
	onDeleteDoc: (path: string) => Promise<void>;
	onReflectToAgentsMd: (docPath: string) => Promise<void>;
	onAskNaiaOrganize: (docPath: string, content: string) => void;
	onConvertToWebPreview: (docPath: string) => Promise<void>;
}

export function AxDocsPanel({
	docs,
	selectedPath,
	contentOwnerPath,
	contentStatus = "ready",
	contentError = null,
	content,
	dirty,
	searchQuery,
	linkedSchedules,
	agentsMd,
	onSearchChange,
	onSelectDoc,
	onContentChange,
	onSave,
	onCreateDoc,
	onUploadFile,
	onDownloadDoc,
	onDeleteDoc,
	onReflectToAgentsMd,
	onAskNaiaOrganize,
	onConvertToWebPreview,
}: AxDocsPanelProps) {
	const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");
	const [creating, setCreating] = useState(false);
	const [newFileName, setNewFileName] = useState("");
	const [showAgentsDrawer, setShowAgentsDrawer] = useState(false);
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	const isOwnerReady =
		selectedPath !== null &&
		(contentOwnerPath === undefined || contentOwnerPath === selectedPath) &&
		contentStatus === "ready";
	const canSave = dirty && isOwnerReady;

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
				if (selectedPath && canSave) {
					e.preventDefault();
					void onSave();
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [selectedPath, canSave, onSave]);

	async function handleCreateSubmit(e: React.FormEvent) {
		e.preventDefault();
		const trimmed = newFileName.trim();
		if (!trimmed) return;
		const finalName = trimmed.includes(".") ? trimmed : `${trimmed}.md`;
		await onCreateDoc(finalName);
		setNewFileName("");
		setCreating(false);
	}

	async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
		const files = e.target.files;
		if (!files || files.length === 0) return;
		for (const file of Array.from(files)) {
			await onUploadFile(file);
		}
		e.target.value = "";
	}

	const selectedName = selectedPath?.split("/").pop() ?? "";
	const selectedReflected =
		selectedPath !== null &&
		isDocReflectedInAgentsMd(selectedPath, selectedName, agentsMd);

	return (
		<div className="ax-split" data-testid="ax-docs-panel">
			<aside className="ax-sidebar">
				<div className="ax-sidebar__controls">
					<input
						type="search"
						className="ax-input"
						placeholder="문서 이름·본문 검색..."
						value={searchQuery}
						onChange={(e) => onSearchChange(e.target.value)}
					/>
					<div className="ax-sidebar__row">
						<button
							type="button"
							className="ax-btn ax-btn--primary"
							style={{ flex: 1 }}
							data-testid="ax-upload-doc-btn"
							onClick={() => fileInputRef.current?.click()}
						>
							⬆ 파일 업로드
						</button>
						<button
							type="button"
							className="ax-btn"
							data-testid="ax-new-doc-btn"
							onClick={() => setCreating((v) => !v)}
						>
							+ 새 문서
						</button>
					</div>
					<input
						ref={fileInputRef}
						type="file"
						className="ax-hidden-input"
						data-testid="ax-upload-doc-input"
						multiple
						onChange={(e) => void handleFileChange(e)}
					/>
					{creating && (
						<form onSubmit={handleCreateSubmit} className="ax-sidebar__row">
							<input
								className="ax-input"
								placeholder="파일명 (예: 회의록.md)"
								value={newFileName}
								onChange={(e) => setNewFileName(e.target.value)}
							/>
							<button type="submit" className="ax-btn ax-btn--primary">
								생성
							</button>
						</form>
					)}
				</div>

				<div className="ax-sidebar__list">
					{docs.length === 0 ? (
						<div className="ax-empty">
							<code>{AX_DOCS_DIR}/</code>에 문서가 없습니다.
						</div>
					) : (
						docs.map((doc) => {
							const reflected = isDocReflectedInAgentsMd(
								doc.path,
								doc.name,
								agentsMd,
							);
							return (
								<button
									key={doc.path}
									type="button"
									className={`ax-file-item${selectedPath === doc.path ? " ax-file-item--active" : ""}`}
									data-testid={`ax-doc-item-${doc.name}`}
									onClick={() => onSelectDoc(doc.path)}
								>
									<span className="ax-file-item__name">
										<span>{doc.name}</span>
										{reflected && (
											<span className="ax-pill ax-pill--ok" title="AGENTS.md 반영됨">
												AGENTS
											</span>
										)}
									</span>
									<span className="ax-file-item__meta">
										{doc.preview || "(빈 문서)"}
									</span>
								</button>
							);
						})
					)}
				</div>
			</aside>

			<section className="ax-main">
				{selectedPath ? (
					<>
						<div className="ax-main__toolbar">
							<div>
								<strong>{selectedName}</strong>{" "}
								<span className="ax-pill">{selectedPath}</span>{" "}
								{selectedReflected ? (
									<span className="ax-pill ax-pill--ok">AGENTS.md 반영됨</span>
								) : (
									<span className="ax-pill ax-pill--warn">AGENTS.md 미반영</span>
								)}
								{linkedSchedules.length > 0 && (
									<span className="ax-pill">
										연결 일정 {linkedSchedules.length}건
									</span>
								)}
							</div>

							<div className="ax-dashboard__actions">
								<button
									type="button"
									className="ax-btn"
									onClick={() =>
										setViewMode((m) => (m === "edit" ? "preview" : "edit"))
									}
								>
									{viewMode === "edit" ? "미리보기" : "편집"}
								</button>
								<button
									type="button"
									className="ax-btn ax-btn--primary"
									disabled={!canSave}
									onClick={() => void onSave()}
								>
									{canSave ? "저장 *" : "저장됨"}
								</button>
								<button
									type="button"
									className="ax-btn"
									onClick={() => onAskNaiaOrganize(selectedPath, content)}
								>
									나이아에게 정리·보강 요청
								</button>
								<button
									type="button"
									className="ax-btn"
									data-testid="ax-reflect-agents-btn"
									onClick={() => void onReflectToAgentsMd(selectedPath)}
								>
									AGENTS.md 반영
								</button>
								<button
									type="button"
									className="ax-btn"
									data-testid="ax-doc-to-web-btn"
									onClick={() => void onConvertToWebPreview(selectedPath)}
								>
									웹페이지로 만들기
								</button>
								<button
									type="button"
									className="ax-btn"
									data-testid="ax-doc-download-btn"
									onClick={() => void onDownloadDoc(selectedPath)}
								>
									⬇ 다운로드
								</button>
								<button
									type="button"
									className="ax-btn ax-btn--danger"
									onClick={() => void onDeleteDoc(selectedPath)}
								>
									삭제
								</button>
							</div>
						</div>

						<div className="ax-main__content">
							{contentStatus === "missing" || contentStatus === "error" ? (
								<div className="ax-empty" data-testid="ax-doc-load-error">
									{contentError || "문서를 불러올 수 없습니다."}
								</div>
							) : viewMode === "edit" ? (
								<textarea
									className="ax-editor-textarea"
									aria-label="문서 편집기"
									placeholder={
										!isOwnerReady ? "문서를 불러오는 중..." : undefined
									}
									value={isOwnerReady ? content : ""}
									onChange={(e) => onContentChange(e.target.value)}
								/>
							) : !isOwnerReady ? (
								<div className="ax-empty" data-testid="ax-doc-loading">
									문서를 불러오는 중...
								</div>
							) : (
								<div className="ax-markdown-preview">
									<ReactMarkdown remarkPlugins={[remarkGfm]}>
										{content}
									</ReactMarkdown>
								</div>
							)}
						</div>
					</>
				) : (
					<div className="ax-empty">
						좌측에서 문서를 선택하거나 파일을 업로드하세요. 업로드한 파일은 원본 파일명 그대로 저장됩니다.
					</div>
				)}

				<div className="ax-agents-drawer">
					<div className="ax-reminder-row">
						<span>
							<strong>AGENTS.md 반영 현황</strong>:{" "}
							{agentsMd.exists
								? `참조 문서 ${agentsMd.referencedPaths.length}건`
								: "아직 AGENTS.md 없음 (문서 반영 시 자동 생성)"}
						</span>
						<button
							type="button"
							className="ax-btn"
							onClick={() => setShowAgentsDrawer((v) => !v)}
						>
							{showAgentsDrawer ? "접기" : "AGENTS.md 내용 보기"}
						</button>
					</div>
					{showAgentsDrawer && (
						<pre>{agentsMd.exists ? agentsMd.content : "(내용 없음)"}</pre>
					)}
				</div>
			</section>
		</div>
	);
}
