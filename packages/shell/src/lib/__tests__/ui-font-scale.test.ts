// @vitest-environment jsdom
/**
 * UC-UI-FONT-SCALE-20261105 / FR-UI-FONT-SCALE.1~2 — 앱 전체 글자 크기.
 *
 * Run:
 *   pnpm exec vitest run src/lib/__tests__/ui-font-scale.test.ts
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_UI_FONT_SCALE,
	UI_FONT_SCALES,
	UI_FONT_SCALE_EVENT,
	UI_FONT_SCALE_IDS,
	applyUiFontScale,
	normalizeUiFontScale,
	scaledFontRem,
	scaledFontSize,
	terminalFontSize,
	uiFontScaleFactor,
} from "../ui-font-scale";

afterEach(() => {
	document.documentElement.style.removeProperty("--ui-font-scale");
	delete document.documentElement.dataset.uiFontScale;
});

describe("ui font scale values", () => {
	it("defaults to normal (1.0) and offers four ordered choices", () => {
		expect(DEFAULT_UI_FONT_SCALE).toBe("normal");
		expect(UI_FONT_SCALE_IDS).toEqual(["small", "normal", "large", "xlarge"]);
		expect(UI_FONT_SCALES).toEqual({
			small: 0.9,
			normal: 1,
			large: 1.25,
			xlarge: 1.5,
		});
	});

	it("normalizes missing or unknown persisted values to normal", () => {
		expect(normalizeUiFontScale(undefined)).toBe("normal");
		expect(normalizeUiFontScale(null)).toBe("normal");
		expect(normalizeUiFontScale("huge")).toBe("normal");
		expect(normalizeUiFontScale(1.5)).toBe("normal");
		expect(normalizeUiFontScale("toString")).toBe("normal");
		expect(normalizeUiFontScale("xlarge")).toBe("xlarge");
		expect(uiFontScaleFactor("large")).toBe(1.25);
		expect(uiFontScaleFactor("bogus")).toBe(1);
	});

	it("builds inline font sizes from the same CSS variable", () => {
		expect(scaledFontSize(13)).toBe("calc(13px * var(--ui-font-scale, 1))");
		expect(scaledFontSize(13.5)).toBe(
			"calc(13.5px * var(--ui-font-scale, 1))",
		);
	});

	it("builds inline rem font sizes from the same CSS variable", () => {
		expect(scaledFontRem(0.9)).toBe("calc(0.9rem * var(--ui-font-scale, 1))");
	});

	it("converts canvas font sizes to numbers from the applied scale", () => {
		const root = document.createElement("div");
		expect(terminalFontSize(13, root)).toBe(13);
		applyUiFontScale("large", root);
		expect(terminalFontSize(13, root)).toBe(16);
		applyUiFontScale("xlarge", root);
		expect(terminalFontSize(12, root)).toBe(18);
	});
});

describe("applyUiFontScale", () => {
	it("sets the root CSS variable and data attribute", () => {
		expect(applyUiFontScale("xlarge")).toBe("xlarge");
		const root = document.documentElement;
		expect(root.style.getPropertyValue("--ui-font-scale")).toBe("1.5");
		expect(root.dataset.uiFontScale).toBe("xlarge");

		applyUiFontScale("small");
		expect(root.style.getPropertyValue("--ui-font-scale")).toBe("0.9");
		expect(root.dataset.uiFontScale).toBe("small");
	});

	it("falls back to normal for an unknown stored value", () => {
		expect(applyUiFontScale("giant")).toBe("normal");
		expect(
			document.documentElement.style.getPropertyValue("--ui-font-scale"),
		).toBe("1");
	});

	it("notifies px-positioned popovers only when the scale actually changes", () => {
		const listener = vi.fn();
		window.addEventListener(UI_FONT_SCALE_EVENT, listener);
		try {
			applyUiFontScale("large");
			applyUiFontScale("large");
			applyUiFontScale("normal");
			expect(listener).toHaveBeenCalledTimes(2);
			expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({
				id: "large",
				factor: 1.25,
			});
		} finally {
			window.removeEventListener(UI_FONT_SCALE_EVENT, listener);
		}
	});

	it("can target a detached root (no global side effects)", () => {
		const root = document.createElement("div");
		applyUiFontScale("large", root);
		expect(root.style.getPropertyValue("--ui-font-scale")).toBe("1.25");
		expect(
			document.documentElement.style.getPropertyValue("--ui-font-scale"),
		).toBe("");
	});
});

/**
 * 글자 배율은 스타일시트의 font-size 가 변수를 곱할 때만 닿는다. 새 규칙이
 * 맨 px/rem 을 쓰면 그 글자만 배율을 무시한다 — 여기서 막는다. em·% 는
 * 부모를 따라 한 번만 커지므로 허용한다.
 */
