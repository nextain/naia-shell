import { useEffect, useState } from "react";
import { preloadLocalBridgeApp } from "../apps/local-bridge";
import { t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import {
	type EmbeddedBootPlan,
	getLastEmbeddedBootPlan,
	isBrowserOnline,
	subscribeEmbeddedBootPlan,
} from "../lib/mobile/embedded-boot";
import { scaledFontRem } from "../lib/ui-font-scale";
import { isWebMode } from "../lib/web-runtime/web-assets";
import "./OfflineStatusBanner.css";

export interface OfflineStatusBannerProps {
	reserveMenuSpace?: boolean;
	onOpenLocalBridge?: () => void;
}

export function OfflineStatusBanner({
	reserveMenuSpace = false,
	onOpenLocalBridge,
}: OfflineStatusBannerProps) {
	const [online, setOnline] = useState<boolean>(() => isBrowserOnline());
	const [dismissed, setDismissed] = useState<boolean>(false);
	const [bootPlan, setBootPlan] = useState<EmbeddedBootPlan | null>(() =>
		getLastEmbeddedBootPlan(),
	);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const handleOffline = () => {
			setOnline(false);
		};
		const handleOnline = () => {
			setOnline(true);
			setDismissed(false);
		};
		window.addEventListener("offline", handleOffline);
		window.addEventListener("online", handleOnline);
		return () => {
			window.removeEventListener("offline", handleOffline);
			window.removeEventListener("online", handleOnline);
		};
	}, []);

	useEffect(() => {
		setBootPlan(getLastEmbeddedBootPlan());
		return subscribeEmbeddedBootPlan((plan) => {
			setBootPlan(plan);
		});
	}, []);

	useEffect(() => {
		if (!online || isKioskDemo() || !isWebMode()) return;
		void preloadLocalBridgeApp().catch(() => {
			// Best-effort offline warm cache for Local Bridge UI chunk.
		});
	}, [online]);

	const isOfflineEmbedded =
		bootPlan?.compatibility.status === "offline_embedded";
	const shouldShow = !online || (isOfflineEmbedded && !online);

	if (isKioskDemo() || dismissed || !shouldShow) {
		return null;
	}

	return (
		<aside
			data-testid="offline-status-banner"
			data-offline-embedded={isOfflineEmbedded ? "true" : "false"}
			className={
				reserveMenuSpace
					? "offline-status-banner offline-status-banner--reserve-menu"
					: "offline-status-banner"
			}
			role="status"
			aria-live="polite"
			style={{
				fontSize: scaledFontRem(0.875),
			}}
		>
			<div
				data-testid="offline-status-banner-content"
				className="offline-status-banner__content"
			>
				<strong>{t("offlineBanner.title")}</strong>
				<span>{t("offlineBanner.body")}</span>
			</div>
			<button
				type="button"
				data-testid="offline-status-banner-open-bridge"
				data-track-id="web.offline-status-banner.open-local-bridge"
				className="offline-status-banner__open-bridge"
				onClick={() => onOpenLocalBridge?.()}
				style={{
					fontSize: scaledFontRem(0.82),
				}}
			>
				{t("offlineBanner.openLocalBridge")}
			</button>
			<button
				type="button"
				data-testid="offline-status-banner-dismiss"
				data-track-id="web.offline-status-banner.dismiss"
				className="offline-status-banner__dismiss"
				aria-label={t("offlineBanner.dismiss")}
				onClick={() => setDismissed(true)}
				style={{
					fontSize: scaledFontRem(1.1),
				}}
			>
				×
			</button>
		</aside>
	);
}
