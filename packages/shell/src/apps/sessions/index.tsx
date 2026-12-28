import { usesWebAgentCore } from "../../lib/web-runtime/web-assets";
import { Suspense, lazy } from "react";
import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { useAppStore } from "../../stores/app";
import sessionsIconSvg from "./sessions-icon.svg?raw";

const SessionsApp = lazy(() =>
	import("./SessionsApp").then((m) => ({ default: m.SessionsApp })),
);

function SessionsCenter() {
	return (
		<Suspense fallback={null}>
			<SessionsApp />
		</Suspense>
	);
}

export function registerSessionsApp(): void {
	if (!usesWebAgentCore() || isKioskDemo() || appRegistry.get("sessions")) return;
	appRegistry.register({
		id: "sessions",
		get name() {
			return t("webWorkspace.sessionsTitle");
		},
		icon: "☰",
		iconSvg: sessionsIconSvg,
		builtIn: true,
		source: "code",
		keepAlive: true,
		deferMountUntilActive: true,
		center: SessionsCenter,
	});
	useAppStore.getState().bumpAppListVersion();
}

registerSessionsApp();
