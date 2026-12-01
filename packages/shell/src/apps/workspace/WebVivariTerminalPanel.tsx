import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
	type KeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { t } from "../../lib/i18n";
import { Logger } from "../../lib/logger";
import {
	AGENT_RUNTIME_DEFAULT_SESSION_ID,
	AGENT_RUNTIME_KIND,
	AGENT_RUNTIME_NAME,
	formatAgentRuntimeEmptyEvents,
	formatAgentRuntimeSessionKind,
} from "../../lib/web-runtime/agent-runtime-brand";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import {
	type VivariGuestLike,
	runVivariTerminalCommand,
} from "../../lib/web-runtime/vivari-codex-engine";
import { getSharedVivariTerminalGuest } from "../../lib/web-runtime/vivari-terminal-runtime";
import {
	type VivariSessionStatus,
	cancelActiveVivariTurn,
	getVivariSessionSnapshot,
	selectVivariSession,
	subscribeVivariSession,
} from "../../lib/web-runtime/vivari-session-monitor";
import { type WebFs, getWebFs } from "../../lib/web-runtime/web-fs";

type PanelTab = "terminal" | "agent";

interface TerminalLine {
	id: string;
	kind: "cmd" | "out" | "err";
	text: string;
}

export interface WebVivariTerminalPanelProps {
	fs?: WebFs;
	guest?: VivariGuestLike | null;
	defaultExpanded?: boolean;
}

const QUICK_COMMANDS = [
	"doctor",
	"sessions",
	"ls /workspace/docs",
	"status",
	"help",
] as const;

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/g;

export function formatXtermPrompt(cwd: string): string {
	const safeCwd = cwd.replace(CONTROL_CHAR_RE, "");
	return `\x1b[36m${safeCwd} $\x1b[0m `;
}
const PANEL_HEIGHT_STORAGE_KEY = "naia-web-vivari-panel-height";
const PANEL_DEFAULT_HEIGHT = 240;
const PANEL_MIN_HEIGHT = 140;

let terminalLineSeq = 0;

function getPanelMaxHeight(): number {
	const viewportHeight =
		typeof window !== "undefined" ? window.innerHeight : 900;
	return Math.max(260, Math.round(viewportHeight * 0.6));
}

function clampPanelHeight(height: number): number {
	return Math.min(
		getPanelMaxHeight(),
		Math.max(PANEL_MIN_HEIGHT, Math.round(height)),
	);
}

function readStoredPanelHeight(): number {
	if (typeof window === "undefined") return PANEL_DEFAULT_HEIGHT;
	try {
		const raw = window.localStorage.getItem(PANEL_HEIGHT_STORAGE_KEY);
		if (!raw) return PANEL_DEFAULT_HEIGHT;
		const parsed = Number.parseInt(raw, 10);
		if (!Number.isFinite(parsed) || parsed <= 0) return PANEL_DEFAULT_HEIGHT;
		return clampPanelHeight(parsed);
	} catch (error) {
		Logger.debug("WebVivariTerminalPanel", "Failed to read panel height", {
			error: String(error),
		});
		return PANEL_DEFAULT_HEIGHT;
	}
}

function persistPanelHeight(height: number): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(PANEL_HEIGHT_STORAGE_KEY, String(height));
	} catch (error) {
		Logger.debug("WebVivariTerminalPanel", "Failed to persist panel height", {
			error: String(error),
		});
	}
}

function formatClock(timestamp: number): string {
	try {
		return new Date(timestamp).toLocaleTimeString([], {
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false,
		});
	} catch {
		return String(timestamp);
	}
}

function formatEventKindLabel(kind: string): string {
	switch (kind) {
		case "reasoning":
			return "생각";
		case "tool_call":
			return "도구";
		case "tool_result":
			return "완료";
		case "file_change":
			return "파일";
		case "command":
			return "명령";
		default:
			return kind;
	}
}

