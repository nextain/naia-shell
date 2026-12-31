import { describe, expect, it } from "vitest";
import {
	buildFreshBridgeWorkspaceSeed,
	isFreshBridgeWorkspaceSwitchBoot,
} from "../lib/fresh-bridge-workspace-seed";

describe("fresh bridge workspace switch seed", () => {
	it("preserves browser locale, ttsEnabled, and avatar/UI/profile keys when switching to an empty PC workspace without leaking secrets", () => {
		const installedWebApps = [
			{ id: "land.naia.llm-atlas", name: "LLM Atlas", version: "1.0.0" },
		];
		const cachedBeforeSwitch = {
			locale: "ko",
			ttsEnabled: false,
			avatarProvider: "nva",
			nvaModel: "muse-glimmer-video",
			vrmModel: "naia-default.vrm",
			backgroundVideo: "naia-dawn-city-uhd.webp",
			theme: "dark",
			uiFontScale: "large",
			uiPreferences: { chatMode: "app", b2cActiveCardId: "muse" },
			// Non-secret profile & installed web apps
			agentName: "뮤즈",
			userName: "민호",
			persona: "다정한 동료",
			honorific: "님",
			speechStyle: "friendly",
			personaDisabled: false,
			installedWebApps,
			// Agent/secret fields & workspace/model fields must never leak
			apiKey: "secret-should-not-copy",
			naiaKey: "naia_secret_key",
			gatewayToken: "gw_secret_token",
			subLlmApiKey: "sub_secret_key",
			ttsApiKey: "tts_secret_key",
			slackWebhookUrl: "https://hooks.slack.com/secret",
			googleChatWebhookUrl: "https://chat.googleapis.com/secret",
			workspaceRoot: "/old/opfs",
			provider: "openai",
			model: "gpt-5",
		};

		const seed = buildFreshBridgeWorkspaceSeed(
			cachedBeforeSwitch,
			"en",
			"/Users/alice/Documents/Naia",
		);

		expect(seed.preservedLocale).toBe("ko");
		expect(seed.preservedTtsEnabled).toBe(false);
		expect(seed.hasPreservedUiSeed).toBe(true);
		expect(seed.preservedUiSeed).toEqual({
			ttsEnabled: false,
			avatarProvider: "nva",
			nvaModel: "muse-glimmer-video",
			vrmModel: "naia-default.vrm",
			backgroundVideo: "naia-dawn-city-uhd.webp",
			theme: "dark",
			uiFontScale: "large",
			uiPreferences: { chatMode: "app", b2cActiveCardId: "muse" },
		});

		const profileKeys = [
			"agentName",
			"userName",
			"persona",
			"honorific",
			"speechStyle",
			"personaDisabled",
			"installedWebApps",
		] as const;
		const secretAndRoutingKeys = [
			"apiKey",
			"naiaKey",
			"gatewayToken",
			"subLlmApiKey",
			"ttsApiKey",
			"slackWebhookUrl",
			"googleChatWebhookUrl",
			"workspaceRoot",
			"provider",
			"model",
		] as const;

		for (const key of profileKeys) {
			expect(key in seed.preservedUiSeed).toBe(false);
		}
		for (const key of secretAndRoutingKeys) {
			expect(key in seed.preservedUiSeed).toBe(false);
			expect(key in seed.initialAgentConfig).toBe(false);
		}

		expect(seed.mergedConfigSeed).toMatchObject({
			locale: "ko",
			ttsEnabled: false,
			avatarProvider: "nva",
			nvaModel: "muse-glimmer-video",
			vrmModel: "naia-default.vrm",
			backgroundVideo: "naia-dawn-city-uhd.webp",
			agentName: "뮤즈",
			userName: "민호",
			persona: "다정한 동료",
			honorific: "님",
			speechStyle: "friendly",
			personaDisabled: false,
			installedWebApps,
			onboardingComplete: true,
			workspaceRoot: "/Users/alice/Documents/Naia",
		});
		expect(seed.initialAgentConfig).toEqual({
			agentName: "뮤즈",
			userName: "민호",
			persona: "다정한 동료",
			honorific: "님",
			speechStyle: "friendly",
			personaDisabled: false,
			installedWebApps,
			locale: "ko",
			onboardingComplete: true,
		});

		// Shallow-cloning installedWebApps protects caller array from mutation
		expect(seed.mergedConfigSeed.installedWebApps).not.toBe(installedWebApps);
		expect(seed.initialAgentConfig.installedWebApps).not.toBe(installedWebApps);
	});

	it("only activates fresh bridge workspace switch when webMode=true, fsGeneration > 0, and bridgeFsActive=true", () => {
		// Clean first boot (fsGeneration === 0) must stay unchanged
		expect(
			isFreshBridgeWorkspaceSwitchBoot({
				webMode: true,
				fsGeneration: 0,
				bridgeFsActive: true,
			}),
		).toBe(false);
		// Non-bridge OPFS boot must stay unchanged
		expect(
			isFreshBridgeWorkspaceSwitchBoot({
				webMode: true,
				fsGeneration: 1,
				bridgeFsActive: false,
			}),
		).toBe(false);
		// Live bridge workspace switch
		expect(
			isFreshBridgeWorkspaceSwitchBoot({
				webMode: true,
				fsGeneration: 1,
				bridgeFsActive: true,
			}),
		).toBe(true);
	});
});
