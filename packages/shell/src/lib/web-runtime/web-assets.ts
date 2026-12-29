import { t } from "../i18n";
import { isLegacyBundledVrmModel } from "../avatar-presets";
import { usesWebAgentCore } from "./mas-web-core";

// 웹판 번들 자산 카탈로그 — 기본 작업공간 묶음(naia-settings/vrm-files·background)의
// 웹판 대응물. 데스크톱은 워크스페이스 naia-settings/에서 invoke 경유로 읽지만,
// 웹판에는 Tauri IPC가 없어 dist에 함께 실린 정적 자산을 HTTP로 읽는다.
// 아바타 표시 코드는 그대로(AvatarCanvas resolveAssetUrl → /avatars/* 그대로 fetch)
// 두고, 목록·기본값만 여기서 제공한다. 새 렌더러 없음.

/** 테스트에서 웹 모드를 강제하기 위한 오버라이드 (vitest의 MODE는 "test"). */
let webModeOverride: boolean | null = null;

/** 웹판 빌드인가. 데스크톱 조건부 감춤·웹 기본값의 단일 판별점. */
export function isWebMode(): boolean {
	if (webModeOverride !== null) return webModeOverride;
	return import.meta.env.MODE === "web";
}

/** 통합 웹 UI(웹·모바일·PC 단일 코어 `VITE_NAIA_DESKTOP_WEB_CORE=1`)를 사용하는가. */
export function isUnifiedWebUi(): boolean {
	return usesWebAgentCore();
}

/** 실제 Tauri 데스크톱 호스트 창 안에서 실행 중인가 (웹/브라우저 제외). */
export function isTauriDesktopHost(): boolean {
	return (
		!isWebMode() &&
		typeof window !== "undefined" &&
		"__TAURI_INTERNALS__" in window
	);
}

/** 좁은 세로 화면(휴대폰 `data-naia-mobile="true"` 또는 폭 ≤ 600px 세로 뷰포트)인가. 웹·모바일 앱 공통 화면 규칙에 쓴다. */
export function isNarrowPortraitScreen(): boolean {
	if (
		typeof document !== "undefined" &&
		document.documentElement?.getAttribute("data-naia-mobile") === "true"
	) {
		return (
			document.documentElement.getAttribute("data-layout-orientation") !==
			"landscape"
		);
	}
	if (typeof window === "undefined") return false;
	const width = window.innerWidth;
	const height = window.innerHeight;
	return width > 0 && width <= 600 && height > width;
}

/** 호환 별칭: 웹 전용 `[data-naia-web="true"]` 결합을 제거하고 공통 좁은 세로 화면 규칙(`isNarrowPortraitScreen`)을 따른다. */
export function isMobileWebRuntime(): boolean {
	return isNarrowPortraitScreen();
}

/** Phone detection uses the physical screen because desktop-site mode reports a wide viewport. */
export function mobileWebLayout(coarse: boolean, width: number, height: number, portrait: boolean, viewportWidth: number): { mobile: boolean; zoom: number } {
 const mobile = coarse && Math.min(width, height) > 0 && Math.min(width, height) <= 600 && (height > width || portrait);
 return { mobile, zoom: mobile && width > 0 && viewportWidth > width * 1.5 ? viewportWidth / width : 1 };
}

let mobileListenersInstalled = false;
function syncMobileWebLayout(): void {
 if (typeof window === "undefined" || typeof document === "undefined" || !document.documentElement) return;
 const root = document.documentElement;
 const matches = (query: string) => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
 const { mobile, zoom } = mobileWebLayout(matches("(pointer: coarse)"), screen.width, screen.height, matches("(orientation: portrait)"), window.innerWidth);
 if (mobile) root.setAttribute("data-naia-mobile", "true");
 else root.removeAttribute("data-naia-mobile");
 if (zoom !== 1) {
  root.style.setProperty("zoom", String(zoom));
  root.style.setProperty("--naia-vh", `${window.innerHeight / zoom / 100}px`);
  root.style.setProperty("--naia-vw", `${window.innerWidth / zoom / 100}px`);
 } else {
  root.style.removeProperty("zoom");
  root.style.removeProperty("--naia-vh");
  root.style.removeProperty("--naia-vw");
 }
}

