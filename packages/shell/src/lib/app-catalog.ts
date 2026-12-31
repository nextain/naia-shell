/**
 * Unified app store catalog (R3 / R4, 2026-11-20).
 *
 * Single source of truth inside `naia-shell` for:
 *   1. built-in Stage-1 mini-apps (`STAGE1_HOSTED_MINI_APPS`);
 *   2. gateway products (`GET /v1/apps/products`);
 *   3. portal public catalog (`GET {portal}/api/apps` — admin-registered apps
 *      and portal store records);
 *   4. localized product details used by the web app install confirmation.
 *
 * The portal endpoint contract is documented in `docs/app-store-protocol.md`
 * ("Unified web app catalog").
 */

import {
	ATLAS_APP_ID,
	DEV_BREAKWATER_APP_ID,
	DEV_BREAKWATER_SLUG,
	PAID_STORE_ONLY_APP_IDS,
	VALID_ID_RE,
	buildStage1ShortSlugToId,
	isDevBreakwaterEnabled,
	isPaidStoreOnlyApp,
	isValidStoreAppId,
	normalizeCanonicalWebAppId,
} from "./app-catalog-ids";
import type { InstalledAppManifest } from "./app-loader";
import { formatWebCredits } from "./credits";

export {
	ATLAS_APP_ID,
	DEV_BREAKWATER_APP_ID,
	DEV_BREAKWATER_SLUG,
	PAID_STORE_ONLY_APP_IDS,
	buildStage1ShortSlugToId,
	isDevBreakwaterEnabled,
	isPaidStoreOnlyApp,
	isValidStoreAppId,
	normalizeCanonicalWebAppId,
};

const SHORT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const LOCALE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;
const SHOWN_VISIBILITY = new Set(["public", "listed", "published", "active"]);
const PORTAL_STOREFRONT_PATH_RE =
	/^(?:\/[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)?\/apps\/[^/]+\/?$/i;

const LEGACY_OFFICE_RHWP_APP_ID = "land.naia.office-rhwp";
const LEGACY_OFFICE_NAME_RE =
	/나이아\s*오피스|naia\s*office|naia\s*オフィス|naia\s*办公|نايا\s*أوفيس|नाइया\s*ऑफिस|নাইয়া\s*অফিস/i;

function inferLegacyNameLocale(rawName: string): string {
	if (/[\uAC00-\uD7A3]/.test(rawName)) return "ko";
	if (/[\u3040-\u30FF]/.test(rawName)) return "ja";
	if (/[\u4E00-\u9FFF]/.test(rawName)) return "zh";
	if (/[\u0900-\u097F]/.test(rawName)) return "hi";
	if (/[\u0980-\u09FF]/.test(rawName)) return "bn";
	return "en";
}

export function normalizeLegacyAppDisplayName(
	appId: string,
	locale: string,
	rawName: string,
): string {
	if (appId !== LEGACY_OFFICE_RHWP_APP_ID || !rawName) return rawName;
	if (!LEGACY_OFFICE_NAME_RE.test(rawName)) return rawName;
	const base = (locale || inferLegacyNameLocale(rawName))
		.split("-")[0]
		?.toLowerCase();
	switch (base) {
		case "ko":
			return "나이아 워드";
		case "ja":
			return "Naia ワード";
		case "zh":
			return "Naia Word 文档";
		case "hi":
			return "Naia वर्ड";
		case "bn":
			return "Naia ওয়ার্ড";
		default:
			return "Naia Word";
	}
}

function normalizeLegacyNamesMap(
	appId: string,
	names: Record<string, string> | undefined,
): Record<string, string> | undefined {
	if (!names) return undefined;
	if (appId !== LEGACY_OFFICE_RHWP_APP_ID) return names;
	const out: Record<string, string> = {};
	for (const [loc, value] of Object.entries(names)) {
		out[loc] = normalizeLegacyAppDisplayName(appId, loc, value);
	}
	return out;
}

export interface StoreProductSummary {
	appId: string;
	version: string;
	priceCredits: number;
	hostedEntryUrl?: string;
	/** Store card picture for admin-registered or portal-listed apps (R3/R4). */
	iconUrl?: string;
	manifest: Omit<
		InstalledAppManifest,
		"htmlEntry" | "store_signature_verified" | "store_signature_issued_at_ms"
	>;
}

export interface RawStoreProduct {
	app_id?: string;
	appId?: string;
	version?: string;
	price_credits?: number | string;
	priceCredits?: number | string;
	hosted_entry_url?: string | null;
	hostedEntryUrl?: string | null;
	manifest?: Partial<InstalledAppManifest> & { status?: string };
}

/** Stage-2 coding / courseware mini-apps excluded from Stage-1 web launch list. */
export const STAGE1_EXCLUDED_WEB_APP_IDS = new Set([
	"land.naia.blackjack",
	"blackjack",
	"land.naia.nts-edu-helper",
	"nts-edu-helper",
	"land.naia.public-ax",
	"public-ax",
]);

export interface Stage1HostedAppSpec {
	readonly appId: string;
	readonly hostedSlug: string;
	readonly version: string;
	readonly defaultPriceCredits: number;
	readonly freeWithoutLogin: boolean;
	readonly forceVersion?: boolean;
	/** True when rendered by a bundled shell React app rather than an iframe bundle. */
	readonly nativeBuiltIn?: boolean;
	readonly manifest: StoreProductSummary["manifest"];
}

const DEFAULT_DEV_BREAKWATER_VERSION = "0.1.3";
const DEFAULT_DEV_BREAKWATER_NAME = "Callsign N";
const DEFAULT_DEV_BREAKWATER_DESCRIPTION_KO =
	"제7부두 호위전의 화면 6종과 두 가지 구성을 비교하고 나이아 셸의 무전 연동을 시험합니다.";
const DEFAULT_DEV_BREAKWATER_DESCRIPTION_EN =
	"Compare 6 Pier Seven escort screens in A/B layouts and test Naia Shell radio integration.";

export interface DevBreakwaterAppOverrides {
	version?: string;
	name?: string;
	names?: Record<string, string>;
	description?: string;
}

function parseEnvNamesMap(raw: string | undefined): Record<string, string> | undefined {
	if (typeof raw !== "string" || !raw.trim()) return undefined;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return undefined;
		}
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof v === "string" && v.trim()) {
				out[k] = v.trim();
			}
		}
		return Object.keys(out).length > 0 ? out : undefined;
	} catch {
		return undefined;
	}
}

