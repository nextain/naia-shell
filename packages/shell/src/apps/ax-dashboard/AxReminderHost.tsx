import { useEffect, useRef, useState } from "react";
import {
	type AxReminderWatcherHandle,
	formatReminderLocalTime,
	startAxReminderWatcher,
} from "./ax-reminder-runner";
import {
	type AxReminderAlert,
	subscribeAxWorkspaceChanges,
} from "./ax-store";
import { controlFontSize, scaledFontSize } from "../../lib/ui-font-scale";

function alertKey(alert: AxReminderAlert): string {
	return `${alert.item.id}:${alert.occurrenceKey}`;
}

function readNotificationPermission(): NotificationPermission | "unsupported" {
	if (typeof Notification === "undefined") return "unsupported";
	try {
		return Notification.permission;
	} catch {
		return "unsupported";
	}
}

/**
 * Shell-level AX schedule reminder watcher & floating banner.
 * Mounted outside app keep-alive slots so due schedules alert the user
 * even when the AX dashboard app has never been opened or is inactive.
 */
export function AxReminderHost() {
	const [dueReminders, setDueReminders] = useState<AxReminderAlert[]>([]);
	const [notifPermission, setNotifPermission] = useState<
		NotificationPermission | "unsupported"
	>(() => readNotificationPermission());
	const watcherRef = useRef<AxReminderWatcherHandle | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		const watcher = startAxReminderWatcher({
			onAlerts: (alerts) => {
				if (!mountedRef.current) return;
				setDueReminders((prev) => {
					const seen = new Set(prev.map(alertKey));
					const next = [...prev];
					for (const alert of alerts) {
						const key = alertKey(alert);
						if (!seen.has(key)) {
							seen.add(key);
							next.push(alert);
						}
					}
					return next;
				});
			},
		});
		watcherRef.current = watcher;

		const unsub = subscribeAxWorkspaceChanges((event) => {
			if (event.scope === "schedule") {
				void watcher.checkNow();
			}
		});

		return () => {
			mountedRef.current = false;
			unsub();
			watcher.stop();
			if (watcherRef.current === watcher) {
				watcherRef.current = null;
			}
		};
	}, []);

	const dismissReminder = (alert: AxReminderAlert) => {
		const targetKey = alertKey(alert);
		setDueReminders((prev) =>
			prev.filter((entry) => alertKey(entry) !== targetKey),
		);
		const watcher = watcherRef.current;
		if (!watcher) return;
		watcher
			.acknowledge(alert.item.id, alert.occurrenceKey)
			.catch(() => {
				if (!mountedRef.current) return;
				setDueReminders((prev) => {
					if (prev.some((entry) => alertKey(entry) === targetKey)) return prev;
					return [alert, ...prev];
				});
			});
	};

	const requestBrowserPermission = async () => {
		if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") {
			return;
		}
		try {
			const next = await Notification.requestPermission();
			if (mountedRef.current) {
				setNotifPermission(next);
			}
		} catch {
			// Ignore browser permission request failures
		}
	};

	if (dueReminders.length === 0) return null;

	return (
		<div
			data-testid="ax-reminder-banner"
			role="alert"
			style={{
				position: "fixed",
				top: 12,
				left: "50%",
				transform: "translateX(-50%)",
				zIndex: 900,
				maxWidth: "min(520px, calc(100vw - 24px))",
				width: "100%",
				padding: "10px 14px",
				borderRadius: 10,
				background: "rgba(30, 24, 14, 0.94)",
				color: "#fef3c7",
				border: "1px solid rgba(245, 158, 11, 0.55)",
				boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
				display: "flex",
				flexDirection: "column",
				gap: 6,
			}}
		>
			{dueReminders.map((alert) => (
				<div
					key={alertKey(alert)}
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 12,
					}}
				>
					<span style={{ fontSize: scaledFontSize(13), fontWeight: 600 }}>
						일정 알림: {alert.item.title} ({formatReminderLocalTime(alert.occurrenceKey)})
					</span>
					<div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
						{notifPermission === "default" && (
							<button data-track-id="web.ax-reminder-host.allow-notifications"
								type="button"
								data-testid="ax-reminder-enable-browser-notif"
								onClick={() => void requestBrowserPermission()}
								style={{
									padding: "3px 8px",
									borderRadius: 6,
									fontSize: controlFontSize(11),
									cursor: "pointer",
								}}
							>
								브라우저 알림 허용
							</button>
						)}
						<button data-track-id="web.ax-reminder-host.dismiss"
							type="button"
							data-testid={`ax-reminder-ack-${alert.item.id}`}
							onClick={() => dismissReminder(alert)}
							style={{
								padding: "3px 10px",
								borderRadius: 6,
								fontSize: controlFontSize(12),
								cursor: "pointer",
							}}
						>
							확인
						</button>
					</div>
				</div>
			))}
		</div>
	);
}
