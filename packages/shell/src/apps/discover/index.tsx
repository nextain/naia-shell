import { lazy, Suspense } from "react";
import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { usesWebAgentCore } from "../../lib/web-runtime/web-assets";

const Discover = lazy(() => import("./Discover"));
function Store() {
	return (
		<Suspense fallback={null}>
			<Discover store />
		</Suspense>
	);
}
export function registerDiscoverApp(): void {
	if (!usesWebAgentCore() || isKioskDemo() || appRegistry.get("naia-discover")) {
		return;
	}
	appRegistry.register({
		id: "naia-discover",
		builtIn: true,
		source: "code",
		keepAlive: false,
		get name() {
			return t("appbar.appStore");
		},
		center: Store,
	});
}

registerDiscoverApp();
