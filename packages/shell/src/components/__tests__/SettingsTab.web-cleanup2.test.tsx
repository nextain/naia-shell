// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openerMocks = vi.hoisted(() => ({
	openUrl: vi.fn().mockResolvedValue(undefined),
	openPath: vi.fn().mockResolvedValue(undefined),
}));

const appApiMocks = vi.hoisted(() => ({
	getVersion: vi.fn().mockResolvedValue("0.2.5-dev (37feeacc)"),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async (cmd: string) => {
		if (cmd === "naia_builtin_updater_allowed") return true;
		if (cmd === "get_distribution_channel") return "standard";
		if (cmd === "get_adk_path") return "";
		return undefined;
	}),
	convertFileSrc: vi.fn((p: string) => p),
}));
vi.mock("@tauri-apps/api/app", () => appApiMocks);
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("@tauri-apps/plugin-opener", () => openerMocks);
vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn().mockResolvedValue({
		get: vi.fn().mockResolvedValue(null),
		set: vi.fn().mockResolvedValue(undefined),
		delete: vi.fn().mockResolvedValue(undefined),
	}),
}));

import { resetDistributionChannelForTests } from "../../lib/distribution";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { ProactiveSpeechSettingsSection } from "../ProactiveSpeechSettingsSection";
import { AboutSection, SettingsTab } from "../SettingsTab";

const SHELL_SRC = resolve(__dirname, "../..");