export function buildDevBreakwaterAppSpec(
	overrides?: DevBreakwaterAppOverrides,
): Stage1HostedAppSpec {
	const version =
		overrides?.version?.trim() ||
		import.meta.env?.VITE_DEV_BREAKWATER_VERSION?.trim() ||
		DEFAULT_DEV_BREAKWATER_VERSION;
	const name =
		overrides?.name?.trim() ||
		import.meta.env?.VITE_DEV_BREAKWATER_NAME?.trim() ||
		DEFAULT_DEV_BREAKWATER_NAME;
	const envNames = parseEnvNamesMap(import.meta.env?.VITE_DEV_BREAKWATER_NAMES);
	const names: Record<string, string> =
		overrides?.names && Object.keys(overrides.names).length > 0
			? { ...overrides.names }
			: envNames ?? { ko: name, en: name };
	const play = version === "0.2.0" && name === DEFAULT_DEV_BREAKWATER_NAME;
	const briefing = version === "0.2.2" && name === DEFAULT_DEV_BREAKWATER_NAME;
	const sortie = version === "0.2.1" && name === DEFAULT_DEV_BREAKWATER_NAME;
	const description =
		overrides?.description?.trim() ||
		import.meta.env?.VITE_DEV_BREAKWATER_DESCRIPTION?.trim() ||
		(briefing && "격납고에서 무장을 고르고 나이아의 작전 제안을 검토하세요. 내 무전 문구를 저장한 뒤 보급이나 은폐 지원을 요청해 수송선을 호위합니다.") ||
		(sortie && "격납고에서 무장과 작전을 정한 뒤 제7부두로 출격하세요. 보급을 받아 방패를 뚫거나 은폐 지원을 받아 옆으로 돌아갑니다.") ||
		(play ? "제7부두에서 호위기로 수송선의 길을 열고 현무로 수문을 방어하는 1인용 3D 전투입니다." : DEFAULT_DEV_BREAKWATER_DESCRIPTION_KO);

	return {
		appId: DEV_BREAKWATER_APP_ID,
		hostedSlug: DEV_BREAKWATER_SLUG,
		version,
		defaultPriceCredits: 0,
		freeWithoutLogin: true,
		forceVersion: true,
		manifest: {
			id: DEV_BREAKWATER_APP_ID,
			name,
			names,
			icon: "⚓",
			description,
			descriptions: {
				ko: description,
				en: briefing ? "Review Naia’s tactical briefing in the hangar, edit your radio call and escort the transport with a supply drop or a cloak." : sortie
					? "Choose a loadout and a plan in the hangar. Call in a railgun to break the shield or cloak the transport and flank the defender at Pier Seven."
					: play ? "Play a solo 3D battle at Pier Seven. Escort the transport or defend the gate as ONYX." : DEFAULT_DEV_BREAKWATER_DESCRIPTION_EN,
			},
			version,
			manifest_version: 2,
			permissions: play || sortie || briefing ? [] : ["model.ask", "speech", "locale", "storage"],
			keepAlive: true,
		},
	};
}

