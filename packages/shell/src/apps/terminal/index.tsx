import { usesWebAgentCore } from "../../lib/web-runtime/web-assets";
import { Suspense, lazy } from "react";
import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { useAppStore } from "../../stores/app";
import terminalIconSvg from "./terminal-icon.svg?raw";

const TerminalApp = lazy(() =>
	import("./TerminalApp").then((m) => ({ default: m.TerminalApp })),
);

function TerminalCenter() {
	return (
		<Suspense fallback={null}>
			<TerminalApp />
		</Suspense>
	);
}

/**
 * Chat live-progress ("작업 중") used to expand the terminal inside the
 * workspace via `naia:open-vivari-terminal`. The terminal now lives in
 * this app, so route that event here without touching the chat surface.
 */
let terminalEventRouted = false;

function routeOpenTerminalEventToApp(): void {
	if (typeof window === "undefined" || terminalEventRouted) return;
	terminalEventRouted = true;
	window.addEventListener("naia:open-vivari-terminal", () => {
		if (!appRegistry.get("terminal")) return;
		useAppStore.getState().setActiveApp("terminal");
	});
}

export function registerTerminalApp(): void {
	if (!usesWebAgentCore() || isKioskDemo() || appRegistry.get("terminal")) return;
	appRegistry.register({
		id: "terminal",
		get name() {
			return t("webWorkspace.terminalTab");
		},
		icon: ">_",
		iconSvg: terminalIconSvg,
		builtIn: true,
		source: "code",
		keepAlive: true,
		deferMountUntilActive: true,
		center: TerminalCenter,
	});
	useAppStore.getState().bumpAppListVersion();
	routeOpenTerminalEventToApp();
}

registerTerminalApp();
