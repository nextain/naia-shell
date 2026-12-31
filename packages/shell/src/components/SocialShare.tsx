import { useEffect, useId, useRef, useState } from "react";
import { getLocale, t } from "../lib/i18n";
import { ShellIcon } from "./ShellIcon";
import "./SocialShare.css";

interface KakaoShareSdk {
	isInitialized?: () => boolean;
	init?: (appKey: string) => void;
	Share?: {
		sendDefault?: (payload: {
			objectType: "feed";
			content: {
				title: string;
				description: string;
				imageUrl?: string;
				link: {
					mobileWebUrl: string;
					webUrl: string;
				};
			};
		}) => void;
	};
}

export interface SocialShareProps {
	url: string;
	title: string;
	description?: string;
	thumbnail?: string;
	categoryLabel?: string;
	fallbackIcon?: "apps" | "card";
	triggerTestId?: string;
	triggerTrackId?: string;
	urlInputTestId?: string;
	triggerClassName?: string;
	onCopy?: (url: string) => void;
}

export function parseSafeHttpsUrl(raw: string): string | null {
	if (!raw || typeof raw !== "string") return null;
	try {
		const parsed = new URL(raw.trim());
		return parsed.protocol === "https:" ? parsed.toString() : null;
	} catch {
		return null;
	}
}

function ShareNetworkIcon() {
	return (
		<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<circle cx="18" cy="5" r="3" />
			<circle cx="6" cy="12" r="3" />
			<circle cx="18" cy="19" r="3" />
			<line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
			<line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
		</svg>
	);
}

function KakaoTalkBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
			<path d="M12 3.5C6.75 3.5 2.5 6.84 2.5 10.95c0 2.66 1.78 4.99 4.46 6.3l-.96 3.53c-.08.3.26.54.52.37l4.23-2.81c.41.04.83.06 1.25.06 5.25 0 9.5-3.34 9.5-7.45S17.25 3.5 12 3.5Z" />
		</svg>
	);
}

function XBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
			<path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
		</svg>
	);
}

function ThreadsBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
			<path d="M15.72 11.2c-.12-.06-.24-.11-.37-.16-.23-2.34-1.51-3.68-3.82-3.7-1.4-.01-2.58.58-3.31 1.67l1.55 1.06c.49-.74 1.27-.9 1.75-.89.76.01 1.33.23 1.7.66.27.31.45.74.54 1.29-.81-.14-1.69-.18-2.61-.13-2.62.15-4.3 1.68-4.19 3.81.06 1.08.6 2.01 1.52 2.61.78.51 1.79.76 2.83.71 1.38-.07 2.46-.6 3.21-1.57.57-.73.93-1.68 1.09-2.87.65.39 1.13.91 1.4 1.56.45 1.06.48 2.8-.93 4.21-1.24 1.24-2.73 1.78-4.97 1.79-2.49-.02-4.38-.82-5.6-2.38-1.14-1.46-1.73-3.57-1.75-6.27.02-2.7.61-4.81 1.75-6.27C7.66 4.1 9.55 3.3 12.04 3.28c2.51.02 4.43.83 5.71 2.41.63.78 1.1 1.76 1.41 2.91l1.82-.48c-.38-1.44-.99-2.68-1.82-3.7C17.5 2.38 15.1 1.34 12.05 1.32h-.02c-3.04.02-5.41 1.06-7.05 3.1-1.46 1.81-2.21 4.35-2.23 7.55v.06c.02 3.2.77 5.74 2.23 7.55 1.64 2.04 4.01 3.08 7.05 3.1h.02c2.75-.02 4.69-.74 6.29-2.34 2.09-2.09 2.03-4.7 1.34-6.32-.49-1.14-1.41-2.06-2.66-2.7l-.3-.12Zm-3.6 5.26c-1.16.06-2.36-.45-2.42-1.56-.04-.82.58-1.73 2.48-1.84.22-.01.43-.02.64-.02.69 0 1.33.07 1.92.19-.22 2.45-1.36 3.17-2.62 3.23Z" />
		</svg>
	);
}

function NaverBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
			<path d="M15.18 12.56 8.53 3H3v18h5.82v-9.56L15.47 21H21V3h-5.82v9.56Z" />
		</svg>
	);
}

function FacebookBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
			<path d="M13.5 22v-8h2.7l.4-3.1h-3.1V8.9c0-.9.3-1.5 1.6-1.5h1.7V4.6c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.4-4 4.1v2.3H7.7V14h2.7v8z" />
		</svg>
	);
}

function LineBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
			<path d="M12 3.5C6.75 3.5 2.5 6.84 2.5 10.95c0 3.68 3.35 6.76 7.88 7.34.31.07.72.2.83.47.09.24.06.62.03.86l-.13.81c-.04.24-.19.95.83.52 1.02-.43 5.51-3.25 7.52-5.56 1.39-1.52 2.04-3.07 2.04-4.44C21.5 6.84 17.25 3.5 12 3.5Zm-4.3 9.7H5.95a.48.48 0 0 1-.48-.48V9.23a.48.48 0 1 1 .96 0v3.01H7.7a.48.48 0 0 1 0 .96Zm1.87-.48a.48.48 0 1 1-.96 0V9.23a.48.48 0 1 1 .96 0v3.49Zm3.74 0a.48.48 0 0 1-.87.28l-1.78-2.42v2.14a.48.48 0 1 1-.96 0V9.23a.48.48 0 0 1 .87-.28l1.78 2.42V9.23a.48.48 0 1 1 .96 0v3.49Zm2.97-2.22a.48.48 0 0 1 0 .96h-1.27v.78h1.27a.48.48 0 0 1 0 .96h-1.75a.48.48 0 0 1-.48-.48V9.23a.48.48 0 0 1 .48-.48h1.75a.48.48 0 0 1 0 .96h-1.27v.79h1.27Z" />
		</svg>
	);
}

function HatenaBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
			<text
				x="12"
				y="16.5"
				textAnchor="middle"
				fontFamily="system-ui, -apple-system, sans-serif"
				fontWeight="900"
				fontSize="14"
				letterSpacing="-0.5"
			>
				B!
			</text>
		</svg>
	);
}

function WeChatBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
			<path d="M9.5 4C5.36 4 2 6.76 2 10.16c0 1.94 1.09 3.67 2.8 4.8l-.7 2.12 2.45-1.23c.93.26 1.92.41 2.95.41.28 0 .56-.02.83-.04a5.5 5.5 0 0 1-.33-1.88c0-3.04 2.91-5.5 6.5-5.5.24 0 .48.02.71.04C16.55 6.08 13.34 4 9.5 4ZM7.1 8.85a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8Zm4.8 0a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8Z" />
			<path d="M16.5 10.2c-3.04 0-5.5 2.02-5.5 4.52 0 2.5 2.46 4.52 5.5 4.52.66 0 1.3-.1 1.89-.28l1.96.98-.54-1.66c1.34-.9 2.19-2.25 2.19-3.76 0-2.5-2.46-4.52-5.5-4.52Zm-1.85 3.65a.72.72 0 1 1 0-1.44.72.72 0 0 1 0 1.44Zm3.7 0a.72.72 0 1 1 0-1.44.72.72 0 0 1 0 1.44Z" />
		</svg>
	);
}

function WeiboBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor" aria-hidden="true">
			<path d="M10.1 19.5c-4.23 0-7.6-2.2-7.6-4.96 0-1.58 1-3.44 2.75-5.15 2.31-2.25 4.98-3.28 6.08-2.25.5.46.53 1.24.16 2.16-.11.27.18.37.4.27 1.48-.67 2.81-.72 3.4-.04.46.53.39 1.43-.08 2.42-.11.23.12.37.34.3 1.56-.51 2.9-.18 3.24.85.39 1.18-.94 3.04-2.99 4.5-1.67 1.19-3.76 1.9-5.7 1.9Zm.15-7.45c-2.28 0-4.15 1.32-4.15 2.95s1.87 2.95 4.15 2.95c2.28 0 4.15-1.32 4.15-2.95s-1.87-2.95-4.15-2.95Zm-.45 4.42c-.79.13-1.51-.27-1.61-.9-.1-.62.46-1.23 1.25-1.36.79-.13 1.51.27 1.61.9.1.62-.46 1.23-1.25 1.36ZM16.85 5.4a4.9 4.9 0 0 1 4.25 4.25.65.65 0 0 1-1.29.17 3.6 3.6 0 0 0-3.13-3.13.65.65 0 0 1 .17-1.29Zm-.2 2.45a2.65 2.65 0 0 1 2.3 2.3.65.65 0 0 1-1.28.22 1.35 1.35 0 0 0-1.24-1.24.65.65 0 0 1 .22-1.28Z" />
		</svg>
	);
}

function XiaohongshuBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor" aria-hidden="true">
			<text
				x="12"
				y="15.5"
				textAnchor="middle"
				fontFamily="system-ui, -apple-system, sans-serif"
				fontWeight="900"
				fontSize="9.5"
				letterSpacing="0.3"
			>
				RED
			</text>
		</svg>
	);
}

function QqBrandIcon() {
	return (
		<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
			<text
				x="12"
				y="16"
				textAnchor="middle"
				fontFamily="system-ui, -apple-system, sans-serif"
				fontWeight="900"
				fontSize="11.5"
				letterSpacing="-0.3"
			>
				QQ
			</text>
		</svg>
	);
}

type ShareChannelKey =
	| "kakao"
	| "line"
	| "x"
	| "threads"
	| "naver"
	| "hatena"
	| "facebook"
	| "wechat"
	| "weibo"
	| "xiaohongshu"
	| "qq"
	| "copy"
	| "native";

function resolveChannelOrder(locale: string, canNativeShare: boolean): ShareChannelKey[] {
	const normalized = locale.toLowerCase();
	const base: ShareChannelKey[] = normalized.startsWith("ko")
		? ["kakao", "x", "threads", "naver", "facebook", "copy"]
		: normalized.startsWith("ja")
			? ["line", "x", "threads", "hatena", "facebook", "copy"]
			: normalized.startsWith("zh")
				? ["wechat", "weibo", "xiaohongshu", "qq", "x", "copy"]
				: ["x", "threads", "facebook", "line", "copy"];
	return canNativeShare ? [...base, "native"] : base;
}

/**
 * Reusable rich social share trigger + popover/card for Discover and other Shell apps.
 */
