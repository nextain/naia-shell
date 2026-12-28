import { ShellIcon } from "./ShellIcon";
import { openShellStudioCreator } from "../apps/discover/creation";
import { useEffect, useRef, useState } from "react";
import { subscribeLocalBridgeWebFs } from "../lib/web-runtime/web-fs";
import "./SettingsRedesign1219.css";
import { ThemePreviewArtwork } from "./ThemePreviewArtwork";
import type { NaiaZipImportResult } from "../lib/naia-theme-import";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "../lib/web-runtime/web-nva-archive";
import { useChatStore } from "../stores/chat";
import { useAppStore } from "../stores/app";
import {
	MAX_CARD_FILE_BYTES,
	type NormalizedCharacterCard,
	type NormalizedLorebookEntry,
	createCharacterCardV2,
	parseCharacterCardBytes,
} from "../apps/charcard/card-parser";
import { charCardText } from "../apps/charcard/locales/messages";
import {
	type CardEditableFieldKey,
	type CardEditablePatch,
	type CharacterTheme,
	type SavedCharacterCard,
	CARD_LIBRARY_MAX_BYTES,
	CARD_PERSONA_CARD_ID_KEY,
	CARD_PERSONA_KEY,
	KIOSK_JINA_CARD_ID,
	KIOSK_JINA_SAVED_CARD,
	KIOSK_JINA_THEME,
	extractCardAvatarImageUrl,
	getModifiedCardFields,
	libraryCard,
	readCharacterLibrary,
	mergeCharacterCard,
	characterCardPatch,
	characterCardPngPreview,
	encodeUtf8Base64,
	readCharacterThemes,
	restoreOriginalCard,
	updateNormalizedCard,
} from "../lib/character-theme";
import {
	CARD_VOICE_KEY,
	USER_AGENT_NAME_KEY,
	syncEffectivePersona,
	withoutPersonaOverwrite,
} from "../lib/effective-persona";
import { parseNaiaThemeImport } from "../lib/naia-theme-import";
import {
	NAIA_WEB_BASE_URL,
	loadConfig,
	saveConfig,
	type AppConfig,
} from "../lib/config";
import { getLocale, t } from "../lib/i18n";
import { THEME_PREVIEW_FALLBACK_LLM } from "../lib/llm/model-defaults";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { Logger } from "../lib/logger";
import { naiaWebUrl } from "../lib/naia-instance-urls";
import {
	WEB_DEFAULT_VRM,
	WEB_VRM_ASSETS,
	isTauriDesktopHost,
	isWebMode,
	resolveWebPublicAssetUrl,
	usesWebAgentCore,
} from "../lib/web-runtime/web-assets";
import { isWebAuthenticated } from "../lib/web-runtime/web-auth";
import { openWebLoginPrompt } from "../lib/web-runtime/web-login-prompt";
import {
	type IntentCommitOptions,
	buildSelectionTargetKeys,
	claimStudioHandoffSeq,
	recordUserSelectionIntentSync,
} from "../lib/web-runtime/studio-handoff-intent";
import { scaledFontSize } from "../lib/ui-font-scale";

export function buildStudioThemeCreateUrl(
	card?: NormalizedCharacterCard | null,
): string {
	const base = naiaWebUrl(`${getLocale()}/studio/nva/create`, NAIA_WEB_BASE_URL);
	const params = new URLSearchParams({
		source: "shell",
		format: "naia",
	});
	const name = card?.name?.trim();
	if (name) {
		params.set("personaName", name.slice(0, 80));
	}
	const summary = (card?.description || card?.personality || "").trim();
	if (summary) {
		params.set("personaSummary", summary.slice(0, 240));
	}
	return `${base}?${params.toString()}`;
}

const CHARACTER_CARD_SOURCES = [
	{ name: "RisuRealm", href: "https://realm.risuai.net/" },
	{ name: "아카라이브 AI 채팅", href: "https://arca.live/b/characterai" },
	{ name: "Chub.ai", href: "https://chub.ai/" },
] as const;

export interface AppliedCardRole {
	id: string;
	persona: string;
}

export type CharacterThemeSettingsMode = "all" | "cards" | "themes";

interface Props {
	config: AppConfig;
	currentTheme: Omit<CharacterTheme, "id" | "name" | "version">;
	mode?: CharacterThemeSettingsMode;
	onCard: (
		patch: Partial<AppConfig>,
		theme?: CharacterTheme,
		cardRole?: AppliedCardRole | null,
		intent?: IntentCommitOptions,
	) => Promise<void>;
	onCardEdit?: (
		patch: Partial<AppConfig>,
		cardRole?: AppliedCardRole | null,
	) => void;
	/** 카드 해제·삭제: config.json persona·agentName 을 사용자 값으로 되돌린다. */
	onRelease?: (intent?: IntentCommitOptions) => Promise<void>;
	onTheme: (theme: CharacterTheme, extra?: Partial<AppConfig>, intent?: IntentCommitOptions) => Promise<void>;
	onSaveThemes: (themes: CharacterTheme[], intent?: IntentCommitOptions) => Promise<void>;
	onPreferences: (
		patch: Record<string, unknown>,
		intent?: IntentCommitOptions & { replaceLibrary?: boolean; replaceThemes?: boolean },
	) => Promise<void>;
	onOpenAvatarTab?: () => void;
}

