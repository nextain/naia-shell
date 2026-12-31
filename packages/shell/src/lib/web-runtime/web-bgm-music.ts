/**
 * 웹판 로컬 음악 (R10, UC-WEB-BGM-LOCAL-IMPORT).
 *
 * 데스크톱은 naia-settings/bgm-musics/ 폴더를 Rust 로 읽는다. 웹판에는 그
 * 폴더가 없어서 음악 앱 "로컬" 탭이 늘 "트랙 없음"이었다. 웹판에서는 같은
 * 자리를 이 브라우저의 OPFS(`naia-adk/naia-settings/bgm-musics/`)로 두고,
 * 사용자가 고른 음악 파일을 거기에 복사한다. 파일은 서버로 가지 않는다.
 */
import { isKioskDemo } from "../kiosk-demo/flag";
import { WEB_ADK_PATH, webAdkOpfsPath } from "./web-adk-path";
import { getWebFs, isLocalBridgeWebFsActive } from "./web-fs";

const BGM_PARTS = ["naia-settings", "bgm-musics"] as const;
export const WEB_BGM_MUSIC_DIR = `${WEB_ADK_PATH}/${BGM_PARTS.join("/")}`;
export const WEB_BGM_MUSIC_CHANGED_EVENT = "naia-web-bgm-music-changed";
/** 한 파일 상한. 브라우저 저장소 할당량을 한 곡이 다 쓰지 않게 한다. */
export const WEB_BGM_MAX_BYTES = 200 * 1024 * 1024;

const AUDIO_MIME: Record<string, string> = {
	mp3: "audio/mpeg",
	m4a: "audio/mp4",
	aac: "audio/aac",
	ogg: "audio/ogg",
	oga: "audio/ogg",
	opus: "audio/ogg",
	wav: "audio/wav",
	flac: "audio/flac",
	weba: "audio/webm",
};

export type WebBgmImportErrorCode =
	| "unsupported"
	| "not_audio"
	| "too_large"
	| "quota"
	| "write_failed";

export class WebBgmImportError extends Error {
	constructor(
		readonly code: WebBgmImportErrorCode,
		message?: string,
	) {
		super(message ?? code);
		this.name = "WebBgmImportError";
	}
}

function extensionOf(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** 음악 파일로 받을 수 있는 이름·형식인가. */
export function isWebBgmAudioFile(file: { name: string; type?: string }): boolean {
	const ext = extensionOf(file.name);
	if (ext in AUDIO_MIME) return true;
	return typeof file.type === "string" && file.type.startsWith("audio/");
}

export function webBgmAudioMime(name: string): string {
	return AUDIO_MIME[extensionOf(name)] ?? "";
}

export function isWebBgmImportSupported(): boolean {
	if (isKioskDemo()) return false;
	return (
		isLocalBridgeWebFsActive() ||
		(typeof navigator !== "undefined" &&
			typeof navigator.storage?.getDirectory === "function")
	);
}

function safeName(name: string): string {
	const base = name.split(/[\\/]/).pop() ?? "";
	const cleaned = base.replace(/[\0-\x1f]/g, "").trim();
	if (!cleaned || cleaned === "." || cleaned === "..") return "music";
	return cleaned;
}

function bgmRelDir(): string {
	return webAdkOpfsPath(BGM_PARTS.join("/"));
}

function isNotFound(error: unknown): boolean {
	return (
		error instanceof DOMException &&
		(error.name === "NotFoundError" || error.name === "TypeMismatchError")
	);
}

/** `opfs://naia-adk/naia-settings/bgm-musics/<name>` → `<name>`, 아니면 null. */
export function webBgmFileName(path: string): string | null {
	const prefix = `${WEB_BGM_MUSIC_DIR}/`;
	if (!path.startsWith(prefix)) return null;
	const name = path.slice(prefix.length);
	if (!name || name.includes("/") || name === "." || name === "..") return null;
	return name;
}

/** 브라우저에 올린 음악 파일 경로 목록(이름순). 폴더가 없으면 빈 목록. */
export async function listWebBgmMusicPaths(): Promise<string[]> {
	if (!isWebBgmImportSupported()) return [];
	const fs = getWebFs();
	const relDir = bgmRelDir();
	try {
		const items = await fs.listItems?.(relDir);
		const names = (items ?? [])
			.filter((item) => item.kind === "file" && isWebBgmAudioFile({ name: item.name }))
			.map((item) => item.name)
			.sort((a, b) => a.localeCompare(b));
		return names.map((name) => `${WEB_BGM_MUSIC_DIR}/${name}`);
	} catch (error) {
		if (isNotFound(error)) return [];
		throw error;
	}
}

async function availableName(relDir: string, name: string): Promise<string> {
	const fs = getWebFs();
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const suffix = dot > 0 ? name.slice(dot) : "";
	for (let i = 1; ; i += 1) {
		const candidate = i === 1 ? name : `${stem} (${i})${suffix}`;
		if (!(await fs.exists(`${relDir}/${candidate}`))) return candidate;
	}
}

/** 고른 음악 파일 하나를 브라우저 저장소에 복사하고 그 경로를 돌려준다. */
export async function importWebBgmMusic(file: File): Promise<string> {
	if (!isWebBgmImportSupported()) throw new WebBgmImportError("unsupported");
	if (!isWebBgmAudioFile(file)) throw new WebBgmImportError("not_audio");
	if (file.size > WEB_BGM_MAX_BYTES) throw new WebBgmImportError("too_large");
	const fs = getWebFs();
	const relDir = bgmRelDir();
	await fs.ensureDir(relDir);
	const name = await availableName(relDir, safeName(file.name));
	const relPath = `${relDir}/${name}`;
	try {
		await fs.writeBytes(relPath, new Uint8Array(await file.arrayBuffer()));
	} catch (error) {
		await fs.removeFile?.(relPath, { userInitiated: true }).catch(() => {});
		if (error instanceof DOMException && error.name === "QuotaExceededError") {
			throw new WebBgmImportError("quota");
		}
		throw new WebBgmImportError(
			"write_failed",
			error instanceof Error ? error.message : String(error),
		);
	}
	// R34: 열려 있는 ADK 파일 목록도 바로 갱신한다.
	globalThis.window?.dispatchEvent(new Event(WEB_BGM_MUSIC_CHANGED_EVENT));
	return `${WEB_BGM_MUSIC_DIR}/${name}`;
}

/** 올린 음악 파일을 재생용 Blob(올바른 MIME)으로 읽는다. */
export async function readWebBgmMusicBlob(path: string): Promise<Blob> {
	const name = webBgmFileName(path);
	if (!name) throw new Error("web_bgm_invalid_path");
	const bytes = await getWebFs().readBytes?.(`${bgmRelDir()}/${name}`);
	if (!bytes) throw new DOMException("File not found", "NotFoundError");
	const type = webBgmAudioMime(name);
	const buffer = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(buffer).set(bytes);
	return new Blob([buffer], type ? { type } : undefined);
}

/** 올린 음악 파일 하나를 지운다. 이미 없으면 무시. */
export async function removeWebBgmMusic(path: string): Promise<void> {
	const name = webBgmFileName(path);
	if (!name) throw new Error("web_bgm_invalid_path");
	await getWebFs().removeFile?.(`${bgmRelDir()}/${name}`, {
		userInitiated: true,
	});
	globalThis.window?.dispatchEvent(new Event(WEB_BGM_MUSIC_CHANGED_EVENT));
}
