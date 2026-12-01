import { t } from "../lib/i18n";
import { AGENT_RUNTIME_NAME } from "../lib/web-runtime/agent-runtime-brand";
import type { WebAdkPhase } from "../lib/web-runtime/web-adk-status";
import { getWebBaseUrl } from "../lib/web-runtime/web-auth";
import { openWebLoginPrompt } from "../lib/web-runtime/web-login-prompt";

export interface WebWelcomeGuideVisibilityInput {
	webMode: boolean;
	kioskDemo: boolean;
	showSplash: boolean;
	showOnboarding: boolean;
	activeApp: string | null;
	welcomeGuideDismissed: boolean;
	isNarrowMobile: boolean;
	webAuthenticated: boolean;
	webWorkspacePhase: WebAdkPhase;
}

export function shouldShowWebWelcomeGuide(
	input: WebWelcomeGuideVisibilityInput,
): boolean {
	if (
		!input.webMode ||
		input.kioskDemo ||
		input.showSplash ||
		input.showOnboarding ||
		input.activeApp !== null ||
		input.welcomeGuideDismissed ||
		input.isNarrowMobile
	) {
		return false;
	}
	return (
		!input.webAuthenticated ||
		input.webWorkspacePhase === "needs-setup" ||
		input.webWorkspacePhase === "installing"
	);
}

export interface WebWelcomeGuideProps {
	webAuthenticated: boolean;
	onDismiss: () => void;
}

export function WebWelcomeGuide({
	webAuthenticated,
	onDismiss,
}: WebWelcomeGuideProps) {
	const manualHref = `${getWebBaseUrl()}${t("webWelcome.manualPath")}`;

	return (
		<div className="web-welcome-guide-stage">
			<section
				className="web-welcome-guide"
				data-testid="web-welcome-guide"
				aria-labelledby="web-welcome-guide-title"
			>
				<div className="web-welcome-guide__header">
					<span className="web-welcome-guide__badge">
						{t("webWelcome.badge")}
					</span>
					<button
						type="button"
						className="web-welcome-guide__close"
						data-testid="web-welcome-guide-close"
						aria-label={t("webWelcome.dismiss")}
						title={t("webWelcome.dismiss")}
						onClick={onDismiss}
					>
						×
					</button>
				</div>

				<h2
					id="web-welcome-guide-title"
					className="web-welcome-guide__title"
				>
					{t("webWelcome.title")}
				</h2>
				<p className="web-welcome-guide__subtitle">
					{t("webWelcome.subtitle")}
				</p>

				<ol className="web-welcome-guide__steps">
					<li className="web-welcome-guide__step">
						<span className="web-welcome-guide__step-num" aria-hidden="true">
							1
						</span>
						<div className="web-welcome-guide__step-body">
							<strong>{t("webWelcome.step1Title")}</strong>
							<span>{t("webWelcome.step1Desc")}</span>
						</div>
					</li>
					<li className="web-welcome-guide__step">
						<span className="web-welcome-guide__step-num" aria-hidden="true">
							2
						</span>
						<div className="web-welcome-guide__step-body">
							<strong>
								{t("webWelcome.step2Title", { agent: AGENT_RUNTIME_NAME })}
							</strong>
							<span>{t("webWelcome.step2Desc")}</span>
						</div>
					</li>
					<li className="web-welcome-guide__step">
						<span className="web-welcome-guide__step-num" aria-hidden="true">
							3
						</span>
						<div className="web-welcome-guide__step-body">
							<strong>{t("webWelcome.step3Title")}</strong>
							<span>{t("webWelcome.step3Desc")}</span>
						</div>
					</li>
				</ol>

				<div
					className="web-welcome-guide__shared-pc-notice"
					data-testid="web-welcome-shared-pc-notice"
					role="note"
				>
					{t("web.sharedPcNotice")}
				</div>

				<div className="web-welcome-guide__footer">
					{!webAuthenticated && (
						<button
							type="button"
							className="web-welcome-guide__login"
							data-testid="web-welcome-guide-login"
							onClick={() => openWebLoginPrompt("cloud-llm")}
						>
							{t("webLogin.signInAndStart")}
						</button>
					)}
					<a
						className="web-welcome-guide__manual"
						data-testid="web-welcome-guide-manual"
						href={manualHref}
						target="_blank"
						rel="noopener noreferrer"
					>
						{t("webWelcome.manualLink")}
					</a>
				</div>
			</section>
		</div>
	);
}
