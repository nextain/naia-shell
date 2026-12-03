import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { yaml } from "@codemirror/lang-yaml";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { html, xml } from "@codemirror/legacy-modes/mode/xml";
import { EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import {
	EditorView,
	keymap,
	lineNumbers,
	placeholder as cmPlaceholder,
} from "@codemirror/view";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

export type VibeEditorLanguage =
	| "html"
	| "xml"
	| "css"
	| "javascript"
	| "typescript"
	| "json"
	| "markdown"
	| "python"
	| "yaml"
	| "shell"
	| "plaintext";

export function detectVibeLanguage(filePath: string): VibeEditorLanguage {
	const name = filePath.split(/[\\/]/).pop() ?? filePath;
	const dot = name.lastIndexOf(".");
	if (dot < 0) return "plaintext";
	const ext = name.slice(dot + 1).toLowerCase();
	if (ext === "html" || ext === "htm") return "html";
	if (ext === "xml" || ext === "svg") return "xml";
	if (ext === "css" || ext === "scss" || ext === "less") return "css";
	if (ext === "js" || ext === "mjs" || ext === "cjs" || ext === "jsx") {
		return "javascript";
	}
	if (ext === "ts" || ext === "tsx") return "typescript";
	if (ext === "json") return "json";
	if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
	if (ext === "py") return "python";
	if (ext === "yaml" || ext === "yml") return "yaml";
	if (ext === "sh" || ext === "bash" || ext === "zsh") return "shell";
	return "plaintext";
}

export function getVibeLanguageExtension(filePath: string): Extension | null {
	const name = filePath.split(/[\\/]/).pop() ?? filePath;
	const dot = name.lastIndexOf(".");
	if (dot < 0) return null;
	const ext = name.slice(dot + 1).toLowerCase();
	if (ext === "html" || ext === "htm") return StreamLanguage.define(html);
	if (ext === "xml" || ext === "svg") return StreamLanguage.define(xml);
	if (ext === "css" || ext === "scss" || ext === "less") return css();
	if (
		ext === "js" ||
		ext === "mjs" ||
		ext === "cjs" ||
		ext === "jsx" ||
		ext === "ts" ||
		ext === "tsx"
	) {
		return javascript({
			typescript: ext === "ts" || ext === "tsx",
			jsx: ext === "jsx" || ext === "tsx",
		});
	}
	if (ext === "json") return json();
	if (ext === "md" || ext === "markdown" || ext === "mdx") return markdown();
	if (ext === "py") return python();
	if (ext === "yaml" || ext === "yml") return yaml();
	if (ext === "sh" || ext === "bash" || ext === "zsh") {
		return StreamLanguage.define(shell);
	}
	return null;
}

function isJsdomEnvironment(): boolean {
	if (typeof navigator !== "undefined" && /\bjsdom\b/i.test(navigator.userAgent)) {
		return true;
	}
	if (typeof document === "undefined") return true;
	if (
		typeof Range === "undefined" ||
		typeof Range.prototype.getClientRects !== "function"
	) {
		return true;
	}
	return false;
}

export interface AxVibeCodeEditorProps {
	filePath: string;
	value: string;
	placeholder?: string;
	readOnly?: boolean;
	onChange: (value: string) => void;
	onFormat?: () => void;
	onSave?: () => void;
}

export function AxVibeCodeEditor({
	filePath,
	value,
	placeholder,
	readOnly = false,
	onChange,
	onFormat,
	onSave,
}: AxVibeCodeEditorProps) {
	const language = detectVibeLanguage(filePath);
	const [useFallback, setUseFallback] = useState<boolean>(() =>
		isJsdomEnvironment(),
	);
	const hostRef = useRef<HTMLDivElement | null>(null);
	const viewRef = useRef<EditorView | null>(null);
	const syncingExternalRef = useRef(false);

	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const onFormatRef = useRef(onFormat);
	onFormatRef.current = onFormat;
	const onSaveRef = useRef(onSave);
	onSaveRef.current = onSave;
	const latestValueRef = useRef(value);
	latestValueRef.current = value;

	useEffect(() => {
		if (useFallback) return;
		const host = hostRef.current;
		if (!host) return;

		const langExt = getVibeLanguageExtension(filePath);
		const customKeymap = keymap.of([
			{
				key: "Shift-Alt-f",
				preventDefault: true,
				run: () => {
					onFormatRef.current?.();
					return true;
				},
			},
			{
				key: "Mod-s",
				preventDefault: true,
				run: () => {
					onSaveRef.current?.();
					return true;
				},
			},
		]);

		const extensions: Extension[] = [
			history(),
			customKeymap,
			keymap.of([...defaultKeymap, ...historyKeymap]),
			lineNumbers(),
			oneDark,
			EditorView.lineWrapping,
			EditorView.contentAttributes.of({
				"aria-label": "웹 미리보기 코드 편집기",
			}),
			EditorView.updateListener.of((update) => {
				if (!update.docChanged) return;
				if (syncingExternalRef.current) return;
				onChangeRef.current(update.state.doc.toString());
			}),
			...(placeholder ? [cmPlaceholder(placeholder)] : []),
			...(readOnly ? [EditorState.readOnly.of(true)] : []),
			...(langExt ? [langExt] : []),
		];

		let view: EditorView;
		try {
			view = new EditorView({
				state: EditorState.create({
					doc: latestValueRef.current,
					extensions,
				}),
				parent: host,
			});
		} catch {
			setUseFallback(true);
			return;
		}

		viewRef.current = view;
		return () => {
			view.destroy();
			viewRef.current = null;
		};
	}, [filePath, readOnly, placeholder, useFallback]);

	useEffect(() => {
		if (useFallback) return;
		const view = viewRef.current;
		if (!view) return;
		const currentDoc = view.state.doc.toString();
		if (currentDoc === value) return;
		const prevSel = view.state.selection.main;
		const nextAnchor = Math.min(prevSel.anchor, value.length);
		const nextHead = Math.min(prevSel.head, value.length);
		syncingExternalRef.current = true;
		try {
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: value },
				selection: { anchor: nextAnchor, head: nextHead },
			});
		} finally {
			syncingExternalRef.current = false;
		}
	}, [value, useFallback]);

	function handleFallbackKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
		if (e.shiftKey && e.altKey && e.key.toLowerCase() === "f") {
			e.preventDefault();
			onFormat?.();
			return;
		}
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
			e.preventDefault();
			onSave?.();
		}
	}

	return (
		<div
			className="ax-vibe-code-editor"
			data-testid="ax-vibe-code-editor"
			data-language={language}
		>
			{useFallback ? (
				<textarea
					className="ax-editor-textarea"
					aria-label="웹 미리보기 코드 편집기"
					placeholder={placeholder}
					readOnly={readOnly}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					onKeyDown={handleFallbackKeyDown}
				/>
			) : (
				<div className="ax-vibe-code-editor__host" ref={hostRef} />
			)}
		</div>
	);
}
