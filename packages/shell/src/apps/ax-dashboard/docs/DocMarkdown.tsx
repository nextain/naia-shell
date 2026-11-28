import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
	type DocTreeNode,
	WIKI_HREF_PREFIX,
	convertWikiLinks,
	findWikiTarget,
	resolveRelativePath,
	splitFrontmatter,
} from "./markdown";
import {
	computeMemoButtonPosition,
	isTouchSelectionMode,
} from "./selection-popup";

export interface DocMarkdownProps {
	docPath: string;
	content: string;
	tree: DocTreeNode[];
	onOpenDoc: (path: string) => void;
	onAskSelection?: (selectionText: string) => void;
	onAddSelectionNote?: (selectionText: string) => void;
}

interface SelectionPopupState {
	text: string;
	top: number;
	left: number;
}

export function DocMarkdown({
	docPath,
	content,
	tree,
	onOpenDoc,
	onAskSelection,
	onAddSelectionNote,
}: DocMarkdownProps) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const lastPointerTypeRef = useRef<string | null>(null);
	const [popup, setPopup] = useState<SelectionPopupState | null>(null);

	const { meta, body } = useMemo(() => splitFrontmatter(content), [content]);
	const processedBody = useMemo(() => convertWikiLinks(body), [body]);

	const readSelection = useCallback(() => {
		const root = containerRef.current;
		if (!root || typeof window === "undefined") return;
		const sel = window.getSelection();
		if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
			setPopup(null);
			return;
		}
		const text = sel.toString().trim();
		if (!text) {
			setPopup(null);
			return;
		}
		const range = sel.getRangeAt(0);
		if (!root.contains(range.commonAncestorContainer)) {
			setPopup(null);
			return;
		}
		const rects = range.getClientRects();
		const lastRect =
			rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
		const pos = computeMemoButtonPosition({
			rect: {
				top: lastRect.top,
				bottom: lastRect.bottom,
				left: lastRect.left,
				right: lastRect.right,
			},
			viewportWidth: window.innerWidth || 1024,
			viewportHeight: window.innerHeight || 768,
			buttonWidth: 210,
			gap: 12,
		});
		setPopup({ text, top: pos.top, left: pos.left });
	}, []);

	useEffect(() => {
		const onSelectionChange = () => {
			const coarse =
				typeof window !== "undefined" &&
				typeof window.matchMedia === "function" &&
				window.matchMedia("(pointer: coarse)").matches;
			if (isTouchSelectionMode(lastPointerTypeRef.current, coarse)) {
				readSelection();
			}
		};
		document.addEventListener("selectionchange", onSelectionChange);
		return () => {
			document.removeEventListener("selectionchange", onSelectionChange);
		};
	}, [readSelection]);

	function handleAskClick() {
		if (!popup) return;
		const quote = popup.text;
		setPopup(null);
		try {
			window.getSelection()?.removeAllRanges();
		} catch {
			// ignore
		}
		onAskSelection?.(quote);
	}

	function handleNoteClick() {
		if (!popup) return;
		const quote = popup.text;
		setPopup(null);
		onAddSelectionNote?.(quote);
	}

	return (
		<div
			ref={containerRef}
			className="ax-markdown-preview"
			data-testid="ax-doc-markdown"
			onPointerDown={(e) => {
				lastPointerTypeRef.current = e.pointerType || null;
			}}
			onMouseUp={() => readSelection()}
			onKeyUp={() => readSelection()}
		>
			{meta && (
				<details className="ax-frontmatter">
					<summary>문서 속성 (Frontmatter)</summary>
					<pre>{meta}</pre>
				</details>
			)}
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				components={{
					a: ({ href, children, ...props }) => {
						if (href?.startsWith(WIKI_HREF_PREFIX)) {
							const target = decodeURIComponent(
								href.slice(WIKI_HREF_PREFIX.length),
							);
							const resolved = findWikiTarget(tree, target);
							return (
								<button
									type="button"
									className="ax-inline-link"
									onClick={() => {
										if (resolved) onOpenDoc(resolved);
									}}
									title={resolved ?? `찾을 수 없음: ${target}`}
								>
									{children}
								</button>
							);
						}
						if (
							href &&
							!href.startsWith("http://") &&
							!href.startsWith("https://") &&
							!href.startsWith("#") &&
							href.endsWith(".md")
						) {
							const resolved = resolveRelativePath(docPath, href);
							return (
								<button
									type="button"
									className="ax-inline-link"
									onClick={() => onOpenDoc(resolved)}
								>
									{children}
								</button>
							);
						}
						return (
							<a href={href} target="_blank" rel="noreferrer" {...props}>
								{children}
							</a>
						);
					},
				}}
			>
				{processedBody}
			</ReactMarkdown>

			{popup && (
				<div
					className="ax-selection-popup"
					data-testid="ax-selection-popup"
					style={{ top: `${popup.top}px`, left: `${popup.left}px` }}
				>
					<button
						type="button"
						className="ax-btn ax-btn--primary"
						data-testid="ax-selection-ask-btn"
						onMouseDown={(e) => e.preventDefault()}
						onClick={handleAskClick}
					>
						나이아에게 요청
					</button>
					{onAddSelectionNote && (
						<button
							type="button"
							className="ax-btn"
							data-testid="ax-selection-note-btn"
							onMouseDown={(e) => e.preventDefault()}
							onClick={handleNoteClick}
						>
							메모
						</button>
					)}
				</div>
			)}
		</div>
	);
}
