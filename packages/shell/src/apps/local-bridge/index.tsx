import { Suspense, lazy } from "react";
import { appRegistry } from "../../lib/app-registry";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { usesWebAgentCore } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";

export const LOCAL_BRIDGE_APP_ID = "local-bridge";

const LOCAL_BRIDGE_ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';

const LazyLocalBridgeApp = lazy(() =>
	import("./LocalBridgeApp").then((m) => ({ default: m.LocalBridgeApp })),
);

function LocalBridgeCenter() {
	return (
		<Suspense fallback={null}>
			<LazyLocalBridgeApp />
		</Suspense>
	);
}

export function registerLocalBridgeApp(): void {
	if (!usesWebAgentCore() || isKioskDemo() || appRegistry.get(LOCAL_BRIDGE_APP_ID)) {
		return;
	}
	appRegistry.register({
		id: LOCAL_BRIDGE_APP_ID,
		name: "나이아 브릿지",
		names: {
			ko: "나이아 브릿지",
			en: "Naia Bridge",
		},
		icon: "🔗",
		iconSvg: LOCAL_BRIDGE_ICON_SVG,
		builtIn: true,
		source: "code",
		keepAlive: true,
		deferMountUntilActive: true,
		center: LocalBridgeCenter,
	});
	useAppStore.getState().bumpAppListVersion();
}

registerLocalBridgeApp();
