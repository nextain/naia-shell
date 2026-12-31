import { invoke } from "@tauri-apps/api/core";
import {
	type AdminCatalogEntry,
	type RawStoreProduct,
	STAGE1_EXCLUDED_WEB_APP_IDS,
	STAGE1_HOSTED_BY_ID,
	STAGE1_HOSTED_MINI_APPS,
	type StoreProductSummary,
	buildUnifiedAppCatalog,
	fetchPortalCatalog,
	isBareLoopbackPortalUrl,
	hasAuthoritativePaidProduct,
	isPaidStoreOnlyApp,
	isValidPaidWholeCreditPrice,
	isValidStoreAppId,
	normalizeCanonicalWebAppId,
	normalizeGatewayStoreProduct,
} from "./app-catalog";
import type { InstalledAppManifest } from "./app-loader";
import type { NaiaTool } from "./app-registry";
import { getStoreGatewayUrl } from "./app-store-client";
import { purgeExtBridgeDraftsForApp } from "./ext-bridge-adapter";
import { isBrowserOnline } from "./mobile/embedded-boot";
import {
	LEGACY_APP_TOOL_KEEP_LIST,
	SHELL_RESERVED_TOOL_NAMES,
} from "./model-facing-tools";
import {
	type AppConfig,
	NAIA_WEB_BASE_URL,
	loadConfig,
	saveConfig,
} from "./config";
import { getLocale } from "./i18n";
import { APP_STORE_FALLBACK_LLM } from "./llm/model-defaults";
import { markNaiaKeyUnauthorized } from "./lab-balance";
import {
	type LoadedPaidAppArtifact,
	PAID_ARTIFACT_MAX_BYTES,
	type PaidArtifactGrant,
	parseVerifiedPaidAppTools,
	validateCatalogAndGrantManifestMatch,
	validatePaidArtifactGrant,
	verifyPaidArtifactBytes,
} from "./paid-app-artifact";
import { getWebBasePath, isWebMode } from "./web-runtime/web-assets";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	getWebAuthenticatedUserId,
	isValidWebAuthKey,
	recoverWebAuthOn401,
} from "./web-runtime/web-auth";
import {
	clearWebResetClearedApps,
	hasWebResetClearedApps,
} from "./web-runtime/web-reset";

export {
	STAGE1_EXCLUDED_WEB_APP_IDS,
	STAGE1_HOSTED_MINI_APPS,
	isValidStoreAppId,
	normalizeCanonicalWebAppId,
	type StoreProductSummary,
};

export const DEFAULT_WEB_APPS_SANDBOX_ORIGIN = "https://apps-sandbox.naia.land";
const CLOUD_DRIVE_SYNC_APP_ID = "land.naia.cloud-drive-sync";
const NAIA_STUDIO_APP_ID = "land.naia.studio";

async function notifyPaidBuiltInAppUnlocked(appId: string): Promise<void> {
	if (appId === CLOUD_DRIVE_SYNC_APP_ID) {
		const { syncCloudDriveSyncEntitlement } = await import(
			"../apps/cloud-drive-sync/index"
		);
		syncCloudDriveSyncEntitlement(true);
		return;
	}
	if (appId === NAIA_STUDIO_APP_ID) {
		const { ensureBuiltinStudioAppRegistered } = await import(
			"../apps/studio/index"
		);
		ensureBuiltinStudioAppRegistered();
	}
}
const WEB_APP_STORE_CONFIG_FALLBACK: AppConfig = {
	...APP_STORE_FALLBACK_LLM,
	apiKey: "",
};

export type AppStoreErrorCode =
	| "invalid_app_id"
	| "auth_required"
	| "unauthorized"
	| "not_entitled"
	| "insufficient_credits"
	| "untrusted_origin"
	| "artifact_verification_failed"
	| "http_error";

export class AppStoreHttpError extends Error {
	readonly code: AppStoreErrorCode;
	readonly status?: number;

	constructor(code: AppStoreErrorCode, message: string, status?: number) {
		super(message);
		this.name = "AppStoreHttpError";
		this.code = code;
		this.status = status;
	}
}

export function getWebAppsSandboxOrigin(envOverride?: string): string {
	const raw =
		envOverride ??
		(import.meta.env.VITE_NAIA_APPS_SANDBOX_ORIGIN as string | undefined);
	const trimmed = raw?.trim().replace(/\/+$/, "");
	return trimmed && trimmed.length > 0
		? trimmed
		: DEFAULT_WEB_APPS_SANDBOX_ORIGIN;
}

export interface StoreEntitlementSummary {
	appId: string;
	entitled: boolean;
	grantedAtMs?: number;
}

export type AppInstallOptions = {
	purchaseIfNeeded?: boolean;
	allowFreeClaim?: boolean;
};
export type AppEntitlementOptions = { requireExplicit?: boolean };

export interface PlatformAppStoreAdapter {
	readonly kind: "desktop-tauri" | "web-http";
	listCatalog(): Promise<StoreProductSummary[]>;
	listEntitlements(): Promise<StoreEntitlementSummary[]>;
	listInstalledManifests(): Promise<InstalledAppManifest[]>;
	checkEntitlement(appId: string, options?: AppEntitlementOptions): Promise<boolean>;
	verifyAppTrust(appId: string): Promise<boolean>;
	purchaseApp(appId: string): Promise<void>;
	installApp(appId: string, options?: AppInstallOptions): Promise<void>;
	uninstallApp(appId: string): Promise<void>;
	openStoreSurface(storeUrl: string): Promise<void>;
	resolveFrameSrc(htmlEntry: string): string;
	loadPaidAppArtifact?(appId: string): Promise<LoadedPaidAppArtifact>;
}

export interface WebHttpAppStoreAdapterDeps {
	fetchImpl?: typeof fetch;
	getGatewayUrl?: () => string;
	getAuthKey?: () => string | undefined;
	getSandboxOrigin?: () => string;
	getShellOrigin?: () => string | undefined;
	/**
	 * Path the shell is served under (vite `base`, e.g. `/app/` on
	 * dev.naia.land/app). Stage-1 hosted apps live at
	 * `${shellOrigin}${shellBasePath}hosted-apps/<slug>/index.html`.
	 */
	getShellBasePath?: () => string;
	onUnauthorized?: () => void;
	/**
	 * When true (enabled by default in Official Web Stage 1 runtime), merges the
	 * 4 verified Stage-1 hosted mini-apps (`slides`, `ieumoffice` v0.2.0,
	 * `cafelua-tarot` v0.1.5, `charcard`), activates `ieumoffice` over stale
	 * `coming_soon` gateway metadata, excludes Stage-2 coding/courseware apps
	 * (`blackjack`, `nts-edu-helper`), and defaults missing `hosted_entry_url`
	 * to `${shellOrigin}/hosted-apps/<slug>/index.html`.
	 */
	stage1HostedCatalog?: boolean;
	/**
	 * Portal origin serving the admin catalog `GET /api/apps` (R4).  The
	 * platform adapter passes `NAIA_WEB_BASE_URL`; unset or empty disables it.
	 */
	getPortalBaseUrl?: () => string;
	/** Locale used to drop admin apps not offered in this language. */
	getLocale?: () => string;
	/** Optional Ed25519 public key override (base64 32-byte raw key) for tests. */
	getAppSigningPublicKey?: () => string;
}

