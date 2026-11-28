import { useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export interface DocEditorProps {
	content: string;
	dirty: boolean;
	splitPreview?: boolean;
	onChange: (value: string) => void;
	onSave: () => Promise<void>;
}

export function DocEditor({
	content,
	dirty,
	splitPreview = false,
	onChange,
	onSave,
}: DocEditorProps) {
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
				if (dirty) {
					e.preventDefault();
					void onSave();
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [dirty, onSave]);

	if (!splitPreview) {
		return (
			<textarea
				className="ax-editor-textarea"
				aria-label="문서 편집기"
				value={content}
				onChange={(e) => onChange(e.target.value)}
			/>
		);
	}

	return (
		<div className="ax-editor-split">
			<textarea
				className="ax-editor-textarea"
				aria-label="문서 편집기"
				value={content}
				onChange={(e) => onChange(e.target.value)}
			/>
			<div className="ax-markdown-preview ax-editor-split__preview">
				<ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
			</div>
		</div>
	);
}
