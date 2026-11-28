import { type FileKind, formatFileSize, inferKindFromPath } from "./kinds";
import type { DocTreeNode } from "./markdown";

const KIND_LABELS: Record<FileKind, string> = {
	doc: "문서",
	image: "이미지",
	video: "동영상",
	audio: "오디오",
	pdf: "PDF",
	text: "텍스트",
	other: "파일",
};

export interface FolderGridProps {
	folderPath: string;
	nodes: DocTreeNode[];
	onOpenFolder: (path: string) => void;
	onOpenFile: (path: string) => void;
}

export function FolderGrid({
	folderPath,
	nodes,
	onOpenFolder,
	onOpenFile,
}: FolderGridProps) {
	return (
		<div className="ax-folder-grid" data-testid="ax-folder-grid">
			<div className="ax-folder-grid__header">
				<strong>{folderPath || "work/docs"}</strong>
				<span className="ax-pill">{nodes.length}개 항목</span>
			</div>
			{nodes.length === 0 ? (
				<div className="ax-empty">이 폴더에 항목이 없습니다.</div>
			) : (
				<div className="ax-folder-grid__cards">
					{nodes.map((node) => {
						const isDir = node.type === "directory";
						const kind = isDir ? "other" : inferKindFromPath(node.path, node.kind);
						return (
							<button
								key={node.path}
								type="button"
								className="ax-folder-card"
								onClick={() =>
									isDir ? onOpenFolder(node.path) : onOpenFile(node.path)
								}
							>
								<div className="ax-folder-card__top">
									<span>{isDir ? "📁" : "📄"}</span>
									<span className="ax-pill">
										{isDir ? "폴더" : KIND_LABELS[kind]}
									</span>
								</div>
								<div className="ax-folder-card__name">{node.name}</div>
								<div className="ax-folder-card__meta">
									{isDir
										? `${node.children?.length ?? 0}개 항목`
										: formatFileSize(node.size)}
								</div>
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}
