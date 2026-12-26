import { useEffect, useState, useSyncExternalStore } from "react";
import type { Announcement } from "../lib/announcements";
import { fetchOpenMeteoWeather } from "../lib/current-weather";
import { getLocale, t } from "../lib/i18n";
import { useAppStore } from "../stores/app";
import { WebCreditChip } from "./WebCreditChip";
import { WebQuickDialog } from "./WebQuickDialog";
import "./WidgetBar.css";

const names = [
	"weather",
	"clock",
	"notifications",
	"profile",
	"credits",
] as const;
type Widget = (typeof names)[number];
interface Options extends Record<Widget, boolean> {
	music: "normal" | "small" | "hidden";
	side: "left" | "right";
}
const defaults: Options = {
	weather: true,
	clock: true,
	notifications: true,
	profile: true,
	credits: false,
	music: "normal",
	side: "left",
};
const key = "naia-web-widgets-v1";
function read(): Options {
	try {
		const saved = JSON.parse(localStorage.getItem(key) || "{}");
		const result = { ...defaults };
		for (const name of names)
			if (typeof saved?.[name] === "boolean") result[name] = saved[name];
		if (saved?.music === "hidden" || saved?.music === "small")
			result.music = saved.music;
		if (saved?.side === "right") result.side = "right";
		return result;
	} catch {
		return defaults;
	}
}
let current = read();
const listeners = new Set<() => void>();
function publish(value: Options) {
	current = value;
	for (const notify of listeners) notify();
}
function write(patch: Partial<Options>) {
	const next = { ...current, ...patch };
	try {
		localStorage.setItem(key, JSON.stringify(next));
	} catch {
		/* session preference */
	}
	publish(next);
}
function onStorage(e: StorageEvent) {
	if (!e.key || e.key === key) publish(read());
}
function subscribe(cb: () => void) {
	if (!listeners.size) window.addEventListener("storage", onStorage);
	listeners.add(cb);
	return () => {
		listeners.delete(cb);
		if (!listeners.size) window.removeEventListener("storage", onStorage);
	};
}
export const useWidgetOptions = () =>
	useSyncExternalStore(subscribe, () => current);