describe("stylesheet font-size contract (FR-UI-FONT-SCALE.2)", () => {
	// Lead-owned stylesheets (SettingsRedesign1219.css, AvatarCompanionControls.css)
	// are deliberately NOT listed here — the screen-design worktree scales those.
	const stylesheets = [
		"src/styles/global.css",
		"src/styles/web-controls.css",
		"src/styles/hosted-tarot.css",
		"src/styles/web-mode.css",
		"src/apps/projects/projects.css",
		"src/apps/slides/slides.css",
		"src/apps/charcard/charcard.css",
		"src/apps/cloud-drive-sync/cloud-drive-sync.css",
		"src/apps/ax-dashboard/ax-dashboard.css",
		"src/components/KioskDemoGate.css",
	];

	it.each(stylesheets)("%s scales every px/rem font-size", (path) => {
		const css = readFileSync(resolve(__dirname, "../../..", path), "utf-8");
		const declarations = [...css.matchAll(/font-size\s*:\s*([^;}]+)/g)].map(
			(m) => m[1].trim(),
		);
		expect(declarations.length).toBeGreaterThan(0);
		const unscaled = declarations.filter(
			(value) =>
				/\d(px|rem)\b/.test(value) && !value.includes("var(--ui-font-scale"),
		);
		expect(unscaled).toEqual([]);
	});

	it("shares the minimum hit area and scales each touch type token once", () => {
		const css = readFileSync(resolve(__dirname, "../../styles/touch-targets.css"), "utf8");
		expect(css).toMatch(/--ui-hit:\s*44px;/);
		for (const token of ["body", "control", "tab"]) {
			const value = css.split("--ui-" + token + "-type:")[1]?.split(";")[0];
			expect(value).toBeTruthy();
			expect(value.match(/var\(--ui-font-scale/g)).toHaveLength(1);
		}
	});

	it("defines the default scale on :root", () => {
		const css = readFileSync(
			resolve(__dirname, "../../..", "src/styles/global.css"),
			"utf-8",
		);
		expect(css).toMatch(/:root\s*\{\s*--ui-font-scale:\s*1;/);
	});

	/**
	 * 같은 선언에 변수를 두 번 곱하면 아주 크게(large) 에서 글자가 겹쳐진다.
	 * em/% 자식은 부모를 따라 한 번만 커지므로 변수와 함께 쓰면 안 된다 —
	 * 그런 덧곱 선언이 있으면 여기서 붉어진다.
	 */
	it.each(stylesheets)("%s never multiplies the variable twice", (path) => {
		const css = readFileSync(resolve(__dirname, "../../..", path), "utf-8");
		const declarations = [...css.matchAll(/font-size\s*:\s*([^;}]+)/g)].map(
			(m) => m[1].trim(),
		);
		const doubled = declarations.filter(
			(value) => value.split("var(--ui-font-scale").length - 1 > 1,
		);
		expect(doubled).toEqual([]);
	});

	/**
	 * 병합 해소 때 닫는 중괄호가 빠지면 프로덕션 웹 빌드(vite/postcss)가
	 * "Unclosed block" 으로 깨진다. 균형 계산으로 막는다.
	 */
	it.each(stylesheets)("%s has balanced braces (build:web gate)", (path) => {
		const css = readFileSync(resolve(__dirname, "../../..", path), "utf-8");
		const stripped = css
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "");
		let depth = 0;
		let min = 0;
		for (const ch of stripped) {
			if (ch === "{") depth += 1;
			else if (ch === "}") depth -= 1;
			if (depth < min) min = depth;
		}
		expect(`${path} min-depth ${min} end-depth ${depth}`).toBe(
			`${path} min-depth 0 end-depth 0`,
		);
	});
});

/**
 * 인라인 스타일의 절대 글자 크기(px/rem 숫자, 문자열 px/rem)는 배율 변수를
 * 타야 한다. em/%/inherit/calc(var)/scaledFontSize/scaledFontRem 은
 * 부모를 따라 한 번만 커지거나 이미 변수와 함께 움직이므로 허용한다.
 * 리드 담당 파일(SettingsTab.tsx, BgmPlayer.tsx, AvatarCompanionControls.*,
 * ChatHeaderOverflow.tsx, ThemePreviewArtwork.tsx, SettingsRedesign1219.css)은
 * 화면개편 worktree 몫이라 검사에서 뺀다.
 */
describe("inline fontSize contract (FR-UI-FONT-SCALE.2)", () => {
	const OWNED_TS = resolve(__dirname, "../../..", "src");
	const SKIP_BASENAMES = new Set([
		"SettingsTab.tsx",
		"BgmPlayer.tsx",
		"AvatarCompanionControls.tsx",
		"ChatHeaderOverflow.tsx",
		"ThemePreviewArtwork.tsx",
	]);
	const ABSOLUTE = /fontSize\s*:\s*(?:"\d+(?:\.\d+)?(?:px|rem)"|\d+(?:\.\d+)?(?![\w.(]))/;

	function collectTsx(dir: string, out: string[]): void {
		for (const entry of readdirSync(dir)) {
			const full = join(dir, entry);
			if (statSync(full).isDirectory()) {
				if (entry === "__tests__") continue;
				collectTsx(full, out);
			} else if (entry.endsWith(".tsx") && !SKIP_BASENAMES.has(entry)) {
				out.push(full);
			}
		}
	}

	it("no absolute inline fontSize outside helpers", () => {
		const files: string[] = [];
		collectTsx(OWNED_TS, files);
		expect(files.length).toBeGreaterThan(0);
		const violations: string[] = [];
		for (const file of files) {
			const lines = readFileSync(file, "utf-8").split("\n");
			lines.forEach((line, index) => {
				if (ABSOLUTE.test(line)) violations.push(`${file}:${index + 1}`);
			});
		}
		expect(violations).toEqual([]);
	});
});
