import { useEffect, useState, useSyncExternalStore } from "react";
import { openWebWorkspaceFile } from "../apps/workspace/workspace-open-event";
import { loadInstalledApps } from "../lib/app-loader";
import { appRegistry } from "../lib/app-registry";
import {
	getPlatformAppStoreAdapter,
	normalizeCanonicalWebAppId,
} from "../lib/app-store-adapter";
import { CHARCARD_APP_ID } from "../lib/charcard-chat-start";
import { NAIA_WEB_BASE_URL, loadConfig } from "../lib/config";
import { getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { Logger } from "../lib/logger";
import { isWebMode } from "../lib/web-runtime/web-assets";
import { isWebAuthenticated } from "../lib/web-runtime/web-auth";
import { openWebLoginPrompt } from "../lib/web-runtime/web-login-prompt";
import {
	getWebModelStatus,
	subscribeWebModelStatus,
} from "../lib/web-runtime/web-model-status";
import { useAppStore } from "../stores/app";
import { SHOW_PUBLIC_CARD_ART } from "../apps/discover/CardGuestGallery";

const pillStyle = (
	active = false,
	accent = false,
	roomy = false,
): React.CSSProperties => ({
	display: "inline-flex",
	alignItems: "center",
	gap: 5,
	height: roomy ? 44 : 26,
	padding: roomy ? "0 14px" : "0 9px",
	borderRadius: 999,
	border: accent
		? "1px solid rgba(129, 140, 248, 0.55)"
		: active
			? "1px solid rgba(56, 189, 248, 0.55)"
			: "1px solid rgba(148, 163, 184, 0.24)",
	background: accent
		? "linear-gradient(135deg, rgba(99, 102, 241, 0.28), rgba(79, 70, 229, 0.22))"
		: active
			? "rgba(14, 116, 144, 0.28)"
			: "rgba(15, 23, 42, 0.72)",
	color: "#e2e8f0",
	fontSize: roomy ? 13 : 11.5,
	fontWeight: 600,
	whiteSpace: "nowrap",
	cursor: "pointer",
	lineHeight: 1,
});

export function isWebAppExplicitlyUninstalled(appId: string): boolean {
	const canonical = normalizeCanonicalWebAppId(appId);
	const cfg = typeof loadConfig === "function" ? loadConfig() : null;
	if (!cfg) return false;
	if (Array.isArray(cfg.installedWebApps)) {
		return !cfg.installedWebApps.some(
			(id) => normalizeCanonicalWebAppId(id) === canonical,
		);
	}
	if (Array.isArray(cfg.deletedApps)) {
		return cfg.deletedApps.some(
			(id) => normalizeCanonicalWebAppId(id) === canonical,
		);
	}
	return false;
}

export async function toggleWebCharacterCard(): Promise<void> {
	const { activeApp, setActiveApp } = useAppStore.getState();
	if (activeApp === CHARCARD_APP_ID) {
		setActiveApp(null);
		return;
	}
	if (appRegistry.get(CHARCARD_APP_ID)) {
		setActiveApp(CHARCARD_APP_ID);
		return;
	}
	const storeUrl = `${NAIA_WEB_BASE_URL.replace(/\/$/u, "")}/${getLocale()}/apps/${CHARCARD_APP_ID}`;
	try {
		if (!isWebAppExplicitlyUninstalled(CHARCARD_APP_ID)) {
			if (isWebMode() && !isKioskDemo() && window.location.protocol === "http:" &&
				window.isSecureContext === false) {
				window.dispatchEvent(new Event(SHOW_PUBLIC_CARD_ART));
				return;
			}
			await loadInstalledApps();
			if (appRegistry.get(CHARCARD_APP_ID)) {
				setActiveApp(CHARCARD_APP_ID);
				return;
			}
		}
		await getPlatformAppStoreAdapter().openStoreSurface(storeUrl);
	} catch {
		Logger.warn("WebRuntimeHarnessBar", "could not open character cards");
		setActiveApp("settings");
	}
}

/**
 * Official Web Mode (`VITE_NAIA_KIOSK_DEMO="0"`) runtime status & Open Harness bar:
 * 1) Shows WebGPU On-Device Local Brain status (or Cloud Brain when signed in on Nextain)
 * 2) Provides 1-click entry to the In-Browser Open Harness (`AGENTS.md`, skills, OPFS memory)
 * 3) Provides 1-click SillyTavern Character Card launcher
 * 4) Shows `[로그인 · 무료 200⚡]` chip for unauthenticated visitors (`SP-00` / `SP-04`)
 */
export function WebRuntimeHarnessBar({ roomy = false }: { roomy?: boolean } = {}) {
	const enabled = isWebMode() && !isKioskDemo();
	const modelStatus = useSyncExternalStore(
		subscribeWebModelStatus,
		getWebModelStatus,
		getWebModelStatus,
	);
	const activeApp = useAppStore((s) => s.activeApp);
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	useAppStore((s) => s.appListVersion);
	const charcardInstalled = Boolean(appRegistry.get(CHARCARD_APP_ID));
	const [authenticated, setAuthenticated] = useState(() =>
		enabled ? isWebAuthenticated() : false,
	);
	const [provider, setProvider] = useState<string>(() => {
		if (!enabled || typeof loadConfig !== "function") return "nextain";
		return loadConfig()?.provider || "nextain";
	});

	useEffect(() => {
		if (!enabled) return;
		const sync = () => {
			setAuthenticated(isWebAuthenticated());
			const cfg = typeof loadConfig === "function" ? loadConfig() : null;
			setProvider(cfg?.provider || "nextain");
		};
		sync();
		window.addEventListener("naia-config-changed", sync);
		window.addEventListener("naia-web-auth-changed", sync);
		return () => {
			window.removeEventListener("naia-config-changed", sync);
			window.removeEventListener("naia-web-auth-changed", sync);
		};
	}, [enabled]);

	if (!enabled) return null;

	const usingWebLlm = provider === "webllm";
	const usingCloudBrain = provider !== "webllm";

	let brainLabel = "";
	let brainTitle = "";
	if (usingCloudBrain) {
		brainLabel = t("harnessBar.cloudBrain");
		brainTitle = t("harnessBar.cloudBrainTitle");
	} else if (modelStatus.phase === "ready") {
		brainLabel = t("harnessBar.localBrain");
		brainTitle = t("harnessBar.localBrainTitle");
	} else if (modelStatus.phase === "error") {
		brainLabel = t("harnessBar.checkBrain");
		brainTitle = modelStatus.errorMessage || t("harnessBar.checkBrainDefault");
	} else {
		const pct = Math.max(0, Math.min(100, Math.round(modelStatus.progress * 100)));
		brainLabel = pct > 0 ? `⚡ WebGPU ${pct}%` : t("harnessBar.initBrain");
		brainTitle = t("harnessBar.initBrainTitle");
	}

	const handleToggleHarness = () => {
		if (activeApp === "workspace") {
			setActiveApp(null);
			return;
		}
		openWebWorkspaceFile("AGENTS.md");
		setActiveApp("workspace");
	};

	return (
		<div
			className="web-runtime-harness-bar"
			data-testid="web-runtime-harness-bar"
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				marginRight: 6,
				flexShrink: 0,
			}}
		>
			<button
				type="button"
				data-testid="web-brain-status-badge"
				style={pillStyle(usingWebLlm && modelStatus.phase === "ready", false, roomy)}
				title={brainTitle}
				onClick={() => {
					if (
						((provider === "nextain") ||
							(usingWebLlm && modelStatus.phase === "error")) &&
						!authenticated
					) {
						openWebLoginPrompt("cloud-llm");
						return;
					}
					useAppStore.getState().openSettingsTab("brain");
				}}
			>
				{brainLabel}
			</button>

			<button
				type="button"
				data-testid="web-open-harness-btn"
				style={pillStyle(activeApp === "workspace", false, roomy)}
				title={t("harnessBar.openHarnessTitle")}
				onClick={handleToggleHarness}
			>
				{t("harnessBar.openHarness")}
			</button>

			<button
				type="button"
				data-testid="web-character-card-quick-btn"
				data-installed={charcardInstalled ? "true" : "false"}
				style={pillStyle(activeApp === CHARCARD_APP_ID, false, roomy)}
				title={t("harnessBar.charCardTitle")}
				onClick={() => void toggleWebCharacterCard()}
			>
				{t("harnessBar.charCard")}
			</button>

			{!authenticated && (
				<span
					className="web-login-free-credits-wrap"
					style={{
						position: "relative",
						display: "inline-flex",
						alignItems: "center",
					}}
				>
					<button
						type="button"
						data-testid="web-login-free-credits-btn"
						style={pillStyle(false, true, roomy)}
						title={t("webCredit.signupHint")}
						aria-describedby={
							activeApp === null ? "web-login-credit-hint" : undefined
						}
						onClick={() => openWebLoginPrompt("account")}
					>
						{t("webLogin.signInFreeCredit")}
					</button>
					{activeApp === null && (
						<span
							id="web-login-credit-hint"
							className="web-login-credit-hint"
							data-testid="web-login-credit-hint"
						>
							{t("webCredit.signupHint")}
						</span>
					)}
				</span>
			)}
		</div>
	);
}
