import type { NaiaCardScene, NaiaCharacterCard } from "./naia-card-schema";
import type {
	InspectedNctPackage,
	NctAudioPreset,
	NctAvatarRef,
	NctSpeechTier,
} from "./nct-package";

export const ALLOWED_STAGE_ASSET_EXTENSIONS: ReadonlySet<string> = new Set([
	".nva",
	".png",
	".jpg",
	".jpeg",
	".webp",
	".mp4",
	".webm",
	".ogg",
	".mp3",
	".wav",
]);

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

function hasControlChar(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

/**
 * Validates that a stage asset path (background, BGM, or embedded avatar) is a
 * safe relative path with an allowed media/avatar extension.
 * Fail-closed against path traversal (`..`), leading slashes, backslashes,
 * drive letters/URI schemes (`:`), control/NUL characters, and disallowed extensions.
 */
export function isSafeStageAssetPath(path: string | undefined): path is string {
	if (typeof path !== "string" || path.length === 0) return false;
	if (path.trim() !== path) return false;
	if (
		hasControlChar(path) ||
		path.startsWith("/") ||
		path.startsWith("~") ||
		path.includes("\\") ||
		path.includes(":") ||
		path.includes("..")
	) {
		return false;
	}
	const segments = path.split("/");
	for (const seg of segments) {
		if (seg === "" || seg === "." || seg === "..") {
			return false;
		}
	}
	const basename = segments[segments.length - 1];
	const dotIdx = basename.lastIndexOf(".");
	if (dotIdx <= 0) return false;
	const ext = basename.slice(dotIdx).toLowerCase();
	return ALLOWED_STAGE_ASSET_EXTENSIONS.has(ext);
}

function sanitizeKeywords(keywords: readonly string[] | undefined): string[] {
	if (!keywords) return [];
	const out: string[] = [];
	for (const raw of keywords) {
		if (typeof raw !== "string") continue;
		const trimmed = raw.trim();
		if (trimmed.length > 0) {
			out.push(trimmed);
		}
	}
	return out;
}

function cloneAudioPreset(
	preset: NctAudioPreset | undefined,
): NctAudioPreset | undefined {
	if (!preset) return undefined;
	const safeBgmPath = isSafeStageAssetPath(preset.bgm_path)
		? preset.bgm_path
		: undefined;
	return {
		...(preset.voice_id !== undefined ? { voice_id: preset.voice_id } : {}),
		...(preset.speech_rate !== undefined
			? { speech_rate: preset.speech_rate }
			: {}),
		...(preset.pitch !== undefined ? { pitch: preset.pitch } : {}),
		...(safeBgmPath !== undefined ? { bgm_path: safeBgmPath } : {}),
		...(preset.bgm_volume !== undefined
			? { bgm_volume: preset.bgm_volume }
			: {}),
		...(preset.bgm_loop !== undefined ? { bgm_loop: preset.bgm_loop } : {}),
	};
}

function cloneAvatarBinding(
	avatar: NctStageAvatarBinding,
): NctStageAvatarBinding {
	return {
		mode: avatar.mode,
		speechTier: avatar.speechTier,
		...(avatar.embeddedPath !== undefined
			? { embeddedPath: avatar.embeddedPath }
			: {}),
		...(avatar.remoteRef !== undefined
			? { remoteRef: { ...avatar.remoteRef } }
			: {}),
	};
}

function cloneScene(scene: NctStageScene): NctStageScene {
	return {
		id: scene.id,
		name: scene.name,
		description: scene.description,
		...(scene.backgroundPath !== undefined
			? { backgroundPath: scene.backgroundPath }
			: {}),
		...(scene.bgmPath !== undefined ? { bgmPath: scene.bgmPath } : {}),
		triggerKeywords: [...scene.triggerKeywords],
	};
}

function resolveAvatarBinding(pkg: InspectedNctPackage): NctStageAvatarBinding {
	const manifestAvatar = pkg.manifest.avatar;
	const manifestAvatarRef = pkg.manifest.avatar_ref;

	if (
		!pkg.requiresRemoteAvatarDownload &&
		manifestAvatar &&
		isSafeStageAssetPath(manifestAvatar.path)
	) {
		return {
			mode: "embedded",
			speechTier: manifestAvatar.speech_tier,
			embeddedPath: manifestAvatar.path,
		};
	}

	if (manifestAvatarRef) {
		return {
			mode: "remote",
			speechTier: manifestAvatarRef.speech_tier,
			remoteRef: { ...manifestAvatarRef },
		};
	}

	if (manifestAvatar && isSafeStageAssetPath(manifestAvatar.path)) {
		return {
			mode: "embedded",
			speechTier: manifestAvatar.speech_tier,
			embeddedPath: manifestAvatar.path,
		};
	}

	return {
		mode: "embedded",
		speechTier: manifestAvatar?.speech_tier ?? "light",
	};
}

function mergeStageScenes(
	pkg: InspectedNctPackage,
	card: NaiaCharacterCard,
): NctStageScene[] {
	const cardSceneById = new Map<string, NaiaCardScene>();
	for (const scene of card.world.scenes) {
		const id = scene.id.trim();
		if (id.length > 0 && !cardSceneById.has(id)) {
			cardSceneById.set(id, scene);
		}
	}

	const merged: NctStageScene[] = [];
	const seenIds = new Set<string>();

	for (const mScene of pkg.manifest.scenes) {
		const id = mScene.id.trim();
		if (id.length === 0 || seenIds.has(id)) continue;
		seenIds.add(id);

		const cardMatch = cardSceneById.get(id);
		const rawBg =
			mScene.background !== undefined
				? mScene.background
				: cardMatch?.background_ref;
		const rawBgm = mScene.bgm !== undefined ? mScene.bgm : cardMatch?.bgm_ref;
		const safeBg = isSafeStageAssetPath(rawBg) ? rawBg : undefined;
		const safeBgm = isSafeStageAssetPath(rawBgm) ? rawBgm : undefined;
		const triggerKeywords =
			mScene.trigger_keywords !== undefined
				? sanitizeKeywords(mScene.trigger_keywords)
				: sanitizeKeywords(cardMatch?.trigger_keywords);

		merged.push({
			id,
			name: mScene.name.trim() || id,
			description: cardMatch?.description ?? "",
			...(safeBg !== undefined ? { backgroundPath: safeBg } : {}),
			...(safeBgm !== undefined ? { bgmPath: safeBgm } : {}),
			triggerKeywords,
		});
	}

	for (const cScene of card.world.scenes) {
		const id = cScene.id.trim();
		if (id.length === 0 || seenIds.has(id)) continue;
		seenIds.add(id);

		const safeBg = isSafeStageAssetPath(cScene.background_ref)
			? cScene.background_ref
			: undefined;
		const safeBgm = isSafeStageAssetPath(cScene.bgm_ref)
			? cScene.bgm_ref
			: undefined;

		merged.push({
			id,
			name: cScene.name.trim() || id,
			description: cScene.description,
			...(safeBg !== undefined ? { backgroundPath: safeBg } : {}),
			...(safeBgm !== undefined ? { bgmPath: safeBgm } : {}),
			triggerKeywords: sanitizeKeywords(cScene.trigger_keywords),
		});
	}

	return merged;
}

export function createNctStageState(
	pkg: InspectedNctPackage,
	card: NaiaCharacterCard,
): NctStageState {
	const defaultBackgroundPath = isSafeStageAssetPath(
		pkg.manifest.default_background,
	)
		? pkg.manifest.default_background
		: undefined;
	const defaultBgmPath = isSafeStageAssetPath(pkg.audioPreset?.bgm_path)
		? pkg.audioPreset.bgm_path
		: undefined;
	const audioPreset = cloneAudioPreset(pkg.audioPreset);

	return {
		themeId: pkg.manifest.id,
		themeName: pkg.manifest.name,
		themeVersion: pkg.manifest.version,
		...(defaultBackgroundPath !== undefined ? { defaultBackgroundPath } : {}),
		...(defaultBgmPath !== undefined ? { defaultBgmPath } : {}),
		activeSceneId: null,
		...(defaultBackgroundPath !== undefined
			? { activeBackgroundPath: defaultBackgroundPath }
			: {}),
		...(defaultBgmPath !== undefined ? { activeBgmPath: defaultBgmPath } : {}),
		avatar: resolveAvatarBinding(pkg),
		...(audioPreset !== undefined ? { audioPreset } : {}),
		scenes: mergeStageScenes(pkg, card),
	};
}

function buildUpdatedState(
	state: NctStageState,
	activeSceneId: string | null,
	activeBackgroundPath: string | undefined,
	activeBgmPath: string | undefined,
): NctStageState {
	const audioPreset = cloneAudioPreset(state.audioPreset);
	return {
		themeId: state.themeId,
		themeName: state.themeName,
		themeVersion: state.themeVersion,
		...(state.defaultBackgroundPath !== undefined
			? { defaultBackgroundPath: state.defaultBackgroundPath }
			: {}),
		...(state.defaultBgmPath !== undefined
			? { defaultBgmPath: state.defaultBgmPath }
			: {}),
		activeSceneId,
		...(activeBackgroundPath !== undefined ? { activeBackgroundPath } : {}),
		...(activeBgmPath !== undefined ? { activeBgmPath } : {}),
		avatar: cloneAvatarBinding(state.avatar),
		...(audioPreset !== undefined ? { audioPreset } : {}),
		scenes: state.scenes.map(cloneScene),
	};
}

export function selectNctScene(
	state: NctStageState,
	sceneId: string | null,
): NctSceneSwitchResult {
	const safeDefaultBg = isSafeStageAssetPath(state.defaultBackgroundPath)
		? state.defaultBackgroundPath
		: undefined;
	const safeDefaultBgm = isSafeStageAssetPath(state.defaultBgmPath)
		? state.defaultBgmPath
		: undefined;

	if (sceneId === null) {
		const changed =
			state.activeSceneId !== null ||
			state.activeBackgroundPath !== safeDefaultBg ||
			state.activeBgmPath !== safeDefaultBgm;
		return {
			ok: true,
			state: buildUpdatedState(state, null, safeDefaultBg, safeDefaultBgm),
			changed,
		};
	}

	const target = state.scenes.find((s) => s.id === sceneId);
	if (!target) {
		return { ok: false, code: "NCT_SCENE_NOT_FOUND" };
	}

	const nextBg = isSafeStageAssetPath(target.backgroundPath)
		? target.backgroundPath
		: safeDefaultBg;
	const nextBgm = isSafeStageAssetPath(target.bgmPath)
		? target.bgmPath
		: safeDefaultBgm;
	const changed =
		state.activeSceneId !== target.id ||
		state.activeBackgroundPath !== nextBg ||
		state.activeBgmPath !== nextBgm;

	return {
		ok: true,
		state: buildUpdatedState(state, target.id, nextBg, nextBgm),
		changed,
	};
}

export function matchSceneByKeywords(
	state: NctStageState,
	text: string,
): string | null {
	if (typeof text !== "string" || text.trim().length === 0) {
		return null;
	}
	const normalizedText = text.toLowerCase();
	for (const scene of state.scenes) {
		for (const rawKeyword of scene.triggerKeywords) {
			const keyword = rawKeyword.trim().toLowerCase();
			if (keyword.length === 0) continue;
			if (normalizedText.includes(keyword)) {
				return scene.id;
			}
		}
	}
	return null;
}

export function buildNctAppContextPayload(
	state: NctStageState,
	card: NaiaCharacterCard,
): NctAppContextPayload {
	const activeScene =
		state.activeSceneId !== null
			? (state.scenes.find((s) => s.id === state.activeSceneId) ?? null)
			: null;
	const voiceId =
		typeof state.audioPreset?.voice_id === "string" &&
		state.audioPreset.voice_id.trim().length > 0
			? state.audioPreset.voice_id.trim()
			: undefined;

	return {
		source: "nct-stage",
		themeId: state.themeId,
		themeName: state.themeName,
		characterName: card.meta.name,
		activeSceneId: activeScene ? activeScene.id : null,
		activeSceneName: activeScene ? activeScene.name : null,
		activeSceneDescription: activeScene ? activeScene.description : "",
		personaSummary: {
			description: card.persona.description,
			personality: card.persona.personality,
			scenario: card.persona.scenario,
			firstMessage: card.persona.first_message,
			systemPrompt: card.persona.system_prompt,
		},
		lorebookEntryCount: card.world.lorebook_entries.length,
		avatarSpeechTier: state.avatar.speechTier,
		...(voiceId !== undefined ? { voiceId } : {}),
	};
}