/** 최상위 documentElement에 웹판/통합 UI 여부와 휴대폰 레이아웃을 동기화한다. */
export function syncWebModeRootAttribute(): void {
 if (typeof document === "undefined" || !document.documentElement) return;
 if (isWebMode()) document.documentElement.setAttribute("data-naia-web", "true");
 else document.documentElement.removeAttribute("data-naia-web");
 if (usesWebAgentCore()) {
  document.documentElement.setAttribute("data-naia-unified", "true");
 } else {
  document.documentElement.removeAttribute("data-naia-unified");
 }
 if (typeof window !== "undefined" && !mobileListenersInstalled) {
  window.addEventListener("resize", syncMobileWebLayout);
  window.addEventListener("orientationchange", syncMobileWebLayout);
  window.visualViewport?.addEventListener("resize", syncMobileWebLayout);
  mobileListenersInstalled = true;
 }
 syncMobileWebLayout();
}

/** 단위 시험용 오버라이드. null이면 실제 빌드 모드로 복귀. */
export function setWebAssetsModeForTests(value: boolean | null): void {
	webModeOverride = value;
	syncWebModeRootAttribute();
}

export {
	isDesktopWebCore,
	isMasWebCore,
	setDesktopWebCoreForTests,
	setMasWebCoreForTests,
	usesWebAgentCore,
} from "./mas-web-core";

export type WebBackgroundAssetKind = "image" | "video";

export interface WebBundledAsset {
	/** bare 파일명 (config backgroundVideo·라벨 표시용). */
	filename: string;
	/** 화면 표시 라벨. */
	label: string;
	/** dist 기준 절대 URL (/avatars/*, /backgrounds/*). */
	url: string;
	/** 미디어 종류 (배경 그림/영상 구분). */
	kind?: WebBackgroundAssetKind;
}

export interface WebBackgroundAsset extends WebBundledAsset {
	kind: WebBackgroundAssetKind;
}

/**
 * 웹판 VRM 카탈로그 — dist /avatars/*.vrm 중 기본 묶음으로 노출할 4종.
 * AVATAR_PRESETS(데스크톱 naia-settings/vrm-files 명명)와 같은 캐릭터를
 * 가리키되, 실제 번들된 파일명을 쓴다 (옛 번호와 어긋난 것은 여기만 맞춤).
 */
export const WEB_VRM_ASSETS: readonly WebBundledAsset[] = [
	{
		filename: "03-OL_Woman.vrm",
		label: "OL Woman",
		url: "/avatars/03-OL_Woman.vrm",
	},
	{
		filename: "01-Sendagaya-Shino-uniform.vrm",
		label: "Shino",
		url: "/avatars/01-Sendagaya-Shino-uniform.vrm",
	},
	{
		filename: "04-Hood_Boy.vrm",
		label: "Hood Boy",
		url: "/avatars/04-Hood_Boy.vrm",
	},
	{
		filename: "02-Sakurada-Fumiriya.vrm",
		label: "Sakurada Fumiriya",
		url: "/avatars/02-Sakurada-Fumiriya.vrm",
	},
];

/**
 * 파일명·경로·URL에서 대문자 미디어 포맷 확장자 배지(`MP4`, `WEBM`, `JPG`, `PNG`, `WEBP` 등)를 추출한다.
 * `.jpeg`는 `JPG`로 정규화하며 확장자가 없으면 빈 문자열을 돌려준다.
 */
