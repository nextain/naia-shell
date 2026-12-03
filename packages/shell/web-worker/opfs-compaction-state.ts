import type {
	AnchoredCompactionState,
	AnchoredHandoffSections,
} from "@naia-agent/composition/browser-agent.js";
import type { EncryptedAccountOpfsStore } from "../src/lib/web-runtime/opfs-encrypted-store";

export const COMPACTION_STATE_DIR = ".naia";
export const COMPACTION_STATE_FILE = "compaction-state.json";
const COMPACTION_STATE_PATH = `${COMPACTION_STATE_DIR}/${COMPACTION_STATE_FILE}`;

export interface OpfsCompactionWritableLike {
	write(data: string): Promise<void>;
	close(): Promise<void>;
	abort?(reason?: unknown): Promise<void>;
}

export interface OpfsCompactionFileLike {
	text(): Promise<string>;
}

export interface OpfsCompactionFileHandleLike {
	getFile(): Promise<OpfsCompactionFileLike>;
	createWritable?: () => Promise<OpfsCompactionWritableLike>;
}

export interface OpfsCompactionDirectoryHandleLike {
	getDirectoryHandle(
		name: string,
		options?: { create?: boolean },
	): Promise<OpfsCompactionDirectoryHandleLike>;
	getFileHandle(
		name: string,
		options?: { create?: boolean },
	): Promise<OpfsCompactionFileHandleLike>;
}

export interface OpfsCompactionStateStore {
	loadState(): Promise<AnchoredCompactionState | undefined>;
	saveState(state: AnchoredCompactionState): Promise<void>;
}

export interface OpfsCompactionStateStoreOptions {
	getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}

function isStringRecord(
	value: unknown,
): value is Readonly<Record<string, string>> {
	if (!isPlainObject(value)) return false;
	return Object.values(value).every((item) => typeof item === "string");
}

function isValidSections(value: unknown): value is AnchoredHandoffSections {
	if (!isPlainObject(value)) return false;
	return (
		typeof value.goal === "string" &&
		isStringArray(value.decisions) &&
		isStringArray(value.constraints) &&
		isStringArray(value.filesModified) &&
		isStringArray(value.numbersAndDates) &&
		isStringArray(value.openItems) &&
		isStringArray(value.supersededValues)
	);
}

function isValidAnchoredCompactionState(
	value: unknown,
): value is AnchoredCompactionState {
	if (!isPlainObject(value)) return false;
	if (value.version !== 1) return false;
	if (!isValidSections(value.sections)) return false;
	if (value.baseSections !== undefined && !isValidSections(value.baseSections))
		return false;
	if (typeof value.lastRecap !== "string") return false;
	if (value.lastHandoff !== undefined && !isPlainObject(value.lastHandoff))
		return false;
	if (
		typeof value.compactedCount !== "number" ||
		!Number.isFinite(value.compactedCount) ||
		value.compactedCount < 0
	) {
		return false;
	}
	if (
		value.baseCompactedCount !== undefined &&
		(typeof value.baseCompactedCount !== "number" ||
			!Number.isFinite(value.baseCompactedCount) ||
			value.baseCompactedCount < 0)
	) {
		return false;
	}
	if (value.sessionId !== undefined && typeof value.sessionId !== "string")
		return false;
	if (
		value.headOriginSig !== undefined &&
		typeof value.headOriginSig !== "string"
	) {
		return false;
	}
	if (
		value.lastHeadLength !== undefined &&
		(typeof value.lastHeadLength !== "number" ||
			!Number.isFinite(value.lastHeadLength) ||
			value.lastHeadLength < 0)
	) {
		return false;
	}
	if (
		value.lastHeadEndSig !== undefined &&
		typeof value.lastHeadEndSig !== "string"
	) {
		return false;
	}
	if (value.tailSigs !== undefined && !isStringArray(value.tailSigs))
		return false;
	if (value.overrideMap !== undefined && !isStringRecord(value.overrideMap))
		return false;
	if (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt))
		return false;
	return true;
}

/**
 * OPFS `.naia/compaction-state.json` 영속 저장소.
 * `opts.getEncryptedStore`가 유효한 `EncryptedAccountOpfsStore`를 반환하면
 * 계정별 격리 + `AES-256-GCM`(`NAIAENC1`) 암호화 경로로 저장·복원한다.
 * 미지정 또는 `null` 반환 시 기존 미암호화 OPFS 경로를 사용한다.
 * 파일 부재·손상 JSON·스키마 불일치·복호화 실패(`OpfsCryptoError`)·OPFS 권한/용량 오류 시
 * 예외를 전파하지 않고 best-effort(`loadState → undefined`, `saveState → no-op`)로 동작한다.
 */
export function makeOpfsCompactionStateStore(
	getRoot: () => Promise<OpfsCompactionDirectoryHandleLike>,
	opts?: OpfsCompactionStateStoreOptions,
): OpfsCompactionStateStore {
	let writeChain: Promise<void> = Promise.resolve();

	return {
		async loadState(): Promise<AnchoredCompactionState | undefined> {
			try {
				const encryptedStore = await opts?.getEncryptedStore?.();
				if (encryptedStore) {
					const raw = await encryptedStore.readText(COMPACTION_STATE_PATH);
					if (raw === null) return undefined;
					const parsed: unknown = JSON.parse(raw);
					return isValidAnchoredCompactionState(parsed) ? parsed : undefined;
				}
				const root = await getRoot();
				const dir = await root.getDirectoryHandle(COMPACTION_STATE_DIR);
				const handle = await dir.getFileHandle(COMPACTION_STATE_FILE);
				const file = await handle.getFile();
				const raw = await file.text();
				const parsed: unknown = JSON.parse(raw);
				return isValidAnchoredCompactionState(parsed) ? parsed : undefined;
			} catch {
				return undefined;
			}
		},

		saveState(state: AnchoredCompactionState): Promise<void> {
			const run = async (): Promise<void> => {
				try {
					const payload = JSON.stringify(state);
					const encryptedStore = await opts?.getEncryptedStore?.();
					if (encryptedStore) {
						await encryptedStore.writeText(COMPACTION_STATE_PATH, payload);
						return;
					}
					const root = await getRoot();
					const dir = await root.getDirectoryHandle(COMPACTION_STATE_DIR, {
						create: true,
					});
					const handle = await dir.getFileHandle(COMPACTION_STATE_FILE, {
						create: true,
					});
					if (typeof handle.createWritable !== "function") return;
					const writable = await handle.createWritable();
					try {
						await writable.write(payload);
						await writable.close();
					} catch (err) {
						try {
							await writable.abort?.(err);
						} catch {
							// best-effort abort
						}
						throw err;
					}
				} catch {
					// best-effort: never break compaction flow on OPFS/quota/permission/crypto errors
				}
			};
			const next = writeChain.then(run, run);
			writeChain = next.then(
				() => undefined,
				() => undefined,
			);
			return next;
		},
	};
}
