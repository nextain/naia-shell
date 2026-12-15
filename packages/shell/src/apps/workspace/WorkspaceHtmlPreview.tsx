import { useEffect, useRef, useState } from "react";
import { getWebWorkspaceFile } from "../../lib/web-runtime/web-workspace-files";
import { AxVibePreviewPanel } from "../ax-dashboard/AxVibePreviewPanel";
import "../ax-dashboard/ax-dashboard.css";
import { downloadAxFile } from "../ax-dashboard/ax-download";
import {
	type AxDocEntry,
	deleteAxDoc,
	readAxDoc,
	writeAxDoc,
} from "../ax-dashboard/ax-store";
import { emitAxPromptRequest } from "../ax-dashboard/embed-adapter";
import { toWebWorkspaceRelPath } from "./WebWorkspace";

export function isWebHtmlDocument(path: string): boolean {
	return /\.html?$/i.test(path.trim());
}

async function writeOpfsTextByRelPath(relPath: string, text: string): Promise<void> {
	const parts = relPath.split("/").filter(Boolean);
	if (parts.length === 0) return;
	const fileName = parts.pop()!;
	if (typeof navigator !== "undefined" && navigator.storage?.getDirectory) {
		try {
			const opfsRoot = await navigator.storage.getDirectory();
			let dir = await opfsRoot.getDirectoryHandle("naia-adk", { create: true });
			for (const segment of parts) {
				dir = await dir.getDirectoryHandle(segment, { create: true });
			}
			const handle = await dir.getFileHandle(fileName, { create: true });
			const writable = await handle.createWritable();
			await writable.write(text);
			await writable.close();
			return;
		} catch {
			// Fallback to ax-store WebFs write below
		}
	}
	await writeAxDoc(relPath, text);
}

export function WorkspaceHtmlPreview({
	path,
	onPublishPage,
}: {
	path: string;
	onPublishPage?: (path: string) => void;
}) {
	const relPath = toWebWorkspaceRelPath(path);
	const fileName = relPath.split("/").pop() ?? relPath;
	const [content, setContent] = useState("");
	const [dirty, setDirty] = useState(false);
	const [status, setStatus] = useState<"idle" | "loading" | "ready" | "missing" | "error">("loading");
	const [error, setError] = useState<string | null>(null);
	const contentRef = useRef(content);
	contentRef.current = content;
	const dirtyRef = useRef(dirty);
	dirtyRef.current = dirty;
	const statusRef = useRef(status);
	statusRef.current = status;

	const readCurrentText = async (): Promise<string | null> => {
		try {
			const blob = await getWebWorkspaceFile(path);
			return await blob.text();
		} catch {
			return await readAxDoc(relPath).catch(() => null);
		}
	};

	const reloadFromStore = async () => {
		const next = await readCurrentText();
		if (next === null) {
			setContent("");
			setStatus("missing");
			setError("파일을 찾을 수 없거나 삭제되었습니다.");
			return;
		}
		if (next !== contentRef.current) {
			setContent(next);
		}
		setDirty(false);
		setStatus("ready");
		setError(null);
	};

	// funnel_preview_opened has a single source of truth in AxVibePreviewPanel
	// below; emitting here as well would double-count every workspace preview.

	useEffect(() => {
		let cancelled = false;
		setStatus("loading");
		setError(null);
		setDirty(false);

		void (async () => {
			try {
				let text: string | null = null;
				try {
					const blob = await getWebWorkspaceFile(path);
					text = await blob.text();
				} catch {
					text = await readAxDoc(relPath).catch(() => null);
				}
				if (cancelled) return;
				if (text === null) {
					setContent("");
					setStatus("missing");
					setError("파일을 찾을 수 없거나 삭제되었습니다.");
					return;
				}
				setContent(text);
				setStatus("ready");
			} catch (cause) {
				if (cancelled) return;
				setStatus("error");
				setError(cause instanceof Error ? cause.message : String(cause));
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [path, relPath]);

	useEffect(() => {
		let disposed = false;
		const poll = async () => {
			if (disposed) return;
			if (dirtyRef.current || statusRef.current !== "ready") return;
			try {
				const next = await readCurrentText();
				if (disposed || next === null) return;
				if (dirtyRef.current) return;
				if (next !== contentRef.current) {
					setContent(next);
				}
			} catch {
				// keep current preview on transient read errors
			}
		};
		const timer = setInterval(() => {
			void poll();
		}, 2000);
		const onWorkspaceChanged = () => {
			void poll();
		};
		window.addEventListener("web-workspace-changed", onWorkspaceChanged);
		window.addEventListener("naia-workspace-changed", onWorkspaceChanged);
		return () => {
			disposed = true;
			clearInterval(timer);
			window.removeEventListener("web-workspace-changed", onWorkspaceChanged);
			window.removeEventListener("naia-workspace-changed", onWorkspaceChanged);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [path, relPath]);

	const files: AxDocEntry[] = [
		{
			path: relPath,
			name: fileName,
			scope: "vibe",
			size: content.length,
			preview: "",
		},
	];

	return (
		<div
			className="web-workspace-html-preview"
			data-testid="web-workspace-html-preview"
			style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "auto" }}
		>
			<AxVibePreviewPanel
				files={files}
				selectedPath={relPath}
				contentOwnerPath={relPath}
				contentStatus={status}
				contentError={error}
				content={content}
				dirty={dirty}
				hideSidebar={true}
				onReload={() => void reloadFromStore()}
				onSelectFile={() => {}}
				onContentChange={(val) => {
					setContent(val);
					setDirty(true);
				}}
				onSave={async () => {
					await writeOpfsTextByRelPath(relPath, contentRef.current);
					setDirty(false);
				}}
				onCreateHtml={async () => {}}
				onUploadFile={async () => {}}
				onDownloadFile={async (p) => {
					await downloadAxFile(p);
				}}
				onDeleteFile={async (p) => {
					await deleteAxDoc(p);
				}}
				onRequestEditWithNaia={(p) =>
					emitAxPromptRequest(`\`${p}\` 파일을 읽고 더 깔끔하고 사용하기 쉽게 수정해 주세요.`)
				}
				onPublishPage={onPublishPage}
			/>
		</div>
	);
}