function formatSessionBadge(status: VivariSessionStatus): string {
	switch (status) {
		case "running":
			return "● RUNNING";
		case "waiting_approval":
			return "▲ APPROVAL";
		case "exited":
			return "✕ EXITED";
		case "error":
			return "✕ ERROR";
		default:
			return "○ IDLE";
	}
}

function writeAnsiLine(term: XTerminal, line: TerminalLine): void {
	const normalized = line.text.replace(/\r?\n/g, "\r\n");
	if (line.kind === "cmd") {
		term.writeln(`\x1b[1;36m${normalized}\x1b[0m`);
	} else if (line.kind === "err") {
		term.writeln(`\x1b[31m${normalized}\x1b[0m`);
	} else {
		term.writeln(normalized);
	}
}

function canMountRealXterm(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		typeof ResizeObserver !== "undefined"
	);
}

const DESKTOP_TERMINAL_MIN_WIDTH = 768;

export function isDesktopTerminalViewport(): boolean {
	if (typeof window === "undefined") return true;
	if (
		typeof document !== "undefined" &&
		document.documentElement?.getAttribute("data-naia-mobile") === "true"
	) {
		return false;
	}
	const width = window.innerWidth;
	return width === 0 || width >= DESKTOP_TERMINAL_MIN_WIDTH;
}

