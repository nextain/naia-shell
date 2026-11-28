import type { AxScheduleItem } from "../ax-store";

export interface ScheduleListSectionProps {
	items: AxScheduleItem[];
	onSelectItem: (item: AxScheduleItem) => void;
	onToggleStatus: (item: AxScheduleItem) => Promise<void>;
	onDeleteItem: (id: string) => Promise<void>;
	onOpenDoc: (docPath: string) => void;
}

const STATUS_LABEL: Record<AxScheduleItem["status"], string> = {
	todo: "할 일",
	doing: "진행 중",
	done: "완료",
};

export function ScheduleListSection({
	items,
	onSelectItem,
	onToggleStatus,
	onDeleteItem,
	onOpenDoc,
}: ScheduleListSectionProps) {
	if (items.length === 0) {
		return <div className="ax-empty">등록된 일정이 없습니다.</div>;
	}

	return (
		<div className="ax-schedule-list" data-testid="ax-schedule-list">
			{items.map((item) => (
				<article key={item.id} className="ax-schedule-item">
					<div className="ax-schedule-item__main">
						<div className="ax-schedule-item__top">
							<button
								type="button"
								className="ax-inline-link"
								onClick={() => onSelectItem(item)}
							>
								<strong>{item.title}</strong>
							</button>
							<span className="ax-pill">{STATUS_LABEL[item.status]}</span>
							{item.repeat && item.repeat !== "none" && (
								<span className="ax-pill">
									반복: {item.repeat === "daily" ? "매일" : "매주"}
								</span>
							)}
						</div>
						<div className="ax-schedule-item__meta">
							<span>{item.start.replace("T", " ")}</span>
							{item.end && <span>~ {item.end.replace("T", " ")}</span>}
							{item.reminderMinutesBefore !== undefined && (
								<span>알림 {item.reminderMinutesBefore}분 전</span>
							)}
						</div>
						{item.memo && <p className="ax-schedule-item__memo">{item.memo}</p>}
					</div>
					<div className="ax-dashboard__actions">
						{item.docPath && (
							<button
								type="button"
								className="ax-btn ax-btn--link"
								onClick={() => onOpenDoc(item.docPath!)}
							>
								📄 {item.docPath.split("/").pop()}
							</button>
						)}
						<button
							type="button"
							className="ax-btn"
							onClick={() => void onToggleStatus(item)}
						>
							상태 변경
						</button>
						<button
							type="button"
							className="ax-btn ax-btn--danger"
							onClick={() => void onDeleteItem(item.id)}
						>
							삭제
						</button>
					</div>
				</article>
			))}
		</div>
	);
}
