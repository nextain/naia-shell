import { useCallback, useEffect, useRef, useState } from "react";
import { AxVibePreviewPanel } from "./AxVibePreviewPanel";
import { downloadAxFile } from "./ax-download";
import {
	AX_VIBE_DIR,
	type AxDocEntry,
	deleteAxDoc,
	isBinaryAxFileName,
	listAxFiles,
	readAxDoc,
	subscribeAxWorkspaceChanges,
	uploadAxFile,
	writeAxDoc,
} from "./ax-store";
import { emitAxPromptRequest } from "./embed-adapter";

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

type Status = "idle" | "loading" | "ready" | "missing" | "error";
interface Buffer {
	selectedPath: string | null;
	ownerPath: string | null;
	content: string;
	dirty: boolean;
	status: Status;
	error: string | null;
}
const EMPTY: Buffer = { selectedPath: null, ownerPath: null, content: "", dirty: false, status: "idle", error: null };

export interface AxVibeHostProps {
	initialPath: string | null;
	onClose: () => void;
}

/** Hosts the preserved AxVibePreviewPanel (frame-ready / file-owner / head CSP) over the embed. */
export function AxVibeHost({ initialPath, onClose }: AxVibeHostProps) {
	const [files, setFiles] = useState<AxDocEntry[]>([]);
	const [buf, setBufState] = useState<Buffer>(EMPTY);
	const [notice, setNotice] = useState<string | null>(null);
	const bufRef = useRef<Buffer>(EMPTY);
	const seq = useRef(0);
	const setBuf = (next: Buffer) => {
		bufRef.current = next;
		setBufState(next);
	};

	const refresh = useCallback(async () => {
		const all = await listAxFiles("all");
		setFiles(all.filter((f) => f.scope === "vibe" || /\.html?$/i.test(f.name)));
	}, []);

	const select = useCallback(async (path: string) => {
		const mySeq = ++seq.current;
		setBuf({ ...EMPTY, selectedPath: path, status: "loading" });
		try {
			const text = await readAxDoc(path);
			if (mySeq !== seq.current) return;
			setBuf(
				text === null
					? { ...EMPTY, selectedPath: path, status: "missing", error: "파일을 찾을 수 없거나 삭제되었습니다." }
					: { selectedPath: path, ownerPath: path, content: text, dirty: false, status: "ready", error: null },
			);
		} catch (error) {
			if (mySeq !== seq.current) return;
			const msg = error instanceof Error ? error.message : String(error);
			setBuf({ ...EMPTY, selectedPath: path, status: "error", error: `파일을 읽지 못했습니다: ${msg}` });
		}
	}, []);

	useEffect(() => {
		void refresh();
		return subscribeAxWorkspaceChanges(() => void refresh());
	}, [refresh]);
	useEffect(() => {
		if (initialPath) void select(initialPath);
	}, [initialPath, select]);

	const save = async () => {
		const b = bufRef.current;
		if (!b.selectedPath || b.ownerPath !== b.selectedPath || b.status !== "ready") return;
		try {
			await writeAxDoc(b.selectedPath, b.content);
			if (bufRef.current.content === b.content) setBuf({ ...bufRef.current, dirty: false });
			setNotice(`저장 완료: ${b.selectedPath}`);
			await refresh();
		} catch (error) {
			setNotice(`저장 실패: ${b.selectedPath} — ${error instanceof Error ? error.message : String(error)}`);
		}
	};

	return (
		<div
			data-testid="ax-vibe-preview-host"
			className="ax-embed"
			style={{ position: "absolute", inset: 0, zIndex: 40, display: "flex", flexDirection: "column", overflow: "auto" }}
		>
			<div className="flex items-center gap-2 border-b border-neutral-800 p-2 text-xs">
				<button type="button" data-testid="ax-vibe-close" className="rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-neutral-100" onClick={onClose}>
					닫기
				</button>
				{notice && <span role="status">{notice}</span>}
			</div>
			<AxVibePreviewPanel
				files={files}
				selectedPath={buf.selectedPath}
				contentOwnerPath={buf.ownerPath}
				contentStatus={buf.status}
				contentError={buf.error}
				content={buf.content}
				dirty={buf.dirty}
				onSelectFile={(p) => void select(p)}
				onContentChange={(val) => {
					const b = bufRef.current;
					if (!b.selectedPath || b.status === "missing" || b.status === "error" || isBinaryAxFileName(b.selectedPath)) return;
					setBuf({ selectedPath: b.selectedPath, ownerPath: b.selectedPath, content: val, dirty: true, status: "ready", error: null });
				}}
				onSave={save}
				onCreateHtml={async (fileName) => {
					const rel = `${AX_VIBE_DIR}/${fileName}`;
					await writeAxDoc(rel, DEFAULT_HTML_TEMPLATE);
					seq.current += 1;
					setBuf({ selectedPath: rel, ownerPath: rel, content: DEFAULT_HTML_TEMPLATE, dirty: false, status: "ready", error: null });
					await refresh();
				}}
				onUploadFile={async (file) => {
					const binary = isBinaryAxFileName(file.name);
					const payload = binary ? new Uint8Array(await file.arrayBuffer()) : await file.text();
					const up = await uploadAxFile(file.name, payload, "vibe");
					seq.current += 1;
					setBuf({
						selectedPath: up.path,
						ownerPath: up.path,
						content: binary ? `(바이너리 파일: ${up.fileName}, ${up.size} bytes)` : (payload as string),
						dirty: false,
						status: "ready",
						error: null,
					});
					await refresh();
				}}
				onDownloadFile={async (path) => {
					const b = bufRef.current;
					if (b.dirty && b.selectedPath === path && b.ownerPath === path) await writeAxDoc(path, b.content);
					try {
						const d = await downloadAxFile(path);
						setNotice(`다운로드 시작: ${d.fileName} (${d.size} bytes)`);
					} catch (error) {
						setNotice(`다운로드 실패: ${path} — ${error instanceof Error ? error.message : String(error)}`);
					}
				}}
				onDeleteFile={async (path) => {
					await deleteAxDoc(path);
					if (bufRef.current.selectedPath === path) {
						seq.current += 1;
						setBuf(EMPTY);
					}
					await refresh();
				}}
				onRequestEditWithNaia={(path) =>
					emitAxPromptRequest(`\`${path}\` 파일을 읽고 더 깔끔하고 사용하기 쉽게 수정해 주세요.`)
				}
			/>
		</div>
	);
}


