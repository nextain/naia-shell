import { Logger } from "./logger";
import { NAIA_WEB_BASE_URL } from "./config";
import { naiaWebUrl } from "./naia-instance-urls";
import {
	UI_PREFERENCE_KEYS,
	getUiPreference,
	patchUiPreferences,
} from "./ui-preferences";

const ANNOUNCEMENTS_URL = naiaWebUrl("api/announcements", NAIA_WEB_BASE_URL);
const FETCH_TIMEOUT_MS = 8000;

export type AnnouncementType = "release" | "maintenance" | "info" | "warning";
export type AnnouncementPriority = "high" | "normal" | "low";

export interface Announcement {
	id: string;
	date: string;
	type: AnnouncementType;
	priority: AnnouncementPriority;
	title: Record<string, string>;
	body: Record<string, string>;
	url?: string;
}

interface AnnouncementsFile {
	version: number;
	announcements: Announcement[];
}

function getReadIds(): Set<string> {
	const stored = getUiPreference<unknown>(
		UI_PREFERENCE_KEYS.readAnnouncementIds,
		[],
	);
	return new Set(
		Array.isArray(stored)
			? stored.filter((id): id is string => typeof id === "string")
			: [],
	);
}

export function markAnnouncementRead(id: string): void {
	const ids = getReadIds();
	ids.add(id);
	void patchUiPreferences({
		[UI_PREFERENCE_KEYS.readAnnouncementIds]: [...ids],
	}).catch((err: unknown) => {
		Logger.warn("announcements", "Failed to persist read id", {
			error: String(err),
		});
	});
}

export function getLocalizedText(
	map: Record<string, string>,
	lang: string,
): string {
	if (map[lang]) return map[lang];
	// fallback: base language (e.g. "zh-TW" → "zh")
	const base = lang.split("-")[0];
	if (map[base]) return map[base];
	return map["en"] ?? Object.values(map)[0] ?? "";
}

const PRIORITY_ORDER: Record<string, number> = { high: 0, normal: 1, low: 2 };

function isValidAnnouncement(a: unknown): a is Announcement {
	if (!a || typeof a !== "object") return false;
	const obj = a as Record<string, unknown>;
	return (
		typeof obj.id === "string" &&
		obj.id.length > 0 &&
		typeof obj.date === "string" &&
		obj.date.length > 0 &&
		typeof obj.title === "object" &&
		obj.title !== null &&
		!Array.isArray(obj.title) &&
		typeof obj.body === "object" &&
		obj.body !== null &&
		!Array.isArray(obj.body) &&
		(obj.url === undefined || (typeof obj.url === "string" && /^https?:\/\//.test(obj.url)))
	);
}

function isBareLoopbackHost(hostname?: string | null): boolean {
	const normalized = (hostname ?? "").trim().toLowerCase();
	return (
		normalized === "127.0.0.1" ||
		normalized === "::1" ||
		normalized === "[::1]"
	);
}

/**
 * Fetch unread announcements from the Naia API.
 * Returns [] on network error — never throws.
 */
export async function fetchUnreadAnnouncements(): Promise<Announcement[]> {
	if (
		typeof window !== "undefined" &&
		isBareLoopbackHost(window.location?.hostname)
	) {
		return [];
	}
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

	try {
		const res = await fetch(ANNOUNCEMENTS_URL, {
			signal: controller.signal,
			cache: "no-cache",
		});

		if (!res.ok) {
			Logger.warn("announcements", "Fetch failed", { status: res.status });
			return [];
		}

		const data: AnnouncementsFile = await res.json();
		if (!Array.isArray(data.announcements)) return [];

		const readIds = getReadIds();
		return data.announcements
			.filter(isValidAnnouncement)
			.filter((a) => !readIds.has(a.id))
			.sort((a, b) => {
				// high priority first, then by date desc
				const pa = PRIORITY_ORDER[a.priority] ?? 1;
				const pb = PRIORITY_ORDER[b.priority] ?? 1;
				const pd = pa - pb;
				if (pd !== 0) return pd;
				return b.date.localeCompare(a.date);
			});
	} catch (err) {
		if ((err as Error).name !== "AbortError") {
			Logger.info("announcements", "Fetch skipped", { error: String(err) });
		}
		return [];
	} finally {
		clearTimeout(timer);
	}
}
