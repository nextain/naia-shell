// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SETTINGS_TAB_PATH = resolve(__dirname, "../SettingsTab.tsx");

describe("SettingsTab web polish guards (Items 1 & 2)", () => {
	it("enables Voice Reference gating in Web mode instead of hardcoding false", () => {
		const src = readFileSync(SETTINGS_TAB_PATH, "utf8");
		expect(src).not.toMatch(/const\s+webRefAudio\s*=\s*false\s*;/);
		expect(src).toMatch(/const\s+webRefAudio\s*=\s*(?:isWebMode|usesWebAgentCore)\(\)/);
	});

	it("spans memory-transfer-export full width to eliminate vertical blank gap", () => {
		const src = readFileSync(SETTINGS_TAB_PATH, "utf8");
		const idx = src.indexOf('data-testid="memory-transfer-export"');
		expect(idx).toBeGreaterThan(-1);
		const containingField = src.lastIndexOf('<div className="settings-field"', idx);
		expect(containingField).toBeGreaterThan(-1);
		expect(src.slice(containingField, src.indexOf(">", containingField))).toContain(
			'gridColumn: "1 / -1"',
		);
	});

	it("renders web coupon input and submit button in SettingsTab profile/credits area", () => {
		const src = readFileSync(SETTINGS_TAB_PATH, "utf8");
		expect(src).toContain('data-testid="web-coupon-input"');
		expect(src).toContain('data-testid="web-coupon-submit"');
	});
});
