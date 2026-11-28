import { type ChangeEvent, useMemo, useRef, useState } from "react";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";
import { buildDocTreeFromEntries } from "../ax-opfs-adapter";
import {
	AX_DOCS_DIR,
	type AxAgentsMdSummary,
	type AxDocEntry,
	type AxScheduleItem,
	isDocReflectedInAgentsMd,
} from "../ax-store";
import type { LedgerCardItem } from "../work/work-ledger-view";
import { FileView } from "./FileView";
import { FolderGrid } from "./FolderGrid";
import { LinkedCardsPanel } from "./LinkedCardsPanel";
import { NotesPanel } from "./NotesPanel";
import { PanelResizer } from "./PanelResizer";
import type { DocNoteItem } from "./kinds";
import {
	NOTES_WIDTH_DEFAULT,
	NOTES_WIDTH_MAX,
	NOTES_WIDTH_MIN,
	TREE_WIDTH_DEFAULT,
	TREE_WIDTH_MAX,
	TREE_WIDTH_MIN,
} from "./panel-size";

export interface DocsViewProps {
	docs: AxDocEntry[];
	vibeFiles: AxDocEntry[];
	selectedPath: string | null;
	content: string;
	error: string | null;
	loading: boolean;
	dirty: boolean;
	searchQuery: string;
	linkedSchedules: AxScheduleItem[];
	linkedWorkCards: LedgerCardItem[];
	docNotes: DocNoteItem[];
	agentsMd: AxAgentsMdSummary;
	showVibePreview: boolean;
	selectedVibePath: string | null;
	vibeContent: string;
	vibeOwnerPath: string | null;
	vibeStatus: "idle" | "loading" | "ready" | "missing" | "error";
	vibeError: string | null;
	vibeDirty: boolean;
	onCloseVibePreview: () => void;
	onOpenVibePreview: () => void;
	onSelectVibe: (path: string) => void;
	onVibeContentChange: (value: string) => void;
	onSaveVibe: () => Promise<void>;
	onCreateVibe: (fileName: string) => Promise<void>;
	onUploadVibe: (file: File) => Promise<void>;
	onDownloadVibe: (path: string) => Promise<void>;
	onDeleteVibe: (path: string) => Promise<void>;
	onAskNaiaEditVibe: (path: string, content: string) => void;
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
	onAskSelection: (docPath: string, selection: string) => void;
	onAddDocNote: (docPath: string, quote: string, text: string) => Promise<void>;
	onToggleDocNoteDone: (docPath: string, noteId: string) => Promise<void>;
	onAskNaiaNote: (docPath: string, note: DocNoteItem) => void;
	onConvertToWebPreview: (docPath: string) => Promise<void>;
	onOpenWorkTab: () => void;
	onOpenScheduleTab: () => void;
}