export function buildWebStoreUrl(storeUrl: string): string {
	const url = new URL(storeUrl);
	url.searchParams.set("target", "web");
	return url.toString();
}

const PACKAGE_ICON_MAX_CHARS = 512 * 1024;
const HOSTED_APP_JSON_MAX_BYTES = 128 * 1024;
const MAX_HOSTED_APP_TOOLS = 24;
const HOSTED_APP_TOOL_MAX_DESC_CHARS = 500;
const HOSTED_APP_TOOL_NAME_RE = /^skill_[a-z0-9_]{3,60}$/;
const LEGACY_APP_TOOL_KEEP_SET = new Set<string>(LEGACY_APP_TOOL_KEEP_LIST);
const SVG_DOCUMENT_START =
	/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i;

export interface HostedPackageExtras {
	iconSvg?: string;
	tools?: NaiaTool[];
}

function asPlainObject(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return undefined;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		return undefined;
	}
	return value as Record<string, unknown>;
}

/**
 * Strictly validate and normalize `tools` declared in a same-origin hosted
 * `app.json`. Enforces:
 * - max 24 tools
 * - `name` matching `/^skill_[a-z0-9_]{3,60}$/`
 * - rejects `SHELL_RESERVED_TOOL_NAMES` and `LEGACY_APP_TOOL_KEEP_LIST`
 * - `description` string `<= 500` chars
 * - optional JSON-schema object `parameters`
 * - `tier` clamped to `[0, 2]` (default `1`)
 */
export function parseHostedAppTools(rawTools: unknown): NaiaTool[] {
	if (!Array.isArray(rawTools)) return [];
	const out: NaiaTool[] = [];
	const seen = new Set<string>();
	for (const entry of rawTools.slice(0, MAX_HOSTED_APP_TOOLS)) {
		const rec = asPlainObject(entry);
		if (!rec) continue;
		const name = typeof rec.name === "string" ? rec.name.trim() : "";
		if (
			!HOSTED_APP_TOOL_NAME_RE.test(name) ||
			SHELL_RESERVED_TOOL_NAMES.has(name) ||
			LEGACY_APP_TOOL_KEEP_SET.has(name) ||
			seen.has(name)
		) {
			continue;
		}
		const description =
			typeof rec.description === "string" ? rec.description.trim() : "";
		if (!description || description.length > HOSTED_APP_TOOL_MAX_DESC_CHARS) {
			continue;
		}

		let parameters: NaiaTool["parameters"];
		if (rec.parameters !== undefined) {
			const paramsRec = asPlainObject(rec.parameters);
			if (!paramsRec) continue;
			if (paramsRec.type !== undefined && paramsRec.type !== "object") continue;
			const props =
				paramsRec.properties !== undefined
					? asPlainObject(paramsRec.properties)
					: undefined;
			if (paramsRec.properties !== undefined && !props) continue;
			const req = paramsRec.required;
			if (
				req !== undefined &&
				(!Array.isArray(req) || !req.every((r) => typeof r === "string"))
			) {
				continue;
			}
			const additionalProperties = paramsRec.additionalProperties;
			if (
				additionalProperties !== undefined &&
				typeof additionalProperties !== "boolean"
			) {
				continue;
			}
			parameters = {
				type: "object",
				...(props ? { properties: { ...props } } : {}),
				...(Array.isArray(req) ? { required: [...req] } : {}),
				...(typeof additionalProperties === "boolean"
					? { additionalProperties }
					: {}),
			};
		}

		const rawTier = rec.tier;
		const tier =
			typeof rawTier === "number" && Number.isFinite(rawTier)
				? Math.min(2, Math.max(0, Math.trunc(rawTier)))
				: 1;

		seen.add(name);
		out.push({
			name,
			description,
			...(parameters !== undefined ? { parameters } : {}),
			tier,
			...(typeof rec.exported === "boolean" ? { exported: rec.exported } : {}),
		});
	}
	return out;
}

async function readHostedSvgIcon(
	fetchImpl: typeof fetch,
	base: URL,
	rawIconUrl: unknown,
): Promise<string | undefined> {
	const iconPath = typeof rawIconUrl === "string" ? rawIconUrl.trim() : "";
	if (!iconPath || iconPath.includes("..") || !/\.svg$/i.test(iconPath)) {
		return undefined;
	}
	const iconUrl = new URL(iconPath, base);
	if (
		iconUrl.origin !== base.origin ||
		!iconUrl.pathname.startsWith(base.pathname)
	) {
		return undefined;
	}
	const iconRes = await fetchImpl(iconUrl.toString(), { credentials: "omit" });
	if (!iconRes.ok) return undefined;
	const svg = await iconRes.text();
	if (svg.length > PACKAGE_ICON_MAX_CHARS || !SVG_DOCUMENT_START.test(svg)) {
		return undefined;
	}
	return svg;
}

/**
 * Read package icon SVG and validated `tools` from a verified same-origin
 * hosted `app.json`.
 *
 * Security invariants:
 * - Never runs for `isPaidStoreOnlyApp(appId)` (paid apps remain strictly
 *   signed-ZIP verified).
 * - Fetches `app.json` with `credentials: "omit"` and enforces a 128 KB cap.
 * - Rejects the manifest if `meta.id` is present and differs from `appId`.
 * - Requires exact `meta.id === appId` before accepting `meta.tools`.
 */
async function readResponseTextWithByteCap(
	res: Response,
	maxBytes: number,
): Promise<string | null> {
	const contentLength = res.headers?.get?.("content-length");
	if (contentLength) {
		const parsedLength = Number(contentLength);
		if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
			await res.body?.cancel?.().catch(() => {});
			return null;
		}
	}

	if (res.body && typeof res.body.getReader === "function") {
		const reader = res.body.getReader();
		const chunks: Uint8Array[] = [];
		let totalBytes = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				const chunk =
					value instanceof Uint8Array ? value : new Uint8Array(value);
				totalBytes += chunk.byteLength;
				if (totalBytes > maxBytes) {
					await reader.cancel().catch(() => {});
					return null;
				}
				chunks.push(chunk);
			}
		} finally {
			reader.releaseLock();
		}
		const merged = new Uint8Array(totalBytes);
		let offset = 0;
		for (const chunk of chunks) {
			merged.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return new TextDecoder().decode(merged);
	}

	const rawText =
		typeof res.text === "function"
			? await res.text()
			: JSON.stringify(await res.json());
	if (new TextEncoder().encode(rawText).byteLength > maxBytes) {
		return null;
	}
	return rawText;
}

