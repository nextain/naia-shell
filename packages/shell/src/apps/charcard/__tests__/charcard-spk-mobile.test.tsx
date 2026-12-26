// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharCardApp } from "../CharCardApp";
import { createMemoryCardStorage } from "../card-store";

import { getBundledSampleCardRecords } from "../sample-cards";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("CharCardApp SP-K mobile (FR-CHARCARD-SPK.1)", () => {
	it("keeps one primary action, a compact toolbar, and a 44px username field", async () => {
		const storage = createMemoryCardStorage();
		for (const record of getBundledSampleCardRecords()) await storage.saveCard(record);
		render(
			<CharCardApp
				storage={storage}
				localeOverride="ko"
				hostActionsVisible={true}
			/>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled(),
		);

		// 머리말에는 중복 시작 단추가 없고 도구모음에는 가져오기·만들기가 있다
		expect(
			screen.queryByTestId("charcard-start-button"),
		).not.toBeInTheDocument();
		expect(screen.getByTestId("charcard-import-button")).toBeInTheDocument();
		expect(
			screen.getByTestId("charcard-detail-start-button"),
		).toHaveTextContent("역할놀이 시작");

		// 호스트 동작은 카드가 없어도 머리말에서 보인다
		expect(
			screen.getByTestId("charcard-open-avatar-button"),
		).toHaveTextContent("아바타 바꾸기");
		expect(
			screen.getByTestId("charcard-open-theme-button"),
		).toHaveTextContent("테마 가져오기");

		// 입력·선택은 44CSSpx 이상이다 (jsdom은 CSS를 적용하지 않으므로
		// 번들 CSS 원문 규칙으로 확인하고, 실제 높이는 실 브라우저에서 잰다)
		const { readFileSync } = await import("node:fs");
		const { join, dirname } = await import("node:path");
		const { fileURLToPath } = await import("node:url");
		const here = dirname(fileURLToPath(import.meta.url));
		const css = readFileSync(join(here, "..", "charcard.css"), "utf8");
		expect(css).toMatch(/\.charcard-app__field-row input[\s\S]*?min-height:\s*44px/);
		expect(
			screen.getByTestId("charcard-username-input"),
		).toBeInTheDocument();

		// 가로 넘침이 없다
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
			window.innerWidth + 1,
		);
	});

	it("offers a back-to-list control that returns focus to the selected row", async () => {
		const storage = createMemoryCardStorage();
		for (const record of getBundledSampleCardRecords()) await storage.saveCard(record);
		render(
			<CharCardApp
				storage={storage}
				localeOverride="ko"
				hostActionsVisible={true}
			/>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled(),
		);

		const second = screen.getByTestId(
			"charcard-item-sample:clockwork-tinker-v3",
		);
		fireEvent.click(second);
		expect(screen.getByTestId("charcard-detail-name")).toHaveTextContent(
			"한도윤",
		);

		fireEvent.click(screen.getByTestId("charcard-back-to-list"));
		await waitFor(() => expect(document.activeElement).toBe(second));
	});

	it("keeps discovery, concept, and glossary as collapsed secondary details", async () => {
		const storage = createMemoryCardStorage();
		render(
			<CharCardApp storage={storage} localeOverride="en" hostActionsVisible={true} />,
		);
		await waitFor(() =>
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled(),
		);
		for (const testid of [
			"charcard-concept",
			"charcard-discover",
			"charcard-glossary",
		] as const) {
			const el = screen.getByTestId(testid);
			expect(el.tagName).toBe("DETAILS");
			expect((el as HTMLDetailsElement).open).toBe(false);
		}
	});
});
