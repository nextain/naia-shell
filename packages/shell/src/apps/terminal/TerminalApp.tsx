import { ShellIcon } from "../../components/ShellIcon";
import "../workspace/WorkspaceApps.css";
import { Suspense, lazy } from "react";
import { t } from "../../lib/i18n";
import { useAppStore } from "../../stores/app";

const WebVivariTerminalPanel = lazy(() =>
	import("../workspace/WebVivariTerminalPanel").then((m) => ({
		default: m.WebVivariTerminalPanel,
	})),
);

/**
 * Standalone Terminal app (SP-T).
 *
 * The workspace keeps files and the editor; the terminal surface lives
 * here. The Vivari guest runtime stays a process-wide singleton, so this
 * app never starts a second runtime — it only owns the single mount of
 * the terminal view. `keepAlive` preserves cwd, typed-but-unsent input,
 * history, and output position when the user switches apps.
 */
export function TerminalApp() {
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	return (
		<div className="ws-app" data-testid="terminal-app">
			<header className="ws-app__bar">
				<button
					type="button"
					className="ws-app__back"
					data-testid="terminal-app-back"
					data-track-id="workspace.terminal.return"
					aria-label={t("webExplorer.title")}
					onClick={() => setActiveApp("workspace")}
				>
					<ShellIcon name="chevronLeft" />
					{t("webExplorer.title")}
				</button>
				<h2 className="ws-app__title">{t("webWorkspace.terminalTab")}</h2>
			</header>
			<div className="ws-app__body">
				<Suspense fallback={null}>
					<WebVivariTerminalPanel
						defaultTab="terminal"
						lockedTab="terminal"
						appMode
					/>
				</Suspense>
			</div>
		</div>
	);
}
