import { type KeyboardEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
	type VivariGuestLike,
	runVivariTerminalCommand,
} from "../../lib/web-runtime/vivari-codex-engine";
import {
	cancelActiveVivariTurn,
	getVivariSessionSnapshot,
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

const QUICK_COMMANDS = ["ls /workspace/docs", "status", "help"] as const;

let terminalLineSeq = 0;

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

export function WebVivariTerminalPanel({
	fs,
	guest = null,
	defaultExpanded = true,
}: WebVivariTerminalPanelProps) {
	const [expanded, setExpanded] = useState(defaultExpanded);
	const [activeTab, setActiveTab] = useState<PanelTab>("terminal");
	const [input, setInput] = useState("");
	const [runningCmd, setRunningCmd] = useState(false);
	const [lines, setLines] = useState<TerminalLine[]>([
		{
			id: "welcome",
			kind: "out",
			text: "Vivari workspace shell ready. Type 'help' or click a quick command.",
		},
	]);
	const [history, setHistory] = useState<string[]>([]);
	const [historyIdx, setHistoryIdx] = useState(-1);

	const outputRef = useRef<HTMLDivElement>(null);
	const eventsRef = useRef<HTMLDivElement>(null);

	const session = useSyncExternalStore(
		subscribeVivariSession,
		getVivariSessionSnapshot,
		getVivariSessionSnapshot,
	);

	useEffect(() => {
		if (outputRef.current) {
			outputRef.current.scrollTop = outputRef.current.scrollHeight;
		}
	}, [lines]);

	useEffect(() => {
		if (eventsRef.current) {
			eventsRef.current.scrollTop = eventsRef.current.scrollHeight;
		}
	}, [session.events.length]);

	async function executeCommand(raw: string): Promise<void> {
		const trimmed = raw.trim();
		if (!trimmed || runningCmd) return;
		setRunningCmd(true);
		setHistory((prev) =>
			prev[prev.length - 1] === trimmed ? prev : [...prev, trimmed],
		);
		setHistoryIdx(-1);
		setInput("");
		setLines((prev) => [
			...prev,
			{ id: `line-${++terminalLineSeq}`, kind: "cmd", text: `$ ${trimmed}` },
		]);
		try {
			const res = await runVivariTerminalCommand(trimmed, {
				fs: fs ?? getWebFs(),
				guest,
			});
			if (res.clear) {
				setLines([]);
			} else if (res.output) {
				setLines((prev) => [
					...prev,
					{
						id: `line-${++terminalLineSeq}`,
						kind: res.isError ? "err" : "out",
						text: res.output,
					},
				]);
			}
		} catch (error) {
			setLines((prev) => [
				...prev,
				{
					id: `line-${++terminalLineSeq}`,
					kind: "err",
					text: error instanceof Error ? error.message : String(error),
				},
			]);
		} finally {
			setRunningCmd(false);
		}
	}

	function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
		if (event.key === "Enter") {
			event.preventDefault();
			void executeCommand(input);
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
		>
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
							setExpanded(true);
						}}
					>
						Vivari 터미널
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "agent"}
						data-testid="web-vivari-agent-tab"
						className={`web-vivari-panel__tab${activeTab === "agent" ? " is-active" : ""}`}
						onClick={() => {
							setActiveTab("agent");
							setExpanded(true);
						}}
					>
						<span
							className={`web-vivari-panel__dot web-vivari-panel__dot--${session.status}`}
							aria-hidden="true"
						/>
						naia-agent(codex)
					</button>
				</div>
				<button
					type="button"
					className="web-vivari-panel__toggle"
					data-testid="web-vivari-panel-toggle"
					aria-expanded={expanded}
					onClick={() => setExpanded((prev) => !prev)}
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
								onClick={() => void executeCommand(cmd)}
							>
								{cmd}
							</button>
						))}
					</div>
					<div
						ref={outputRef}
						className="web-vivari-panel__output"
						data-testid="web-vivari-terminal-output"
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
						<span className="web-vivari-panel__prompt-prefix">/workspace $</span>
						<input
							type="text"
							className="web-vivari-panel__input"
							data-testid="web-vivari-terminal-input"
							value={input}
							disabled={runningCmd}
							placeholder="help, ls /workspace/docs, cat, write, status, node ..."
							onChange={(e) => setInput(e.currentTarget.value)}
							onKeyDown={handleKeyDown}
						/>
					</div>
				</div>
			)}

			{expanded && activeTab === "agent" && (
				<div className="web-vivari-panel__body">
					<div className="web-vivari-panel__agent-bar">
						<span
							className={`web-vivari-panel__status web-vivari-panel__status--${session.status}`}
							data-testid="web-vivari-agent-status"
						>
							{session.status}
						</span>
						<span className="web-vivari-panel__meta">
							turns: {session.turnCount}
							{session.activeRequestId ? ` · req: ${session.activeRequestId}` : ""}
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
						{session.events.length === 0 ? (
							<div className="web-vivari-panel__empty">
								No Codex runtime events yet.
							</div>
						) : (
							session.events.map((evt) => (
								<div key={evt.id} className="web-vivari-panel__event">
									<span className="web-vivari-panel__event-time">
										{formatClock(evt.timestamp)}
									</span>
									<span
										className={`web-vivari-panel__event-kind web-vivari-panel__event-kind--${evt.kind}`}
									>
										{evt.kind}
									</span>
									<span className="web-vivari-panel__event-summary">
										{evt.summary}
									</span>
								</div>
							))
						)}
					</div>
				</div>
			)}
		</section>
	);
}
