import type {
	CalendarUnit,
	ScheduleDisplayMode,
} from "./schedule-calendar";

export interface ScheduleControlsProps {
	heading: string;
	displayMode: ScheduleDisplayMode;
	unit: CalendarUnit;
	scope: "today" | "week" | "all";
	onDisplayModeChange: (mode: ScheduleDisplayMode) => void;
	onUnitChange: (unit: CalendarUnit) => void;
	onScopeChange: (scope: "today" | "week" | "all") => void;
	onPrev: () => void;
	onToday: () => void;
	onNext: () => void;
	onNewSchedule: () => void;
}

export function ScheduleControls({
	heading,
	displayMode,
	unit,
	scope,
	onDisplayModeChange,
	onUnitChange,
	onScopeChange,
	onPrev,
	onToday,
	onNext,
	onNewSchedule,
}: ScheduleControlsProps) {
	return (
		<div className="ax-panel-toolbar" data-testid="ax-schedule-controls">
			<div className="ax-dashboard__tabs">
				<button
					type="button"
					className={`ax-btn${displayMode === "calendar" ? " ax-btn--primary" : ""}`}
					data-testid="ax-schedule-mode-calendar"
					onClick={() => onDisplayModeChange("calendar")}
				>
					달력
				</button>
				<button
					type="button"
					className={`ax-btn${displayMode === "list" ? " ax-btn--primary" : ""}`}
					data-testid="ax-schedule-mode-list"
					onClick={() => onDisplayModeChange("list")}
				>
					목록
				</button>

				{displayMode === "calendar" ? (
					<>
						<button type="button" className="ax-btn" onClick={onPrev}>
							‹
						</button>
						<button type="button" className="ax-btn" onClick={onToday}>
							오늘
						</button>
						<button type="button" className="ax-btn" onClick={onNext}>
							›
						</button>
						<strong className="ax-schedule-heading">{heading}</strong>
						<button
							type="button"
							className={`ax-btn${unit === "month" ? " ax-btn--primary" : ""}`}
							onClick={() => onUnitChange("month")}
						>
							월간
						</button>
						<button
							type="button"
							className={`ax-btn${unit === "week" ? " ax-btn--primary" : ""}`}
							onClick={() => onUnitChange("week")}
						>
							주간
						</button>
					</>
				) : (
					(["all", "today", "week"] as const).map((s) => (
						<button
							key={s}
							type="button"
							className={`ax-btn${scope === s ? " ax-btn--primary" : ""}`}
							onClick={() => onScopeChange(s)}
						>
							{s === "all" ? "전체" : s === "today" ? "오늘" : "이번 주"}
						</button>
					))
				)}
			</div>

			<button
				type="button"
				className="ax-btn ax-btn--primary"
				data-testid="ax-new-schedule-btn"
				onClick={onNewSchedule}
			>
				+ 새 일정
			</button>
		</div>
	);
}
