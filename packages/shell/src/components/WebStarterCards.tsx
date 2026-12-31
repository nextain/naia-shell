import { useEffect, useState } from "react";
import { t } from "../lib/i18n";
import { ShellIcon } from "./ShellIcon";
import { useAppStore } from "../stores/app";
import { toggleWebCharacterCard } from "./WebRuntimeHarnessBar";

/** 채팅 입력 프리필 요청 이벤트. ChatArea가 받아 입력창에 채운다. */
export const WEB_STARTER_PROMPT_EVENT = "naia:starter-prompt";

/** 스타터 카드를 한 번 본(닫았거나 눌렀거나 앱을 연) 사용자 표시. 값은 "1". */
export const WEB_STARTER_CARDS_DISMISSED_KEY = "naia-web-starter-cards-dismissed";

/** 해제 표시가 바뀔 때 알린다. 도움말 단추의 1회성 표시가 구독한다. */
export const WEB_STARTER_CARDS_DISMISSED_EVENT = "naia:starter-cards-dismissed";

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
	window.dispatchEvent(new CustomEvent(WEB_STARTER_CARDS_DISMISSED_EVENT));
}

export function subscribeWebStarterCardsDismissed(
	onChange: () => void,
): () => void {
	window.addEventListener(WEB_STARTER_CARDS_DISMISSED_EVENT, onChange);
	window.addEventListener("storage", onChange);
	return () => {
		window.removeEventListener(WEB_STARTER_CARDS_DISMISSED_EVENT, onChange);
		window.removeEventListener("storage", onChange);
	};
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
	const dismiss = () => {
		persistWebStarterCardsDismissed();
		setDismissed(true);
		props.onDismiss?.();
	};
	useEffect(() => {
		// 닫힌 뒤에는 Escape를 가로채지 않는다.
		if (dismissed) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				dismiss();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
		// dismiss는 해제 전용이라 표시 전환 때만 묶는다.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [dismissed]);
	if (dismissed) return null;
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
		<div
			className="web-starter-cards-stage"
			data-testid="web-starter-cards-overlay"
			onClick={(event) => {
				if (event.target === event.currentTarget) dismiss();
			}}
		>
			<section
				className="web-starter-cards"
				role="dialog"
				aria-modal="true"
				aria-labelledby="web-starter-cards-title"
				data-testid="web-starter-cards"
				data-clarity-unmask="true"
				aria-label={t("webStarterCards.title")}
				onClick={(event) => event.stopPropagation()}
			>
				<div className="web-starter-cards__header">
					<div className="web-starter-cards__heading">
						<h2 id="web-starter-cards-title" className="web-starter-cards__title">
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
						<ShellIcon name="close" size={18} />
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

export interface WebStarterQuickActionsProps {
	/** 스타터 프롬프트 전달. 없으면 WEB_STARTER_PROMPT_EVENT를 발송한다. */
	onPrompt?: (prompt: string) => void;
	onOpenWorkspace?: () => void;
	onOpenCharacter?: () => void;
	onOpenBridge?: () => void;
	/** 동작 뒤에 호출된다. 부모 대화상자를 닫는 데 쓴다. */
	onNavigate?: () => void;
}

/**
 * 시작 안내(도움말) 안에서 주문형으로 여는 빠른 시작 묶음.
 * 가림막 오버레이가 아니라 대화상자 본문의 일부이며, 네 동작·추적 id·
 * 해제 영속은 WebStarterCards와 같다.
 */
export function WebStarterQuickActions(props: WebStarterQuickActionsProps) {
	const setActiveApp = useAppStore((state) => state.setActiveApp);
	const done = () => {
		props.onNavigate?.();
	};
	const sendPrompt = () => {
		persistWebStarterCardsDismissed();
		const prompt = t("webStarterCards.createPagePrompt");
		if (props.onPrompt) {
			props.onPrompt(prompt);
		} else {
			window.dispatchEvent(
				new CustomEvent(WEB_STARTER_PROMPT_EVENT, { detail: { prompt } }),
			);
		}
		done();
	};
	const openWorkspace = () => {
		persistWebStarterCardsDismissed();
		if (props.onOpenWorkspace) {
			props.onOpenWorkspace();
		} else {
			setActiveApp("workspace");
		}
		done();
	};
	const openCharacter = () => {
		persistWebStarterCardsDismissed();
		if (props.onOpenCharacter) {
			props.onOpenCharacter();
		} else {
			void toggleWebCharacterCard();
		}
		done();
	};
	const openBridge = () => {
		persistWebStarterCardsDismissed();
		if (props.onOpenBridge) {
			props.onOpenBridge();
		} else {
			setActiveApp("settings");
		}
		done();
	};

	return (
		<section
			className="web-starter-quick"
			data-testid="web-starter-quick"
			aria-label={t("webStarterCards.title")}
		>
			<h3 className="web-starter-quick__title">{t("webStarterCards.title")}</h3>
			<p className="web-starter-quick__subtitle">
				{t("webStarterCards.subtitle")}
			</p>
			<div className="web-starter-quick__grid">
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
	);
}
