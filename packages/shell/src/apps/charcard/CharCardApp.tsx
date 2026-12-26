import { ShellIcon } from "../../components/ShellIcon";
import { useEffect, useMemo, useRef, useState } from "react";
import { Logger } from "../../lib/logger";
import {
	type CardParseErrorCode,
	MAX_CARD_FILE_BYTES,
	MAX_CHARX_FILE_BYTES,
	type NormalizedCharacterCard,
	createCharacterCardV2,
	isImageWithinLimits,
	parseCharacterCardBytes,
	readImageDimensions,
} from "./card-parser";
import {
	type CardStorageAdapter,
	CardStorageValueTooLargeError,
	type StoredCardRecord,
	createCardStorage,
	createMemoryCardStorage,
} from "./card-store";
import {
	type CharCardMessageKey,
	charCardText,
	resolveCharCardLocale,
} from "./locales/messages";
import type { NaiaCharacterCard } from "./naia-card-schema";
import {
	type InspectedNctPackage,
	MAX_NCT_LOCAL_COMPRESSED_BYTES,
	prepareNctExportEntries,
} from "./nct-package";
import {
	type NctAppContextPayload,
	type NctStageState,
	buildNctAppContextPayload,
	createNctStageState,
	selectNctScene,
} from "./nct-stage-bridge";
import {
	type BuildRoleplayPromptResult,
	MAX_SERIALIZED_CONTEXT_CHARS,
	type RoleplayContextPayload,
	buildRoleplayPrompt,
	measureSerializedContextLength,
	replaceCardMacros,
} from "./prompt-builder";
import { MAX_RISUM_FILE_BYTES } from "./risum-parser";
import { naiaWebUrl } from "../../lib/naia-instance-urls";
import "./charcard.css";

const TAG = "CharCardApp";

export type CharCardUiErrorCode =
	| CardParseErrorCode
	| "CONTEXT_TOO_LARGE"
	| "STORAGE_VALUE_TOO_LARGE";

export interface CharCardContextBridge {
	pushContext: (context: RoleplayContextPayload | null) => void;
	pushNctStageContext?: (payload: NctAppContextPayload) => void;
}

export interface CharCardAppProps {
	bridge?: CharCardContextBridge;
	storage?: CardStorageAdapter;
	localeOverride?: string;
	avatarImageUrl?: string;
	/**
	 * Show the host-only management shortcuts ("아바타 바꾸기",
	 * "캐릭터 테마 가져오기"). Hosted iframes show them; the standalone
	 * top-level page hides them so there are no dead controls.
	 * Defaults to `window.parent !== window` detection.
	 */
	hostActionsVisible?: boolean;
}

interface PendingStorageError {
	kind: "save" | "delete";
	record: StoredCardRecord;
}

type NctExportCheckStatus =
	| { kind: "excluded"; entryCount: number }
	| { kind: "included"; entryCount: number }
	| { kind: "missing_consent" };

interface NctCardRuntimeState {
	stageState: NctStageState;
	naiaCard: NaiaCharacterCard;
	nctPackage: InspectedNctPackage;
	includeVoiceRef: boolean;
	exportStatus: NctExportCheckStatus | null;
}

const defaultBridge: CharCardContextBridge = {
	pushContext(context) {
		window.parent.postMessage({ type: "naia-app:context", context }, "*");
	},
	pushNctStageContext(payload) {
		window.parent.postMessage(
			{ type: "naia-app:nct-stage-context", payload },
			"*",
		);
	},
};

/**
 * 좁은 호스트 동작: 카드 앱에서 아바타 탭의 관리 화면을 연다.
 * '아바타 바꾸기'는 `avatar`+`nva-manage`, '캐릭터 테마 가져오기'는
 * `avatar`+`theme-import`만 전달하고, 검증은 셸 브리지에서 한다.
 * 복귀 앱은 신뢰된 카드 앱으로 고정한다.
 */
export type CharCardSettingsTab = "avatar" | "persona";
export type CharCardSettingsFocus = "nva-manage" | "theme-import";

export const CHARCARD_OPEN_SETTINGS_MESSAGE = "naia-app:open-settings-tab";
export const CHARCARD_RETURN_APP_ID = "land.naia.charcard";

export function requestOpenSettingsTab(
	tab: CharCardSettingsTab,
	focus?: CharCardSettingsFocus,
	returnApp: string = CHARCARD_RETURN_APP_ID,
): void {
	if (typeof window === "undefined" || !window.parent) return;
	window.parent.postMessage(
		{ type: CHARCARD_OPEN_SETTINGS_MESSAGE, tab, focus, returnApp },
		"*",
	);
}

/** 설정의 카드 출처와 같은 공개 갤러리. 방문·다운로드만으로 설정은 바뀌지 않는다. */
const CARD_DISCOVERY_LINKS = [
	{ name: "RisuRealm", href: "https://realm.risuai.net/" },
	{ name: "아카라이브 AI 채팅", href: "https://arca.live/b/characterai" },
	{ name: "Chub.ai", href: "https://chub.ai/" },
] as const;

function buildStudioCreateUrl(locale: string): string {
	const prefix = locale.split("-")[0] || "ko";
	return naiaWebUrl(
		`${prefix}/studio/nva/create?source=charcard&format=naia`,
		"https://www.naia.land",
	);
}

/** 포털 '아바타 & 테마' 공개 둘러보기(탐색). 제작은 /studio/nva/create 로 구분한다. */
function buildAvatarThemeExploreUrl(locale: string): string {
	const prefix = locale.split("-")[0] || "ko";
	return naiaWebUrl(`${prefix}/naia-studio`, "https://www.naia.land");
}

function getInitialChar(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) return "?";
	return Array.from(trimmed)[0]?.toUpperCase() ?? "?";
}

function CardPortrait({
	record,
	fallback,
	thumbnail = false,
}: { record: StoredCardRecord; fallback: string; thumbnail?: boolean }) {
	const [imageUrl, setImageUrl] = useState<string | null>(null);
	const [fallbackFailed, setFallbackFailed] = useState(false);
	useEffect(() => {
		if (!record.imageBlob || typeof URL.createObjectURL !== "function") return;
		const url = URL.createObjectURL(record.imageBlob);
		setImageUrl(url);
		return () => URL.revokeObjectURL(url);
	}, [record.imageBlob]);
	const src = (record.imageBlob && imageUrl) || fallback;

	return (
		<span
			className={
				thumbnail ? "charcard-app__card-picture" : "charcard-app__avatar"
			}
			data-testid={thumbnail ? undefined : "charcard-avatar"}
		>
			{fallbackFailed && src === fallback ? (
				<span aria-hidden="true" className="charcard-app__avatar-letter">
					{getInitialChar(record.card.name)}
				</span>
			) : (
				<img
					src={src}
					alt={thumbnail ? "" : record.card.name}
					className="charcard-app__avatar-img"
					data-testid={
						thumbnail ? "charcard-list-image" : "charcard-avatar-img"
					}
					onError={(event) => {
						if (event.currentTarget.getAttribute("src") === fallback)
							setFallbackFailed(true);
						else event.currentTarget.src = fallback;
					}}
				/>
			)}
		</span>
	);
}