export function DocsView(props: DocsViewProps) {
	const {
		docs,
		vibeFiles,
		selectedPath,
		content,
		error,
		loading,
		dirty,
		searchQuery,
		linkedSchedules,
		linkedWorkCards,
		docNotes,
		agentsMd,
		showVibePreview,
		selectedVibePath,
		vibeContent,
		vibeOwnerPath,
		vibeStatus,
		vibeError,
		vibeDirty,
		onCloseVibePreview,
		onOpenVibePreview,
		onSelectVibe,
		onVibeContentChange,
		onSaveVibe,
		onCreateVibe,
		onUploadVibe,
		onDownloadVibe,
		onDeleteVibe,
		onAskNaiaEditVibe,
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
		onAskSelection,
		onAddDocNote,
		onToggleDocNoteDone,
		onAskNaiaNote,
		onConvertToWebPreview,
		onOpenWorkTab,
		onOpenScheduleTab,
	} = props;

	const [creating, setCreating] = useState(false);
	const [newFileName, setNewFileName] = useState("");
	const [showAgentsDrawer, setShowAgentsDrawer] = useState(false);
	const [showFolderGrid, setShowFolderGrid] = useState(false);
	const [showNotesRail, setShowNotesRail] = useState(true);
	const [draftNoteQuote, setDraftNoteQuote] = useState("");
	const [treeWidth, setTreeWidth] = useState(TREE_WIDTH_DEFAULT);
	const [notesWidth, setNotesWidth] = useState(NOTES_WIDTH_DEFAULT);
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	const tree = useMemo(() => buildDocTreeFromEntries(docs), [docs]);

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

	if (showVibePreview) {
		return (
			<div className="ax-vibe-wrapper">
				<div className="ax-vibe-wrapper__bar">
					<button
						type="button"
						className="ax-btn"
						data-testid="ax-back-to-docs-btn"
						onClick={onCloseVibePreview}
					>
						← 문서로 돌아가기
					</button>
					<span className="ax-pill">opfs://naia-adk/work/vibe/</span>
				</div>
				<div className="ax-vibe-wrapper__body">
					<AxVibePreviewPanel
						files={vibeFiles}
						selectedPath={selectedVibePath}
						contentOwnerPath={vibeOwnerPath}
						contentStatus={vibeStatus}
						contentError={vibeError}
						content={vibeContent}
						dirty={vibeDirty}
						onSelectFile={onSelectVibe}
						onContentChange={onVibeContentChange}
						onSave={onSaveVibe}
						onCreateHtml={onCreateVibe}
						onUploadFile={onUploadVibe}
						onDownloadFile={onDownloadVibe}
						onDeleteFile={onDeleteVibe}
						onRequestEditWithNaia={onAskNaiaEditVibe}
					/>
				</div>
			</div>
		);
	}

	return (
		<div className="ax-docs-layout" data-testid="ax-docs-panel">
			<aside
				className="ax-sidebar"
				style={{ width: `${treeWidth}px`, minWidth: `${TREE_WIDTH_MIN}px` }}
			>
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
					<div className="ax-sidebar__row">
						<button
							type="button"
							className={`ax-btn${showFolderGrid ? " ax-btn--primary" : ""}`}
							style={{ flex: 1 }}
							onClick={() => setShowFolderGrid((v) => !v)}
						>
							{showFolderGrid ? "문서 보기" : "폴더 보기"}
						</button>
						<button
							type="button"
							className="ax-btn"
							data-testid="ax-open-vibe-btn"
							onClick={onOpenVibePreview}
						>
							웹 산출물 ({vibeFiles.length})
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
									className={`ax-file-item${selectedPath === doc.path && !showFolderGrid ? " ax-file-item--active" : ""}`}
									data-testid={`ax-doc-item-${doc.name}`}
									onClick={() => {
										setShowFolderGrid(false);
										onSelectDoc(doc.path);
									}}
								>
									<span className="ax-file-item__name">
										<span>{doc.name}</span>
										{reflected && (
											<span
												className="ax-pill ax-pill--ok"
												title="AGENTS.md 반영됨"
											>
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

			<PanelResizer
				label="문서 목록 너비 조절"
				value={treeWidth}
				min={TREE_WIDTH_MIN}
				max={TREE_WIDTH_MAX}
				onChange={setTreeWidth}
				onReset={() => setTreeWidth(TREE_WIDTH_DEFAULT)}
			/>

			<section className="ax-main">
				{showFolderGrid ? (
					<FolderGrid
						folderPath={AX_DOCS_DIR}
						nodes={tree}
						onOpenFolder={() => {}}
						onOpenFile={(path) => {
							setShowFolderGrid(false);
							onSelectDoc(path);
						}}
					/>
				) : selectedPath ? (
					<FileView
						selectedPath={selectedPath}
						content={content}
						error={error}
						loading={loading}
						dirty={dirty}
						tree={tree}
						linkedSchedules={linkedSchedules}
						agentsMd={agentsMd}
						onOpenDoc={onSelectDoc}
						onContentChange={onContentChange}
						onSave={onSave}
						onDownloadDoc={onDownloadDoc}
						onDeleteDoc={onDeleteDoc}
						onReflectToAgentsMd={onReflectToAgentsMd}
						onAskNaiaOrganize={onAskNaiaOrganize}
						onAskSelection={onAskSelection}
						onAddSelectionNote={(quote) => {
							setDraftNoteQuote(quote);
							setShowNotesRail(true);
						}}
						onConvertToWebPreview={onConvertToWebPreview}
					/>
				) : (
					<div className="ax-empty">
						좌측에서 문서를 선택하거나 파일을 업로드하세요. 업로드한 파일은 원본
						파일명 그대로 저장됩니다.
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
						<div className="ax-dashboard__actions">
							<button
								type="button"
								className="ax-btn"
								onClick={() => setShowNotesRail((v) => !v)}
							>
								{showNotesRail ? "메모 패널 숨김" : "메모 패널 열기"}
							</button>
							<button
								type="button"
								className="ax-btn"
								onClick={() => setShowAgentsDrawer((v) => !v)}
							>
								{showAgentsDrawer ? "접기" : "AGENTS.md 내용 보기"}
							</button>
						</div>
					</div>
					{showAgentsDrawer && (
						<pre>{agentsMd.exists ? agentsMd.content : "(내용 없음)"}</pre>
					)}
				</div>
			</section>

			{selectedPath && showNotesRail && (
				<>
					<PanelResizer
						label="문서 메모 너비 조절"
						value={notesWidth}
						min={NOTES_WIDTH_MIN}
						max={NOTES_WIDTH_MAX}
						direction={-1}
						onChange={setNotesWidth}
						onReset={() => setNotesWidth(NOTES_WIDTH_DEFAULT)}
					/>
					<aside
						className="ax-notes-rail"
						style={{ width: `${notesWidth}px`, minWidth: `${NOTES_WIDTH_MIN}px` }}
					>
						<LinkedCardsPanel
							docPath={selectedPath}
							linkedWorkCards={linkedWorkCards}
							linkedSchedules={linkedSchedules}
							onOpenWorkTab={onOpenWorkTab}
							onOpenScheduleTab={onOpenScheduleTab}
						/>
						<NotesPanel
							docPath={selectedPath}
							notes={docNotes}
							draftQuote={draftNoteQuote}
							onClearDraftQuote={() => setDraftNoteQuote("")}
							onAddNote={(quote, text) => onAddDocNote(selectedPath, quote, text)}
							onToggleNoteDone={(noteId) =>
								onToggleDocNoteDone(selectedPath, noteId)
							}
							onAskNaiaNote={(note) => onAskNaiaNote(selectedPath, note)}
						/>
					</aside>
				</>
			)}
		</div>
	);
}
