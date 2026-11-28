import { useState } from "react";
import type {
	AxDocEntry,
	AxScheduleItem,
	AxScheduleKind,
	AxScheduleRepeat,
	AxScheduleUpsertInput,
} from "../ax-store";

export interface ScheduleDetailDialogProps {
	initialItem?: AxScheduleItem | null;
	defaultDate: string;
	docs: AxDocEntry[];
	onSave: (input: AxScheduleUpsertInput) => Promise<void>;
	onDelete?: (id: string) => Promise<void>;
	onOpenDoc: (docPath: string) => void;
	onClose: () => void;
}

export function ScheduleDetailDialog({
	initialItem,
	defaultDate,
	docs,
	onSave,
	onDelete,
	onOpenDoc,
	onClose,
}: ScheduleDetailDialogProps) {
	const [title, setTitle] = useState(initialItem?.title ?? "");
	const [start, setStart] = useState(
		initialItem?.start ?? `${defaultDate}T09:00`,
	);
	const [end, setEnd] = useState(initialItem?.end ?? "");
	const [kind, setKind] = useState<AxScheduleKind>(
		initialItem?.kind ?? "schedule",
	);
	const [repeat, setRepeat] = useState<AxScheduleRepeat>(
		initialItem?.repeat ?? "none",
	);
	const [reminder, setReminder] = useState<string>(
		initialItem?.reminderMinutesBefore !== undefined
			? String(initialItem.reminderMinutesBefore)
			: "10",
	);
	const [docPath, setDocPath] = useState(initialItem?.docPath ?? "");
	const [memo, setMemo] = useState(initialItem?.memo ?? "");

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim() || !start.trim()) return;
		const parsedReminder = reminder.trim() ? Number(reminder) : null;
		await onSave({
			id: initialItem?.id,
			title: title.trim(),
			start: start.trim(),
			end: end.trim() || undefined,
			kind,
			repeat,
			reminderMinutesBefore:
				parsedReminder !== null && Number.isFinite(parsedReminder)
					? parsedReminder
					: null,
			docPath: docPath.trim() || null,
			memo: memo.trim() || null,
		});
		onClose();
	}

	return (
		<div className="ax-dialog-backdrop" role="dialog" aria-label="일정 상세">
			<form
				className="ax-dialog"
				data-testid="ax-schedule-dialog"
				onSubmit={handleSubmit}
			>
				<div className="ax-dialog__header">
					<strong>{initialItem ? "일정 편집" : "새 일정 추가"}</strong>
					<button type="button" className="ax-btn" onClick={onClose}>
						닫기
					</button>
				</div>

				<div className="ax-schedule-form">
					<input
						className="ax-input ax-schedule-form__full"
						placeholder="일정 제목"
						data-testid="ax-schedule-title-input"
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						required
					/>
					<input
						className="ax-input"
						type="datetime-local"
						data-testid="ax-schedule-start-input"
						value={start.includes("T") ? start.slice(0, 16) : `${start}T09:00`}
						onChange={(e) => setStart(e.target.value)}
						required
					/>
					<input
						className="ax-input"
						type="datetime-local"
						value={end ? (end.includes("T") ? end.slice(0, 16) : `${end}T10:00`) : ""}
						onChange={(e) => setEnd(e.target.value)}
					/>
					<select
						className="ax-select"
						value={kind}
						onChange={(e) => setKind(e.target.value as AxScheduleKind)}
					>
						<option value="schedule">일정</option>
						<option value="task">할 일</option>
						<option value="routine">반복 업무</option>
					</select>
					<select
						className="ax-select"
						value={repeat}
						onChange={(e) => setRepeat(e.target.value as AxScheduleRepeat)}
					>
						<option value="none">반복 없음</option>
						<option value="daily">매일</option>
						<option value="weekly">매주</option>
					</select>
					<input
						className="ax-input"
						type="number"
						min={0}
						max={1440}
						placeholder="알림(분 전)"
						value={reminder}
						onChange={(e) => setReminder(e.target.value)}
					/>
					<select
						className="ax-select"
						value={docPath}
						onChange={(e) => setDocPath(e.target.value)}
					>
						<option value="">문서 연결 없음</option>
						{docs.map((d) => (
							<option key={d.path} value={d.path}>
								{d.name} ({d.path})
							</option>
						))}
					</select>
					<textarea
						className="ax-textarea ax-schedule-form__full"
						rows={3}
						placeholder="메모"
						value={memo}
						onChange={(e) => setMemo(e.target.value)}
					/>
				</div>

				<div className="ax-dialog__footer">
					<div className="ax-dashboard__actions">
						{docPath && (
							<button
								type="button"
								className="ax-btn ax-btn--link"
								onClick={() => {
									onOpenDoc(docPath);
									onClose();
								}}
							>
								📄 연결 문서 열기
							</button>
						)}
						{initialItem && onDelete && (
							<button
								type="button"
								className="ax-btn ax-btn--danger"
								onClick={async () => {
									await onDelete(initialItem.id);
									onClose();
								}}
							>
								삭제
							</button>
						)}
					</div>
					<div className="ax-dashboard__actions">
						<button type="button" className="ax-btn" onClick={onClose}>
							취소
						</button>
						<button
							type="submit"
							className="ax-btn ax-btn--primary"
							data-testid="ax-schedule-save-btn"
						>
							저장
						</button>
					</div>
				</div>
			</form>
		</div>
	);
}