const BASE_STAGE1_HOSTED_MINI_APPS: readonly Stage1HostedAppSpec[] = [
	{
		appId: "land.naia.charcard",
		hostedSlug: "naia-charcard",
		version: "1.0.0",
		defaultPriceCredits: 0,
		freeWithoutLogin: true,
		manifest: {
			id: "land.naia.charcard",
			name: "캐릭터 카드",
			names: { ko: "캐릭터 카드", en: "Character Cards" },
			icon: "🃏",
			description: "SillyTavern V2/V3 PNG·JSON 캐릭터 카드 불러오기·편집·적용",
			descriptions: {
				ko: "실리태번 호환 캐릭터 카드(.png / .json)를 불러오고 나이아 에이전트에 바로 입힙니다.",
				en: "Import, edit, and apply SillyTavern V2/V3 PNG & JSON character cards.",
			},
			version: "1.0.0",
			manifest_version: 2,
			permissions: ["speech", "locale", "model.ask", "storage"],
			keepAlive: true,
		},
	},
	{
		appId: "land.naia.slides",
		hostedSlug: "naia-slides",
		version: "0.1.2",
		defaultPriceCredits: 0,
		freeWithoutLogin: true,
		manifest: {
			id: "land.naia.slides",
			name: "슬라이드",
			names: { ko: "슬라이드", en: "Naia Slides" },
			icon: "▣",
			description: "나이아 아바타와 함께하는 슬라이드 발표 미니앱",
			descriptions: {
				ko: "PDF·PPTX 발표 자료를 열고 나이아 아바타가 한 장씩 발표합니다.",
				en: "Open a PDF or PPTX deck and present it with your Naia avatar.",
			},
			version: "0.1.2",
			manifest_version: 2,
			permissions: ["speech", "locale"],
			keepAlive: true,
		},
	},
	{
		appId: "land.naia.ieumoffice",
		hostedSlug: "ieumoffice",
		version: "0.2.0",
		defaultPriceCredits: 0,
		freeWithoutLogin: true,
		forceVersion: true,
		manifest: {
			id: "land.naia.ieumoffice",
			name: "이음오피스",
			names: { ko: "이음오피스", en: "IeumOffice" },
			icon: "📑",
			description: "이음오피스 v0.2.0 문서·발표 웹 스튜디오",
			descriptions: {
				ko: "이음오피스 v0.2.0 웹 스튜디오에서 문서·슬라이드를 작성하고 나이아와 협업합니다.",
				en: "Author documents and slide decks in IeumOffice v0.2.0 Web Studio.",
			},
			version: "0.2.0",
			manifest_version: 2,
			permissions: ["speech", "locale", "model.ask"],
			keepAlive: true,
		},
	},
	{
		appId: "land.naia.cafelua-tarot",
		hostedSlug: "cafelua-tarot",
		version: "0.1.5",
		defaultPriceCredits: 2000,
		freeWithoutLogin: true,
		forceVersion: true,
		manifest: {
			id: "land.naia.cafelua-tarot",
			name: "카페루아 타로",
			names: { ko: "카페루아 타로", en: "Cafe Lua Tarot" },
			icon: "🔮",
			description:
				"카페루아 타로 v0.1.5 — 1/3/10장 스프레드 리딩 및 타로 이야기 낭독",
			descriptions: {
				ko: "나이아가 카페루아의 타로 리더가 되어 1/3/10장 카드를 풀어 주고 타로 이야기를 낭독합니다.",
				en: "Cafe Lua Tarot v0.1.5 — 1/3/10-card spreads and narrated tarot stories with Naia.",
			},
			version: "0.1.5",
			manifest_version: 2,
			permissions: ["speech", "locale", "model.ask"],
			keepAlive: true,
		},
	},
	{
		appId: "land.naia.cloud-drive-sync",
		hostedSlug: "cloud-drive-sync",
		version: "1.0.0",
		defaultPriceCredits: 1000,
		freeWithoutLogin: false,
		nativeBuiltIn: true,
		manifest: {
			id: "land.naia.cloud-drive-sync",
			name: "클라우드 드라이브 동기화",
			names: { ko: "클라우드 드라이브 동기화", en: "Cloud Drive Sync" },
			icon: "☁️",
			description:
				"Google Drive / OneDrive와 나이아 ADK 개인 공간을 직접 동기화합니다.",
			descriptions: {
				ko: "브라우저에서 Google Drive / OneDrive와 나이아 ADK 공간을 직접 동기화합니다.",
				en: "Sync your Naia ADK workspace directly with Google Drive or OneDrive from the browser.",
			},
			version: "1.0.0",
			manifest_version: 2,
			keepAlive: true,
		},
	},
	{
		appId: "land.naia.studio",
		hostedSlug: "naia-studio",
		version: "1.0.0",
		defaultPriceCredits: 0,
		freeWithoutLogin: false,
		nativeBuiltIn: true,
		manifest: {
			id: "land.naia.studio",
			name: "아바타 & 테마",
			names: { ko: "아바타 & 테마", en: "Avatars & Themes" },
			icon: "🎬",
			description: "아바타 & 테마 작품 둘러보기·만들기로 연결하는 내장 진입점",
			descriptions: {
				ko: "아바타 & 테마에서 만든 .nva 아바타를 셸에서 바로 적용합니다.",
				en: "Open Avatars & Themes works and apply a created .nva avatar in the shell.",
			},
			version: "1.0.0",
			manifest_version: 2,
			permissions: ["locale", "storage"],
			keepAlive: true,
		},
	},
];

