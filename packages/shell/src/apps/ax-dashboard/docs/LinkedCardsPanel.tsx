import type { AxScheduleItem } from "../ax-store";
import {
	type LedgerCardItem,
	ledgerStatusLabel,
} from "../work/work-ledger-view";

export interface LinkedCardsPanelProps {
	docPath: string;
	linkedWorkCards: LedgerCardItem[];
	linkedSchedules: AxScheduleItem[];
	onOpenWorkTab: () => void;
	onOpenScheduleTab: () => void;
}

export function LinkedCardsPanel({
	linkedWorkCards,
	linkedSchedules,
	onOpenWorkTab,
	onOpenScheduleTab,
}: LinkedCardsPanelProps) {
	if (linkedWorkCards.length === 0 && linkedSchedules.length === 0) {
		return null;
	}

	return (
		<section className="ax-side-card" data-testid="ax-linked-cards-panel">
			<div className="ax-side-card__header">
				<strong>연결된 작업·일정</strong>
				<span className="ax-pill">
					{linkedWorkCards.length + linkedSchedules.length}건
				</span>
			</div>
			{linkedWorkCards.length > 0 && (
				<div className="ax-side-card__group">
					<div className="ax-side-card__label">작업 카드</div>
					{linkedWorkCards.map((card) => (
						<button
							key={card.id}
							type="button"
							className="ax-side-card__item"
							onClick={onOpenWorkTab}
						>
							<span className="ax-side-card__title">{card.title}</span>
							<span className="ax-pill">{ledgerStatusLabel(card.status)}</span>
						</button>
					))}
				</div>
			)}
			{linkedSchedules.length > 0 && (
				<div className="ax-side-card__group">
					<div className="ax-side-card__label">연결 일정</div>
					{linkedSchedules.map((sched) => (
						<button
							key={sched.id}
							type="button"
							className="ax-side-card__item"
							onClick={onOpenScheduleTab}
						>
							<span className="ax-side-card__title">{sched.title}</span>
							<span className="ax-pill">{sched.start.slice(0, 10)}</span>
						</button>
					))}
				</div>
			)}
		</section>
	);
}