export async function readHostedPackageExtras(
	fetchImpl: typeof fetch,
	verifiedFrameSrc: string,
	appId?: string,
): Promise<HostedPackageExtras> {
	if (appId && isPaidStoreOnlyApp(appId)) {
		return {};
	}
	const base = new URL("./", verifiedFrameSrc);
	const res = await fetchImpl(new URL("app.json", base).toString(), {
		credentials: "omit",
	});
	if (!res.ok) return {};

	const rawText = await readResponseTextWithByteCap(
		res,
		HOSTED_APP_JSON_MAX_BYTES,
	);
	if (rawText === null) return {};

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		return {};
	}
	const meta = asPlainObject(parsed);
	if (!meta) return {};

	const metaId = typeof meta.id === "string" ? meta.id.trim() : undefined;
	if (appId && metaId !== undefined && metaId !== appId) {
		return {};
	}

	const iconSvg = await readHostedSvgIcon(fetchImpl, base, meta.iconUrl);
	const tools =
		appId && metaId === appId && Array.isArray(meta.tools)
			? parseHostedAppTools(meta.tools)
			: undefined;

	return {
		...(iconSvg ? { iconSvg } : {}),
		...(tools && tools.length > 0 ? { tools } : {}),
	};
}

/**
 * R6: desktop inlines the package `app.json` `iconUrl` SVG (Rust
 * `app_list_installed`). A hosted bundle is the same package, so read the same
 * files next to its entry. Returns undefined on any mismatch so the manifest
 * emoji stays as the fallback.
 */
export async function readPackageIconSvg(
	fetchImpl: typeof fetch,
	entryUrl: string,
): Promise<string | undefined> {
	const extras = await readHostedPackageExtras(fetchImpl, entryUrl);
	return extras.iconSvg;
}

function isLoopbackHostname(hostname: string): boolean {
	return (
		hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
	);
}

function entitlementRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function isGatewayAppGrant(
	record: Record<string, unknown>,
	appId: string,
): boolean {
	const artifact = entitlementRecord(record.artifact);
	const manifest = entitlementRecord(artifact?.manifest);
	// The gateway returns the purchased snapshot. The hosted catalog can have
	// a newer version. Its existing frame-origin checks govern the web entry.
	return (
		record.status === "GRANTED" &&
		record.app_id === appId &&
		typeof record.version === "string" &&
		record.version.trim().length > 0 &&
		record.download_path === `/v1/apps/entitlements/${appId}/artifact` &&
		typeof record.verified_at === "string" &&
		Number.isFinite(Date.parse(record.verified_at)) &&
		manifest?.id === appId &&
		manifest.version === record.version &&
		typeof artifact?.sha256 === "string" &&
		/^[0-9a-f]{64}$/i.test(artifact.sha256) &&
		typeof artifact.signature === "string" &&
		/^ed25519:[A-Za-z0-9+/]{86}==$/.test(artifact.signature) &&
		typeof artifact.size === "number" &&
		Number.isSafeInteger(artifact.size) &&
		artifact.size > 0 &&
		artifact.size <= 50 * 1024 * 1024
	);
}

function defaultReadWebAuthKey(): string | undefined {
	const stored =
		typeof localStorage !== "undefined"
			? localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim()
			: undefined;
	if (stored && isValidWebAuthKey(stored)) return stored;
	const cfgKey = loadConfig()?.naiaKey?.trim();
	if (cfgKey && isValidWebAuthKey(cfgKey)) return cfgKey;
	return undefined;
}

export class DesktopTauriAppStoreAdapter implements PlatformAppStoreAdapter {
	readonly kind = "desktop-tauri" as const;

	async listCatalog(): Promise<StoreProductSummary[]> {
		const res = await fetch(`${getStoreGatewayUrl()}/v1/apps/products`);
		if (!res.ok) {
			throw new AppStoreHttpError(
				"http_error",
				`Store catalog HTTP ${res.status}`,
				res.status,
			);
		}
		const body = (await res.json()) as { data?: RawStoreProduct[] };
		const gatewayItems = (body.data ?? [])
			.map(normalizeGatewayStoreProduct)
			.filter((item): item is StoreProductSummary => item !== null);
		return buildUnifiedAppCatalog({
			gatewayItems,
			stage1HostedCatalog: false,
			resolveDefaultHostedEntryUrl: () => "",
		}).items;
	}

	async listEntitlements(): Promise<StoreEntitlementSummary[]> {
		const installed = await this.listInstalledManifests();
		const checks = await Promise.all(
			installed.map(async (item) => ({
				appId: item.id,
				entitled: await this.checkEntitlement(item.id),
				grantedAtMs: item.store_signature_issued_at_ms,
			})),
		);
		return checks;
	}

	listInstalledManifests(): Promise<InstalledAppManifest[]> {
		return invoke<InstalledAppManifest[]>("app_list_installed");
	}

	checkEntitlement(appId: string): Promise<boolean> {
		if (!isValidStoreAppId(appId)) {
			return Promise.reject(
				new AppStoreHttpError("invalid_app_id", `Invalid app id: ${appId}`),
			);
		}
		return invoke<boolean>("app_store_has_entitlement", {
			appId,
			gatewayUrl: getStoreGatewayUrl(),
		});
	}

	verifyAppTrust(appId: string): Promise<boolean> {
		if (!isValidStoreAppId(appId)) {
			return Promise.reject(
				new AppStoreHttpError("invalid_app_id", `Invalid app id: ${appId}`),
			);
		}
		return invoke<boolean>("app_verify_installed_store_app", { appId });
	}

	async purchaseApp(appId: string): Promise<void> {
		await this.installApp(appId);
	}

	async installApp(appId: string): Promise<void> {
		if (!isValidStoreAppId(appId)) {
			throw new AppStoreHttpError("invalid_app_id", `Invalid app id: ${appId}`);
		}
		await invoke("app_install_store", {
			appId,
			gatewayUrl: getStoreGatewayUrl(),
		});
		await notifyPaidBuiltInAppUnlocked(appId);
	}

