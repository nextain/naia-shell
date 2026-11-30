// Host shell for the single-source `@naia-adk/dashboard/embed` AX dashboard.
// Lazy-loaded (see index.tsx): the embed, its scoped Tailwind CSS and the OPFS
// adapter never reach the entry bundle.
import {
	AxDashboardEmbed,
	type AxDashboardAdapter,
	type EmbedTabId,
} from "@naia-adk/dashboard/embed";
import axEmbedCss from "virtual:ax-embed-css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AppCenterProps } from "../../lib/app-registry";
import "./ax-dashboard.css";
import { AxVibeHost } from "./AxVibeHost";
import {
	AX_OPEN_VIBE_EVENT,
	consumePendingAxVibePath,
} from "./ax-vibe-open";
import {
	type AxReminderAlert,
	createWebPreviewFromDoc,
	ensureAxSeedData,
	subscribeAxWorkspaceChanges,
} from "./ax-store";
import {
	type AxReminderWatcherHandle,
	startAxReminderWatcher,
} from "./ax-reminder-runner";
import { AX_TOOL_NAMES, executeAxTool } from "./ax-tools";
import { AxDocClassroomActions } from "./AxDocExtra";
import { createOpfsEmbedAdapter, emitAxPromptRequest } from "./embed-adapter";

const STYLE_ID = "ax-embed-css";
const SCOPE_TO_TAB: Record<string, EmbedTabId | undefined> = {
	docs: "docs",
	vibe: "docs",
	notes: "docs",
	decisions: "decisions",
	work: "work",
	schedule: "schedule",
};

/** Mount the compiled `.ax-embed` stylesheet only while the dashboard is mounted. */
function useAxEmbedStyle(): void {
	useEffect(() => {
		let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
		const created = !el;
		if (!el) {
			el = document.createElement("style");
			el.id = STYLE_ID;
			el.textContent = axEmbedCss;
			document.head.appendChild(el);
		}
		return () => {
			if (created) el?.remove();
		};
	}, []);
}

