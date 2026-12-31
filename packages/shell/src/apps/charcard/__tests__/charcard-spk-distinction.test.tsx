// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	CHARCARD_OPEN_SETTINGS_MESSAGE,
	CharCardApp,
} from "../CharCardApp";
import { createMemoryCardStorage } from "../card-store";

import { getBundledSampleCardRecords } from "../sample-cards";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("CharCardApp SP-K distinction (FR-CHARCARD-SPK.1)", () => {
	it("explains the six scopes, links discovery, discloses model scope, and uses roleplay verbs", async () => {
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

		// 작은 머리말: 제목은 '캐릭터 카드'이며 머리말에 중복 시작 단추가 없다
		expect(screen.getByRole("heading", { name: "캐릭터 카드" })).toBeInTheDocument();
		expect(
			screen.queryByTestId("charcard-start-button"),
		).not.toBeInTheDocument();

		// 여섯 범위 구분 안내(접힌 부가 정보)
		const concept = screen.getByTestId("charcard-concept");
		expect(concept).toHaveTextContent("어디에서 무엇을 바꾸나요");
		expect(concept).toHaveTextContent("평소 성격과 말투");
		expect(concept).toHaveTextContent("캐릭터 카드");
		expect(concept).toHaveTextContent("아바타");
		expect(concept).toHaveTextContent("배경화면");
		expect(concept).toHaveTextContent("화면 테마");
		expect(concept).toHaveTextContent("테마(.naia)");

		// 작품 탐색: 기존 공개 링크 + 스튜디오 제작 링크
		const discover = screen.getByTestId("charcard-discover");
		expect(discover).toHaveTextContent("작품 둘러보기");
		const galleryLinks = discover.querySelectorAll("a[href*='risuai'], a[href*='arca.live'], a[href*='chub.ai']");
		expect(galleryLinks.length).toBeGreaterThan(0);
		const studioLink = discover.querySelector(
			"a[href*='naia.land'][href*='studio']",
		);
		expect(studioLink).not.toBeNull();

		// 하나의 주요 동작만 둔다: 상세 '역할놀이 시작'
		expect(
			screen.getByTestId("charcard-detail-start-button"),
		).toHaveTextContent("역할놀이 시작");

		// 모델에 전달되는 범위 공개
		const scope = screen.getByTestId("charcard-model-scope");
		expect(scope).toHaveTextContent("모델에 전달되는 범위");
		expect(scope).toHaveTextContent("가져오기만으로는 보내지 않습니다");
		expect(scope).toHaveTextContent("대화 속 내 이름");
	});

	it("sends a narrow open-settings-tab request for avatar and character theme", async () => {
		const postMessageSpy = vi.spyOn(window.parent, "postMessage");
		const storage = createMemoryCardStorage();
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

		fireEvent.click(screen.getByTestId("charcard-open-avatar-button"));
		expect(postMessageSpy).toHaveBeenCalledWith(
			{
				type: CHARCARD_OPEN_SETTINGS_MESSAGE,
				tab: "avatar",
				focus: "nva-manage",
				returnApp: "land.naia.charcard",
			},
			"*",
		);
		fireEvent.click(screen.getByTestId("charcard-open-theme-button"));
		expect(postMessageSpy).toHaveBeenCalledWith(
			{
				type: CHARCARD_OPEN_SETTINGS_MESSAGE,
				tab: "avatar",
				focus: "theme-import",
				returnApp: "land.naia.charcard",
			},
			"*",
		);

		// 카드 파일 선택기에 .nva/.naia를 표준 카드로 표기하지 않는다
		const fileInput = screen.getByTestId(
			"charcard-file-input",
		) as HTMLInputElement;
		expect(fileInput.accept).not.toMatch(/\.nva/);
		expect(fileInput.accept).not.toMatch(/\.naia/);
	});

	it("hides host-only management shortcuts in standalone top-level use", async () => {
		const storage = createMemoryCardStorage();
		render(
			<CharCardApp
				storage={storage}
				localeOverride="ko"
				hostActionsVisible={false}
			/>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled(),
		);
		expect(
			screen.queryByTestId("charcard-open-avatar-button"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("charcard-open-theme-button"),
		).not.toBeInTheDocument();
		expect(screen.getByTestId("charcard-glossary")).toHaveTextContent(
			"파일 용어",
		);
	});

	it("keeps the roleplay verbs and scope accessible in English", async () => {
		const storage = createMemoryCardStorage();
		for (const record of getBundledSampleCardRecords()) await storage.saveCard(record);
		render(
			<CharCardApp
				storage={storage}
				localeOverride="en"
				hostActionsVisible={true}
			/>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled(),
		);
		expect(
			screen.getByTestId("charcard-detail-start-button"),
		).toHaveTextContent("Start roleplay");
		expect(screen.getByTestId("charcard-model-scope")).toHaveTextContent(
			"What the model receives",
		);
	});
});
