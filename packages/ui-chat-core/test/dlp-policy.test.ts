import { describe, expect, it } from "vitest";
import { evaluateDlpGuards } from "../src/dlp-policy.js";
import type { ChatCoreProps } from "../src/types.js";

describe("ui-chat-core dlp-policy", () => {
	it("allows voice and markdown links for land.naia.app when mode is none", () => {
		const res = evaluateDlpGuards(
			{ mode: "none" },
			{
				voiceEnabled: true,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(res).toEqual({
			mode: "none",
			blockClipboardCopy: false,
			blockExternalLinks: false,
			markdownLinksEnabled: true,
			voiceEnabled: true,
		});
	});

	it("enforces non-bypassable mode-a strictest isolation + voiceEnabled: false even if features requests voice and links", () => {
		const res = evaluateDlpGuards(
			{
				mode: "mode-a",
				watermarkText: "  AIRGAPPED - TEAM A  ",
				blockClipboardCopy: false,
				blockExternalLinks: false,
			},
			{
				voiceEnabled: true,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(res).toEqual({
			mode: "mode-a",
			blockClipboardCopy: true,
			blockExternalLinks: true,
			markdownLinksEnabled: false,
			voiceEnabled: false,
			watermarkText: "AIRGAPPED - TEAM A",
		});
	});

	it("enforces fail-closed mode-a floor even when blockClipboardCopy: false and blockExternalLinks: false are explicitly passed", () => {
		const res = evaluateDlpGuards(
			{
				mode: "mode-a",
				blockClipboardCopy: false,
				blockExternalLinks: false,
			},
			{
				voiceEnabled: true,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(res.mode).toBe("mode-a");
		expect(res.blockClipboardCopy).toBe(true);
		expect(res.blockExternalLinks).toBe(true);
		expect(res.markdownLinksEnabled).toBe(false);
		expect(res.voiceEnabled).toBe(false);
		expect(res.watermarkText).toBeUndefined();
	});

	it("enforces mode-b guarded clipboard and external link blocks while respecting features.voiceEnabled", () => {
		const withVoice = evaluateDlpGuards(
			{ mode: "mode-b", watermarkText: "TENANT-B" },
			{
				voiceEnabled: true,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(withVoice).toEqual({
			mode: "mode-b",
			blockClipboardCopy: true,
			blockExternalLinks: true,
			markdownLinksEnabled: false,
			voiceEnabled: true,
			watermarkText: "TENANT-B",
		});

		const withoutVoice = evaluateDlpGuards(
			{ mode: "mode-b", watermarkText: "TENANT-B" },
			{
				voiceEnabled: false,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(withoutVoice).toEqual({
			mode: "mode-b",
			blockClipboardCopy: true,
			blockExternalLinks: true,
			markdownLinksEnabled: false,
			voiceEnabled: false,
			watermarkText: "TENANT-B",
		});
	});

	it("keeps mode-c flexible by default while allowing explicit dlpPolicy tightening flags", () => {
		const flexible = evaluateDlpGuards(
			{ mode: "mode-c", watermarkText: "  FLEXIBLE - KST  " },
			{
				voiceEnabled: true,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(flexible).toEqual({
			mode: "mode-c",
			blockClipboardCopy: false,
			blockExternalLinks: false,
			markdownLinksEnabled: true,
			voiceEnabled: true,
			watermarkText: "FLEXIBLE - KST",
		});

		const tightened = evaluateDlpGuards(
			{
				mode: "mode-c",
				watermarkText: "  CONFIDENTIAL - KST  ",
				blockClipboardCopy: true,
				blockExternalLinks: true,
			},
			{
				voiceEnabled: false,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(tightened).toEqual({
			mode: "mode-c",
			blockClipboardCopy: true,
			blockExternalLinks: true,
			markdownLinksEnabled: false,
			voiceEnabled: false,
			watermarkText: "CONFIDENTIAL - KST",
		});
	});

	it("supports ChatCoreProps typing across all 3 host apps (land.naia.app, land.naia.word, io.naia.team)", () => {
		const mockTransport: ChatCoreProps["transport"] = {
			async *sendTurn() {
				yield { type: "finish" };
			},
			async cancelTurn() {},
		};
		const hosts: ChatCoreProps[] = [
			{
				appId: "land.naia.app",
				sessionId: "s-app",
				locale: "ko-KR",
				transport: mockTransport,
				features: {
					voiceEnabled: true,
					attachmentsEnabled: true,
					approvalCardsEnabled: true,
				},
			},
			{
				appId: "land.naia.word",
				sessionId: "s-word",
				locale: "ko-KR",
				transport: mockTransport,
				features: {
					voiceEnabled: true,
					attachmentsEnabled: true,
					approvalCardsEnabled: true,
				},
			},
			{
				appId: "io.naia.team",
				sessionId: "s-team",
				locale: "ko-KR",
				transport: mockTransport,
				features: {
					voiceEnabled: false,
					attachmentsEnabled: true,
					approvalCardsEnabled: true,
					markdownLinksEnabled: false,
				},
				dlpPolicy: {
					mode: "mode-b",
					watermarkText: "TEAM-BETA",
					blockClipboardCopy: true,
					blockExternalLinks: true,
				},
			},
		];

		expect(hosts.map((h) => evaluateDlpGuards(h.dlpPolicy, h.features).voiceEnabled)).toEqual([
			true,
			true,
			false,
		]);
	});
});
