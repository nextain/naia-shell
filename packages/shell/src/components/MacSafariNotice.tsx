import { useLayoutEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { isWebMode } from "../lib/web-runtime/web-assets";
import { scaledFontRem } from "../lib/ui-font-scale";

const DISMISSED_STORAGE_KEY = "naia.safariNotice.dismissed";

const NON_SAFARI_UA =
	/Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|Opera|FxiOS|Firefox|Vivaldi|Brave|DuckDuckGo|SamsungBrowser|Whale/i;

/** iPadOS desktop mode reports MacIntel, but also reports multiple touch points. */
export function isMacSafari(
	info: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">,
): boolean {
	return (
		/Macintosh/.test(info.userAgent) &&
		/Mac/i.test(info.platform) &&
		(info.maxTouchPoints ?? 0) <= 1 &&
		/Version\/[\d.]+.*Safari\//.test(info.userAgent) &&
		!/Chrome|Chromium|CriOS|Edg|OPR|Opera|FxiOS|Firefox|Vivaldi|Brave|DuckDuckGo/i.test(
			info.userAgent,
		)
	);
}

/** Detects macOS, iPadOS (desktop & mobile mode), and iOS Safari while excluding other browsers and WebViews. */
export function isSafariBrowser(
	info: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">,
): boolean {
	const ua = info.userAgent;
	if (NON_SAFARI_UA.test(ua)) return false;
	const isAppleUa = /Macintosh|iPhone|iPad|iPod/.test(ua);
	const isApplePlatform = /Mac|iPhone|iPad|iPod/i.test(info.platform);
	if (!isAppleUa || !isApplePlatform) return false;
	return (
		/Version\/[\d.]+.*Safari\//.test(ua) ||
		/AppleWebKit\/.*Mobile\/.*Safari\//.test(ua)
	);
}

function readDismissed(): boolean {
	try {
		return (
			typeof sessionStorage !== "undefined" &&
			sessionStorage.getItem(DISMISSED_STORAGE_KEY) === "1"
		);
	} catch {
		return false;
	}
}

export function MacSafariNotice({
	reserveMenuSpace = false,
}: { reserveMenuSpace?: boolean }) {
	const [dismissed, setDismissed] = useState(readDismissed);
	const noticeRef = useRef<HTMLElement | null>(null);
	const visible =
		!dismissed &&
		isWebMode() &&
		!isKioskDemo() &&
		typeof navigator !== "undefined" &&
		isSafariBrowser(navigator);

	useLayoutEffect(() => {
		if (!reserveMenuSpace) return;
		const root =
			typeof document !== "undefined" ? document.documentElement : null;
		if (!root) return;
		const clear = () => {
			root.style.removeProperty("--naia-safari-notice-height");
			delete root.dataset.naiaSafariNotice;
		};
		if (!visible) {
			clear();
			return;
		}
		const el = noticeRef.current;
		if (!el) {
			clear();
			return;
		}
		const syncHeight = () => {
			const measured = el.getBoundingClientRect().height || el.offsetHeight || 0;
			const heightPx = Math.max(0, Math.ceil(measured));
			root.style.setProperty("--naia-safari-notice-height", `${heightPx}px`);
			root.dataset.naiaSafariNotice = "visible";
		};
		syncHeight();
		const observer =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(syncHeight)
				: null;
		observer?.observe(el);
		window.addEventListener("resize", syncHeight);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", syncHeight);
			clear();
		};
	}, [reserveMenuSpace, visible]);

	if (!visible) {
		return null;
	}
	const copy = (
		key: "macSafari.title" | "macSafari.existingChrome" | "macSafari.download",
	) => t(key);
	const handleDismiss = () => {
		try {
			sessionStorage.setItem(DISMISSED_STORAGE_KEY, "1");
		} catch {
			// Ignore storage errors (e.g. private browsing quota); still dismiss in memory.
		}
		setDismissed(true);
	};
	return (
		<aside
			ref={noticeRef}
			data-testid="mac-safari-notice"
			style={{
				position: "relative",
				zIndex: reserveMenuSpace ? 40 : 20,
				flexShrink: 0,
				boxSizing: "border-box",
				width: "100%",
				padding: reserveMenuSpace
					? "max(10px, env(safe-area-inset-top, 0px)) 52px 10px 16px"
					: "10px 44px 10px 16px",
				background: "#eaf3ff",
				color: "#14263e",
				fontSize: scaledFontRem(0.9),
				lineHeight: 1.45,
				textAlign: "center",
			}}
		>
			<strong>{copy("macSafari.title")}</strong>{" "}
			<span>{copy("macSafari.existingChrome")}</span>{" "}
			<a
				href="https://www.google.com/chrome/"
				target="_blank"
				rel="noopener noreferrer"
				style={{
					color: "#064caa",
					textDecoration: "underline",
					whiteSpace: "nowrap",
				}}
			>
				{copy("macSafari.download")}
			</a>
			<button data-track-id="web.mac-safari-notice.mac-safari-notice-dismiss"
				type="button"
				data-testid="mac-safari-notice-dismiss"
				aria-label={t("webCredit.dismiss")}
				onClick={handleDismiss}
				style={{
					position: "absolute",
					top: "50%",
					right: reserveMenuSpace ? "6px" : "10px",
					transform: "translateY(-50%)",
					minWidth: "44px",
					minHeight: "44px",
					display: "inline-flex",
					alignItems: "center",
					justifyContent: "center",
					background: "transparent",
					border: "none",
					color: "#14263e",
					fontSize: scaledFontRem(1.1),
					lineHeight: 1,
					padding: "4px 6px",
					cursor: "pointer",
				}}
			>
				×
			</button>
		</aside>
	);
}
