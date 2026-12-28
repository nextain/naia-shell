import { useEffect, useRef } from "react";
import { resolveInitialAppFromLocation, useAppStore } from "../../stores/app";
import { usesWebAgentCore } from "./web-assets";

const MANAGED_APP_PATHS = new Set([
	"/app",
	"/app/",
	"/app/settings",
	"/app/settings/",
	"/app/local-bridge",
	"/app/local-bridge/",
]);

export function resolveManagedPathForApp(activeApp: string | null): string {
	if (activeApp === "settings") return "/app/settings";
	if (activeApp === "local-bridge") return "/app/local-bridge";
	return "/app";
}

/**
 * Synchronizes unified web/desktop-core SPA routes (`/app`, `/app/settings`,
 * `/app/local-bridge`) with `activeApp` state using `history.pushState` for
 * user navigation and a `popstate` guard for real browser Back / Forward.
 */
export function useUnifiedAppRouteSync(
	activeApp: string | null,
	setActiveApp: (id: string | null) => void,
): void {
	const routeInitAppliedRef = useRef(false);
	const isPopstateSyncRef = useRef(false);
	const syncTargetAppRef = useRef<string | null | undefined>(undefined);

	useEffect(() => {
		if (!usesWebAgentCore() || typeof window === "undefined") return;
		const syncFromLocation = () => {
			const routeApp = resolveInitialAppFromLocation(window.location.pathname);
			if (useAppStore.getState().activeApp !== routeApp) {
				isPopstateSyncRef.current = true;
				syncTargetAppRef.current = routeApp;
				setActiveApp(routeApp);
			}
		};
		if (!routeInitAppliedRef.current) {
			routeInitAppliedRef.current = true;
			const initialRouteApp = resolveInitialAppFromLocation(
				window.location.pathname,
			);
			if (
				initialRouteApp &&
				useAppStore.getState().activeApp !== initialRouteApp
			) {
				isPopstateSyncRef.current = true;
				syncTargetAppRef.current = initialRouteApp;
				setActiveApp(initialRouteApp);
			}
		}
		window.addEventListener("popstate", syncFromLocation);
		return () => {
			window.removeEventListener("popstate", syncFromLocation);
		};
	}, [setActiveApp]);

	useEffect(() => {
		if (!usesWebAgentCore() || typeof window === "undefined") return;
		if (typeof window.history?.pushState !== "function") return;
		if (isPopstateSyncRef.current) {
			if (
				syncTargetAppRef.current === undefined ||
				activeApp === syncTargetAppRef.current
			) {
				isPopstateSyncRef.current = false;
				syncTargetAppRef.current = undefined;
			}
			return;
		}
		const currentPath = window.location.pathname;
		if (!MANAGED_APP_PATHS.has(currentPath)) return;
		const normalizedCurrent = currentPath.replace(/\/+$/, "") || "/";
		const nextPath = resolveManagedPathForApp(activeApp);
		if (normalizedCurrent !== nextPath) {
			window.history.pushState(
				window.history.state,
				"",
				`${nextPath}${window.location.search}${window.location.hash}`,
			);
		}
	}, [activeApp]);
}