export function WebVivariTerminalPanel({
	fs,
	guest,
	defaultExpanded,
}: WebVivariTerminalPanelProps) {
	const effectiveFs = fs ?? getWebFs();
	const effectiveGuest: VivariGuestLike | null =
		guest !== undefined
			? guest
			: typeof window !== "undefined" &&
					typeof Worker !== "undefined" &&
					!isKioskDemo()
				? getSharedVivariTerminalGuest(effectiveFs)
				: null;
	const [collapsed, setCollapsed] = useState(
		() => !(defaultExpanded ?? isDesktopTerminalViewport()),
	);
	const expanded = !collapsed;
	const [panelHeight, setPanelHeight] = useState<number>(() =>
		readStoredPanelHeight(),
	);
	const [activeTab, setActiveTab] = useState<PanelTab>("terminal");
	const [cwd, setCwd] = useState("/workspace");
	const [input, setInput] = useState("");
	const [runningCmd, setRunningCmd] = useState(false);
	const [xtermReady, setXtermReady] = useState(false);
	const [livePorts, setLivePorts] = useState<Array<{ port: number; url: string }>>([]);
	const [previewUrl, setPreviewUrl] = useState<string | null>(null);
	const [previewKey, setPreviewKey] = useState(0);
	const [lines, setLines] = useState<TerminalLine[]>([
		{
			id: "welcome",
			kind: "out",
			text: "Workspace terminal ready. Type 'help', 'doctor', 'sessions', or click a quick command.",
		},
	]);
	const [history, setHistory] = useState<string[]>([]);
	const [historyIdx, setHistoryIdx] = useState(-1);

	const outputRef = useRef<HTMLDivElement>(null);
	const eventsRef = useRef<HTMLDivElement>(null);
	const xtermContainerRef = useRef<HTMLDivElement>(null);
	const xtermRef = useRef<XTerminal | null>(null);
	const fitAddonRef = useRef<FitAddon | null>(null);
	const xtermInputBufferRef = useRef("");
	const panelHeightRef = useRef(panelHeight);
	panelHeightRef.current = panelHeight;
	const dragCleanupRef = useRef<(() => void) | null>(null);
	const linesRef = useRef(lines);
	linesRef.current = lines;
	const historyRef = useRef(history);
	historyRef.current = history;
	const runningCmdRef = useRef(runningCmd);
	runningCmdRef.current = runningCmd;
	const cwdRef = useRef(cwd);
	cwdRef.current = cwd;

	useEffect(() => {
		return () => {
			dragCleanupRef.current?.();
			dragCleanupRef.current = null;
		};
	}, []);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onOpenVivariTerminal = () => {
			setCollapsed(false);
			setActiveTab("agent");
		};
		window.addEventListener("naia:open-vivari-terminal", onOpenVivariTerminal);
		return () => {
			window.removeEventListener(
				"naia:open-vivari-terminal",
				onOpenVivariTerminal,
			);
		};
	}, []);

	const startPanelResize = useCallback((startY: number) => {
		if (dragCleanupRef.current) return;
		const startHeight = panelHeightRef.current;

		const updateFromClientY = (clientY: number) => {
			const nextHeight = clampPanelHeight(startHeight + (startY - clientY));
			panelHeightRef.current = nextHeight;
			setPanelHeight(nextHeight);
			persistPanelHeight(nextHeight);
		};

		const onMouseMove = (moveEvent: MouseEvent) => {
			updateFromClientY(moveEvent.clientY);
		};
		const onPointerMove = (moveEvent: PointerEvent) => {
			updateFromClientY(moveEvent.clientY);
		};
		const finish = () => {
			window.removeEventListener("mousemove", onMouseMove);
			window.removeEventListener("mouseup", finish);
			window.removeEventListener("pointermove", onPointerMove);
			window.removeEventListener("pointerup", finish);
			window.removeEventListener("pointercancel", finish);
			dragCleanupRef.current = null;
		};

		dragCleanupRef.current = finish;
		window.addEventListener("mousemove", onMouseMove);
		window.addEventListener("mouseup", finish);
		window.addEventListener("pointermove", onPointerMove);
		window.addEventListener("pointerup", finish);
		window.addEventListener("pointercancel", finish);
	}, []);

	const handleResizerMouseDown = useCallback(
		(event: ReactMouseEvent<HTMLDivElement>) => {
			event.preventDefault();
			startPanelResize(event.clientY);
		},
		[startPanelResize],
	);

	const handleResizerPointerDown = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			event.preventDefault();
			startPanelResize(event.clientY);
		},
		[startPanelResize],
	);

	const session = useSyncExternalStore(
		subscribeVivariSession,
		getVivariSessionSnapshot,
		getVivariSessionSnapshot,
	);

	const selectedSession =
		session.sessions.find((s) => s.id === session.selectedSessionId) ??
		session.sessions[0] ?? {
			id: AGENT_RUNTIME_DEFAULT_SESSION_ID,
			name: AGENT_RUNTIME_NAME,
			kind: AGENT_RUNTIME_KIND,
			status: session.status,
			turnCount: session.turnCount,
			startedAt: session.startedAt,
			lastEventAt: session.lastEventAt,
			activeRequestId: session.activeRequestId,
			events: session.events,
		};

	useEffect(() => {
		if (outputRef.current) {
			outputRef.current.scrollTop = outputRef.current.scrollHeight;
		}
	}, [lines]);

	const lastEventId =
		selectedSession.events[selectedSession.events.length - 1]?.id ?? null;

	useEffect(() => {
		if (eventsRef.current) {
			eventsRef.current.scrollTop = eventsRef.current.scrollHeight;
		}
	}, [selectedSession.id, selectedSession.events.length, lastEventId, activeTab]);

	useEffect(() => {
		if (!effectiveGuest?.subscribePorts) {
			setLivePorts(effectiveGuest?.listPorts?.() ?? []);
			return;
		}
		return effectiveGuest.subscribePorts((ports) => {
			setLivePorts(ports);
		});
	}, [effectiveGuest]);

	const executeCommand = useCallback(
		async (raw: string, source: "prompt" | "xterm" = "prompt"): Promise<void> => {
			const trimmed = raw.trim();
			if (!trimmed || runningCmdRef.current) return;
			runningCmdRef.current = true;
			setRunningCmd(true);
			setHistory((prev) =>
				prev[prev.length - 1] === trimmed ? prev : [...prev, trimmed],
			);
			setHistoryIdx(-1);
			setInput("");

			const activeCwd = cwdRef.current;
			const safeCwd = activeCwd.replace(CONTROL_CHAR_RE, "");
			const cmdLine: TerminalLine = {
				id: `line-${++terminalLineSeq}`,
				kind: "cmd",
				text: `${safeCwd} $ ${trimmed}`,
			};
			setLines((prev) => [...prev, cmdLine]);

			const term = xtermRef.current;
			if (term && source === "prompt") {
				term.write(
					`\r\x1b[2K\x1b[1;36m${safeCwd} $\x1b[0m ${trimmed}\r\n`,
				);
			}

			try {
				const res = await runVivariTerminalCommand(trimmed, {
					fs: effectiveFs,
					guest: effectiveGuest,
					cwd: activeCwd,
				});
				if (res.cwd) {
					cwdRef.current = res.cwd;
					setCwd(res.cwd);
				}
				if (res.previewUrl) {
					setPreviewUrl(res.previewUrl);
					setPreviewKey((k) => k + 1);
				}
				if (res.clear) {
					setLines([]);
					if (term) {
						term.clear();
					}
				} else if (res.output) {
					const outLine: TerminalLine = {
						id: `line-${++terminalLineSeq}`,
						kind: res.isError ? "err" : "out",
						text: res.output,
					};
					setLines((prev) => [...prev, outLine]);
					if (term) {
						writeAnsiLine(term, outLine);
					}
				}
			} catch (error) {
				const errLine: TerminalLine = {
					id: `line-${++terminalLineSeq}`,
					kind: "err",
					text: error instanceof Error ? error.message : String(error),
				};
				setLines((prev) => [...prev, errLine]);
				if (term) {
					writeAnsiLine(term, errLine);
				}
			} finally {
				runningCmdRef.current = false;
				setRunningCmd(false);
				if (xtermRef.current) {
					xtermInputBufferRef.current = "";
					xtermRef.current.write(formatXtermPrompt(cwdRef.current));
				}
			}
		},
		[effectiveFs, effectiveGuest],
	);

	const executeCommandRef = useRef(executeCommand);
	executeCommandRef.current = executeCommand;

	useEffect(() => {
		if (!expanded || activeTab !== "terminal") {
			setXtermReady(false);
			return;
		}
		const container = xtermContainerRef.current;
		if (!container || !canMountRealXterm()) {
			setXtermReady(false);
			return;
		}

		let terminal: XTerminal | null = null;
		let fitAddon: FitAddon | null = null;
		let resizeObserver: ResizeObserver | null = null;
		let dataDisposable: { dispose(): void } | null = null;

		try {
			terminal = new XTerminal({
				allowProposedApi: false,
				convertEol: true,
				cursorBlink: true,
				fontFamily:
					'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
				fontSize: 12,
				lineHeight: 1.35,
				scrollback: 2000,
				theme: {
					background: "#0b1120",
					foreground: "#e2e8f0",
					cursor: "#38bdf8",
					selectionBackground: "rgba(56, 189, 248, 0.28)",
					cyan: "#38bdf8",
					green: "#4ade80",
					yellow: "#facc15",
					red: "#f87171",
				},
			});
			fitAddon = new FitAddon();
			terminal.loadAddon(fitAddon);
			terminal.open(container);
			try {
				fitAddon.fit();
			} catch (err) {
				Logger.debug("WebVivariTerminalPanel", "xterm fit skipped", {
					error: String(err),
				});
			}

			xtermRef.current = terminal;
			fitAddonRef.current = fitAddon;
			xtermInputBufferRef.current = "";
			setXtermReady(true);

			for (const line of linesRef.current) {
				writeAnsiLine(terminal, line);
			}
			terminal.write(formatXtermPrompt(cwdRef.current));

			let localHistIdx = -1;
			dataDisposable = terminal.onData((data) => {
				if (!terminal || runningCmdRef.current) return;
				const currentPrompt = formatXtermPrompt(cwdRef.current);
				if (data === "\r") {
					const cmd = xtermInputBufferRef.current;
					xtermInputBufferRef.current = "";
					localHistIdx = -1;
					terminal.write("\r\n");
					if (cmd.trim()) {
						void executeCommandRef.current(cmd, "xterm");
					} else {
						terminal.write(currentPrompt);
					}
					return;
				}
				if (data === "\x03") {
					xtermInputBufferRef.current = "";
					localHistIdx = -1;
					terminal.write(`^C\r\n${currentPrompt}`);
					return;
				}
				if (data === "\x7f" || data === "\b") {
					if (xtermInputBufferRef.current.length > 0) {
						xtermInputBufferRef.current = xtermInputBufferRef.current.slice(
							0,
							-1,
						);
						terminal.write("\b \b");
					}
					return;
				}
				if (data === "\x1b[A") {
					const hist = historyRef.current;
					if (hist.length === 0) return;
					localHistIdx =
						localHistIdx === -1
							? hist.length - 1
							: Math.max(0, localHistIdx - 1);
					const entry = hist[localHistIdx] ?? "";
					xtermInputBufferRef.current = entry;
					terminal.write(`\r\x1b[2K${currentPrompt}${entry}`);
					return;
				}
				if (data === "\x1b[B") {
					const hist = historyRef.current;
					if (localHistIdx === -1) return;
					if (localHistIdx >= hist.length - 1) {
						localHistIdx = -1;
						xtermInputBufferRef.current = "";
						terminal.write(`\r\x1b[2K${currentPrompt}`);
					} else {
						localHistIdx += 1;
						const entry = hist[localHistIdx] ?? "";
						xtermInputBufferRef.current = entry;
						terminal.write(`\r\x1b[2K${currentPrompt}${entry}`);
					}
					return;
				}
				if (data >= " " && !data.startsWith("\x1b")) {
					xtermInputBufferRef.current += data;
					terminal.write(data);
				}
			});

			resizeObserver = new ResizeObserver(() => {
				try {
					fitAddon?.fit();
				} catch (err) {
					Logger.debug("WebVivariTerminalPanel", "xterm fit skipped", {
						error: String(err),
					});
				}
			});
			resizeObserver.observe(container);
		} catch {
			setXtermReady(false);
		}

		return () => {
			dataDisposable?.dispose();
			resizeObserver?.disconnect();
			terminal?.dispose();
			xtermRef.current = null;
			fitAddonRef.current = null;
			setXtermReady(false);
		};
	}, [expanded, activeTab]);

	useEffect(() => {
		if (collapsed || activeTab !== "terminal") return;
		const runFit = () => {
			try {
				fitAddonRef.current?.fit();
			} catch (err) {
				Logger.debug("WebVivariTerminalPanel", "xterm fit skipped", {
					error: String(err),
				});
			}
		};
		runFit();
		if (typeof requestAnimationFrame === "function") {
			const rafId = requestAnimationFrame(runFit);
			return () => cancelAnimationFrame(rafId);
		}
	}, [panelHeight, collapsed, activeTab]);

	function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
		if (event.key === "Enter") {
			event.preventDefault();
			void executeCommand(input, "prompt");
			return;
		}
		if (event.key === "ArrowUp") {
			if (history.length === 0) return;
			event.preventDefault();
			const nextIdx =
				historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
			setHistoryIdx(nextIdx);
			setInput(history[nextIdx] ?? "");
			return;
		}
		if (event.key === "ArrowDown") {
			if (historyIdx === -1) return;
			event.preventDefault();
			if (historyIdx >= history.length - 1) {
				setHistoryIdx(-1);
				setInput("");
			} else {
				const nextIdx = historyIdx + 1;
				setHistoryIdx(nextIdx);
				setInput(history[nextIdx] ?? "");
			}
		}
	}

	const stopEnabled =
		session.canCancel &&
		(session.status === "running" || session.status === "waiting_approval");

	return (
		<section
			className={`web-vivari-panel${expanded ? " web-vivari-panel--open" : " web-vivari-panel--collapsed"}`}
			data-testid="web-vivari-panel"
			data-panel-collapsed={collapsed ? "true" : "false"}
			data-panel-height={panelHeight}
			style={expanded ? { height: `${panelHeight}px` } : undefined}
		>
			{expanded && (
				<div
					role="separator"
					aria-orientation="horizontal"
					aria-label={t("webWorkspace.resizeTerminal")}
					aria-valuenow={panelHeight}
					aria-valuemin={PANEL_MIN_HEIGHT}
					aria-valuemax={getPanelMaxHeight()}
					className="web-vivari-panel__resizer"
					data-testid="web-vivari-panel-resizer"
					onMouseDown={handleResizerMouseDown}
					onPointerDown={handleResizerPointerDown}
				/>
			)}
			<div className="web-vivari-panel__header" role="tablist">
				<div className="web-vivari-panel__tabs">
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "terminal"}
						data-testid="web-vivari-terminal-tab"
						className={`web-vivari-panel__tab${activeTab === "terminal" ? " is-active" : ""}`}
						onClick={() => {
							setActiveTab("terminal");
							setCollapsed(false);
						}}
					>
						{t("webWorkspace.terminalTab")}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "agent"}
						data-testid="web-vivari-agent-tab"
						className={`web-vivari-panel__tab${activeTab === "agent" ? " is-active" : ""}`}
						onClick={() => {
							setActiveTab("agent");
							setCollapsed(false);
						}}
					>
						<span
							className={`web-vivari-panel__dot web-vivari-panel__dot--${session.status}`}
							aria-hidden="true"
						/>
						{AGENT_RUNTIME_NAME}
						{session.sessions.length > 1 && (
							<span className="web-vivari-panel__tab-count">
								{session.sessions.length}
							</span>
						)}
					</button>
				</div>
				<button
					type="button"
					className="web-vivari-panel__toggle"
					data-testid="web-vivari-panel-toggle"
					aria-expanded={!collapsed}
					onClick={() => setCollapsed((prev) => !prev)}
				>
					{expanded ? "▾" : "▴"}
				</button>
			</div>

			{expanded && activeTab === "terminal" && (
				<div className="web-vivari-panel__body">
					<div className="web-vivari-panel__quick">
						{QUICK_COMMANDS.map((cmd) => (
							<button
								key={cmd}
								type="button"
								className="web-vivari-panel__quick-btn"
								disabled={runningCmd}
								onClick={() => void executeCommand(cmd, "prompt")}
							>
								{cmd}
							</button>
						))}
						{effectiveGuest?.getStatus && (
							<span
								className="web-vivari-panel__meta"
								data-testid="web-vivari-runtime-badge"
								style={{ marginLeft: "auto", fontSize: 11 }}
							>
								VM: {effectiveGuest.getStatus()}
							</span>
						)}
						{livePorts.map((p) => (
							<button
								key={p.port}
								type="button"
								className="web-vivari-panel__quick-btn"
								data-testid={`web-vivari-port-${p.port}`}
								onClick={() => {
									setPreviewUrl(p.url);
									setPreviewKey((k) => k + 1);
								}}
							>
								🌐 :{p.port}
							</button>
						))}
					</div>
					{previewUrl && (
						<div
							data-testid="web-vivari-preview-pane"
							style={{
								display: "flex",
								flexDirection: "column",
								borderBottom: "1px solid rgba(148,163,184,0.25)",
								height: 180,
								flexShrink: 0,
							}}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: 6,
									padding: "2px 8px",
									fontSize: 11,
									background: "rgba(15,23,42,0.85)",
									color: "#cbd5e1",
								}}
							>
								<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
									{previewUrl}
								</span>
								<button
									type="button"
									className="web-vivari-panel__quick-btn"
									onClick={() => setPreviewKey((k) => k + 1)}
								>
									↻
								</button>
								<a
									href={previewUrl}
									target="_blank"
									rel="noopener noreferrer"
									className="web-vivari-panel__quick-btn"
								>
									↗
								</a>
								<button
									type="button"
									className="web-vivari-panel__quick-btn"
									onClick={() => setPreviewUrl(null)}
								>
									✕
								</button>
							</div>
							<iframe
								key={previewKey}
								src={previewUrl}
								title="Vivari localhost preview"
								style={{ border: 0, width: "100%", flex: 1, background: "#fff" }}
							/>
						</div>
					)}
					<div
						ref={xtermContainerRef}
						className={`web-vivari-panel__xterm${xtermReady ? " is-ready" : ""}`}
						data-testid="web-vivari-xterm"
					/>
					<div
						ref={outputRef}
						className="web-vivari-panel__output"
						data-testid="web-vivari-terminal-output"
						style={xtermReady ? { display: "none" } : undefined}
					>
						{lines.map((line) => (
							<pre
								key={line.id}
								className={`web-vivari-panel__line web-vivari-panel__line--${line.kind}`}
							>
								{line.text}
							</pre>
						))}
					</div>
					<div className="web-vivari-panel__prompt">
						<span className="web-vivari-panel__prompt-prefix">{cwd} $</span>
						<input
							type="text"
							className="web-vivari-panel__input"
							data-testid="web-vivari-terminal-input"
							value={input}
							disabled={runningCmd}
							placeholder="sessions, attach <id>, ls /workspace/docs, status, help, node ..."
							onChange={(e) => setInput(e.currentTarget.value)}
							onKeyDown={handleKeyDown}
						/>
					</div>
				</div>
			)}

			{expanded && activeTab === "agent" && (
				<div className="web-vivari-panel__body web-vivari-panel__agent-layout">
					<aside
						className="web-vivari-panel__session-rail"
						data-testid="web-vivari-session-list"
						aria-label={t("webWorkspace.sessionsTitle")}
					>
						<div className="web-vivari-panel__rail-title">{t("webWorkspace.sessionsTitle")}</div>
						{session.sessions.map((item) => {
							const isSelected = item.id === selectedSession.id;
							return (
								<button
									key={item.id}
									type="button"
									data-testid={`web-vivari-session-item-${item.id}`}
									aria-pressed={isSelected}
									className={`web-vivari-panel__session-item${isSelected ? " is-selected" : ""}`}
									onClick={() => selectVivariSession(item.id)}
								>
									<span className="web-vivari-panel__session-name">
										{item.name}
									</span>
									<span
										className={`web-vivari-panel__session-badge web-vivari-panel__session-badge--${item.status}`}
									>
										{formatSessionBadge(item.status)}
									</span>
									<span className="web-vivari-panel__session-sub">
										{formatAgentRuntimeSessionKind(item.kind)} · {item.events.length} evt
									</span>
								</button>
							);
						})}
					</aside>
					<div className="web-vivari-panel__session-main">
						<div className="web-vivari-panel__agent-bar">
							<span className="web-vivari-panel__session-heading">
								{selectedSession.name}
							</span>
							<span
								className={`web-vivari-panel__status web-vivari-panel__status--${selectedSession.status}`}
								data-testid="web-vivari-agent-status"
							>
								{selectedSession.status}
							</span>
							<span className="web-vivari-panel__meta">
								turns: {selectedSession.turnCount}
								{selectedSession.activeRequestId
									? ` · req: ${selectedSession.activeRequestId}`
									: ""}
							</span>
							<button
								type="button"
								className="web-vivari-panel__stop"
								data-testid="web-vivari-agent-stop"
								disabled={!stopEnabled}
								onClick={() => {
									cancelActiveVivariTurn();
								}}
							>
								중단
							</button>
						</div>
						<div
							ref={eventsRef}
							className="web-vivari-panel__events"
							data-testid="web-vivari-agent-events"
						>
							{selectedSession.events.length === 0 ? (
								<div className="web-vivari-panel__empty">
									{formatAgentRuntimeEmptyEvents()}
								</div>
							) : (
								selectedSession.events.map((evt) => (
									<div
										key={evt.id}
										className="web-vivari-panel__event"
										data-event-kind={evt.kind}
									>
										<span className="web-vivari-panel__event-time">
											{formatClock(evt.timestamp)}
										</span>
										<span
											className={`web-vivari-panel__event-kind web-vivari-panel__event-kind--${evt.kind}`}
										>
											{formatEventKindLabel(evt.kind)}
										</span>
										<span className="web-vivari-panel__event-summary">
											{evt.summary}
										</span>
									</div>
								))
							)}
						</div>
					</div>
				</div>
			)}
		</section>
	);
}
