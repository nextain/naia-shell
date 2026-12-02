// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async () => "standard"),
	convertFileSrc: vi.fn((p: string) => p),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

import { setLocale } from "../../lib/i18n";
import { AboutSection } from "../SettingsTab";

const LOCALES_DIR = resolve(__dirname, "../../lib/locales");
const GLOBAL_CSS_PATH = resolve(__dirname, "../../styles/global.css");
const LOCALE_FILES = [
	"ar.ts",
	"bn.ts",
	"de.ts",
	"en.ts",
	"es.ts",
	"fr.ts",
	"hi.ts",
	"id.ts",
	"ja.ts",
	"ko.ts",
	"pt.ts",
	"ru.ts",
	"vi.ts",
	"zh.ts",
];

describe("AboutSection UI & copy", () => {
	afterEach(() => {
		cleanup();
		setLocale("ko");
	});

	it("renders Naia (not Naia OS) in ko and en About copy", () => {
		for (const locale of ["ko", "en"] as const) {
			setLocale(locale);
			const { container, unmount } = render(<AboutSection />);
			const text = container.textContent ?? "";
			expect(text).toContain("Naia");
			expect(text).not.toContain("Naia OS");
			unmount();
		}
	});

	it("places the open-source license list at the very bottom of AboutSection", () => {
		const { container } = render(<AboutSection />);
		const body = container.querySelector(".settings-about__body");
		expect(body).not.toBeNull();
		const children = Array.from(body?.children ?? []);
		expect(children.length).toBeGreaterThan(1);
		const lastChild = children[children.length - 1];
		expect(lastChild.getAttribute("data-testid")).toBe(
			"settings-about-oss-credits",
		);
		const linksIdx = children.findIndex((el) =>
			el.classList.contains("settings-about__links"),
		);
		expect(linksIdx).toBeGreaterThan(-1);
		expect(linksIdx).toBeLessThan(children.length - 1);
	});

	it("credits OpenAI Codex (openai/codex) under Apache-2.0 immediately after Vivari", () => {
		const { getByTestId } = render(<AboutSection />);
		const ossCredits = getByTestId("settings-about-oss-credits");
		const items = Array.from(
			ossCredits.querySelectorAll(".settings-about__oss-list > li"),
		);
		const vivariIdx = items.findIndex((li) =>
			(li.textContent ?? "").includes("Vivari"),
		);
		expect(vivariIdx).toBeGreaterThanOrEqual(0);
		const codexItem = items[vivariIdx + 1];
		expect(codexItem).toBeDefined();
		expect(codexItem?.textContent).toContain("OpenAI Codex (openai/codex)");
		expect(codexItem?.textContent).toContain("Apache-2.0");
	});

	it("removes 'Naia OS' from about.desc1 and about.desc2 across all locales", () => {
		for (const file of LOCALE_FILES) {
			const content = readFileSync(resolve(LOCALES_DIR, file), "utf8");
			const desc1Match = content.match(/"about\.desc1":\s*"([^"]+)"/);
			const desc2Match = content.match(/"about\.desc2":\s*"([^"]+)"/);
			expect(desc1Match, `${file} should define about.desc1`).not.toBeNull();
			expect(desc2Match, `${file} should define about.desc2`).not.toBeNull();
			expect(desc1Match?.[1], `${file} about.desc1`).not.toContain("Naia OS");
			expect(desc1Match?.[1], `${file} about.desc1`).toContain("Naia");
			expect(desc2Match?.[1], `${file} about.desc2`).not.toContain("Naia OS");
		}
		const ko = readFileSync(resolve(LOCALES_DIR, "ko.ts"), "utf8");
		expect(ko).not.toContain("많은 기능이 구현 중이거나 안정화되어 있지 않아");
		const en = readFileSync(resolve(LOCALES_DIR, "en.ts"), "utf8");
		expect(en).not.toContain("many features are under development or not yet stable");
	});

	it("styles .settings-about__oss-list with proper bullet alignment and indentation", () => {
		const css = readFileSync(GLOBAL_CSS_PATH, "utf8");
		const listRule = css.match(/\.settings-about__oss-list\s*\{([^}]+)\}/);
		expect(listRule).not.toBeNull();
		const body = listRule?.[1] ?? "";
		expect(body).toMatch(/list-style(?:-type)?\s*:/);
		expect(body).toMatch(/padding-left\s*:/);
	});
});
