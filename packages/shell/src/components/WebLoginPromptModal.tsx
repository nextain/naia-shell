import { useEffect, useState } from "react";
import { loadConfig, saveConfig } from "../lib/config";
import { getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { getStartableAgentBridge } from "../lib/web-runtime/agent-bridge";
import { startWebModel } from "../lib/web-runtime/model-start";
import { isWebMode } from "../lib/web-runtime/web-assets";
import {
	isWebAuthenticated,
	startWebLoginRedirect,
} from "../lib/web-runtime/web-auth";
import {
	type WebLoginPromptDetail,
	type WebLoginPromptReason,
	markWebLoginPromptDismissedToday,
	onWebLoginPrompt,
} from "../lib/web-runtime/web-login-prompt";
import { readNavigatorGpu } from "../lib/web-runtime/webgpu-check";
import { WEB_LLM_MODEL_ID } from "../lib/web-runtime/webllm-model";

const REASON_COPY_KEY = {
	"cloud-llm": "loginPrompt.reasonCloudLlm",
	"dragon-voice": "loginPrompt.reasonDragonVoice",
	studio: "loginPrompt.reasonStudio",
	"app-store": "loginPrompt.reasonAppStore",
	account: "loginPrompt.reasonAccount",
} as const satisfies Record<WebLoginPromptReason, string>;

export function WebLoginPromptModal() {
	const [prompt, setPrompt] = useState<WebLoginPromptDetail | null>(null);
	const enabled = isWebMode() && !isKioskDemo();

	useEffect(() => {
		if (!enabled) return;
		const offPrompt = onWebLoginPrompt((detail) => {
			if (isWebAuthenticated() && !detail.reauthenticate) return;
			setPrompt(detail);
		});
		const onAuthChanged = () => {
			if (isWebAuthenticated()) setPrompt(null);
		};
		window.addEventListener("naia-web-auth-changed", onAuthChanged);
		return () => {
			offPrompt();
			window.removeEventListener("naia-web-auth-changed", onAuthChanged);
		};
	}, [enabled]);

	if (!enabled || !prompt || (isWebAuthenticated() && !prompt.reauthenticate)) return null;

	const { reason } = prompt;
	const locale = getLocale();
	const gpuAvailable = Boolean(readNavigatorGpu());

	const handleLogin = () => {
		startWebLoginRedirect({ lang: locale });
	};

	const handleDismiss = (switchToLocal: boolean) => {
		markWebLoginPromptDismissedToday();
		if (switchToLocal && gpuAvailable) {
			const existing = loadConfig();
			saveConfig({
				...(existing ?? { apiKey: "" }),
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				ttsProvider: "browser",
				ttsEnabled: existing?.ttsEnabled ?? true,
				llmRoles: {
					...(existing?.llmRoles ?? {}),
					main: { provider: "webllm", model: WEB_LLM_MODEL_ID },
				},
			});
			window.dispatchEvent(new CustomEvent("naia-config-changed"));
			void startWebModel({
				gpu: readNavigatorGpu(),
				storage: typeof localStorage !== "undefined" ? localStorage : null,
				engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
				buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
				bridge: getStartableAgentBridge(),
			}).catch(() => {});
		}
		setPrompt(null);
	};

	return (
		<div
			className="sync-dialog-overlay web-login-prompt-overlay"
			data-testid="web-login-prompt-overlay"
			onClick={() => handleDismiss(false)}
		>
			<section
				className="sync-dialog-card web-login-prompt"
				role="dialog"
				aria-modal="true"
				aria-labelledby="web-login-prompt-title"
				data-testid="web-login-prompt-card"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="web-login-prompt__badge">
					⚡ {t("loginPrompt.badge")}
				</div>
				<h2 id="web-login-prompt-title">{t("loginPrompt.title")}</h2>
				<p className="web-login-prompt__reason">{t(REASON_COPY_KEY[reason])}</p>
				<p>{t("loginPrompt.body")}</p>
				<p
					className="web-login-prompt__credit"
					data-testid="web-login-prompt-credit-hint"
				>
					{t("webCredit.signupHint")}
				</p>
				<div className="sync-dialog-actions web-login-prompt__actions">
					<button
						type="button"
						data-testid="web-login-prompt-submit"
						onClick={handleLogin}
					>
						{t("loginPrompt.loginCta")}
					</button>
					{gpuAvailable && (
						<button
							type="button"
							className="web-login-prompt__local"
							data-testid="web-login-prompt-continue-local"
							onClick={() => handleDismiss(true)}
						>
							{t("loginPrompt.continueLocal")}
						</button>
					)}
					<button
						type="button"
						className="web-login-prompt__later"
						data-testid="web-login-prompt-later"
						onClick={() => handleDismiss(false)}
					>
						{t("loginPrompt.later")}
					</button>
				</div>
			</section>
		</div>
	);
}
