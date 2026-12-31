import { ActionArt } from "./ActionArt";
import { useCallback, useEffect, useRef, useState } from "react";
import { ShellIcon } from "./ShellIcon";
import {
	LAB_GATEWAY_URL,
	NAIA_WEB_BASE_URL,
	getNaiaKeySecure,
	loadConfig,
	saveConfig,
} from "../lib/config";
import { formatWebCredits } from "../lib/credits";
import { usePaymentLinksHidden } from "../lib/distribution";
import { getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import {
	DEFAULT_PULIP_VOICE,
	isPulipVoiceSelector,
} from "../lib/tts/pulip-tts";
import {
	fetchLabBalancePayload,
	isLabBalanceUnauthorized,
	markNaiaKeyUnauthorized,
	onNaiaKeyUnauthorized,
	onWebCreditRefresh,
	parseLabCredits,
	primeLabCredits,
} from "../lib/lab-balance";
import { Logger } from "../lib/logger";
import { naiaWebUrl } from "../lib/naia-instance-urls";
import { isWebMode } from "../lib/web-runtime/web-assets";
import { readNavigatorGpu } from "../lib/web-runtime/webgpu-check";
import { WEB_LLM_MODEL_ID } from "../lib/web-runtime/webllm-model";
import { useAppStore } from "../stores/app";

/** SP-00: balance under this shows orange. */
export const WEB_CREDIT_LOW_THRESHOLD = 50;
const REFRESH_INTERVAL_MS = 60_000;
const FETCH_TIMEOUT_MS = 8_000;

export type WebCreditLevel = "ok" | "low" | "empty";

export function webCreditLevel(balance: number): WebCreditLevel {
	if (balance <= 0) return "empty";
	if (balance < WEB_CREDIT_LOW_THRESHOLD) return "low";
	return "ok";
}

function hasWebGpu(): boolean {
	return typeof navigator !== "undefined" && "gpu" in navigator;
}

function openNaiaWeb(path: string) {
	window.open(
		naiaWebUrl(`${getLocale()}/${path}`, NAIA_WEB_BASE_URL),
		"_blank",
		"noopener,noreferrer",
	);
}

/**
 * Web build top-bar credit balance (SP-00) and zero-credit card (SP-10).
 * Re-reads the balance every minute and when the tab regains focus, so a
 * charge finished in the naia.land billing tab shows up on return.
 */
export function WebCreditChip() {
	const [balance, setBalance] = useState<number | null>(null);
	const [creditDelta, setCreditDelta] = useState<number | null>(null);
	const [emptyDismissed, setEmptyDismissed] = useState(false);
	const paymentLinksHidden = usePaymentLinksHidden();
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	const inFlight = useRef<AbortController | null>(null);
	const deltaTimerRef = useRef<number | null>(null);
	const requestGenerationRef = useRef(0);
	const enabled = isWebMode() && !isKioskDemo();

	const refresh = useCallback(async (retriedAfterRecovery = false) => {
		const generation = ++requestGenerationRef.current;
		let naiaKey: string | null | undefined;
		try {
			naiaKey = await getNaiaKeySecure();
		} catch {
			naiaKey = null;
		}
		if (generation !== requestGenerationRef.current) return;
		if (!naiaKey) {
			setBalance(null);
			return;
		}
		inFlight.current?.abort();
		const controller = new AbortController();
		inFlight.current = controller;
		const timeout = window.setTimeout(
			() => controller.abort(),
			FETCH_TIMEOUT_MS,
		);
		try {
			const value = parseLabCredits(
				await fetchLabBalancePayload(
					LAB_GATEWAY_URL,
					naiaKey,
					controller.signal,
				),
			);
			if (generation !== requestGenerationRef.current) return;
			if (value === null) throw new Error("Invalid balance response");
			primeLabCredits(value);
			setBalance((prev) => {
				if (prev !== null && prev <= 0 && value > 0) setEmptyDismissed(false);
				if (prev !== null && value < prev) {
					const spent = Math.round((prev - value) * 10_000) / 10_000;
					if (spent > 0) {
						setCreditDelta(spent);
						if (deltaTimerRef.current !== null) {
							window.clearTimeout(deltaTimerRef.current);
						}
						deltaTimerRef.current = window.setTimeout(() => {
							deltaTimerRef.current = null;
							setCreditDelta(null);
						}, 5000);
					}
				}
				return value;
			});
		} catch (err) {
			if (generation !== requestGenerationRef.current) return;
			if (controller.signal.aborted && inFlight.current !== controller) return;
			Logger.warn("WebCreditChip", "balance fetch failed", {
				error: String(err),
			});
			if (isLabBalanceUnauthorized(err)) {
				if (isWebMode() && !retriedAfterRecovery) {
					const { recoverWebAuthOn401 } = await import(
						"../lib/web-runtime/web-auth"
					);
					const recovered = await recoverWebAuthOn401();
					if (generation !== requestGenerationRef.current) return;
					if (recovered) {
						void refresh(true);
						return;
					}
				}
				if (generation !== requestGenerationRef.current) return;
				setBalance(null);
				markNaiaKeyUnauthorized();
			}
		} finally {
			window.clearTimeout(timeout);
			if (inFlight.current === controller) inFlight.current = null;
		}
	}, []);

	useEffect(() => {
		if (!enabled) return;
		void refresh();
		const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
		const onFocus = () => void refresh();
		const onVisible = () => {
			if (document.visibilityState === "visible") void refresh();
		};
		window.addEventListener("focus", onFocus);
		window.addEventListener("naia-web-auth-changed", onFocus);
		document.addEventListener("visibilitychange", onVisible);
		let creditRefreshDebounce: number | undefined;
		const offCreditRefresh = onWebCreditRefresh(() => {
			if (creditRefreshDebounce !== undefined) {
				window.clearTimeout(creditRefreshDebounce);
			}
			creditRefreshDebounce = window.setTimeout(() => {
				creditRefreshDebounce = undefined;
				void refresh();
			}, 300);
		});
		const offUnauthorized = onNaiaKeyUnauthorized(() => setBalance(null));
		return () => {
			window.clearInterval(timer);
			if (creditRefreshDebounce !== undefined) {
				window.clearTimeout(creditRefreshDebounce);
			}
			window.removeEventListener("focus", onFocus);
			window.removeEventListener("naia-web-auth-changed", onFocus);
			document.removeEventListener("visibilitychange", onVisible);
			offCreditRefresh();
			offUnauthorized();
			requestGenerationRef.current += 1;
			inFlight.current?.abort();
			if (deltaTimerRef.current !== null) {
				window.clearTimeout(deltaTimerRef.current);
				deltaTimerRef.current = null;
			}
		};
	}, [enabled, refresh]);

	const handleChipClick = useCallback(() => {
		// Open the naia.land user dashboard directly in a new tab.
		openNaiaWeb("dashboard");
	}, []);

	const trackCreditCta = useCallback((action: string) => {
		if (!isWebMode() || isKioskDemo()) return;
		void import("../lib/telemetry/funnel-telemetry")
			.then(({ trackFunnelEvent }) =>
				trackFunnelEvent(
					"funnel_credit_notice_cta",
					{ action, variant: "zero_credit_block" },
					{ isAuthed: true },
				),
			)
			.catch(() => {});
	}, []);



	const emptyNoticeVisible =
		enabled &&
		balance !== null &&
		webCreditLevel(balance) === "empty" &&
		!emptyDismissed;

	useEffect(() => {
		if (!emptyNoticeVisible) return;
		if (!isWebMode() || isKioskDemo()) return;
		void import("../lib/telemetry/funnel-telemetry")
			.then(({ trackFunnelEvent }) =>
				trackFunnelEvent(
					"funnel_credit_notice_shown",
					{
						variant: "zero_credit_block",
						credit_bucket: "0",
						surface: "web_app",
						locale: getLocale(),
					},
					{
						oncePerSessionKey:
							"naia_funnel_credit_notice_v1:zero_credit_block",
						isAuthed: true,
					},
				),
			)
			.catch(() => {});
	}, [emptyNoticeVisible]);

	if (!enabled || balance === null) return null;
	const level = webCreditLevel(balance);
	const showEmptyNotice = level === "empty" && !emptyDismissed;
	const chargeButton = !paymentLinksHidden && (
		<button
			type="button"
			className={showEmptyNotice ? "web-credit__primary" : undefined}
			data-track-id="web_app.credit.topup_cta"
			onClick={() => {
				trackCreditCta("topup");
				openNaiaWeb("billing");
			}}
		>
			{t("cost.labCharge")}
		</button>
	);
	const continueLocal = () => {
		trackCreditCta("local_model");
		setEmptyDismissed(true);
		try {
			const existing =
				typeof loadConfig === "function" ? loadConfig() : undefined;
			if (typeof saveConfig === "function") {
				saveConfig({
					...(existing ?? { apiKey: "" }),
					provider: "webllm",
					model: WEB_LLM_MODEL_ID,
					ttsProvider: "pulip",
					ttsVoice: isPulipVoiceSelector(existing?.ttsVoice)
						? existing?.ttsVoice
						: DEFAULT_PULIP_VOICE,
					ttsEnabled: existing?.ttsEnabled ?? true,
					llmRoles: {
						...(existing?.llmRoles ?? {}),
						main: { provider: "webllm", model: WEB_LLM_MODEL_ID },
					},
				});
				window.dispatchEvent(new CustomEvent("naia-config-changed"));
				void Promise.all([
					import("../lib/web-runtime/model-start"),
					import("../lib/web-runtime/agent-bridge"),
				])
					.then(([{ startWebModel }, { getStartableAgentBridge }]) =>
						startWebModel({
							gpu: readNavigatorGpu(),
							storage:
								typeof localStorage !== "undefined" ? localStorage : null,
							engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
							buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
							bridge: getStartableAgentBridge(),
						}),
					)
					.catch(() => {});
			} else {
				setActiveApp("settings");
			}
		} catch {
			setActiveApp("settings");
		}
	};

	return (
		<div className="web-credit">
			<button
				type="button"
				className={`web-credit__chip web-credit__chip--${level}`}
				onClick={handleChipClick}
				title={t("webCredit.title")}
				aria-label={`${t("webCredit.title")}: ${formatWebCredits(balance)}`}
			>
				<ActionArt name="credit" size={26}><ShellIcon name="bolt" size={14} /></ActionArt>
				{formatWebCredits(balance)}
				{creditDelta !== null && creditDelta > 0 && (
					<span
						className="web-credit__delta"
						data-testid="web-credit-delta"
						style={{
							marginLeft: 4,
							fontSize: "0.85em",
							color: "var(--color-danger, #f87171)",
						}}
					>
						-{formatWebCredits(creditDelta)}
					</span>
				)}
			</button>
			{showEmptyNotice && (
				<section
					className="web-credit__panel web-credit__panel--empty"
					aria-label={t("webCredit.title")}
				>
					<div
						className="web-credit__empty"
						role="alert"
						data-clarity-unmask="true"
					>
						<p>
							<strong>{t("webCredit.emptyTitle")}</strong>{" "}
							{t("webCredit.emptyBody")}
						</p>
						<div className="web-credit__actions">
							{hasWebGpu() && (
								<button
									type="button"
									data-track-id="web_app.credit.local_fallback"
									onClick={continueLocal}
								>
									{t("webCredit.continueLocal")}
								</button>
							)}
							{chargeButton}
							<button
								type="button"
								onClick={() => {
									trackCreditCta("dismiss");
									setEmptyDismissed(true);
								}}
							>
								{t("webCredit.dismiss")}
							</button>
						</div>
					</div>
				</section>
			)}
		</div>
	);
}
