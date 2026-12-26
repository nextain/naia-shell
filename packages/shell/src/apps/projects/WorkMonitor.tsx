import { useEffect, useRef, useState } from "react";
import { AppArt } from "../../components/IconPack";
import { ShellIcon } from "../../components/ShellIcon";
import { getLocale, t } from "../../lib/i18n";
import {
	isLocalBridgeWebFsActive,
	subscribeLocalBridgeWebFs,
} from "../../lib/web-runtime/web-fs";
import { useAppStore } from "../../stores/app";
import {
	formatLocalDate,
	formatLocalDateTime,
	subscribeAxWorkspaceChanges,
} from "../ax-dashboard/ax-store";
import {
	type Filter,
	type Snapshot,
	type Work,
	agenda,
	filters,
	loadWork,
	moveMonth,
} from "./work-board";
import "./work-monitor.css";

type AppId = "projects" | "schedule";
type View = Snapshot | "loading" | "error" | "secure";

function useWork(active: boolean) {
	const [view, setView] = useState<View>("loading");
	const reload = useRef<(() => void) | null>(null);
	useEffect(() => {
		if (!active) {
			setView("loading");
			return;
		}
		let request = 0;
		async function read() {
			const current = ++request;
			if (!window.isSecureContext && !isLocalBridgeWebFsActive()) {
				setView("secure");
				return;
			}
			try {
				const result = await loadWork();
				if (request === current) setView(result);
			} catch {
				if (request === current) setView("error");
			}
		}
		const switchSource = () => {
			setView("loading");
			void read();
		};
		const refresh = () => {
			if (!document.hidden) void read();
		};
		const disconnect = subscribeLocalBridgeWebFs(switchSource);
		const unsubscribe = subscribeAxWorkspaceChanges(refresh);
		const timer = window.setInterval(refresh, 30000);
		document.addEventListener("visibilitychange", refresh);
		reload.current = switchSource;
		switchSource();
		return () => {
			reload.current = null;
			request++;
			disconnect();
			unsubscribe();
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [active]);
	return { view, refresh: () => reload.current?.() };
}

function TaskRow({ task }: { task: Work }) {
	const late =
		task.due &&
		(task.status === "active" || task.status === "waiting") &&
		(task.due.length === 10
			? task.due < formatLocalDate(new Date())
			: task.due < formatLocalDateTime(new Date()));
	return (
		<li className="work-item" data-status={task.status}>
			<div className="work-meta">
				<span>{t(`workBoard.${task.status}`)}</span>
				<bdi>{task.owner}</bdi>
				{task.scheduled && (
					<time dateTime={task.scheduled}>
						{t("workBoard.schedule")} {task.scheduled.replace("T", " ")}
					</time>
				)}
				{task.due && (
					<time dateTime={task.due} data-late={Boolean(late)}>
						{t(late ? "workBoard.overdue" : "workBoard.due")}{" "}
						{task.due.replace("T", " ")}
					</time>
				)}
			</div>
			<strong dir="auto">{task.title}</strong>
			{task.note && <p dir="auto">{task.note}</p>}
		</li>
	);
}

function Board({ data }: { data?: Snapshot }) {
	const [filter, setFilter] = useState<Filter>("all");
	const [query, setQuery] = useState("");
	const term = query.trim().toLocaleLowerCase();
	const matches =
		data?.tasks.filter(
			(task) =>
				!term ||
				[task.owner, task.title, task.note].some((value) =>
					value.toLocaleLowerCase().includes(term),
				),
		) ?? [];
	const visible = matches.filter(
		(task) => filter === "all" || task.status === filter,
	);
	return (
		<>
			<p className="work-hint">{t("workBoard.description")}</p>
			<div className="work-filters">
				{filters.map((id) => (
					<button
						type="button"
						data-track-id="web.work.filter"
						key={id}
						data-filter={id}
						aria-pressed={id === filter}
						onClick={() => setFilter(id)}
					>
						{t(`workBoard.${id}`)}
						{data && (
							<b>
								{id === "all"
									? matches.length
									: matches.filter((task) => task.status === id).length}
							</b>
						)}
					</button>
				))}
			</div>
			<input
				type="search"
				aria-label={t("workBoard.search")}
				placeholder={t("workBoard.search")}
				value={query}
				onChange={(e) => setQuery(e.target.value)}
			/>
			{data &&
				(visible.length ? (
					<ul>
						{visible.map((task) => (
							<TaskRow task={task} key={task.key} />
						))}
					</ul>
				) : (
					<output className="work-empty">
						{t(data.tasks.length ? "bgm.noResults" : "workBoard.empty")}
					</output>
				))}
		</>
	);
}

function Calendar({ data, active }: { data?: Snapshot; active: boolean }) {
	const [date, select] = useState(() => new Date());
	useEffect(() => {
		if (!active) return;
		try {
			const raw = sessionStorage.getItem("naia-schedule-open-date");
			if (raw && Number.isFinite(Number(raw))) select(new Date(Number(raw)));
			sessionStorage.removeItem("naia-schedule-open-date");
		} catch {
			/* Keep the current calendar date if storage is unavailable. */
		}
	}, [active]);
	const today = formatLocalDate(new Date());
	const locale = getLocale();
	const month = date.getMonth();
	const year = date.getFullYear();
	const first = new Date(year, month, 1).getDay();
	const days = new Date(year, month + 1, 0).getDate();
	const fmt = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
	const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
	const day = data && agenda(data, date);
	return (
		<div className="work-calendar">
			<div>
				<div className="work-month">
					<h3>
						{date.toLocaleDateString(locale, {
							year: "numeric",
							month: "long",
						})}
					</h3>
					<button
						type="button"
						data-track-id="web.schedule.previous"
						aria-label={t("workBoard.previous")}
						onClick={() => select(moveMonth(date, -1))}
					>
						<ShellIcon name="chevronLeft" />
					</button>
					<button
						type="button"
						data-track-id="web.schedule.today"
						onClick={() => select(new Date())}
					>
						{t("workBoard.today")}
					</button>
					<button
						type="button"
						data-track-id="web.schedule.next"
						aria-label={t("workBoard.next")}
						onClick={() => select(moveMonth(date, 1))}
					>
						<ShellIcon name="chevronRight" />
					</button>
				</div>
				<div className="work-days">
					{Array.from({ length: 7 }, (_, i) => (
						<span key={i.toString()}>
							{weekday.format(new Date(2023, 0, 1 + i))}
						</span>
					))}
					{Array.from({ length: days }, (_, i) => {
						const d = new Date(year, month, i + 1);
						const key = formatLocalDate(d);
						const entries = data && agenda(data, d);
						const labels = [fmt.format(d)];
						if (entries?.events.length)
							labels.push(
								`${t("workBoard.schedule")} ${entries.events.length}`,
							);
						if (entries?.deadlines.length)
							labels.push(`${t("workBoard.due")} ${entries.deadlines.length}`);
						return (
							<button
								key={key}
								type="button"
								data-track-id="web.schedule.date"
								data-date={key}
								aria-pressed={i + 1 === date.getDate()}
								aria-current={key === today ? "date" : undefined}
								aria-label={labels.join(", ")}
								style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
								onClick={() => select(d)}
							>
								{(i + 1).toLocaleString(locale)}
								<span className="work-marks" aria-hidden="true">
									{Boolean(entries?.events.length) && <i />}
									{Boolean(entries?.deadlines.length) && (
										<i className="work-mark-due" />
									)}
								</span>
							</button>
						);
					})}
				</div>
			</div>
			<section className="work-agenda" aria-live="polite">
				<h3>{fmt.format(date)}</h3>
				{day &&
					(day.events.length || day.deadlines.length ? (
						<ul>
							{day.events.map((event) => (
								<li key={event.id} className="work-item">
									<div className="work-meta">
										<span>
											{t(
												event.kind === "task"
													? "workBoard.title"
													: "workBoard.schedule",
											)}
										</span>
										<time dateTime={event.start}>
											{event.allDay || event.start.length === 10
												? t("workBoard.allDay")
												: event.start.slice(11, 16)}
											{!event.allDay &&
												event.end &&
												event.end !== event.start &&
												event.end.length > 10 &&
												` – ${event.end.slice(11, 16)}`}
										</time>
										{event.status === "done" && <b>{t("workBoard.done")}</b>}
									</div>
									<strong dir="auto">{event.title}</strong>
									{event.memo && <p dir="auto">{event.memo}</p>}
								</li>
							))}
							{day.deadlines.map((task) => (
								<TaskRow task={task} key={task.key} />
							))}
						</ul>
					) : (
						<p className="work-empty">{t("workBoard.free")}</p>
					))}
			</section>
		</div>
	);
}

export default function WorkMonitor({ app }: { app: AppId }) {
	const active = useAppStore((s) => s.activeApp === app);
	const open = useAppStore((s) => s.setActiveApp);
	const { view, refresh } = useWork(active);
	const data = typeof view === "object" ? view : undefined;
	const board = app === "projects";
	return (
		<section
			className="work-monitor"
			data-testid={board ? "work-board" : "work-calendar"}
		>
			<header>
				<AppArt id={app} size={36}>
					<ShellIcon name={board ? "tasks" : "calendar"} />
				</AppArt>
				<h2>{t(board ? "workBoard.title" : "workBoard.schedule")}</h2>
				<button
					type="button"
					data-track-id="web.work.switch"
					onClick={() => open(board ? "schedule" : "projects")}
				>
					<ShellIcon name={board ? "calendar" : "tasks"} />
					{t(board ? "workBoard.schedule" : "workBoard.title")}
				</button>
				<button
					type="button"
					data-track-id="web.work.refresh"
					aria-label={t("progress.refresh")}
					onClick={refresh}
				>
					<ShellIcon name="rotate" />
				</button>
				<button
					type="button"
					data-track-id="web.work.close"
					aria-label={t("shellUi.close")}
					onClick={() => open(null)}
				>
					<ShellIcon name="close" />
				</button>
			</header>
			<div className="work-scroll">
				<div className="work-content">
					{view === "loading" && <output>{t("progress.loading")}</output>}
					{view === "secure" && <output>{t("workBoard.secure")}</output>}
					{view === "error" && (
						<p role="alert">
							{t("workBoard.error")}{" "}
							<button
								type="button"
								data-track-id="web.work.retry"
								onClick={refresh}
							>
								{t("common.retry")}
							</button>
						</p>
					)}
					{board ? (
						<Board data={data} />
					) : (
						<Calendar data={data} active={active} />
					)}
				</div>
			</div>
		</section>
	);
}