export function buildStage1HostedMiniApps(options?: {
	enableDevBreakwater?: boolean;
	devBreakwaterOverrides?: DevBreakwaterAppOverrides;
}): readonly Stage1HostedAppSpec[] {
	const enabled = options?.enableDevBreakwater ?? isDevBreakwaterEnabled();
	if (!enabled) {
		return BASE_STAGE1_HOSTED_MINI_APPS;
	}
	return [
		...BASE_STAGE1_HOSTED_MINI_APPS,
		buildDevBreakwaterAppSpec(options?.devBreakwaterOverrides),
	];
}

export const STAGE1_HOSTED_MINI_APPS: readonly Stage1HostedAppSpec[] =
	buildStage1HostedMiniApps();

export const STAGE1_HOSTED_BY_ID = new Map(
	STAGE1_HOSTED_MINI_APPS.map((spec) => [spec.appId, spec]),
);

export function parsePriceCredits(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) {
		return Math.max(0, value);
	}
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Number(value.trim());
		if (Number.isFinite(parsed)) return Math.max(0, parsed);
	}
	return undefined;
}

const WHOLE_DECIMAL_RE = /^\d+(?:\.0+)?$/;

/**
 * Strictly validate a non-negative whole-credit price for gateway-verified store-only apps.
 * Accepts non-negative integer numbers (including 0 Cr free) or gateway Decimal strings like `"0"`, `"0.000000"`, `"500"`, `"500.000000"`.
 * Rejects negative, fractional, NaN, empty, or non-numeric values.
 */
export function isValidPaidWholeCreditPrice(value: unknown): number | null {
	if (typeof value === "number") {
		return Number.isSafeInteger(value) && value >= 0 ? value : null;
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!WHOLE_DECIMAL_RE.test(trimmed)) return null;
		const parsed = Number(trimmed);
		return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
	}
	return null;
}

export function hasAuthoritativePaidProduct(
	product: StoreProductSummary | undefined,
): boolean {
	if (!product) return false;
	if (!isValidStoreAppId(product.appId)) return false;
	if (!product.version || !product.version.trim()) return false;
	if (isValidPaidWholeCreditPrice(product.priceCredits) === null) return false;
	if (product.manifest.id !== product.appId) return false;
	if (product.manifest.version !== product.version) return false;
	if (product.appId === ATLAS_APP_ID && !Array.isArray(product.manifest.permissions)) {
		return false;
	}
	return true;
}

export function normalizeGatewayStoreProduct(
	raw: RawStoreProduct,
): StoreProductSummary | null {
	const rawCandidateId =
		typeof raw.app_id === "string"
			? raw.app_id
			: typeof raw.appId === "string"
				? raw.appId
				: "";
	const appId = normalizeCanonicalWebAppId(rawCandidateId || (raw.manifest?.id ?? ""));
	if (!isValidStoreAppId(appId)) return null;
	const manifest = raw.manifest ?? {};
	const rawPrice = raw.price_credits ?? raw.priceCredits;
	if (isPaidStoreOnlyApp(appId)) {
		// Require complete, exact original IDs, versions, and permissions from both
		// the gateway product envelope and its manifest — never synthesize or trim.
		const envelopeId = raw.app_id !== undefined ? raw.app_id : raw.appId;
		if (
			typeof envelopeId !== "string" ||
			envelopeId !== appId ||
			(raw.app_id !== undefined && raw.app_id !== appId) ||
			(raw.appId !== undefined && raw.appId !== appId)
		) {
			return null;
		}
		if (typeof manifest.id !== "string" || manifest.id !== appId) return null;
		const envelopeVersion = raw.version;
		if (
			typeof envelopeVersion !== "string" ||
			!envelopeVersion.trim() ||
			envelopeVersion !== envelopeVersion.trim()
		) {
			return null;
		}
		if (typeof manifest.version !== "string" || manifest.version !== envelopeVersion) {
			return null;
		}
		const paidPrice = isValidPaidWholeCreditPrice(rawPrice);
		if (paidPrice === null) return null;
		if (appId === ATLAS_APP_ID && !Array.isArray(manifest.permissions)) {
			return null;
		}
		if (manifest.permissions !== undefined) {
			if (
				!Array.isArray(manifest.permissions) ||
				!manifest.permissions.every((p) => typeof p === "string") ||
				new Set(manifest.permissions).size !== manifest.permissions.length
			) {
				return null;
			}
			if (
				appId === ATLAS_APP_ID &&
				manifest.permissions.some(
					(p) => !["locale", "model.ask", "speech", "storage"].includes(p),
				)
			) {
				return null;
			}
		}
		const {
			htmlEntry: _ignoredHtml,
			store_signature_verified: _ignoredVerified,
			store_signature_issued_at_ms: _ignoredIssuedAt,
			...restManifest
		} = manifest;
		return {
			appId,
			version: envelopeVersion,
			priceCredits: paidPrice,
			manifest: {
				...restManifest,
				id: manifest.id,
				name: restManifest.name || appId,
				version: manifest.version,
			},
		};
	}
	const version = (raw.version ?? manifest.version ?? "1.0.0").trim() || "1.0.0";
	const priceCredits = parsePriceCredits(rawPrice) ?? 0;
	const hostedEntryUrl = (raw.hosted_entry_url ?? raw.hostedEntryUrl)?.trim();
	const {
		htmlEntry: _ignoredHtml,
		store_signature_verified: _ignoredVerified,
		store_signature_issued_at_ms: _ignoredIssuedAt,
		...restManifest
	} = manifest;
	const normalizedNames = normalizeLegacyNamesMap(appId, restManifest.names);
	const normalizedName = normalizeLegacyAppDisplayName(
		appId,
		inferLegacyNameLocale(restManifest.name || appId),
		restManifest.name || appId,
	);
	return {
		appId,
		version,
		priceCredits,
		...(hostedEntryUrl ? { hostedEntryUrl } : {}),
		manifest: {
			...restManifest,
			...(normalizedNames ? { names: normalizedNames } : {}),
			...(restManifest.nameKo
				? {
						nameKo: normalizeLegacyAppDisplayName(
							appId,
							"ko",
							restManifest.nameKo,
						),
					}
				: {}),
			...(restManifest.nameEn
				? {
						nameEn: normalizeLegacyAppDisplayName(
							appId,
							"en",
							restManifest.nameEn,
						),
					}
				: {}),
			id: appId,
			name: normalizedName,
			version,
		},
	};
}

