// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { shouldShowOnboardingInWebMode } from "../../lib/web-runtime/web-onboarding-guard";

const WEB_MODE_CSS_PATH = resolve(__dirname, "../../styles/web-mode.css");
const APP_TSX_PATH = resolve(__dirname, "../../App.tsx");

function readWebModeCss(): string {
	return readFileSync(WEB_MODE_CSS_PATH, "utf-8");
}

function readAppTsx(): string {
	return readFileSync(APP_TSX_PATH, "utf-8");
}

describe("MobileOnboardingTouchDeadlock — web-mode.css touch-deadlock guard", () => {
	it("excludes :not(:has(.right-content--onboarding)) on all 3 mobile/portrait .right-area { visibility: hidden; } rules", () => {
		const css = readWebModeCss();
		const ruleRegex =
			/([^\n{}]*\.app-layout[^\n{}]*\.right-area)\s*\{\s*visibility\s*:\s*hidden\s*;\s*\}/g;
		const matches = [...css.matchAll(ruleRegex)];

		expect(matches.length).toBe(3);

		const prefixes = [
			'[data-naia-mobile="true"]:not([data-layout-orientation="landscape"])',
			':root:not([data-layout-orientation="landscape"])',
			'[data-layout-orientation="portrait"]',
		];

		for (const prefix of prefixes) {
			const matched = matches.find((m) => m[1].includes(prefix));
			expect(
				matched,
				`Missing .right-area visibility:hidden rule for ${prefix}`,
			).toBeDefined();
			expect(
				matched?.[1],
				`Rule for ${prefix} must exclude :not(:has(.right-content--onboarding))`,
			).toContain(":not(:has(.right-content--onboarding))");
		}
	});

	it("includes .app-layout:has(.right-content--onboarding) in all 3 mobile/portrait pointer-events:auto z-index:20 blocks", () => {
		const css = readWebModeCss();
		const blockRegex =
			/([^{}]*\.app-layout\[data-web-hosted-app\][^{}]*)\{\s*pointer-events\s*:\s*auto\s*;\s*z-index\s*:\s*20\s*;\s*\}/g;
		const matches = [...css.matchAll(blockRegex)];

		expect(matches.length).toBe(3);

		const prefixes = [
			'[data-naia-mobile="true"]:not([data-layout-orientation="landscape"])',
			':root:not([data-layout-orientation="landscape"])',
			'[data-layout-orientation="portrait"]',
		];

		for (const prefix of prefixes) {
			const matched = matches.find((m) => m[1].includes(prefix));
			expect(
				matched,
				`Missing pointer-events:auto; z-index:20 block for ${prefix}`,
			).toBeDefined();
			expect(
				matched?.[1],
				`Block for ${prefix} must include .app-layout:has(.right-content--onboarding)`,
			).toContain(`${prefix} .app-layout:has(.right-content--onboarding)`);
		}
	});
});

describe("MobileOnboardingTouchDeadlock — shouldShowOnboardingInWebMode", () => {
	it("never traps web-mode users in onboarding when onboardingComplete is omitted or user is already authenticated, while preserving desktop behavior", () => {
		// Web mode: omitted/undefined onboardingComplete (e.g. web-adk 83-file template) -> false
		expect(shouldShowOnboardingInWebMode({}, true)).toBe(false);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: undefined }, true),
		).toBe(false);
		expect(shouldShowOnboardingInWebMode(null, true)).toBe(false);
		expect(shouldShowOnboardingInWebMode(undefined, true)).toBe(false);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: true }, true),
		).toBe(false);

		// Web mode: already authenticated -> always false even if onboardingComplete is false/undefined
		expect(shouldShowOnboardingInWebMode({}, true, true)).toBe(false);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: false }, true, true),
		).toBe(false);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: true }, true, true),
		).toBe(false);

		// Web mode: explicit false reset when not authenticated -> true
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: false }, true, false),
		).toBe(true);

		// Desktop mode: 100% unchanged (onboardingComplete !== true)
		expect(shouldShowOnboardingInWebMode({}, false)).toBe(true);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: undefined }, false),
		).toBe(true);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: false }, false),
		).toBe(true);
		expect(shouldShowOnboardingInWebMode(null, false)).toBe(true);
		expect(shouldShowOnboardingInWebMode(undefined, false)).toBe(true);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: true }, false),
		).toBe(false);
	});

	it("forces onboarding open in web mode when resetPending=true even for authenticated users, while preserving resetPending=false behavior", () => {
		// Authenticated web user after explicit Reset -> ALWAYS true regardless of cfg shape
		expect(shouldShowOnboardingInWebMode(null, true, true, true)).toBe(true);
		expect(shouldShowOnboardingInWebMode(undefined, true, true, true)).toBe(
			true,
		);
		expect(shouldShowOnboardingInWebMode({}, true, true, true)).toBe(true);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: false }, true, true, true),
		).toBe(true);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: true }, true, true, true),
		).toBe(true);

		// Explicit resetPending=false preserves anti-touch-deadlock behavior
		expect(shouldShowOnboardingInWebMode({}, true, true, false)).toBe(false);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: false }, true, true, false),
		).toBe(false);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: true }, true, true, false),
		).toBe(false);
		expect(
			shouldShowOnboardingInWebMode({ onboardingComplete: false }, true, false, false),
		).toBe(true);
	});

	it("wires shouldShowOnboardingInWebMode in App.tsx login/sync/hydration paths with hasWebResetPendingOnboarding()", () => {
		const appSource = readAppTsx();
		expect(appSource).toContain("shouldShowOnboardingInWebMode");
		expect(appSource).not.toContain(
			"setShowOnboarding(postLoginCfg.onboardingComplete !== true)",
		);
		expect(appSource).not.toContain(
			"setShowOnboarding(reconciled.onboardingComplete !== true)",
		);

		// Every call site of shouldShowOnboardingInWebMode(...) in App.tsx must pass hasWebResetPendingOnboarding()
		const callRegex = /shouldShowOnboardingInWebMode\(([\s\S]*?)\);/g;
		const calls = [...appSource.matchAll(callRegex)];
		expect(calls.length).toBeGreaterThanOrEqual(4);
		for (const match of calls) {
			expect(
				match[1],
				`shouldShowOnboardingInWebMode call must pass hasWebResetPendingOnboarding(): ${match[0]}`,
			).toContain("hasWebResetPendingOnboarding()");
		}
	});
});