const paths: Record<Widget, string> = {
	weather:
		"M7 17a4 4 0 0 1-.4-8 6 6 0 0 1 11.5 2A3 3 0 1 1 18 17H7ZM4 7a4 4 0 0 1 7-3",
	clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
	notifications:
		"M5 16c2-2 1-4 1-7a6 6 0 0 1 12 0c0 3-1 5 1 7l1 1H4zm5 4a2.5 2.5 0 0 0 4 0",
	profile: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-1a8 6 0 0 1 16 0v1",
	credits: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM15 9a4 4 0 1 0 0 6",
};
function Glyph({ name }: { name: Widget }) {
	return (
		<svg
			width="21"
			height="21"
			viewBox="0 0 24 24"
			stroke="currentColor"
			fill="none"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={paths[name]} />
		</svg>
	);
}
export function WidgetSettings() {
	const options = useWidgetOptions();
	return (
		<div className="widget-controls" data-testid="widget-settings">
			{names.map((name) => (
				<label key={name}>
					<Glyph name={name} /> {t(`widget.${name}` as "widget.clock")}
					<input
						role="switch"
						aria-checked={options[name]}
						type="checkbox"
						data-testid={`widget-toggle-${name}`}
						checked={options[name]}
						onChange={(e) => write({ [name]: e.target.checked })}
					/>
				</label>
			))}
			{(["music", "side"] as const).map((group) => (
				<fieldset key={group}>
					<legend>
						{t(group === "music" ? "widget.music" : "widget.side")}
					</legend>
					<div>
						{(group === "music"
							? (["normal", "small", "hidden"] as const)
							: (["left", "right"] as const)
						).map((value) => (
							<button
								data-track-id="web.widget-bar.set-option"
								type="button"
								data-testid={`widget-${value}`}
								key={value}
								aria-pressed={options[group] === value}
								onClick={() => write({ [group]: value })}
							>
								{t(`widget.${value}` as "widget.normal")}
							</button>
						))}
					</div>
				</fieldset>
			))}
		</div>
	);
}
function Weather() {
	const [temp, setTemp] = useState<number>();
	const [state, setState] = useState<"ask" | "loading" | "error" | "ready">(
		"ask",
	);
	const [open, toggle] = useState(false);
	const [request] = useState<{ current?: AbortController }>({});
	useEffect(() => () => request.current?.abort(), [request]);
	function load() {
		if (!navigator.geolocation || !window.isSecureContext) {
			setState("error");
			return;
		}
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setState("loading");
		navigator.geolocation.getCurrentPosition(
			async ({ coords }) => {
				if (controller.signal.aborted) return;
				try {
					const data = await fetchOpenMeteoWeather(
						Math.round(coords.latitude * 10) / 10,
						Math.round(coords.longitude * 10) / 10,
						controller.signal,
					);
					if (controller.signal.aborted) return;
					setTemp(Math.round(data.tempC));
					setState("ready");
				} catch {
					if (!controller.signal.aborted) setState("error");
				}
			},
			() => {
				if (!controller.signal.aborted) setState("error");
			},
			{ timeout: 10000, maximumAge: 900000, enableHighAccuracy: false },
		);
	}
	return (
		<div className="hud-control">
			<button
				data-track-id="web.widget-bar.weather"
				type="button"
				aria-expanded={open}
				aria-haspopup="dialog"
				aria-label={t("widget.weather")}
				onClick={(event) => {
					event.currentTarget.focus();
					toggle(true);
				}}
			>
				<Glyph name="weather" />
				{temp !== undefined && <span>{temp}°</span>}
			</button>
			{open && (
				<WebQuickDialog
					icon={<Glyph name="weather" />}
					title={t("widget.weather")}
					onClose={() => {
						request.current?.abort();
						if (state === "loading") setState("ask");
						toggle(false);
					}}
				>
					{temp !== undefined && <strong dir="ltr">{temp} °C</strong>}
					<output>
						{t(
							state === "error"
								? "widget.weatherError"
								: "widget.weatherConsent",
						)}
					</output>
					<button
						data-track-id="web.widget-bar.load-weather"
						type="button"
						disabled={state === "loading"}
						onClick={load}
					>
						{t(state === "loading" ? "progress.loading" : "widget.weatherNow")}
					</button>
				</WebQuickDialog>
			)}
		</div>
	);
}
function Clock() {
	const [now, update] = useState(() => new Date());
	useEffect(() => {
		const id = window.setInterval(() => update(new Date()), 10000);
		return () => clearInterval(id);
	}, []);
	return (
		<button
			type="button"
			data-track-id="web.widget-bar.clock"
			aria-label={t("widget.clock")}
			onClick={() => useAppStore.getState().setActiveApp("clock")}
		>
			<Glyph name="clock" />
			<time dir="ltr" data-testid="widget-clock" dateTime={now.toISOString()}>
				{now.toLocaleTimeString(getLocale(), {
					hour: "2-digit",
					minute: "2-digit",
					hour12: false,
				})}
			</time>
		</button>
	);
}
export function WidgetBar({
	announcements = [],
}: { announcements?: Announcement[] }) {
	const o = useWidgetOptions();
	const [open, setOpen] = useState(false);
	const locale = getLocale();
	if (!names.some((k) => o[k])) return null;
	return (
		<div className="widget-bar" data-testid="widget-bar">
			{o.weather && <Weather />}
			{o.clock && <Clock />}
			{o.notifications && (
				<div className="hud-control">
					<button
						data-track-id="web.widget-bar.notifications"
						aria-haspopup="dialog"
						type="button"
						aria-label={t("widget.notifications")}
						aria-expanded={open}
						onClick={(event) => {
							event.currentTarget.focus();
							setOpen(true);
						}}
					>
						<Glyph name="notifications" />
						{announcements.length > 0 && <b>{announcements.length}</b>}
					</button>
					{open && (
						<WebQuickDialog
							title={t("widget.notifications")}
							icon={<Glyph name="notifications" />}
							onClose={() => setOpen(false)}
						>
							<div aria-live="polite">
								{announcements.length ? (
									announcements.map((item) => (
										<p key={item.id}>
											{item.title[locale] ?? item.title.en ?? item.title.ko}
										</p>
									))
								) : (
									<p>{t("widget.empty")}</p>
								)}
							</div>
						</WebQuickDialog>
					)}
				</div>
			)}
			{o.credits && <WebCreditChip />}
			{o.profile && (
				<button
					data-track-id="web.widget-bar.profile"
					type="button"
					aria-label={t("widget.profile")}
					onClick={() => {
						const state = useAppStore.getState();
						state.setRequestedSettingsTab("profile");
						state.setActiveApp("settings");
					}}
				>
					<Glyph name="profile" />
				</button>
			)}
		</div>
	);
}