/** One app as returned by the portal public catalog (`GET /api/apps`). */
export interface PortalCatalogApp {
	id: string;
	name: string;
	icon?: string;
	url?: string;
	description?: string;
	/** Locales the app is offered in, or per-locale name/description. */
	locales?: string[] | Record<string, { name?: string; description?: string }>;
	version?: string;
	visibility?: string;
	source?: "store" | "registry";
	creditPrice?: number | string;
}

/** Normalized portal catalog entry before it becomes a store product. */
export interface AdminCatalogEntry {
	appId: string;
	version: string;
	priceCredits?: number;
	source?: "store" | "registry";
	hostedEntryUrl?: string;
	/** Store card picture (https or same-origin path). */
	iconUrl?: string;
	/** When set, the app is hidden outside these locales. */
	offeredLocales?: string[];
	manifest: Omit<
		InstalledAppManifest,
		"htmlEntry" | "store_signature_verified" | "store_signature_issued_at_ms"
	>;
}

export const PORTAL_CATALOG_PATH = "/api/apps";
export const PORTAL_CATALOG_TIMEOUT_MS = 4000;

function text(value: unknown, max = 400): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, max) : undefined;
}

function stringMap(value: unknown): Record<string, string> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const out: Record<string, string> = {};
	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		const v = text(raw);
		if (v && LOCALE_RE.test(key)) out[key] = v;
	}
	return out;
}

function isPortalStorefrontPageUrl(rawUrl: string): boolean {
	if (rawUrl.startsWith("/") && !rawUrl.startsWith("//")) {
		return PORTAL_STOREFRONT_PATH_RE.test(rawUrl);
	}
	try {
		const parsed = new URL(rawUrl);
		return PORTAL_STOREFRONT_PATH_RE.test(parsed.pathname);
	} catch {
		return false;
	}
}

/**
 * Admin ids may be reverse-DNS (`land.naia.foo`) or a short slug (`foo`);
 * short slugs are placed under `land.naia.` so every catalog id is canonical.
 */
export function canonicalAdminAppId(raw: unknown): string | null {
	const rawText = text(raw, 128);
	if (!rawText) return null;
	const mapped = normalizeCanonicalWebAppId(rawText.toLowerCase());
	if (VALID_ID_RE.test(mapped)) return mapped;
	if (SHORT_SLUG_RE.test(mapped)) return `land.naia.${mapped}`;
	return null;
}

/**
 * Normalize one portal catalog item. Accepts the R4 contract shape, the portal
 * `GET /api/apps` merged shape (`source: "store" | "registry"`), and the legacy
 * `AppRecord` shape (`slug`, `nameKo`, `names`, …). Returns null for hidden or
 * malformed items.
 */