export function CharacterThemeSettings({
	config,
	currentTheme,
	mode = "all",
	onCard,
	onCardEdit,
	onRelease,
	onTheme,
	onSaveThemes,
	onPreferences,
	onOpenAvatarTab,
}: Props) {
	const streaming = useChatStore((state) => state.isStreaming);
	const webCards = usesWebAgentCore() && !isKioskDemo();
	const showCards = mode !== "themes";
	const showThemes = mode !== "cards";
	const fileInputRef = useRef<HTMLInputElement>(null);
	const msg = (key: Parameters<typeof charCardText>[0]) => charCardText(key, undefined, getLocale());

	const [library, setLibrary] = useState<SavedCharacterCard[]>(() => {
		const parsed = readCharacterLibrary(config?.uiPreferences?.b2cCardLibrary);
		if (
			parsed.length === 0 &&
			isKioskDemo() &&
			config?.uiPreferences?.b2cCardLibrary === undefined
		) {
			return [KIOSK_JINA_SAVED_CARD];
		}
		return parsed;
	});
	const initialActiveId =
		typeof config?.uiPreferences?.b2cActiveCardId === "string"
			? config.uiPreferences.b2cActiveCardId
			: isKioskDemo() && config?.uiPreferences?.b2cCardLibrary === undefined
				? KIOSK_JINA_CARD_ID
				: "";
	const initialCard = library.find((c) => c.id === initialActiveId);
	const [card, setCard] = useState<NormalizedCharacterCard | null>(() =>
		initialCard ? libraryCard(initialCard) : null,
	);
	const [originalCard, setOriginalCard] =
		useState<NormalizedCharacterCard | null>(() => {
			if (!initialCard) return null;
			const parsed = libraryCard(initialCard);
			return restoreOriginalCard(
				initialCard.sourceBase64,
				parsed,
				initialCard.id,
			);
		});
	const [cardId, setCardId] = useState(initialCard?.id ?? "");
	const [source, setSource] = useState({
		sourceName: initialCard?.sourceName ?? "",
		sourceBase64: initialCard?.sourceBase64 ?? "",
	});
	const [greetingAutoplay, setGreetingAutoplay] = useState(
		config?.uiPreferences?.b2cGreetingAutoplay !== false,
	);
	const [includeScenario, setIncludeScenario] = useState(
		config?.uiPreferences?.b2cIncludeScenario !== false,
	);
	const [busy, setBusy] = useState(false);
	const busyRef = useRef(false);
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const [name, setName] = useState("");
	const [themes, setThemes] = useState<CharacterTheme[]>(() => {
		const parsed = readCharacterThemes(config?.uiPreferences?.b2cNvaThemes);
		if (
			parsed.length === 0 &&
			isKioskDemo() &&
			config?.uiPreferences?.b2cNvaThemes === undefined
		) {
			return [KIOSK_JINA_THEME];
		}
		return parsed;
	});
	// SP-K: `.naia` ZIP 가져오기와 적용을 분리한다. 가져온 직후에는 목록에
	// 넣지도 적용하지도 않고, 포함 범위(인물·배경·목소리·동봉 카드)만 미리
	// 보여 준다. 명시적 확인 뒤에만 저장·적용한다.
	interface PendingNaiaZip {
		savedTheme?: CharacterTheme;
		parsed: NaiaZipImportResult;
		themeName: string;
		nvaFilename: string;
		backgroundCount: number;
		hasVoiceRef: boolean;
		cardName: string | null;
		cardFilename: string | null;
	}
	const [pendingNaia, setPendingNaia] = useState<PendingNaiaZip | null>(null);
	const [themeId, setThemeId] = useState(initialCard?.themeId ?? "");
	// 기본 페르소나 → 캐릭터 카드(접힘) → 테마(접힘) 순서. 첫 사용자는 펼치지 않는다.
	const [cardOpen, setCardOpen] = useState(false);
	const [themeOpen, setThemeOpen] = useState(false);
	// FS 전환·설정 에셋 변경·config 재하이드레이션에 테마·카드 목록을 다시 읽는다.
	useEffect(() => {
		const resyncFromConfig = (): void => {
			const latest = loadConfig();
			setLibrary(readCharacterLibrary(latest?.uiPreferences?.b2cCardLibrary));
			setThemes(readCharacterThemes(latest?.uiPreferences?.b2cNvaThemes));
		};
		const unsubscribe = subscribeLocalBridgeWebFs(resyncFromConfig);
		window.addEventListener("naia-config-changed", resyncFromConfig);
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, resyncFromConfig);
		return () => {
			unsubscribe();
			window.removeEventListener("naia-config-changed", resyncFromConfig);
			window.removeEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, resyncFromConfig);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	const themeFileInputRef = useRef<HTMLInputElement>(null);
	const themeSectionRef = useRef<HTMLDetailsElement>(null);
	const themeImportButtonRef = useRef<HTMLButtonElement>(null);
	const pendingPreviewRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!pendingNaia) return;
		const preview = pendingPreviewRef.current;
		if (!preview) return;
		if (typeof preview.scrollIntoView === "function") {
			preview.scrollIntoView({ block: "start" });
		}
		preview.focus({ preventScroll: true });
	}, [pendingNaia]);

	useEffect(() => {
		// 카드 앱의 '캐릭터 테마 가져오기'는 실제 가져오기 동작에 초점을 맞춘다.
		// 허용된 호스트 딥링크에서만 오며, 닫힌 테마 묶음을 열고 가져오기 단추로
		// 초점을 옮긴 뒤 같은 카드로 돌아갈 수 있게 복귀 앱은 남긴다.
		let timer = 0;
		try {
			const state = useAppStore.getState();
			if (state.requestedSettingsFocus !== "theme-import") return;
			setThemeOpen(true);
			const focusImport = () => {
				const button = themeImportButtonRef.current;
				button?.scrollIntoView?.({ block: "center" });
				button?.focus({ preventScroll: true });
			};
			queueMicrotask(focusImport);
			timer = window.setTimeout(focusImport, 80);
			state.setRequestedSettingsFocus(null);
		} catch {
			// 설정 화면을 직접 연 경우에는 아무 것도 하지 않는다.
		}
		return () => {
			if (timer) window.clearTimeout(timer);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	function openThemeSection() {
		setThemeOpen(true);
		// details가 열린 뒤에 이동한다.
		requestAnimationFrame(() => {
			themeSectionRef.current?.scrollIntoView?.({
				behavior: "smooth",
				block: "start",
			});
		});
	}
	const preview = card
		? characterCardPatch(card, config?.userName, getLocale())
		: null;
	const modifiedFields =
		card && originalCard
			? getModifiedCardFields(card, originalCard)
			: new Set<CardEditableFieldKey>();
	const vrm = WEB_VRM_ASSETS.find(({ url }) => config?.vrmModel === url);
	const fallbackAvatar = resolveWebPublicAssetUrl((vrm?.url ?? WEB_DEFAULT_VRM).replace(/\.vrm$/i, ".webp"));
	const cardImage = (value: NormalizedCharacterCard | null, sourceBase64: string) => {
		const avatar = extractCardAvatarImageUrl(value);
		if (!webCards) return avatar;
		return characterCardPngPreview(sourceBase64) ?? (avatar ? resolveWebPublicAssetUrl(avatar) : fallbackAvatar);
	};
	const avatarImageUrl = cardImage(card, source.sourceBase64);

	function selectCard(saved?: SavedCharacterCard) {
		const parsed = saved ? libraryCard(saved) : null;
		setCardId(saved?.id ?? "");
		setCard(parsed);
		setOriginalCard(saved && parsed ? restoreOriginalCard(saved.sourceBase64, parsed, saved.id) : null);
		setThemeId(saved?.themeId ?? "");
		setSource({ sourceName: saved?.sourceName ?? "", sourceBase64: saved?.sourceBase64 ?? "" });
	}

	function openDraft(next: NormalizedCharacterCard, sourceName: string, sourceBase64: string) {
		setCardId("");
		setCard(next);
		setOriginalCard(structuredClone(next));
		setThemeId("");
		setSource({ sourceName, sourceBase64 });
	}

	function syncEditedCardState(
		nextCard: NormalizedCharacterCard,
		baseOriginal: NormalizedCharacterCard,
	) {
		setCard(nextCard);
		const nextPreview = characterCardPatch(
			nextCard,
			config?.userName,
			getLocale(),
		);
		const nextLibrary = cardId
			? library.map((item) =>
					item.id === cardId
						? {
								...item,
								name: nextCard.name,
								rawJson: nextCard.rawJson,
								greeting: nextPreview.greeting,
							}
						: item,
				)
			: library;
		if (cardId) {
			setLibrary(nextLibrary);
		}
		const currentCfg =
			loadConfig() ??
			config ??
			({ ...THEME_PREVIEW_FALLBACK_LLM, apiKey: "" } as AppConfig);
		const activeId =
			currentCfg?.uiPreferences?.b2cActiveCardId ?? initialActiveId;
		// 카드 편집 중에도 사용자 페르소나 칸은 그대로 둔다. 활성 카드의
		// 역할만 별도 값으로 갱신한다.
		if (cardId && cardId === activeId) {
			if (usesWebAgentCore()) {
				recordUserSelectionIntentSync(
					buildSelectionTargetKeys({ cardId, themeId, name: nextCard.name }),
					{ updateActive: true },
				);
			}
			const cardEditDelta = {
				b2cCardLibrary: nextLibrary,
				b2cActiveCardId: cardId,
				[CARD_PERSONA_KEY]: nextPreview.patch.persona,
				[CARD_PERSONA_CARD_ID_KEY]: cardId,
			};
			const nextUiPrefs = {
				...currentCfg?.uiPreferences,
				...cardEditDelta,
			};
			// 카드 글을 고쳐도 config.json persona 는 새 카드 역할로 맞춘다.
			const synced = syncEffectivePersona({
				...currentCfg,
				...withoutPersonaOverwrite(nextPreview.patch),
				uiPreferences: nextUiPrefs,
			} as AppConfig);
			const patch: Partial<AppConfig> = {
				...withoutPersonaOverwrite(nextPreview.patch),
				persona: synced.persona,
				uiPreferences: synced.uiPreferences,
			};
			saveConfig({
				...currentCfg,
				...patch,
			});
			onCardEdit?.(
				{
					...patch,
					uiPreferences: {
						...cardEditDelta,
						...(synced.uiPreferences?.b2cUserPersona !== undefined &&
						currentCfg?.uiPreferences?.b2cUserPersona === undefined
							? { b2cUserPersona: synced.uiPreferences.b2cUserPersona }
							: {}),
					},
				},
				{
					id: cardId,
					persona: nextPreview.patch.persona,
				},
			);
		}
		void baseOriginal;
	}

	function handleFieldPatch(patch: CardEditablePatch) {
		if (!card) return;
		const baseOrig = originalCard ?? card;
		const nextCard = updateNormalizedCard(card, patch, baseOrig);
		syncEditedCardState(nextCard, baseOrig);
	}

	function handleRevertOriginal() {
		if (!card || !originalCard) return;
		const restored = structuredClone(originalCard);
		syncEditedCardState(restored, restored);
		setStatus(t("hardkoG1a.card.restored"));
	}

	function renderModifiedBadge(field: CardEditableFieldKey) {
		if (!modifiedFields.has(field)) return null;
		return (
			<span
				className="charcard-modified-badge"
				data-testid={`card-modified-${field}`}
				style={{
					marginLeft: 6,
					padding: "1px 6px",
					borderRadius: 999,
					fontSize: scaledFontSize(11),
					fontWeight: 600,
					background: "rgba(96, 165, 250, 0.18)",
					color: "#93c5fd",
				}}
			>
				{t("hardkoG1a.card.modified")}
			</span>
		);
	}

	async function run(action: () => Promise<void>) {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setError("");
		setStatus("");
		Logger.debug("CharacterThemeSettings", "start settings action");
		try {
			await action();
		} catch (cause) {
			if (usesWebAgentCore() && cause instanceof Error && cause.message === "nva_clip_timeout") {
				setError(t("settings.webAssetNvaTimeout"));
			} else {
				setError(t("characterTheme.applyFailed"));
			}
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	}

	// `.naia` 테마 파일 가져오기 (웹·데스크톱 이중 흐름).
	// ZIP 매직(`PK\x03\x04`)이면 `@naia/character-player` 단일 원본 파서로
	// 풀어 웹은 OPFS(`nva-files`·`background`·`voice-ref/`)에, 데스크톱은
	// `import_naia_theme_asset` IPC(`nva`·`background`·`voice-ref`)에 적재한
	// 뒤 반환된 실제 파일명으로 `CharacterTheme`을 저장한다. 그 외 바이트는
	// 레거시 JSON(`CharacterTheme`)으로 기존 그대로 읽는다(100% 하위 호환).
	// 카드가 들어 있으면 보관함에 넣기만 하고 자동 적용하지 않으므로 사용자
	// 기본 `persona`를 덮어쓰지 않는다.
	async function importThemeFile(file: File | null) {
		if (!file) return;
		await run(async () => {
			const bytes = new Uint8Array(await file.arrayBuffer());
			const { hasNaiaZipMagic } = await import("../lib/naia-theme-import");
			if (hasNaiaZipMagic(bytes)) {
				await importNaiaZipBundle(bytes);
				return;
			}
			const text = new TextDecoder().decode(bytes);
			const withIds = (value: unknown): unknown[] => {
				const list = Array.isArray(value) ? value : [value];
				return list.map((item) =>
					item && typeof item === "object" && !Array.isArray(item) &&
						(typeof (item as Record<string, unknown>).id !== "string" ||
							!((item as Record<string, unknown>).id as string).trim())
						? { ...(item as Record<string, unknown>), id: crypto.randomUUID() }
						: item,
				);
			};
			const { themes: imported, skipped, reasons } = parseNaiaThemeImport(
				text,
				(value) => readCharacterThemes(withIds(value)),
			);
			if (imported.length === 0) {
				setError(
					reasons.includes("invalid_json")
						? t("characterTheme.naiaImportInvalid")
						: t("characterTheme.naiaImportEmpty"),
				);
				return;
			}
			const merged = [...themes];
			const seen = new Set(merged.map((theme) => theme.id));
			let added = 0;
			let dropped = 0;
			for (const theme of imported) {
				if (merged.length >= 30 || seen.has(theme.id)) {
					dropped += 1;
					continue;
				}
				seen.add(theme.id);
				merged.push(theme);
				added += 1;
			}
			const totalSkipped = skipped + dropped;
			if (added === 0) {
				setError(t("characterTheme.naiaImportEmpty"));
				return;
			}
			await onSaveThemes(merged);
			setThemes(merged);
			setStatus(
				totalSkipped > 0
					? t("characterTheme.naiaImportPartial", { added, skipped: totalSkipped })
					: t("characterTheme.naiaImportOk", { added }),
			);
		});
	}

	async function importNaiaZipBundle(bytes: Uint8Array) {
		// 1단계: 파싱만 하고 저장·적용하지 않는다. 포함 범위를 미리 보여 준다.
		if (themes.length >= 30) {
			setError(t("characterTheme.naiaImportEmpty"));
			return;
		}
		const { parseNaiaZipImport } = await import("../lib/naia-theme-import");
		let parsed: Awaited<ReturnType<typeof parseNaiaZipImport>>;
		try {
			parsed = await parseNaiaZipImport(bytes);
		} catch {
			setError(t("characterTheme.naiaImportInvalid"));
			return;
		}
		let cardName: string | null = null;
		const cardData = parsed.characterCardData;
		if (cardData && typeof cardData === "object" && !Array.isArray(cardData)) {
			const rawName = (cardData as Record<string, unknown>).name;
			if (typeof rawName === "string" && rawName.trim()) {
				cardName = rawName.trim().slice(0, 80);
			} else {
				const data = (cardData as Record<string, unknown>).data;
				if (data && typeof data === "object" && !Array.isArray(data)) {
					const nested = (data as Record<string, unknown>).name;
					if (typeof nested === "string" && nested.trim()) {
						cardName = nested.trim().slice(0, 80);
					}
				}
			}
		}
		setPendingNaia({
			parsed,
			themeName: parsed.theme.name,
			nvaFilename: parsed.nvaFilename,
			backgroundCount: parsed.backgrounds.length,
			hasVoiceRef: Boolean(parsed.voiceRef || parsed.theme.ttsVoice.trim()),
			cardName,
			cardFilename: parsed.characterCardFilename ?? null,
		});
		setStatus("");
	}

	async function confirmPendingNaiaBundle() {
		const pending = pendingNaia;
		if (!pending) return;

		async function applySavedTheme(theme: CharacterTheme) {
			await onTheme(theme);
			setThemeId(theme.id);
			setPendingNaia(null);
			setStatus(t("characterTheme.naiaImportOk", { added: 1 }));
		}
		// If activation failed after saving, retry the saved item. Do not
		// import a second copy of its assets, card or library entry.
		if (pending.savedTheme) return applySavedTheme(pending.savedTheme);
		const { buildNaiaZipCharacterTheme } = await import(
			"../lib/naia-theme-import"
		);
		const { parsed } = pending;
		if (themes.length >= 30) {
			setError(t("characterTheme.naiaImportEmpty"));
			return;
		}
		const seenIds = new Set(themes.map((theme) => theme.id));
		const themeId = seenIds.has(parsed.theme.id)
			? crypto.randomUUID()
			: parsed.theme.id;
		let stored: {
			nvaModel: string;
			backgroundFiles: string[];
			voiceRef?: string;
		};
		if (isTauriDesktopHost()) {
			const { importNaiaZipAssetsViaTauri } = await import(
				"../lib/naia-theme-import"
			);
			const { invoke } = await import("@tauri-apps/api/core");
			const { getAdkPath } = await import("../lib/adk-store");
			const adkPath = getAdkPath();
			if (!adkPath) throw new Error("adk path missing");
			stored = await importNaiaZipAssetsViaTauri(parsed, {
				adkPath,
				invoke,
			});
		} else {
			const { scopedNctBackgroundFilename } = await import(
				"../lib/nct-bundle"
			);
			const { scopedVoiceRefFilename } = await import(
				"../lib/studio-embedded-apply"
			);
			const { importWebSettingsAsset } = await import(
				"../lib/web-runtime/web-settings-assets"
			);
			const { writeVoiceRefToOpfs } = await import(
				"../lib/web-runtime/web-studio-handoff"
			);
			const nvaOpfs = await importWebSettingsAsset(
				"nva-files",
				new File([new Uint8Array(parsed.nvaBytes)], parsed.nvaFilename, {
					type: "application/octet-stream",
				}),
			);
			const backgroundFiles: string[] = [];
			for (const bg of parsed.backgrounds) {
				const scoped = scopedNctBackgroundFilename(themeId, bg.file);
				const mime = bg.mediaType === "video" ? "video/mp4" : "image/webp";
				await importWebSettingsAsset(
					"background",
					new File([new Uint8Array(bg.bytes)], scoped, { type: mime }),
				);
				backgroundFiles.push(scoped);
			}
			let voiceRef: string | undefined;
			if (parsed.voiceRef) {
				const scopedVoice = scopedVoiceRefFilename(
					themeId,
					parsed.voiceRef.filename,
				);
				if (!scopedVoice) throw new Error("invalid voice ref");
				voiceRef = await writeVoiceRefToOpfs(scopedVoice, parsed.voiceRef.bytes);
			}
			stored = {
				nvaModel: nvaOpfs.split("/").pop() ?? parsed.nvaFilename,
				backgroundFiles,
				...(voiceRef ? { voiceRef } : {}),
			};
		}
		const theme = buildNaiaZipCharacterTheme(parsed, { themeId, ...stored });
		if (readCharacterThemes([theme]).length !== 1) {
			throw new Error("invalid theme");
		}
		if (parsed.characterCardData && typeof parsed.characterCardData === "object") {
			try {
				const cardBytes = new TextEncoder().encode(
					JSON.stringify(parsed.characterCardData),
				);
				const cardParsed = await parseCharacterCardBytes(
					cardBytes,
					parsed.characterCardFilename ?? "character-card.json",
				);
				if (cardParsed.ok) {
					let binary = "";
					for (const byte of cardBytes) binary += String.fromCharCode(byte);
					const incoming: SavedCharacterCard = {
						version: 1,
						id: crypto.randomUUID(),
						name: cardParsed.card.name,
						rawJson: cardParsed.card.rawJson,
						greeting: cardParsed.card.first_mes,
						sourceName: parsed.characterCardFilename ?? "character-card.json",
						sourceBase64: btoa(binary),
						themeId,
					};
					const mergedCards = mergeCharacterCard(library, incoming).cards;
					setLibrary(mergedCards);
					await onPreferences({ b2cCardLibrary: mergedCards });
				}
			} catch {
				// 카드 보관 실패는 테마 저장을 막지 않는다.
			}
		}
		const merged = [...themes, theme];
		await onSaveThemes(merged);
		setThemes(merged);
		setPendingNaia({ ...pending, savedTheme: theme });
		await applySavedTheme(theme);
	}

	function cancelPendingNaiaBundle() {
		setError("");
		setPendingNaia(null);
	}

	async function applyCard() {
		if (!card || !preview) return;
		if (useChatStore.getState().isStreaming) throw new Error("chat in progress");
		const claimedSeq = usesWebAgentCore() ? await claimStudioHandoffSeq() : undefined;
		const existingSaved = cardId
			? (library.find((item) => item.id === cardId) ??
				readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary).find(
					(item) => item.id === cardId,
				))
			: undefined;
		const appliedSource = source.sourceBase64 ? source : {
			...source,
			sourceBase64: encodeUtf8Base64(JSON.stringify(card.rawJson)),
		};
		const incoming: SavedCharacterCard = {
			version: 1,
			id: cardId || crypto.randomUUID(),
			name: card.name,
			rawJson: card.rawJson,
			greeting: preview.greeting,
			...appliedSource,
			...(themeId ? { themeId } : {}),
			...(existingSaved?.assetId ? { assetId: existingSaved.assetId } : {}),
			...(existingSaved?.assetRevision
				? { assetRevision: existingSaved.assetRevision }
				: {}),
			...(existingSaved?.nvaUrl ? { nvaUrl: existingSaved.nvaUrl } : {}),
			...(existingSaved?.showcaseId
				? { showcaseId: existingSaved.showcaseId }
				: {}),
			...(existingSaved?.nvaModel ? { nvaModel: existingSaved.nvaModel } : {}),
		};
		const { card: saved, cards: next } = mergeCharacterCard(library, incoming);
		if (next.length > 30 || JSON.stringify(next).length > CARD_LIBRARY_MAX_BYTES)
			throw new Error("library limit");
		const selectedTheme = themes.find((theme) => theme.id === saved.themeId);
		const safeSavedNvaModel =
			typeof saved.nvaModel === "string" &&
			/^[a-zA-Z0-9_-]{1,96}(?:\.nva)?$/i.test(saved.nvaModel)
				? saved.nvaModel
				: undefined;
		const avatarPatch =
			!selectedTheme && safeSavedNvaModel
				? {
						avatarProvider: "naia-video-avatar" as const,
						nvaModel: safeSavedNvaModel,
					}
				: {};
		const targetKeys = buildSelectionTargetKeys({
			cardId: saved.id,
			themeId: selectedTheme?.id ?? saved.themeId,
			assetId: saved.assetId,
			showcaseId: saved.showcaseId,
			nvaUrl: saved.nvaUrl,
			name: saved.name,
		});
		useChatStore.setState({ characterTransitionPending: true });
		try {
			// 사용자 페르소나 칸은 덮어쓰지 않는다. 카드 역할은 별도 값으로만 둔다.
			await onCard({
				...withoutPersonaOverwrite(preview.patch),
				...avatarPatch,
				uiPreferences: {
					b2cCardLibrary: next,
					b2cActiveCardId: saved.id,
				},
			}, selectedTheme, { id: saved.id, persona: preview.patch.persona }, {
				claimedSeq,
				targetKeys,
				updateActive: true,
			});
			setLibrary(next);
			setCardId(saved.id);
			if (!source.sourceBase64) {
				setSource(appliedSource);
				setOriginalCard(structuredClone(card));
			}
			window.dispatchEvent(new Event("naia-character-new-conversation"));
		} finally {
			useChatStore.setState({ characterTransitionPending: false });
		}
		setStatus(t("characterTheme.cardApplied"));
	}

	const applyButton = (
		<button
			type="button"
			className="settings-save-btn"
			data-testid="charcard-apply-btn"
			disabled={busy || streaming || !card}
			onClick={() => void run(applyCard)}
		>
			{webCards ? msg("charcard.apply") : t("characterTheme.applyCard")}
		</button>
	);
	const fileInput = (
		<input
			id="character-card-file"
			ref={fileInputRef}
			type="file"
			accept=".png,.json"
			disabled={busy}
			hidden={webCards}
			style={{ maxWidth: "100%" }}
			onChange={(event) => {
				const file = event.target.files?.[0];
				event.target.value = "";
				if (!file) return;
				void run(async () => {
					if (file.size > MAX_CARD_FILE_BYTES) {
						setError(t("characterTheme.cardTooLarge"));
						return;
					}
					const bytes = new Uint8Array(await file.arrayBuffer());
					const parsed = await parseCharacterCardBytes(bytes);
					if (!parsed.ok) {
						setError(t("characterTheme.cardUnreadable"));
						return;
					}
					let binary = "";
					for (const byte of bytes) binary += String.fromCharCode(byte);
					openDraft(parsed.card, file.name, btoa(binary));
				});
			}}
		/>
	);

	const sectionLabel = !showThemes
		? t("characterTheme.cardsTitle")
		: !showCards
			? t("characterTheme.themesTitle")
			: t("characterTheme.sectionLabel");
	return (
		<section
			className="settings-field character-theme-settings"
			aria-label={sectionLabel}
			style={{ minWidth: 0, gridColumn: "1 / -1", overflowWrap: "anywhere" }}
		>
			{showCards && (
			<details
				data-testid="character-card-section"
				open={cardOpen}
				onToggle={(event) => setCardOpen(event.currentTarget.open)}
			>
				<summary>
					<h3 style={{ display: "inline" }}>
						{webCards
							? t("characterTheme.existingCardsTitle")
							: t("characterTheme.cardsTitle")}
					</h3>
				</summary>
			{webCards && (
				<div className="character-card-actions" aria-busy={busy}>
					<button
						type="button"
						className="voice-preview-btn"
						disabled={busy}
						onClick={() => {
							const next = createCharacterCardV2(msg("charcard.newName"));
							if (!next.ok) return;
							setError("");
							setStatus("");
							openDraft(next.card, "character.json", "");
						}}
					>
						{msg("charcard.createButton")}
					</button>
					<button
						type="button"
						className="voice-preview-btn"
						disabled={busy}
						onClick={() => fileInputRef.current?.click()}
					>
						{msg("charcard.importButton")}
					</button>
					{applyButton}
					{fileInput}
					{busy && <output>{t("characterTheme.working")}</output>}
					{status && <output>{status}</output>}
					{error && <p role="alert">{error}</p>}
				</div>
			)}
			<label>
				<input
					type="checkbox"
					data-ui-control="switch"
					checked={greetingAutoplay}
					disabled={busy}
					onChange={(event) => {
						const enabled = event.target.checked;
						setGreetingAutoplay(enabled);
						void run(async () => {
							try {
								await onPreferences({ b2cGreetingAutoplay: enabled });
							} catch (error) {
								setGreetingAutoplay(!enabled);
								throw error;
							}
						});
					}}
				/>
				{t("characterTheme.greetingAutoplay")}
			</label>
			<label>
				<input
					type="checkbox"
					data-ui-control="switch"
					checked={includeScenario}
					disabled={busy}
					data-testid="charcard-include-scenario"
					onChange={(event) => {
						const enabled = event.target.checked;
						setIncludeScenario(enabled);
						void run(async () => {
							try {
								await onPreferences({ b2cIncludeScenario: enabled });
							} catch (error) {
								setIncludeScenario(!enabled);
								throw error;
							}
						});
					}}
				/>
				{t("characterTheme.includeScenario")}
			</label>
			<p className="settings-hint">{t("characterTheme.cardHint")}</p>
			{webCards ? (
				<ul className="character-card-library" aria-label={t("characterTheme.cardLibrary")}>
					{library.map((item) => (
						<li key={item.id}>
							<button type="button" disabled={busy} aria-pressed={cardId === item.id} onClick={() => selectCard(item)}>
								<img
									src={cardImage(libraryCard(item), item.sourceBase64) ?? fallbackAvatar}
									alt=""
									onError={(event) => {
										if (event.currentTarget.getAttribute("src") !== fallbackAvatar)
											event.currentTarget.src = fallbackAvatar;
									}}
								/>
								<span>{item.name}</span>
							</button>
						</li>
					))}
				</ul>
			) : (
				<>
					<label htmlFor="saved-character-card">{t("characterTheme.cardLibrary")}</label>
					<select
						id="saved-character-card"
						value={cardId}
						disabled={busy}
						style={{ maxWidth: "100%" }}
						onChange={(event) => selectCard(library.find((item) => item.id === event.target.value))}
					>
						<option value="">{t("characterTheme.chooseSavedCard")}</option>
						{library.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
					</select>
				</>
			)}
			<p className="settings-hint">{t("characterTheme.libraryHint")}</p>
			<div
				className="character-card-sources"
				data-testid="character-card-sources"
			>
				<span className="character-card-sources__label">
					{t("characterTheme.cardSources")}
				</span>
				<div className="character-card-sources__links">
					{CHARACTER_CARD_SOURCES.map((item) => (
						<a
							key={item.href}
							className="character-card-sources__link"
							href={item.href}
							target="_blank"
							rel="noopener noreferrer"
							onClick={(event) => {
								if (!isTauriDesktopHost()) return;
								event.preventDefault();
								void import("@tauri-apps/plugin-opener")
									.then(({ openUrl }) => openUrl(item.href))
									.catch(() => {
										window.open(item.href, "_blank", "noopener,noreferrer");
									});
							}}
						>
							{item.name} <span aria-hidden="true"><ShellIcon name="externalLink" size={17} /></span>
						</a>
					))}
				</div>
			</div>
			{cardId && (
				<button
					type="button"
					disabled={busy}
					onClick={() => {
						const binary = atob(source.sourceBase64);
						const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
						const url = URL.createObjectURL(new Blob([bytes]));
						const link = document.createElement("a");
						link.href = url;
						link.download = source.sourceName;
						link.click();
						setTimeout(() => URL.revokeObjectURL(url), 1000);
					}}
				>
					{t("characterTheme.exportCard")}
				</button>
			)}
			{cardId && (
				<button
					type="button"
					disabled={busy}
					onClick={() =>
						void run(async () => {
							const next = library.filter((c) => c.id !== cardId);
							const deletedCard = library.find((c) => c.id === cardId);
							const deletingActive =
								loadConfig()?.uiPreferences?.b2cActiveCardId === cardId;
							const deleteTargetKeys = buildSelectionTargetKeys({
								cardId,
								themeId: deletedCard?.themeId,
								assetId: deletedCard?.assetId,
								showcaseId: deletedCard?.showcaseId,
								nvaUrl: deletedCard?.nvaUrl,
								name: deletedCard?.name,
							});
							// 삭제한 카드로 계속 말하지 않는다. 사용자 페르소나·이름으로 돌아간다.
							if (deletingActive) {
								await onRelease?.({
									targetKeys: deleteTargetKeys,
									updateActive: true,
								});
							}
							await onPreferences(
								{
									b2cCardLibrary: next,
									...(deletingActive
										? {
												b2cActiveCardId: undefined,
												[CARD_PERSONA_KEY]: undefined,
												[CARD_PERSONA_CARD_ID_KEY]: undefined,
 [USER_AGENT_NAME_KEY]: undefined,
 [CARD_VOICE_KEY]: undefined,
											}
										: {}),
								},
								{
									targetKeys: deleteTargetKeys,
									updateActive: deletingActive,
									replaceLibrary: true,
								},
							);
							setLibrary(next);
							setCardId("");
							setCard(null);
							setOriginalCard(null);
							setStatus(t("characterTheme.cardDeleted"));
						})
					}
				>
					{t("characterTheme.deleteCard")}
				</button>
			)}
			{typeof loadConfig()?.uiPreferences?.b2cActiveCardId === "string" &&
				loadConfig()?.uiPreferences?.b2cActiveCardId !== "" && (
					<button
						type="button"
						disabled={busy}
						data-testid="charcard-release-btn"
						onClick={() =>
							void run(async () => {
								const activeId = loadConfig()?.uiPreferences?.b2cActiveCardId;
								const activeCard =
									typeof activeId === "string"
										? library.find((c) => c.id === activeId)
										: undefined;
								const releaseTargetKeys = buildSelectionTargetKeys({
									cardId: typeof activeId === "string" ? activeId : undefined,
									themeId: activeCard?.themeId,
									assetId: activeCard?.assetId,
									showcaseId: activeCard?.showcaseId,
									nvaUrl: activeCard?.nvaUrl,
									name: activeCard?.name,
								});
								if (onRelease) {
									await onRelease({
										targetKeys: releaseTargetKeys,
										updateActive: true,
									});
								} else {
									await onPreferences(
										{
											b2cActiveCardId: undefined,
											[CARD_PERSONA_KEY]: undefined,
											[CARD_PERSONA_CARD_ID_KEY]: undefined,
 [USER_AGENT_NAME_KEY]: undefined,
 [CARD_VOICE_KEY]: undefined,
										},
										{
											targetKeys: releaseTargetKeys,
											updateActive: true,
										},
									);
								}
								setCardId("");
								setCard(null);
								setOriginalCard(null);
								setStatus(t("characterTheme.cardReleased"));
							})
						}
					>
						{t("characterTheme.releaseCard")}
					</button>
				)}
			{!webCards && (
				<>
					<label htmlFor="character-card-file">{t("characterTheme.importCard")}</label>
					{fileInput}
				</>
			)}
			{!card && !busy && <p>{t("characterTheme.noCard")}</p>}
			{card && preview && (
				<div
					className="charcard-fields-editor"
					data-testid="charcard-fields-editor"
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 10,
						marginTop: 8,
						padding: 12,
						borderRadius: 10,
						border: "1px solid var(--border-color, rgba(255,255,255,0.14))",
						background: "rgba(15, 23, 42, 0.35)",
					}}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							flexWrap: "wrap",
							gap: 8,
						}}
					>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 8,
								minWidth: webCards ? 0 : undefined,
							}}
						>
							{avatarImageUrl && (
								<img
									src={avatarImageUrl}
									alt={card.name}
									data-testid="charcard-preview-image"
									onError={(event) => {
										if (webCards && event.currentTarget.getAttribute("src") !== fallbackAvatar)
											event.currentTarget.src = fallbackAvatar;
									}}
									style={{
										width: webCards ? 88 : 44,
										height: webCards ? 88 : 44,
										flexShrink: webCards ? 0 : undefined,
										borderRadius: 8,
										objectFit: webCards ? "contain" : "cover",
										border: "1px solid rgba(255,255,255,0.18)",
									}}
								/>
							)}
							<div
								style={webCards ? { minWidth: 0, overflowWrap: "anywhere" } : undefined}
							>
								<strong>{card.name}</strong>
								{modifiedFields.size > 0 && (
									<span
										className="charcard-modified-summary"
										data-testid="card-field-modified-badge"
										style={{
											marginLeft: 8,
											padding: "2px 8px",
											borderRadius: 999,
											fontSize: scaledFontSize(11),
											fontWeight: 600,
											background: "rgba(96, 165, 250, 0.22)",
											color: "#93c5fd",
										}}
									>
										{t("hardkoG1a.card.modifiedCount", { count: modifiedFields.size })}
									</span>
								)}
							</div>
						</div>
						<button
							type="button"
							className="voice-preview-btn"
							data-testid="card-revert-original-btn"
							disabled={busy || modifiedFields.size === 0}
							onClick={handleRevertOriginal}
						>
							{t("hardkoG1a.card.restore")}
						</button>
					</div>

					<p
						style={{ whiteSpace: "pre-wrap", maxHeight: 150, overflow: "auto" }}
					>
						{preview.greeting}
					</p>
					{preview.truncated && <p>{t("characterTheme.truncated")}</p>}

					<div className="settings-field">
						<label htmlFor="charcard-field-name">
							{t("hardkoG1a.card.name")}
							{renderModifiedBadge("name")}
						</label>
						<input
							id="charcard-field-name"
							data-testid="charcard-field-name"
							type="text"
							className="settings-input"
							value={card.name}
							disabled={busy}
							onChange={(e) => handleFieldPatch({ name: e.target.value })}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-description">
							{t("hardkoG1a.card.description")}
							{renderModifiedBadge("description")}
						</label>
						<textarea
							id="charcard-field-description"
							data-testid="charcard-field-description"
							className="settings-textarea"
							rows={3}
							value={card.description}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({ description: e.target.value })
							}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-personality">
							{t("hardkoG1a.card.personality")}
							{renderModifiedBadge("personality")}
						</label>
						<textarea
							id="charcard-field-personality"
							data-testid="charcard-field-personality"
							className="settings-textarea"
							rows={3}
							value={card.personality}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({ personality: e.target.value })
							}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-scenario">
							{t("hardkoG1a.card.scenario")}
							{renderModifiedBadge("scenario")}
						</label>
						<textarea
							id="charcard-field-scenario"
							data-testid="charcard-field-scenario"
							className="settings-textarea"
							rows={3}
							value={card.scenario}
							disabled={busy}
							onChange={(e) => handleFieldPatch({ scenario: e.target.value })}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-first_mes">
							{t("hardkoG1a.card.greeting")}
							{renderModifiedBadge("first_mes")}
						</label>
						{(() => {
							const primaryGreeting =
								originalCard?.first_mes || card.first_mes || "";
							const greetingChoices = [
								primaryGreeting,
								...card.alternate_greetings,
							].filter((g, idx, arr) => g.length > 0 && arr.indexOf(g) === idx);
							if (greetingChoices.length === 0) return null;
							return (
								<select
									aria-label={t("hardkoG1a.card.chooseGreeting")}
									data-testid="charcard-greeting-select"
									className="settings-select"
									value={
										greetingChoices.includes(card.first_mes)
											? card.first_mes
											: ""
									}
									disabled={busy}
									style={{ marginBottom: 6, maxWidth: "100%" }}
									onChange={(e) => {
										if (e.target.value) {
											handleFieldPatch({ first_mes: e.target.value });
										}
									}}
								>
									{!greetingChoices.includes(card.first_mes) && (
										<option value="">{t("hardkoG1a.card.customGreeting")}</option>
									)}
									{greetingChoices.map((g, idx) => (
										<option key={`${idx}-${g.slice(0, 24)}`} value={g}>
											{idx === 0
												? t("hardkoG1a.card.defaultGreeting", { preview: g.slice(0, 36) })
												: t("hardkoG1a.card.alternateGreeting", {
													index: idx,
													preview: g.slice(0,
													36),
												})}
										</option>
									))}
								</select>
							);
						})()}
						<textarea
							id="charcard-field-first_mes"
							data-testid="charcard-field-first_mes"
							className="settings-textarea"
							rows={2}
							value={card.first_mes}
							disabled={busy}
							onChange={(e) => handleFieldPatch({ first_mes: e.target.value })}
						/>
						<label
							htmlFor="charcard-field-alternate_greetings"
							style={{ fontSize: scaledFontSize(12), marginTop: 4, display: "block" }}
						>
							{t("hardkoG1a.card.alternateGreetingList")}
						</label>
						<textarea
							id="charcard-field-alternate_greetings"
							data-testid="charcard-field-alternate_greetings"
							className="settings-textarea"
							rows={2}
							value={card.alternate_greetings.join("\n")}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({
									alternate_greetings: e.target.value
										.split("\n")
										.map((s) => s.trim())
										.filter(Boolean),
								})
							}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-mes_example">
							{t("hardkoG1a.card.exampleDialogue")}
							{renderModifiedBadge("mes_example")}
						</label>
						<textarea
							id="charcard-field-mes_example"
							data-testid="charcard-field-mes_example"
							className="settings-textarea"
							rows={3}
							value={card.mes_example}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({ mes_example: e.target.value })
							}
						/>
					</div>

					<div className="settings-field" data-testid="charcard-lorebook-list">
						<div
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
							}}
						>
							<label>
								{t("hardkoG1a.card.lorebookEntries", { count: card.character_book.entries.length })}
								{renderModifiedBadge("character_book")}
							</label>
							<button
								type="button"
								className="voice-preview-btn"
								data-testid="charcard-lorebook-add"
								disabled={busy}
								onClick={() => {
									const nextEntry: NormalizedLorebookEntry = {
										id: `entry-${card.character_book.entries.length + 1}`,
										name: t("hardkoG1a.card.newEntryName", {
											index: card.character_book.entries.length + 1,
										}),
										comment: "",
										keys: [t("hardkoG1a.card.newEntryKeyword")],
										secondary_keys: [],
										content: t("hardkoG1a.card.newEntryContent"),
										enabled: true,
										constant: true,
										insertion_order: 10,
										priority: 10,
									};
									handleFieldPatch({
										character_book: {
											...card.character_book,
											entries: [...card.character_book.entries, nextEntry],
										},
									});
								}}
							>
								{t("hardkoG1a.card.addEntry")}
							</button>
						</div>
						{card.character_book.entries.length === 0 ? (
							<p className="settings-hint">{t("hardkoG1a.card.noEntries")}</p>
						) : (
							card.character_book.entries.map((entry, idx) => (
								<div
									key={entry.id || idx}
									data-testid={`charcard-lorebook-entry-${idx}`}
									style={{
										padding: 8,
										marginTop: 6,
										borderRadius: 8,
										border: "1px solid rgba(255,255,255,0.12)",
									}}
								>
									<div
										style={{
											display: "flex",
											alignItems: "center",
											gap: 8,
											marginBottom: 4,
										}}
									>
										<input
											type="checkbox"
											data-ui-control="switch"
											aria-label={t("hardkoG1a.card.enableEntry", { index: idx + 1 })}
											data-testid={`charcard-lorebook-enabled-${idx}`}
											checked={entry.enabled}
											disabled={busy}
											onChange={(e) => {
												const nextEntries = card.character_book.entries.map(
													(item, i) =>
														i === idx
															? { ...item, enabled: e.target.checked }
															: item,
												);
												handleFieldPatch({
													character_book: {
														...card.character_book,
														entries: nextEntries,
													},
												});
											}}
										/>
										<input
											type="text"
											aria-label={t("hardkoG1a.card.entryKeywords", { index: idx + 1 })}
											data-testid={`charcard-lorebook-keys-${idx}`}
											className="settings-input"
											value={entry.keys.join(", ")}
											disabled={busy}
											placeholder={t("hardkoG1a.card.keywordsPlaceholder")}
											onChange={(e) => {
												const nextKeys = e.target.value
													.split(",")
													.map((s) => s.trim())
													.filter(Boolean);
												const nextEntries = card.character_book.entries.map(
													(item, i) =>
														i === idx ? { ...item, keys: nextKeys } : item,
												);
												handleFieldPatch({
													character_book: {
														...card.character_book,
														entries: nextEntries,
													},
												});
											}}
										/>
									</div>
									<textarea
										aria-label={t("hardkoG1a.card.entryContent", { index: idx + 1 })}
										data-testid={`charcard-lorebook-content-${idx}`}
										className="settings-textarea"
										rows={2}
										value={entry.content}
										disabled={busy}
										onChange={(e) => {
											const nextEntries = card.character_book.entries.map(
												(item, i) =>
													i === idx
														? { ...item, content: e.target.value }
														: item,
											);
											handleFieldPatch({
												character_book: {
													...card.character_book,
													entries: nextEntries,
												},
											});
										}}
									/>
								</div>
							))
						)}
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-system_prompt">
							{t("hardkoG1a.card.systemPrompt")}
							{renderModifiedBadge("system_prompt")}
						</label>
						<textarea
							id="charcard-field-system_prompt"
							data-testid="charcard-field-system_prompt"
							className="settings-textarea"
							rows={2}
							value={card.system_prompt}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({ system_prompt: e.target.value })
							}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-post_history_instructions">
							{t("hardkoG1a.card.postHistory")}
							{renderModifiedBadge("post_history_instructions")}
						</label>
						<textarea
							id="charcard-field-post_history_instructions"
							data-testid="charcard-field-post_history_instructions"
							className="settings-textarea"
							rows={2}
							value={card.post_history_instructions}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({
									post_history_instructions: e.target.value,
								})
							}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-creator">
							{t("hardkoG1a.card.creator")}
							{renderModifiedBadge("creator")}
						</label>
						<input
							id="charcard-field-creator"
							data-testid="charcard-field-creator"
							type="text"
							className="settings-input"
							value={card.creator}
							disabled={busy}
							onChange={(e) => handleFieldPatch({ creator: e.target.value })}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-creator_notes">
							{t("hardkoG1a.card.notes")}
							{renderModifiedBadge("creator_notes")}
						</label>
						<textarea
							id="charcard-field-creator_notes"
							data-testid="charcard-field-creator_notes"
							className="settings-textarea"
							rows={2}
							value={card.creator_notes}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({ creator_notes: e.target.value })
							}
						/>
					</div>

					<div className="settings-field">
						<label htmlFor="charcard-field-tags">
							{t("hardkoG1a.card.tags")}
							{renderModifiedBadge("tags")}
						</label>
						<input
							id="charcard-field-tags"
							data-testid="charcard-field-tags"
							type="text"
							className="settings-input"
							value={card.tags.join(", ")}
							disabled={busy}
							onChange={(e) =>
								handleFieldPatch({
									tags: e.target.value
										.split(",")
										.map((s) => s.trim())
										.filter(Boolean),
								})
							}
						/>
					</div>

					{!webCards && applyButton}
				</div>
			)}
				<p className="settings-hint" data-testid="charcard-face-note">
					{t("characterTheme.faceNote")}{" "}
					{showThemes && (
					<button
						type="button"
						className="voice-preview-btn"
						disabled={busy}
						onClick={openThemeSection}
					>
						{t("characterTheme.openThemeSection")}
					</button>
					)}
				</p>
			</details>
			)}
			{showThemes && (
			<details
				ref={themeSectionRef}
				id="character-theme-section"
				data-testid="character-theme-section"
				open={themeOpen}
				onToggle={(event) => setThemeOpen(event.currentTarget.open)}
			>
				<summary>
					<h3 style={{ display: "inline" }}>
						{t("characterTheme.themesTitle")}
					</h3>
				</summary>
			<p className="settings-hint">{t("characterTheme.themesHint")}</p>
			<button
				ref={themeImportButtonRef}
				type="button"
				className="voice-preview-btn"
				data-testid="character-theme-naia-import-btn"
				data-track-id="settings.character_theme.choose_naia"
				style={{ minHeight: 44 }}
				disabled={busy || themes.length >= 30}
				onClick={() => themeFileInputRef.current?.click()}
			>
				{t("characterTheme.naiaImport")}
			</button>
			<input
				ref={themeFileInputRef}
				type="file"
				accept=".naia,.json,application/json"
				hidden
				data-testid="character-theme-naia-file-input"
				onChange={(event) => {
					const file = event.target.files?.[0] ?? null;
					event.target.value = "";
					if (!file) return;
					void importThemeFile(file);
				}}
			/>
			{pendingNaia ? (
				<div
					ref={pendingPreviewRef}
					data-testid="character-theme-naia-pending"
					className="character-theme-preview"
					role="group"
					aria-label={t("characterTheme.naiaPendingTitle")}
					tabIndex={-1}
					onKeyDown={(event) => {
						if (event.key === "Escape") cancelPendingNaiaBundle();
					}}
				>
					<div
						className="character-theme-preview__stage"
						data-testid="character-theme-naia-artwork"
					>
						<ThemePreviewArtwork bundle={pendingNaia.parsed} />
						<p className="character-theme-preview__stage-caption">
							{pendingNaia.themeName}
						</p>
					</div>
					<p className="character-theme-preview__name">
						{t("characterTheme.naiaPendingTitle")}
					</p>
					<ul className="character-theme-preview__scope">
						<li
							data-testid="character-theme-naia-scope-nva"
							className="character-theme-preview__scope-row"
						>
							<span className="character-theme-preview__scope-value">
								{t("characterTheme.naiaScopeNva", {
									value: pendingNaia.nvaFilename,
								})}
							</span>
							<span
								className={`character-theme-preview__chip${((currentTheme.nvaModel || "").split(/[/\\]/).pop() || "") !== pendingNaia.nvaFilename ? " character-theme-preview__chip--changed" : ""}`}
							>
								{((currentTheme.nvaModel || "").split(/[/\\]/).pop() || "") !==
								pendingNaia.nvaFilename
									? t("characterTheme.changedBadge")
									: t("characterTheme.keptBadge")}
							</span>
						</li>
						<li
							data-testid="character-theme-naia-scope-backgrounds"
							className="character-theme-preview__scope-row"
						>
							<span className="character-theme-preview__scope-value">
								{t("characterTheme.naiaScopeBackgrounds", {
									count: pendingNaia.backgroundCount,
								})}
							</span>
							<span
								className={`character-theme-preview__chip${pendingNaia.backgroundCount > 0 ? " character-theme-preview__chip--changed" : ""}`}
							>
								{pendingNaia.backgroundCount > 0
									? t("characterTheme.changedBadge")
									: t("characterTheme.keptBadge")}
							</span>
						</li>
						<li
							data-testid="character-theme-naia-scope-voice"
							className="character-theme-preview__scope-row"
						>
							<span className="character-theme-preview__scope-value">
								{t("characterTheme.naiaScopeVoice", {
									value: t(
										pendingNaia.hasVoiceRef
											? "characterTheme.naiaIncluded"
											: "characterTheme.naiaNotIncluded",
									),
								})}
							</span>
							<span
								className={`character-theme-preview__chip${pendingNaia.hasVoiceRef ? " character-theme-preview__chip--changed" : ""}`}
							>
								{pendingNaia.hasVoiceRef
									? t("characterTheme.changedBadge")
									: t("characterTheme.keptBadge")}
							</span>
						</li>
						<li
							data-testid="character-theme-naia-scope-card"
							className="character-theme-preview__scope-row"
						>
							<span className="character-theme-preview__scope-value">
								{t("characterTheme.naiaScopeCard", {
									value:
										pendingNaia.cardName ??
										(pendingNaia.cardFilename ??
											t("characterTheme.naiaNotIncluded")),
								})}
							</span>
							<span
								className={`character-theme-preview__chip${pendingNaia.cardName || pendingNaia.cardFilename ? " character-theme-preview__chip--changed" : ""}`}
							>
								{pendingNaia.cardName || pendingNaia.cardFilename
									? t("characterTheme.addToLibraryBadge")
									: t("characterTheme.keptBadge")}
							</span>
						</li>
					</ul>
					<p className="settings-hint character-theme-preview__consent" style={{ margin: 0 }}>
						{t("characterTheme.naiaPendingHint")}
					</p>
					{error && <p role="alert">{error}</p>}
					<div className="character-theme-preview__actions">
						<button
							type="button"
							className="settings-save-btn character-theme-preview__apply"
							data-testid="character-theme-naia-confirm-btn"
							data-track-id="settings.character_theme.confirm_naia_import"
							disabled={busy}
							style={{ minHeight: 44 }}
							onClick={() => void run(confirmPendingNaiaBundle)}
						>
							{t("characterTheme.applyTheme")}
						</button>
						<button
							type="button"
							className="voice-preview-btn character-theme-preview__cancel"
							data-testid="character-theme-naia-cancel-btn"
							data-track-id="settings.character_theme.cancel_naia_import"
							disabled={busy}
							style={{ minHeight: 44 }}
							onClick={cancelPendingNaiaBundle}
						>
							{t("settings.cancel")}
						</button>
					</div>
				</div>
			) : null}
			<div
				className="character-theme-studio-cta"
				data-testid="character-theme-studio-cta"
				style={{
					marginBottom: 12,
					padding: "10px 12px",
					borderRadius: 10,
					border: "1px solid var(--border-color)",
					background: "var(--accent-bg)",
					display: "flex",
					flexDirection: "column",
					gap: 8,
				}}
			>
				<p style={{ margin: 0, fontSize: scaledFontSize(12), lineHeight: 1.45 }}>
					{t("characterTheme.studioCtaBody")}
				</p>
				<div>
					<button data-track-id="web.character-theme-settings.character-theme-open-studio-btn"
						type="button"
						className="settings-save-btn"
						data-testid="character-theme-open-studio-btn"
						onClick={() => {
							if (isWebMode() && !isKioskDemo() && !isWebAuthenticated()) {
								openWebLoginPrompt("studio");
								return;
							}
							if (usesWebAgentCore() && !isKioskDemo()) {
								openShellStudioCreator();
								return;
							}
							const url = buildStudioThemeCreateUrl(card);
							Logger.debug("CharacterThemeSettings", "Opening Naia Studio for .naia theme");
							if (!isTauriDesktopHost()) {
								if (typeof window !== "undefined" && typeof window.open === "function") {
									window.open(url, "_blank", "noopener,noreferrer");
								}
								return;
							}
							void import("@tauri-apps/plugin-opener")
								.then(({ openUrl }) => openUrl(url))
								.catch((err) => {
									Logger.warn("CharacterThemeSettings", "Failed to open Studio theme URL", {
										error: String(err),
									});
								});
						}}
					>
						{card?.name
							? t("characterTheme.studioCreateNamed", { name: card.name })
							: t("characterTheme.studioCreate")}
					</button>
				</div>
			</div>
			<label htmlFor="character-theme-name">
				{t("characterTheme.themeName")}
			</label>
			<input
				id="character-theme-name"
				className="settings-input"
				maxLength={80}
				value={name}
				disabled={busy}
				onChange={(e) => setName(e.target.value)}
			/>
			<button
				type="button"
				disabled={
					busy || !name.trim() || !currentTheme.nvaModel || themes.length >= 30
				}
				onClick={() =>
					void run(async () => {
						const theme: CharacterTheme = {
							...currentTheme,
							version: 1,
							id: crypto.randomUUID(),
							name: name.trim(),
						};
						if (readCharacterThemes([theme]).length !== 1)
							throw new Error("invalid theme");
						const next = [...themes, theme];
						await onSaveThemes(next);
						setThemes(next);
						setName("");
						setThemeId(theme.id);
						setStatus(t("characterTheme.themeSaved"));
					})
				}
			>
				{t("characterTheme.saveTheme")}
			</button>{" "}
			{themes.length === 0 ? (
				<p>
					{t("characterTheme.noThemes")}{" "}
					{onOpenAvatarTab && (
						<button
							type="button"
							className="voice-preview-btn"
							disabled={busy}
							onClick={onOpenAvatarTab}
						>
							{t("characterTheme.goAvatar")}
						</button>
					)}
				</p>
			) : (
				<>
					<label htmlFor="character-theme-select">
						{t("characterTheme.savedThemes")}
					</label>
					<select
						id="character-theme-select"
						className="settings-select"
						value={themeId}
						disabled={busy}
						onChange={(e) => setThemeId(e.target.value)}
					>
						<option value="">{t("characterTheme.selectTheme")}</option>
						{themes.map((theme) => (
							<option key={theme.id} value={theme.id}>
								{theme.id === KIOSK_JINA_THEME.id &&
									theme.name === KIOSK_JINA_THEME.name
									? t("hardkoG1a.card.kioskThemeName")
									: theme.name}
							</option>
						))}
					</select>
					<button
						type="button"
						disabled={busy || !themeId}
						onClick={() =>
							void run(async () => {
								const theme = themes.find((t) => t.id === themeId);
								if (!theme) return;
								await onTheme(theme);
								setStatus(t("characterTheme.themeApplied"));
							})
						}
					>
						{t("characterTheme.applyTheme")}
					</button>
				</>
			)}
			{themeId && (
				<div>
					<button
						type="button"
						disabled={busy || !name.trim() || !currentTheme.nvaModel}
						onClick={() =>
							void run(async () => {
								const next = themes.map((t) =>
									t.id === themeId
										? {
												...currentTheme,
												version: 1 as const,
												id: t.id,
												name: name.trim(),
											}
										: t,
								);
								if (readCharacterThemes(next).length !== next.length)
									throw new Error("invalid theme");
								await onSaveThemes(next);
								setThemes(next);
								setStatus(t("characterTheme.themeUpdated"));
							})
						}
					>
						{t("characterTheme.updateTheme")}
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={() =>
							void run(async () => {
								const next = themes.filter((t) => t.id !== themeId);
								const cards = library.map((c) =>
									c.themeId === themeId ? { ...c, themeId: undefined } : c,
								);
								await onPreferences(
									{
										b2cNvaThemes: next,
										b2cCardLibrary: cards,
									},
									{
										targetKeys: buildSelectionTargetKeys({ themeId }),
										replaceThemes: true,
										replaceLibrary: true,
									},
								);
								setThemes(next);
								setLibrary(cards);
								setThemeId("");
								setStatus(t("characterTheme.themeDeleted"));
							})
						}
					>
						{t("characterTheme.deleteTheme")}
					</button>
				</div>
			)}
			{busy && (
				<output style={{ display: "block" }}>
					{t("characterTheme.working")}
				</output>
			)}
			{status && <output style={{ display: "block" }}>{status}</output>}
			{!pendingNaia && error && <p role="alert">{error}</p>}
			</details>
			)}
		</section>
	);
}
