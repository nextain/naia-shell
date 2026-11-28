// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../../lib/i18n";
import { WebChatEngineSelect } from "../WebChatEngineSelect";

const LOCALES = ["ko", "en", "ja", "zh", "fr", "de", "ru", "es", "ar", "hi", "bn", "pt", "id", "vi"] as const;
const KEYS = [
	"webChatEngine.label",
	"webChatEngine.direct",
	"webChatEngine.vivariCodex",
	"webChatEngine.unavailable",
] as const;

afterEach(async () => {
	cleanup();
	localStorage.clear();
	await setLocale("en");
});

describe("WebChatEngineSelect i18n", () => {
	it("resolves every selector key in all 14 locales", async () => {
		for (const locale of LOCALES) {
			await setLocale(locale);
			for (const key of KEYS) {
				expect(t(key), `${locale}:${key}`).not.toBe(key);
			}
		}
	});

	it("renders Korean labels and the Korean unavailable notice from the table", async () => {
		await setLocale("ko");
		render(
			<WebChatEngineSelect
				syncEngine={() => {}}
				readEngine={() => "direct"}
				selectEngine={async () => "unavailable"}
			/>,
		);
		expect(screen.getByTestId("web-chat-engine-select").getAttribute("aria-label")).toBe(
			t("webChatEngine.label"),
		);
		expect(screen.getByText(t("webChatEngine.direct"))).not.toBeNull();
		expect(t("webChatEngine.unavailable")).toContain("직접 대화");
	});

	it("component source has no hard-coded chat engine copy", () => {
		const source = readFileSync(
			join(process.cwd(), "src/components/WebChatEngineSelect.tsx"),
			"utf8",
		);
		expect(source).not.toContain("Direct chat");
		expect(source).not.toContain("Chat engine");
		expect(source).not.toContain("switched back");
		expect(source).not.toContain('startsWith("ko")');
	});
});