	async uninstallApp(appId: string): Promise<void> {
		if (!isValidStoreAppId(appId)) {
			throw new AppStoreHttpError("invalid_app_id", `Invalid app id: ${appId}`);
		}
		await invoke("app_remove_installed", { appId });
		await purgeExtBridgeDraftsForApp(appId).catch(() => {});
	}

	async openStoreSurface(storeUrl: string): Promise<void> {
		await invoke("focus_or_create_app_store_window", { url: storeUrl });
	}

	resolveFrameSrc(htmlEntry: string): string {
		return htmlEntry;
	}
}

export class WebHttpAppStoreAdapter implements PlatformAppStoreAdapter {
	readonly kind = "web-http" as const;
	private readonly fetchImpl: typeof fetch;
	private readonly hasCustomFetch: boolean;
	private readonly getGatewayUrl: () => string;
	private readonly getAuthKey: () => string;
	private readonly hasCustomSandboxOrigin: boolean;
	private readonly getSandboxOrigin: () => string;
	private readonly getShellOrigin: () => string | undefined;
	private readonly getShellBasePath: () => string;
	private readonly onUnauthorized: () => void;
	private readonly stage1HostedCatalog: boolean;
	private readonly hostedPackageExtrasCache = new Map<
		string,
		Promise<HostedPackageExtras>
	>();
	private readonly getPortalBaseUrl: () => string;
	private readonly getLocale: () => string;
	private readonly getAppSigningPublicKey: (() => string) | undefined;
	/** Ids that came only from the admin catalog in the last listCatalog(). */
	private adminAppIds = new Set<string>();

