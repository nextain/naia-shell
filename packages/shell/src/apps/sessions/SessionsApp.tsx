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
 * Standalone Sessions app (SP-N).
 *
 * Shows the live agent-session list, progress, and cancel control from
 * the shared Vivari session monitor. `guest={null}` keeps this app from
 * booting the terminal worker — opening sessions never starts (or
 * duplicates) the terminal runtime. `keepAlive` preserves the selected
 * session and scroll position when the user switches apps.
 */
export function SessionsApp() {
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	return (
		<div className="ws-app" data-testid="sessions-app">
			<header className="ws-app__bar">
				<button
					type="button"
					className="ws-app__back"
					data-testid="sessions-app-back"
					data-track-id="workspace.sessions.return"
					aria-label={t("webExplorer.title")}
					onClick={() => setActiveApp("workspace")}
				>
					<ShellIcon name="chevronLeft" />
					{t("webExplorer.title")}
				</button>
				<h2 className="ws-app__title">{t("webWorkspace.sessionsTitle")}</h2>
			</header>
			<div className="ws-app__body">
				<Suspense fallback={null}>
					<WebVivariTerminalPanel
						defaultTab="agent"
						lockedTab="agent"
						appMode
						guest={null}
					/>
				</Suspense>
			</div>
		</div>
	);
}
