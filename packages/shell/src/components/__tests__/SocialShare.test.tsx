// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import { parseSafeHttpsUrl, SocialShare } from "../SocialShare";

function clearNavigatorShare() {
	Object.defineProperty(navigator, "share", {
		configurable: true,
		value: undefined,
	});
}

beforeEach(async () => {
	await setLocale("ko");
	clearNavigatorShare();
	delete (window as Window & { Kakao?: unknown }).Kakao;
});

afterEach(async () => {
	cleanup();
	clearNavigatorShare();
	delete (window as Window & { Kakao?: unknown }).Kakao;
	await setLocale("ko");
	vi.restoreAllMocks();
});

describe("SocialShare", () => {
	it("rejects non-HTTPS and javascript URLs", () => {
		expect(parseSafeHttpsUrl("javascript:alert(1)")).toBeNull();
		expect(parseSafeHttpsUrl("http://www.naia.land/ko/apps/x")).toBeNull();
		expect(parseSafeHttpsUrl("not-a-url")).toBeNull();
		expect(parseSafeHttpsUrl("https://www.naia.land/ko/apps/x")).toBe(
			"https://www.naia.land/ko/apps/x",
		);

		const { container } = render(
			<SocialShare url="javascript:alert(1)" title="Bad" />,
		);
		expect(container.firstChild).toBeNull();
	});

	it("renders Korean-standard channels without LinkedIn or Email, safe external intents, copy action, and Escape close", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		const nativeShare = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		Object.defineProperty(navigator, "share", {
			configurable: true,
			value: nativeShare,
		});
		const onCopy = vi.fn();

		render(
			<SocialShare
				url="https://www.naia.land/ko/naia-studio?item=theme:thm_1&view=page"
				title="별빛 테마"
				description="은하수 배경과 목소리가 담긴 테마"
				thumbnail="/assets/starlight.webp"
				categoryLabel="테마"
				onCopy={onCopy}
			/>,
		);

		const trigger = screen.getByTestId("discover-share");
		expect(trigger).toHaveTextContent("공유");
		expect(trigger.className).toContain("discover-secondary-btn");
		expect(screen.queryByTestId("social-share-panel")).toBeNull();

		fireEvent.click(trigger);

		const panel = screen.getByTestId("social-share-panel");
		expect(panel).toHaveTextContent("테마");
		expect(panel).toHaveTextContent("별빛 테마");
		expect(panel).toHaveTextContent("은하수 배경과 목소리가 담긴 테마");

		// LinkedIn and Email must not be rendered
		expect(
			panel.querySelector('a[href*="linkedin.com"]'),
		).toBeNull();
		expect(panel.querySelector('a[href^="mailto:"]')).toBeNull();
		expect(panel).not.toHaveTextContent("LinkedIn");
		expect(panel).not.toHaveTextContent("이메일");

		// Channel order in Korean locale
		const channelKeys = Array.from(
			panel.querySelectorAll("[data-share-channel]"),
		).map((el) => el.getAttribute("data-share-channel"));
		expect(channelKeys).toEqual([
			"kakao",
			"x",
			"threads",
			"naver",
			"facebook",
			"copy",
			"native",
		]);

		const xLink = panel.querySelector('a[href^="https://x.com/intent/tweet"]');
		const threadsLink = panel.querySelector(
			'a[href^="https://www.threads.net/intent/post"]',
		);
		const naverLink = panel.querySelector(
			'a[href^="https://share.naver.com/web/shareView"]',
		);
		const fbLink = panel.querySelector(
			'a[href^="https://www.facebook.com/sharer/sharer.php"]',
		);
		for (const anchor of [xLink, threadsLink, naverLink, fbLink]) {
			expect(anchor).not.toBeNull();
			expect(anchor?.getAttribute("target")).toBe("_blank");
			expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer");
		}

		const urlInput = screen.getByTestId(
			"discover-public-link",
		) as HTMLInputElement;
		expect(urlInput.readOnly).toBe(true);
		expect(urlInput.value).toBe(
			"https://www.naia.land/ko/naia-studio?item=theme:thm_1&view=page",
		);

		fireEvent.click(screen.getByRole("button", { name: "더보기" }));
		expect(nativeShare).toHaveBeenCalledWith({
			title: "별빛 테마",
			text: "은하수 배경과 목소리가 담긴 테마",
			url: "https://www.naia.land/ko/naia-studio?item=theme:thm_1&view=page",
		});

		const copyBtn = panel.querySelector(
			'[data-share-channel="copy"]',
		) as HTMLButtonElement;
		fireEvent.click(copyBtn);
		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith(
				"https://www.naia.land/ko/naia-studio?item=theme:thm_1&view=page",
			);
			expect(onCopy).toHaveBeenCalled();
			expect(copyBtn).toHaveTextContent("복사됨");
		});

		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("social-share-panel")).toBeNull();
	});

	it("uses Kakao.Share.sendDefault when window.Kakao is available", () => {
		const sendDefault = vi.fn();
		(window as Window & { Kakao?: unknown }).Kakao = {
			Share: { sendDefault },
		};

		render(
			<SocialShare
				url="https://www.naia.land/ko/apps/app_1"
				title="메모장"
				description="빠른 메모 앱"
				thumbnail="https://www.naia.land/assets/memo.webp"
			/>,
		);

		fireEvent.click(screen.getByTestId("discover-share"));
		const kakaoBtn = screen
			.getByTestId("social-share-panel")
			.querySelector('[data-share-channel="kakao"]') as HTMLButtonElement;
		fireEvent.click(kakaoBtn);

		expect(sendDefault).toHaveBeenCalledWith({
			objectType: "feed",
			content: {
				title: "메모장",
				description: "빠른 메모 앱",
				imageUrl: "https://www.naia.land/assets/memo.webp",
				link: {
					mobileWebUrl: "https://www.naia.land/ko/apps/app_1",
					webUrl: "https://www.naia.land/ko/apps/app_1",
				},
			},
		});
	});

	it("falls back to clipboard copy with inline feedback for KakaoTalk when SDK and Web Share are unavailable", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		const onCopy = vi.fn();

		render(
			<SocialShare
				url="https://www.naia.land/ko/apps/app_1"
				title="메모장"
				onCopy={onCopy}
			/>,
		);

		fireEvent.click(screen.getByTestId("discover-share"));
		const kakaoBtn = screen
			.getByTestId("social-share-panel")
			.querySelector('[data-share-channel="kakao"]') as HTMLButtonElement;
		fireEvent.click(kakaoBtn);

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith(
				"메모장\nhttps://www.naia.land/ko/apps/app_1",
			);
			expect(onCopy).toHaveBeenCalledWith(
				"https://www.naia.land/ko/apps/app_1",
			);
			expect(screen.getByRole("status")).toHaveTextContent(
				"카카오톡에 붙여넣기할 링크를 복사했어요.",
			);
		});
	});

	it("renders English channels with LINE and without Kakao, Naver, LinkedIn, or Email", async () => {
		await setLocale("en");
		render(
			<SocialShare
				url="https://www.naia.land/en/apps/app_1"
				title="Notes"
				categoryLabel="App"
			/>,
		);
		const trigger = screen.getByTestId("discover-share");
		expect(trigger).toHaveTextContent("Share");
		fireEvent.click(trigger);

		const panel = screen.getByTestId("social-share-panel");
		const channelKeys = Array.from(
			panel.querySelectorAll("[data-share-channel]"),
		).map((el) => el.getAttribute("data-share-channel"));
		expect(channelKeys).toEqual(["x", "threads", "facebook", "line", "copy"]);
		expect(panel).toHaveTextContent("Copy link");
		expect(panel.querySelector('a[href*="linkedin.com"]')).toBeNull();
		expect(panel.querySelector('a[href^="mailto:"]')).toBeNull();
	});

	it("renders Japanese channels (LINE, X, Threads, Hatena, Facebook, Copy) with native labels and safe URLs", async () => {
		await setLocale("ja");
		const shareUrl = "https://www.naia.land/ja/apps/app_1";
		const title = "メモ帳";

		render(
			<SocialShare
				url={shareUrl}
				title={title}
				categoryLabel="アプリ"
			/>,
		);

		fireEvent.click(screen.getByTestId("discover-share"));
		const panel = screen.getByTestId("social-share-panel");

		const channelKeys = Array.from(
			panel.querySelectorAll("[data-share-channel]"),
		).map((el) => el.getAttribute("data-share-channel"));
		expect(channelKeys).toEqual([
			"line",
			"x",
			"threads",
			"hatena",
			"facebook",
			"copy",
		]);

		const lineLink = panel.querySelector(
			'[data-share-channel="line"]',
		) as HTMLAnchorElement;
		const hatenaLink = panel.querySelector(
			'[data-share-channel="hatena"]',
		) as HTMLAnchorElement;

		expect(lineLink.href).toBe(
			`https://social-plugins.line.me/lineit/share?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(title)}`,
		);
		expect(hatenaLink.href).toBe(
			`https://b.hatena.ne.jp/entry/panel/?url=${encodeURIComponent(shareUrl)}&btitle=${encodeURIComponent(title)}`,
		);
		expect(lineLink.getAttribute("target")).toBe("_blank");
		expect(lineLink.getAttribute("rel")).toBe("noopener noreferrer");
		expect(hatenaLink.getAttribute("target")).toBe("_blank");
		expect(hatenaLink.getAttribute("rel")).toBe("noopener noreferrer");

		expect(panel).toHaveTextContent("LINE");
		expect(panel).toHaveTextContent("はてな");
		expect(panel).toHaveTextContent("リンクをコピー");
		expect(panel.querySelector('a[href*="linkedin.com"]')).toBeNull();
		expect(panel.querySelector('a[href^="mailto:"]')).toBeNull();
	});

	it("renders Chinese channels (WeChat, Weibo, Xiaohongshu, QQ, X, Copy) with exact URLs and clipboard feedback", async () => {
		await setLocale("zh");
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		const onCopy = vi.fn();
		const shareUrl = "https://www.naia.land/zh/apps/app_1";
		const title = "记事本";
		const description = "轻量笔记应用";

		render(
			<SocialShare
				url={shareUrl}
				title={title}
				description={description}
				categoryLabel="应用"
				onCopy={onCopy}
			/>,
		);

		fireEvent.click(screen.getByTestId("discover-share"));
		const panel = screen.getByTestId("social-share-panel");

		const channelKeys = Array.from(
			panel.querySelectorAll("[data-share-channel]"),
		).map((el) => el.getAttribute("data-share-channel"));
		expect(channelKeys).toEqual([
			"wechat",
			"weibo",
			"xiaohongshu",
			"qq",
			"x",
			"copy",
		]);

		const weiboLink = panel.querySelector(
			'[data-share-channel="weibo"]',
		) as HTMLAnchorElement;
		const qqLink = panel.querySelector(
			'[data-share-channel="qq"]',
		) as HTMLAnchorElement;

		expect(weiboLink.href).toBe(
			`https://service.weibo.com/share/share.php?url=${encodeURIComponent(shareUrl)}&title=${encodeURIComponent(title)}`,
		);
		expect(qqLink.href).toBe(
			`https://connect.qq.com/widget/shareqq/index.html?url=${encodeURIComponent(shareUrl)}&title=${encodeURIComponent(title)}&summary=${encodeURIComponent(description)}`,
		);

		expect(panel).toHaveTextContent("微信");
		expect(panel).toHaveTextContent("微博");
		expect(panel).toHaveTextContent("小红书");
		expect(panel).toHaveTextContent("QQ");
		expect(panel).toHaveTextContent("复制链接");
		expect(panel.querySelector('a[href*="linkedin.com"]')).toBeNull();
		expect(panel.querySelector('a[href^="mailto:"]')).toBeNull();

		const wechatBtn = panel.querySelector(
			'[data-share-channel="wechat"]',
		) as HTMLButtonElement;
		fireEvent.click(wechatBtn);
		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith(`${title}\n${shareUrl}`);
			expect(onCopy).toHaveBeenCalledWith(shareUrl);
			expect(screen.getByRole("status")).toHaveTextContent(
				"已复制链接，请在微信中粘贴分享。",
			);
		});

		const xhsBtn = panel.querySelector(
			'[data-share-channel="xiaohongshu"]',
		) as HTMLButtonElement;
		fireEvent.click(xhsBtn);
		await waitFor(() => {
			expect(writeText).toHaveBeenCalledTimes(2);
			expect(screen.getByRole("status")).toHaveTextContent(
				"已复制链接，请在小红书中粘贴分享。",
			);
		});
	});
});
