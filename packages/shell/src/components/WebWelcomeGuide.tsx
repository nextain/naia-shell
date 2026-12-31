import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { AGENT_RUNTIME_NAME } from "../lib/web-runtime/agent-runtime-brand";
import type { WebAdkPhase } from "../lib/web-runtime/web-adk-status";
import { getWebBaseUrl } from "../lib/web-runtime/web-auth";
import { openWebLoginPrompt } from "../lib/web-runtime/web-login-prompt";
import { WEB_HOME_OPEN_HELP_EVENT, cycleWebHomeFocus, focusWebHomeOpenerFallback } from "./WebHome";
import type { WebHomeOpenDialogDetail } from "./WebHome";
import {
	WebStarterQuickActions,
	persistWebStarterCardsDismissed,
} from "./WebStarterCards";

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

/**
 * 시작 안내(웰컴 가이드)의 단일 호스트. 홈의 [시작 안내] 단추와 좁은 화면
 * 메뉴가 같은 `naia:open-web-home-help` 사건으로 이 호스트 하나만 연다.
 * 홈 본문에는 상시 펼치지 않고, 닫으면 호출 자리로 초점을 되돌린다.
 * AppMainContent가 웹 모드에서 한 번만 마운트한다.
 */
export function WebHomeHelpHost(props: {
	webAuthenticated: boolean;
	onDismissGuide: () => void;
}) {
	const [open, setOpen] = useState(false);
	const closeRef = useRef<HTMLButtonElement>(null);
	const openerRef = useRef<Element | null>(null);

	function handleClose() {
		setOpen(false);
		// 안내를 열어 봤으면 1회성 표시를 정리한다.
		persistWebStarterCardsDismissed();
		props.onDismissGuide();
		focusWebHomeOpenerFallback(openerRef.current);
	}

	useEffect(() => {
		const onOpen = (event: Event) => {
			const detail = (event as CustomEvent<WebHomeOpenDialogDetail>).detail;
			openerRef.current = detail?.opener ?? document.activeElement;
			setOpen(true);
		};
		window.addEventListener(WEB_HOME_OPEN_HELP_EVENT, onOpen);
		return () =>
			window.removeEventListener(WEB_HOME_OPEN_HELP_EVENT, onOpen);
	}, []);

	useEffect(() => {
		if (!open) return;
		closeRef.current?.focus({ preventScroll: true });
		const onKey = (event: KeyboardEvent) => {
			cycleWebHomeFocus(event, closeRef.current);
			if (event.key === "Escape") {
				event.stopPropagation();
				handleClose();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
		// handleClose는 닫기 전용이라 open 전환 때만 묶는다.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open ]);

	if (!open) return null;
	return (
		<div
			className="web-home-help-overlay"
			data-testid="web-home-help-overlay"
			onClick={handleClose}
		>
			<div
				className="web-home-help-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="web-home-help-title"
				data-testid="web-home-help-dialog"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="web-home-help-head">
					<h2 id="web-home-help-title" tabIndex={-1}>
						{t("webHome.homeHelp")}
					</h2>
					<button
						ref={closeRef}
						type="button"
						className="web-home-help-close"
						data-testid="web-home-help-close"
						data-track-id="web.home.help-close"
						aria-label={t("hardkoG1a.close")}
						onClick={handleClose}
					>
						✕
					</button>
				</div>
				<WebWelcomeGuide
					webAuthenticated={props.webAuthenticated}
				/>
				<WebStarterQuickActions onNavigate={handleClose} />
			</div>
		</div>
	);
}

export interface WebWelcomeGuideProps {
	webAuthenticated: boolean;
	onDismiss?: () => void;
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
					{onDismiss && (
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
					)}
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
