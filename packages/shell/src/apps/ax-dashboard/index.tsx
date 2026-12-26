import { Suspense, lazy } from "react";
import {
	type AppCenterProps,
	type AppDescriptor,
	appRegistry,
} from "../../lib/app-registry";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { AX_DASHBOARD_TOOLS } from "./ax-tool-specs";
import { scaledFontSize } from "../../lib/ui-font-scale";

const AxDashboardApp = lazy(() => import("./AxDashboardApp"));

export function DeferredAxDashboardCenterArea(props: AppCenterProps) {
	return (
		<Suspense
			fallback={
				<div
					style={{
						padding: "16px",
						color: "var(--text-secondary, #94a3b8)",
						fontSize: scaledFontSize(13),
					}}
				>
					AX 대시보드 불러오는 중...
				</div>
			}
		>
			<AxDashboardApp {...props} />
		</Suspense>
	);
}

export const AX_DASHBOARD_DESCRIPTOR: AppDescriptor = {
	id: "ax-dashboard",
	name: "AX 대시보드",
	names: {
		ko: "AX 대시보드",
		en: "AX Dashboard",
	},
	icon: "📋",
	builtIn: true,
	source: "code",
	keepAlive: true,
	deferMountUntilActive: true,
	center: DeferredAxDashboardCenterArea,
	tools: AX_DASHBOARD_TOOLS,
};

export function syncAxDashboardAppRegistration(): void {
	if (isKioskDemo()) {
		appRegistry.unregister(AX_DASHBOARD_DESCRIPTOR.id);
		return;
	}
	if (!appRegistry.get(AX_DASHBOARD_DESCRIPTOR.id)) {
		appRegistry.register(AX_DASHBOARD_DESCRIPTOR);
	}
}

syncAxDashboardAppRegistration();