export function SocialShare({
	url,
	title,
	description,
	thumbnail,
	categoryLabel,
	fallbackIcon = "card",
	triggerTestId = "discover-share",
	triggerTrackId = "web.discover.share",
	urlInputTestId = "discover-public-link",
	triggerClassName = "discover-secondary-btn",
	onCopy,
}: SocialShareProps) {
	const safeUrl = parseSafeHttpsUrl(url);
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const [shareFeedback, setShareFeedback] = useState<string | null>(null);
	const [thumbFailed, setThumbFailed] = useState(false);
	const panelId = useId();
	const copyTimerRef = useRef<number | null>(null);
	const feedbackTimerRef = useRef<number | null>(null);

	useEffect(() => {
		setOpen(false);
		setCopied(false);
		setShareFeedback(null);
		setThumbFailed(false);
	}, [safeUrl]);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) {
				window.clearTimeout(copyTimerRef.current);
			}
			if (feedbackTimerRef.current !== null) {
				window.clearTimeout(feedbackTimerRef.current);
			}
		};
	}, []);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open]);

	if (!safeUrl) return null;

	const locale = getLocale();
	const summary = description?.trim() || "";
	const shareText = summary ? `${title} — ${summary}` : title;
	const canNativeShare =
		typeof navigator !== "undefined" && typeof navigator.share === "function";

	const handleCopy = () => {
		void navigator.clipboard
			?.writeText(safeUrl)
			.then(() => {
				setCopied(true);
				onCopy?.(safeUrl);
				if (copyTimerRef.current !== null) {
					window.clearTimeout(copyTimerRef.current);
				}
				copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
			})
			.catch(() => {});
	};

	const handleNativeShare = () => {
		if (!canNativeShare) return;
		void navigator
			.share({
				title,
				text: summary || title,
				url: safeUrl,
			})
			.catch(() => {});
	};

	const copyWithFeedback = (feedbackMessage: string) => {
		if (canNativeShare) {
			handleNativeShare();
			return;
		}
		void navigator.clipboard
			?.writeText(`${title}\n${safeUrl}`)
			.then(() => {
				setShareFeedback(feedbackMessage);
				onCopy?.(safeUrl);
				if (feedbackTimerRef.current !== null) {
					window.clearTimeout(feedbackTimerRef.current);
				}
				feedbackTimerRef.current = window.setTimeout(
					() => setShareFeedback(null),
					2600,
				);
			})
			.catch(() => {});
	};

	const handleKakaoShare = () => {
		const kakaoKey = String(import.meta.env.VITE_KAKAO_JS_KEY ?? "").trim();
		const kakao = (window as Window & { Kakao?: KakaoShareSdk }).Kakao;

		if (kakao?.Share?.sendDefault) {
			try {
				if (kakaoKey && kakao.init && kakao.isInitialized?.() !== true) {
					kakao.init(kakaoKey);
				}
				if (
					typeof kakao.isInitialized !== "function" ||
					kakao.isInitialized()
				) {
					const resolvedThumb = thumbnail
						? parseSafeHttpsUrl(thumbnail) ??
							new URL(thumbnail, window.location.origin).toString()
						: undefined;
					kakao.Share.sendDefault({
						objectType: "feed",
						content: {
							title,
							description: summary || title,
							...(resolvedThumb ? { imageUrl: resolvedThumb } : {}),
							link: {
								mobileWebUrl: safeUrl,
								webUrl: safeUrl,
							},
						},
					});
					return;
				}
			} catch {
				// Fall through to Web Share API / clipboard fallback.
			}
		}

		copyWithFeedback(t("socialShare.kakaoCopied"));
	};

	const externalHrefs: Partial<Record<ShareChannelKey, string>> = {
		line: `https://social-plugins.line.me/lineit/share?url=${encodeURIComponent(safeUrl)}&text=${encodeURIComponent(title)}`,
		x: `https://x.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(safeUrl)}`,
		threads: `https://www.threads.net/intent/post?text=${encodeURIComponent(`${title} ${safeUrl}`)}`,
		naver: `https://share.naver.com/web/shareView?url=${encodeURIComponent(safeUrl)}&title=${encodeURIComponent(title)}`,
		hatena: `https://b.hatena.ne.jp/entry/panel/?url=${encodeURIComponent(safeUrl)}&btitle=${encodeURIComponent(title)}`,
		facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(safeUrl)}`,
		weibo: `https://service.weibo.com/share/share.php?url=${encodeURIComponent(safeUrl)}&title=${encodeURIComponent(title)}`,
		qq: `https://connect.qq.com/widget/shareqq/index.html?url=${encodeURIComponent(safeUrl)}&title=${encodeURIComponent(title)}&summary=${encodeURIComponent(summary || title)}`,
	};

	const channelMeta: Record<
		ShareChannelKey,
		{ label: string; icon: JSX.Element; onClick?: () => void }
	> = {
		kakao: {
			label: t("socialShare.kakao"),
			icon: <KakaoTalkBrandIcon />,
			onClick: handleKakaoShare,
		},
		line: {
			label: t("socialShare.line"),
			icon: <LineBrandIcon />,
		},
		x: {
			label: t("socialShare.x"),
			icon: <XBrandIcon />,
		},
		threads: {
			label: t("socialShare.threads"),
			icon: <ThreadsBrandIcon />,
		},
		naver: {
			label: t("socialShare.naver"),
			icon: <NaverBrandIcon />,
		},
		hatena: {
			label: t("socialShare.hatena"),
			icon: <HatenaBrandIcon />,
		},
		facebook: {
			label: t("socialShare.facebook"),
			icon: <FacebookBrandIcon />,
		},
		wechat: {
			label: t("socialShare.wechat"),
			icon: <WeChatBrandIcon />,
			onClick: () => copyWithFeedback(t("socialShare.wechatCopied")),
		},
		weibo: {
			label: t("socialShare.weibo"),
			icon: <WeiboBrandIcon />,
		},
		xiaohongshu: {
			label: t("socialShare.xiaohongshu"),
			icon: <XiaohongshuBrandIcon />,
			onClick: () => copyWithFeedback(t("socialShare.xiaohongshuCopied")),
		},
		qq: {
			label: t("socialShare.qq"),
			icon: <QqBrandIcon />,
		},
		copy: {
			label: copied ? t("socialShare.copied") : t("socialShare.copy"),
			icon: <ShellIcon name={copied ? "check" : "copy"} size={18} />,
			onClick: handleCopy,
		},
		native: {
			label: t("socialShare.more"),
			icon: <ShareNetworkIcon />,
			onClick: handleNativeShare,
		},
	};

	const channels = resolveChannelOrder(locale, canNativeShare);

	return (
		<div className="social-share">
			<button
				data-track-id={triggerTrackId}
				type="button"
				className={`social-share__trigger ${triggerClassName}`.trim()}
				data-testid={triggerTestId}
				aria-expanded={open}
				aria-controls={open ? panelId : undefined}
				onClick={() => setOpen((prev) => !prev)}
			>
				<ShareNetworkIcon />
				{t("discover.share")}
			</button>

			{open && (
				<section
					id={panelId}
					className="social-share__panel"
					data-testid="social-share-panel"
					aria-label={t("discover.share")}
				>
					<div className="social-share__header">
						<div className="social-share__preview">
							<div className="social-share__thumb">
								{thumbnail && !thumbFailed ? (
									<img
										src={thumbnail}
										referrerPolicy="no-referrer"
										alt=""
										onError={() => setThumbFailed(true)}
									/>
								) : (
									<ShellIcon name={fallbackIcon} size={24} />
								)}
							</div>
							<div className="social-share__meta">
								{categoryLabel && (
									<span className="social-share__badge">{categoryLabel}</span>
								)}
								<strong className="social-share__title">{title}</strong>
								{summary && (
									<p className="social-share__desc">{summary}</p>
								)}
							</div>
						</div>
						<button
							data-track-id="web.social-share.close"
							type="button"
							className="social-share__close"
							aria-label={t("discover.shareClose")}
							onClick={() => setOpen(false)}
						>
							<ShellIcon name="close" size={16} />
						</button>
					</div>

					<div className="social-share__channels">
						{channels.map((channelKey) => {
							const item = channelMeta[channelKey];
							const href = externalHrefs[channelKey];
							const iconClass = `social-share__icon social-share__icon--${channelKey}`;
							if (href) {
								return (
									<a
										key={channelKey}
										data-track-id={`web.social-share.${channelKey}`}
										data-share-channel={channelKey}
										className="social-share__channel"
										href={href}
										target="_blank"
										rel="noopener noreferrer"
									>
										<span className={iconClass}>{item.icon}</span>
										<span className="social-share__label">{item.label}</span>
									</a>
								);
							}
							const isCopiedChannel = channelKey === "copy" && copied;
							return (
								<button
									key={channelKey}
									data-track-id={`web.social-share.${channelKey}`}
									data-share-channel={channelKey}
									type="button"
									className={`social-share__channel ${isCopiedChannel ? "is-copied" : ""}`.trim()}
									onClick={item.onClick}
								>
									<span className={iconClass}>{item.icon}</span>
									<span className="social-share__label">{item.label}</span>
								</button>
							);
						})}
					</div>

					{shareFeedback && (
						<p className="social-share__feedback" role="status">
							{shareFeedback}
						</p>
					)}

					<div className="social-share__url-row">
						<input
							data-testid={urlInputTestId}
							readOnly
							aria-label={t("discover.share")}
							value={safeUrl}
							onFocus={(e) => e.currentTarget.select()}
						/>
						<button
							data-track-id="web.social-share.copy-inline"
							type="button"
							className="social-share__url-copy"
							aria-label={t("socialShare.copy")}
							onClick={handleCopy}
						>
							<ShellIcon name={copied ? "check" : "copy"} size={15} />
							<span>
								{copied
									? t("socialShare.copied")
									: t("socialShare.copy")}
							</span>
						</button>
					</div>
				</section>
			)}
		</div>
	);
}
