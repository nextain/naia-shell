import { useState } from "react";
import { t } from "../lib/i18n";
import { useAppStore } from "../stores/app";
import { toggleWebCharacterCard } from "./WebRuntimeHarnessBar";

/** 채팅 입력 프리필 요청 이벤트. ChatArea가 받아 입력창에 채운다. */
export const WEB_STARTER_PROMPT_EVENT = "naia:starter-prompt";

/** 스타터 카드를 한 번 본(닫았거나 눌렀거나 앱을 연) 사용자 표시. 값은 "1". */
export const WEB_STARTER_CARDS_DISMISSED_KEY = "naia-web-starter-cards-dismissed";

export function isWebStarterCardsDismissed(): boolean {
	try {
		return localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY) === "1";
	} catch {
		return false;
	}
}

export function persistWebStarterCardsDismissed(): void {
	try {
		localStorage.setItem(WEB_STARTER_CARDS_DISMISSED_KEY, "1");
	} catch {
		// 저장소를 못 쓰는 환경(사생활 보호 모드 등)에서는 이번 세션만 숨긴다.
	}
}

export interface WebStarterCardsProps {
	/** 스타터 프롬프트 전달. 없으면 WEB_STARTER_PROMPT_EVENT를 발송한다. */
	onPrompt?: (prompt: string) => void;
	onOpenWorkspace?: () => void;
	onOpenCharacter?: () => void;
	onOpenBridge?: () => void;
	onDismiss?: () => void;
}

/**
 * 로그인 후 빈 우측 데스크톱 스타터 카드 그리드.
 * 웹 데스크톱에서 우측이 텅 비어 있을 때만 AppMainContent가 마운트한다.
 * 앱을 열면 마운트 해제로 자동 숨고, 닫기 버튼으로 접을 수 있다.
 * 처음 한 번만 보여준다: 닫기·카드 클릭은 해제 표시를 저장해 다음부터 뜨지 않는다.
 */
export function WebStarterCards(props: WebStarterCardsProps) {
	const [dismissed, setDismissed] = useState(isWebStarterCardsDismissed);
	const setActiveApp = useAppStore((state) => state.setActiveApp);
	if (dismissed) return null;

	const dismiss = () => {
		persistWebStarterCardsDismissed();
		setDismissed(true);
		props.onDismiss?.();
	};
	const sendPrompt = () => {
		persistWebStarterCardsDismissed();
		const prompt = t("webStarterCards.createPagePrompt");
		if (props.onPrompt) {
			props.onPrompt(prompt);
			return;
		}
		window.dispatchEvent(
			new CustomEvent(WEB_STARTER_PROMPT_EVENT, { detail: { prompt } }),
		);
	};
	const openWorkspace = () => {
		persistWebStarterCardsDismissed();
		if (props.onOpenWorkspace) {
			props.onOpenWorkspace();
			return;
		}
		setActiveApp("workspace");
	};
	const openCharacter = () => {
		persistWebStarterCardsDismissed();
		if (props.onOpenCharacter) {
			props.onOpenCharacter();
			return;
		}
		void toggleWebCharacterCard();
	};
	const openBridge = () => {
		persistWebStarterCardsDismissed();
		if (props.onOpenBridge) {
			props.onOpenBridge();
			return;
		}
		setActiveApp("settings");
	};

	return (
		<div className="web-starter-cards-stage">
			<section
				className="web-starter-cards"
				data-testid="web-starter-cards"
				data-clarity-unmask="true"
				aria-label={t("webStarterCards.title")}
			>
				<div className="web-starter-cards__header">
					<div className="web-starter-cards__heading">
						<h2 className="web-starter-cards__title">
							{t("webStarterCards.title")}
						</h2>
						<p className="web-starter-cards__subtitle">
							{t("webStarterCards.subtitle")}
						</p>
					</div>
					<button
						type="button"
						className="web-starter-cards__close"
						data-testid="web-starter-cards-close"
						data-track-id="web.desktop.starter-dismiss"
						aria-label={t("webStarterCards.dismiss")}
						title={t("webStarterCards.dismiss")}
						onClick={dismiss}
					>
						×
					</button>
				</div>
				<div className="web-starter-cards__grid">
					<button
						type="button"
						className="web-starter-cards__card"
						data-testid="web-starter-create-page"
						data-track-id="web.desktop.starter-create-page"
						onClick={sendPrompt}
					>
						<strong>{t("webStarterCards.createPage")}</strong>
						<span>{t("webStarterCards.createPageDesc")}</span>
					</button>
					<button
						type="button"
						className="web-starter-cards__card"
						data-testid="web-starter-open-workspace"
						data-track-id="web.desktop.starter-open-workspace"
						onClick={openWorkspace}
					>
						<strong>{t("webStarterCards.openWorkspace")}</strong>
						<span>{t("webStarterCards.openWorkspaceDesc")}</span>
					</button>
					<button
						type="button"
						className="web-starter-cards__card"
						data-testid="web-starter-open-character"
						data-track-id="web.desktop.starter-open-character"
						onClick={openCharacter}
					>
						<strong>{t("webStarterCards.openCharacter")}</strong>
						<span>{t("webStarterCards.openCharacterDesc")}</span>
					</button>
					<button
						type="button"
						className="web-starter-cards__card"
						data-testid="web-starter-open-bridge"
						data-track-id="web.desktop.starter-open-bridge"
						onClick={openBridge}
					>
						<strong>{t("webStarterCards.openBridge")}</strong>
						<span>{t("webStarterCards.openBridgeDesc")}</span>
					</button>
				</div>
			</section>
		</div>
	);
}
