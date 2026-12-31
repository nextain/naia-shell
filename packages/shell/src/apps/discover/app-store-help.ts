import {
	type AppStoreCategory,
	resolveStoreCategory,
	resolveStoreTrailerUrl,
	sanitizeStoreAssetImageUrl,
	sanitizeStoreManualUrl,
} from "./catalog";

export interface AppStoreHelpData {
	appId: string;
	category?: AppStoreCategory;
	naiaDoes?: string;
	description?: string;
	tags: string[];
	features: string[];
	usageSteps: string[];
	tips: string[];
	manualUrl?: string;
	screenshots: string[];
	trailerUrl?: string;
}

const HELP_CACHE_MAX = 40;
const HELP_TIMEOUT_MS = 8000;
const DEFINITIVE_NEGATIVE_STATUSES = new Set([400, 404, 410, 422]);
const helpCache = new Map<string, AppStoreHelpData | null>();

export function clearAppStoreHelpCacheForTests(): void {
	helpCache.clear();
}

function setCached(key: string, value: AppStoreHelpData | null): void {
	if (helpCache.has(key)) {
		helpCache.delete(key);
	} else if (helpCache.size >= HELP_CACHE_MAX) {
		const oldest = helpCache.keys().next().value;
		if (oldest !== undefined) helpCache.delete(oldest);
	}
	helpCache.set(key, value);
}

function cleanString(value: unknown, maxLen: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function cleanStringList(
	value: unknown,
	maxItems: number,
	maxLen: number,
	dedupe = false,
): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	const seen = dedupe ? new Set<string>() : null;
	for (const entry of value) {
		const s = cleanString(entry, maxLen);
		if (!s) continue;
		if (seen) {
			const lower = s.toLowerCase();
			if (seen.has(lower)) continue;
			seen.add(lower);
		}
		out.push(s);
		if (out.length >= maxItems) break;
	}
	return out;
}

export async function fetchAppStoreHelp(
	appId: string,
	locale: string,
	signal?: AbortSignal,
): Promise<AppStoreHelpData | null> {
	if (!appId) return null;
	const cacheKey = `${appId}:${locale}`;
	if (helpCache.has(cacheKey)) {
		return helpCache.get(cacheKey) ?? null;
	}
	if (signal?.aborted) return null;

	const controller = new AbortController();
	const onCallerAbort = () => controller.abort();
	signal?.addEventListener("abort", onCallerAbort, { once: true });
	const timer = setTimeout(() => controller.abort(), HELP_TIMEOUT_MS);

	try {
		const res = await fetch(
			`/api/apps/${encodeURIComponent(appId)}/help?lang=${encodeURIComponent(locale)}`,
			{
				credentials: "omit",
				redirect: "error",
				signal: controller.signal,
			},
		);
		if (!res.ok) {
			if (
				!signal?.aborted &&
				!controller.signal.aborted &&
				DEFINITIVE_NEGATIVE_STATUSES.has(res.status)
			) {
				setCached(cacheKey, null);
			}
			return null;
		}
		const raw: unknown = await res.json();
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
			setCached(cacheKey, null);
			return null;
		}
		const rec = raw as Record<string, unknown>;
		if (rec.appId !== appId) {
			setCached(cacheKey, null);
			return null;
		}
		const screenshots = Array.isArray(rec.screenshots)
			? [
					...new Set(
						rec.screenshots
							.map((entry) => sanitizeStoreAssetImageUrl(entry, appId))
							.filter((u): u is string => Boolean(u)),
					),
				].slice(0, 12)
			: [];
		const data: AppStoreHelpData = {
			appId,
			category: resolveStoreCategory(rec.category, appId),
			naiaDoes: cleanString(rec.naiaDoes, 600),
			description: cleanString(rec.description, 2300),
			tags: cleanStringList(rec.tags, 12, 64, true),
			features: cleanStringList(rec.features, 12, 300),
			usageSteps: cleanStringList(rec.usageSteps, 10, 400),
			tips: cleanStringList(rec.tips, 10, 400),
			manualUrl: sanitizeStoreManualUrl(rec.manualUrl),
			screenshots,
			trailerUrl: resolveStoreTrailerUrl(rec, appId, locale),
		};
		setCached(cacheKey, data);
		return data;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onCallerAbort);
	}
}
