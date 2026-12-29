import { useEffect } from "react";
import "../../components/SettingsRedesign1219.css";
import { LocalBridgeSettingsSection } from "../../components/LocalBridgeSettingsSection";
import { getLocale, t } from "../../lib/i18n";
import { useAppStore } from "../../stores/app";

/**
 * Built-in "나이아 브릿지 / Naia Bridge" app mounting the exact same
 * `<LocalBridgeSettingsSection viewMode="full" />` component used by the
 * standalone top-level Settings `로컬 연결` tab (zero duplicate bridge UI).
 */
export function LocalBridgeApp() {
	const closeApp = () => {
		const store = useAppStore.getState();
		if (store.activeApp === "local-bridge") {
			store.setActiveApp(null);
		}
	};

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (useAppStore.getState().activeApp !== "local-bridge") return;
			closeApp();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	const title = getLocale().startsWith("ko") ? "나이아 브릿지" : "Naia Bridge";

	return (
		<section
			className="local-bridge-app settings-redesign"
			data-testid="local-bridge-app"
			aria-label={title}
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: "100%",
				minHeight: 0,
				background: "var(--bg-primary, #141824)",
				color: "var(--text-primary, #f1f5f9)",
			}}
		>
			<header
				className="local-bridge-app__header"
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 12,
					padding: "12px 18px",
					borderBottom: "1px solid var(--border-color, rgba(255,255,255,0.1))",
					flexShrink: 0,
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						width="20"
						height="20"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.8"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
						<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
					</svg>
					<h1 style={{ margin: 0, fontSize: "1rem", fontWeight: 600 }}>
						{title}
					</h1>
				</div>
				<button
					type="button"
					className="btn-secondary"
					data-testid="local-bridge-app-close"
					data-track-id="local-bridge-app.close"
					aria-label={t("webExplorer.close")}
					onClick={closeApp}
					style={{
						minWidth: 34,
						minHeight: 34,
						padding: "4px 10px",
						borderRadius: 8,
						cursor: "pointer",
					}}
				>
					✕
				</button>
			</header>
			<div
				className="local-bridge-app__body settings-redesign__content"
				style={{
					flex: "1 1 auto",
					minHeight: 0,
					overflowY: "auto",
					padding: "16px 20px 28px",
				}}
			>
				<div style={{ maxWidth: 880, width: "100%", margin: "0 auto" }}>
					<LocalBridgeSettingsSection viewMode="full" />
				</div>
			</div>
		</section>
	);
}

export default LocalBridgeApp;
