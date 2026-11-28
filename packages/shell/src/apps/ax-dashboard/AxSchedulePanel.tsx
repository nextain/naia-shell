import { useState } from "react";
import {
	type AxDocEntry,
	type AxScheduleItem,
	type AxScheduleKind,
	type AxScheduleRepeat,
	type AxScheduleStatus,
	type AxScheduleUpsertInput,
	formatLocalDateTime,
} from "./ax-store";

interface AxSchedulePanelProps {
	items: AxScheduleItem[];
	docs: AxDocEntry[];
	scope: "today" | "week" | "all";
	onScopeChange: (scope: "today" | "week" | "all") => void;
	onUpsert: (input: AxScheduleUpsertInput) => Promise<void>;
	onToggleStatus: (item: AxScheduleItem) => Promise<void>;
	onDelete: (id: string) => Promise<void>;
	onOpenDoc: (docPath: string) => void;
	onRunWithNaia: (item: AxScheduleItem) => void;
	onCheckRemindersNow: () => void;
	notificationPermission: NotificationPermission | "unsupported";
	onRequestNotificationPermission: () => void;
}

const KIND_LABELS: Record<AxScheduleKind, string> = {
	schedule: "일정",
	task: "작업",
	routine: "반복업무",
};

const REPEAT_LABELS: Record<AxScheduleRepeat, string> = {
	none: "반복 없음",
	daily: "매일 반복",
	weekly: "매주 반복",
};

const STATUS_LABELS: Record<AxScheduleStatus, string> = {
	todo: "예정",
	doing: "진행 중",
	done: "완료",
};

function defaultStartValue(): string {
	const d = new Date();
	d.setMinutes(d.getMinutes() + 10);
	return formatLocalDateTime(d);
}

