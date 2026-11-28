import { type ChangeEvent, type ReactNode, useState } from "react";
import { downloadAxFile } from "./ax-download";
import {
	appendDocRefToAgentsMd,
	isAxHwpFileName,
	isBinaryAxFileName,
	uploadAxFile,
} from "./ax-store";

export interface AxDocClassroomActionsProps {
	docPath: string;
	onPreview: (docPath: string) => void;
	onPrompt: (prompt: string) => void;
}

const btn =
	"rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-xs text-neutral-100 hover:bg-neutral-700";

/** Classroom actions slotted into the embed doc viewer (`renderDocExtra`). */
export function AxDocClassroomActions({
	docPath,
	onPreview,
	onPrompt,
}: AxDocClassroomActionsProps): ReactNode {
	const [notice, setNotice] = useState<string | null>(null);
	const hwp = isAxHwpFileName(docPath);
	const html = /\.html?$/i.test(docPath);

	const onUpload = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		try {
			const payload = isBinaryAxFileName(file.name)
				? new Uint8Array(await file.arrayBuffer())
				: await file.text();
			const uploaded = await uploadAxFile(file.name, payload, "docs");
			setNotice(`업로드 완료: ${uploaded.fileName}`);
		} catch (error) {
			setNotice(`업로드 실패: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	const onDownload = async () => {
		try {
			const done = await downloadAxFile(docPath);
			setNotice(`다운로드 시작: ${done.fileName}`);
		} catch (error) {
			setNotice(`다운로드 실패: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	const onAgentsMd = async () => {
		try {
			const r = await appendDocRefToAgentsMd(docPath);
			setNotice(r.updated ? "AGENTS.md에 반영했습니다." : "이미 AGENTS.md에 반영되어 있습니다.");
		} catch (error) {
			setNotice(`AGENTS.md 반영 실패: ${error instanceof Error ? error.message : String(error)}`);
		}
	};

	return (
		<div data-testid="ax-doc-extra" className="flex flex-wrap items-center gap-2 py-2">
			<label className={`${btn} cursor-pointer`}>
				파일 업로드
				<input
					type="file"
					data-testid="ax-extra-upload"
					className="hidden"
					onChange={(e) => void onUpload(e)}
				/>
			</label>
			<button type="button" className={btn} data-testid="ax-extra-download" onClick={() => void onDownload()}>
				다운로드
			</button>
			<button type="button" className={btn} data-testid="ax-extra-agents-md" onClick={() => void onAgentsMd()}>
				AGENTS.md 반영
			</button>
			<button type="button" className={btn} data-testid="ax-extra-preview-toggle" onClick={() => onPreview(docPath)}>
				{html ? "HTML 미리보기" : "웹페이지로 변환"}
			</button>
			{hwp && (
				<>
					<span data-testid="ax-extra-hwp-readonly" className="text-xs text-neutral-400">
						한글 원본은 읽기 전용입니다
					</span>
					<button
						type="button"
						className={btn}
						data-testid="ax-extra-hwpx-export"
						onClick={() =>
							onPrompt(
								`skill_ax_hwp_read로 \`${docPath}\`의 본문을 읽고, 승인된 내용을 skill_ax_hwpx_fill로 HWPX 제출본으로 내보내 주세요.`,
							)
						}
					>
						HWPX 내보내기 요청
					</button>
				</>
			)}
			{notice && (
				<span role="status" className="text-xs text-neutral-300">
					{notice}
				</span>
			)}
		</div>
	);
}
