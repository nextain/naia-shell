import type { NaiaCharacterCard } from "./naia-card-schema";
import type {
	InspectedNctPackage,
	NctAudioPreset,
	NctAvatarRef,
	NctSpeechTier,
} from "./nct-package";

export interface NctStageScene {
	id: string;
	name: string;
	description: string;
	backgroundPath?: string;
	bgmPath?: string;
	triggerKeywords: string[];
}

export interface NctStageAvatarBinding {
	mode: "embedded" | "remote";
	speechTier: NctSpeechTier;
	embeddedPath?: string;
	remoteRef?: NctAvatarRef;
}

export interface NctStageState {
	themeId: string;
	themeName: string;
	themeVersion: string;
	defaultBackgroundPath?: string;
	defaultBgmPath?: string;
	activeSceneId: string | null;
	activeBackgroundPath?: string;
	activeBgmPath?: string;
	avatar: NctStageAvatarBinding;
	audioPreset?: NctAudioPreset;
	scenes: NctStageScene[];
}

export type NctSceneSwitchResult =
	| { ok: true; state: NctStageState; changed: boolean }
	| { ok: false; code: "NCT_SCENE_NOT_FOUND" };

export interface NctAppContextPayload {
	source: "nct-stage";
	themeId: string;
	themeName: string;
	characterName: string;
	activeSceneId: string | null;
	activeSceneName: string | null;
	activeSceneDescription: string;
	personaSummary: {
		description: string;
		personality: string;
		scenario: string;
		firstMessage: string;
		systemPrompt: string;
	};
	lorebookEntryCount: number;
	avatarSpeechTier: NctSpeechTier;
	voiceId?: string;
}

export function isSafeStageAssetPath(_path: string | undefined): _path is string {
	return false;
}

export function createNctStageState(
	_pkg: InspectedNctPackage,
	_card: NaiaCharacterCard,
): NctStageState {
	throw new Error("createNctStageState not implemented");
}

export function selectNctScene(
	_state: NctStageState,
	_sceneId: string | null,
): NctSceneSwitchResult {
	throw new Error("selectNctScene not implemented");
}

export function matchSceneByKeywords(
	_state: NctStageState,
	_text: string,
): string | null {
	throw new Error("matchSceneByKeywords not implemented");
}

export function buildNctAppContextPayload(
	_state: NctStageState,
	_card: NaiaCharacterCard,
): NctAppContextPayload {
	throw new Error("buildNctAppContextPayload not implemented");
}
