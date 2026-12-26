import { useState } from "react";
import { MacSafariNotice } from "./MacSafariNotice";
import { t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import {
	getWebLoginBaseUrl,
	startWebLoginRedirect,
} from "../lib/web-runtime/web-auth";
import { scaledFontRem } from "../lib/ui-font-scale";

export interface WebLoginScreenProps {
	authError?: string | null;
	onLoginClick?: () => void;
}

export function WebLoginScreen({
	authError,
	onLoginClick,
}: WebLoginScreenProps) {
	const [redirecting, setRedirecting] = useState(false);
	const [localError, setLocalError] = useState<string | null>(null);

	const handleLogin = () => {
		setLocalError(null);
		setRedirecting(true);
		try {
			if (onLoginClick) {
				onLoginClick();
				return;
			}
			startWebLoginRedirect();
		} catch (err) {
			setRedirecting(false);
			setLocalError(
				err instanceof Error && err.message
					? err.message
					: t("webAuth.startFailed"),
			);
		}
	};

	const displayedError = localError || authError;

	return (
		<div
			className="adk-setup-overlay"
			data-testid="web-login-screen"
			style={{
				position: "fixed",
				inset: 0,
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				background: "var(--bg-primary, #0f1117)",
				color: "var(--text-primary, #f5f7fa)",
				zIndex: 9999,
				padding: "24px",
			}}
		>
			<div
				className="adk-setup-card"
				style={{
					maxWidth: "420px",
					width: "100%",
					padding: "32px 28px",
					borderRadius: "16px",
					background: "var(--bg-secondary, rgba(24, 28, 38, 0.94))",
					border: "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
					display: "flex",
					flexDirection: "column",
					alignItems: "center",
					textAlign: "center",
					gap: "16px",
				}}
			>
				<MacSafariNotice />
				<h1
					style={{
						margin: 0,
						fontSize: scaledFontRem(1.4),
						fontWeight: 700,
					}}
				>
					Naia OS Web
				</h1>
				<p
					style={{
						margin: 0,
						fontSize: scaledFontRem(0.95),
						color: "var(--text-secondary, #a0aec0)",
						lineHeight: 1.5,
					}}
				>
					{t("settings.labDisconnected")}
				</p>
				{displayedError && (
					<div
						role="alert"
						data-testid="web-login-error"
						style={{
							fontSize: scaledFontRem(0.85),
							color: "var(--color-error, #fc8181)",
						}}
					>
						{displayedError}
					</div>
				)}
				<button data-track-id="web.web-login-screen.web-login-submit"
					type="button"
					data-testid="web-login-submit"
					className="voice-preview-btn"
					disabled={redirecting}
					onClick={handleLogin}
					style={{
						width: "100%",
						padding: "12px 20px",
						fontSize: scaledFontRem(0.95),
						fontWeight: 600,
						cursor: redirecting ? "wait" : "pointer",
					}}
				>
					{t("settings.labConnect")}
				</button>
				{!isKioskDemo() && (
					<p
						data-testid="web-login-screen-credit-hint"
						style={{
							margin: 0,
							fontSize: scaledFontRem(0.82),
							lineHeight: 1.45,
							color: "var(--text-secondary, #cbd5e1)",
						}}
					>
						{t("webCredit.signupHint")}
					</p>
				)}
				<div
					data-testid="web-login-base-url"
					style={{
						fontSize: scaledFontRem(0.75),
						color: "var(--text-muted, #718096)",
					}}
				>
					{getWebLoginBaseUrl()}
				</div>
			</div>
		</div>
	);
}
