import { Suspense, lazy } from "react";
import { appRegistry } from "../../lib/app-registry";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { useAppStore } from "../../stores/app";

export const LOCAL_BRIDGE_APP_ID = "local-bridge";

export const LOCAL_BRIDGE_ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="nb" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#2563eb"/></linearGradient></defs><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="url(#nb)"/><path d="M10.2 13.8a3.8 3.8 0 0 0 5.38 0l2.12-2.12a3.8 3.8 0 0 0-5.38-5.38l-1.2 1.2" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.8 10.2a3.8 3.8 0 0 0-5.38 0l-2.12 2.12a3.8 3.8 0 0 0 5.38 5.38l1.2-1.2" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const loadLocalBridgeApp = () =>
	import("./LocalBridgeApp").then((m) => ({ default: m.LocalBridgeApp }));

const LazyLocalBridgeApp = lazy(loadLocalBridgeApp);

export function preloadLocalBridgeApp(): Promise<unknown> {
	return loadLocalBridgeApp();
}

function LocalBridgeCenter() {
	return (
		<Suspense fallback={null}>
			<LazyLocalBridgeApp />
		</Suspense>
	);
}

export function registerLocalBridgeApp(): void {
	if (isKioskDemo() || appRegistry.get(LOCAL_BRIDGE_APP_ID)) {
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
