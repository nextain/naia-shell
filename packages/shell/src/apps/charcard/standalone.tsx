import React from "react";
import { createRoot } from "react-dom/client";
import { loadConfig } from "../../lib/config";
import { Logger } from "../../lib/logger";
import { applyUiFontScale } from "../../lib/ui-font-scale";
import { CharCardApp, type CharCardContextBridge } from "./CharCardApp";
import avatarImageUrl from "./fallback-avatar.webp";
import { resolveCharCardLocale } from "./locales/messages";
import { receiveHostedDisplay } from "../../lib/hosted-display";
import "./standalone.css";
import "../../styles/display-themes.css";
import "../../styles/web-controls.css";

receiveHostedDisplay();

const TAG = "CharCardStandalone";

const bridge: CharCardContextBridge = {
	pushContext(context) {
		Logger.debug(TAG, "posting charcard context to parent", {
			active: context !== null,
		});
		window.parent.postMessage({ type: "naia-app:context", context }, "*");
	},
};

function bootstrap() {
	Logger.debug(TAG, "bootstrapping standalone charcard app");
	const root = document.getElementById("root");
	if (!root) return;
	const locale = resolveCharCardLocale();
	document.documentElement.lang = locale;
	// Standalone window is its own document, so the shell's :root variable
	// does not reach it — apply the same persisted scale here. Storage events
	// keep it in sync when the main window changes the setting (same origin).
	applyUiFontScale(loadConfig()?.uiFontScale);
	window.addEventListener("storage", () => {
		applyUiFontScale(loadConfig()?.uiFontScale);
	});
	createRoot(root).render(
		<React.StrictMode>
			<CharCardApp
				bridge={bridge}
				localeOverride={locale}
				avatarImageUrl={avatarImageUrl}
			/>
		</React.StrictMode>,
	);
}

bootstrap();