describe("CEO web settings cleanup2 regression tests (Items 1-5)", () => {
	beforeEach(async () => {
		localStorage.clear();
		resetDistributionChannelForTests();
		setWebAssetsModeForTests(false);
		openerMocks.openUrl.mockClear();
		appApiMocks.getVersion.mockResolvedValue("0.2.5-dev (37feeacc)");
		await setLocale("ko");
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(false);
		vi.restoreAllMocks();
	});

	it("Item 1: hides '업데이트 확인' button in Web mode while keeping version label", async () => {
		setWebAssetsModeForTests(true);
		render(<SettingsTab />);

		const generalTab = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="general"]',
		);
		expect(generalTab).not.toBeNull();
		fireEvent.click(generalTab!);
		fireEvent.click(screen.getByRole("button", { name: /정보/ }));

		await waitFor(() => {
			expect(screen.getByText(/0\.2\.5-dev \(37feeacc\)/)).toBeDefined();
		});
		expect(screen.queryByRole("button", { name: "업데이트 확인" })).toBeNull();
	});

	it("Item 1 (desktop): still renders '업데이트 확인' button outside Web mode", async () => {
		setWebAssetsModeForTests(false);
		render(<SettingsTab />);

		const generalTab = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="general"]',
		);
		expect(generalTab).not.toBeNull();
		fireEvent.click(generalTab!);

		await waitFor(() => {
			expect(
				screen.getByRole("button", { name: "업데이트 확인" }),
			).toBeDefined();
		});
	});

	it("Item 2: hides '전시 지식 범위' in Web mode and shows it in desktop mode", async () => {
		setWebAssetsModeForTests(true);
		const webRender = render(
			<ProactiveSpeechSettingsSection
				mode="exhibition"
				value={{
					profile: "disabled",
					timezone: "Asia/Seoul",
					weatherConsented: false,
				}}
				onSave={() => true}
			/>,
		);
		expect(screen.queryByTestId("proactive-knowledge-scope")).toBeNull();
		expect(screen.queryByText("전시 지식 범위")).toBeNull();
		webRender.unmount();

		setWebAssetsModeForTests(false);
		render(
			<ProactiveSpeechSettingsSection
				mode="exhibition"
				value={{
					profile: "disabled",
					timezone: "Asia/Seoul",
					weatherConsented: false,
				}}
				onSave={() => true}
			/>,
		);
		expect(screen.getByTestId("proactive-knowledge-scope")).toBeDefined();
		expect(screen.getByText("전시 지식 범위")).toBeDefined();
	});

	it("Item 3: removes duplicate '카메라 위치 초기화' from General settings", () => {
		setWebAssetsModeForTests(false);
		render(<SettingsTab />);

		const generalTab = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="general"]',
		);
		expect(generalTab).not.toBeNull();
		fireEvent.click(generalTab!);

		expect(screen.queryByText("카메라 위치 초기화")).toBeNull();
		expect(
			screen.queryByRole("button", { name: "기본값으로 (앱 재시작)" }),
		).toBeNull();
	});

	it("Item 4: wires shell light/dark theme tokens to AX Dashboard, Explorer, and App Store", () => {
		const globalCss = readFileSync(
			resolve(SHELL_SRC, "styles/global.css"),
			"utf8",
		);
		const axCss = readFileSync(
			resolve(SHELL_SRC, "apps/ax-dashboard/ax-dashboard.css"),
			"utf8",
		);
		const webModeCss = readFileSync(
			resolve(SHELL_SRC, "styles/web-mode.css"),
			"utf8",
		);
		const charcardCss = readFileSync(
			resolve(SHELL_SRC, "apps/charcard/charcard.css"),
			"utf8",
		);

		// global.css must expose the app theme tokens (--bg-primary, --bg-secondary, --bg-tertiary, --border, --accent-color, --accent-subtle, --active-bg)
		expect(globalCss).toContain("--bg-primary: var(--bg-base)");
		expect(globalCss).toContain("--bg-secondary: var(--bg-surface)");
		expect(globalCss).toContain("--bg-tertiary: var(--bg-surface-2)");
		expect(globalCss).toContain("--border: var(--border-color)");
		expect(globalCss).toContain("--accent-color: var(--accent)");
		expect(globalCss).toContain("--accent-subtle: var(--accent-bg)");
		expect(globalCss).toContain("--active-bg: var(--accent-bg)");

		// charcard.css must NOT hijack :root with hardcoded dark --bg-primary
		expect(charcardCss).not.toMatch(/:root\s*\{[^}]*--bg-primary:\s*#11151d/);

		// ax-dashboard.css must apply light-theme tokens to shell light themes (espresso/latte/sakura/cloud), not only data-theme="light"
		expect(axCss).toContain('[data-theme="espresso"] .ax-dashboard');
		expect(axCss).toContain('[data-theme="latte"] .ax-dashboard');
		expect(axCss).toContain('[data-theme="sakura"] .ax-dashboard');
		expect(axCss).toContain('[data-theme="cloud"] .ax-dashboard');
		expect(axCss).toContain("--ax-surface-card: var(--surface");

		// Explorer (WebWorkspace Vivari panel) must bind shell theme variables rather than hardcoded dark hex
		expect(webModeCss).not.toMatch(
			/\.web-vivari-panel\s*\{[^}]*background:\s*#0b1120\s*;/,
		);
		expect(webModeCss).not.toMatch(
			/\.web-vivari-panel__header\s*\{[^}]*background:\s*#111827\s*;/,
		);

		// App Store / Add App dialog (.app-bar-url-dialog) must bind shell theme variables rather than hardcoded dark rgba
		expect(globalCss).not.toMatch(
			/\.app-bar-url-dialog\s*\{[^}]*background:\s*rgba\(15,\s*22,\s*38,\s*0\.97\)/,
		);
	});

	it("Item 5: About/Info lists naia-shell, naia-memory, naia-agent repos and opens external links in a new tab in Web mode", async () => {
		setWebAssetsModeForTests(true);
		const windowOpenSpy = vi
			.spyOn(window, "open")
			.mockImplementation(() => null);

		const { container } = render(<AboutSection />);

		const expectedRepos = [
			{ name: "naia-shell", href: "https://github.com/nextain/naia-shell" },
			{ name: "naia-memory", href: "https://github.com/nextain/naia-memory" },
			{ name: "naia-agent", href: "https://github.com/nextain/naia-agent" },
		];

		for (const repo of expectedRepos) {
			const link = container.querySelector<HTMLAnchorElement>(
				`a[href="${repo.href}"]`,
			);
			expect(link, `missing link for ${repo.name}`).not.toBeNull();
			expect(link?.getAttribute("target")).toBe("_blank");
			expect(link?.getAttribute("rel")).toContain("noopener");
			expect(link?.getAttribute("rel")).toContain("noreferrer");

			fireEvent.click(link!);
			expect(windowOpenSpy).toHaveBeenCalledWith(
				repo.href,
				"_blank",
				"noopener,noreferrer",
			);
		}

		// Discord link also opens in new tab in Web mode without calling Tauri openUrl
		const discordLink = container.querySelector<HTMLAnchorElement>(
			'a[href="https://discord.com/invite/FGYJN7auty"]',
		);
		expect(discordLink).not.toBeNull();
		fireEvent.click(discordLink!);
		expect(windowOpenSpy).toHaveBeenCalledWith(
			"https://discord.com/invite/FGYJN7auty",
			"_blank",
			"noopener,noreferrer",
		);
		expect(openerMocks.openUrl).not.toHaveBeenCalled();
	});
});