export function normalizePortalCatalogApp(
	raw: unknown,
): AdminCatalogEntry | null {
	if (!raw || typeof raw !== "object") return null;
	const item = raw as Record<string, unknown>;
	const visibility = (text(item.visibility) ?? "public").toLowerCase();
	if (!SHOWN_VISIBILITY.has(visibility)) return null;
	if (item.comingSoon === true) return null;
	// Legacy AppRecord: `id` is a database row id when `slug` is present.
	const appId = canonicalAdminAppId(
		typeof item.slug === "string" ? item.slug : item.id,
	);
	if (!appId) return null;

	const names = stringMap(item.names);
	const descriptions = stringMap(item.descriptions);
	let offeredLocales: string[] | undefined;
	if (Array.isArray(item.locales)) {
		offeredLocales = item.locales
			.map((l) => text(l, 16))
			.filter((l): l is string => Boolean(l && LOCALE_RE.test(l)));
		if (offeredLocales.length === 0) offeredLocales = undefined;
	} else if (item.locales && typeof item.locales === "object") {
		for (const [locale, value] of Object.entries(
			item.locales as Record<string, unknown>,
		)) {
			if (!LOCALE_RE.test(locale) || !value || typeof value !== "object") {
				continue;
			}
			const entry = value as Record<string, unknown>;
			const n = text(entry.name);
			const d = text(entry.description);
			if (n) names[locale] = n;
			if (d) descriptions[locale] = d;
		}
	}
	const legacyKo = text(item.nameKo);
	const legacyEn = text(item.nameEn);
	if (legacyKo && !names.ko) names.ko = legacyKo;
	if (legacyEn && !names.en) names.en = legacyEn;
	for (const loc of Object.keys(names)) {
		names[loc] = normalizeLegacyAppDisplayName(appId, loc, names[loc]);
	}
	const legacyDescKo = text(item.descriptionKo);
	const legacyDescEn = text(item.descriptionEn);
	if (legacyDescKo && !descriptions.ko) descriptions.ko = legacyDescKo;
	if (legacyDescEn && !descriptions.en) descriptions.en = legacyDescEn;

	const rawName = text(item.name) ?? names.en ?? names.ko ?? appId;
	const name = normalizeLegacyAppDisplayName(
		appId,
		inferLegacyNameLocale(rawName),
		rawName,
	);
	const version = text(item.version, 64) ?? "1.0.0";
	const rawUrl = text(item.url, 2048);
	// Portal `source: "store"` records carry `url: "/apps/<slug>"` (storefront detail page),
	// which is not an iframe bundle URL; clear it so the shell supplies its hosted bundle path.
	const hostedEntryUrl =
		rawUrl && !isPortalStorefrontPageUrl(rawUrl) ? rawUrl : undefined;
	const description =
		text(item.description) ?? descriptions.en ?? descriptions.ko;
	const rawIcon = text(item.icon, 512) ?? text(item.thumbnailUrl, 512);
	const iconUrl =
		rawIcon && /^(?:https:\/\/|\/(?!\/))/.test(rawIcon) ? rawIcon : undefined;
	const icon =
		rawIcon && !iconUrl && rawIcon.length <= 16 ? rawIcon : undefined;
	const priceCredits =
		parsePriceCredits(item.creditPrice) ??
		parsePriceCredits(item.price_credits) ??
		parsePriceCredits(item.priceCredits);
	const source =
		item.source === "store"
			? "store"
			: item.source === "registry"
				? "registry"
				: priceCredits !== undefined && priceCredits > 0
					? "store"
					: undefined;

	return {
		appId,
		version,
		...(priceCredits !== undefined && priceCredits > 0 ? { priceCredits } : {}),
		...(source ? { source } : {}),
		...(hostedEntryUrl ? { hostedEntryUrl } : {}),
		...(iconUrl ? { iconUrl } : {}),
		...(offeredLocales ? { offeredLocales } : {}),
		manifest: {
			id: appId,
			name,
			...(Object.keys(names).length ? { names } : {}),
			...(icon ? { icon } : {}),
			...(description ? { description } : {}),
			...(Object.keys(descriptions).length ? { descriptions } : {}),
			version,
		},
	};
}

/** Parse the body of `GET /api/apps`; unknown shapes yield an empty list. */
export function parsePortalCatalog(body: unknown): AdminCatalogEntry[] {
	if (!body || typeof body !== "object") return [];
	const apps = (body as { apps?: unknown }).apps;
	if (!Array.isArray(apps)) return [];
	const seen = new Set<string>();
	const out: AdminCatalogEntry[] = [];
	for (const raw of apps.slice(0, 200)) {
		const entry = normalizePortalCatalogApp(raw);
		if (!entry || seen.has(entry.appId)) continue;
		seen.add(entry.appId);
		out.push(entry);
	}
	return out;
}

export function portalCatalogUrl(portalBase: string, locale?: string): string {
	const base = `${portalBase.replace(/\/+$/, "")}${PORTAL_CATALOG_PATH}`;
	const trimmedLocale = locale?.trim();
	return trimmedLocale && LOCALE_RE.test(trimmedLocale)
		? `${base}?lang=${encodeURIComponent(trimmedLocale)}`
		: base;
}

export function isBareLoopbackHost(hostname?: string | null): boolean {
	const normalized = (hostname ?? "").trim().toLowerCase();
	return (
		normalized === "127.0.0.1" ||
		normalized === "::1" ||
		normalized === "[::1]"
	);
}

export function isBareLoopbackPortalUrl(portalBase: string): boolean {
	if (!portalBase) return false;
	try {
		const parsed = new URL(portalBase);
		return isBareLoopbackHost(parsed.hostname);
	} catch {
		return false;
	}
}

/**
 * Fetch portal catalog items. Never throws: a missing server, timeout, non-2xx
 * or malformed body returns `[]` so the store falls back to built-ins.
 */