export default function AxDashboardApp({ naia }: AppCenterProps) {
	useAxEmbedStyle();
	const [rev, setRev] = useState(0);
	const [dueReminders, setDueReminders] = useState<AxReminderAlert[]>([]);
	const [preview, setPreview] = useState<{ open: boolean; path: string | null }>({
		open: false,
		path: null,
	});
	const tabRef = useRef<EmbedTabId>("docs");
	const reminderWatcherRef = useRef<AxReminderWatcherHandle | null>(null);

	useEffect(() => {
		const watcher = startAxReminderWatcher({
			onAlerts: (alerts) => {
				setDueReminders((prev) => {
					const seen = new Set(
						prev.map((a) => `${a.item.id}:${a.occurrenceKey}`),
					);
					const next = [...prev];
					for (const alert of alerts) {
						const key = `${alert.item.id}:${alert.occurrenceKey}`;
						if (!seen.has(key)) {
							seen.add(key);
							next.push(alert);
						}
					}
					return next;
				});
			},
		});
		reminderWatcherRef.current = watcher;
		return () => {
			watcher.stop();
			if (reminderWatcherRef.current === watcher) {
				reminderWatcherRef.current = null;
			}
		};
	}, []);

	useEffect(() => {
		void ensureAxSeedData().then(() => setRev((r) => r + 1));
	}, []);

	useEffect(() => {
		const pending = consumePendingAxVibePath();
		if (pending) {
			setPreview({ open: true, path: pending });
		}
		if (typeof window === "undefined") return;
		const onOpenVibe = (event: Event) => {
			const detail = (event as CustomEvent<{ path?: string }>).detail;
			const nextPath = detail?.path?.trim();
			if (nextPath) {
				consumePendingAxVibePath();
				setPreview({ open: true, path: nextPath });
			}
		};
		window.addEventListener(AX_OPEN_VIBE_EVENT, onOpenVibe);
		return () => {
			window.removeEventListener(AX_OPEN_VIBE_EVENT, onOpenVibe);
		};
	}, []);

	// Naia tool handlers (skill_ax_*) stay live while the dashboard is mounted.
	useEffect(() => {
		const unsubs = AX_TOOL_NAMES.map((toolName) =>
			naia.onToolCall(toolName, async (args) => {
				const result = await executeAxTool(toolName, args);
				if (result.isError) throw new Error(result.output);
				return result.output;
			}),
		);
		return () => {
			for (const unsub of unsubs) unsub();
		};
	}, [naia]);

	// Live sync: Track 2 chat approval codes / tool writes -> refresh the active tab.
	useEffect(
		() =>
			subscribeAxWorkspaceChanges((event) => {
				if (event.scope === "schedule") {
					void reminderWatcherRef.current?.checkNow();
				}
				const tab = SCOPE_TO_TAB[event.scope];
				if (tab && tab === tabRef.current) setRev((r) => r + 1);
			}),
		[],
	);

	useEffect(() => {
		naia.pushContext({ type: "ax-dashboard", data: { activeTab: tabRef.current } });
	}, [naia]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: rev forces a fresh controller
	const adapter = useMemo<AxDashboardAdapter>(() => {
		const openPanel = (path: string) => setPreview({ open: true, path });
		const base = createOpfsEmbedAdapter({
			naia,
			openPreviewPanel: openPanel,
			openPreviewUrl: (url) => {
				window.open(url, "_blank", "noopener");
			},
			renderDocExtra: (docPath) => (
				<AxDocClassroomActions
					docPath={docPath}
					onPrompt={emitAxPromptRequest}
					onPreview={(p) => {
						if (/\.html?$/i.test(p)) openPanel(p);
						else void createWebPreviewFromDoc(p).then((c) => openPanel(c.path));
					}}
				/>
			),
		});
		const track =
			<A extends unknown[], R>(tab: EmbedTabId, fn: (...a: A) => R) =>
			(...a: A): R => {
				tabRef.current = tab;
				return fn(...a);
			};
		return {
			...base,
			docs: { ...base.docs, listTree: track("docs", base.docs.listTree) },
			work: { loadLedger: track("work", base.work.loadLedger) },
			schedule: { ...base.schedule, loadSchedule: track("schedule", base.schedule.loadSchedule) },
			decisions: { ...base.decisions, loadDecisions: track("decisions", base.decisions.loadDecisions) },
		};
	}, [naia, rev]);

	const dismissReminder = (alert: AxReminderAlert) => {
		setDueReminders((prev) =>
			prev.filter(
				(entry) =>
					!(
						entry.item.id === alert.item.id &&
						entry.occurrenceKey === alert.occurrenceKey
					),
			),
		);
		void reminderWatcherRef.current?.acknowledge(
			alert.item.id,
			alert.occurrenceKey,
		);
	};

	return (
		<div
			data-testid="ax-dashboard-root"
			className="ax-embed"
			style={{ position: "relative", height: "100%", overflow: "auto" }}
		>
			{dueReminders.length > 0 && (
				<div
					data-testid="ax-reminder-banner"
					role="alert"
					style={{
						margin: "12px 12px 0",
						padding: "10px 14px",
						borderRadius: 10,
						background: "rgba(245, 158, 11, 0.16)",
						border: "1px solid rgba(245, 158, 11, 0.45)",
						display: "flex",
						flexDirection: "column",
						gap: 6,
					}}
				>
					{dueReminders.map((alert) => (
						<div
							key={`${alert.item.id}:${alert.occurrenceKey}`}
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 12,
							}}
						>
							<span style={{ fontSize: 13, fontWeight: 600 }}>
								일정 알림: {alert.item.title} ({alert.occurrenceKey})
							</span>
							<button
								type="button"
								data-testid={`ax-reminder-ack-${alert.item.id}`}
								onClick={() => dismissReminder(alert)}
								style={{
									padding: "3px 10px",
									borderRadius: 6,
									fontSize: 12,
									cursor: "pointer",
								}}
							>
								확인
							</button>
						</div>
					))}
				</div>
			)}
			<div className="p-3">
				<AxDashboardEmbed key={rev} adapter={adapter} locale="ko" initialTab={tabRef.current} />
			</div>
			{preview.open && (
				<AxVibeHost
					initialPath={preview.path}
					onClose={() => setPreview({ open: false, path: null })}
				/>
			)}
		</div>
	);
}
