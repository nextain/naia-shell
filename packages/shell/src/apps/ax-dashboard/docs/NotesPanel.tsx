import { useEffect, useState } from "react";
import type { DocNoteItem } from "./kinds";

export interface NotesPanelProps {
	docPath: string;
	notes: DocNoteItem[];
	draftQuote?: string;
	onClearDraftQuote?: () => void;
	onAddNote: (quote: string, text: string) => Promise<void>;
	onToggleNoteDone: (noteId: string) => Promise<void>;
	onAskNaiaNote: (note: DocNoteItem) => void;
}

export function NotesPanel({
	notes,
	draftQuote = "",
	onClearDraftQuote,
	onAddNote,
	onToggleNoteDone,
	onAskNaiaNote,
}: NotesPanelProps) {
	const [text, setText] = useState("");
	const [quote, setQuote] = useState(draftQuote);

	useEffect(() => {
		if (draftQuote) setQuote(draftQuote);
	}, [draftQuote]);

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();
		if (!text.trim()) return;
		await onAddNote(quote, text.trim());
		setText("");
		setQuote("");
		onClearDraftQuote?.();
	}

	const openCount = notes.filter((n) => n.status !== "resolved").length;

	return (
		<section className="ax-side-card" data-testid="ax-notes-panel">
			<div className="ax-side-card__header">
				<strong>문서 메모</strong>
				<span className="ax-pill">미처리 {openCount}건</span>
			</div>

			<form className="ax-note-form" onSubmit={handleSubmit}>
				{quote && (
					<div className="ax-note-quote">
						<span>“{quote}”</span>
						<button
							type="button"
							className="ax-btn"
							onClick={() => {
								setQuote("");
								onClearDraftQuote?.();
							}}
						>
							×
						</button>
					</div>
				)}
				<textarea
					className="ax-textarea ax-note-form__input"
					rows={2}
					placeholder="문서에 남길 메모나 수정 지시를 입력하세요..."
					value={text}
					onChange={(e) => setText(e.target.value)}
				/>
				<button type="submit" className="ax-btn ax-btn--primary">
					메모 저장
				</button>
			</form>

			{notes.length === 0 ? (
				<div className="ax-empty ax-empty--compact">아직 메모가 없습니다.</div>
			) : (
				<div className="ax-note-list">
					{notes.map((note) => (
						<div
							key={note.id}
							className={`ax-note-item${note.status === "resolved" ? " ax-note-item--done" : ""}`}
						>
							{note.quote && (
								<div className="ax-note-item__quote">“{note.quote}”</div>
							)}
							<div className="ax-note-item__text">{note.body}</div>
							<div className="ax-note-item__actions">
								<button
									type="button"
									className="ax-btn"
									onClick={() => onAskNaiaNote(note)}
								>
									나이아에게 요청
								</button>
								<button
									type="button"
									className="ax-btn"
									onClick={() => void onToggleNoteDone(note.id)}
								>
									{note.status === "resolved" ? "다시 열기" : "완료"}
								</button>
							</div>
						</div>
					))}
				</div>
			)}
		</section>
	);
}
