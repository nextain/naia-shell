// Host shell for the single-source `@naia-adk/dashboard/embed` AX dashboard.
// Lazy-loaded (see index.tsx): the embed, its scoped Tailwind CSS and the OPFS
// adapter never reach the entry bundle.
import {
	AxDashboardEmbed,
	type AxDashboardAdapter,
	type EmbedTabId,
} from "@naia-adk/dashboard/embed";
import axEmbedCss from "virtual:ax-embed-css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppCenterProps } from "../../lib/app-registry";
import { useAppStore } from "../../stores/app";
import "./ax-dashboard.css";
import { AxVibeHost } from "./AxVibeHost";
import {
	AX_OPEN_VIBE_EVENT,
	consumePendingAxVibePath,
} from "./ax-vibe-open";
import {
	createWebPreviewFromDoc,
	ensureAxSeedData,
	subscribeAxWorkspaceChanges,
} from "./ax-store";
import { AX_TOOL_NAMES, executeAxTool } from "./ax-tools";
import { AxDocClassroomActions } from "./AxDocExtra";
import {
	createOpfsEmbedAdapter,
	emitAxPromptRequest,
	findDefaultOpenDocPath,
} from "./embed-adapter";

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
	const [pendingDefaultDocPath, setPendingDefaultDocPath] = useState<string | null>(null);
	const [preview, setPreview] = useState<{ open: boolean; path: string | null }>({
		open: false,
		path: null,
	});
	const rootRef = useRef<HTMLDivElement>(null);
	const hasAutoOpenedDefaultDocRef = useRef(false);
	const tabRef = useRef<EmbedTabId>("docs");
	const activeDocPathRef = useRef<string | null>(null);
	const activeApp = useAppStore((s) => s.activeApp);

	const pushDashboardContext = useCallback(() => {
		const data: Record<string, unknown> = { activeTab: tabRef.current };
		if (tabRef.current === "docs" && activeDocPathRef.current) {
			data.activeDocPath = activeDocPathRef.current;
		}
		naia.pushContext({ type: "ax-dashboard", data });
	}, [naia]);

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
				const tab = SCOPE_TO_TAB[event.scope];
				if (tab && tab === tabRef.current) setRev((r) => r + 1);
			}),
		[],
	);

	useEffect(() => {
		pushDashboardContext();
	}, [pushDashboardContext]);

	useEffect(() => {
		if (activeApp === "ax-dashboard") {
			pushDashboardContext();
		}
	}, [activeApp, pushDashboardContext]);

	useEffect(() => {
		if (!pendingDefaultDocPath || hasAutoOpenedDefaultDocRef.current) return;
		const targetTestId = `embed-doc-${pendingDefaultDocPath}`;
		let cancelled = false;
		let timerId: ReturnType<typeof setTimeout> | null = null;
		const tryClick = (attempt = 0) => {
			if (cancelled || hasAutoOpenedDefaultDocRef.current) return;
			const root = rootRef.current;
			if (root) {
				const buttons = root.querySelectorAll<HTMLButtonElement>("button[data-testid]");
				for (const btn of Array.from(buttons)) {
					if (btn.getAttribute("data-testid") === targetTestId) {
						hasAutoOpenedDefaultDocRef.current = true;
						setPendingDefaultDocPath(null);
						btn.click();
						return;
					}
				}
			}
			if (attempt < 10) {
				timerId = setTimeout(() => tryClick(attempt + 1), 16);
			}
		};
		timerId = setTimeout(() => tryClick(0), 0);
		return () => {
			cancelled = true;
			if (timerId !== null) clearTimeout(timerId);
		};
	}, [pendingDefaultDocPath, rev]);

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
				const tabChanged = tabRef.current !== tab;
				tabRef.current = tab;
				if (tab !== "docs") {
					activeDocPathRef.current = null;
				}
				if (tabChanged) {
					pushDashboardContext();
				}
				return fn(...a);
			};
		const listTreeWithDefault = async () => {
			tabRef.current = "docs";
			const tree = await base.docs.listTree();
			if (!hasAutoOpenedDefaultDocRef.current) {
				const defaultPath = findDefaultOpenDocPath(tree);
				if (defaultPath) {
					setPendingDefaultDocPath(defaultPath);
				}
			}
			return tree;
		};
		return {
			...base,
			docs: {
				...base.docs,
				listTree: track("docs", listTreeWithDefault),
				readDoc: async (path: string) => {
					const content = await base.docs.readDoc(path);
					tabRef.current = "docs";
					activeDocPathRef.current = path;
					pushDashboardContext();
					return content;
				},
				...(base.docs.writeDoc
					? {
							writeDoc: async (path: string, content: string) => {
								await base.docs.writeDoc!(path, content);
								tabRef.current = "docs";
								activeDocPathRef.current = path;
								pushDashboardContext();
							},
						}
					: {}),
			},
			work: { loadLedger: track("work", base.work.loadLedger) },
			schedule: { ...base.schedule, loadSchedule: track("schedule", base.schedule.loadSchedule) },
			decisions: { ...base.decisions, loadDecisions: track("decisions", base.decisions.loadDecisions) },
			onActiveDocChange({ tab, docPath }) {
				tabRef.current = tab;
				activeDocPathRef.current = docPath;
				pushDashboardContext();
			},
		};
	}, [naia, pushDashboardContext, rev]);

	return (
		<div
			ref={rootRef}
			data-testid="ax-dashboard-root"
			className="ax-embed"
			style={{ position: "relative", height: "100%", overflow: "auto" }}
		>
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
