import { useSyncExternalStore } from "react";
import { t } from "../../lib/i18n";
import {
	getVivariSessionSnapshot,
	subscribeVivariSession,
} from "../../lib/web-runtime/vivari-session-monitor";
import { useAppStore } from "../../stores/app";

/**
 * Compact subordinate launch area below the workspace (SP-W).
 *
 * The workspace keeps files and the editor; the terminal and session
 * surfaces now live in their own apps. These two buttons only navigate —
 * they never start, duplicate, or reset a runtime. The shared Vivari
 * terminal guest and the session monitor keep their state in the
 * keep-alive app mounts, so cwd, drafts, selection, and active sessions
 * survive the round trip.
 */
export function WorkspaceSubLaunch() {
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	const session = useSyncExternalStore(
		subscribeVivariSession,
		getVivariSessionSnapshot,
		getVivariSessionSnapshot,
	);
	const selected =
		session.sessions.find((s) => s.id === session.selectedSessionId) ??
		session.sessions[0];

	return (
		<section
			className="ws-sublaunch"
			aria-label={t("webExplorer.title")}
			data-testid="workspace-sublaunch"
		>
			<span className="ws-sublaunch__title" aria-hidden="true">
				{t("webExplorer.title")}
			</span>
			<button
				type="button"
				className="ws-sublaunch__btn"
				data-testid="workspace-sublaunch-terminal"
				data-track-id="workspace.sublaunch.open-terminal"
				onClick={() => setActiveApp("terminal")}
			>
				<span className="ws-sublaunch__label">
					{t("webWorkspace.terminalTab")}
				</span>
			</button>
			<button
				type="button"
				className="ws-sublaunch__btn"
				data-testid="workspace-sublaunch-sessions"
				data-track-id="workspace.sublaunch.open-sessions"
				onClick={() => setActiveApp("sessions")}
			>
				<span className="ws-sublaunch__label">
					{t("webWorkspace.sessionsTitle")}
				</span>
				{selected && (
					<span
						className={`ws-sublaunch__badge ws-sublaunch__badge--${selected.status}`}
						data-testid="workspace-sublaunch-sessions-badge"
					>
						{selected.status}
						{session.sessions.length > 1
							? ` · ${session.sessions.length}`
							: ""}
					</span>
				)}
			</button>
		</section>
	);
}
