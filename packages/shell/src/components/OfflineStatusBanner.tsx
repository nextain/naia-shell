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
			role="status"
			aria-live="polite"
			style={{
				position: "relative",
				zIndex: 20,
				flexShrink: 0,
				boxSizing: "border-box",
				width: "100%",
				maxWidth: "100%",
				padding: reserveMenuSpace
					? "10px 100px 10px 16px"
					: "10px 44px 10px 16px",
				background: "#fff4e5",
				color: "#4a2500",
				borderBottom: "1px solid #f0c38e",
				fontSize: scaledFontRem(0.875),
				lineHeight: 1.45,
				display: "flex",
				flexWrap: "wrap",
				alignItems: "center",
				justifyContent: "center",
				gap: "6px 12px",
				textAlign: "center",
				overflowWrap: "anywhere",
			}}
		>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					justifyContent: "center",
					gap: "4px 8px",
					minWidth: 0,
				}}
			>
				<strong>{t("offlineBanner.title")}</strong>
				<span>{t("offlineBanner.body")}</span>
			</div>
			<button
				type="button"
				data-testid="offline-status-banner-open-bridge"
				data-track-id="web.offline-status-banner.open-local-bridge"
				onClick={() => onOpenLocalBridge?.()}
				style={{
					background: "#4a2500",
					color: "#fff8f0",
					border: "none",
					borderRadius: "6px",
					padding: "4px 10px",
					fontSize: scaledFontRem(0.82),
					fontWeight: 600,
					lineHeight: 1.3,
					cursor: "pointer",
					whiteSpace: "nowrap",
					flexShrink: 0,
				}}
			>
				{t("offlineBanner.openLocalBridge")}
			</button>
			<button
				type="button"
				data-testid="offline-status-banner-dismiss"
				data-track-id="web.offline-status-banner.dismiss"
				aria-label={t("offlineBanner.dismiss")}
				onClick={() => setDismissed(true)}
				style={{
					position: "absolute",
					top: "50%",
					right: reserveMenuSpace ? "64px" : "10px",
					transform: "translateY(-50%)",
					background: "transparent",
					border: "none",
					color: "#4a2500",
					fontSize: scaledFontRem(1.1),
					lineHeight: 1,
					padding: "4px 6px",
					cursor: "pointer",
				}}
			>
				×
			</button>
		</aside>
	);
}
