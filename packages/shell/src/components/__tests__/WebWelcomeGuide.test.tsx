// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import {
	WebWelcomeGuide,
	shouldShowWebWelcomeGuide,
} from "../WebWelcomeGuide";

describe("WebWelcomeGuide", () => {
	beforeEach(async () => {
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_WEB_BASE_URL", "https://www.naia.land");
		await setLocale("ko");
	});

	afterEach(async () => {
		cleanup();
		vi.unstubAllEnvs();
		await setLocale("ko");
	});

	it("renders welcome guide with login CTA and manual link, dispatches login prompt, and dismisses", async () => {
		const onDismiss = vi.fn();
		const events: unknown[] = [];
		const onPrompt = (e: Event) => events.push((e as CustomEvent).detail);
		window.addEventListener("naia-open-web-login-prompt", onPrompt);

		try {
			render(
				<WebWelcomeGuide
					webAuthenticated={false}
					onDismiss={onDismiss}
				/>,
			);

			expect(screen.getByTestId("web-welcome-guide")).toBeTruthy();
			const loginBtn = screen.getByTestId("web-welcome-guide-login");
			expect(loginBtn).toHaveTextContent("로그인하고 시작하기 (무료 200 Cr)");

			const manualLink = screen.getByTestId(
				"web-welcome-guide-manual",
			) as HTMLAnchorElement;
			expect(manualLink.getAttribute("href")).toBe(
				"https://www.naia.land/ko/manual/demo",
			);
			expect(manualLink.target).toBe("_blank");
			expect(manualLink.rel).toContain("noopener");

			fireEvent.click(loginBtn);
			expect(events).toEqual([{ reason: "cloud-llm" }]);

			fireEvent.click(screen.getByTestId("web-welcome-guide-close"));
			expect(onDismiss).toHaveBeenCalledTimes(1);
		} finally {
			window.removeEventListener("naia-open-web-login-prompt", onPrompt);
		}
	});

	it("leaves dismissal to the hosting help dialog when embedded", () => {
		render(<WebWelcomeGuide webAuthenticated={false} />);
		expect(screen.queryByTestId("web-welcome-guide-close")).toBeNull();
	});

	it("uses English copy and /en/manual/demo when locale is en, and hides login CTA when authenticated", async () => {
		await setLocale("en");
		render(
			<WebWelcomeGuide webAuthenticated={true} onDismiss={() => {}} />,
		);

		expect(screen.getByTestId("web-welcome-guide")).toBeTruthy();
		expect(screen.queryByTestId("web-welcome-guide-login")).toBeNull();
		const manualLink = screen.getByTestId(
			"web-welcome-guide-manual",
		) as HTMLAnchorElement;
		expect(manualLink.getAttribute("href")).toBe(
			"https://www.naia.land/en/manual/demo",
		);
	});

	it("renders shared PC plain-text storage warning and planned update notice in ko and en", async () => {
		const { unmount } = render(
			<WebWelcomeGuide webAuthenticated={false} onDismiss={() => {}} />,
		);
		const koNotice = screen.getByTestId("web-welcome-shared-pc-notice");
		expect(koNotice).toHaveTextContent(
			"공용 PC 안내: 작업 파일은 브라우저 로컬(OPFS)에 평문 저장됩니다.",
		);
		expect(koNotice).toHaveTextContent("[설정 > 초기화]");
		expect(koNotice).toHaveTextContent("계정별 공간 격리·암호화 업데이트 예정");
		unmount();

		await setLocale("en");
		render(<WebWelcomeGuide webAuthenticated={false} onDismiss={() => {}} />);
		const enNotice = screen.getByTestId("web-welcome-shared-pc-notice");
		expect(enNotice).toHaveTextContent(
			"Shared PC Notice: Workspace files are stored unencrypted in browser local storage (OPFS).",
		);
		expect(enNotice).toHaveTextContent("[Settings > Reset]");
		expect(enNotice).toHaveTextContent(
			"Per-account isolation & encryption update planned",
		);
	});

	it("evaluates AppMainContent visibility rules accurately", () => {
		const base = {
			webMode: true,
			kioskDemo: false,
			showSplash: false,
			showOnboarding: false,
			activeApp: null as string | null,
			welcomeGuideDismissed: false,
			isNarrowMobile: false,
			webAuthenticated: false,
			webWorkspacePhase: "needs-setup" as const,
		};

		expect(shouldShowWebWelcomeGuide(base)).toBe(true);
		expect(
			shouldShowWebWelcomeGuide({ ...base, activeApp: "workspace" }),
		).toBe(false);
		expect(
			shouldShowWebWelcomeGuide({ ...base, welcomeGuideDismissed: true }),
		).toBe(false);
		expect(
			shouldShowWebWelcomeGuide({ ...base, isNarrowMobile: true }),
		).toBe(false);
		expect(
			shouldShowWebWelcomeGuide({
				...base,
				webAuthenticated: true,
				webWorkspacePhase: "installing",
			}),
		).toBe(true);
		expect(
			shouldShowWebWelcomeGuide({
				...base,
				webAuthenticated: true,
				webWorkspacePhase: "ready",
			}),
		).toBe(false);
		expect(
			shouldShowWebWelcomeGuide({ ...base, kioskDemo: true }),
		).toBe(false);
	});
});
