import {
	type CalendarCellEvent,
	type CalendarDayCell,
	weekdayLabels,
} from "./schedule-calendar";

export interface ScheduleCalendarGridProps {
	cells: CalendarDayCell[];
	onSelectEvent: (event: CalendarCellEvent) => void;
	onSelectDate: (date: string) => void;
}

export function ScheduleCalendarGrid({
	cells,
	onSelectEvent,
	onSelectDate,
}: ScheduleCalendarGridProps) {
	const labels = weekdayLabels("ko");

	return (
		<div className="ax-calendar" data-testid="ax-schedule-calendar">
			<div className="ax-calendar__weekdays">
				{labels.map((day) => (
					<div key={day} className="ax-calendar__weekday">
						{day}
					</div>
				))}
			</div>
			<div className="ax-calendar__grid">
				{cells.map((cell) => {
					const dayEvents = cell.events ?? [];
					return (
						<div
							key={cell.date}
							className={`ax-calendar__cell${cell.inCurrentMonth ? "" : " ax-calendar__cell--muted"}${cell.isToday ? " ax-calendar__cell--today" : ""}`}
						>
							<button
								type="button"
								className="ax-calendar__day-btn"
								onClick={() => onSelectDate(cell.date)}
								title={`${cell.date}에 일정 추가`}
							>
								{cell.day}
							</button>
							<div className="ax-calendar__events">
								{dayEvents.slice(0, 4).map((ev) => (
									<button
										key={ev.key}
										type="button"
										className="ax-calendar__event"
										onClick={() => onSelectEvent(ev)}
										title={ev.title}
									>
										{ev.timeLabel ? `${ev.timeLabel} ` : ""}
										{ev.title}
									</button>
								))}
								{dayEvents.length > 4 && (
									<span className="ax-calendar__more">
										+{dayEvents.length - 4}건
									</span>
								)}
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
}
