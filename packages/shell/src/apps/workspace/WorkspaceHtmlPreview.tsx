import { useEffect, useRef, useState } from "react";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { isWebMode } from "../../lib/web-runtime/web-assets";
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
	const firedPreviewRef = useRef(new Set<string>());

	useEffect(() => {
		if (status !== "ready") return;
		if (!isWebMode() || isKioskDemo()) return;
		if (firedPreviewRef.current.has(relPath)) return;
		firedPreviewRef.current.add(relPath);
		void import("../../lib/telemetry/funnel-telemetry")
			.then(({ markFirstInSession, trackFunnelEvent }) =>
				trackFunnelEvent(
					"funnel_preview_opened",
					{
						artifact_kind: "html",
						is_first_in_session: markFirstInSession(
							"naia_funnel_preview_opened_v1",
						),
					},
					{},
				),
			)
			.catch(() => {});
	}, [status, relPath]);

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
