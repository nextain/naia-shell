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

	it("enforces mode-a optional flags and watermarkText for land.naia.word / enterprise", () => {
		const res = evaluateDlpGuards(
			{
				mode: "mode-a",
				watermarkText: "  CONFIDENTIAL - KST  ",
				blockClipboardCopy: true,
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
			blockExternalLinks: false,
			markdownLinksEnabled: true,
			voiceEnabled: true,
			watermarkText: "CONFIDENTIAL - KST",
		});
	});

	it("enforces mode-b clipboard and external link blocks regardless of feature flags", () => {
		const res = evaluateDlpGuards(
			{ mode: "mode-b", watermarkText: "TENANT-B" },
			{
				voiceEnabled: false,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(res).toEqual({
			mode: "mode-b",
			blockClipboardCopy: true,
			blockExternalLinks: true,
			markdownLinksEnabled: false,
			voiceEnabled: false,
			watermarkText: "TENANT-B",
		});
	});

	it("enforces non-bypassable mode-c strict DLP + voiceEnabled: false even if features requests voice", () => {
		const res = evaluateDlpGuards(
			{ mode: "mode-c", watermarkText: "AIRGAPPED" },
			{
				voiceEnabled: true,
				attachmentsEnabled: true,
				approvalCardsEnabled: true,
				markdownLinksEnabled: true,
			},
		);
		expect(res).toEqual({
			mode: "mode-c",
			blockClipboardCopy: true,
			blockExternalLinks: true,
			markdownLinksEnabled: false,
			voiceEnabled: false,
			watermarkText: "AIRGAPPED",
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
