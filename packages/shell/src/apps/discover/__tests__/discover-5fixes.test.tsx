// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../lib/i18n";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../../lib/web-runtime/web-adk-status";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../../lib/web-runtime/web-auth";
import * as adkStoreModule from "../../../lib/adk-store";
import * as appLoaderModule from "../../../lib/app-loader";
import * as distributionModule from "../../../lib/distribution";
import { appRegistry } from "../../../lib/app-registry";
import { useAppStore } from "../../../stores/app";
import * as handoffModule from "../../../lib/web-runtime/web-studio-handoff";
import * as settingsAssetsModule from "../../../lib/web-runtime/web-settings-assets";
import * as studioEmbedModule from "../../../lib/studio-embedded-apply";
import { loadConfig } from "../../../lib/config";
import { readCatalog } from "../catalog";
import Discover from "../Discover";
import { fetchPublicBackdropFile } from "../MotionPreview";

beforeEach(async () => {
	await setLocale("ko");
});

afterEach(async () => {
	cleanup();
	appRegistry.unregister("land.naia.llm-atlas");
	appRegistry.unregister("land.naia.studio");
	appRegistry.unregister("custom.built.in");
	localStorage.clear();
	resetWebAdkStatusForTests();
	await setLocale("ko");
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("Discover 5 CEO fixes", () => {
	it("uses official '테마' / 'Theme' label, '적용' / 'Apply' for avatar, and opens SocialShare panel", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						items: [
							{
								kind: "theme",
								id: "thm_1",
								title: "별빛 테마",
								summary: "공식 테마 설명",
								visibility: "public",
							},
							{
								kind: "avatar",
								id: "official-naia-default-avatar",
								title: "나이아",
								isOfficial: true,
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

		render(<Discover />);
		const themeTile = await screen.findByRole("button", { name: /별빛 테마/ });
		expect(themeTile).toHaveTextContent("테마");
		expect(themeTile).not.toHaveTextContent("캐릭터 테마");

		fireEvent.click(themeTile);
		expect(screen.getByTestId("discover-apply-theme")).toHaveTextContent("적용");

		// Open SocialShare panel
		fireEvent.click(screen.getByTestId("discover-share"));
		const sharePanel = screen.getByTestId("social-share-panel");
		expect(sharePanel).toBeInTheDocument();
		expect(screen.getByTestId("discover-public-link")).toBeInTheDocument();
		expect(
			sharePanel.querySelector('[data-share-channel="kakao"]'),
		).toBeInTheDocument();
		expect(
			sharePanel.querySelector('[data-share-channel="naver"]'),
		).toBeInTheDocument();
		expect(sharePanel.querySelector('a[href*="linkedin.com"]')).toBeNull();
		expect(sharePanel.querySelector('a[href^="mailto:"]')).toBeNull();

		// Go back and check avatar Apply label
		fireEvent.click(screen.getByTestId("discover-back"));
		fireEvent.click(screen.getByRole("button", { name: /나이아/ }));
		expect(screen.getByTestId("discover-apply-avatar")).toHaveTextContent("적용");
		expect(screen.getByTestId("discover-apply-avatar")).not.toHaveTextContent(
			"아바타만 적용",
		);
	});

	it("applies a public theme directly via /api/showcase/<id>/handoff and normalizes private backdrop URLs", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");

		const applySpy = vi
			.spyOn(handoffModule, "applyNormalizedCharacterCardToWebShell")
			.mockResolvedValue({
				cardId: "card_thm_1",
				name: "별빛 테마",
				greeting: "안녕!",
			});

		const handoffPayload = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "별빛 테마",
				description: "테스트",
				first_mes: "안녕!",
				extensions: {
					naia_studio: {
						theme_id: "thm_1",
						backgrounds: [
							{
								id: "bg_private",
								label: "Private Scene",
								url: "/api/studio/backdrops/bg_private/media",
								mediaType: "image",
								isDefault: true,
							},
						],
					},
				},
			},
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/showcase?limit=50")) {
				return new Response(
					JSON.stringify({
						items: [
							{
								kind: "theme",
								id: "thm_1",
								title: "별빛 테마",
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				);
			}
			if (url.endsWith("/api/showcase/thm_1/handoff")) {
				return new Response(JSON.stringify(handoffPayload), {
					headers: { "content-type": "application/json" },
				});
			}
			return new Response("not found", { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);

		render(<Discover />);
		fireEvent.click(await screen.findByRole("button", { name: /별빛 테마/ }));
		fireEvent.click(screen.getByTestId("discover-apply-theme"));

		await waitFor(() => expect(applySpy).toHaveBeenCalledOnce());
		const [passedCard] = applySpy.mock.calls[0];
		const passedBgs = (
			passedCard.rawJson as {
				data: { extensions: { naia_studio: { backgrounds: Array<{ url: string }> } } };
			}
		).data.extensions.naia_studio.backgrounds;
		expect(passedBgs[0].url).toBe("/api/showcase/thm_1/backdrop/media");
		expect(screen.getByRole("status")).toHaveTextContent("“별빛 테마” 테마를 적용했습니다.");
		expect(screen.getByRole("status")).not.toHaveTextContent("아바타를 쉘에 적용했습니다");
	});

	it("supports still image backdrops with prominent '설정' CTA and sniffs PNG magic bytes", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });

		// PNG magic bytes served with mislabeled image/webp Content-Type
		const pngBytes = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
		]);
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/showcase?limit=50")) {
				return new Response(
					JSON.stringify({
						items: [
							{
								kind: "backdrop",
								id: "shw_b8904278fc4d",
								title: "정지 이미지 배경",
								thumbnailUrl: "/api/showcase/shw_b8904278fc4d/backdrop/thumbnail",
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				);
			}
			if (url.endsWith("/api/showcase/shw_b8904278fc4d/backdrop/media")) {
				return new Response(pngBytes, {
					headers: { "content-type": "image/webp" },
				});
			}
			return new Response("not found", { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const importSpy = vi
			.spyOn(settingsAssetsModule, "importWebSettingsAsset")
			.mockResolvedValue("opfs://naia-adk/naia-settings/background/shw_b8904278fc4d.png");
		vi.spyOn(adkStoreModule, "toLocalBlobUrl").mockResolvedValue("blob:mock-backdrop");

		const catalog = readCatalog(
			{
				items: [
					{
						kind: "backdrop",
						id: "shw_b8904278fc4d",
						title: "정지 이미지 배경",
						visibility: "public",
					},
				],
			},
			false,
			"ko",
		);
		expect(catalog[0].backdropMediaUrl).toBe(
			"/api/showcase/shw_b8904278fc4d/backdrop/media",
		);
		expect(catalog[0].motion).toBeUndefined();

		render(<Discover />);
		fireEvent.click(await screen.findByRole("button", { name: /정지 이미지 배경/ }));

		const setBtn = screen.getByTestId("discover-apply-backdrop");
		expect(setBtn).toHaveTextContent("설정");
		expect(setBtn.className).toContain("discover-primary-btn");
		// Primary Set button is the first element in .discover-actions
		const actions = setBtn.closest(".discover-actions");
		expect(actions?.firstElementChild).toBe(setBtn);

		fireEvent.click(setBtn);
		await waitFor(() => expect(importSpy).toHaveBeenCalledOnce());
		const uploadedFile = importSpy.mock.calls[0][1] as File;
		expect(uploadedFile.name).toBe("shw_b8904278fc4d.png");
		expect(uploadedFile.type).toBe("image/png");
		expect(loadConfig()?.backgroundVideo).toBe(
			"opfs://naia-adk/naia-settings/background/shw_b8904278fc4d.png",
		);
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent(
				"“정지 이미지 배경” 배경을 설정했습니다.",
			),
		);
		expect(screen.getByRole("status")).not.toHaveTextContent("아바타를 쉘에 적용했습니다");
	});

	it("fetchPublicBackdropFile sniffs PNG magic bytes even when server sends image/webp", async () => {
		const pngBytes = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
		]);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(pngBytes, { headers: { "content-type": "image/webp" } }),
			),
		);
		const file = await fetchPublicBackdropFile(
			"shw_still",
			"/api/showcase/shw_still/backdrop/media",
		);
		expect(file.name).toBe("shw_still.png");
		expect(file.type).toBe("image/png");
	});

	it("keeps .discover-primary-btn and .discover-secondary-btn specificity >= base button selector with dual-theme contrast", () => {
		const css = readFileSync(
			resolve(__dirname, "../discover.css"),
			"utf8",
		);
		expect(css).toContain(
			".discover :is(header, .discover-list, article) button.discover-primary-btn",
		);
		expect(css).toContain("color: var(--bg-secondary, #ffffff);");
		expect(css).toContain(
			".discover :is(header, .discover-list, article) button.discover-secondary-btn",
		);
		expect(css).toContain(
			".discover :is(header, .discover-list, article) button.discover-secondary-btn.discover-danger-btn",
		);
	});

	it("shows '앱 제거' for non-built-in installed app, removes it on click, and updates CTA to '설치하고 열기'", async () => {
		vi.spyOn(distributionModule, "paymentLinksHiddenNow").mockReturnValue(
			false,
		);
		appRegistry.register({
			id: "land.naia.llm-atlas",
			name: "LLM Atlas",
			icon: "compass",
			source: "installed",
			center: () => null,
		});

		const removeSpy = vi
			.spyOn(appLoaderModule, "removeInstalledApp")
			.mockImplementation(async (appId: string) => {
				appRegistry.unregister(appId);
				useAppStore.getState().bumpAppListVersion();
			});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						apps: [
							{
								id: "land.naia.llm-atlas",
								appId: "land.naia.llm-atlas",
								name: "LLM Atlas",
								description: "LLM 가이드 앱",
								priceCredits: 0,
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

		render(<Discover store />);
		fireEvent.click(await screen.findByRole("button", { name: /LLM Atlas/ }));

		const primaryBtn = screen.getByRole("button", { name: "열기" });
		const removeBtn = screen.getByTestId("discover-remove-app");
		expect(primaryBtn).toBeInTheDocument();
		expect(removeBtn).toHaveTextContent("앱 제거");
		expect(removeBtn).toHaveAttribute(
			"data-track-id",
			"web.discover.remove-app",
		);

		fireEvent.click(removeBtn);

		await waitFor(() =>
			expect(removeSpy).toHaveBeenCalledWith("land.naia.llm-atlas"),
		);
		await waitFor(() =>
			expect(screen.queryByTestId("discover-remove-app")).toBeNull(),
		);
		expect(
			screen.getByRole("button", { name: "설치하고 열기" }),
		).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("LLM Atlas — 앱 제거");
	});

	it("does NOT show '앱 제거' for built-in apps or uninstalled apps", async () => {
		vi.spyOn(distributionModule, "paymentLinksHiddenNow").mockReturnValue(
			false,
		);
		appRegistry.register({
			id: "land.naia.studio",
			name: "아바타 & 테마",
			icon: "sparkles",
			builtIn: true,
			center: () => null,
		});
		appRegistry.register({
			id: "custom.built.in",
			name: "내장 앱",
			icon: "apps",
			builtIn: true,
			center: () => null,
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						apps: [
							{
								id: "land.naia.studio",
								appId: "land.naia.studio",
								name: "아바타 & 테마",
								description: "내장 스튜디오",
								priceCredits: 0,
								visibility: "public",
							},
							{
								id: "custom.built.in",
								appId: "custom.built.in",
								name: "내장 앱",
								description: "내장 앱 설명",
								priceCredits: 0,
								visibility: "public",
							},
							{
								id: "land.naia.uninstalled",
								appId: "land.naia.uninstalled",
								name: "미설치 앱",
								description: "아직 설치 안 됨",
								priceCredits: 0,
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

		render(<Discover store />);

		// Built-in STAGE1_HOSTED_BY_ID app
		fireEvent.click(await screen.findByRole("button", { name: /아바타 & 테마/ }));
		expect(screen.getByRole("button", { name: "열기" })).toBeInTheDocument();
		expect(screen.queryByTestId("discover-remove-app")).toBeNull();

		// Built-in appRegistry app
		fireEvent.click(screen.getByTestId("discover-back"));
		fireEvent.click(screen.getByRole("button", { name: /내장 앱/ }));
		expect(screen.getByRole("button", { name: "열기" })).toBeInTheDocument();
		expect(screen.queryByTestId("discover-remove-app")).toBeNull();

		// Uninstalled app
		fireEvent.click(screen.getByTestId("discover-back"));
		fireEvent.click(screen.getByRole("button", { name: /미설치 앱/ }));
		expect(
			screen.getByRole("button", { name: "설치하고 열기" }),
		).toBeInTheDocument();
		expect(screen.queryByTestId("discover-remove-app")).toBeNull();
	});

	it("renders discover-apply-avatar ('적용') in intent={{ kind: 'avatar' }} for official and community avatars and invokes apply", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");

		const officialSpy = vi
			.spyOn(studioEmbedModule, "applyOfficialShowcaseAvatar")
			.mockResolvedValue(undefined);
		const communitySpy = vi
			.spyOn(studioEmbedModule, "dispatchStudioEmbeddedApply")
			.mockResolvedValue({
				ok: true,
				runtime: "web",
				opfsPath: "opfs://naia-adk/avatars/comm_1.nva",
				modelName: "comm_1",
				byteLength: 1024,
			});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						items: [
							{
								kind: "avatar",
								id: "official-naia-default-avatar",
								title: "나이아",
								isOfficial: true,
								visibility: "public",
							},
							{
								kind: "avatar",
								id: "av_comm_1",
								avatarId: "av_comm_1",
								title: "커뮤니티 아바타",
								downloadUrl: "/api/showcase/av_comm_1/avatar/download",
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

		render(<Discover intent={{ kind: "avatar" }} />);

		// Official avatar
		fireEvent.click(await screen.findByRole("button", { name: /나이아/ }));
		const officialBtn = screen.getByTestId("discover-apply-avatar");
		expect(officialBtn).toHaveTextContent("적용");
		fireEvent.click(officialBtn);
		await waitFor(() => expect(officialSpy).toHaveBeenCalledOnce());

		// Community avatar
		fireEvent.click(screen.getByTestId("discover-back"));
		fireEvent.click(screen.getByRole("button", { name: /커뮤니티 아바타/ }));
		const communityBtn = screen.getByTestId("discover-apply-avatar");
		expect(communityBtn).toHaveTextContent("적용");
		fireEvent.click(communityBtn);
		await waitFor(() => expect(communitySpy).toHaveBeenCalledOnce());
	});

	it("renders discover-apply-theme ('적용') in intent={{ kind: 'theme' }} and invokes apply", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");

		const applySpy = vi
			.spyOn(handoffModule, "applyNormalizedCharacterCardToWebShell")
			.mockResolvedValue({
				cardId: "card_thm_intent",
				name: "노을 테마",
				greeting: "안녕!",
			});

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/api/showcase?limit=50")) {
					return new Response(
						JSON.stringify({
							items: [
								{
									kind: "theme",
									id: "thm_intent",
									title: "노을 테마",
									visibility: "public",
								},
							],
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				if (url.endsWith("/api/showcase/thm_intent/handoff")) {
					return new Response(
						JSON.stringify({
							spec: "chara_card_v3",
							spec_version: "3.0",
							data: { name: "노을 테마", description: "테스트", first_mes: "안녕!" },
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				return new Response("not found", { status: 404 });
			}),
		);

		render(<Discover intent={{ kind: "theme" }} />);
		fireEvent.click(await screen.findByRole("button", { name: /노을 테마/ }));

		const themeBtn = screen.getByTestId("discover-apply-theme");
		expect(themeBtn).toHaveTextContent("적용");
		fireEvent.click(themeBtn);
		await waitFor(() => expect(applySpy).toHaveBeenCalledOnce());
	});

	it("does NOT render a duplicate discover-apply-backdrop button outside MotionPreview in intent={{ kind: 'backdrop' }}", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						items: [
							{
								kind: "backdrop",
								id: "bg_intent_1",
								title: "도시 배경",
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

		render(
			<Discover
				intent={{
					kind: "backdrop",
					onBundled: vi.fn(),
					onImport: vi.fn(),
				}}
			/>,
		);
		fireEvent.click(await screen.findByRole("button", { name: /가을 사무실/ }));

		expect(screen.queryByTestId("discover-apply-backdrop")).toBeNull();
	});
});
