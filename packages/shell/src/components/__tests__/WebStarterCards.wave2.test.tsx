// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import {
	WEB_STARTER_CARDS_DISMISSED_KEY,
	WebStarterCards,
} from "../WebStarterCards";

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe("WebStarterCards — 로그인 후 빈 우측 데스크톱 스타터", () => {
	it("네 가지 스타터 카드와 닫기 버튼을 노출한다", async () => {
		await setLocale("ko");
		try {
			render(<WebStarterCards />);
			expect(screen.getByTestId("web-starter-cards")).toBeTruthy();
			expect(screen.getByTestId("web-starter-create-page")).toBeTruthy();
			expect(
				screen.getByTestId("web-starter-open-workspace"),
			).toBeTruthy();
			expect(
				screen.getByTestId("web-starter-open-character"),
			).toBeTruthy();
			expect(screen.getByTestId("web-starter-open-bridge")).toBeTruthy();
			expect(screen.getByTestId("web-starter-cards-close")).toBeTruthy();
		} finally {
			await setLocale("en");
		}
	});

	it("웹페이지·문서 바로 만들기는 실행 가능한 스타터 프롬프트를 채운다", async () => {
		await setLocale("ko");
		try {
			const onPrompt = vi.fn();
			render(<WebStarterCards onPrompt={onPrompt} />);
			fireEvent.click(screen.getByTestId("web-starter-create-page"));
			expect(onPrompt).toHaveBeenCalledTimes(1);
			expect(String(onPrompt.mock.calls[0]?.[0] ?? "")).toContain(
				"미리보기",
			);
		} finally {
			await setLocale("en");
		}
	});

	it("작업공간·캐릭터·브리지 카드는 각 진입 콜백을 호출한다", () => {
		const onOpenWorkspace = vi.fn();
		const onOpenCharacter = vi.fn();
		const onOpenBridge = vi.fn();
		render(
			<WebStarterCards
				onOpenWorkspace={onOpenWorkspace}
				onOpenCharacter={onOpenCharacter}
				onOpenBridge={onOpenBridge}
			/>,
		);
		fireEvent.click(screen.getByTestId("web-starter-open-workspace"));
		fireEvent.click(screen.getByTestId("web-starter-open-character"));
		fireEvent.click(screen.getByTestId("web-starter-open-bridge"));
		expect(onOpenWorkspace).toHaveBeenCalledTimes(1);
		expect(onOpenCharacter).toHaveBeenCalledTimes(1);
		expect(onOpenBridge).toHaveBeenCalledTimes(1);
	});

	it("네 카드의 data-track-id가 각 진입점 고유값을 유지한다", () => {
		render(<WebStarterCards />);
		expect(
			screen.getByTestId("web-starter-create-page").getAttribute("data-track-id"),
		).toBe("web.desktop.starter-create-page");
		expect(
			screen.getByTestId("web-starter-open-workspace").getAttribute("data-track-id"),
		).toBe("web.desktop.starter-open-workspace");
		expect(
			screen.getByTestId("web-starter-open-character").getAttribute("data-track-id"),
		).toBe("web.desktop.starter-open-character");
		expect(
			screen.getByTestId("web-starter-open-bridge").getAttribute("data-track-id"),
		).toBe("web.desktop.starter-open-bridge");
	});

	it("닫기 버튼은 onDismiss를 호출하고 그리드를 숨긴다", () => {
		const onDismiss = vi.fn();
		render(<WebStarterCards onDismiss={onDismiss} />);
		fireEvent.click(screen.getByTestId("web-starter-cards-close"));
		expect(onDismiss).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("web-starter-cards")).toBeNull();
	});

	it("닫기는 해제 표시를 저장해 다시 마운트해도 뜨지 않는다", () => {
		const first = render(<WebStarterCards />);
		expect(localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY)).toBeNull();
		fireEvent.click(screen.getByTestId("web-starter-cards-close"));
		expect(localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY)).toBe("1");
		first.unmount();

		render(<WebStarterCards />);
		expect(screen.queryByTestId("web-starter-cards")).toBeNull();
	});

	it.each([
		"web-starter-create-page",
		"web-starter-open-workspace",
		"web-starter-open-character",
		"web-starter-open-bridge",
	])("%s 카드를 누르면 해제 표시를 저장한다", (testId) => {
		const first = render(
			<WebStarterCards
				onPrompt={vi.fn()}
				onOpenWorkspace={vi.fn()}
				onOpenCharacter={vi.fn()}
				onOpenBridge={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByTestId(testId));
		expect(localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY)).toBe("1");
		first.unmount();

		render(<WebStarterCards />);
		expect(screen.queryByTestId("web-starter-cards")).toBeNull();
	});

	it("section을 .web-starter-cards-stage 래퍼로 감싸 중앙 정렬한다", () => {
		const { container } = render(<WebStarterCards />);
		const stage = container.querySelector(".web-starter-cards-stage");
		expect(stage).toBeTruthy();
		expect(
			stage?.querySelector(":scope > section.web-starter-cards"),
		).toBeTruthy();
	});
});
