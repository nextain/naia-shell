import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import {
	advanceAlarms,
	readClock,
	resolveAlarm,
	saveClock,
	subscribeClock,
	type ClockData,
} from "./clock-store";
import "./clock.css";

export function ClockAlarmHost() {
	const [data, setData] = useState<ClockData>({ zones: [], alarms: [] });
	const [error, setError] = useState(false);
	const [soundBlocked, setSoundBlocked] = useState(false);
	useEffect(() => {
		let snapshot: ClockData | null = null;
		let pending = false;
		const update = () => {
			try {
				snapshot = readClock();
				setData(snapshot);
				setError(false);
			} catch {
				setError(true);
			}
		};
		const checkDue = () => {
			try {
				const current = readClock();
				const result = advanceAlarms(current, Date.now());
				if (result.data !== current) {
					saveClock(result.data);
					if (result.fired) {
						setSoundBlocked(false);
						try {
							const audio = new AudioContext();
							const oscillator = audio.createOscillator();
							const gain = audio.createGain();
							oscillator.connect(gain);
							gain.connect(audio.destination);
							gain.gain.value = 0.08;
							oscillator.start();
							oscillator.stop(audio.currentTime + 0.4);
							if (audio.state !== "running") {
								setSoundBlocked(true);
								window.setTimeout(() => {
									if (audio.state === "suspended") void audio.close();
								}, 2500);
							}
							void audio
								.resume()
								.then(() => {
									setSoundBlocked(audio.state !== "running");
								})
								.catch(() => setSoundBlocked(true));
							oscillator.onended = () => {
								void audio.close();
							};
						} catch {
							setSoundBlocked(true);
						}
					}
				}
				snapshot = result.data;
				setData(snapshot);
				setError(false);
			} catch {
				setError(true);
			}
		};
		const tick = async () => {
			if (
				pending ||
				!snapshot?.alarms.some(
					(a) => a.enabled && !a.ringing && a.nextAt <= Date.now(),
				)
			)
				return;
			pending = true;
			try {
				// Re-read under the shared lock so only one tab sounds a due alarm.
				if (navigator.locks)
					await navigator.locks.request("naia-clock-due", checkDue);
				else checkDue();
			} catch {
				setError(true);
			} finally {
				pending = false;
			}
		};
		const unsub = subscribeClock(update);
		update();
		tick();
		const timer = window.setInterval(tick, 1000);
		return () => {
			unsub();
			window.clearInterval(timer);
		};
	}, []);
	function resolve(id: string, snooze: boolean) {
		try {
			const current = readClock();
			saveClock({
				...current,
				alarms: current.alarms.map((a) =>
					a.id === id && a.ringing ? resolveAlarm(a, Date.now(), snooze) : a,
				),
			});
			setError(false);
		} catch {
			setError(true);
		}
	}
	if (!error && !data.alarms.some((a) => a.ringing)) return null;
	return (
		<div
			className="clock-alarm-banner"
			role="alert"
			data-testid="clock-alarm-banner"
		>
			{error && <p>{t("clock.storageError")}</p>}
			{data.alarms
				.filter((a) => a.ringing)
				.map((a) => (
					<div key={a.id}>
						<strong>
							{t("clock.alarmSource")}: {a.name || t("clock.alarm")} ({a.time})
						</strong>
						{soundBlocked && <p>{t("clock.soundBlocked")}</p>}
						<div>
							<button
								data-track-id="web.clock.snooze"
								onClick={() => resolve(a.id, true)}
							>
								{t("clock.snooze")}
							</button>{" "}
							<button
								data-track-id="web.clock.dismiss"
								onClick={() => resolve(a.id, false)}
							>
								{t("clock.dismiss")}
							</button>
						</div>
					</div>
				))}
		</div>
	);
}
