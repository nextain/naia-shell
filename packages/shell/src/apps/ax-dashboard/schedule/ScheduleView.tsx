import { useMemo, useState } from "react";
import type {
	AxDocEntry,
	AxScheduleItem,
	AxScheduleUpsertInput,
} from "../ax-store";
import { ScheduleCalendarGrid } from "./ScheduleCalendarGrid";
import { ScheduleControls } from "./ScheduleControls";
import { ScheduleDetailDialog } from "./ScheduleDetailDialog";
import { ScheduleListSection } from "./ScheduleListSection";
import { axScheduleToPersonalItem } from "./personal-schedule";
import {
	type CalendarCellEvent,
	type CalendarUnit,
	type ScheduleDisplayMode,
	buildCalendarCells,
	formatCalendarPeriodTitle,
	placeScheduleOnCalendar,
	shiftCalendarAnchor,
} from "./schedule-calendar";

export interface ScheduleViewProps {
	allItems: AxScheduleItem[];
	visibleItems: AxScheduleItem[];
	scope: "today" | "week" | "all";
	docs: AxDocEntry[];
	onScopeChange: (scope: "today" | "week" | "all") => void;
	onSaveItem: (input: AxScheduleUpsertInput) => Promise<void>;
	onToggleStatus: (item: AxScheduleItem) => Promise<void>;
	onDeleteItem: (id: string) => Promise<void>;
	onOpenDoc: (docPath: string) => void;
}

export function ScheduleView({
	allItems,
	visibleItems,
	scope,
	docs,
	onScopeChange,
	onSaveItem,
	onToggleStatus,
	onDeleteItem,
	onOpenDoc,
}: ScheduleViewProps) {
	const today = useMemo(() => new Date().toISOString().slice(0, 10), []);
	const [displayMode, setDisplayMode] =
		useState<ScheduleDisplayMode>("calendar");
	const [unit, setUnit] = useState<CalendarUnit>("month");
	const [anchorDate, setAnchorDate] = useState<string>(today);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [editingItem, setEditingItem] = useState<AxScheduleItem | null>(null);
	const [dialogDefaultDate, setDialogDefaultDate] = useState<string>(today);

	const baseCells = useMemo(
		() => buildCalendarCells(anchorDate, unit, today),
		[anchorDate, today, unit],
	);

	const personalItems = useMemo(
		() => allItems.map(axScheduleToPersonalItem),
		[allItems],
	);

	const placedCells = useMemo(
		() =>
			placeScheduleOnCalendar(baseCells, {
				personalItems,
				milestones: [],
				workItems: [],
				layers: {
					personal: true,
					milestone: false,
					work: false,
					queue: false,
					company: false,
				},
			}),
		[baseCells, personalItems],
	);

	const itemById = useMemo(
		() => new Map(allItems.map((i) => [i.id, i])),
		[allItems],
	);

	function handleSelectCalendarEvent(ev: CalendarCellEvent) {
		const rawId = ev.key.replace(/^personal:/, "");
		const found = itemById.get(rawId) ?? null;
		if (found) {
			setEditingItem(found);
			setDialogDefaultDate(found.start.slice(0, 10));
			setDialogOpen(true);
		}
	}

	return (
		<div className="ax-schedule-view" data-testid="ax-schedule-panel">
			<ScheduleControls
				heading={formatCalendarPeriodTitle(anchorDate, unit, "ko")}
				displayMode={displayMode}
				unit={unit}
				scope={scope}
				onDisplayModeChange={setDisplayMode}
				onUnitChange={setUnit}
				onScopeChange={onScopeChange}
				onPrev={() => setAnchorDate((d) => shiftCalendarAnchor(d, unit, -1))}
				onToday={() => setAnchorDate(today)}
				onNext={() => setAnchorDate((d) => shiftCalendarAnchor(d, unit, 1))}
				onNewSchedule={() => {
					setEditingItem(null);
					setDialogDefaultDate(anchorDate);
					setDialogOpen(true);
				}}
			/>

			{displayMode === "calendar" ? (
				<ScheduleCalendarGrid
					cells={placedCells}
					onSelectEvent={handleSelectCalendarEvent}
					onSelectDate={(date) => {
						setEditingItem(null);
						setDialogDefaultDate(date);
						setDialogOpen(true);
					}}
				/>
			) : (
				<ScheduleListSection
					items={visibleItems}
					onSelectItem={(item) => {
						setEditingItem(item);
						setDialogDefaultDate(item.start.slice(0, 10));
						setDialogOpen(true);
					}}
					onToggleStatus={onToggleStatus}
					onDeleteItem={onDeleteItem}
					onOpenDoc={onOpenDoc}
				/>
			)}

			{dialogOpen && (
				<ScheduleDetailDialog
					initialItem={editingItem}
					defaultDate={dialogDefaultDate}
					docs={docs}
					onSave={onSaveItem}
					onDelete={onDeleteItem}
					onOpenDoc={onOpenDoc}
					onClose={() => setDialogOpen(false)}
				/>
			)}
		</div>
	);
}