export async function fetchPortalCatalog(
	fetchImpl: typeof fetch,
	portalBase: string,
	timeoutMs = PORTAL_CATALOG_TIMEOUT_MS,
	locale?: string,
): Promise<AdminCatalogEntry[]> {
	if (!portalBase) return [];
	if (
		typeof globalThis.fetch === "function" &&
		fetchImpl === globalThis.fetch &&
		isBareLoopbackPortalUrl(portalBase)
	) {
		return [];
	}
	const controller =
		typeof AbortController !== "undefined" ? new AbortController() : null;
	const timer = controller
		? setTimeout(() => controller.abort(), timeoutMs)
		: null;
	try {
		const res = await fetchImpl(portalCatalogUrl(portalBase, locale), {
			headers: { Accept: "application/json" },
			credentials: "omit",
			...(controller ? { signal: controller.signal } : {}),
		});
		if (!res.ok) return [];
		return parsePortalCatalog(await res.json());
	} catch {
		return [];
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export function isOfferedInLocale(
	entry: Pick<AdminCatalogEntry, "offeredLocales">,
	locale: string,
): boolean {
	if (!entry.offeredLocales) return true;
	const base = locale.split("-")[0];
	return entry.offeredLocales.some(
		(l) => l === locale || l.split("-")[0] === base,
	);
}

/**
 * Normalize portal-provided `/hosted-apps/<rest>` URLs (either site-relative
 * `/hosted-apps/...` or portal-origin `https://naia.land/hosted-apps/...`) onto
 * the shell's mounted hosted-apps prefix (e.g. `/app/hosted-apps/...`).
 */
export function resolvePortalHostedEntryUrl(
	rawUrl: string,
	options: {
		shellOrigin?: string;
		portalOrigin?: string;
		hostedAppsPrefix: string;
	},
): string {
	const shellOrigin = options.shellOrigin?.replace(/\/+$/, "");
	const portalOrigin = options.portalOrigin?.replace(/\/+$/, "");
	const baseOrigin = shellOrigin || portalOrigin;
	const prefix = options.hostedAppsPrefix.startsWith("/")
		? options.hostedAppsPrefix
		: `/${options.hostedAppsPrefix}`;
	const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;

	if (rawUrl.startsWith("/") && !rawUrl.startsWith("//")) {
		if (!baseOrigin || rawUrl.includes("..")) return rawUrl;
		if (rawUrl.startsWith(normalizedPrefix)) {
			return `${shellOrigin ?? baseOrigin}${rawUrl}`;
		}
		if (rawUrl.startsWith("/hosted-apps/")) {
			const rest = rawUrl.slice("/hosted-apps/".length);
			return `${shellOrigin ?? baseOrigin}${normalizedPrefix}${rest}`;
		}
		return `${baseOrigin}${rawUrl}`;
	}

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return rawUrl;
	}
	if (parsed.pathname.includes("..")) return rawUrl;
	const isSameHost =
		(shellOrigin !== undefined && parsed.origin === shellOrigin) ||
		(portalOrigin !== undefined && parsed.origin === portalOrigin);
	if (isSameHost && parsed.pathname.startsWith("/hosted-apps/")) {
		const rest = parsed.pathname.slice("/hosted-apps/".length);
		const targetOrigin = shellOrigin ?? parsed.origin;
		return `${targetOrigin}${normalizedPrefix}${rest}${parsed.search}${parsed.hash}`;
	}
	return rawUrl;
}

export interface BuildUnifiedAppCatalogOptions {
	gatewayItems: readonly StoreProductSummary[];
	portalItems?: readonly AdminCatalogEntry[];
	stage1HostedCatalog: boolean;
	hasCustomSandboxOrigin?: boolean;
	locale?: string;
	shellOrigin?: string;
	portalOrigin?: string;
	hostedAppsPrefix?: string;
	resolveDefaultHostedEntryUrl: (appId: string, version: string) => string;
	validateFrameSrc?: (entryUrl: string) => string;
}

export interface UnifiedAppCatalogResult {
	items: StoreProductSummary[];
	/** Free admin-registered app ids that launch without gateway purchase. */
	adminAppIds: Set<string>;
}

/**
 * Build one unified store catalog shared by adapters and UI surfaces (R3 / R4).
 */
export function buildUnifiedAppCatalog(
	options: BuildUnifiedAppCatalogOptions,
): UnifiedAppCatalogResult {
	const adminAppIds = new Set<string>();
	if (!options.stage1HostedCatalog) {
		return { items: [...options.gatewayItems], adminAppIds };
	}

	const filtered = options.gatewayItems.filter(
		(item) => !STAGE1_EXCLUDED_WEB_APP_IDS.has(item.appId),
	);
	const byId = new Map<string, StoreProductSummary>();
	for (const item of filtered) {
		const manifestStatus = (
			item.manifest as InstalledAppManifest & { status?: string }
		).status;
		if (
			manifestStatus === "coming_soon" &&
			!STAGE1_HOSTED_BY_ID.has(item.appId)
		) {
			continue;
		}
		if (isPaidStoreOnlyApp(item.appId) && !hasAuthoritativePaidProduct(item)) {
			continue;
		}
		byId.set(item.appId, isPaidStoreOnlyApp(item.appId)
			? { ...item, hostedEntryUrl: undefined }
			: item);
	}

	for (const spec of STAGE1_HOSTED_MINI_APPS) {
		const existing = byId.get(spec.appId);
		const version =
			spec.forceVersion || !existing ? spec.version : existing.version;
		const mergedManifest = {
			...(existing?.manifest ?? {}),
			...spec.manifest,
			id: spec.appId,
			version,
			status: "active",
			tools: existing?.manifest.tools?.length
				? existing.manifest.tools
				: spec.manifest.tools,
		} as StoreProductSummary["manifest"];
		const bundledCharacterCard =
			spec.appId === "land.naia.charcard" && !options.hasCustomSandboxOrigin;
		const hostedEntryUrl =
			(!bundledCharacterCard && existing?.hostedEntryUrl) ||
			options.resolveDefaultHostedEntryUrl(spec.appId, version);
		byId.set(spec.appId, {
			appId: spec.appId,
			version,
			priceCredits: existing ? existing.priceCredits : spec.defaultPriceCredits,
			hostedEntryUrl,
			manifest: mergedManifest,
		});
	}

	const ordered: StoreProductSummary[] = [];
	for (const spec of STAGE1_HOSTED_MINI_APPS) {
		const item = byId.get(spec.appId);
		if (item) {
			ordered.push(item);
			byId.delete(spec.appId);
		}
	}
	for (const rest of byId.values()) {
		ordered.push(rest);
	}

	const portalItems = options.portalItems ?? [];
	if (portalItems.length === 0) {
		return { items: ordered, adminAppIds };
	}

	const known = new Set(ordered.map((item) => item.appId));
	const locale = options.locale ?? "ko";
	const hostedAppsPrefix = options.hostedAppsPrefix ?? "/hosted-apps/";
	for (const entry of portalItems) {
		if (known.has(entry.appId)) continue;
		if (isPaidStoreOnlyApp(entry.appId)) continue;
		if (STAGE1_EXCLUDED_WEB_APP_IDS.has(entry.appId)) continue;
		if (!isOfferedInLocale(entry, locale)) continue;
		const rawEntryUrl = entry.hostedEntryUrl
			? resolvePortalHostedEntryUrl(entry.hostedEntryUrl, {
					shellOrigin: options.shellOrigin,
					portalOrigin: options.portalOrigin,
					hostedAppsPrefix,
				})
			: options.resolveDefaultHostedEntryUrl(entry.appId, entry.version);
		if (options.validateFrameSrc) {
			try {
				options.validateFrameSrc(rawEntryUrl);
			} catch {
				continue;
			}
		}
		const priceCredits = entry.priceCredits ?? 0;
		const isFreeAdminEntry = entry.source !== "store" && priceCredits === 0;
		known.add(entry.appId);
		if (isFreeAdminEntry) {
			adminAppIds.add(entry.appId);
		}
		ordered.push({
			appId: entry.appId,
			version: entry.version,
			priceCredits,
			hostedEntryUrl: rawEntryUrl,
			...(entry.iconUrl ? { iconUrl: entry.iconUrl } : {}),
			manifest: entry.manifest,
		});
	}

	return { items: ordered, adminAppIds };
}

const STORE_FALLBACK_ORDER: Record<string, readonly [string, string]> = {
	ko: ["ko", "en"],
};

function getOwnLocaleValue<T>(
	values: Readonly<Record<string, T>> | undefined,
	locale: string,
): T | undefined {
	return values && Object.prototype.hasOwnProperty.call(values, locale)
		? values[locale]
		: undefined;
}

/**
 * Shared localization rule matching the portal storefront (`apps-catalog.ts`):
 * exact locale -> base language -> (`ko` uses `ko`, all other locales prefer `en`) -> `name`.
 */
export function localizeStoreProduct(
	item: Pick<StoreProductSummary, "appId" | "manifest">,
	locale: string,
): { title: string; description: string } {
	const base = locale.split("-")[0]?.toLowerCase() || "en";
	const names = item.manifest.names;
	const descriptions = item.manifest.descriptions;
	const [preferredFallbackLocale, secondaryFallbackLocale] =
		getOwnLocaleValue(STORE_FALLBACK_ORDER, base) ?? (["en", "ko"] as const);

	const rawTitle =
		getOwnLocaleValue(names, locale) ??
		getOwnLocaleValue(names, base) ??
		getOwnLocaleValue(names, preferredFallbackLocale) ??
		getOwnLocaleValue(names, secondaryFallbackLocale) ??
		(item.manifest.name || item.appId);
	const title = normalizeLegacyAppDisplayName(item.appId, locale, rawTitle);

	const description =
		getOwnLocaleValue(descriptions, locale) ??
		getOwnLocaleValue(descriptions, base) ??
		getOwnLocaleValue(descriptions, preferredFallbackLocale) ??
		getOwnLocaleValue(descriptions, secondaryFallbackLocale) ??
		item.manifest.description ??
		"";

	return { title, description };
}

/** Format store card price using the canonical R42 credit unit or localized Free label. */
export function formatStoreProductPrice(
	priceCredits: number,
	freeLabel: string,
): string {
	if (Number.isFinite(priceCredits) && priceCredits > 0) {
		return formatWebCredits(priceCredits);
	}
	return freeLabel;
}