	constructor(deps: WebHttpAppStoreAdapterDeps = {}) {
		this.hasCustomFetch = typeof deps.fetchImpl === "function";
		this.fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init));
		this.getGatewayUrl = deps.getGatewayUrl ?? getStoreGatewayUrl;
		this.getAuthKey = () => (deps.getAuthKey ?? defaultReadWebAuthKey)() ?? "";
		this.hasCustomSandboxOrigin = Boolean(
			deps.getSandboxOrigin ||
				(
					import.meta.env.VITE_NAIA_APPS_SANDBOX_ORIGIN as string | undefined
				)?.trim(),
		);
		this.getSandboxOrigin =
			deps.getSandboxOrigin ?? (() => getWebAppsSandboxOrigin());
		this.getShellOrigin =
			deps.getShellOrigin ??
			(() =>
				typeof window !== "undefined" ? window.location.origin : undefined);
		this.getShellBasePath =
			deps.getShellBasePath ?? (() => getWebBasePath());
		this.onUnauthorized = deps.onUnauthorized ?? markNaiaKeyUnauthorized;
		this.stage1HostedCatalog = deps.stage1HostedCatalog === true;
		this.getPortalBaseUrl = deps.getPortalBaseUrl ?? (() => "");
		this.getLocale = deps.getLocale ?? (() => "ko");
		this.getAppSigningPublicKey = deps.getAppSigningPublicKey;
	}

	private requireAuthHeaders(): Record<string, string> {
		const key = this.getAuthKey().trim();
		if (!key || !isValidWebAuthKey(key)) {
			throw new AppStoreHttpError(
				"auth_required",
				"Naia account login is required for Web App Store requests",
			);
		}
		return { "X-AnyLLM-Key": `Bearer ${key}` };
	}

	private async fetchWith401Recovery(
		url: string,
		extraInit?: Omit<RequestInit, "headers">,
	): Promise<Response> {
		const res = await this.fetchImpl(url, {
			...extraInit,
			headers: this.requireAuthHeaders(),
		});
		if (res.status !== 401 || !isWebMode()) {
			return res;
		}
		let recovered = false;
		try {
			recovered = await recoverWebAuthOn401();
		} catch {
			recovered = false;
		}
		if (!recovered) {
			return res;
		}
		let retryHeaders: Record<string, string>;
		try {
			retryHeaders = this.requireAuthHeaders();
		} catch {
			return res;
		}
		return this.fetchImpl(url, { ...extraInit, headers: retryHeaders });
	}

	private async fetchAuthoritativeGatewayProductEntry(
		validId: string,
	): Promise<{ product: StoreProductSummary; exactZeroPrice: boolean } | null> {
		const base = this.getGatewayUrl().replace(/\/+$/, "");
		const res = await this.fetchImpl(`${base}/v1/apps/products`, {
			cache: "no-store",
			credentials: "omit",
		});
		if (!res.ok) {
			throw new AppStoreHttpError(
				"http_error",
				`GET /v1/apps/products failed with HTTP ${res.status}`,
				res.status,
			);
		}
		const body = (await res.json()) as { data?: RawStoreProduct[] };
		for (const row of body.data ?? []) {
			if ((row.app_id ?? row.appId) !== validId) continue;
			const manifestStatus = (
				row.manifest as
					| (Partial<InstalledAppManifest> & { status?: string })
					| undefined
			)?.status;
			if (
				manifestStatus === "coming_soon" &&
				!STAGE1_HOSTED_BY_ID.has(validId)
			) {
				continue;
			}
			const product = normalizeGatewayStoreProduct(row);
			if (!product || product.appId !== validId) continue;
			if (isPaidStoreOnlyApp(validId) && !hasAuthoritativePaidProduct(product)) {
				continue;
			}
			const exactZeroPrice =
				isValidPaidWholeCreditPrice(row.price_credits ?? row.priceCredits) === 0;
			return { product, exactZeroPrice };
		}
		return null;
	}

	private async fetchAuthoritativeGatewayProduct(
		appId: string,
	): Promise<StoreProductSummary | null> {
		const entry = await this.fetchAuthoritativeGatewayProductEntry(appId);
		return entry && hasAuthoritativePaidProduct(entry.product)
			? entry.product
			: null;
	}

	private assertAppId(appId: string): string {
		const canonical = normalizeCanonicalWebAppId(appId);
		if (!isValidStoreAppId(canonical)) {
			throw new AppStoreHttpError(
				"invalid_app_id",
				`Invalid Store app id: ${appId}`,
			);
		}
		return canonical;
	}

	/** `/hosted-apps/`, or `/app/hosted-apps/` when the shell is served under `/app/`. */
	private hostedAppsPrefix(): string {
		const trimmed = (this.getShellBasePath() || "/").replace(/^\/+|\/+$/g, "");
		return trimmed ? `/${trimmed}/hosted-apps/` : "/hosted-apps/";
	}

	private resolveDefaultHostedEntryUrl(appId: string, version: string): string {
		const stage1Spec = STAGE1_HOSTED_BY_ID.get(appId);
		const shellOrigin = this.getShellOrigin()?.replace(/\/+$/, "");
		if (
			this.stage1HostedCatalog &&
			!this.hasCustomSandboxOrigin &&
			shellOrigin
		) {
			const slug = stage1Spec?.hostedSlug ?? appId;
			return `${shellOrigin}${this.hostedAppsPrefix()}${encodeURIComponent(slug)}/index.html`;
		}
		const sandboxOrigin = this.getSandboxOrigin().replace(/\/+$/, "");
		if (sandboxOrigin.endsWith("/hosted-apps")) {
			const slug = stage1Spec?.hostedSlug ?? appId;
			return `${sandboxOrigin}/${encodeURIComponent(slug)}/index.html`;
		}
		return `${sandboxOrigin}/${encodeURIComponent(appId)}/${encodeURIComponent(version)}/index.html`;
	}

	async listCatalog(): Promise<StoreProductSummary[]> {
		const portalBase = this.stage1HostedCatalog ? this.getPortalBaseUrl() : "";
		const skipBareLoopbackPortal =
			!this.hasCustomFetch && isBareLoopbackPortalUrl(portalBase);
		const portalCatalog =
			portalBase && !skipBareLoopbackPortal
				? fetchPortalCatalog(this.fetchImpl, portalBase)
				: Promise.resolve<AdminCatalogEntry[]>([]);
		const base = this.getGatewayUrl().replace(/\/+$/, "");
		const skipRemoteGatewayCatalog =
			!this.hasCustomFetch &&
			this.stage1HostedCatalog &&
			(!isBrowserOnline() ||
				((skipBareLoopbackPortal ||
					isBareLoopbackPortalUrl(this.getShellOrigin() ?? "")) &&
					!this.getAuthKey().trim()));
		let remoteItems: StoreProductSummary[] = [];
		if (!skipRemoteGatewayCatalog) {
			try {
				const res = await this.fetchImpl(`${base}/v1/apps/products`);
				if (!res.ok) {
					if (!this.stage1HostedCatalog) {
						throw new AppStoreHttpError(
							"http_error",
							`GET /v1/apps/products failed with HTTP ${res.status}`,
							res.status,
						);
					}
				} else {
					const body = (await res.json()) as { data?: RawStoreProduct[] };
					remoteItems = (body.data ?? [])
						.map(normalizeGatewayStoreProduct)
						.filter((item): item is StoreProductSummary => item !== null);
				}
			} catch (err) {
				if (!this.stage1HostedCatalog) throw err;
			}
		}
		const unified = buildUnifiedAppCatalog({
			gatewayItems: remoteItems,
			portalItems: this.stage1HostedCatalog ? await portalCatalog : [],
			stage1HostedCatalog: this.stage1HostedCatalog,
			hasCustomSandboxOrigin: this.hasCustomSandboxOrigin,
			locale: this.getLocale(),
			shellOrigin: this.getShellOrigin(),
			portalOrigin: portalBase || undefined,
			hostedAppsPrefix: this.hostedAppsPrefix(),
			resolveDefaultHostedEntryUrl: (appId, version) =>
				this.resolveDefaultHostedEntryUrl(appId, version),
			validateFrameSrc: (entryUrl) => this.resolveFrameSrc(entryUrl),
		});
		this.adminAppIds = unified.adminAppIds;
		return unified.items;
	}

	async listEntitlements(): Promise<StoreEntitlementSummary[]> {
		const base = this.getGatewayUrl().replace(/\/+$/, "");
		const res = await this.fetchWith401Recovery(`${base}/v1/apps/entitlements`);
		if (res.status === 401) {
			this.onUnauthorized();
			throw new AppStoreHttpError(
				"unauthorized",
				"GET /v1/apps/entitlements unauthorized (HTTP 401)",
				401,
			);
		}
		if (!res.ok) {
			throw new AppStoreHttpError(
				"http_error",
				`GET /v1/apps/entitlements failed with HTTP ${res.status}`,
				res.status,
			);
		}
		const body = (await res.json()) as {
			data?: Array<
				| string
				| {
						app_id?: string;
						appId?: string;
						entitled?: boolean;
						active?: boolean;
						granted_at_ms?: number;
						grantedAtMs?: number;
				  }
			>;
		};
		const summaries: StoreEntitlementSummary[] = [];
		for (const item of body.data ?? []) {
			if (typeof item === "string") {
				if (isValidStoreAppId(item)) {
					summaries.push({ appId: item, entitled: true });
				}
				continue;
			}
			const id = (item.app_id ?? item.appId ?? "").trim();
			if (!isValidStoreAppId(id)) continue;
			const entitled =
				item.entitled !== undefined
					? item.entitled === true
					: item.active !== undefined
						? item.active === true
						: true;
			const grantedAtMs = item.granted_at_ms ?? item.grantedAtMs;
			summaries.push({
				appId: id,
				entitled,
				...(typeof grantedAtMs === "number" ? { grantedAtMs } : {}),
			});
		}
		return summaries;
	}

	private async fetchValidatedPaidArtifactGrant(
		validId: string,
		product: StoreProductSummary,
	): Promise<PaidArtifactGrant> {
		const base = this.getGatewayUrl().replace(/\/+$/, "");
		const entRes = await this.fetchWith401Recovery(
			`${base}/v1/apps/entitlements/${encodeURIComponent(validId)}`,
			{ cache: "no-store", credentials: "omit" },
		);
		if (entRes.status === 401) {
			this.onUnauthorized();
			throw new AppStoreHttpError(
				"unauthorized",
				`Entitlement check unauthorized for ${validId} (HTTP 401)`,
				401,
			);
		}
		if (entRes.status === 403 || entRes.status === 404) {
			throw new AppStoreHttpError(
				"not_entitled",
				`Active entitlement required for ${validId}`,
				entRes.status,
			);
		}
		if (!entRes.ok) {
			throw new AppStoreHttpError(
				"http_error",
				`Entitlement check failed for ${validId} with HTTP ${entRes.status}`,
				entRes.status,
			);
		}
		const grant = validatePaidArtifactGrant(
			await entRes.json(),
			validId,
			product.version,
		);
		if (!grant || !validateCatalogAndGrantManifestMatch(product.manifest, grant)) {
			throw new AppStoreHttpError(
				"artifact_verification_failed",
				`Entitlement metadata or catalog manifest mismatch for ${validId}`,
			);
		}
		return grant;
	}

	async checkEntitlement(appId: string, options?: AppEntitlementOptions): Promise<boolean> {
		const validId = this.assertAppId(appId);
		if (isPaidStoreOnlyApp(validId)) {
			// Paid store-only apps never accept free admin registry fallback,
			// bundled fallback, bare `{ entitled: true }`, or invalid/free products.
			this.requireAuthHeaders();
			const product = await this.fetchAuthoritativeGatewayProduct(validId);
			if (!product) return false;
			try {
				await this.fetchValidatedPaidArtifactGrant(validId, product);
				return true;
			} catch (err) {
				if (
					err instanceof AppStoreHttpError &&
					(err.code === "not_entitled" ||
						err.code === "artifact_verification_failed")
				) {
					return false;
				}
				throw err;
			}
		}
		// Admin-registered apps are free hosted apps with no gateway receipt;
		// paid apps must be gateway products.
		if (this.adminAppIds.has(validId)) return true;
		const stage1Spec = this.stage1HostedCatalog
			? STAGE1_HOSTED_BY_ID.get(validId)
			: undefined;
		// A direct launch of the built-in bundle can run without a receipt.
		// A signed-in store handoff must honor the gateway's answer.
		const allowBundledFallback =
			options?.requireExplicit !== true && Boolean(stage1Spec?.freeWithoutLogin);
		const key = this.getAuthKey().trim();
		if (stage1Spec && (!key || !isValidWebAuthKey(key))) {
			return stage1Spec.freeWithoutLogin;
		}
		const base = this.getGatewayUrl().replace(/\/+$/, "");
		const res = await this.fetchWith401Recovery(
			`${base}/v1/apps/entitlements/${encodeURIComponent(validId)}`,
		);
		if (res.status === 401) {
			this.onUnauthorized();
			if (allowBundledFallback) return true;
			throw new AppStoreHttpError(
				"unauthorized",
				`Entitlement check unauthorized for ${validId} (HTTP 401)`,
				401,
			);
		}
		if (res.status === 403 || res.status === 404) {
			return allowBundledFallback;
		}
		if (!res.ok) {
			if (allowBundledFallback) return true;
			throw new AppStoreHttpError(
				"http_error",
				`Entitlement check failed for ${validId} with HTTP ${res.status}`,
				res.status,
			);
		}
		const payload = entitlementRecord(await res.json());
		const record = entitlementRecord(payload?.data ?? payload);
		if (
			!record ||
			(record.app_id !== undefined && record.app_id !== validId) ||
			(record.appId !== undefined && record.appId !== validId)
		) {
			return false;
		}
		if (record.status !== undefined) return isGatewayAppGrant(record, validId);
		if (typeof record.entitled === "boolean") {
			return record.entitled || allowBundledFallback;
		}
		if (typeof record.active === "boolean") {
			return record.active || allowBundledFallback;
		}
		return false;
	}

	async verifyAppTrust(appId: string): Promise<boolean> {
		return this.checkEntitlement(appId);
	}

	async purchaseApp(appId: string): Promise<void> {
		const validId = this.assertAppId(appId);
		const idempotencyKey =
			typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? crypto.randomUUID()
				: `naia-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
		const headers = {
			...this.requireAuthHeaders(),
			"Content-Type": "application/json",
			"Idempotency-Key": idempotencyKey,
		};
		const base = this.getGatewayUrl().replace(/\/+$/, "");
		const res = await this.fetchImpl(`${base}/v1/apps/purchases`, {
			method: "POST",
			headers,
			body: JSON.stringify({ app_id: validId }),
		});
		if (res.status === 409) {
			// Already owned — treat purchase as idempotent success.
			await notifyPaidBuiltInAppUnlocked(validId);
			return;
		}
		if (res.status === 401) {
			this.onUnauthorized();
			throw new AppStoreHttpError(
				"unauthorized",
				`POST /v1/apps/purchases unauthorized for ${validId} (HTTP 401)`,
				401,
			);
		}
		if (res.status === 402) {
			throw new AppStoreHttpError(
				"insufficient_credits",
				`Insufficient credits to purchase ${validId} (HTTP 402)`,
				402,
			);
		}
		if (!res.ok) {
			throw new AppStoreHttpError(
				"http_error",
				`POST /v1/apps/purchases failed for ${validId} with HTTP ${res.status}`,
				res.status,
			);
		}
		await notifyPaidBuiltInAppUnlocked(validId);
	}

	async installApp(appId: string, options?: AppInstallOptions): Promise<void> {
		const validId = this.assertAppId(appId);
		if (this.stage1HostedCatalog && STAGE1_EXCLUDED_WEB_APP_IDS.has(validId)) {
			throw new AppStoreHttpError(
				"invalid_app_id",
				`App ${validId} is scheduled for Stage 2`,
			);
		}
		if (isPaidStoreOnlyApp(validId)) {
			// Paid store-only apps require signed-in active entitlement and never auto-purchase paid credits.
			this.requireAuthHeaders();
			const entry = await this.fetchAuthoritativeGatewayProductEntry(validId);
			if (!entry || !hasAuthoritativePaidProduct(entry.product)) {
				throw new AppStoreHttpError("not_entitled", `Paid app ${validId} has no valid store product`);
			}
			if (!(await this.checkEntitlement(validId, { requireExplicit: true }))) {
				if (options?.allowFreeClaim === true && entry.exactZeroPrice) {
					await this.purchaseApp(validId);
					if (!(await this.checkEntitlement(validId, { requireExplicit: true }))) {
						throw new AppStoreHttpError("not_entitled", `App ${validId} is not owned`);
					}
				} else {
					throw new AppStoreHttpError("not_entitled", `App ${validId} is not owned`);
				}
			}
		} else {
			const stage1Spec = this.stage1HostedCatalog
				? STAGE1_HOSTED_BY_ID.get(validId)
				: undefined;
			const isStage1FreeBundledApp = Boolean(stage1Spec?.freeWithoutLogin);
			if (options?.purchaseIfNeeded === false) {
				if (!(await this.checkEntitlement(validId, { requireExplicit: true }))) {
					if (options?.allowFreeClaim === true) {
						this.requireAuthHeaders();
						const entry = await this.fetchAuthoritativeGatewayProductEntry(validId);
						if (entry?.exactZeroPrice === true) {
							await this.purchaseApp(validId);
							if (!(await this.checkEntitlement(validId, { requireExplicit: true }))) {
								throw new AppStoreHttpError("not_entitled", `App ${validId} is not owned`);
							}
						} else {
							throw new AppStoreHttpError("not_entitled", `App ${validId} is not owned`);
						}
					} else {
						throw new AppStoreHttpError("not_entitled", `App ${validId} is not owned`);
					}
				}
			} else if (isStage1FreeBundledApp) {
				// Best-effort entitlement sync when logged in; never fail Stage-1 hosted launch
				// when api-dev omits charcard or marks ieumoffice coming_soon.
				if (this.getAuthKey().trim()) {
					try {
						const alreadyEntitled = await this.checkEntitlement(validId);
						if (!alreadyEntitled) {
							await this.purchaseApp(validId);
						}
					} catch {
						// Hosted Stage-1 bundle remains runnable from /hosted-apps/<slug>/index.html
					}
				}
			} else {
				const alreadyEntitled = await this.checkEntitlement(validId);
				if (!alreadyEntitled) {
					await this.purchaseApp(validId);
				}
			}
		}
		await notifyPaidBuiltInAppUnlocked(validId);
		const cfg = loadConfig() ?? WEB_APP_STORE_CONFIG_FALLBACK;
		const next = Array.from(
			new Set([...(this.configuredInstalledAppIds(cfg) ?? []), validId]),
		);
		const cleanedDeleted = Array.isArray(cfg.deletedApps)
			? cfg.deletedApps.filter((id) => id !== validId)
			: undefined;
		saveConfig({
			...cfg,
			installedWebApps: next,
			...(cleanedDeleted !== undefined ? { deletedApps: cleanedDeleted } : {}),
		});
		clearWebResetClearedApps();
	}

	async uninstallApp(appId: string): Promise<void> {
		const validId = this.assertAppId(appId);
		const cfg = loadConfig();
		const installed = this.stage1HostedCatalog
			? this.configuredInstalledAppIds(cfg)
			: cfg?.installedWebApps;
		if (Array.isArray(installed)) {
			const next = installed.filter(
				(id) =>
					(this.stage1HostedCatalog ? normalizeCanonicalWebAppId(id) : id) !== validId,
			);
			if (!this.stage1HostedCatalog || next.length !== installed.length) {
				saveConfig({
					...(cfg ?? WEB_APP_STORE_CONFIG_FALLBACK),
					installedWebApps: next,
				});
			}
		}
		await purgeExtBridgeDraftsForApp(validId).catch(() => {});
	}

	private configuredInstalledAppIds(
		cfg: Pick<AppConfig, "installedWebApps" | "deletedApps"> | null,
	): string[] | undefined {
		if (Array.isArray(cfg?.installedWebApps)) return cfg.installedWebApps;
		if (hasWebResetClearedApps()) return [];
		if (!this.stage1HostedCatalog) return undefined;

		// An unset list pins the default free apps that the user has not removed.
		const deleted = new Set(cfg?.deletedApps ?? []);
		return STAGE1_HOSTED_MINI_APPS.filter((spec) => spec.freeWithoutLogin)
			.map(({ appId }) => appId)
			.filter((id) => !deleted.has(id));
	}

	async listInstalledManifests(): Promise<InstalledAppManifest[]> {
		const installedAppIds = this.configuredInstalledAppIds(loadConfig());
		let candidateIds: string[];
		let grantedById = new Map<string, number | undefined>();

		if (installedAppIds !== undefined) {
			candidateIds = installedAppIds
				.map(normalizeCanonicalWebAppId)
				.filter(isValidStoreAppId);
		} else {
			const entitlements = await this.listEntitlements();
			const active = entitlements.filter((e) => e.entitled);
			candidateIds = active.map((e) => e.appId);
			grantedById = new Map(active.map((e) => [e.appId, e.grantedAtMs]));
		}

		if (this.stage1HostedCatalog) {
			candidateIds = candidateIds.filter(
				(id) => !STAGE1_EXCLUDED_WEB_APP_IDS.has(id),
			);
		}

		if (candidateIds.length === 0) return [];

		const catalog = await this.listCatalog();
		const byId = new Map(catalog.map((item) => [item.appId, item]));

		const checked = await Promise.all(
			candidateIds.map(async (appId) => {
				const product = byId.get(appId);
				if (!product) return null;
				if (isPaidStoreOnlyApp(appId)) {
					if (!hasAuthoritativePaidProduct(product)) return null;
					let grant: PaidArtifactGrant;
					try {
						this.requireAuthHeaders();
						grant = await this.fetchValidatedPaidArtifactGrant(appId, product);
					} catch {
						return null;
					}
					const {
						tools: _ignoredCatalogTools,
						host_permissions: _ignoredHostPerms,
						hostPermissions: _ignoredHostPermsCamel,
						optional_permissions: _ignoredOptPerms,
						optionalPermissions: _ignoredOptPermsCamel,
						skills: _ignoredSkills,
						...safeCatalogManifest
					} = product.manifest;
					return {
						...safeCatalogManifest,
						id: appId,
						version: grant.version,
						permissions: [...grant.permissions],
						tools: [],
						htmlEntry: undefined,
						paidArtifactOnly: true,
						keepAlive: false,
						// Paid ZIP artifact signature is verified only inside loadPaidAppArtifact().
						store_signature_verified: false,
						store_signature_issued_at_ms: grantedById.get(appId) ?? Date.now(),
					} satisfies InstalledAppManifest;
				}
				const entitled = grantedById.has(appId)
					? true
					: await this.checkEntitlement(appId).catch(() => false);
				if (!entitled) return null;
				if (STAGE1_HOSTED_BY_ID.get(appId)?.nativeBuiltIn) {
					await notifyPaidBuiltInAppUnlocked(appId);
					return null;
				}
				const candidateEntry =
					product.hostedEntryUrl ??
					this.resolveDefaultHostedEntryUrl(appId, product.version);
				const verifiedFrameSrc = this.resolveFrameSrc(candidateEntry);
				const extras = await this.loadHostedPackageExtras(
					verifiedFrameSrc,
					appId,
				);
				const iconSvg = product.manifest.iconSvg ? undefined : extras.iconSvg;
				return {
					...product.manifest,
					...(iconSvg ? { iconSvg } : {}),
					...(extras.tools?.length ? { tools: extras.tools } : {}),
					id: appId,
					version: product.version,
					htmlEntry: verifiedFrameSrc,
					store_signature_verified: true,
					store_signature_issued_at_ms: grantedById.get(appId) ?? Date.now(),
				} satisfies InstalledAppManifest;
			}),
		);

		const manifests: InstalledAppManifest[] = [];
		for (const item of checked) {
			if (item !== null) manifests.push(item);
		}
		return manifests;
	}

	async loadPaidAppArtifact(appId: string): Promise<LoadedPaidAppArtifact> {
		const validId = this.assertAppId(appId);
		if (!isPaidStoreOnlyApp(validId)) {
			throw new AppStoreHttpError(
				"invalid_app_id",
				`App ${validId} is not a paid store-only artifact`,
			);
		}
		this.requireAuthHeaders();
		const initialUserId = getWebAuthenticatedUserId();
		const assertSameAccount = () => {
			if (initialUserId !== undefined && getWebAuthenticatedUserId() !== initialUserId) {
				throw new AppStoreHttpError(
					"unauthorized",
					`Account changed while loading paid artifact for ${validId}`,
				);
			}
		};
		const product = await this.fetchAuthoritativeGatewayProduct(validId);
		if (!product) {
			throw new AppStoreHttpError(
				"not_entitled",
				`Paid app ${validId} has no valid authoritative store product`,
			);
		}
		assertSameAccount();
		const grant = await this.fetchValidatedPaidArtifactGrant(validId, product);
		assertSameAccount();
		const base = this.getGatewayUrl().replace(/\/+$/, "");
		const artRes = await this.fetchWith401Recovery(
			`${base}${grant.downloadPath}`,
			{ cache: "no-store", credentials: "omit" },
		);
		if (artRes.status === 401) {
			this.onUnauthorized();
			throw new AppStoreHttpError(
				"unauthorized",
				`Artifact fetch unauthorized for ${validId} (HTTP 401)`,
				401,
			);
		}
		if (artRes.status === 403 || artRes.status === 404) {
			throw new AppStoreHttpError(
				"not_entitled",
				`Artifact access denied for ${validId}`,
				artRes.status,
			);
		}
		if (!artRes.ok) {
			throw new AppStoreHttpError(
				"http_error",
				`Artifact fetch failed for ${validId} with HTTP ${artRes.status}`,
				artRes.status,
			);
		}
		assertSameAccount();
		const contentType = (artRes.headers.get("content-type") ?? "")
			.split(";")[0]
			.trim()
			.toLowerCase();
		if (contentType !== "application/zip") {
			throw new AppStoreHttpError(
				"artifact_verification_failed",
				`Paid artifact for ${validId} must be application/zip (got ${contentType || "missing"})`,
			);
		}
		const contentLength = artRes.headers.get("content-length");
		if (contentLength) {
			const parsedLength = Number(contentLength);
			if (
				!Number.isSafeInteger(parsedLength) ||
				parsedLength <= 0 ||
				parsedLength > PAID_ARTIFACT_MAX_BYTES ||
				parsedLength !== grant.size
			) {
				throw new AppStoreHttpError(
					"artifact_verification_failed",
					`Artifact Content-Length mismatch for ${validId}`,
				);
			}
		}
		const buffer = await artRes.arrayBuffer();
		assertSameAccount();
		let html: string;
		try {
			html = await verifyPaidArtifactBytes(new Uint8Array(buffer), grant, {
				signingPublicKey: this.getAppSigningPublicKey?.(),
			});
		} catch (err) {
			throw new AppStoreHttpError(
				"artifact_verification_failed",
				err instanceof Error ? err.message : String(err),
			);
		}
		assertSameAccount();
		return {
			appId: validId,
			version: grant.version,
			html,
			permissions: [...grant.permissions],
			tools: parseVerifiedPaidAppTools(grant.manifest.tools),
		};
	}

	async openStoreSurface(storeUrl: string): Promise<void> {
		if (typeof window !== "undefined" && typeof window.open === "function") {
			window.open(buildWebStoreUrl(storeUrl), "_blank", "noopener,noreferrer");
		}
	}

	private loadHostedPackageExtras(
		entryUrl: string,
		appId: string,
	): Promise<HostedPackageExtras> {
		const cacheKey = `${appId}\0${entryUrl}`;
		const cached = this.hostedPackageExtrasCache.get(cacheKey);
		if (cached) return cached;
		const pending = readHostedPackageExtras(
			this.fetchImpl,
			entryUrl,
			appId,
		).catch(() => ({}));
		this.hostedPackageExtrasCache.set(cacheKey, pending);
		return pending;
	}

	resolveFrameSrc(htmlEntry: string): string {
		let parsed: URL;
		try {
			parsed = new URL(htmlEntry);
		} catch {
			throw new AppStoreHttpError(
				"untrusted_origin",
				`Invalid web mini-app entry URL: ${htmlEntry}`,
			);
		}
		const shellOrigin = this.getShellOrigin();
		const isAllowedProtocol =
			parsed.protocol === "https:" ||
			(parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname));

		// Portal Stage-1 contract: `${shellOrigin}/hosted-apps/<appId>/index.html`
		// is allowed ONLY under `/hosted-apps/` and MUST be mounted with an opaque
		// iframe sandbox (no `allow-same-origin` — enforced in GenericInstalledApp).
		if (
			isAllowedProtocol &&
			shellOrigin &&
			parsed.origin === shellOrigin &&
			parsed.pathname.startsWith(this.hostedAppsPrefix()) &&
			!parsed.pathname.includes("..")
		) {
			return parsed.toString();
		}

		const expectedSandboxUrl = new URL(this.getSandboxOrigin());
		const expectedSandboxOrigin = expectedSandboxUrl.origin;
		const expectedPathPrefix = expectedSandboxUrl.pathname.replace(/\/+$/, "");
		const pathMatchesPrefix =
			!expectedPathPrefix ||
			expectedPathPrefix === "/" ||
			parsed.pathname.startsWith(`${expectedPathPrefix}/`);
		if (
			parsed.protocol !== "https:" ||
			parsed.origin !== expectedSandboxOrigin ||
			!pathMatchesPrefix ||
			(shellOrigin && parsed.origin === shellOrigin)
		) {
			throw new AppStoreHttpError(
				"untrusted_origin",
				`Untrusted web mini-app origin: ${parsed.origin} (expected isolated sandbox ${expectedSandboxOrigin} or ${shellOrigin ?? "<shell>"}/hosted-apps/*)`,
			);
		}
		return parsed.toString();
	}
}

let cachedAdapter: PlatformAppStoreAdapter | null = null;
let cachedAdapterMode: "desktop-tauri" | "web-http" | null = null;

export function createPlatformAppStoreAdapter(
	webDeps?: WebHttpAppStoreAdapterDeps,
): PlatformAppStoreAdapter {
	return isWebMode()
		? new WebHttpAppStoreAdapter({
				stage1HostedCatalog: true,
				getPortalBaseUrl: () => NAIA_WEB_BASE_URL,
				getLocale,
				...webDeps,
			})
		: new DesktopTauriAppStoreAdapter();
}

export function getPlatformAppStoreAdapter(): PlatformAppStoreAdapter {
	const desiredKind = isWebMode() ? "web-http" : "desktop-tauri";
	if (!cachedAdapter || cachedAdapterMode !== desiredKind) {
		cachedAdapter = createPlatformAppStoreAdapter();
		cachedAdapterMode = desiredKind;
	}
	return cachedAdapter;
}

export function setPlatformAppStoreAdapterForTests(
	adapter: PlatformAppStoreAdapter | null,
): void {
	cachedAdapter = adapter;
	cachedAdapterMode = adapter ? adapter.kind : null;
}