export function getMediaFormatBadge(pathOrFilename: string): string {
	const clean = pathOrFilename.split(/[?#]/)[0]?.trim() ?? "";
	const base = clean.split(/[/\\]/).pop() ?? "";
	const dotIdx = base.lastIndexOf(".");
	if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
	const ext = base.slice(dotIdx + 1).toUpperCase();
	return ext === "JPEG" ? "JPG" : ext;
}

/**
 * 웹판 배경 카탈로그 — dist /backgrounds/* (반복 재생 영상 4종 + 정식 배경 그림 5종).
 * 처음 시작할 때는 오로라 별빛 호수를 사용한다. 저장한 선택은 유지한다.
 */
export const WEB_BACKGROUND_ASSETS: readonly WebBackgroundAsset[] = [
	{
		filename: "naia-autumn-office-live.mp4",
		get label() {
			return t("webBackground.autumnOffice");
		},
		url: "/backgrounds/naia-autumn-office-live.mp4",
		kind: "video",
	},
	{
		filename: "naia-starlight-lake-live.mp4",
		get label() {
			return t("webBackground.starlightLake");
		},
		url: "/backgrounds/naia-starlight-lake-live.mp4",
		kind: "video",
	},
	{
		filename: "naia-rainy-studio-live.mp4",
		get label() {
			return t("webBackground.rainyStudio");
		},
		url: "/backgrounds/naia-rainy-studio-live.mp4",
		kind: "video",
	},
	{
		filename: "naia-sky-garden-live.mp4",
		get label() {
			return t("webBackground.skyGarden");
		},
		url: "/backgrounds/naia-sky-garden-live.mp4",
		kind: "video",
	},
	{
		filename: "naia-autumn-office.webp",
		get label() {
			return t("webBackground.autumnOffice");
		},
		url: "/backgrounds/naia-autumn-office.webp",
		kind: "image",
	},
	{
		filename: "naia-starlight-lake.webp",
		get label() {
			return t("webBackground.starlightLake");
		},
		url: "/backgrounds/naia-starlight-lake.webp",
		kind: "image",
	},
	{
		filename: "naia-rainy-studio.webp",
		get label() {
			return t("webBackground.rainyStudio");
		},
		url: "/backgrounds/naia-rainy-studio.webp",
		kind: "image",
	},
	{
		filename: "naia-sunrise-river.webp",
		get label() {
			return t("webBackground.riverSunrise");
		},
		url: "/backgrounds/naia-sunrise-river.webp",
		kind: "image",
	},
	{
		filename: "naia-sky-garden.webp",
		get label() {
			return t("webBackground.skyGarden");
		},
		url: "/backgrounds/naia-sky-garden.webp",
		kind: "image",
	},
];

/**
 * 웹판 NVA 번들 카탈로그 — dist /nva/<묶음>/ 에 실린 5종 이름 목록 (기본: naia).
 */
export const WEB_NVA_ASSETS: readonly string[] = [
	"naia",
	"jina",
	"jina-anime",
	"minho",
	"minho-anime",
];

/** 웹판 NVA 기본값 (번들 이름). */
export const WEB_DEFAULT_NVA = WEB_NVA_ASSETS[0];

/**
 * 웹판 기본 NVA 번들별 정적 썸네일 경로 (`/nva/<묶음>/...`).
 * 각 파일은 `packages/shell/public/nva/` 에 실제로 존재하며 `resolveWebPublicAssetUrl`로
 * Vite `BASE_URL`(`/` 또는 `/app/`)을 반영해 반환한다.
 */
export const WEB_NVA_THUMBNAILS: Readonly<Record<string, string>> = {
	naia: "/nva/naia/speech/neutral-head.png",
	jina: "/nva/jina/speech/neutral-head.png",
	"jina-anime": "/nva/jina-anime/speech/neutral-head.png",
	minho: "/nva/minho/speech/neutral-head.png",
	"minho-anime": "/nva/minho-anime/speech/neutral-head.png",
};

/** 기본 NVA 번들의 정적 썸네일 URL (`BASE_URL` 반영). 내장 번들이 아니면 null. */
export function getWebNvaThumbnailUrl(
	bundleName: string,
	baseOverride?: string,
): string | null {
	const key = bundleName.split(/[/\\]/).filter(Boolean).pop()?.toLowerCase() ?? "";
	const raw = WEB_NVA_THUMBNAILS[key];
	return raw ? resolveWebPublicAssetUrl(raw, baseOverride) : null;
}

/**
 * 기본 NVA 번들의 썸네일 후보 URL 목록 (우선순위순, 중복 제거, `BASE_URL` 반영).
 * 내장 번들이 아니면 빈 배열을 돌려준다.
 */
export function getWebNvaThumbnailCandidates(
	bundleName: string,
	baseOverride?: string,
): string[] {
	const key = bundleName.split(/[/\\]/).filter(Boolean).pop()?.toLowerCase() ?? "";
	if (!WEB_NVA_ASSETS.includes(key)) return [];
	const rawCandidates = [
		`/nva/${key}/thumbnail.png`,
		`/nva/${key}/speech/neutral-head.png`,
		WEB_NVA_THUMBNAILS[key],
		`/nva/${key}/assets/reference.png`,
	].filter((item): item is string => Boolean(item));
	const seen = new Set<string>();
	const resolved: string[] = [];
	for (const raw of rawCandidates) {
		const url = resolveWebPublicAssetUrl(raw, baseOverride);
		if (!seen.has(url)) {
			seen.add(url);
			resolved.push(url);
		}
	}
	return resolved;
}

/**
 * 번들 VRM(`/avatars/*.vrm` 또는 `WEB_VRM_ASSETS` 항목)의 정적 `.webp` 썸네일 URL.
 * OPFS(`opfs://`)나 사용자 지정 로컬 경로는 null을 돌려주어 404 요청을 막는다.
 */
export function getBundledVrmThumbnailUrl(
	pathOrFilename: string,
	baseOverride?: string,
): string | null {
	const trimmed = pathOrFilename.trim();
	if (!trimmed || trimmed.startsWith("opfs://") || trimmed.includes("..")) {
		return null;
	}
	const matchedAsset = WEB_VRM_ASSETS.find(
		(asset) => asset.url === trimmed || asset.filename === trimmed,
	);
	let filename: string | null = matchedAsset?.filename ?? null;
	if (!filename) {
		const normalized = trimmed.startsWith("avatars/") ? `/${trimmed}` : trimmed;
		if (
			normalized.startsWith("/avatars/") &&
			!normalized.slice("/avatars/".length).includes("/") &&
			/\.vrm$/i.test(normalized)
		) {
			filename = normalized.slice("/avatars/".length);
		}
	}
	if (!filename) return null;
	const stem = filename.replace(/\.vrm$/i, "");
	if (!stem) return null;
	return resolveWebPublicAssetUrl(`/avatars/${stem}.webp`, baseOverride);
}

/** Older web Naia VRM selections resolve to the clothed Naia video avatar. */
export function isLegacyWebNaiaSelection(
	config:
		| {
				avatarProvider?: string;
				vrmModel?: string;
		  }
		| null
		| undefined,
): boolean {
	return (
		config?.avatarProvider !== "naia-video-avatar" &&
		isLegacyBundledVrmModel(config?.vrmModel)
	);
}

/** 웹판 아바타 기본값 (config vrmModel이 비었을 때). */
export const WEB_DEFAULT_VRM = WEB_VRM_ASSETS[0].url;
/** 웹판 배경 기본값 (config backgroundVideo가 비었을 때, bare 파일명). */
export const WEB_DEFAULT_BACKGROUND = "naia-starlight-lake-live.mp4";
/** 웹판 배경 기본값 URL. */
export const WEB_DEFAULT_BACKGROUND_URL = `/backgrounds/${WEB_DEFAULT_BACKGROUND}`;

/**
 * 아바타 썸네일을 16:9로 잘라 얼굴만 크게 보이던 폐기 웹판 배경 파일명.
 * 기존 사용자 설정(localStorage `naia-config`, OPFS `ui-config.json`·`config.json`)에
 * 남아 있으면 새 기본 배경(`WEB_DEFAULT_BACKGROUND`)으로 마이그레이션한다.
 */
export const RETIRED_WEB_BACKGROUND_FILENAMES: readonly string[] = [
	"ol-woman-dusk.webp",
	"shino-uniform-dusk.webp",
	"naia-dawn-city-uhd.webp",
	"naia-jina-minho-war-room-uhd.webp",
];

export function isRetiredWebBackground(value: unknown): boolean {
	if (typeof value !== "string" || value.length === 0) return false;
	const trimmed = value.trim();
	return RETIRED_WEB_BACKGROUND_FILENAMES.some(
		(name) => trimmed === name || trimmed.endsWith(`/${name}`),
	);
}

/**
 * 설정 레코드(`backgroundVideo`, `backgroundImage`)에 폐기된 웹 배경 파일명이 있으면
 * 새 기본값(`WEB_DEFAULT_BACKGROUND`)으로 치환하고 변경 여부를 돌려준다.
 */
export function normalizeRetiredWebBackgroundInRecord(
	record: Record<string, unknown>,
): boolean {
	let changed = false;
	if (isRetiredWebBackground(record.backgroundVideo)) {
		record.backgroundVideo = WEB_DEFAULT_BACKGROUND;
		changed = true;
	}
	if (isRetiredWebBackground(record.backgroundImage)) {
		record.backgroundImage = String(record.backgroundImage).startsWith("/")
			? WEB_DEFAULT_BACKGROUND_URL
			: WEB_DEFAULT_BACKGROUND;
		changed = true;
	}
	return changed;
}

/** 웹판 번들 자산 URL인가 (/avatars/*, /backgrounds/*, /assets/* …). */
export function isWebBundledAssetUrl(path: string): boolean {
	return (
		path.startsWith("/avatars/") ||
		path.startsWith("/backgrounds/") ||
		path.startsWith("/assets/") ||
		path.startsWith("avatars/") ||
		path.startsWith("assets/")
	);
}

/**
 * Vite `base` 경로 정규화 (`"/"` 또는 `"/app/"` 등 항상 앞뒤 `/` 보장).
 */
export function getWebBasePath(baseOverride?: string): string {
	const raw =
		baseOverride ??
		(typeof import.meta !== "undefined" && import.meta.env?.BASE_URL
			? String(import.meta.env.BASE_URL)
			: "/");
	const trimmed = raw.trim();
	if (!trimmed || trimmed === "/") {
		if (baseOverride === undefined && typeof window !== "undefined") {
			const pathname = window.location?.pathname ?? "";
			if (
				pathname === "/app" ||
				pathname.startsWith("/app/") ||
				pathname === "/visual-agent" ||
				pathname.startsWith("/visual-agent/")
			) {
				return "/app/";
			}
		}
		return "/";
	}
	const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
	return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

/**
 * 웹 정적 번들 자산 URL(`/avatars/*`, `/backgrounds/*`, `/assets/*`, `/nva/*`, `/brand/*`, `/charcard/*`, `/tts/*`)을
 * 현재 Vite `BASE_URL`(`"/"` 또는 `"/app/"`)에 맞게 보정한다.
 * `BASE_URL === "/"` 인 기본/테스트 환경에서는 기존 절대 경로(`"/nva/..."` 등)를 그대로 반환한다.
 */
export function resolveWebPublicAssetUrl(
	path: string,
	baseOverride?: string,
): string {
	if (!path) return path;
	if (/^(https?:|blob:|data:|asset:|tauri:)/.test(path)) return path;
	const normalized =
		path.startsWith("avatars/") ||
		path.startsWith("assets/") ||
		path.startsWith("backgrounds/") ||
		path.startsWith("nva/") ||
		path.startsWith("brand/") ||
		path.startsWith("charcard/") ||
		path.startsWith("tts/")
			? `/${path}`
			: path;
	const base = getWebBasePath(baseOverride);
	if (base === "/") return normalized;
	if (normalized.startsWith(base)) return normalized;
	if (
		normalized.startsWith("/avatars/") ||
		normalized.startsWith("/backgrounds/") ||
		normalized.startsWith("/assets/") ||
		normalized.startsWith("/nva/") ||
		normalized.startsWith("/brand/") ||
		normalized.startsWith("/charcard/") ||
		normalized.startsWith("/tts/")
	) {
		return `${base.slice(0, -1)}${normalized}`;
	}
	return normalized;
}
