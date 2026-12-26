import { Suspense, lazy } from "react";
import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";

const Clock = lazy(() => import("./Clock"));

if (isWebMode()) {
	appRegistry.register({
		id: "clock",
		builtIn: true,
		source: "code",
		icon: "◷",
		get name() {
			return t("widget.clock");
		},
		keepAlive: true,
		deferMountUntilActive: true,
		center: () => (
			<Suspense fallback={null}>
				<Clock />
			</Suspense>
		),
	});
	useAppStore.getState().bumpAppListVersion();
}
