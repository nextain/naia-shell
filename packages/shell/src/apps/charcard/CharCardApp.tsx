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
import { MAX_NCT_LOCAL_COMPRESSED_BYTES } from "./nct-package";
import {
	type BuildRoleplayPromptResult,
	MAX_SERIALIZED_CONTEXT_CHARS,
	type RoleplayContextPayload,
	buildRoleplayPrompt,
	measureSerializedContextLength,
	replaceCardMacros,
} from "./prompt-builder";
import { MAX_RISUM_FILE_BYTES } from "./risum-parser";
import { getBundledSampleCardRecords } from "./sample-cards";
import "./charcard.css";

const TAG = "CharCardApp";

export type CharCardUiErrorCode =
	| CardParseErrorCode
	| "CONTEXT_TOO_LARGE"
	| "STORAGE_VALUE_TOO_LARGE";

export interface CharCardContextBridge {
	pushContext: (context: RoleplayContextPayload | null) => void;
}

export interface CharCardAppProps {
	bridge?: CharCardContextBridge;
	storage?: CardStorageAdapter;
	localeOverride?: string;
	avatarImageUrl?: string;
}

interface PendingStorageError {
	kind: "save" | "delete";
	record: StoredCardRecord;
}

const defaultBridge: CharCardContextBridge = {
	pushContext(context) {
		window.parent.postMessage({ type: "naia-app:context", context }, "*");
	},
};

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
}: CharCardAppProps) {
	const locale = resolveCharCardLocale(localeOverride);
	const msg = (
		key: CharCardMessageKey,
		params?: Readonly<Record<string, string | number>>,
	) => charCardText(key, params, locale);

	const samples = useMemo(() => getBundledSampleCardRecords(), []);
	const [importedCards, setImportedCards] = useState<StoredCardRecord[]>([]);
	const [storageMode, setStorageMode] =
		useState<CardStorageAdapter["mode"]>("indexeddb");
	const [selectedCardId, setSelectedCardId] = useState<string>(
		samples[0]?.id ?? "",
	);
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

	const allCards = useMemo(
		() => [...importedCards, ...samples],
		[importedCards, samples],
	);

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

	async function persistImportedRecord(record: StoredCardRecord) {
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
				return;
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

		await persistImportedRecord(
			newStoredCard(result.card, file.name, imageBlob, result.imageOmitted),
		);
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
			await writeCard(() => persistImportedRecord(record));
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
		<section className="charcard-app" aria-label={msg("charcard.title")}>
			<header className="charcard-app__header">
				<div>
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
				>
					<button
						type="button"
						className="charcard-app__btn"
						aria-expanded={creating}
						disabled={!storageReady || writing}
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
					<button
						type="button"
						className="charcard-app__btn charcard-app__btn--primary"
						disabled={!storageReady || writing || creating || !selectedRecord}
						title={msg(
							isCurrentCardActive
								? "charcard.updateRoleplay"
								: "charcard.startRoleplay",
						)}
						data-usage-event="char-card-app.main-merge-10.click"
						onClick={handleStartRoleplay}
						data-testid="charcard-start-button"
					>
						{msg("charcard.apply")}
					</button>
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
										onClick={() => {
											setErrorCode(null);
											setSelectedCardId(item.id);
											setGreetingIndex(0);
										}}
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
														●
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
										<h2 data-testid="charcard-detail-name">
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
											data-usage-event="char-card-app.main-merge-11.click"
											onClick={handleStopRoleplay}
											data-testid="charcard-stop-button"
										>
											{msg("charcard.stopRoleplay")}
										</button>
									) : null}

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
						<div className="charcard-app__empty">
							<p>{msg("charcard.noCardSelected")}</p>
						</div>
					)}
				</main>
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