export function AxSchedulePanel({
	items,
	docs,
	scope,
	onScopeChange,
	onUpsert,
	onToggleStatus,
	onDelete,
	onOpenDoc,
	onRunWithNaia,
	onCheckRemindersNow,
	notificationPermission,
	onRequestNotificationPermission,
}: AxSchedulePanelProps) {
	const [showForm, setShowForm] = useState(false);
	const [editingId, setEditingId] = useState<string | undefined>(undefined);
	const [title, setTitle] = useState("");
	const [kind, setKind] = useState<AxScheduleKind>("schedule");
	const [start, setStart] = useState(defaultStartValue);
	const [repeat, setRepeat] = useState<AxScheduleRepeat>("none");
	const [reminderMinutes, setReminderMinutes] = useState<string>("0");
	const [docPath, setDocPath] = useState("");
	const [memo, setMemo] = useState("");
	const [submitting, setSubmitting] = useState(false);

	function openCreateForm() {
		setEditingId(undefined);
		setTitle("");
		setKind("schedule");
		setStart(defaultStartValue());
		setRepeat("none");
		setReminderMinutes("0");
		setDocPath("");
		setMemo("");
		setShowForm(true);
	}

	function openEditForm(item: AxScheduleItem) {
		setEditingId(item.id);
		setTitle(item.title);
		setKind(item.kind);
		setStart(item.start.includes("T") ? item.start : `${item.start}T09:00`);
		setRepeat(item.repeat ?? "none");
		setReminderMinutes(
			item.reminderMinutesBefore !== undefined
				? String(item.reminderMinutesBefore)
				: "off",
		);
		setDocPath(item.docPath ?? "");
		setMemo(item.memo ?? "");
		setShowForm(true);
	}

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim() || !start.trim()) return;
		setSubmitting(true);
		try {
			await onUpsert({
				id: editingId,
				title: title.trim(),
				kind,
				start: start.trim(),
				repeat,
				reminderMinutesBefore:
					reminderMinutes === "off" ? null : Number(reminderMinutes),
				docPath: docPath.trim() ? docPath.trim() : null,
				memo: memo.trim() ? memo.trim() : null,
			});
			setShowForm(false);
		} finally {
			setSubmitting(false);
		}
	}

	return (
		<div className="ax-schedule" data-testid="ax-schedule-panel">
			<div className="ax-schedule__toolbar">
				<div className="ax-filter-group" role="tablist" aria-label="일정 기간 필터">
					{(["today", "week", "all"] as const).map((s) => (
						<button
							key={s}
							type="button"
							className={`ax-btn${scope === s ? " ax-btn--primary" : ""}`}
							onClick={() => onScopeChange(s)}
						>
							{s === "today" ? "오늘" : s === "week" ? "이번 주" : "전체"}
						</button>
					))}
				</div>

				<div className="ax-dashboard__actions">
					<button
						type="button"
						className="ax-btn"
						data-testid="ax-check-reminders-btn"
						onClick={onCheckRemindersNow}
					>
						🔔 지금 알림 확인
					</button>
					{notificationPermission !== "unsupported" &&
						notificationPermission !== "granted" && (
							<button
								type="button"
								className="ax-btn"
								onClick={onRequestNotificationPermission}
							>
								브라우저 알림 켜기
							</button>
						)}
					<button
						type="button"
						className="ax-btn ax-btn--primary"
						data-testid="ax-new-schedule-btn"
						onClick={() => (showForm ? setShowForm(false) : openCreateForm())}
					>
						{showForm ? "입력 닫기" : "+ 일정 등록"}
					</button>
				</div>
			</div>

			<div className="ax-schedule__content">
				{showForm && (
					<form
						className="ax-schedule-form"
						data-testid="ax-schedule-form"
						onSubmit={handleSubmit}
					>
						<div className="ax-field ax-schedule-form__full">
							<label htmlFor="ax-sched-title">제목</label>
							<input
								id="ax-sched-title"
								className="ax-input"
								value={title}
								onChange={(e) => setTitle(e.target.value)}
								placeholder="예: 매일 오전 9시 일일 보고 작성"
								required
							/>
						</div>

						<div className="ax-field">
							<label htmlFor="ax-sched-kind">유형</label>
							<select
								id="ax-sched-kind"
								className="ax-select"
								value={kind}
								onChange={(e) => setKind(e.target.value as AxScheduleKind)}
							>
								<option value="schedule">일정</option>
								<option value="routine">반복업무</option>
								<option value="task">작업</option>
							</select>
						</div>

						<div className="ax-field">
							<label htmlFor="ax-sched-start">시작 일시</label>
							<input
								id="ax-sched-start"
								type="datetime-local"
								className="ax-input"
								value={start}
								onChange={(e) => setStart(e.target.value)}
								required
							/>
						</div>

						<div className="ax-field">
							<label htmlFor="ax-sched-repeat">반복 주기</label>
							<select
								id="ax-sched-repeat"
								className="ax-select"
								value={repeat}
								onChange={(e) => setRepeat(e.target.value as AxScheduleRepeat)}
							>
								<option value="none">반복 없음</option>
								<option value="daily">매일</option>
								<option value="weekly">매주</option>
							</select>
						</div>

						<div className="ax-field">
							<label htmlFor="ax-sched-reminder">알림</label>
							<select
								id="ax-sched-reminder"
								className="ax-select"
								value={reminderMinutes}
								onChange={(e) => setReminderMinutes(e.target.value)}
							>
								<option value="0">정각 알림</option>
								<option value="5">5분 전</option>
								<option value="10">10분 전</option>
								<option value="30">30분 전</option>
								<option value="60">1시간 전</option>
								<option value="off">알림 끄기</option>
							</select>
						</div>

						<div className="ax-field ax-schedule-form__full">
							<label htmlFor="ax-sched-doc">연결 문서 (선택)</label>
							<select
								id="ax-sched-doc"
								className="ax-select"
								value={docPath}
								onChange={(e) => setDocPath(e.target.value)}
							>
								<option value="">연결 문서 없음</option>
								{docs.map((doc) => (
									<option key={doc.path} value={doc.path}>
										{doc.name} ({doc.path})
									</option>
								))}
							</select>
						</div>

						<div className="ax-field ax-schedule-form__full">
							<label htmlFor="ax-sched-memo">메모</label>
							<textarea
								id="ax-sched-memo"
								className="ax-textarea"
								rows={2}
								value={memo}
								onChange={(e) => setMemo(e.target.value)}
								placeholder="나이아에게 함께 전달할 지시나 참고 내용"
							/>
						</div>

						<div className="ax-dashboard__actions ax-schedule-form__full">
							<button
								type="submit"
								className="ax-btn ax-btn--primary"
								disabled={submitting}
							>
								{editingId ? "일정 수정 저장" : "일정 저장"}
							</button>
							<button
								type="button"
								className="ax-btn"
								onClick={() => setShowForm(false)}
							>
								취소
							</button>
						</div>
					</form>
				)}

				{items.length === 0 ? (
					<div className="ax-empty">
						등록된 일정이 없습니다. 상단 <strong>+ 일정 등록</strong>으로 일정이나 반복 업무를 추가하세요.
					</div>
				) : (
					items.map((item) => (
						<div
							key={item.id}
							className={`ax-schedule-card${item.status === "done" ? " ax-schedule-card--done" : ""}`}
							data-testid={`ax-schedule-item-${item.id}`}
						>
							<div className="ax-schedule-card__left">
								<button
									type="button"
									className="ax-btn"
									title="상태 전환 (예정 → 진행 중 → 완료)"
									onClick={() => void onToggleStatus(item)}
								>
									{item.status === "done"
										? "☑"
										: item.status === "doing"
											? "◐"
											: "☐"}{" "}
									{STATUS_LABELS[item.status]}
								</button>
								<div>
									<div className="ax-schedule-card__title">{item.title}</div>
									<div className="ax-pills">
										<span className="ax-pill">{KIND_LABELS[item.kind]}</span>
										<span className="ax-pill">{item.start.replace("T", " ")}</span>
										{item.repeat && item.repeat !== "none" && (
											<span className="ax-pill ax-pill--ok">
												{REPEAT_LABELS[item.repeat]}
											</span>
										)}
										{item.reminderMinutesBefore !== undefined && (
											<span className="ax-pill ax-pill--warn">
												🔔{" "}
												{item.reminderMinutesBefore === 0
													? "정각"
													: `${item.reminderMinutesBefore}분 전`}
											</span>
										)}
										{item.docPath && (
											<button
												type="button"
												className="ax-btn"
												onClick={() => onOpenDoc(item.docPath!)}
											>
												📄 {item.docPath.split("/").pop()}
											</button>
										)}
									</div>
									{item.memo && (
										<div className="ax-file-item__meta" style={{ marginTop: 4 }}>
											{item.memo}
										</div>
									)}
								</div>
							</div>

							<div className="ax-dashboard__actions">
								<button
									type="button"
									className="ax-btn"
									onClick={() => onRunWithNaia(item)}
								>
									나이아에게 실행 요청
								</button>
								<button
									type="button"
									className="ax-btn"
									onClick={() => openEditForm(item)}
								>
									수정
								</button>
								<button
									type="button"
									className="ax-btn ax-btn--danger"
									onClick={() => void onDelete(item.id)}
								>
									삭제
								</button>
							</div>
						</div>
					))
				)}
			</div>
		</div>
	);
}
