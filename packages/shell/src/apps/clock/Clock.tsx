import { useEffect, useMemo, useState } from "react";
import { AppArt } from "../../components/IconPack";
import { ShellIcon } from "../../components/ShellIcon";
import { getLocale, t } from "../../lib/i18n";
import { useAppStore } from "../../stores/app";
import {
	listScheduleItems,
	doesItemOccurOnDate,
	formatLocalDate,
	formatLocalDateTime,
	subscribeAxWorkspaceChanges,
	type AxScheduleItem,
} from "../ax-dashboard/ax-store";
import {
	dateDifference,
	nextAlarm,
	readClock,
	saveClock,
	subscribeClock,
	type ClockAlarm,
	type ClockData,
} from "./clock-store";
import "../projects/work-monitor.css";
import "./clock.css";

function elapsedLabel(ms: number) {
	const tenths = Math.floor(ms / 100),
		minutes = Math.floor(tenths / 600),
		seconds = Math.floor(tenths / 10) % 60;
	return `${[minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":")}.${tenths % 10}`;
}
function Stopwatch({ active }: { active: boolean }) {
	const [start, setStart] = useState<number | null>(null),
		[base, setBase] = useState(0),
		[elapsed, setElapsed] = useState(0);
	useEffect(() => {
		if (!active || start === null) return;
		const tick = () => setElapsed(base + performance.now() - start);
		tick();
		const id = window.setInterval(tick, 100);
		return () => window.clearInterval(id);
	}, [active, base, start]);
	function toggle() {
		if (start === null) {
			setStart(performance.now());
			return;
		}
		const ms = base + performance.now() - start;
		setBase(ms);
		setElapsed(ms);
		setStart(null);
	}
	return (
		<section className="clock-stopwatch" aria-labelledby="stopwatch-label">
			<h3 id="stopwatch-label">{t("clock.stopwatch")}</h3>
			<output aria-live="off" dir="ltr">
				{elapsedLabel(elapsed)}
			</output>
			<div>
				<button type="button" data-track-id="web.clock.toggle" onClick={toggle}>
					{t(start === null ? "clock.start" : "clock.pause")}
				</button>
				<button
					type="button"
					data-track-id="web.clock.reset"
					onClick={() => {
						setStart(null);
						setBase(0);
						setElapsed(0);
					}}
				>
					{t("clock.reset")}
				</button>
			</div>
		</section>
	);
}
function nextSchedule(items: AxScheduleItem[], now: Date) {
	let next:
		| { item: AxScheduleItem; at: number; occurrenceAt: number }
		| undefined;
	for (const item of items) {
		if (
			item.status === "done" ||
			item.reminderMinutesBefore == null ||
			!Number.isFinite(item.reminderMinutesBefore) ||
			item.reminderMinutesBefore < 0
		)
			continue;
		for (let day = 0; day <= 366; day++) {
			const date = new Date(
				now.getFullYear(),
				now.getMonth(),
				now.getDate() + day,
			);
			if (!doesItemOccurOnDate(item, date)) continue;
			const match = item.start.match(/T(\d\d):(\d\d)/);
			date.setHours(
				match ? Number(match[1]) : 9,
				match ? Number(match[2]) : 0,
				0,
				0,
			);
			if (
				item.remindedAt ===
				(match ? formatLocalDateTime(date) : formatLocalDate(date))
			)
				continue;
			const at = date.getTime() - item.reminderMinutesBefore * 60000;
			if (at >= now.getTime() && (!next || at < next.at))
				next = { item, at, occurrenceAt: date.getTime() };
			if (at >= now.getTime()) break;
		}
	}
	return next;
}
export default function Clock() {
	const active = useAppStore((s) => s.activeApp === "clock"),
		open = useAppStore((s) => s.setActiveApp);
	const [now, setNow] = useState(() => new Date());
	const [tab, setTab] = useState<"world" | "alarms" | "stopwatch">("stopwatch");
	const [data, setData] = useState<ClockData>({ zones: [], alarms: [] });
	const [error, setError] = useState(false),
		[query, setQuery] = useState(""),
		[zone, setZone] = useState("");
	const [editing, setEditing] = useState<string | null>(null),
		[name, setName] = useState(""),
		[time, setTime] = useState("08:00"),
		[days, setDays] = useState<number[]>([]);
	const [schedules, setSchedules] = useState<AxScheduleItem[]>([]);
	const [scheduleError, setScheduleError] = useState(false);
	useEffect(() => {
		const update = () => {
			try {
				setData(readClock());
				setError(false);
			} catch {
				setError(true);
			}
		};
		update();
		return subscribeClock(update);
	}, []);
	useEffect(() => {
		if (!active || tab !== "alarms") return;
		let alive = true;
		const update = () => {
			void listScheduleItems()
				.then((items) => {
					if (alive) {
						setSchedules(items);
						setScheduleError(false);
					}
				})
				.catch(() => {
					if (alive) {
						setSchedules([]);
						setScheduleError(true);
					}
				});
		};
		update();
		const unsub = subscribeAxWorkspaceChanges((e) => {
			if (e.scope === "schedule") update();
		});
		return () => {
			alive = false;
			unsub();
		};
	}, [active, tab]);
	useEffect(() => {
		if (!active) return;
		const tick = () => setNow(new Date());
		tick();
		const id = window.setInterval(tick, 1000);
		return () => window.clearInterval(id);
	}, [active]);
	function save(next: ClockData) {
		try {
			saveClock(next);
			setError(false);
			return true;
		} catch {
			setError(true);
			return false;
		}
	}
	function resetForm() {
		setEditing(null);
		setName("");
		setTime("08:00");
		setDays([]);
	}
	function submitAlarm() {
		try {
			const alarm: ClockAlarm = {
				id: editing || crypto.randomUUID(),
				name: name.trim().slice(0, 80),
				time,
				days,
				enabled: true,
				nextAt: nextAlarm(time, days, new Date()),
				ringing: false,
			};
			if (
				save({
					...data,
					alarms: editing
						? data.alarms.map((a) => (a.id === editing ? alarm : a))
						: [...data.alarms, alarm],
				})
			)
				resetForm();
		} catch {
			setError(true);
		}
	}
	const locale = getLocale();
	const timeZones = (
		Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }
	).supportedValuesOf?.("timeZone") ?? [
		"Asia/Seoul",
		"Europe/London",
		"America/New_York",
		"Asia/Tokyo",
	];
	const zones = timeZones.filter(
		(z) =>
			z.toLowerCase().includes(query.toLowerCase()) && !data.zones.includes(z),
	);
	const minute = Math.ceil(now.getTime() / 60000);
	const schedule = useMemo(
		() =>
			active && tab === "alarms"
				? nextSchedule(schedules, new Date(minute * 60000))
				: undefined,
		[active, tab, schedules, minute],
	);
	const nextClock = data.alarms
		.filter((a) => a.enabled && !a.ringing)
		.sort((a, b) => a.nextAt - b.nextAt)[0];
	return (
		<section className="work-monitor" data-testid="clock-app">
			<header>
				<AppArt id="clock" size={36}>
					<ShellIcon name="rotate" />
				</AppArt>
				<h2>{t("widget.clock")}</h2>
				<button
					type="button"
					data-track-id="web.clock.close"
					aria-label={t("shellUi.close")}
					onClick={() => open(null)}
				>
					<ShellIcon name="close" />
				</button>
			</header>
			<div className="work-scroll">
				<div className="clock-body">
					<div className="clock-present">
						<span>{now.toLocaleDateString(locale, { dateStyle: "full" })}</span>
						<time dateTime={now.toISOString()} dir="ltr">
							{now.toLocaleTimeString(locale, {
								hourCycle: "h23",
								hour: "2-digit",
								minute: "2-digit",
								second: "2-digit",
							})}
						</time>
						<span>
							{Intl.DateTimeFormat()
								.resolvedOptions()
								.timeZone.replaceAll("_", " ")}
						</span>
					</div>
					<nav className="clock-tabs" aria-label={t("widget.clock")}>
						{(["world", "alarms", "stopwatch"] as const).map((key) => (
							<button
								key={key}
								type="button"
								data-track-id={`web.clock.tab-${key}`}
								aria-pressed={tab === key}
								onClick={() => setTab(key)}
							>
								{t(
									key === "world"
										? "clock.world"
										: key === "alarms"
											? "clock.alarms"
											: "clock.stopwatch",
								)}
							</button>
						))}
					</nav>
					{error && <p role="alert">{t("clock.storageError")}</p>}
					<div hidden={tab !== "world"} className="clock-panel">
						<h3>{t("clock.world")}</h3>
						<label>
							{t("clock.searchZone")}
							<input
								value={query}
								onChange={(e) => {
									setQuery(e.target.value);
									setZone("");
								}}
							/>
						</label>
						<label>
							{t("clock.timezone")}
							<select value={zone} onChange={(e) => setZone(e.target.value)}>
								<option value="">{t("clock.selectZone")}</option>
								{zones.map((z) => (
									<option key={z} value={z}>
										{z.replaceAll("_", " ")}
									</option>
								))}
							</select>
						</label>
						<button
							data-track-id="web.clock.add-zone"
							disabled={!zone}
							onClick={() => {
								if (zone && save({ ...data, zones: [...data.zones, zone] }))
									setZone("");
							}}
						>
							{t("clock.add")}
						</button>
						{!data.zones.length && <p>{t("clock.emptyWorld")}</p>}
						{data.zones.map((z) => (
							<div className="clock-row" key={z}>
								<span>
									<strong>{z.replaceAll("_", " ")}</strong>
									<br />
									{new Intl.DateTimeFormat(locale, {
										timeZone: z,
										weekday: "long",
										hour: "2-digit",
										minute: "2-digit",
									}).format(now)}{" "}
									({dateDifference(now, z) > 0 ? "+" : ""}
									{dateDifference(now, z)} {t("clock.days")})
								</span>
								<button
									data-track-id="web.clock.remove-zone"
									aria-label={`${t("clock.delete")} ${z}`}
									onClick={() =>
										save({ ...data, zones: data.zones.filter((x) => x !== z) })
									}
								>
									{t("clock.delete")}
								</button>
							</div>
						))}
					</div>
					<div hidden={tab !== "alarms"} className="clock-panel">
						<h3>{t("clock.alarms")}</h3>
						<p>{t("clock.limit")}</p>
						{scheduleError && (
							<p role="status">{t("clock.scheduleUnavailable")}</p>
						)}
						<p>
							{t("clock.next")}:{" "}
							{schedule && (!nextClock || schedule.at < nextClock.nextAt) ? (
								<button
									data-track-id="web.clock.open-schedule"
									onClick={() => {
										try {
											sessionStorage.setItem(
												"naia-schedule-open-date",
												String(schedule.occurrenceAt),
											);
										} catch {
											/* Open the calendar even if storage is unavailable. */
										}
										open("schedule");
									}}
								>
									{t("clock.scheduleSource")}: {schedule.item.title} ·{" "}
									{new Date(schedule.at).toLocaleString(locale)}
								</button>
							) : nextClock ? (
								`${t("clock.alarmSource")}: ${nextClock.name || nextClock.time} · ${new Date(nextClock.nextAt).toLocaleString(locale)}`
							) : (
								t("clock.none")
							)}
						</p>
						<label>
							{t("clock.name")}
							<input
								maxLength={80}
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
						</label>
						<label>
							{t("clock.time")}
							<input
								type="time"
								required
								value={time}
								onChange={(e) => setTime(e.target.value)}
							/>
						</label>
						<fieldset>
							<legend>{t("clock.repeat")}</legend>
							{Array.from({ length: 7 }, (_, day) => (
								<label key={day} className="clock-day">
									<input
										type="checkbox"
										checked={days.includes(day)}
										onChange={(e) =>
											setDays(
												e.target.checked
													? [...days, day]
													: days.filter((d) => d !== day),
											)
										}
									/>
									{new Intl.DateTimeFormat(locale, { weekday: "short" }).format(
										new Date(2023, 0, 1 + day),
									)}
								</label>
							))}
						</fieldset>
						<button
							data-track-id="web.clock.save-alarm"
							onClick={submitAlarm}
							disabled={!time}
						>
							{editing ? t("clock.save") : t("clock.add")}
						</button>
						{editing && (
							<button data-track-id="web.clock.cancel-edit" onClick={resetForm}>
								{t("clock.cancel")}
							</button>
						)}
						{!data.alarms.length && <p>{t("clock.emptyAlarms")}</p>}
						{data.alarms.map((a) => (
							<div className="clock-row" key={a.id}>
								<span>
									<strong>
										{a.time} {a.name}
									</strong>
									<br />
									{a.days.length
										? a.days
												.slice()
												.sort()
												.map((d) =>
													new Intl.DateTimeFormat(locale, {
														weekday: "short",
													}).format(new Date(2023, 0, 1 + d)),
												)
												.join(", ")
										: t("clock.once")}
								</span>
								<div>
									<label>
										<input
											type="checkbox"
											checked={a.enabled}
											aria-label={`${t("clock.enabled")} ${a.name || a.time}`}
											onChange={(e) => {
												try {
													save({
														...data,
														alarms: data.alarms.map((x) =>
															x.id === a.id
																? {
																		...x,
																		enabled: e.target.checked,
																		ringing: false,
																		nextAt: e.target.checked
																			? nextAlarm(x.time, x.days, new Date())
																			: x.nextAt,
																	}
																: x,
														),
													});
												} catch {
													setError(true);
												}
											}}
										/>
										{t("clock.enabled")}
									</label>
									<button
										data-track-id="web.clock.edit-alarm"
										onClick={() => {
											setEditing(a.id);
											setName(a.name);
											setTime(a.time);
											setDays(a.days);
										}}
									>
										{t("clock.edit")}
									</button>
									<button
										data-track-id="web.clock.delete-alarm"
										onClick={() => {
											save({
												...data,
												alarms: data.alarms.filter((x) => x.id !== a.id),
											});
											if (editing === a.id) resetForm();
										}}
									>
										{t("clock.delete")}
									</button>
								</div>
							</div>
						))}
					</div>
					<div hidden={tab !== "stopwatch"}>
						<Stopwatch active={active && tab === "stopwatch"} />
					</div>
				</div>
			</div>
		</section>
	);
}