function newStoredCard(
	card: NormalizedCharacterCard,
	fileName: string,
	imageBlob: Blob | null = null,
	imageOmitted = false,
): StoredCardRecord {
	return {
		id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
		fileName,
		importedAt: Date.now(),
		card,
		rawJson: card.rawJson,
		imageBlob,
		imageOmitted,
		builtIn: false,
	};
}

async function readFileBytes(file: Blob): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		const buf = await file.arrayBuffer();
		return new Uint8Array(buf);
	}
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (reader.result instanceof ArrayBuffer) {
				resolve(new Uint8Array(reader.result));
			} else {
				reject(new Error("Failed to read file ArrayBuffer"));
			}
		};
		reader.onerror = () =>
			reject(reader.error ?? new Error("FileReader error"));
		reader.readAsArrayBuffer(file);
	});
}

export function CharCardApp({
	bridge = defaultBridge,
	storage: injectedStorage,
	localeOverride,
	avatarImageUrl = "/avatars/03-OL_Woman.webp",
	hostActionsVisible,
}: CharCardAppProps) {
	const locale = resolveCharCardLocale(localeOverride);
	const msg = (
		key: CharCardMessageKey,
		params?: Readonly<Record<string, string | number>>,
	) => charCardText(key, params, locale);

	const [importedCards, setImportedCards] = useState<StoredCardRecord[]>([]);
	const [storageMode, setStorageMode] =
		useState<CardStorageAdapter["mode"]>("indexeddb");
	const [selectedCardId, setSelectedCardId] = useState<string>("");
	const [greetingIndex, setGreetingIndex] = useState<number>(0);
	const [userName, setUserName] = useState<string>("");
	const [activeCardId, setActiveCardId] = useState<string | null>(null);
	const [activeResult, setActiveResult] =
		useState<BuildRoleplayPromptResult | null>(null);
	const [errorCode, setErrorCode] = useState<CharCardUiErrorCode | null>(null);
	const [importNotice, setImportNotice] = useState<string | null>(null);
	const [storageError, setStorageError] = useState<PendingStorageError | null>(
		null,
	);
	const [pendingDeleteRecord, setPendingDeleteRecord] =
		useState<StoredCardRecord | null>(null);
	const [dragOver, setDragOver] = useState<boolean>(false);
	const [storageReady, setStorageReady] = useState<boolean>(false);
	const [creating, setCreating] = useState(false);
	const [writing, setWriting] = useState(false);
	const [nctRuntimeByCardId, setNctRuntimeByCardId] = useState<
		Record<string, NctCardRuntimeState>
	>({});
	const writePending = useRef(false);

	const storageRef = useRef<CardStorageAdapter | null>(injectedStorage ?? null);
	const storageInitPromiseRef = useRef<Promise<CardStorageAdapter> | null>(
		null,
	);
	const deletedIdsRef = useRef<Set<string>>(new Set());
	const fileInputRef = useRef<HTMLInputElement>(null);
	const importButtonRef = useRef<HTMLButtonElement>(null);
	const cardListRef = useRef<HTMLUListElement>(null);
	const cardRowButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
	const deleteTriggerButtonRef = useRef<HTMLButtonElement>(null);
	const cancelDeleteButtonRef = useRef<HTMLButtonElement>(null);
	const detailHeadingRef = useRef<HTMLHeadingElement>(null);
	const showHostActions =
		hostActionsVisible ??
		(typeof window !== "undefined" && window.parent !== window);

	function focusSelectedCardRow() {
		if (!selectedRecord) return;
		const btn = cardRowButtonsRef.current.get(selectedRecord.id);
		if (btn) {
			btn.focus();
			if (typeof btn.scrollIntoView === "function") {
				btn.scrollIntoView({ block: "nearest" });
			}
		} else {
			cardListRef.current?.focus();
		}
	}

	function handleSelectCard(id: string) {
		setErrorCode(null);
		setSelectedCardId(id);
		setGreetingIndex(0);
		if (
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(max-width: 760px)").matches
		) {
			queueMicrotask(() => {
				detailHeadingRef.current?.focus();
			});
		}
	}

	useEffect(() => {
		let cancelled = false;
		setStorageReady(false);
		const initPromise = (async () => {
			let store = injectedStorage ?? (await createCardStorage());
			try {
				const saved = await Promise.all(
					(await store.listCards()).map(async (record) => {
						if (!record.imageBlob) return record;
						try {
							const bytes = await readFileBytes(record.imageBlob);
							if (
								isImageWithinLimits(
									readImageDimensions(bytes, record.imageBlob.type),
								)
							)
								return record;
						} catch (error) {
							Logger.warn(TAG, "failed to inspect stored card image", {
								error: String(error),
							});
						}
						return { ...record, imageBlob: null, imageOmitted: true };
					}),
				);
				if (!cancelled) {
					setImportedCards((prev) => {
						const seen = new Set(prev.map((item) => item.id));
						const merged = [...prev];
						for (const item of saved) {
							if (!seen.has(item.id) && !deletedIdsRef.current.has(item.id)) {
								merged.push(item);
								seen.add(item.id);
							}
						}
						return merged.sort((a, b) => b.importedAt - a.importedAt);
					});
				}
			} catch (err) {
				Logger.warn(TAG, "failed to load stored cards", {
					error: String(err),
				});
				if (store.mode === "host") store = createMemoryCardStorage();
			} finally {
				if (!cancelled) {
					storageRef.current = store;
					setStorageMode(store.mode);
					setStorageReady(true);
				}
			}
			return store;
		})();
		storageInitPromiseRef.current = initPromise;
		return () => {
			cancelled = true;
		};
	}, [injectedStorage]);

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			if (event.source !== window.parent) return;
			const data = event.data;
			if (
				typeof data === "object" &&
				data !== null &&
				(data as { type?: unknown }).type === "naia-app:context-cleared"
			) {
				Logger.info(TAG, "roleplay context cleared by shell");
				setActiveCardId(null);
				setActiveResult(null);
			}
		};
		window.addEventListener("message", onMessage);
		return () => {
			window.removeEventListener("message", onMessage);
		};
	}, []);

	useEffect(() => {
		if (!pendingDeleteRecord) return;
		cancelDeleteButtonRef.current?.focus();
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				setPendingDeleteRecord(null);
				deleteTriggerButtonRef.current?.focus();
				queueMicrotask(() => {
					deleteTriggerButtonRef.current?.focus();
				});
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [pendingDeleteRecord]);

	const allCards = importedCards;

	const selectedRecord = useMemo(
		() =>
			allCards.find((item) => item.id === selectedCardId) ??
			allCards[0] ??
			null,
		[allCards, selectedCardId],
	);

	const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
	useEffect(() => {
		const blob = selectedRecord?.imageBlob ?? null;
		if (!blob) {
			setAvatarUrl(null);
			return;
		}
		if (typeof URL.createObjectURL !== "function") {
			setAvatarUrl(`blob:charcard-${selectedRecord?.id ?? "preview"}`);
			return;
		}
		let url = "";
		try {
			url = URL.createObjectURL(blob);
			setAvatarUrl(url);
		} catch {
			setAvatarUrl(`blob:charcard-${selectedRecord?.id ?? "preview"}`);
		}
		return () => {
			if (url && typeof URL.revokeObjectURL === "function") {
				URL.revokeObjectURL(url);
			}
		};
	}, [selectedRecord]);

	const greetingsList = useMemo(() => {
		if (!selectedRecord) return [];
		const { first_mes, alternate_greetings } = selectedRecord.card;
		const list = [first_mes, ...alternate_greetings];
		return list.map((text, index) => ({
			optionKey: `greeting-${index}`,
			optionValue: index,
			text,
		}));
	}, [selectedRecord]);

	const safeGreetingIndex =
		greetingIndex >= 0 && greetingIndex < greetingsList.length
			? greetingIndex
			: 0;
	const rawSelectedGreeting = greetingsList[safeGreetingIndex]?.text ?? "";

	const effectiveUserName = userName.trim() || msg("charcard.defaultUserName");

	const previewGreeting = useMemo(() => {
		if (!selectedRecord) return "";
		return replaceCardMacros(
			rawSelectedGreeting,
			selectedRecord.card.name,
			effectiveUserName,
		).trim();
	}, [selectedRecord, rawSelectedGreeting, effectiveUserName]);

	const previewPromptResult = useMemo(() => {
		if (!selectedRecord) return null;
		return buildRoleplayPrompt(selectedRecord.card, {
			userName: effectiveUserName,
			selectedGreeting: rawSelectedGreeting,
			locale,
		});
	}, [selectedRecord, effectiveUserName, rawSelectedGreeting, locale]);

	const activeLorebookCount = useMemo(() => {
		if (!selectedRecord) return 0;
		return selectedRecord.card.character_book.entries.filter(
			(e) => e.enabled && e.content.trim().length > 0,
		).length;
	}, [selectedRecord]);

	const selectedNctRuntime = selectedRecord
		? (nctRuntimeByCardId[selectedRecord.id] ?? null)
		: null;

	const selectedNctContext = useMemo(() => {
		if (!selectedNctRuntime) return null;
		return buildNctAppContextPayload(
			selectedNctRuntime.stageState,
			selectedNctRuntime.naiaCard,
		);
	}, [selectedNctRuntime]);

	async function persistImportedRecord(
		record: StoredCardRecord,
	): Promise<boolean> {
		let store = storageRef.current;
		if (!store && storageInitPromiseRef.current) {
			store = await storageInitPromiseRef.current;
		}
		if (store) {
			try {
				await store.saveCard(record);
			} catch (err) {
				Logger.warn(TAG, "failed saving card to storage", {
					error: String(err),
				});
				if (err instanceof CardStorageValueTooLargeError) {
					setErrorCode("STORAGE_VALUE_TOO_LARGE");
				} else {
					setStorageError({ kind: "save", record });
				}
				return false;
			}
		}
		deletedIdsRef.current.delete(record.id);
		setStorageError(null);
		setImportedCards((prev) => [
			record,
			...prev.filter((item) => item.id !== record.id),
		]);
		setSelectedCardId(record.id);
		setGreetingIndex(0);
		setCreating(false);
		return true;
	}

	async function writeCard(write: () => Promise<void>) {
		if (writePending.current) return;
		writePending.current = true;
		setWriting(true);
		setErrorCode(null);
		setStorageError(null);
		try {
			await write();
		} catch {
			Logger.warn(TAG, "could not process card");
			setErrorCode("NOT_PNG_OR_JSON");
		} finally {
			writePending.current = false;
			setWriting(false);
		}
	}

	async function createCard(fields: FormData) {
		const name = String(fields.get("name") ?? "").trim();
		const result = createCharacterCardV2(
			name,
			String(fields.get("description") ?? "").trim(),
			String(fields.get("greeting") ?? "").trim(),
		);
		if (!result.ok) {
			setErrorCode(result.code);
			return;
		}
		Logger.debug(TAG, "saving newly created card");
		await persistImportedRecord(newStoredCard(result.card, `${name}.json`));
	}

	async function handleFileImport(file: File) {
		Logger.info(TAG, "importing card file", {
			fileName: file.name,
			size: file.size,
		});
		setErrorCode(null);
		setImportNotice(null);
		setStorageError(null);
		const lowerName = file.name.trim().toLowerCase();
		const maxFileBytes = lowerName.endsWith(".nct")
			? MAX_NCT_LOCAL_COMPRESSED_BYTES
			: lowerName.endsWith(".risum")
				? MAX_RISUM_FILE_BYTES
				: lowerName.endsWith(".charx") ||
						lowerName.endsWith(".zip") ||
						file.type === "application/zip"
					? MAX_CHARX_FILE_BYTES
					: MAX_CARD_FILE_BYTES;
		if (file.size > maxFileBytes) {
			setErrorCode("FILE_TOO_LARGE");
			return;
		}
		let bytes: Uint8Array;
		try {
			bytes = await readFileBytes(file);
		} catch (err) {
			Logger.warn(TAG, "failed reading file bytes", { error: String(err) });
			setErrorCode("NOT_PNG_OR_JSON");
			return;
		}
		const result = await parseCharacterCardBytes(bytes, file.name);
		if (!result.ok) {
			Logger.warn(TAG, "card parse rejected", {
				fileName: file.name,
				code: result.code,
				detail: result.detail,
			});
			setErrorCode(result.code);
			return;
		}

		const imageBlob =
			result.card.sourceFormat === "png" && !result.imageOmitted
				? new Blob([new Uint8Array(bytes)], { type: "image/png" })
				: result.imageBytes && result.imageMimeType
					? new Blob([new Uint8Array(result.imageBytes)], {
							type: result.imageMimeType,
						})
					: null;

		if (
			result.card.sourceFormat === "risum" &&
			result.strippedExecutableFields &&
			result.strippedExecutableFields.length > 0
		) {
			const totalCount = result.strippedExecutableFields.reduce(
				(sum, item) => sum + item.count,
				0,
			);
			const fields = result.strippedExecutableFields
				.map((item) => item.field)
				.join(", ");
			setImportNotice(
				msg("charcard.importNoticeRisumStripped", {
					count: totalCount,
					fields,
				}),
			);
		} else if (result.card.sourceFormat === "nct" && result.nctPackage) {
			const manifest = result.nctPackage.manifest;
			const tier =
				manifest.avatar?.speech_tier ??
				manifest.avatar_ref?.speech_tier ??
				"light";
			setImportNotice(
				msg("charcard.importNoticeNctSummary", {
					name: manifest.name,
					scenes: manifest.scenes.length,
					tier,
				}),
			);
		}

		const storedRecord = newStoredCard(
			result.card,
			file.name,
			imageBlob,
			result.imageOmitted,
		);
		const saved = await persistImportedRecord(storedRecord);
		if (
			saved &&
			result.card.sourceFormat === "nct" &&
			result.nctPackage &&
			result.naiaCard
		) {
			const nctPackage = result.nctPackage;
			const naiaCard = result.naiaCard;
			const stageState = createNctStageState(nctPackage, naiaCard);
			setNctRuntimeByCardId((prev) => ({
				...prev,
				[storedRecord.id]: {
					stageState,
					naiaCard,
					nctPackage,
					includeVoiceRef: false,
					exportStatus: null,
				},
			}));
		}
	}

	function handleSelectNctScene(sceneId: string | null) {
		if (!selectedRecord || !selectedNctRuntime) return;
		const switchResult = selectNctScene(selectedNctRuntime.stageState, sceneId);
		if (!switchResult.ok) return;
		const nextContext = buildNctAppContextPayload(
			switchResult.state,
			selectedNctRuntime.naiaCard,
		);
		setNctRuntimeByCardId((prev) => {
			const current = prev[selectedRecord.id];
			if (!current) return prev;
			return {
				...prev,
				[selectedRecord.id]: {
					...current,
					stageState: switchResult.state,
				},
			};
		});
		bridge.pushNctStageContext?.(nextContext);
	}

	function handleToggleNctExportVoiceRef(includeVoiceRef: boolean) {
		if (!selectedRecord) return;
		setNctRuntimeByCardId((prev) => {
			const current = prev[selectedRecord.id];
			if (!current) return prev;
			return {
				...prev,
				[selectedRecord.id]: {
					...current,
					includeVoiceRef,
					exportStatus: null,
				},
			};
		});
	}

	function handlePrepareNctExport() {
		if (!selectedRecord || !selectedNctRuntime) return;
		const entries = selectedNctRuntime.nctPackage.entries.map((entry) => ({
			path: entry.path,
			bytes: new Uint8Array(0),
		}));
		const audioPreset = selectedNctRuntime.nctPackage.audioPreset ?? {};
		const exportResult = prepareNctExportEntries(entries, audioPreset, {
			includeVoiceRef: selectedNctRuntime.includeVoiceRef,
		});
		const exportStatus: NctExportCheckStatus = exportResult.ok
			? exportResult.excludedVoiceRef
				? { kind: "excluded", entryCount: exportResult.entries.length }
				: { kind: "included", entryCount: exportResult.entries.length }
			: { kind: "missing_consent" };

		setNctRuntimeByCardId((prev) => {
			const current = prev[selectedRecord.id];
			if (!current) return prev;
			return {
				...prev,
				[selectedRecord.id]: {
					...current,
					exportStatus,
				},
			};
		});
	}

	function triggerFilePicker() {
		if (!storageReady || writePending.current) return;
		setErrorCode(null);
		if (fileInputRef.current) {
			fileInputRef.current.value = "";
			fileInputRef.current.click();
		}
	}

	function handleStartRoleplay() {
		if (!selectedRecord || !previewPromptResult) return;
		const serializedLength = measureSerializedContextLength(
			previewPromptResult.context,
		);
		if (serializedLength > MAX_SERIALIZED_CONTEXT_CHARS) {
			Logger.warn(TAG, "roleplay context exceeds shell limit", {
				serializedLength,
			});
			setErrorCode("CONTEXT_TOO_LARGE");
			return;
		}
		Logger.info(TAG, "starting character roleplay", {
			cardId: selectedRecord.id,
			character: selectedRecord.card.name,
		});
		setErrorCode(null);
		bridge.pushContext(previewPromptResult.context);
		setActiveCardId(selectedRecord.id);
		setActiveResult(previewPromptResult);
	}

	function handleStopRoleplay() {
		Logger.info(TAG, "stopping character roleplay");
		bridge.pushContext(null);
		setActiveCardId(null);
		setActiveResult(null);
	}

	function requestDeleteCard(record: StoredCardRecord) {
		if (record.builtIn) return;
		setStorageError(null);
		setPendingDeleteRecord(record);
	}

	function cancelDeleteCard() {
		setPendingDeleteRecord(null);
		deleteTriggerButtonRef.current?.focus();
		queueMicrotask(() => {
			deleteTriggerButtonRef.current?.focus();
		});
	}

	async function executeDeleteCard(record: StoredCardRecord) {
		if (record.builtIn) return;
		Logger.info(TAG, "deleting imported card", {
			cardId: record.id,
			name: record.card.name,
		});
		setPendingDeleteRecord(null);
		let store = storageRef.current;
		if (!store && storageInitPromiseRef.current) {
			store = await storageInitPromiseRef.current;
		}
		if (store) {
			try {
				await store.removeCard(record.id);
			} catch (err) {
				Logger.warn(TAG, "failed removing card from storage", {
					error: String(err),
				});
				setStorageError({ kind: "delete", record });
				deleteTriggerButtonRef.current?.focus();
				return;
			}
		}
		deletedIdsRef.current.add(record.id);
		setStorageError(null);
		if (activeCardId === record.id) {
			bridge.pushContext(null);
			setActiveCardId(null);
			setActiveResult(null);
		}
		const deletedIndex = allCards.findIndex((item) => item.id === record.id);
		const remainingAll = allCards.filter((item) => item.id !== record.id);
		const nextFocusRecord =
			deletedIndex >= 0 && deletedIndex < remainingAll.length
				? remainingAll[deletedIndex]
				: remainingAll.length > 0
					? remainingAll[remainingAll.length - 1]
					: null;

		const remaining = importedCards.filter((item) => item.id !== record.id);
		setImportedCards(remaining);
		setNctRuntimeByCardId((prev) => {
			if (!(record.id in prev)) return prev;
			const next = { ...prev };
			delete next[record.id];
			return next;
		});
		if (selectedCardId === record.id) {
			setSelectedCardId(nextFocusRecord?.id ?? "");
			setGreetingIndex(0);
		}

		const applyPostDeleteFocus = () => {
			if (nextFocusRecord) {
				const btn = cardRowButtonsRef.current.get(nextFocusRecord.id);
				if (btn) {
					btn.focus();
					return;
				}
			}
			if (importButtonRef.current && !importButtonRef.current.disabled) {
				importButtonRef.current.focus();
				return;
			}
			cardListRef.current?.focus();
		};
		applyPostDeleteFocus();
		queueMicrotask(applyPostDeleteFocus);
	}

	async function handleRetryStorageAction() {
		if (!storageError) return;
		const { kind, record } = storageError;
		if (kind === "save") {
			await writeCard(async () => {
				await persistImportedRecord(record);
			});
		} else {
			await executeDeleteCard(record);
		}
	}

	const isCurrentCardActive =
		Boolean(selectedRecord) && activeCardId === selectedRecord?.id;
	const activeRecord = useMemo(
		() => allCards.find((item) => item.id === activeCardId) ?? null,
		[allCards, activeCardId],
	);

	return (
		<section className="charcard-app" aria-label={msg("charcard.title")} data-empty={storageReady && !allCards.length}>
			<header className="charcard-app__header">
				<div className="charcard-app__header-text">
					<h1>{msg("charcard.title")}</h1>
					<p data-testid="charcard-storage-hint">
						{msg(
							storageMode === "memory"
								? "charcard.subtitleMemoryOnly"
								: "charcard.subtitle",
						)}
					</p>
				</div>
				<div
					className="charcard-app__header-actions"
					aria-busy={!storageReady || writing}
					aria-label={msg("charcard.toolbarLabel")}
				>
					<button
						type="button"
						className="charcard-app__btn"
						aria-expanded={creating}
						disabled={!storageReady || writing}
						data-track-id="charcard.app.create_card"
						onClick={() => setCreating((open) => !open)}
					>
						{msg("charcard.createButton")}
					</button>
					<button
						ref={importButtonRef}
						type="button"
						className="charcard-app__btn"
						disabled={!storageReady || writing}
						aria-busy={!storageReady || writing}
						data-usage-event="char-card-app.main-merge-1.click"
						onClick={triggerFilePicker}
						data-testid="charcard-import-button"
					>
						{msg(
							storageReady
								? "charcard.importButton"
								: "charcard.importPreparing",
						)}
					</button>
					{showHostActions ? (
						<>
							<button
								type="button"
								className="charcard-app__btn"
								data-track-id="charcard.app.open_avatar"
								onClick={() => requestOpenSettingsTab("avatar", "nva-manage")}
								data-testid="charcard-open-avatar-button"
								title={msg("charcard.openAvatarHint")}
							>
								{msg("charcard.openAvatar")}
							</button>
							<button
								type="button"
								className="charcard-app__btn"
								data-track-id="charcard.app.open_character_theme"
								onClick={() => requestOpenSettingsTab("avatar", "theme-import")}
								data-testid="charcard-open-theme-button"
								title={msg("charcard.openCharacterThemeHint")}
							>
								{msg("charcard.openCharacterTheme")}
							</button>
						</>
					) : null}
					<input
						ref={fileInputRef}
						type="file"
						accept=".png,.json,.charx,.risum,.nct,image/png,application/json,application/zip"
						className="charcard-app__file-input"
						data-testid="charcard-file-input"
						onChange={(e) => {
							const file = e.target.files?.[0];
							if (file) void writeCard(() => handleFileImport(file));
						}}
					/>
				</div>
			</header>
			{writing && (
				<output className="charcard-app__notice" aria-live="polite">
					{msg("charcard.saving")}
				</output>
			)}
			{creating && (
				<form
					className="charcard-app__create-form"
					aria-label={msg("charcard.createButton")}
					onSubmit={(event) => {
						event.preventDefault();
						const fields = new FormData(event.currentTarget);
						void writeCard(() => createCard(fields));
					}}
				>
					<label className="charcard-app__field-row">
						{msg("charcard.name")}
						<input name="name" required maxLength={100} disabled={writing} />
					</label>
					<label className="charcard-app__field-row">
						{msg("charcard.descriptionField")}
						<textarea
							name="description"
							rows={2}
							maxLength={4000}
							disabled={writing}
						/>
					</label>
					<label className="charcard-app__field-row">
						{msg("charcard.greetingField")}
						<input name="greeting" maxLength={1000} disabled={writing} />
					</label>
					<button
						className="charcard-app__btn charcard-app__btn--primary"
						type="submit"
						disabled={writing}
					>
						{msg("charcard.save")}
					</button>
				</form>
			)}

			{storageMode === "memory" ? (
				<div
					className="charcard-app__notice charcard-app__notice--warn"
					data-testid="charcard-memory-banner"
					role="status"
				>
					{msg("charcard.memoryOnlyBanner")}
				</div>
			) : null}

			{activeRecord ? (
				<div
					className="charcard-app__active-bar"
					data-testid="charcard-active-banner"
				>
					<div className="charcard-app__active-info">
						<span className="charcard-app__active-dot" />
						<strong>
							{msg("charcard.activeBanner", { name: activeRecord.card.name })}
						</strong>
						<span>
							{msg("charcard.activeHint", { name: activeRecord.card.name })}
						</span>
					</div>
					<button
						type="button"
						className="charcard-app__btn charcard-app__btn--danger"
						data-usage-event="char-card-app.main-merge-2.click"
						onClick={handleStopRoleplay}
						data-testid="charcard-stop-banner-button"
					>
						{msg("charcard.stopRoleplay")}
					</button>
				</div>
			) : null}

			<div className="charcard-app__body">
				<aside
					className={`charcard-app__sidebar ${dragOver ? "charcard-app__sidebar--drag" : ""}`}
					aria-label={msg("charcard.cardListLabel")}
					onDragOver={(e) => {
						e.preventDefault();
						if (!storageReady || writing) return;
						setDragOver(true);
					}}
					onDragLeave={() => setDragOver(false)}
					onDrop={(e) => {
						e.preventDefault();
						setDragOver(false);
						const file = e.dataTransfer?.files?.[0];
						if (file) void writeCard(() => handleFileImport(file));
					}}
				>
					<h2 className="charcard-app__sidebar-title">
						{msg("charcard.libraryTitle")}
					</h2>
					<button
						type="button"
						className="charcard-app__dropzone"
						disabled={!storageReady || writing}
						aria-busy={!storageReady || writing}
						data-usage-event="char-card-app.main-merge-3.click"
						onClick={triggerFilePicker}
					>
						<span>
							{storageReady
								? msg("charcard.importDropHint")
								: msg("charcard.importPreparing")}
						</span>
					</button>

					<ul
						ref={cardListRef}
						tabIndex={-1}
						className="charcard-app__list"
						data-testid="charcard-list"
						aria-label={msg("charcard.libraryTitle")}
					>
						{allCards.map((item) => {
							const isSelected = item.id === selectedRecord?.id;
							const isPlaying = item.id === activeCardId;
							return (
								<li key={item.id} className="charcard-app__list-item">
									<button
										ref={(el) => {
											if (el) {
												cardRowButtonsRef.current.set(item.id, el);
											} else {
												cardRowButtonsRef.current.delete(item.id);
											}
										}}
										type="button"
										aria-pressed={isSelected}
										className={`charcard-app__card-row ${isSelected ? "charcard-app__card-row--selected" : ""}`}
										data-usage-event="char-card-app.main-merge-4.click"
										onClick={() => handleSelectCard(item.id)}
										data-testid={`charcard-item-${item.id}`}
									>
										<CardPortrait
											record={item}
											fallback={avatarImageUrl}
											thumbnail
										/>
										<span className="charcard-app__card-meta">
											<span className="charcard-app__card-name">
												{item.card.name}
											</span>
											<span className="charcard-app__card-badges">
												<span className="charcard-app__badge">
													{item.builtIn
														? msg("charcard.sampleBadge")
														: msg("charcard.importedBadge")}
												</span>
												<span className="charcard-app__badge">
													{item.card.specVersion.toUpperCase()}
												</span>
												{isPlaying ? (
													<span className="charcard-app__badge charcard-app__badge--playing">
														<ShellIcon name="dot" size={13} />
													</span>
												) : null}
											</span>
										</span>
									</button>
								</li>
							);
						})}
					</ul>
				</aside>

				<main className="charcard-app__detail">
					{importNotice ? (
						<output
							className="charcard-app__notice"
							data-testid="charcard-import-notice"
						>
							{importNotice}
						</output>
					) : null}
					{errorCode ? (
						<div
							className="charcard-app__error-panel"
							role="alert"
							data-testid="charcard-error-panel"
						>
							<h2>
								{msg(
									errorCode === "STORAGE_VALUE_TOO_LARGE"
										? "charcard.storageErrorSave"
										: "charcard.errorTitle",
								)}
							</h2>
							<p>{msg(`charcard.error.${errorCode}`)}</p>
							<div className="charcard-app__error-actions">
								<button
									type="button"
									className="charcard-app__btn charcard-app__btn--primary"
									data-usage-event="char-card-app.main-merge-5.click"
									onClick={triggerFilePicker}
									data-testid="charcard-error-retry"
								>
									{msg("charcard.errorChooseAnother")}
								</button>
								<button
									type="button"
									className="charcard-app__btn"
									data-usage-event="char-card-app.main-merge-6.click"
									onClick={() => setErrorCode(null)}
									data-testid="charcard-error-dismiss"
								>
									{msg("charcard.errorDismiss")}
								</button>
							</div>
						</div>
					) : null}

					{storageError ? (
						<div
							className="charcard-app__error-panel"
							role="alert"
							data-testid="charcard-storage-error"
						>
							<p>
								{msg(
									storageError.kind === "save"
										? "charcard.storageErrorSave"
										: "charcard.storageErrorDelete",
								)}
							</p>
							<div className="charcard-app__error-actions">
								<button
									type="button"
									className="charcard-app__btn charcard-app__btn--primary"
									data-usage-event="char-card-app.main-merge-7.click"
									onClick={() => void handleRetryStorageAction()}
									data-testid="charcard-storage-retry"
								>
									{msg("charcard.storageErrorRetry")}
								</button>
								<button
									type="button"
									className="charcard-app__btn"
									data-usage-event="char-card-app.main-merge-8.click"
									onClick={() => setStorageError(null)}
									data-testid="charcard-storage-dismiss"
								>
									{msg("charcard.storageErrorDismiss")}
								</button>
							</div>
						</div>
					) : null}

					{selectedRecord ? (
						<div className="charcard-app__detail-content">
							<button
								type="button"
								className="charcard-app__btn charcard-app__back-btn"
								onClick={focusSelectedCardRow}
								data-testid="charcard-back-to-list"
							>
								{msg("charcard.backToList")}
							</button>
							{selectedRecord.imageOmitted ? (
								<output
									className="charcard-app__notice charcard-app__notice--warn"
									data-testid="charcard-image-warning"
								>
									{msg("charcard.imageOmitted")}
								</output>
							) : null}
							<div className="charcard-app__profile">
								<div
									className="charcard-app__avatar"
									data-testid="charcard-avatar"
								>
									{avatarUrl ? (
										<img
											src={avatarUrl}
											alt={selectedRecord.card.name}
											className="charcard-app__avatar-img"
											data-testid="charcard-avatar-img"
										/>
									) : (
										<span
											className="charcard-app__avatar-letter"
											data-testid="charcard-avatar-letter"
										>
											{getInitialChar(selectedRecord.card.name)}
										</span>
									)}
								</div>

								<div className="charcard-app__profile-info">
									<div className="charcard-app__title-row">
										<h2
											ref={detailHeadingRef}
											tabIndex={-1}
											data-testid="charcard-detail-name"
										>
											{selectedRecord.card.name}
										</h2>
										<span className="charcard-app__badge">
											{selectedRecord.card.specVersion.toUpperCase()} ·{" "}
											{selectedRecord.card.sourceFormat.toUpperCase()}
										</span>
									</div>

									<p className="charcard-app__creator">
										<strong>{msg("charcard.creatorLabel")}:</strong>{" "}
										{selectedRecord.card.creator ||
											msg("charcard.creatorUnknown")}
									</p>

									{selectedRecord.card.tags.length > 0 ? (
										<div
											className="charcard-app__tags"
											aria-label={msg("charcard.tagsLabel")}
										>
											{selectedRecord.card.tags.map((tag) => (
												<span key={tag} className="charcard-app__tag">
													#{tag}
												</span>
											))}
										</div>
									) : null}
								</div>
							</div>

							<div className="charcard-app__controls-card">
								<div className="charcard-app__field-row">
									<label htmlFor="charcard-user-name">
										{msg("charcard.userNameLabel")}
									</label>
									<input
										id="charcard-user-name"
										type="text"
										value={userName}
										placeholder={msg("charcard.userNamePlaceholder")}
										onChange={(e) => setUserName(e.target.value)}
										data-testid="charcard-username-input"
									/>
								</div>

								{greetingsList.length > 1 ? (
									<div className="charcard-app__field-row">
										<label htmlFor="charcard-greeting-select">
											{msg("charcard.greetingSelectLabel")}
										</label>
										<select
											id="charcard-greeting-select"
											value={safeGreetingIndex}
											data-usage-event="char-card-app.main-merge-9.select"
											onChange={(e) => setGreetingIndex(Number(e.target.value))}
											data-testid="charcard-greeting-select"
										>
											{greetingsList.map((opt) => (
												<option key={opt.optionKey} value={opt.optionValue}>
													{opt.optionValue === 0
														? msg("charcard.greetingOptionDefault")
														: msg("charcard.greetingOptionAlt", {
																index: opt.optionValue,
															})}
												</option>
											))}
										</select>
									</div>
								) : null}

								<div className="charcard-app__action-buttons">
									{isCurrentCardActive ? (
										<button
											type="button"
											className="charcard-app__btn charcard-app__btn--danger"
											data-track-id="charcard.app.stop_roleplay"
											data-usage-event="char-card-app.main-merge-11.click"
											onClick={handleStopRoleplay}
											data-testid="charcard-stop-button"
										>
											{msg("charcard.stopRoleplay")}
										</button>
									) : (
										<button
											type="button"
											className="charcard-app__btn charcard-app__btn--primary"
											disabled={!storageReady || writing}
											data-track-id="charcard.app.detail_start_roleplay"
											onClick={handleStartRoleplay}
											data-testid="charcard-detail-start-button"
										>
											{msg("charcard.detailStartRoleplay")}
										</button>
									)}

									{!selectedRecord.builtIn ? (
										<button
											ref={deleteTriggerButtonRef}
											type="button"
											className="charcard-app__btn charcard-app__btn--secondary"
											data-usage-event="char-card-app.main-merge-12.click"
											onClick={() => requestDeleteCard(selectedRecord)}
											data-testid="charcard-delete-button"
										>
											{msg("charcard.deleteCard")}
										</button>
									) : null}
								</div>
							</div>

							<section
								className="charcard-app__model-scope"
								data-testid="charcard-model-scope"
								aria-label={msg("charcard.modelScopeTitle")}
							>
								<h3>{msg("charcard.modelScopeTitle")}</h3>
								<p>{msg("charcard.modelScopeHint")}</p>
								<ul>
									<li>
										{msg("charcard.scopeName")}: {selectedRecord.card.name}
									</li>
									<li>
										{msg("charcard.scopeUser")}: {effectiveUserName}
									</li>
									<li>
										{msg("charcard.scopeGreeting")}:{" "}
										{previewGreeting || msg("charcard.greetingEmpty")}
									</li>
									{selectedRecord.card.description ? (
										<li>{msg("charcard.scopeDescription")}</li>
									) : null}
									{selectedRecord.card.personality ? (
										<li>{msg("charcard.scopePersonality")}</li>
									) : null}
									{selectedRecord.card.scenario ? (
										<li>{msg("charcard.scopeScenario")}</li>
									) : null}
									{selectedRecord.card.mes_example ? (
										<li>{msg("charcard.scopeExamples")}</li>
									) : null}
									<li>
										{msg("charcard.scopeLorebook", {
											count: activeLorebookCount,
										})}
									</li>
									{(isCurrentCardActive
										? activeResult?.truncated
										: previewPromptResult?.truncated) ? (
										<li>{msg("charcard.scopeTrimmed")}</li>
									) : null}
								</ul>
							</section>

							{selectedNctRuntime &&
							selectedNctRuntime.stageState.scenes.length > 0 ? (
								<section
									className="charcard-app__nct-stage-panel"
									data-testid="charcard-nct-stage-panel"
									aria-label={msg("charcard.nctStageTitle")}
								>
									<div className="charcard-app__nct-stage-header">
										<h3>{msg("charcard.nctStageTitle")}</h3>
										<span
											className="charcard-app__badge"
											data-testid="nct-stage-speech-tier"
										>
											{msg("charcard.nctStageSpeechTierLabel")}:{" "}
											{selectedNctRuntime.stageState.avatar.speechTier}
										</span>
									</div>
									<div className="charcard-app__nct-scene-buttons">
										<button
											type="button"
											className={`charcard-app__btn ${selectedNctRuntime.stageState.activeSceneId === null ? "charcard-app__btn--primary" : ""}`}
											aria-pressed={
												selectedNctRuntime.stageState.activeSceneId === null
											}
											onClick={() => handleSelectNctScene(null)}
											data-testid="nct-scene-btn-default"
										>
											{msg("charcard.nctStageDefaultScene")}
										</button>
										{selectedNctRuntime.stageState.scenes.map((scene) => {
											const isActive =
												selectedNctRuntime.stageState.activeSceneId ===
												scene.id;
											return (
												<button
													key={scene.id}
													type="button"
													className={`charcard-app__btn ${isActive ? "charcard-app__btn--primary" : ""}`}
													aria-pressed={isActive}
													onClick={() => handleSelectNctScene(scene.id)}
													data-testid={`nct-scene-btn-${scene.id}`}
												>
													{scene.name}
												</button>
											);
										})}
									</div>
									<dl className="charcard-app__nct-stage-summary">
										<div>
											<dt>{msg("charcard.nctStageActiveSceneLabel")}</dt>
											<dd data-testid="nct-stage-active-scene">
												{selectedNctContext?.activeSceneName ??
													msg("charcard.nctStageDefaultScene")}
											</dd>
										</div>
										<div>
											<dt>{msg("charcard.nctStageBackgroundLabel")}</dt>
											<dd data-testid="nct-stage-active-bg">
												{selectedNctRuntime.stageState.activeBackgroundPath ??
													msg("charcard.nctStageNone")}
											</dd>
										</div>
										<div>
											<dt>{msg("charcard.nctStageBgmLabel")}</dt>
											<dd data-testid="nct-stage-active-bgm">
												{selectedNctRuntime.stageState.activeBgmPath ??
													msg("charcard.nctStageNone")}
											</dd>
										</div>
									</dl>
									<div className="charcard-app__nct-export-controls">
										<label className="charcard-app__nct-export-toggle">
											<input
												type="checkbox"
												checked={selectedNctRuntime.includeVoiceRef}
												onChange={(e) =>
													handleToggleNctExportVoiceRef(e.target.checked)
												}
												data-testid="nct-export-include-voice-ref"
											/>
											<span>
												{msg("charcard.nctExportIncludeVoiceRefLabel")}
											</span>
										</label>
										<button
											type="button"
											className="charcard-app__btn"
											onClick={handlePrepareNctExport}
											data-testid="nct-export-prepare-btn"
										>
											{msg("charcard.nctExportPrepareButton")}
										</button>
									</div>
									{selectedNctRuntime.exportStatus ? (
										<output
											className={`charcard-app__notice ${selectedNctRuntime.exportStatus.kind === "missing_consent" ? "charcard-app__notice--warn" : ""}`}
											data-testid="nct-export-status"
										>
											{selectedNctRuntime.exportStatus.kind === "excluded"
												? msg("charcard.nctExportExcludedVoiceRef", {
														count: selectedNctRuntime.exportStatus.entryCount,
													})
												: selectedNctRuntime.exportStatus.kind === "included"
													? msg("charcard.nctExportIncludedVoiceRef", {
															count: selectedNctRuntime.exportStatus.entryCount,
														})
													: msg("charcard.nctExportMissingConsent")}
										</output>
									) : null}
								</section>
							) : null}

							{(isCurrentCardActive ? activeResult : previewPromptResult)
								?.truncated ? (
								<div
									className="charcard-app__notice charcard-app__notice--warn"
									data-testid="charcard-truncated-notice"
								>
									{msg("charcard.truncatedNotice", {
										parts: (
											(isCurrentCardActive
												? activeResult?.truncatedParts
												: previewPromptResult?.truncatedParts) ?? []
										)
											.map((part) => msg(`charcard.truncatedPart.${part}`))
											.join(", "),
									})}
								</div>
							) : null}

							<div className="charcard-app__greeting-box">
								<h3>{msg("charcard.greetingPreviewTitle")}</h3>
								<blockquote
									className="charcard-app__speech-bubble"
									data-testid="charcard-greeting-bubble"
								>
									{previewGreeting || msg("charcard.greetingEmpty")}
								</blockquote>
							</div>

							{selectedRecord.card.creator_notes ? (
								<details className="charcard-app__Section-collapse">
									<summary>{msg("charcard.creatorNotesSummary")}</summary>
									<p className="charcard-app__plain-text">
										{selectedRecord.card.creator_notes}
									</p>
								</details>
							) : null}

							{selectedRecord.card.description ? (
								<div className="charcard-app__section">
									<h3>{msg("charcard.descriptionSection")}</h3>
									<p
										className="charcard-app__plain-text"
										data-testid="charcard-description-text"
									>
										{replaceCardMacros(
											selectedRecord.card.description,
											selectedRecord.card.name,
											effectiveUserName,
										)}
									</p>
								</div>
							) : null}

							{selectedRecord.card.personality ? (
								<div className="charcard-app__section">
									<h3>{msg("charcard.personalitySection")}</h3>
									<p className="charcard-app__plain-text">
										{replaceCardMacros(
											selectedRecord.card.personality,
											selectedRecord.card.name,
											effectiveUserName,
										)}
									</p>
								</div>
							) : null}

							{selectedRecord.card.scenario ? (
								<div className="charcard-app__section">
									<h3>{msg("charcard.scenarioSection")}</h3>
									<p className="charcard-app__plain-text">
										{replaceCardMacros(
											selectedRecord.card.scenario,
											selectedRecord.card.name,
											effectiveUserName,
										)}
									</p>
								</div>
							) : null}

							{activeLorebookCount > 0 ? (
								<div className="charcard-app__section">
									<h3>
										{msg("charcard.lorebookSection", {
											count: activeLorebookCount,
										})}
									</h3>
									<ul className="charcard-app__lore-list">
										{selectedRecord.card.character_book.entries
											.filter((e) => e.enabled && e.content.trim().length > 0)
											.map((entry) => (
												<li key={entry.id} className="charcard-app__lore-item">
													<strong>
														{entry.name || entry.keys.join(", ") || entry.id}
													</strong>
													<span>
														{replaceCardMacros(
															entry.content,
															selectedRecord.card.name,
															effectiveUserName,
														)}
													</span>
												</li>
											))}
									</ul>
								</div>
							) : null}
						</div>
					) : (
						<div className="charcard-app__empty" data-testid="charcard-empty">
							{storageReady && !creating && <>
								<svg width="48" height="48" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
									<rect x="8" y="5" width="32" height="37" rx="7" />
									<circle cx="24" cy="18" r="5" />
									<path d="M15 34c0-10 18-10 18 0" strokeLinecap="round" />
								</svg>
								<h2>{msg("charcard.noCardSelected")}</h2>
								<p>{msg("charcard.emptyHint")}</p>
							</>}
						</div>
					)}
				</main>
			</div>

			<div className="charcard-app__help" data-testid="charcard-help">
				<details
					className="charcard-app__help-details"
					data-testid="charcard-concept"
				>
					<summary>{msg("charcard.conceptTitle")}</summary>
					<p>{msg("charcard.conceptBody")}</p>
				</details>
				<details
					className="charcard-app__help-details"
					data-testid="charcard-discover"
				>
					<summary>{msg("charcard.discoverTitle")}</summary>
					<p>{msg("charcard.discoverHint")}</p>
					<div className="charcard-app__discover-links">
						{CARD_DISCOVERY_LINKS.map((link) => (
							<a
								key={link.href}
								href={link.href}
								target="_blank"
								rel="noopener noreferrer"
								data-track-id="charcard.app.discover_gallery"
							>
								{link.name} <span aria-hidden="true"><ShellIcon name="externalLink" size={17} /></span>
							</a>
						))}
						<a
							href={buildAvatarThemeExploreUrl(locale)}
							target="_blank"
							rel="noopener noreferrer"
							data-track-id="charcard.app.discover_explore"
						>
							{msg("charcard.discoverExplore")} <span aria-hidden="true"><ShellIcon name="externalLink" size={17} /></span>
						</a>
						<a
							href={buildStudioCreateUrl(locale)}
							target="_blank"
							rel="noopener noreferrer"
							data-track-id="charcard.app.discover_studio"
						>
							{msg("charcard.discoverStudio")} <span aria-hidden="true"><ShellIcon name="externalLink" size={17} /></span>
						</a>
					</div>
				</details>
				<details
					className="charcard-app__help-details"
					data-testid="charcard-glossary"
				>
					<summary>{msg("charcard.glossaryTitle")}</summary>
					<p>{msg("charcard.glossaryBody")}</p>
				</details>
			</div>

			{pendingDeleteRecord ? (
				<div
					className="charcard-app__modal-backdrop"
					data-testid="charcard-delete-dialog-backdrop"
				>
					<div
						className="charcard-app__modal"
						role="alertdialog"
						aria-modal="true"
						aria-labelledby="charcard-delete-dialog-title"
						aria-describedby="charcard-delete-dialog-desc"
						data-testid="charcard-delete-dialog"
					>
						<h2 id="charcard-delete-dialog-title">
							{msg("charcard.deleteConfirmTitle")}
						</h2>
						<p id="charcard-delete-dialog-desc">
							{msg("charcard.deleteConfirm", {
								name: pendingDeleteRecord.card.name,
							})}
						</p>
						<div className="charcard-app__modal-actions">
							<button
								ref={cancelDeleteButtonRef}
								type="button"
								className="charcard-app__btn"
								data-usage-event="char-card-app.main-merge-13.click"
								onClick={cancelDeleteCard}
								data-testid="charcard-delete-cancel"
							>
								{msg("charcard.deleteCancelAction")}
							</button>
							<button
								type="button"
								className="charcard-app__btn charcard-app__btn--danger"
								data-usage-event="char-card-app.main-merge-14.click"
								onClick={() => void executeDeleteCard(pendingDeleteRecord)}
								data-testid="charcard-delete-confirm"
							>
								{msg("charcard.deleteConfirmAction")}
							</button>
						</div>
					</div>
				</div>
			) : null}
		</section>
	);
}
