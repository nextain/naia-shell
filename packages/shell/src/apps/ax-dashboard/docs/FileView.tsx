import { useState } from "react";
import {
	type AxAgentsMdSummary,
	type AxScheduleItem,
	isAxHwpFileName,
	isBinaryAxFileName,
	isDocReflectedInAgentsMd,
} from "../ax-store";
import { DocEditor } from "./DocEditor";
import { DocMarkdown } from "./DocMarkdown";
import { copyTextToClipboard } from "./clipboard";
import type { DocTreeNode } from "./markdown";

export interface FileViewProps {
	selectedPath: string;
	content: string;
	error: string | null;
	loading: boolean;
	dirty: boolean;
	tree: DocTreeNode[];
	linkedSchedules: AxScheduleItem[];
	agentsMd: AxAgentsMdSummary;
	onOpenDoc: (path: string) => void;
	onContentChange: (value: string) => void;
	onSave: () => Promise<void>;
	onDownloadDoc: (path: string) => Promise<void>;
	onDeleteDoc: (path: string) => Promise<void>;
	onReflectToAgentsMd: (docPath: string) => Promise<void>;
	onAskNaiaOrganize: (docPath: string, content: string) => void;
	onAskSelection: (docPath: string, selection: string) => void;
	onAddSelectionNote?: (selection: string) => void;
	onConvertToWebPreview: (docPath: string) => Promise<void>;
}

export function FileView({
	selectedPath,
	content,
	error,
	loading,
	dirty,
	tree,
	linkedSchedules,
	agentsMd,
	onOpenDoc,
	onContentChange,
	onSave,
	onDownloadDoc,
	onDeleteDoc,
	onReflectToAgentsMd,
	onAskNaiaOrganize,
	onAskSelection,
	onAddSelectionNote,
	onConvertToWebPreview,
}: FileViewProps) {
	const [viewMode, setViewMode] = useState<"edit" | "preview" | "split">("edit");
	const [copied, setCopied] = useState(false);

	const readOnly = isBinaryAxFileName(selectedPath);
	const isHangul = isAxHwpFileName(selectedPath);
	const selectedName = selectedPath.split("/").pop() ?? selectedPath;
	const selectedReflected = isDocReflectedInAgentsMd(
		selectedPath,
		selectedName,
		agentsMd,
	);

	async function handleCopy() {
		const ok = await copyTextToClipboard(content);
		if (ok) {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1500);
		}
	}

	return (
		<div className="ax-file-view" data-testid="ax-file-view">
			<div className="ax-main__toolbar">
				<div className="ax-file-view__meta">
					<strong>{selectedName}</strong>{" "}
					<span className="ax-pill">{selectedPath}</span>{" "}
					{readOnly && <span className="ax-pill">읽기 전용</span>}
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
					{!readOnly && !loading && !error && (
						<>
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
								className={`ax-btn${viewMode === "split" ? " ax-btn--primary" : ""}`}
								onClick={() =>
									setViewMode((m) => (m === "split" ? "edit" : "split"))
								}
							>
								분할
							</button>
							<button
								type="button"
								className="ax-btn ax-btn--primary"
								disabled={!dirty}
								onClick={() => void onSave()}
							>
								{dirty ? "저장 *" : "저장됨"}
							</button>
						</>
					)}
					{!loading && !error && content && (
						<button type="button" className="ax-btn" onClick={() => void handleCopy()}>
							{copied ? "복사됨" : "복사"}
						</button>
					)}
					<button
						type="button"
						className="ax-btn"
						disabled={loading || Boolean(error) || (readOnly && !isHangul)}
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
					{!readOnly && !loading && !error && (
						<button
							type="button"
							className="ax-btn"
							data-testid="ax-doc-to-web-btn"
							onClick={() => void onConvertToWebPreview(selectedPath)}
						>
							웹페이지로 만들기
						</button>
					)}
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
				{loading ? (
					<p role="status">문서를 읽는 중입니다.</p>
				) : error ? (
					<p role="alert">{error}</p>
				) : !readOnly && (viewMode === "edit" || viewMode === "split") ? (
					<DocEditor
						content={content}
						dirty={dirty}
						splitPreview={viewMode === "split"}
						onChange={onContentChange}
						onSave={onSave}
					/>
				) : (
					<DocMarkdown
						docPath={selectedPath}
						content={content}
						tree={tree}
						onOpenDoc={onOpenDoc}
						onAskSelection={(quote) => onAskSelection(selectedPath, quote)}
						onAddSelectionNote={onAddSelectionNote}
					/>
				)}
			</div>
		</div>
	);
}
