// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CharCardApp } from "../CharCardApp";
import { createMemoryCardStorage } from "../card-store";
import { setLocale, t } from "../../../lib/i18n";

afterEach(() => {
	cleanup();
});

describe("sound-1219 avatar & theme discovery (explore vs create)", () => {
	it("labels portal destinations as 아바타 & 테마 and keeps backend create URL", async () => {
		await setLocale("ko");
		expect(t("webAppStore.studio")).toBe("아바타 & 테마");
		const storage = createMemoryCardStorage();
		render(
			<CharCardApp storage={storage} localeOverride="ko" hostActionsVisible={true} />,
		);
		await waitFor(() =>
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled(),
		);
		const discover = screen.getByTestId("charcard-discover");
		expect(discover).toHaveTextContent("아바타 & 테마에서 만들기");
		expect(discover).toHaveTextContent("아바타 & 테마 둘러보기");
		expect(discover.textContent ?? "").not.toMatch(/나이아 스튜디오|Naia Studio/);
		const explore = discover.querySelector(
			'a[data-track-id="charcard.app.discover_explore"]',
		) as HTMLAnchorElement | null;
		const create = discover.querySelector(
			'a[data-track-id="charcard.app.discover_studio"]',
		) as HTMLAnchorElement | null;
		expect(explore).not.toBeNull();
		expect(create).not.toBeNull();
		expect(explore!.href).toContain("/ko/naia-studio");
		expect(create!.href).toContain("/ko/studio/nva/create");
		expect(create!.href).toContain("source=charcard");
		expect(create!.href).toContain("format=naia");
	});

	it("uses Avatars & Themes in English", async () => {
		await setLocale("en");
		expect(t("webAppStore.studio")).toBe("Avatars & Themes");
	});
});
