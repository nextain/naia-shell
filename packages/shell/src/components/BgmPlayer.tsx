import { ActionArt } from "./ActionArt";
import { ShellIcon } from "./ShellIcon";
import { GenreGlyph } from "../apps/music/GenreGlyph";
import { appRegistry } from "../lib/app-registry";
import { useMusicHost } from "../apps/music/music-host";
import { MusicShuffleIcon, MusicRepeatIcon, MusicSearchIcon, MusicPlayIcon, MusicStopIcon, MusicPrevIcon, MusicNextIcon, MusicHeartIcon, MusicNoteIcon, MusicPlusIcon, MusicCloseIcon, MusicBackIcon, MusicTrashIcon } from "./MusicIcons";
import { listen } from "@tauri-apps/api/event";
import {
	createYoutubeIframeBridgeHandshake,
	decideIframeMessageSource,
	diagnoseBgmObservationFailure,
	emptyBgmObservationCounters,
	extractMessageVideoId,
	extractYoutubeIframeVideoId,
	YOUTUBE_WIDGET_LISTENING_MESSAGE,
} from "../lib/bgm-observation-diagnosis";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listNaiaAssets, toLocalBlobUrl } from "../lib/adk-store";
import {
	importWebBgmMusic,
	isWebBgmImportSupported,
	removeWebBgmMusic,
	WebBgmImportError,
} from "../lib/web-runtime/web-bgm-music";
import {
	isDesktopWebCore,
	isMobileWebRuntime,
	isWebMode,
	usesWebAgentCore,
} from "../lib/web-runtime/web-assets";
import { subscribeWebEvent } from "../lib/web-runtime/local-bridge-lifecycle";
import { subscribeLocalBridgeWebFs } from "../lib/web-runtime/web-fs";
import { computeBgmVoiceAction } from "../lib/voice-bgm-coordinator";
import {
	attachMediaElementToSharedContext,
	isBroadcastActive,
	useBroadcastBridge,
} from "../lib/broadcast-audio-bridge";
import { t } from "../lib/i18n";
import { emitAiInterferenceEvent } from "../lib/ai-interference";
import {
	controlSpeechActivity,
	getCurrentSpeechActivityId,
} from "../lib/chat-service";
import { loadConfig, saveConfig } from "../lib/config";
import {
	addTrackToPlaylist,
	createPlaylist,
	loadBgmLibrary,
	movePlaylistTrack,
	nextPlaylistIndex,
	removeTrackFromPlaylist,
	toggleBgmLike,
	trackIdentity,
	type BgmLibraryState,
	type BgmLibraryTrack,
} from "../lib/bgm-library";
import {
	bgmLibraryCache,
	loadBgmLibraryFromSandbox,
	persistBgmLibrary,
} from "../lib/bgm-library-store";
import {
	bgmPlayback,
	toBgmObservedContext,
	type BgmPlaybackSnapshot,
	type BgmPlaybackStatus,
} from "../lib/bgm-playback";
import { recordRadioDjLabEvent } from "../lib/radio-dj-lab-observer";
import {
	advanceBgmFallbackPlaybackId,
	cancelRadioDjRecovery,
	clearBgmFallbackCandidates,
	continueRadioDjRecoveryAfterQueueAdvance,
	getBgmRecentTracks,
	popNextBgmFallbackCandidate,
	recordBgmPlayedTrack,
	recoverRadioDjPlayback,
	registerBgmFallbackCandidates,
	searchWebYoutubeCatalog,
	WEB_YOUTUBE_CATALOG,
} from "../lib/bgm-skill";
import {
	pickYoutubeStartTrack,
	webCatalogStartTrack,
	youtubeNeverStarted,
} from "../lib/bgm-embed";
import { Logger } from "../lib/logger";
import { UI_FONT_SCALE_EVENT } from "../lib/ui-font-scale";
import type { NaiaContextBridge } from "../lib/app-registry";
import {
	UI_PREFERENCE_KEYS,
	patchUiPreferences,
	useEffectiveLayoutOrientation,
	useUiPreference,
} from "../lib/ui-preferences";
import { useAvatarStore } from "../stores/avatar";
import { useAppStore } from "../stores/app";

// ── YouTube server ────────────────────────────────────────────────────────────

import { bgmSidecarBaseUrl, ensureBgmSidecar } from "../lib/bgm-sidecar-url";

interface YtVideo {
	id: string;
	title: string;
	thumbnail: string;
	duration: string;
	channel: string;
}

const WEB_YT_SEARCH_TIMEOUT_MS = 8000;

async function ytSearch(query: string): Promise<YtVideo[]> {
	if (usesWebAgentCore()) {
		const controller =
			typeof AbortController === "function" ? new AbortController() : undefined;
		const timer = controller
			? setTimeout(() => controller.abort(), WEB_YT_SEARCH_TIMEOUT_MS)
			: undefined;
		try {
			const searchBase = isDesktopWebCore()
				? `${(import.meta.env.VITE_NAIA_WEB_BASE_URL || "https://www.naia.land").replace(/\/+$/, "")}/api/yt/search`
				: "/api/yt/search";
			const res = await fetch(
				`${searchBase}?q=${encodeURIComponent(query)}&max=12`,
				controller ? { signal: controller.signal } : undefined,
			);
			if (res.ok) {
				const data = (await res.json().catch(() => null)) as {
					results?: YtVideo[];
				} | null;
				if (Array.isArray(data?.results) && data.results.length > 0) {
					return data.results.map((item) => ({
						id: item.id,
						title: item.title,
						thumbnail:
							item.thumbnail ??
							`https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
						duration: String(item.duration ?? ""),
						channel: item.channel ?? "",
					}));
				}
			}
		} catch {
			// Fall back to curated offline catalog on network error or timeout.
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
		return searchWebYoutubeCatalog(query).map((item) => ({
			id: item.id,
			title: item.title,
			thumbnail:
				item.thumbnail ?? `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
			duration: String(item.duration ?? ""),
			channel: item.channel ?? "",
		}));
	}
	const base = (await ensureBgmSidecar()) || bgmSidecarBaseUrl();
	const res = await fetch(
		`${base}/yt/search?q=${encodeURIComponent(query)}&max=12`,
	);
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `HTTP ${res.status}`);
	}
	const data = (await res.json()) as { results?: YtVideo[] };
	return data.results ?? [];
}

// ── Curated categories ────────────────────────────────────────────────────────

const CATEGORIES = [
	{
		id: "lofi",
		labelKey: "bgm.cat.lofi",
		query: "lofi hip hop beats to study relax",
	},
	{
		id: "kpop",
		labelKey: "bgm.cat.kpop",
		query: "kpop hits popular songs playlist",
	},
	{
		id: "jpop",
		labelKey: "bgm.cat.jpop",
		query: "jpop hits popular songs playlist",
	},
	{
		id: "rain",
		labelKey: "bgm.cat.rain",
		query: "rain sounds sleep study white noise 1 hour",
	},
	{
		id: "ghibli",
		labelKey: "bgm.cat.ghibli",
		query: "studio ghibli piano collection bgm",
	},
	{
		id: "jazz",
		labelKey: "bgm.cat.jazz",
		query: "jazz cafe background music lounge",
	},
	{
		id: "classical",
		labelKey: "bgm.cat.classical",
		query: "classical music background study concentration",
	},
	{
		id: "nature",
		labelKey: "bgm.cat.nature",
		query: "nature sounds forest birds water relaxing",
	},
	{
		id: "ambient",
		labelKey: "bgm.cat.ambient",
		query: "ambient atmospheric background music drone",
	},
	{
		id: "synthwave",
		labelKey: "bgm.cat.synthwave",
		query: "synthwave retrowave 80s neon background",
	},
	{
		id: "bossa",
		labelKey: "bgm.cat.bossa",
		query: "bossa nova jazz cafe morning music",
	},
	{
		id: "piano",
		labelKey: "bgm.cat.piano",
		query: "solo piano relaxing music sleep background",
	},
	{
		id: "meditation",
		labelKey: "bgm.cat.meditation",
		query: "meditation healing music binaural beats deep",
	},
	{
		id: "celtic",
		labelKey: "bgm.cat.celtic",
		query: "celtic fantasy ambient rpg isekai music",
	},
	{
		id: "darkacademia",
		labelKey: "bgm.cat.darkacademia",
		query: "dark academia background music study aesthetic",
	},
	{
		id: "kdrama",
		labelKey: "bgm.cat.kdrama",
		query: "korean drama ost background music piano",
	},
	{
		id: "new-age",
		labelKey: "bgm.cat.newage",
		query: "new age relaxing music 1 hour",
	},
	{
		id: "citypop",
		labelKey: "bgm.cat.citypop",
		query: "japanese city pop bgm 1 hour aesthetic",
	},
] as const;

// ── Favorites ─────────────────────────────────────────────────────────────────

// Legacy webview-profile storage. Favorites are USER DATA: the workspace SoT
// (naia-settings config, #476) is authoritative; this key is only read once
// for migration and then cleared.
const FAV_KEY = "yt-bgm-favorites";

function readLegacyLocalFavs(): YtVideo[] {
	try {
		const parsed = JSON.parse(
			localStorage.getItem(FAV_KEY) ?? "[]",
		) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(item): item is YtVideo =>
				item !== null &&
				typeof item === "object" &&
				typeof (item as YtVideo).id === "string" &&
				typeof (item as YtVideo).title === "string",
		);
	} catch {
		return [];
	}
}

function loadFavs(): YtVideo[] {
	const stored = loadConfig()?.bgmYoutubeFavorites;
	if (Array.isArray(stored)) {
		return stored.map((f) => ({
			id: f.id,
			title: f.title,
			thumbnail: f.thumbnail ?? "",
			duration: f.duration ?? "",
			channel: f.channel ?? "",
		}));
	}
	// Not yet migrated — fall back to the legacy webview copy.
	return readLegacyLocalFavs();
}

// ── App height ──────────────────────────────────────────────────────────────

interface Props {
	naia?: NaiaContextBridge;
}

type Source = "local" | "youtube";
type AppTab = "youtube" | "local" | "playlists";
type YtView = "categories" | "search" | "likes" | "playlists";

function ytVideoToLibraryTrack(video: YtVideo): BgmLibraryTrack {
	return {
		id: `youtube:${video.id}`,
		source: "youtube",
		youtubeId: video.id,
		title: video.title,
		thumbnail: video.thumbnail,
		channel: video.channel,
	};
}

function libraryTrackToYtVideo(track: BgmLibraryTrack): YtVideo | null {
	if (track.source !== "youtube" || !track.youtubeId) return null;
	return {
		id: track.youtubeId,
		title: track.title,
		thumbnail: track.thumbnail ?? "",
		duration: track.durationSeconds ? String(track.durationSeconds) : "",
		channel: track.channel ?? "",
	};
}

function localLibraryTrack(path: string, title: string): BgmLibraryTrack {
	return {
		id: `local:${path}`,
		source: "local",
		path,
		title,
	};
}

const YT_APP_H_KEY = "yt-app-height";
// YouTube IFrame 치명 onError: 프레임 확정 전이라도 현 세대 것이면 곧장 넘긴다.
const FATAL_YOUTUBE_ERROR_CODES = new Set(["2", "5", "100", "101", "150"]);
const YT_APP_H_DEFAULT = 360;
/** R36: 웹판 "재생 중" 카드가 새 곡 시작 뒤 떠 있는 시간. */
export const WEB_NOW_PLAYING_CARD_MS = 4_000;
const YT_APP_H_MIN = 200;
const DRAWER_HANDLE_DRAG_THRESHOLD_PX = 12;

function maybeAttachLocalAudioToBroadcastContext(audio: HTMLAudioElement | null) {
	if (!audio || isWebMode()) return;
	attachMediaElementToSharedContext(audio);
}
const YT_APP_H_MAX = 700;
// Marquee kicks in when track label exceeds this character count
const MARQUEE_THRESHOLD = 22;
const PLAYBACK_TIMEOUT_MS = 12_000;

/** Native E2E uses a same-origin fixture; normal Shell runs always use YouTube. */
function youtubeEmbedUrl(
	videoId: string,
	playbackId?: string,
	captions = false,
): string {
	const fixture = import.meta.env.VITE_NAIA_E2E_BGM_IFRAME_URL?.trim();
	if (fixture) {
		const url = new URL(fixture, window.location.origin);
		url.searchParams.set("videoId", videoId);
		if (playbackId) url.searchParams.set("naiaPlayback", playbackId);
		return url.toString();
	}
	return (
		`https://www.youtube-nocookie.com/embed/${videoId}` +
		`?autoplay=1&playsinline=1&enablejsapi=1` +
		// Captions must be requested at load: a later loadModule("captions") is
		// ignored until the player has started, so the toggle alone showed none.
		`&cc_load_policy=${captions ? 1 : 0}` +
		`&origin=${encodeURIComponent(window.location.origin)}` +
		(playbackId ? `&naiaPlayback=${encodeURIComponent(playbackId)}` : "")
	);
}

function loadAppHeight(): number {
	const v = parseInt(localStorage.getItem(YT_APP_H_KEY) ?? "", 10);
	return Number.isFinite(v)
		? Math.max(YT_APP_H_MIN, Math.min(YT_APP_H_MAX, v))
		: YT_APP_H_DEFAULT;
}

export function BgmPlayer({ naia }: Props) {
	const captionsEnabled =
		useUiPreference<boolean>(UI_PREFERENCE_KEYS.youtubeCaptions, false) ===
		true;
	const captionsRef = useRef(captionsEnabled);
	captionsRef.current = captionsEnabled;
	function applyCaptions(enabled: boolean) {
		const iframe = document.querySelector(
			".app-bg-iframe",
		) as HTMLIFrameElement | null;
		if (!iframe?.contentWindow) return;
		try {
			const origin = new URL(iframe.src, window.location.href).origin;
			iframe.contentWindow.postMessage(
				JSON.stringify({
					event: "command",
					func: enabled ? "loadModule" : "unloadModule",
					args: ["captions"],
				}),
				origin,
			);
		} catch {
			Logger.warn("BgmPlayer", "Unable to apply captions to iframe");
		}
	}
	const audioRef = useRef<HTMLAudioElement>(null);
	const playerRef = useRef<HTMLDivElement>(null);
	const [appPos, setAppPos] = useState<{
		top: number;
		left: number;
	} | null>(null);
	const persistedYtAppHeight = useUiPreference<number>(
		UI_PREFERENCE_KEYS.youtubeAppHeight,
		loadAppHeight(),
	);
	const [ytAppHeight, setYtAppHeight] = useState(() =>
		Math.max(YT_APP_H_MIN, Math.min(YT_APP_H_MAX, persistedYtAppHeight)),
	);
	useEffect(() => {
		setYtAppHeight(
			Math.max(YT_APP_H_MIN, Math.min(YT_APP_H_MAX, persistedYtAppHeight)),
		);
	}, [persistedYtAppHeight]);
	const handleDragRef = useRef<{
		startY: number;
		startH: number;
		moved: boolean;
	} | null>(null);
	const dragHeightRef = useRef(ytAppHeight);

	// ── Local BGM ─────────────────────────────────────────────────────────────
	const bgmTrackUrl = useAvatarStore((s) => s.bgmTrackUrl);
	const setBgmTrackUrl = useAvatarStore((s) => s.setBgmTrackUrl);
	const bgmVideoUrl = useAvatarStore((s) => s.bgmVideoUrl);
	const setBgmVideoUrl = useAvatarStore((s) => s.setBgmVideoUrl);
	const setBackgroundVideoUrl = useAvatarStore((s) => s.setBackgroundVideoUrl);
	const setBackgroundMediaType = useAvatarStore(
		(s) => s.setBackgroundMediaType,
	);
	const [localTracks, setLocalTracks] = useState<string[]>([]);
	const [localPaths, setLocalPaths] = useState<string[]>([]);
	const [localNames, setLocalNames] = useState<string[]>([]);
	const localPathsRef = useRef<string[]>([]);
	const localTracksRef = useRef<string[]>([]);
	const localNamesRef = useRef<string[]>([]);
	const [localIndex, setLocalIndex] = useState(0);
	const playNextRef = useRef<() => boolean>(() => false);
	const playPrevRef = useRef<() => void>(() => {});
	const playLibraryTrackRef = useRef<
		(track: BgmLibraryTrack, index: number, playlistId: string) => void
	>(() => {});

	// R10: 웹판 로컬 탭은 브라우저 저장소에 올린 파일을 보여 준다. 올리거나
	// 지우면 이 값을 올려 목록을 다시 읽는다.
	const [localReload, setLocalReload] = useState(0);
	useEffect(
		() =>
			// FS 전환(브릿지 연결·해제)에도 같은 저장소 목록을 다시 읽는다.
			subscribeLocalBridgeWebFs(() => setLocalReload((n) => n + 1)),
		[],
	);
	const [localImportBusy, setLocalImportBusy] = useState(false);
	const [localImportMessage, setLocalImportMessage] = useState<{
		text: string;
		error: boolean;
	} | null>(null);
	const localFileInputRef = useRef<HTMLInputElement | null>(null);
	const webLocalImport = usesWebAgentCore() && isWebBgmImportSupported();

	useEffect(() => {
		void localReload;
		listNaiaAssets("bgm-musics").then(async (paths) => {
			const urls = await Promise.all(paths.map(toLocalBlobUrl));
			const names = paths.map(
				(p) =>
					p
						.split(/[\\/]/)
						.pop()
						?.replace(/\.[^.]+$/, "") ?? p,
			);
			localPathsRef.current = paths;
			localTracksRef.current = urls;
			localNamesRef.current = names;
			setLocalPaths(paths);
			setLocalTracks(urls);
			setLocalNames(names);
			// 상점에서 바로 읽어 재생 곡이 바뀔 때마다 목록(blob URL)을 다시 만들지 않는다.
			const current = useAvatarStore.getState().bgmTrackUrl;
			if (urls.length > 0 && (!current || current.startsWith("blob:"))) {
				if (!current || !urls.includes(current)) setBgmTrackUrl(urls[0]);
			}
		});
	}, [localReload, setBgmTrackUrl]);

	const importLocalFiles = async (files: FileList | null) => {
		const picked = files ? Array.from(files) : [];
		if (picked.length === 0) return;
		setLocalImportBusy(true);
		setLocalImportMessage(null);
		let added = 0;
		let failure: WebBgmImportError["code"] | null = null;
		for (const file of picked) {
			try {
				await importWebBgmMusic(file);
				added += 1;
			} catch (error) {
				failure = error instanceof WebBgmImportError ? error.code : "write_failed";
				Logger.warn("BgmPlayer", "web bgm import failed", { name: file.name, code: failure });
			}
		}
		setLocalImportBusy(false);
		if (added > 0) setLocalReload((n) => n + 1);
		if (failure) {
			const key =
				failure === "not_audio"
					? "bgm.webUploadNotAudio"
					: failure === "too_large"
						? "bgm.webUploadTooLarge"
						: failure === "quota"
							? "bgm.webUploadQuota"
							: "bgm.webUploadFailed";
			setLocalImportMessage({ text: t(key), error: true });
		} else {
			setLocalImportMessage({
				text: t("bgm.webUploadDone").replace("{count}", String(added)),
				error: false,
			});
		}
	};

	const removeLocalFile = async (path: string) => {
		try {
			await removeWebBgmMusic(path);
		} catch (error) {
			Logger.warn("BgmPlayer", "web bgm remove failed", { error: String(error) });
			setLocalImportMessage({ text: t("bgm.webUploadFailed"), error: true });
		}
		setLocalReload((n) => n + 1);
	};

	// ── Playback state (restored from persisted config) ───────────────────────
	const [source, setSource] = useState<Source>(
		() => (loadConfig()?.bgmSource as Source | undefined) ?? "youtube",
	);
	const [playing, setPlaying] = useState(false); // never auto-play on restore
	const setBgmPlaying = useAvatarStore((s) => s.setBgmPlaying);
	const isAvatarSpeaking = useAvatarStore((s) => s.isSpeaking);
	const wasAvatarSpeakingRef = useRef(isAvatarSpeaking);
	const pausedForVoiceRef = useRef(false);
	const duckedForVoiceRef = useRef(false);
	useEffect(() => {
		setBgmPlaying(playing ? source : "");
		return () => setBgmPlaying("");
	}, [playing, source, setBgmPlaying]);
	const [volume, setVolume] = useState(() => loadConfig()?.bgmVolume ?? 0.3);
	const [showYoutubeBackground, setShowYoutubeBackground] = useState(
		() => loadConfig()?.bgmYoutubeBackgroundVideo ?? true,
	);
	// FR-BGM-VIDEO.2 (#476 검은 화면): the YouTube iframe may never render a
	// picture in the packaged WebView2 (embed refusal, CSP, load failure) while
	// the user's background has already been swapped out underneath it. The
	// iframe is therefore only allowed to COVER the fallback background after
	// this playback has been genuinely observed playing (onStateChange playing
	// or real infoDelivery progress). Until then — and again on error/timeout/
	// ended — the previous background stays visible through the transparent
	// iframe instead of a black screen.
	const [videoLive, setVideoLive] = useState(false);
	const [playbackSnapshot, setPlaybackSnapshot] =
		useState<BgmPlaybackSnapshot | null>(() => bgmPlayback.current());
	const [queueVersion, setQueueVersion] = useState(0);
	const playbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const manuallyStoppedPlaybackRef = useRef<string | null>(null);
	const lastEndedPlaybackIdRef = useRef<string | null>(null);
	const keyboardSeekTargetRef = useRef<{ time: number; expiresAt: number } | null>(null);
	const lastErroredPlaybackIdRef = useRef<string | null>(null);
	const failedVideoIdsRef = useRef<Set<string>>(new Set());
	const observedIframeStateRef = useRef<{
		playbackId: string | null;
		confirmedVideoId: string | null;
		hasPlayed: boolean;
		lastMessageVideoId: string | null;
		lastMismatchedVideoId: string | null;
		lastCurrentTime: number | null;
		lastDuration: number | null;
		requerySentForPending: boolean;
	}>({
		playbackId: null,
		confirmedVideoId: null,
		hasPlayed: false,
		lastMessageVideoId: null,
		lastMismatchedVideoId: null,
		lastCurrentTime: null,
		lastDuration: null,
		requerySentForPending: false,
	});
	const lastConfirmedPlayingTrackRef = useRef<{
		videoId: string;
		title: string;
	} | null>(null);
	const pendingNullTerminalRef = useRef<{
		playbackId: string;
		eventPlaybackId?: string;
		kind: "error";
		reason?: string;
	} | null>(null);
	const lastProgressObservationRef = useRef<{
		playbackId?: string;
		observedAt: number;
	}>({ observedAt: 0 });
	const youtubeHandshakeRef = useRef(
		createYoutubeIframeBridgeHandshake((payload) => {
			const iframe = document.querySelector(
				".app-bg-iframe",
			) as HTMLIFrameElement | null;
			if (typeof iframe?.contentWindow?.postMessage !== "function") return false;
			iframe.contentWindow.postMessage(payload, "*");
			return true;
		}),
	);

	function notifyRadioDjBgmEvent(payload: Record<string, unknown>): void {
		const cfg = loadConfig();
		if (
			cfg?.proactiveSpeechProfile !== "personal_radio_dj" ||
			cfg.proactiveSpeechPermitted !== true
		) {
			return;
		}
		const activityId = getCurrentSpeechActivityId();
		const fullPayload = {
			...(activityId ? { activityId } : {}),
			...payload,
		};
		void controlSpeechActivity(
			`bgm_event:${JSON.stringify(fullPayload)}`,
			activityId,
		);
	}

	// ── Unified app state ───────────────────────────────────────────────────
	// appExpanded: the single app is open or closed
	// appTab: which tab is currently shown in the app (independent of what's playing)
	const [floatingOpen, setFloatingOpen] = useState(false);
	const standalone = isWebMode() && Boolean(appRegistry.get("music"));
	const musicHost = useMusicHost();
	const musicActive = useAppStore((state) => state.activeApp === "music");
	const appExpanded = standalone ? musicActive : floatingOpen;
	function setAppExpanded(next: boolean | ((open: boolean) => boolean)) {
		if (!standalone) return setFloatingOpen(next);
		const store = useAppStore.getState();
		const open = store.activeApp === "music";
		if (typeof next === "function" ? next(open) : next) store.setActiveApp("music");
		else if (open) store.setActiveApp(null);
	}
	useEffect(() => {
		const handleBgmToggle = () => setAppExpanded(standalone ? true : (v) => !v);
		window.addEventListener("naia:bgm-toggle", handleBgmToggle);
		return () => {
			window.removeEventListener("naia:bgm-toggle", handleBgmToggle);
		};
	}, []);
	const [appTab, setAppTab] = useState<AppTab>("youtube");
	const layoutOrientation = useEffectiveLayoutOrientation();
	const [mobileAttr, setMobileAttr] = useState(
		() =>
			typeof document !== "undefined" &&
			document.documentElement.dataset.naiaMobile === "true",
	);
	const [viewportHeight, setViewportHeight] = useState(() =>
		typeof window !== "undefined" ? window.innerHeight : 844,
	);
	useEffect(() => {
		const syncMobileAttr = () => {
			setMobileAttr(document.documentElement.dataset.naiaMobile === "true");
			setViewportHeight(window.innerHeight);
		};
		syncMobileAttr();
		window.addEventListener("resize", syncMobileAttr);
		window.addEventListener("orientationchange", syncMobileAttr);
		return () => {
			window.removeEventListener("resize", syncMobileAttr);
			window.removeEventListener("orientationchange", syncMobileAttr);
		};
	}, []);
	const isMobileOrPortrait = mobileAttr || layoutOrientation === "portrait";
	const isMobileOrPortraitRef = useRef(isMobileOrPortrait);
	isMobileOrPortraitRef.current = isMobileOrPortrait;
	const mobileYtSlotRef = useRef<HTMLDivElement | null>(null);
	const mobileYtDockMode: "panel" | "mini" | null =
		isMobileOrPortrait && Boolean(bgmVideoUrl)
			? appExpanded && appTab === "youtube"
				? "panel"
				: "mini"
			: null;
	const mobilePanelMinHeight = Math.min(460, Math.max(260, viewportHeight - 100));
	const effectiveYtAppHeight =
		mobileYtDockMode === "panel"
			? Math.max(ytAppHeight, mobilePanelMinHeight)
			: ytAppHeight;

	const broadcastBridge = useBroadcastBridge();
	const broadcasting = isBroadcastActive(broadcastBridge.state);
	const broadcastingRef = useRef(broadcasting);
	broadcastingRef.current = broadcasting;
	const [broadcastNotice, setBroadcastNotice] = useState<string | null>(null);
	// R31 — web only: YouTube refused or never started the requested song.
	const [youtubeNotice, setYoutubeNotice] = useState<string | null>(null);
	const webStartCheckRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		if (!appExpanded) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopImmediatePropagation();
				setAppExpanded(false);
			}
		};
		window.addEventListener("keydown", onKeyDown, { capture: true });
		return () => {
			window.removeEventListener("keydown", onKeyDown, { capture: true });
		};
	}, [appExpanded]);

	useLayoutEffect(() => {
		const root = document.documentElement;
		const clearVars = () => {
			root.style.removeProperty("--bgm-mobile-yt-top");
			root.style.removeProperty("--bgm-mobile-yt-left");
			root.style.removeProperty("--bgm-mobile-yt-width");
			root.style.removeProperty("--bgm-mobile-yt-height");
		};
		if (!mobileYtDockMode) {
			delete root.dataset.bgmMobileYtDocked;
			clearVars();
			return;
		}
		root.dataset.bgmMobileYtDocked = mobileYtDockMode;
		if (mobileYtDockMode !== "panel") {
			clearVars();
			return () => {
				delete root.dataset.bgmMobileYtDocked;
				clearVars();
			};
		}
		const syncSlotRect = () => {
			const slot = mobileYtSlotRef.current;
			if (!slot) return;
			const rect = slot.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			root.style.setProperty("--bgm-mobile-yt-top", `${Math.round(rect.top)}px`);
			root.style.setProperty("--bgm-mobile-yt-left", `${Math.round(rect.left)}px`);
			root.style.setProperty("--bgm-mobile-yt-width", `${Math.round(rect.width)}px`);
			root.style.setProperty("--bgm-mobile-yt-height", `${Math.round(rect.height)}px`);
		};
		syncSlotRect();
		const rafId = window.requestAnimationFrame(syncSlotRect);
		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined" && mobileYtSlotRef.current) {
			ro = new ResizeObserver(syncSlotRect);
			ro.observe(mobileYtSlotRef.current);
		}
		window.addEventListener("resize", syncSlotRect);
		window.addEventListener("orientationchange", syncSlotRect);
		return () => {
			window.cancelAnimationFrame(rafId);
			ro?.disconnect();
			window.removeEventListener("resize", syncSlotRect);
			window.removeEventListener("orientationchange", syncSlotRect);
			delete root.dataset.bgmMobileYtDocked;
			clearVars();
		};
	}, [
		mobileYtDockMode,
		appExpanded,
		appTab,
		bgmVideoUrl,
		effectiveYtAppHeight,
		appPos,
		musicHost,
		isMobileOrPortrait,
		youtubeNotice,
		playing,
		broadcastNotice,
		viewportHeight,
	]);

	useEffect(() => {
		maybeAttachLocalAudioToBroadcastContext(audioRef.current);
	}, []);

	useEffect(() => {
		if (!broadcasting) {
			setBroadcastNotice(null);
			return;
		}
		if (source === "youtube" && currentYt) {
			setBroadcastNotice(t("broadcast.bgmYoutubeCopyrightNotice"));
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [broadcasting]);

	const [library, setLibrary] = useState<BgmLibraryState>(() => {
		// 첫 페인트는 캐시/구 config 로 즉시, 진짜 SoT(샌드박스)는 마운트 효과가 hydrate.
		const cached = bgmLibraryCache();
		if (cached) return cached;
		const cfg = loadConfig();
		return loadBgmLibrary(
			cfg?.bgmLibrary,
			loadFavs().map(ytVideoToLibraryTrack),
		);
	});
	const libraryRef = useRef(library);
	const [newPlaylistName, setNewPlaylistName] = useState("");
	// 플레이리스트 드래그 정렬 — HTML5 DnD, 놓는 순간 한 번만 이동한다.
	const [dragTrackIndex, setDragTrackIndex] = useState<number | null>(null);
	const [dragOverTrackIndex, setDragOverTrackIndex] = useState<number | null>(null);
	const dragOverRef = useRef<number | null>(null);

	// 포인터 기반 정렬 (#543): Tauri 창 drag-drop(파일 열기)이 켜져 있으면
	// WebView2 에서 HTML5 DnD 가 성립하지 않는다 — 손잡이 pointerdown 으로 시작해
	// document 포인터 이동/업으로 목적지를 정한다.
	useEffect(() => {
		if (dragTrackIndex === null) return;
		const onMove = (event: PointerEvent) => {
			const row = (
				document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null
			)?.closest?.("[data-track-index]") as HTMLElement | null;
			if (!row) return;
			const over = Number(row.dataset.trackIndex);
			if (Number.isInteger(over)) {
				dragOverRef.current = over;
				setDragOverTrackIndex(over);
			}
		};
		const onUp = () => {
			const from = dragTrackIndex;
			const to = dragOverRef.current;
			const playlistId = libraryRef.current.activePlaylistId;
			if (playlistId && to !== null && to !== from) {
				updateLibrary((state) => movePlaylistTrack(state, playlistId, from, to));
			}
			dragOverRef.current = null;
			setDragTrackIndex(null);
			setDragOverTrackIndex(null);
		};
		document.addEventListener("pointermove", onMove);
		document.addEventListener("pointerup", onUp, { once: true });
		return () => {
			document.removeEventListener("pointermove", onMove);
			document.removeEventListener("pointerup", onUp);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [dragTrackIndex]);
	const activePlaylist =
		library.playlists.find((playlist) => playlist.id === library.activePlaylistId) ??
		library.playlists[0];
	const favs = library.likes.flatMap((track) => {
		const video = libraryTrackToYtVideo(track);
		return video ? [video] : [];
	});

	// ── YouTube state ─────────────────────────────────────────────────────────
	const [ytView, setYtView] = useState<YtView>("categories");
	const [searchQuery, setSearchQuery] = useState("");
	const [searchResults, setSearchResults] = useState<YtVideo[]>([]);
	const [searching, setSearching] = useState(false);
	const [searchError, setSearchError] = useState<string | null>(null);
	const [currentYt, setCurrentYt] = useState<YtVideo | null>(() => {
		const cfg = loadConfig();
		if (cfg?.bgmYoutubeVideoId) {
			return {
				id: cfg.bgmYoutubeVideoId,
				title: cfg.bgmYoutubeTitle ?? "",
				channel: cfg.bgmYoutubeChannel ?? "",
				thumbnail: cfg.bgmYoutubeThumbnail ?? "",
				duration: "",
			};
		}
		return null;
	});
	// Keep last YT track so returning to YT mode can show it
	const lastYtRef = useRef<YtVideo | null>(currentYt);

	// ── Volume ref (stale-closure-safe for message listener) ─────────────────
	const volumeRef = useRef(volume);
	useEffect(() => {
		volumeRef.current = volume;
	}, [volume]);

	function updateLibrary(
		updater: (current: BgmLibraryState) => BgmLibraryState,
	) {
		setLibrary((current) => {
			const updated = updater(current);
			if (updated === current) return current;
			// Stamp a fresh top-level updatedAt on every real change (incl. raw-spread
			// mutations that skip bgm-library.ts) so the store's restart reconciliation can
			// compare recency reliably.
			const next = { ...updated, updatedAt: Date.now() };
			libraryRef.current = next;
			void persistBgmLibrary(next);
			return next;
		});
	}

	useEffect(() => {
		libraryRef.current = library;
	}, [library]);

	function clearPlaybackTimeout() {
		if (playbackTimeoutRef.current) {
			clearTimeout(playbackTimeoutRef.current);
			playbackTimeoutRef.current = null;
		}
	}

	function clearWebStartCheck() {
		if (!webStartCheckRef.current) return;
		clearTimeout(webStartCheckRef.current);
		webStartCheckRef.current = null;
	}

	function tryWebYoutubeFallback(
		failed: BgmPlaybackSnapshot,
		reason: "error" | "timeout",
	): boolean {
		if (!usesWebAgentCore()) return false;
		const nextCandidate = popNextBgmFallbackCandidate(
			failed.playbackId,
			failedVideoIdsRef.current,
		);
		if (!nextCandidate) return false;
		Logger.info("BgmPlayer", "auto-falling back to next YouTube candidate", {
			reason,
			failedPlaybackId: failed.playbackId,
			failedVideoId: failed.selected.videoId,
			nextVideoId: nextCandidate.id,
			nextTitle: nextCandidate.title,
		});
		const nextSnapshot = handleYtSelect(
			{
				id: nextCandidate.id,
				title: nextCandidate.title,
				thumbnail:
					nextCandidate.thumbnail ??
					`https://i.ytimg.com/vi/${nextCandidate.id}/hqdefault.jpg`,
				duration: String(nextCandidate.duration ?? ""),
				channel: nextCandidate.channel ?? "",
			},
			undefined,
			{ isFallback: true },
		);
		advanceBgmFallbackPlaybackId(failed.playbackId, nextSnapshot.playbackId);
		return true;
	}

	// The web controls show ■ while the attempt is pending so it can be canceled.
	// Playback is confirmed separately by the current iframe.
	function beginWebStartCheck(playbackId: string) {
		clearWebStartCheck();
		setYoutubeNotice(null);
		webStartCheckRef.current = setTimeout(() => {
			webStartCheckRef.current = null;
			const observed = observedIframeStateRef.current;
			if (
				!youtubeNeverStarted({
					checkedPlaybackId: playbackId,
					currentPlaybackId: bgmPlayback.current()?.playbackId ?? null,
					observedPlaybackId: observed.playbackId,
					lastCurrentTime: observed.lastCurrentTime,
					manuallyStopped: manuallyStoppedPlaybackRef.current === playbackId,
				})
			)
				return;
			Logger.warn("BgmPlayer", "web YouTube playback never started", {
				playbackId,
			});
			const timedOut = observePlayback("timeout", {
				playbackId,
				reason: "youtube_start_timeout",
			});
			if (isMobileOrPortraitRef.current) {
				setPlaying(false);
				setVideoLive(false);
				setYoutubeNotice(t("bgm.mobileTapToPlay"));
				return;
			}
			if (timedOut) {
				failedVideoIdsRef.current.add(timedOut.selected.videoId);
				if (tryWebYoutubeFallback(timedOut, "timeout")) {
					return;
				}
			}
			setPlaying(false);
			setVideoLive(false);
			setYoutubeNotice(t("bgm.webYoutubeNotPlaying"));
		}, PLAYBACK_TIMEOUT_MS);
	}

	useEffect(() => clearWebStartCheck, []);

	function observePlayback(
		status: Exclude<BgmPlaybackStatus, "requested">,
		options: {
			playbackId?: string;
			reason?: string;
			currentTime?: number;
			duration?: number;
		} = {},
	): BgmPlaybackSnapshot | null {
		const current = bgmPlayback.current();
		if (
			!current ||
			(options.playbackId && current.playbackId !== options.playbackId)
		) {
			return null;
		}
		const next = bgmPlayback.observe({
			playbackId: current.playbackId,
			sequence: current.sequence + 1,
			status,
			...(options.reason ? { reason: options.reason } : {}),
			...(options.currentTime !== undefined
				? { currentTime: options.currentTime }
				: {}),
			...(options.duration !== undefined ? { duration: options.duration } : {}),
		});
		if (!next) return null;
		setPlaybackSnapshot(next);
		recordRadioDjLabEvent("bgm.playback", {
			status: next.status,
			source,
			track_id: next.selected.videoId,
			current_time_s: next.currentTime,
			duration_s: next.duration,
		});
		recordRadioDjLabEvent("ui.state", {
			surface: "bgm_player",
			state: "playback_status_refreshed",
			playback_status: next.status,
		});
		if (status === "playing") {
			clearWebStartCheck();
			clearBgmFallbackCandidates(next.playbackId);
			setYoutubeNotice(null);
			if (observedIframeStateRef.current.playbackId === next.playbackId) {
				observedIframeStateRef.current.hasPlayed = true;
			}
			setVideoLive(true);
		} else if (
			status === "error" ||
			status === "ended"
		) {
			clearWebStartCheck();
			setVideoLive(false);
		}
		if (status === "playing" && current.status !== "playing") {
			// The captions module only exists once playback has started.
			applyCaptions(captionsRef.current);
			emitAiInterferenceEvent({
				source: "bgm",
				action: "music_started",
				summary: `BGM: internal playback of "${next.selected.title}" is now confirmed playing.`,
			});
			notifyRadioDjBgmEvent({
				kind: "track_playing",
				playbackId: next.playbackId,
				sequence: next.sequence,
				videoId: next.selected.videoId,
				title: next.selected.title,
				previousStatus: current.status,
			});
		}

		if (status === "error" || status === "timeout") {
			emitAiInterferenceEvent({
				source: "bgm",
				action: status === "error" ? "music_error" : "music_timeout",
				summary:
					status === "error"
						? `BGM: "${next.selected.title}" failed (${next.reason ?? "unknown error"}).`
						: `BGM: playback for "${next.selected.title}" was not observed before the diagnostic deadline; keep observing before declaring failure.`,
			});
		} else if (
			status === "playing" &&
			(current.status === "timeout" || current.status === "error")
		) {
			emitAiInterferenceEvent({
				source: "bgm",
				action: "music_recovered",
				summary: `BGM: "${next.selected.title}" is now confirmed playing after ${current.status}.`,
			});
		}
		if (
			status === "playing" ||
			status === "paused" ||
			status === "ended" ||
			status === "error" ||
			status === "timeout"
		) {
			clearPlaybackTimeout();
		}
		return next;
	}

	function resetObservedIframeState(playbackId: string | null = null) {
		clearPlaybackTimeout();
		keyboardSeekTargetRef.current = null;
		observedIframeStateRef.current = {
			playbackId,
			confirmedVideoId: null,
			hasPlayed: false,
			lastMessageVideoId: null,
			lastMismatchedVideoId: null,
			lastCurrentTime: null,
			lastDuration: null,
			requerySentForPending: false,
		};
		pendingNullTerminalRef.current = null;
	}

	function isCurrentFrameConfirmed(
		current: BgmPlaybackSnapshot | null,
		eventPlaybackId: string | undefined,
	): boolean {
		if (
			!current ||
			!eventPlaybackId ||
			current.playbackId !== eventPlaybackId
		) {
			return false;
		}
		const observed = observedIframeStateRef.current;
		return (
			observed.playbackId === current.playbackId &&
			observed.confirmedVideoId === current.selected.videoId
		);
	}

	function queryActiveIframeState(iframe: HTMLIFrameElement | null) {
		if (typeof iframe?.contentWindow?.postMessage !== "function") return;
		iframe.contentWindow.postMessage(
			JSON.stringify({ event: "listening" }),
			"*",
		);
		iframe.contentWindow.postMessage(
			JSON.stringify({ event: "command", func: "getPlayerState", args: [] }),
			"*",
		);
		iframe.contentWindow.postMessage(
			JSON.stringify({ event: "command", func: "getVideoData", args: [] }),
			"*",
		);
	}

	function pendTerminalForCurrentGeneration(
		playbackId: string,
		eventPlaybackId: string | undefined,
		reason: string | undefined,
		iframe: HTMLIFrameElement | null,
	) {
		if (observedIframeStateRef.current.playbackId !== playbackId) {
			beginPlaybackTimeout(playbackId);
		}
		pendingNullTerminalRef.current = {
			playbackId,
			...(eventPlaybackId !== undefined ? { eventPlaybackId } : {}),
			kind: "error",
			reason: reason ?? "youtube_iframe_error",
		};
		if (!observedIframeStateRef.current.requerySentForPending) {
			observedIframeStateRef.current.requerySentForPending = true;
			queryActiveIframeState(iframe);
		}
	}

	function startNextQueuedTrack(
		reason: "ended" | "error" | "timeout",
	): boolean {
		const hasPlayableQueued = bgmPlayback
			.queue()
			.some((item) => !failedVideoIdsRef.current.has(item.selected.videoId));
		if (!hasPlayableQueued) {
			if (bgmPlayback.queue().length > 0) {
				bgmPlayback.clearQueue();
			}
			return false;
		}
		const previousPlaybackId = bgmPlayback.current()?.playbackId;
		let next = bgmPlayback.advance();
		while (next && failedVideoIdsRef.current.has(next.selected.videoId)) {
			next = bgmPlayback.advance();
		}
		if (!next) return false;
		if (previousPlaybackId) {
			continueRadioDjRecoveryAfterQueueAdvance(
				previousPlaybackId,
				next.playbackId,
			);
		}
		Logger.debug("BgmPlayer", "advancing queued playback", {
			reason,
			playbackId: next.playbackId,
			videoId: next.selected.videoId,
		});
		setPlaybackSnapshot(next);
		setQueueVersion((version) => version + 1);
		handleYtSelect(
			{
				id: next.selected.videoId,
				title: next.selected.title,
				thumbnail: "",
				duration: "",
				channel: "",
			},
			next.playbackId,
		);
		return true;
	}

	function recoverAfterQueueExhausted(
		failed: BgmPlaybackSnapshot,
		reason: "error" | "timeout",
	): void {
		const errorReason =
			failed.reason ??
			(reason === "timeout" ? "timeout" : "youtube_iframe_error");
		if (startNextQueuedTrack(reason)) {
			const nextSnap = bgmPlayback.current();
			notifyRadioDjBgmEvent({
				kind: "track_error",
				playbackId: failed.playbackId,
				sequence: failed.sequence,
				previousVideoId: failed.selected.videoId,
				previousTitle: failed.selected.title,
				reason: errorReason,
				continued: true,
				...(nextSnap && nextSnap.playbackId !== failed.playbackId
					? {
							nextPlaybackId: nextSnap.playbackId,
							nextVideoId: nextSnap.selected.videoId,
							nextTitle: nextSnap.selected.title,
						}
					: {}),
			});
			return;
		}
		void recoverRadioDjPlayback(failed.playbackId)
			.then((result) => {
				notifyRadioDjBgmEvent({
					kind: "track_error",
					playbackId: failed.playbackId,
					sequence: failed.sequence,
					previousVideoId: failed.selected.videoId,
					previousTitle: failed.selected.title,
					reason: errorReason,
					continued: result.recovered,
					...(result.recovered
						? {
								nextPlaybackId: result.playbackId,
								nextVideoId: result.selected.id,
								nextTitle: result.selected.title,
							}
						: {}),
				});
				if (!result.recovered) return;
				Logger.info("BgmPlayer", "recovered Radio DJ playback by search", {
					reason,
					failedPlaybackId: failed.playbackId,
					playbackId: result.playbackId,
					videoId: result.selected.id,
				});
			})
			.catch((error) => {
				Logger.warn("BgmPlayer", "Radio DJ recovery search failed", {
					reason,
					failedPlaybackId: failed.playbackId,
					error: String(error),
				});
			});
	}

	function handleObservedTrackEnd(eventPlaybackId: string | undefined) {
		setPlaying(false);
		if (
			eventPlaybackId &&
			manuallyStoppedPlaybackRef.current === eventPlaybackId
		) {
			manuallyStoppedPlaybackRef.current = null;
			observePlayback("paused", { playbackId: eventPlaybackId });
			return;
		}
		if (
			eventPlaybackId &&
			lastEndedPlaybackIdRef.current === eventPlaybackId
		) {
			return;
		}
		const ended = observePlayback("ended", {
			playbackId: eventPlaybackId,
		});
		if (!ended) return;
		lastEndedPlaybackIdRef.current = ended.playbackId;
		pendingNullTerminalRef.current = null;
		observedIframeStateRef.current.requerySentForPending = false;
		const continued =
			startNextQueuedTrack("ended") || playNextRef.current();
		const nextSnap = bgmPlayback.current();
		const nextTrack =
			continued && nextSnap && nextSnap.playbackId !== ended.playbackId
				? nextSnap.selected
				: null;
		notifyRadioDjBgmEvent({
			kind: "track_ended",
			playbackId: ended.playbackId,
			sequence: ended.sequence,
			previousVideoId: ended.selected.videoId,
			previousTitle: ended.selected.title,
			continued,
			...(nextTrack
				? {
						nextPlaybackId: nextSnap?.playbackId,
						nextVideoId: nextTrack.videoId,
						nextTitle: nextTrack.title,
					}
				: {}),
		});
		emitAiInterferenceEvent({
			source: "bgm",
			action: "music_ended",
			summary: continued
				? `BGM: "${ended.selected.title}" ended; the next queued track is starting now.`
				: `BGM: "${ended.selected.title}" ended; nothing is queued next.`,
		});
	}

	function handleObservedTrackError(
		eventPlaybackId: string | undefined,
		reason: string,
	) {
		if (
			eventPlaybackId &&
			lastErroredPlaybackIdRef.current === eventPlaybackId
		) {
			return;
		}
		const errored = observePlayback("error", {
			playbackId: eventPlaybackId,
			reason,
		});
		if (!errored) {
			setPlaying(false);
			if (usesWebAgentCore()) {
				setYoutubeNotice(t("bgm.webYoutubeNotPlaying"));
			}
			return;
		}
		lastErroredPlaybackIdRef.current = errored.playbackId;
		pendingNullTerminalRef.current = null;
		observedIframeStateRef.current.requerySentForPending = false;
		failedVideoIdsRef.current.add(errored.selected.videoId);
		if (
			usesWebAgentCore() &&
			tryWebYoutubeFallback(errored, "error")
		) {
			return;
		}
		setPlaying(false);
		if (usesWebAgentCore()) {
			setYoutubeNotice(t("bgm.webYoutubeNotPlaying"));
		}
		recoverAfterQueueExhausted(errored, "error");
	}

	// #521 — 관측이 실패했을 때 어느 관문에서 끊겼는지를 남기고, 시간 제한 안에
	// 현재 프레임 확인도 playing 도 없으면 이 세대를 실패로 확정해 준비된 다음
	// 후보로 한 번만 넘긴다 (FR-RADIO-DJ.2·16).
	const observationCountersRef = useRef(emptyBgmObservationCounters());

	function beginPlaybackTimeout(playbackId: string) {
		if (observedIframeStateRef.current.playbackId !== playbackId) {
			resetObservedIframeState(playbackId);
		} else {
			clearPlaybackTimeout();
			pendingNullTerminalRef.current = null;
			observedIframeStateRef.current.requerySentForPending = false;
		}
		observationCountersRef.current = emptyBgmObservationCounters();
		observationCountersRef.current.expectedPlaybackId = playbackId;
		playbackTimeoutRef.current = setTimeout(() => {
			playbackTimeoutRef.current = null;
			const current = bgmPlayback.current();
			if (
				!current ||
				current.playbackId !== playbackId ||
				current.status === "playing"
			)
				return;
			const pendingTerminal = pendingNullTerminalRef.current;
			const pendingErrorReason =
				pendingTerminal &&
				pendingTerminal.playbackId === playbackId &&
				(!pendingTerminal.eventPlaybackId ||
					pendingTerminal.eventPlaybackId === playbackId) &&
				pendingTerminal.kind === "error"
					? pendingTerminal.reason ?? "youtube_iframe_error"
					: null;
			pendingNullTerminalRef.current = null;
			observedIframeStateRef.current.requerySentForPending = false;
			const counters = observationCountersRef.current;
			counters.activePlaybackId = activeIframePlaybackId();
			const diagnosis = diagnoseBgmObservationFailure(counters);
			Logger.warn(
				"BgmPlayer",
				`Playback observation failed (#521): ${diagnosis.summary}`,
				{
					cause: diagnosis.cause,
					received: counters.received,
					filteredOut: counters.filteredOut,
					idMismatched: counters.idMismatched,
					stateChangeSeen: counters.stateChangeSeen,
					infoDeliverySeen: counters.infoDeliverySeen,
					expectedPlaybackId: counters.expectedPlaybackId,
					activePlaybackId: counters.activePlaybackId,
				},
			);
			if (pendingErrorReason) {
				handleObservedTrackError(playbackId, pendingErrorReason);
				return;
			}
			setPlaying(false);
			if (lastErroredPlaybackIdRef.current === playbackId) {
				return;
			}
			const timedOut = observePlayback("timeout", {
				playbackId,
				reason: "timeout",
			});
			if (!timedOut) return;
			lastErroredPlaybackIdRef.current = timedOut.playbackId;
			failedVideoIdsRef.current.add(timedOut.selected.videoId);
			recoverAfterQueueExhausted(timedOut, "timeout");
		}, PLAYBACK_TIMEOUT_MS);
	}

	/** 지금 화면에 붙어 있는 iframe 이 어느 재생을 담고 있는가. */
	function activeIframePlaybackId(): string | undefined {
		const iframe = document.querySelector(
			".app-bg-iframe",
		) as HTMLIFrameElement | null;
		if (!iframe) return undefined;
		try {
			return (
				new URL(iframe.src, window.location.href).searchParams.get(
					"naiaPlayback",
				) ?? undefined
			);
		} catch {
			return undefined;
		}
	}

	useEffect(
		() => () => {
			resetObservedIframeState(null);
			youtubeHandshakeRef.current.stop();
		},
		[],
	);

	// #521 — Initiate the YouTube widget `listening` handshake as soon as the
	// background iframe is mounted/loaded, polling until the player responds.
	useEffect(() => {
		if (!bgmVideoUrl) {
			youtubeHandshakeRef.current.stop();
			resetObservedIframeState(null);
			return;
		}
		const current = bgmPlayback.current();
		const currentPlaybackId = current?.playbackId ?? null;
		if (observedIframeStateRef.current.playbackId !== currentPlaybackId) {
			resetObservedIframeState(currentPlaybackId);
			if (
				currentPlaybackId &&
				current &&
				(current.status === "requested" || current.status === "loading")
			) {
				beginPlaybackTimeout(currentPlaybackId);
			}
		}
		const iframe = document.querySelector(
			".app-bg-iframe",
		) as HTMLIFrameElement | null;
		const onLoad = () => {
			youtubeHandshakeRef.current.start();
		};
		const onDocumentCaptureLoad = (e: Event) => {
			const target = e.target as HTMLElement | null;
			if (target !== iframe && target?.classList?.contains("app-bg-iframe")) {
				youtubeHandshakeRef.current.start();
			}
		};
		iframe?.addEventListener("load", onLoad);
		document.addEventListener("load", onDocumentCaptureLoad, true);
		youtubeHandshakeRef.current.start();
		return () => {
			iframe?.removeEventListener("load", onLoad);
			document.removeEventListener("load", onDocumentCaptureLoad, true);
			youtubeHandshakeRef.current.stop();
		};
	}, [bgmVideoUrl]);

	// ── YouTube IFrame API bridge ──────────────────────────────────────────────
	// The host window initiates `{event:"listening",id:1,channel:"widget"}` on
	// iframe load and subscribes to `onStateChange` and `onError` once the player
	// responds (#521).
	useEffect(() => {
		function onYtMessage(e: MessageEvent) {
			if (!e.data) return;
			const activeIframe = document.querySelector(
				".app-bg-iframe",
			) as HTMLIFrameElement | null;
			if (!activeIframe) return;
			const allowedOrigin = (() => {
				if (!e.origin) return true;
				// same-origin = E2E 픽스처 iframe 과 자기 브리지 — 항상 신뢰.
				if (e.origin === window.location.origin) return true;
				try {
					const hostname = new URL(e.origin).hostname;
					return (
						hostname === "youtube.com" ||
						hostname.endsWith(".youtube.com") ||
						hostname === "youtube-nocookie.com" ||
						hostname.endsWith(".youtube-nocookie.com")
					);
				} catch {
					return false;
				}
			})();
			if (!allowedOrigin) {
				observationCountersRef.current.filteredOut++; // #521
				Logger.warn("BgmPlayer", "ignored iframe message from unexpected origin", {
					origin: e.origin,
				});
				return;
			}
			try {
				const msg = (typeof e.data === "string"
					? JSON.parse(e.data)
					: e.data) as Record<string, unknown>;
				const currentForSource = bgmPlayback.current();
				const eventPlaybackId = activeIframe
					? (new URL(activeIframe.src, window.location.href).searchParams.get(
							"naiaPlayback",
						) ?? undefined)
					: undefined;
				const iframeVideoId = extractYoutubeIframeVideoId(activeIframe.src);
				const observedState = observedIframeStateRef.current;
				const msgPayload = msg.info ?? msg.data;
				const msgVideoId =
					extractMessageVideoId(msgPayload) ?? extractMessageVideoId(msg);
				const sourceDecision = decideIframeMessageSource({
					eventSource: e.source,
					activeContentWindow: activeIframe.contentWindow,
					event: String(msg.event ?? ""),
					info: msgPayload,
					expectedVideoId: currentForSource?.selected.videoId,
					observedVideoId: observedState.confirmedVideoId,
					observedPlaybackId: observedState.playbackId,
					iframeVideoId,
					expectedPlaybackId: currentForSource?.playbackId,
					iframePlaybackId: eventPlaybackId,
				});
				if (sourceDecision !== "accept") {
					observationCountersRef.current.filteredOut++; // #521
					if (
						msgVideoId &&
						currentForSource &&
						msgVideoId !== currentForSource.selected.videoId
					) {
						observedIframeStateRef.current.lastMismatchedVideoId = msgVideoId;
					}
					if (
						sourceDecision === "drop_null_terminal" &&
						currentForSource &&
						(!eventPlaybackId ||
							eventPlaybackId === currentForSource.playbackId) &&
						!msgVideoId &&
						!isCurrentFrameConfirmed(
							currentForSource,
							currentForSource.playbackId,
						) &&
						String(msg.event ?? "") === "onError"
					) {
						pendTerminalForCurrentGeneration(
							currentForSource.playbackId,
							eventPlaybackId,
							String(msgPayload ?? "youtube_iframe_error"),
							activeIframe,
						);
					}
					return;
				}
				if (
					msgVideoId &&
					currentForSource &&
					msgVideoId !== currentForSource.selected.videoId
				) {
					observationCountersRef.current.filteredOut++;
					observedIframeStateRef.current.lastMismatchedVideoId = msgVideoId;
					Logger.debug(
						"BgmPlayer",
						"ignored iframe message with mismatched videoId",
						{
							expectedVideoId: currentForSource.selected.videoId,
							actualVideoId: msgVideoId,
							playbackId: currentForSource.playbackId,
						},
					);
					return;
				}
				observationCountersRef.current.received++; // #521
				const newlySubscribed = youtubeHandshakeRef.current.onFirstMessage();
				const counters = observationCountersRef.current; // #521
				if (
					counters.expectedPlaybackId &&
					eventPlaybackId &&
					counters.expectedPlaybackId !== eventPlaybackId
				) {
					counters.idMismatched++;
				}
				if (
					["initialDelivery", "onReady", "onStateChange", "onError"].includes(
						String(msg.event),
					)
				) {
					Logger.debug("BgmPlayer", "YouTube iframe event", {
						event: msg.event,
						eventPlaybackId,
					});
				}
				if (msg.event === "onStateChange") {
					counters.stateChangeSeen = true; // #521
					const state = Number(msgPayload);
					const current = bgmPlayback.current();
					const confirmed = isCurrentFrameConfirmed(current, eventPlaybackId);
					if (state === 1) {
						if (
							eventPlaybackId &&
							manuallyStoppedPlaybackRef.current === eventPlaybackId
						) {
							// A stale PLAYING event can arrive after stopVideo in WebView2.
							// Manual stop wins; reaffirm it instead of resurrecting playback.
							activeIframe.contentWindow?.postMessage(
								JSON.stringify({ event: "command", func: "stopVideo", args: [] }),
								"*",
							);
							setPlaying(false);
							return;
						}
						if (!confirmed) {
							if (current && current.status !== "playing") {
								observePlayback("loading", { playbackId: eventPlaybackId });
							}
							return;
						}
						manuallyStoppedPlaybackRef.current = null;
						pendingNullTerminalRef.current = null;
						observedIframeStateRef.current.requerySentForPending = false;
						observedIframeStateRef.current.hasPlayed = true;
						setPlaying(true);
						const observed = observePlayback("playing", {
							playbackId: eventPlaybackId,
						});
						if (observed) {
							lastConfirmedPlayingTrackRef.current = {
								videoId: observed.selected.videoId,
								title: observed.selected.title,
							};
							const persist = recordBgmPlayedTrack({
								id: observed.selected.videoId,
								title: observed.selected.title,
							});
							const recorded = bgmLibraryCache();
							if (recorded) {
								libraryRef.current = recorded;
								setLibrary(recorded);
							}
							void persist;
						}
					} else if (state === 2) {
						if (!confirmed) return;
						setPlaying(false);
						observePlayback("paused", { playbackId: eventPlaybackId });
					} else if (state === 0) {
						if (!confirmed || !observedIframeStateRef.current.hasPlayed) {
							counters.filteredOut++;
							return;
						}
						handleObservedTrackEnd(eventPlaybackId);
					} else if (state === -1 || state === 3) {
						if (current?.status !== "playing") {
							observePlayback("loading", { playbackId: eventPlaybackId });
						}
					}
				} else if (
					msg.event === "infoDelivery" ||
					msg.event === "initialDelivery"
				) {
					if (msg.event === "initialDelivery") {
						const beforeReady = bgmPlayback.current();
						if (beforeReady?.status !== "playing") {
							observePlayback("loading", { playbackId: eventPlaybackId });
						}
					} else {
						counters.infoDeliverySeen = true; // #521
					}
					const info = msg.info;
					if (info && typeof info === "object") {
						const infoRecord = info as Record<string, unknown>;
						const currentTime = Number(infoRecord.currentTime);
						const duration = Number(infoRecord.duration);
						const rawPlayerState = infoRecord.playerState;
						const playerState =
							typeof rawPlayerState === "number"
								? rawPlayerState
								: Number.NaN;
						const videoData =
							infoRecord.videoData && typeof infoRecord.videoData === "object"
								? (infoRecord.videoData as Record<string, unknown>)
								: null;
						const current = bgmPlayback.current();
						const isSamePlayback =
							!!current?.playbackId && current.playbackId === eventPlaybackId;
						if (
							eventPlaybackId &&
							manuallyStoppedPlaybackRef.current === eventPlaybackId
						)
							return;
						if (
							isSamePlayback &&
							current &&
							observedIframeStateRef.current.playbackId !== current.playbackId
						) {
							beginPlaybackTimeout(current.playbackId);
						}
						if (videoData && isSamePlayback && current) {
							const vdId = extractMessageVideoId(info) ?? "";
							if (vdId) {
								if (vdId !== current.selected.videoId) {
									counters.filteredOut++;
									observedIframeStateRef.current.lastMismatchedVideoId = vdId;
									return;
								}
								if (observedIframeStateRef.current.confirmedVideoId !== vdId) {
									observedIframeStateRef.current.confirmedVideoId = vdId;
								}
								observedIframeStateRef.current.lastMessageVideoId = vdId;
							}
						}
						if (isSamePlayback && current) {
							if (Number.isFinite(currentTime) && currentTime >= 0) {
								observedIframeStateRef.current.lastCurrentTime = currentTime;
								const target = keyboardSeekTargetRef.current;
								if (target && (Math.abs(currentTime - target.time) <= 1 || Date.now() >= target.expiresAt)) {
									keyboardSeekTargetRef.current = null;
								}
							}
							if (Number.isFinite(duration) && duration > 0) {
								observedIframeStateRef.current.lastDuration = duration;
							}
							const confirmed = isCurrentFrameConfirmed(
								current,
								eventPlaybackId,
							);
							if (confirmed) {
								observedIframeStateRef.current.lastMessageVideoId =
									current.selected.videoId;
								if (
									playerState !== 0 &&
									Number.isFinite(currentTime) &&
									currentTime > 0
								) {
									observedIframeStateRef.current.hasPlayed = true;
								}
								const pendingTerminal = pendingNullTerminalRef.current;
								if (
									pendingTerminal &&
									pendingTerminal.playbackId === current.playbackId &&
									(!pendingTerminal.eventPlaybackId ||
										pendingTerminal.eventPlaybackId === current.playbackId)
								) {
									pendingNullTerminalRef.current = null;
									observedIframeStateRef.current.requerySentForPending = false;
									handleObservedTrackError(
										eventPlaybackId,
										pendingTerminal.reason ?? "youtube_iframe_error",
									);
									return;
								}
							}
							if (playerState === 0) {
								if (confirmed && observedIframeStateRef.current.hasPlayed) {
									counters.stateChangeSeen = true;
									handleObservedTrackEnd(eventPlaybackId);
									return;
								}
								counters.filteredOut++;
								return;
							}
							const canObservePlaying =
								confirmed &&
								playerState !== 0 &&
								(current.status === "playing" ||
									playerState === 1 ||
									((current.status === "requested" ||
										current.status === "loading" ||
										current.status === "timeout") &&
										Number.isNaN(playerState) &&
										Number.isFinite(currentTime) &&
										currentTime > 0));
							if (canObservePlaying) {
								pendingNullTerminalRef.current = null;
								observedIframeStateRef.current.requerySentForPending = false;
								observedIframeStateRef.current.hasPlayed = true;
								setPlaying(true);
								const now = Date.now();
								const lastProgress = lastProgressObservationRef.current;
								const wasPlaying = current.status === "playing";
								if (
									wasPlaying &&
									lastProgress.playbackId === eventPlaybackId &&
									now - lastProgress.observedAt < 1_000
								)
									return;
								lastProgressObservationRef.current = {
									playbackId: eventPlaybackId,
									observedAt: now,
								};
								const observed = observePlayback("playing", {
									playbackId: eventPlaybackId,
									...(Number.isFinite(currentTime) && currentTime >= 0
										? { currentTime }
										: {}),
									...(Number.isFinite(duration) && duration >= 0
										? { duration }
										: {}),
								});
								if (observed && !wasPlaying) {
									lastConfirmedPlayingTrackRef.current = {
										videoId: observed.selected.videoId,
										title: observed.selected.title,
									};
									const persist = recordBgmPlayedTrack({
										id: observed.selected.videoId,
										title: observed.selected.title,
									});
									const recorded = bgmLibraryCache();
									if (recorded) {
										libraryRef.current = recorded;
										setLibrary(recorded);
									}
									void persist;
								}
							} else if (confirmed && playerState === 2) {
								setPlaying(false);
								observePlayback("paused", { playbackId: eventPlaybackId });
							} else if (
								confirmed &&
								(playerState === -1 || playerState === 3) &&
								current.status === "requested"
							) {
								observePlayback("loading", { playbackId: eventPlaybackId });
							} else if (
								!confirmed &&
								current.status !== "playing" &&
								(playerState === 1 ||
									(Number.isFinite(currentTime) && currentTime > 0))
							) {
								observePlayback("loading", { playbackId: eventPlaybackId });
							}
						}
					}
				} else if (msg.event === "onError") {
					const current = bgmPlayback.current();
					const reason = String(msgPayload ?? "youtube_iframe_error");
					if (!isCurrentFrameConfirmed(current, eventPlaybackId)) {
						if (
							eventPlaybackId &&
							current &&
							eventPlaybackId !== current.playbackId
						) {
							counters.filteredOut++;
							return;
						}
						if (
							current &&
							!msgVideoId &&
							(!eventPlaybackId || eventPlaybackId === current.playbackId)
						) {
							// 치명 onError(2/5/100/101/150)는 프레임 확정 전이라도 현 세대 것이면
							// 곧장 다음 곡으로 넘긴다. 대기만 하면 상단 바가 currentTime 0에 고착된다.
							if (FATAL_YOUTUBE_ERROR_CODES.has(reason)) {
								handleObservedTrackError(eventPlaybackId, reason);
								return;
							}
							pendTerminalForCurrentGeneration(
								current.playbackId,
								eventPlaybackId,
								reason,
								activeIframe,
							);
						}
						return;
					}
					handleObservedTrackError(eventPlaybackId, reason);
				}
				if (
					msg.event === "initialDelivery" ||
					msg.event === "onReady" ||
					newlySubscribed
				) {
					const iframe = document.querySelector(
						".app-bg-iframe",
					) as HTMLIFrameElement | null;
					if (typeof iframe?.contentWindow?.postMessage !== "function") return;
					applyCaptions(captionsRef.current);
					const current = bgmPlayback.current();
					if (
						current &&
						current.playbackId === eventPlaybackId &&
						["requested", "loading", "timeout"].includes(current.status) &&
						manuallyStoppedPlaybackRef.current !== eventPlaybackId
					) {
						if (msg.event === "onReady" && current.status === "requested") {
							observePlayback("loading", { playbackId: eventPlaybackId });
						}
						iframe.contentWindow.postMessage(
							JSON.stringify({ event: "command", func: "playVideo", args: [] }),
							"*",
						);
					}
					iframe.contentWindow.postMessage(
						JSON.stringify({
							event: "command",
							func: "setVolume",
							args: [Math.round(volumeRef.current * 100)],
						}),
						"*",
					);
				}
			} catch (error) {
				Logger.warn("BgmPlayer", "invalid YouTube iframe message", {
					error: String(error),
				});
			}
		}
		window.addEventListener("message", onYtMessage);
		return () => window.removeEventListener("message", onYtMessage);
	}, []);

	// ── Volume sync ───────────────────────────────────────────────────────────
	useEffect(() => {
		const audio = audioRef.current;
		if (audio) audio.volume = volume;
		if (source === "youtube") {
			const iframe = document.querySelector(
				".app-bg-iframe",
			) as HTMLIFrameElement | null;
			if (iframe?.contentWindow) {
				if (!youtubeHandshakeRef.current.isSubscribed()) {
					iframe.contentWindow.postMessage(
						YOUTUBE_WIDGET_LISTENING_MESSAGE,
						"*",
					);
				}
				iframe.contentWindow.postMessage(
					JSON.stringify({
						event: "command",
						func: "setVolume",
						args: [Math.round(volume * 100)],
					}),
					"*",
				);
			}
		}
	}, [volume, source]);

	// ── Local track sync ──────────────────────────────────────────────────────
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio || source !== "local" || !bgmTrackUrl) return;
		const idx = localTracks.indexOf(bgmTrackUrl);
		if (idx >= 0) setLocalIndex(idx);
		if (audio.src !== bgmTrackUrl) {
			audio.src = bgmTrackUrl;
			if (playing) audio.play().catch(() => {});
		}
	}, [bgmTrackUrl, localTracks, playing, source]);

	// ── AI command listener ───────────────────────────────────────────────────
	// Expose currentYt via ref so the listener (created once) can see latest values.
	const currentYtRef = useRef<YtVideo | null>(null);
	useEffect(() => {
		currentYtRef.current = currentYt;
	}, [currentYt]);

	const settingsOpen = useAppStore((state) => state.activeApp === "settings");
	const [nowPlayingCardShown, setNowPlayingCardShown] = useState(false);
	const [nowPlayingCardHovered, setNowPlayingCardHovered] = useState(false);
	const [nowPlayingCardFocused, setNowPlayingCardFocused] = useState(false);
	const nowPlayingCardKey =
		usesWebAgentCore() &&
		playing &&
		source === "youtube" &&
		playbackSnapshot?.status === "playing"
			? currentYt?.id
			: undefined;
	useEffect(() => {
		if (nowPlayingCardKey) {
			Logger.debug("BgmPlayer", "Showing web Now Playing card", {
				videoId: nowPlayingCardKey,
			});
		}
		setNowPlayingCardShown(Boolean(nowPlayingCardKey));
	}, [nowPlayingCardKey]);
	useEffect(() => {
		if (nowPlayingCardKey && !settingsOpen) return;
		setNowPlayingCardHovered(false);
		setNowPlayingCardFocused(false);
	}, [nowPlayingCardKey, settingsOpen]);
	useEffect(() => {
		if (!nowPlayingCardShown || nowPlayingCardHovered || nowPlayingCardFocused) return;
		const timer = setTimeout(
			() => setNowPlayingCardShown(false),
			WEB_NOW_PLAYING_CARD_MS,
		);
		return () => clearTimeout(timer);
	}, [nowPlayingCardShown, nowPlayingCardHovered, nowPlayingCardFocused, nowPlayingCardKey]);

	useEffect(() => {
		const handleBgmEvent = (e: { payload: string }) => {
			try {
				const msg = JSON.parse(e.payload) as Record<string, unknown>;
				if (msg.type === "bgm_youtube_play") {
				Logger.info("BgmPlayer", "received BGM command", {
					type: msg.type,
					playbackId: msg.playbackId,
					videoId: msg.videoId,
				});
					const video: YtVideo = {
						id: String(msg.videoId ?? ""),
						title: String(msg.title ?? ""),
						thumbnail: String(msg.thumbnail ?? ""),
						duration: "",
						channel: "",
					};
					handleYtSelect(
						video,
						typeof msg.playbackId === "string" ? msg.playbackId : undefined,
					);
				} else if (msg.type === "bgm_youtube_enqueue") {
					setQueueVersion((version) => version + 1);
				} else if (msg.type === "e2e_bgm_enqueue") {
					const result = bgmPlayback.enqueue({
						videoId: String(msg.videoId ?? ""),
						title: String(msg.title ?? ""),
					});
					if (result.disposition === "play") {
						handleYtSelect(
							{
								id: result.playback.selected.videoId,
								title: result.playback.selected.title,
								thumbnail: "",
								duration: "",
								channel: "",
							},
							result.playback.playbackId,
						);
					}
					setPlaybackSnapshot(bgmPlayback.current());
					setQueueVersion((version) => version + 1);
				} else if (msg.type === "bgm_youtube_stop") {
					cancelRadioDjRecovery();
					clearBgmFallbackCandidates();
					youtubeHandshakeRef.current.stop();
					audioRef.current?.pause();
					setPlaying(false);
					resetObservedIframeState(null);
					lastConfirmedPlayingTrackRef.current = null;
					setBgmVideoUrl("");
					bgmPlayback.clearQueue();
					observePlayback("ended");
					setPlaybackSnapshot(bgmPlayback.current());
					setQueueVersion((version) => version + 1);
				} else if (msg.type === "bgm_youtube_fav_add") {
					const cur = currentYtRef.current;
					if (!cur) return;
					if (
						!libraryRef.current.likes.some(
							(track) => trackIdentity(track) === `youtube:${cur.id}`,
						)
					)
						updateLibrary((state) =>
							toggleBgmLike(state, ytVideoToLibraryTrack(cur)),
						);
				} else if (msg.type === "bgm_youtube_fav_remove") {
					const cur = currentYtRef.current;
					if (!cur) return;
					if (
						libraryRef.current.likes.some(
							(track) => trackIdentity(track) === `youtube:${cur.id}`,
						)
					)
						updateLibrary((state) =>
							toggleBgmLike(state, ytVideoToLibraryTrack(cur)),
						);
				} else if (msg.type === "bgm_youtube_pause") {
					const iframe = document.querySelector(
						".app-bg-iframe",
					) as HTMLIFrameElement | null;
					iframe?.contentWindow?.postMessage(
						JSON.stringify({ event: "command", func: "pauseVideo", args: [] }),
						"*",
					);
					if (usesWebAgentCore()) {
						clearWebStartCheck();
						setPlaying(false);
						observePlayback("paused");
					}
				} else if (msg.type === "bgm_youtube_resume") {
					const iframe = document.querySelector(
						".app-bg-iframe",
					) as HTMLIFrameElement | null;
					const current = bgmPlayback.current();
					if (
						currentYtRef.current &&
						(!iframe ||
							(usesWebAgentCore() &&
								(current?.status === "timeout" || current?.status === "error")))
					) {
						handleYtSelect(currentYtRef.current);
					} else {
						// Same deliberate-resume latch clear as the button path (#614).
						manuallyStoppedPlaybackRef.current = null;
						iframe?.contentWindow?.postMessage(
							JSON.stringify({ event: "command", func: "playVideo", args: [] }),
							"*",
						);
						if (
							usesWebAgentCore() &&
							iframe?.contentWindow &&
							current
						) {
							beginWebResume(current);
						}
					}
				} else if (msg.type === "bgm_youtube_next") {
					if (!startNextQueuedTrack("ended")) {
						playNextRef.current();
					}
				} else if (msg.type === "bgm_youtube_prev") {
					playPrevRef.current();
				} else if (msg.type === "bgm_playlist_create") {
					updateLibrary((state) => createPlaylist(state, String(msg.name ?? "")));
				} else if (msg.type === "bgm_playlist_shuffle") {
					updateLibrary((state) => ({ ...state, shuffle: msg.enabled !== false }));
				} else if (msg.type === "bgm_playlist_repeat") {
					const repeat = msg.repeat === "all" || msg.repeat === "one" ? msg.repeat : "off";
					updateLibrary((state) => ({ ...state, repeat }));
				} else if (msg.type === "bgm_playlist_add_current") {
					const video = currentYtRef.current;
					if (video) {
						const playlistId = typeof msg.playlistId === "string" ? msg.playlistId : libraryRef.current.activePlaylistId;
						if (playlistId) updateLibrary((state) => addTrackToPlaylist(state, playlistId, ytVideoToLibraryTrack(video)));
					}
				} else if (msg.type === "bgm_playlist_play") {
					const playlist = libraryRef.current.playlists.find((item) => item.id === msg.playlistId);
					const index = Math.max(0, Math.trunc(Number(msg.index) || 0));
					if (playlist?.tracks[index])
						playLibraryTrackRef.current(
							playlist.tracks[index],
							index,
							playlist.id,
						);
				} else if (msg.type === "bgm_library_like_add" || msg.type === "bgm_library_like_remove") {
					const video = currentYtRef.current;
					if (!video) return;
					const liked = libraryRef.current.likes.some((track) => trackIdentity(track) === `youtube:${video.id}`);
					if ((msg.type === "bgm_library_like_add" && !liked) || (msg.type === "bgm_library_like_remove" && liked)) updateLibrary((state) => toggleBgmLike(state, ytVideoToLibraryTrack(video)));
				} else if (msg.type === "bgm_youtube_volume") {
					const val = Number(msg.volume ?? 0.5);
					if (val >= 0 && val <= 1) {
						setVolume(val);
						recordRadioDjLabEvent("bgm.volume", { volume: val });
					}
				}
			} catch (err) {
				Logger.error("BgmPlayer", "BGM event parse error", {
					error: String(err),
				});
			}
		};
		// bgm_command is the Shell-owned path. Keep agent_response for native
		// Rust/legacy producers during the compatibility period.
		// [R6-H7] In MAS / desktop local-bridge mode, Tauri listen() does not receive
		// in-app emitWebEvent("agent_response", ...), so subscribe to the web event bus
		// alongside Tauri listen() and clean up both unsubscribers on unmount.
		const unlistenPs = [
			listen<string>("bgm_command", handleBgmEvent),
			listen<string>("agent_response", handleBgmEvent),
		];
		const unsubWebAgentResponse = !isWebMode()
			? subscribeWebEvent<string>("agent_response", handleBgmEvent)
			: null;
		return () => {
			unsubWebAgentResponse?.();
			Promise.all(unlistenPs).then((unlisteners) => {
				for (const unlisten of unlisteners) unlisten();
			});
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// ── App anchor position ─────────────────────────────────────────────────
	// appPos is always calculated so the portal stays in DOM for CSS animation.
	// FR-UI-FONT-SCALE.3: 가로·세로 모두 창 안으로 가두고, 창 크기나 글자 배율이
	// 바뀌면(음악 막대 폭·높이가 달라진다) 다시 잰다.
	useEffect(() => {
		const updateAppPos = () => {
			if (!playerRef.current) {
				setAppPos(null);
				return;
			}
			const rect = playerRef.current.getBoundingClientRect();
			// CSS .bgm-yt-app 의 width(380px)와 반드시 같은 값 — 어긋나면 우측 정렬 계산이 밀린다.
			const APP_W = Math.min(380, Math.max(240, window.innerWidth - 16));
			// Right-align app to player's right edge, clamp so it doesn't overflow screen
			const maxLeft = Math.max(8, window.innerWidth - APP_W - 8);
			const safeLeft = Math.max(8, Math.min(rect.right - APP_W, maxLeft));

			const trigger = document.querySelector<HTMLElement>(
				".web-mobile-menu-trigger",
			);
			let triggerBottom = 0;
			if (trigger) {
				const style = getComputedStyle(trigger);
				const r = trigger.getBoundingClientRect();
				if (
					style.display !== "none" &&
					style.visibility !== "hidden" &&
					r.width > 0 &&
					r.height > 0
				) {
					triggerBottom = Math.ceil(r.bottom);
				}
			}

			let top = rect.bottom + 4;
			if (triggerBottom > 0) {
				top = Math.max(top, triggerBottom + 8);
			} else if (rect.bottom <= 0 && window.innerWidth <= 600) {
				top = Math.max(top, 56);
			}

			setAppPos({ top, left: safeLeft });
		};

		updateAppPos();
		if (!appExpanded) return;
		window.addEventListener("resize", updateAppPos);
		window.addEventListener(UI_FONT_SCALE_EVENT, updateAppPos);
		return () => {
				window.removeEventListener("resize", updateAppPos);
			window.removeEventListener(UI_FONT_SCALE_EVENT, updateAppPos);
		};
	}, [appExpanded, ytAppHeight]);

	// ── BGM state persistence ─────────────────────────────────────────────────
	// SoT = 앱 샌드박스 (app-store-protocol). 파일이 없으면 구 config/localStorage
	// 즐겨찾기를 1회 이관한다.
	useEffect(() => {
		void loadBgmLibraryFromSandbox(loadFavs().map(ytVideoToLibraryTrack)).then(
			(state) => {
				libraryRef.current = state;
				setLibrary(state);
			},
		);
		try {
			localStorage.removeItem(FAV_KEY);
		} catch {}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		const cfg = loadConfig();
		if (!cfg) return;
		saveConfig({ ...cfg, bgmVolume: volume });
	}, [volume]);

	useEffect(() => {
		const cfg = loadConfig();
		if (!cfg) return;
		saveConfig({ ...cfg, bgmPlaying: playing });
	}, [playing]);

	// FR-BGM-VIDEO.2 — CSS gate: .app-bg-iframe stays transparent until the
	// active playback is confirmed, so an unconfirmed/failed embed never
	// replaces the user's background with a black frame.
	useEffect(() => {
		document.documentElement.dataset.bgmYoutubeLive = videoLive
			? "true"
			: "false";
		return () => {
			delete document.documentElement.dataset.bgmYoutubeLive;
		};
	}, [videoLive]);

	useEffect(() => {
		document.documentElement.dataset.bgmYoutubeBackground =
			showYoutubeBackground ? "visible" : "hidden";
		const cfg = loadConfig();
		if (cfg)
			saveConfig({
				...cfg,
				bgmYoutubeBackgroundVideo: showYoutubeBackground,
			});
		return () => {
			delete document.documentElement.dataset.bgmYoutubeBackground;
		};
	}, [showYoutubeBackground]);

	useEffect(() => {
		const cfg = loadConfig();
		if (!cfg) return;
		const ytFields =
			source === "youtube" && currentYt
				? {
						bgmYoutubeVideoId: currentYt.id,
						bgmYoutubeTitle: currentYt.title,
						bgmYoutubeChannel: currentYt.channel,
						bgmYoutubeThumbnail: currentYt.thumbnail,
					}
				: {};
		saveConfig({ ...cfg, bgmSource: source, ...ytFields });
	}, [source, currentYt]);

	// Consume only an explicit playback request issued during this app session.
	// Persisted media metadata is never playback authority after a restart.
	useEffect(() => {
		// A chat turn can dispatch the app tool after the chat surface is ready
		// but before this widget's Tauri event listener is attached. The playback
		// authority already holds that request, so recover it instead of leaving a
		// title-only requested state with no iframe.
		const pending = bgmPlayback.current();
		if (pending && !["ended", "error", "timeout"].includes(pending.status)) {
			Logger.debug("BgmPlayer", "recovering pending playback on mount", {
				playbackId: pending.playbackId,
				status: pending.status,
			});
			const catalogItem =
				usesWebAgentCore()
					? searchWebYoutubeCatalog(pending.selected.videoId)[0]
					: undefined;
			const video: YtVideo = {
				id: pending.selected.videoId,
				title: pending.selected.title || catalogItem?.title || "",
				thumbnail:
					catalogItem?.thumbnail ||
					(usesWebAgentCore()
						? `https://i.ytimg.com/vi/${pending.selected.videoId}/hqdefault.jpg`
						: ""),
				duration: String(catalogItem?.duration ?? ""),
				channel: catalogItem?.channel ?? "",
			};
			setPlaybackSnapshot(pending);
			setCurrentYt(video);
			lastYtRef.current = video;
			setSource("youtube");
			if (usesWebAgentCore()) {
				const shouldPlay = pending.status !== "paused";
				setPlaying(shouldPlay);
				setVideoLive(pending.status === "playing");
				if (pending.status === "requested" || pending.status === "loading") {
					resetObservedIframeState(pending.playbackId);
					beginWebStartCheck(pending.playbackId);
				}
			} else {
				setPlaying(false);
				if (pending.status === "requested" || pending.status === "loading") {
					beginPlaybackTimeout(pending.playbackId);
				}
				setVideoLive(pending.status === "playing");
			}
			setBgmVideoUrl(
				youtubeEmbedUrl(
					pending.selected.videoId,
					pending.playbackId,
					captionsRef.current,
				),
			);
			setBackgroundVideoUrl(
				youtubeEmbedUrl(
					pending.selected.videoId,
					pending.playbackId,
					captionsRef.current,
				),
			);
			return;
		}
		const cfg = loadConfig();
		if (cfg?.bgmPlaying) saveConfig({ ...cfg, bgmPlaying: false });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// ── AI context push ───────────────────────────────────────────────────────
	// Provide full BGM state so Naia can control all player features via agent_response events.
	// Supported commands: bgm_youtube_play, bgm_youtube_stop, bgm_youtube_fav_add, bgm_youtube_fav_remove
	useEffect(() => {
		if (!naia) return;
		const observed = toBgmObservedContext(
			playbackSnapshot,
			Date.now(),
			bgmPlayback.queue(),
		);
		naia.pushContext({
			type: "bgm",
			data: {
				source,
				playing: observed.announceTrack,
				playIntentActive: playing,
				volume,
				...observed,
				// YouTube info
				currentVideoId: observed.currentTrack?.videoId ?? null,
				currentTitle:
					source === "youtube"
						? observed.announceTrack
							? (currentYt?.title ?? null)
							: null
						: (localNames[localIndex] ?? null),
				pendingVideoId: observed.pendingTrack?.videoId ?? null,
				pendingTitle:
					source === "youtube"
						? (observed.pendingTrack?.title ?? null)
						: null,
				playbackConfirmationState: observed.announceTrack
					? "confirmed"
					: observed.pendingTrack
						? "confirming"
						: "idle",
				currentChannel: observed.announceTrack
					? (currentYt?.channel ?? null)
					: null,
				isCurrentLiked: currentYt
					? favs.some((f) => f.id === currentYt.id)
					: false,
				likesCount: library.likes.length,
				likesList: library.likes
					.slice(0, 10)
					.map((track) => ({ id: track.id, title: track.title, source: track.source })),
				activePlaylist: activePlaylist
					? {
							id: activePlaylist.id,
							name: activePlaylist.name,
							trackCount: activePlaylist.tracks.length,
							currentIndex: library.currentIndex,
						}
					: null,
				playlists: library.playlists.map((playlist) => ({ id: playlist.id, name: playlist.name, trackCount: playlist.tracks.length })),
				shuffle: library.shuffle,
				repeat: library.repeat,
				libraryQueueLength: library.queue.length,
				recentlyPlayedList: getBgmRecentTracks().map((track) => ({
					id: track.id,
					title: track.title,
					playedAt: track.playedAt,
				})),
				// Local info
				localTrackCount: localTracks.length,
				localTrackIndex: localIndex,
				// Available commands for AI:
				// bgm_youtube_play  { videoId, title } — play a specific video
				// bgm_youtube_stop  — stop playback
				// bgm_youtube_fav_add    — add current track to favorites
				// bgm_youtube_fav_remove — remove current track from favorites
			},
		});
	}, [
		naia,
		source,
		playing,
		volume,
		playbackSnapshot,
		queueVersion,
		currentYt,
		library,
		localNames,
		localIndex,
		localTracks.length,
	]);

	// ── Playback helpers ──────────────────────────────────────────────────────

	function handleYtSelect(
		video: YtVideo,
		requestedPlaybackId?: string,
		options?: { isFallback?: boolean; fallbackCandidates?: readonly YtVideo[] },
	): BgmPlaybackSnapshot {
		if (broadcastingRef.current) {
			setBroadcastNotice(t("broadcast.bgmYoutubeCopyrightNotice"));
		} else {
			setBroadcastNotice(null);
		}
		if (!requestedPlaybackId && !options?.isFallback) {
			cancelRadioDjRecovery();
			clearBgmFallbackCandidates();
			failedVideoIdsRef.current.delete(video.id);
		}
		audioRef.current?.pause();
		const catalogItem =
			usesWebAgentCore()
				? searchWebYoutubeCatalog(video.id)[0]
				: undefined;
		const resolvedVideo: YtVideo = {
			...video,
			title: video.title || catalogItem?.title || "",
			thumbnail:
				video.thumbnail ||
				catalogItem?.thumbnail ||
				(usesWebAgentCore()
					? `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`
					: ""),
			duration: String(video.duration || catalogItem?.duration || ""),
			channel: video.channel || catalogItem?.channel || "",
		};
		const current = bgmPlayback.current();
		const snapshot =
			requestedPlaybackId && current?.playbackId === requestedPlaybackId
				? current
				: bgmPlayback.request({
						videoId: resolvedVideo.id,
						title: resolvedVideo.title,
					});
		if (!requestedPlaybackId && !options?.isFallback && options?.fallbackCandidates?.length) {
			registerBgmFallbackCandidates(
				snapshot.playbackId,
				resolvedVideo.id,
				options.fallbackCandidates,
			);
		}
		resetObservedIframeState(snapshot.playbackId);
		setPlaybackSnapshot(snapshot);
		if (usesWebAgentCore()) {
			beginWebStartCheck(snapshot.playbackId);
		} else {
			beginPlaybackTimeout(snapshot.playbackId);
		}
		setCurrentYt(resolvedVideo);
		lastYtRef.current = resolvedVideo;
		setSource("youtube");
		// Let the controls cancel a pending attempt. The web background waits for playback.
		setPlaying(true);
		setVideoLive(!usesWebAgentCore());
		emitAiInterferenceEvent({
			source: "bgm",
			action: "music_requested",
			summary: "BGM: internal YouTube playback was requested; it is not playing until a later music_started event confirms it.",
		});

		// The playback id makes the URL and React iframe key unique. Selecting the
		// same video again must create a fresh player instead of a Zustand no-op.
		const embedUrl = youtubeEmbedUrl(
			resolvedVideo.id,
			snapshot.playbackId,
			captionsRef.current,
		);
		setBgmVideoUrl(embedUrl);
		setBackgroundVideoUrl(embedUrl);
		setBackgroundMediaType("iframe");
		return snapshot;
	}

	function sendYtCmd(func: string, args: (number | boolean)[] = []) {
		const iframe = document.querySelector(
			".app-bg-iframe",
		) as HTMLIFrameElement | null;
		if (!iframe?.contentWindow) return false;
		// WebView2의 YouTube bridge는 iframe 교체 뒤 listening handshake가
		// 유실될 수 있다. 모든 transport 명령 직전에 다시 활성화한다.
		iframe.contentWindow.postMessage(
			JSON.stringify({ event: "listening" }),
			"*",
		);
		iframe.contentWindow.postMessage(
			JSON.stringify({ event: "command", func, args }),
			"*",
		);
		return true;
	}

	// Coordinate YouTube & local BGM with avatar/TTS speaking:
	// - Mobile: pause during voice to prevent OS audio-focus conflict, then resume.
	// - Desktop: duck volume during voice, then restore userVolume (and resume
	//   YouTube iframe if the browser/OS paused it during TTS, #900).
	// - Always respect manual stop latch (`manuallyStoppedPlaybackRef`).
	useEffect(() => {
		const wasSpeaking = wasAvatarSpeakingRef.current;
		wasAvatarSpeakingRef.current = isAvatarSpeaking;
		if (!isAvatarSpeaking && !wasSpeaking) return;

		const isMobile = isMobileWebRuntime();
		const manuallyStopped = manuallyStoppedPlaybackRef.current !== null;
		const decision = computeBgmVoiceAction({
			isPlaying: playing,
			manuallyStopped,
			userVolume: volumeRef.current,
			isAvatarSpeaking,
			isVoiceListening: false,
			isMobile,
			wasPausedForVoice: pausedForVoiceRef.current,
			wasDuckedForVoice: duckedForVoiceRef.current,
		});

		if (decision.action === "pause_for_voice") {
			pausedForVoiceRef.current = true;
			duckedForVoiceRef.current = false;
			if (source === "youtube") {
				sendYtCmd("pauseVideo");
			} else {
				audioRef.current?.pause();
			}
			return;
		}

		if (decision.action === "duck") {
			duckedForVoiceRef.current = true;
			pausedForVoiceRef.current = false;
			if (source === "youtube") {
				sendYtCmd("setVolume", [Math.round(decision.targetVolume * 100)]);
			} else if (audioRef.current) {
				audioRef.current.volume = decision.targetVolume;
			}
			return;
		}

		if (decision.action === "resume_after_voice") {
			pausedForVoiceRef.current = false;
			if (source === "youtube") {
				sendYtCmd("playVideo");
			} else {
				audioRef.current?.play().catch(() => {});
			}
			return;
		}

		if (decision.action === "restore_volume") {
			duckedForVoiceRef.current = false;
			if (source === "youtube") {
				sendYtCmd("setVolume", [Math.round(decision.targetVolume * 100)]);
				if (playing && !manuallyStopped) {
					sendYtCmd("playVideo");
				}
			} else if (audioRef.current) {
				audioRef.current.volume = decision.targetVolume;
			}
			return;
		}

		if (
			wasSpeaking &&
			!isAvatarSpeaking &&
			source === "youtube" &&
			playing &&
			!manuallyStopped
		) {
			sendYtCmd("playVideo");
		}
	}, [isAvatarSpeaking, playing, source]);

	function beginWebResume(current: BgmPlaybackSnapshot) {
		setPlaying(true);
		if (current.status === "playing") return;
		observedIframeStateRef.current.lastCurrentTime = null;
		observePlayback("loading", { playbackId: current.playbackId });
		beginWebStartCheck(current.playbackId);
	}

	function stopAndDismissMobileYoutube() {
		pausedForVoiceRef.current = false;
		duckedForVoiceRef.current = false;
		manuallyStoppedPlaybackRef.current =
			bgmPlayback.current()?.playbackId ?? null;
		clearPlaybackTimeout();
		clearWebStartCheck();
		pendingNullTerminalRef.current = null;
		observedIframeStateRef.current.requerySentForPending = false;
		youtubeHandshakeRef.current.stop();
		sendYtCmd("stopVideo");
		setPlaying(false);
		setVideoLive(false);
		setYoutubeNotice(null);
		observePlayback("paused");
		setBgmVideoUrl("");
	}

	function togglePlay() {
		if (source === "youtube") {
			if (playing) {
				pausedForVoiceRef.current = false;
				duckedForVoiceRef.current = false;
				manuallyStoppedPlaybackRef.current =
					bgmPlayback.current()?.playbackId ?? null;
				clearPlaybackTimeout();
				clearWebStartCheck();
				pendingNullTerminalRef.current = null;
				observedIframeStateRef.current.requerySentForPending = false;
				youtubeHandshakeRef.current.stop();
				if (sendYtCmd("stopVideo") || usesWebAgentCore()) {
					// iframe 이벤트가 늦거나 누락돼도 버튼이 다시 재생 상태로
					// 즉시 바뀌도록 사용자 의도를 낙관적으로 반영한다.
					setPlaying(false);
					setVideoLive(false);
					observePlayback("paused");
					if (isMobileOrPortraitRef.current) {
						setBgmVideoUrl("");
					}
				}
			} else {
				const iframe = document.querySelector(
					".app-bg-iframe",
				) as HTMLIFrameElement | null;
				const current = bgmPlayback.current();
				if (!iframe) {
					// No iframe yet (restored from config, or nothing chosen yet).
					// R31: never flip to "playing" without loading a real track —
					// resume the current/last song, else the playlist, else (web)
					// the first catalog song.
					const resume = pickYoutubeStartTrack(currentYt, lastYtRef.current);
					if (resume) {
						handleYtSelect(resume);
					} else if (!playNext() && usesWebAgentCore()) {
						const first = webCatalogStartTrack(WEB_YOUTUBE_CATALOG);
						if (first) handleYtSelect(first);
					}
				} else if (
					usesWebAgentCore() &&
					currentYt &&
					(current?.status === "timeout" ||
						current?.status === "error" ||
						!((observedIframeStateRef.current.lastCurrentTime ?? 0) > 0))
				) {
					// R31: the player never started this song — resuming it is
					// pointless, so load it again as a fresh attempt.
					handleYtSelect(currentYt);
				} else {
					// A prior manual stop leaves this latch set so a stale PLAYING
					// event left over from that stopVideo doesn't resurrect playback.
					// This new resume is deliberate, so the latch must not keep
					// treating the state=1 event it is about to cause as stale —
					// otherwise the handler immediately re-sends stopVideo and the
					// button can never leave "stopped" again (#614).
					manuallyStoppedPlaybackRef.current = null;
					if (sendYtCmd("playVideo")) {
						if (usesWebAgentCore() && current) {
							beginWebResume(current);
						} else {
							setPlaying(true);
							setVideoLive(true);
						}
					}
				}
			}
			return;
		}
		const audio = audioRef.current;
		if (!audio) return;
		if (playing) {
			pausedForVoiceRef.current = false;
			duckedForVoiceRef.current = false;
			audio.pause();
			audio.currentTime = 0;
			setPlaying(false);
		} else {
			if (localTracks.length > 0 && !audio.src) {
				audio.src = localTracks[localIndex];
			}
			maybeAttachLocalAudioToBroadcastContext(audio);
			audio
				.play()
				.then(() => setPlaying(true))
				.catch(() => {});
		}
	}

	function playLocalAt(idx: number, titleOverride?: string) {
		const tracks = localTracksRef.current;
		const names = localNamesRef.current;
		const paths = localPathsRef.current;
		if (tracks.length === 0 || !tracks[idx]) return;
		cancelRadioDjRecovery();
		youtubeHandshakeRef.current.stop();
		resetObservedIframeState(null);
		const title =
			titleOverride ||
			names[idx] ||
			paths[idx]?.split(/[\\/]/).pop() ||
			"local";
		const identity = paths[idx] ? `local:${paths[idx]}` : tracks[idx];
		const snapshot = bgmPlayback.request({
			videoId: identity,
			title,
		});
		setPlaybackSnapshot(snapshot);
		setSource("local");
		setBgmTrackUrl(tracks[idx]);
		setLocalIndex(idx);
		// Drop the YouTube layer when switching to local
		setBgmVideoUrl("");
		emitAiInterferenceEvent({
			source: "bgm",
			action: "music_changed",
			summary: `BGM: ${t("bgm.localBgm")} "${title}"`,
		});
		const audio = audioRef.current;
		if (!audio) {
			observePlayback("error", {
				playbackId: snapshot.playbackId,
				reason: "local_audio_element_missing",
			});
			return;
		}
		audio.src = tracks[idx];
		maybeAttachLocalAudioToBroadcastContext(audio);
		void audio
			.play()
			.then(() => {
				setPlaying(true);
				observePlayback("playing", { playbackId: snapshot.playbackId });
			})
			.catch(() => {
				setPlaying(false);
				observePlayback("error", {
					playbackId: snapshot.playbackId,
					reason: "local_play_failed",
				});
			});
	}

	function playLibraryTrack(track: BgmLibraryTrack, index: number, playlistId: string) {
		updateLibrary((state) => ({ ...state, activePlaylistId: playlistId, currentIndex: index }));
		if (track.source === "youtube") {
			const video = libraryTrackToYtVideo(track);
			if (video) handleYtSelect(video);
			return;
		}
		const paths = localPathsRef.current;
		const exact = track.path ? paths.indexOf(track.path) : -1;
		const fileName = track.path?.split(/[\\/]/).pop()?.toLocaleLowerCase();
		const fallback = exact >= 0 ? exact : paths.findIndex((path) => path.split(/[\\/]/).pop()?.toLocaleLowerCase() === fileName);
		if (fallback >= 0) {
			playLocalAt(fallback, track.title);
			return;
		}
		// Restored metadata may outlive a local file. Keep the player usable by
		// connecting to the first bundled/default naia-settings BGM when present.
		if (paths.length > 0) playLocalAt(0, track.title);
	}

	function handleLocalEnded() {
		if (!playing) return;
		if (playNext()) return;
		const tracks = localTracksRef.current;
		if (source !== "local" || tracks.length === 0) return;
		const excluded = new Set(loadConfig()?.bgmLocalLoopExclude ?? []);
		const eligible = tracks.map((_, index) => index).filter((index) =>
			!excluded.has(localPathsRef.current[index]?.split(/[\\/]/).pop() ?? ""),
		);
		const order = eligible.length > 0 ? eligible : tracks.map((_, index) => index);
		const current = tracks.indexOf(bgmTrackUrl);
		const next = order.find((index) => index > current) ?? order[0];
		Logger.debug("BgmPlayer", "local playlist ended", { current, next, trackCount: tracks.length });
		playLocalAt(next);
	}

	function playNext(): boolean {
		const state = libraryRef.current;
		if (state.queue.length > 0) {
			const [track, ...queue] = state.queue;
			updateLibrary((current) => ({ ...current, queue }));
			playLibraryTrack(track, state.currentIndex, state.activePlaylistId ?? activePlaylist.id);
			return true;
		}
		const nextIndex = nextPlaylistIndex(state, 1);
		const playlist = state.playlists.find((item) => item.id === state.activePlaylistId);
		if (!playlist || nextIndex < 0) return false;
		playLibraryTrack(playlist.tracks[nextIndex], nextIndex, playlist.id);
		return true;
	}

	function playPrev() {
		const state = libraryRef.current;
		const prevIndex = nextPlaylistIndex(state, -1);
		const playlist = state.playlists.find((item) => item.id === state.activePlaylistId);
		if (playlist && prevIndex >= 0) playLibraryTrack(playlist.tracks[prevIndex], prevIndex, playlist.id);
	}

	playNextRef.current = playNext;
	playPrevRef.current = playPrev;
	playLibraryTrackRef.current = playLibraryTrack;

	// ── Search ────────────────────────────────────────────────────────────────

	async function doSearch(q: string) {
		if (!q.trim()) return;
		setSearching(true);
		setSearchError(null);
		setYtView("search");
		try {
			const results = await ytSearch(q);
			setSearchResults(results);
		} catch (err) {
			const msg = String(err);
			const lower = msg.toLowerCase();
			Logger.warn("BgmPlayer", "yt search unavailable", { error: msg });
			// Connection refused / WebKit "Load failed" → local agent helper not reachable
			if (
				lower.includes("failed to fetch") ||
				lower.includes("load failed") ||
				lower.includes("econnrefused") ||
				lower.includes("fetch")
			) {
				setSearchError(t("bgm.agentUnavailable"));
			} else {
				setSearchError(`${t("bgm.searchError")}: ${msg}`);
			}
		} finally {
			setSearching(false);
		}
	}

	async function loadCategory(query: string) {
		setSearchQuery(query);
		await doSearch(query);
	}

	// ── Likes and playlists ───────────────────────────────────────────────────

	function isFav(id: string) {
		return favs.some((f) => f.id === id);
	}

	function toggleFav(video: YtVideo) {
		updateLibrary((state) => toggleBgmLike(state, ytVideoToLibraryTrack(video)));
	}

	function addToActivePlaylist(track: BgmLibraryTrack) {
		const playlistId = libraryRef.current.activePlaylistId ?? libraryRef.current.playlists[0]?.id;
		if (!playlistId) return;
		updateLibrary((state) => addTrackToPlaylist(state, playlistId, track));
	}

	function addCurrentToPlaylist() {
		if (source === "youtube" && currentYt) addToActivePlaylist(ytVideoToLibraryTrack(currentYt));
		if (source === "local" && localPaths[localIndex]) addToActivePlaylist(localLibraryTrack(localPaths[localIndex], localNames[localIndex]));
	}

	function toggleCurrentLike() {
		if (source === "youtube" && currentYt) toggleFav(currentYt);
		if (source === "local" && localPaths[localIndex]) updateLibrary((state) => toggleBgmLike(state, localLibraryTrack(localPaths[localIndex], localNames[localIndex])));
	}

	const currentLibraryTrack = source === "youtube" && currentYt
		? ytVideoToLibraryTrack(currentYt)
		: source === "local" && localPaths[localIndex]
			? localLibraryTrack(localPaths[localIndex], localNames[localIndex])
			: null;
	const currentLiked = currentLibraryTrack
		? library.likes.some((track) => trackIdentity(track) === trackIdentity(currentLibraryTrack))
		: false;

	// ── Track name display ────────────────────────────────────────────────────

	const trackLabel =
		source === "youtube"
			? (currentYt?.title ?? t("bgm.defaultYouTubeTrack"))
			: (localNames[localIndex] ?? t("bgm.localBgm"));

	// Always scroll when playing (so AI-triggered tracks with short titles also marquee)
	const isScrolling = playing || trackLabel.length > MARQUEE_THRESHOLD;

	// FR-RADIO-DJ.5 — `data-bgm-current-title` above is only the request receipt:
	// it is filled the moment a play command is accepted. This one is what a DJ
	// may say out loud. It runs the same announce gate the agent context uses
	// (`toBgmObservedContext`), so a requested-but-not-yet-playing track has no
	// announceable title at all. #557 restored it so the native radio queue E2E
	// can observe the receipt/announcement boundary again.
	const announceableTitle =
		toBgmObservedContext(playbackSnapshot).currentTrack?.title ?? "";

	const repeatLabel = t(library.repeat === "one" ? "bgm.repeatOne" :
		library.repeat === "all" ? "bgm.repeatAll" : "bgm.repeatOff");
	const shuffleButton = (
		<button
			data-track-id="web.bgm-player.shuffle"
			type="button"
			className={library.shuffle ? "bgm-btn bgm-control--on" : "bgm-btn"}
			data-usage-event="bgm-player.button-13.click"
			onClick={() => updateLibrary((state) => ({ ...state, shuffle: !state.shuffle }))}
			title={t("bgm.shuffle")}
			aria-label={t("bgm.shuffle")}
			aria-pressed={library.shuffle}
		>
			<MusicShuffleIcon />
		</button>
	);
	const repeatButton = (
		<button
			data-track-id="web.bgm-player.repeat"
			type="button"
			className={library.repeat === "off" ? "bgm-btn" : "bgm-btn bgm-control--on"}
			data-usage-event="bgm-player.button-14.click"
			onClick={() => updateLibrary((state) => ({
				...state,
				repeat: state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off",
			}))}
			title={repeatLabel}
			aria-label={repeatLabel}
			aria-pressed={library.repeat !== "off"}
		>
			<MusicRepeatIcon one={library.repeat === "one"} />
		</button>
	);

	// ── Render ────────────────────────────────────────────────────────────────

	return (
		<div
			className="bgm-player" data-standalone={standalone}
			ref={playerRef}
			data-bgm-playback-status={playbackSnapshot?.status ?? "idle"}
			data-bgm-local-count={localTracks.length}
			data-bgm-current-title={playbackSnapshot?.selected.title ?? ""}
			data-bgm-announced-title={announceableTitle}
			data-bgm-queue-length={bgmPlayback.queue().length}
			data-bgm-current-time={playbackSnapshot?.currentTime ?? ""}
			data-bgm-duration={playbackSnapshot?.duration ?? ""}
		>
			<audio
				ref={audioRef}
				loop={source === "local" && localTracks.length <= 1}
				onEnded={handleLocalEnded}
				onError={() => setPlaying(false)}
			>
				<track kind="captions" />
			</audio>
			{youtubeNotice && !playing && (
				<div className="bgm-yt-notice" role="status" aria-live="polite">
					<span>{youtubeNotice}</span>
					<button
						type="button"
						className="bgm-yt-notice-close"
						onClick={() => setYoutubeNotice(null)}
						aria-label={t("bgm.close")}
						title={t("bgm.close")}
					>
						<MusicCloseIcon />
					</button>
				</div>
			)}

			{/* ── Compact bar ── */}
			<div
				className="bgm-player-controls"
				role="group"
				tabIndex={0}
				aria-label={t("bgm.keyboardHelp")}
				title={t("bgm.keyboardHelp")}
				onKeyDown={(event) => {
					if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
					switch (event.key.toLowerCase()) {
						case " ":
						case "k":
							togglePlay();
							break;
						case "arrowleft":
						case "arrowright": {
							const delta = event.key === "ArrowLeft" ? -5 : 5;
							if (source === "youtube") {
								const pending = keyboardSeekTargetRef.current;
								const current = pending && Date.now() < pending.expiresAt
									? pending.time
									: observedIframeStateRef.current.lastCurrentTime ?? playbackSnapshot?.currentTime;
								if (current != null) {
									const duration = observedIframeStateRef.current.lastDuration ?? Infinity;
									const target = Math.max(0, Math.min(duration, current + delta));
									if (sendYtCmd("seekTo", [target, true])) keyboardSeekTargetRef.current = { time: target, expiresAt: Date.now() + 1500 };
								}
							} else if (audioRef.current) {
								audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime + delta);
							}
							break;
						}
						case "arrowup":
						case "arrowdown":
							setVolume((value) => Math.max(0, Math.min(1, Math.round((value + (event.key === "ArrowUp" ? 0.05 : -0.05)) * 100) / 100)));
							break;
						case "n": playNext(); break;
						case "p": playPrev(); break;
						default: return;
					}
					event.preventDefault();
				}}
			>
				{/* Fixed BGM icon — pulses when playing */}
				<button data-track-id="web.bgm-player.widget"
					type="button"
					className={`bgm-icon${playing ? " bgm-icon--playing" : ""}`}
					title={t("bgm.appToggleTitle")}
					aria-label={t("bgm.appToggleTitle")}
					aria-expanded={appExpanded}
					data-testid="music-widget" data-usage-event="bgm-player.set-app-expanded-1.click"
					onClick={() => setAppExpanded(standalone ? true : (v) => !v)}
				>
					<MusicNoteIcon />
				</button>

				<div className="bgm-player-sep" />

				<button
					type="button"
					className="bgm-btn"
					data-usage-event="bgm-player.button-2.click"
					onClick={playPrev}
					title={t("bgm.prev")}
					aria-label={t("bgm.prev")}
				>
					<ActionArt name="next" size={32} mirror><MusicPrevIcon /></ActionArt>
				</button>
				<button
					type="button"
					className="bgm-btn bgm-btn--play"
					data-usage-event="bgm-player.toggle-play-3.click"
					onClick={togglePlay}
					title={playing ? t("bgm.stop") : t("bgm.play")}
					aria-label={playing ? t("bgm.stop") : t("bgm.play")}
				>
					{playing ? <MusicStopIcon /> : <ActionArt name="play" size={32}><MusicPlayIcon /></ActionArt>}
				</button>
				<button
					type="button"
					className="bgm-btn"
					data-usage-event="bgm-player.button-4.click"
					onClick={playNext}
					title={t("bgm.next")}
					aria-label={t("bgm.next")}
				>
					<ActionArt name="next" size={32}><MusicNextIcon /></ActionArt>
				</button>
				<button
					type="button"
					className={`bgm-btn${currentLiked ? " bgm-like--on" : ""}`}
					data-usage-event="bgm-player.toggle-current-like-5.click"
					onClick={toggleCurrentLike}
					disabled={!currentLibraryTrack}
					title={currentLiked ? t("bgm.favRemove") : t("bgm.favAdd")}
					aria-label={currentLiked ? t("bgm.favRemove") : t("bgm.favAdd")}
				>
					<MusicHeartIcon filled={currentLiked} />
				</button>
				<button
					type="button"
					className="bgm-btn"
					data-usage-event="bgm-player.button-6.click"
					onClick={addCurrentToPlaylist}
					disabled={!currentLibraryTrack}
					title={t("bgm.addToPlaylist")}
					aria-label={t("bgm.addToPlaylist")}
				>
					<MusicPlusIcon />
				</button>

				{/* Track name — fixed width, marquee when long, click to toggle app */}
				<button data-track-id="web.bgm-player.expand"
					type="button"
					className={`bgm-track-name bgm-track-toggle${appExpanded ? " bgm-track-name--open" : ""}`}
					title={appExpanded ? t("bgm.close") : t("bgm.appToggleTitle")}
					aria-label={`${t("bgm.appToggleTitle")}: ${trackLabel}`}
					aria-expanded={appExpanded}
					data-usage-event="bgm-player.set-app-expanded-7.click"
					onClick={() => setAppExpanded(standalone ? true : (v) => !v)}
				>
					{isScrolling ? (
						<span className="bgm-track-name__scroll">
							<span>{trackLabel}&nbsp;&nbsp;&nbsp;&nbsp;</span>
							<span>{trackLabel}&nbsp;&nbsp;&nbsp;&nbsp;</span>
						</span>
					) : (
						trackLabel
					)}
				</button>

				<input
					type="range"
					className="bgm-volume"
					min={0}
					max={1}
					step={0.05}
					value={volume}
					onChange={(e) => {
						const nextVolume = Number(e.target.value);
						setVolume(nextVolume);
						recordRadioDjLabEvent("bgm.volume", { volume: nextVolume });
					}}
					title={t("bgm.volume")}
					aria-label={t("bgm.volume")}
				/>
			</div>

			{/* ── Unified BGM app — always in DOM when anchor ready, hidden via CSS ── */}
			{(standalone ? musicHost : appPos) &&
				createPortal(
					<>
						{!standalone && appExpanded && (
							<div
								className="bgm-yt-backdrop"
								data-testid="bgm-backdrop"
								aria-hidden="true"
								onClick={() => setAppExpanded(false)}
							/>
						)}
						<div
							className={standalone ? "music-app-screen" : "bgm-yt-app" + (appExpanded ? "" : " bgm-yt-app--hidden")}
							// R28: the collapsed panel is invisible (opacity 0, scaleY 0) but
							// stays mounted; keep its ~30 controls (e.g. the captions
							// checkbox) out of the Tab order and the accessibility tree
							// until the user opens it.
							{...(appExpanded ? {} : { inert: "", "aria-hidden": true })}
							style={standalone || !appPos ? undefined : {
								position: "fixed",
								top: appPos.top,
								left: appPos.left,
								maxWidth: "calc(100vw - 16px)",
								zIndex: 10001,
								height: effectiveYtAppHeight,
							}}
						>
						{standalone && (
							<>
								<header className="music-app-heading">
									<button data-track-id="web.bgm-player.close" type="button" data-testid="music-app-back" aria-label={t("bgm.close")} onClick={() => setAppExpanded(false)}>
										<MusicBackIcon />
									</button>
									<h2>{t("webHome.musicLabel")}</h2>
								</header>
								<section className="music-deck">
									<div className="music-art"><MusicNoteIcon width="46" height="46" /></div>
									<div className="music-current">
										<strong>{currentLibraryTrack ? trackLabel : t("webHome.musicLabel")}</strong>
										<div className="music-controls">
											<div className="music-transport" role="group" aria-label={t("bgm.playbackControls")}>
												{shuffleButton}
												<button data-track-id="web.bgm-player.previous" type="button" onClick={playPrev} aria-label={t("bgm.prev")}><ActionArt name="next" size={32} mirror><MusicPrevIcon /></ActionArt></button>
												<button data-track-id="web.bgm-player.toggle-play" type="button" onClick={togglePlay} aria-label={playing ? t("bgm.stop") : t("bgm.play")} data-testid="music-toggle">
													{playing ? <MusicStopIcon /> : <ActionArt name="play" size={32}><MusicPlayIcon /></ActionArt>}
												</button>
												<button data-track-id="web.bgm-player.next" type="button" onClick={playNext} aria-label={t("bgm.next")}><ActionArt name="next" size={32}><MusicNextIcon /></ActionArt></button>
												{repeatButton}
											</div>
											<div className="music-extras">
												<button data-track-id="web.bgm-player.favourite" type="button" disabled={!currentLibraryTrack} onClick={toggleCurrentLike} aria-pressed={currentLiked}
													aria-label={t(currentLiked ? "bgm.favRemove" : "bgm.favAdd")}><MusicHeartIcon filled={currentLiked} /></button>
												<button data-track-id="web.bgm-player.add-current" type="button" onClick={addCurrentToPlaylist} disabled={!currentLibraryTrack} aria-label={t("bgm.addToPlaylist")}><MusicPlusIcon /></button>
												<input type="range" min={0} max={1} step={0.05} value={volume}
													onChange={(event) => setVolume(Number(event.target.value))} aria-label={t("bgm.volume")} />
											</div>
										</div>
									</div>
								</section>
							</>
						)}
						{/* Mode tab header — discreet source switch: Y뮤직 (online) vs 내 음악 (local) */}
						<div className="bgm-app-header">
							<div className="bgm-app-tabs bgm-source-switch" role="group" aria-label={t("bgm.appToggleTitle")}>
								<button
									type="button"
									aria-pressed={appTab === "youtube"}
									className={`bgm-app-tab${appTab === "youtube" ? " bgm-app-tab--active" : ""}`}
									data-usage-event="bgm-player.set-app-tab-8.click"
									onClick={() => setAppTab("youtube")}
								>
									{t("bgm.tabOnline")}
								</button>
								<button
									type="button"
									aria-pressed={appTab === "local"}
									className={`bgm-app-tab${appTab === "local" ? " bgm-app-tab--active" : ""}`}
									data-usage-event="bgm-player.set-app-tab-9.click"
									onClick={() => setAppTab("local")}
								>
									{t("bgm.tabLocal")}
								</button>
								<button
									type="button"
									aria-pressed={appTab === "playlists"}
									className={`bgm-app-tab${appTab === "playlists" ? " bgm-app-tab--active" : ""}`}
									data-usage-event="bgm-player.set-app-tab-10.click"
									onClick={() => setAppTab("playlists")}
								>
									{t("bgm.tabPlaylists")}
								</button>
							</div>
							{!standalone && <button data-track-id="web.bgm-player.close-playlist"
								type="button"
								className="bgm-app-close"
								data-usage-event="bgm-player.set-app-expanded-11.click"
								onClick={() => setAppExpanded(false)}
								title={t("bgm.close")}
								aria-label={t("bgm.close")}
							>
								<MusicCloseIcon />
							</button>}
						</div>

						{broadcastNotice && (
							<div
								className="bgm-yt-status"
								data-testid="bgm-broadcast-youtube-notice"
								role="status"
							>
								{broadcastNotice}
							</div>
						)}
						<div className="bgm-playlist-toolbar">
							<select
								aria-label={t("bgm.tabPlaylists")}
								value={activePlaylist?.id ?? ""}
								data-usage-event="bgm-player.select-12.select"
								onChange={(event) => updateLibrary((state) => ({ ...state, activePlaylistId: event.target.value, currentIndex: -1 }))}
							>
								{library.playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.id === "default" && playlist.name === "My Playlist" ? t("design.myPlaylist") : playlist.name}</option>)}
							</select>
							{!standalone && <>{shuffleButton}{repeatButton}</>}
						</div>

						{/* ── YouTube tab ── */}
						{appTab === "youtube" && (
							<>
								<div className="bgm-yt-options">
									<label className="bgm-yt-background-option">
										<input
											type="checkbox"
											data-ui-control={standalone ? "switch" : undefined}
											checked={showYoutubeBackground}
											data-usage-event="bgm-player.set-show-youtube-background-15.select"
											onChange={(event) =>
												setShowYoutubeBackground(event.target.checked)
											}
										/>
										{t("bgm.showBackgroundVideo")}
									</label>
									<label
										className="bgm-yt-captions-option"
										data-bgm-captions-toggle=""
									>
										<input
											type="checkbox"
											data-ui-control={standalone ? "switch" : undefined}
											checked={captionsEnabled}
											data-usage-event="bgm-player.main-merge-1.select" onChange={(event) => {
												const next = event.target.checked;
												captionsRef.current = next;
												void patchUiPreferences({
													[UI_PREFERENCE_KEYS.youtubeCaptions]: next,
												});
												applyCaptions(next);
											}}
										/>
										{t("bgm.showCaptions")}
									</label>
								</div>
								{youtubeNotice && !playing && (
									<div
										className="bgm-yt-status bgm-yt-status--mobile-hint"
										data-testid="bgm-youtube-panel-notice"
										role="status"
									>
										{youtubeNotice}
									</div>
								)}
								{mobileYtDockMode === "panel" && (
									<div
										ref={mobileYtSlotRef}
										className="bgm-mobile-yt-slot"
										data-testid="bgm-mobile-yt-slot"
									/>
								)}
								<div className="bgm-yt-tabs" role="group" aria-label={t("bgm.tabOnline")}>
									<button
										type="button"
										aria-pressed={ytView === "categories"}
										className={`bgm-yt-tab${ytView === "categories" ? " bgm-yt-tab--active" : ""}`}
										data-track-id="web.bgm-player.tab-genres"
										data-usage-event="bgm-player.set-yt-view-16.click"
										onClick={() => setYtView("categories")}
									>
										{t("bgm.tabGenres")}
									</button>
									<button
										type="button"
										aria-pressed={ytView === "search"}
										className={`bgm-yt-tab${ytView === "search" ? " bgm-yt-tab--active" : ""}`}
										data-track-id="web.bgm-player.tab-search"
										data-usage-event="bgm-player.set-yt-view-17.click"
										onClick={() => setYtView("search")}
									>
										{t("bgm.tabSearch")}
									</button>
									<button
										type="button"
										aria-pressed={ytView === "likes"}
										className={`bgm-yt-tab${ytView === "likes" ? " bgm-yt-tab--active" : ""}`}
										data-track-id="web.bgm-player.tab-likes"
										data-usage-event="bgm-player.set-yt-view-18.click"
										onClick={() => setYtView("likes")}
									>
										{t("bgm.tabFavorites")}{" "}
										{favs.length > 0 && `(${favs.length})`}
									</button>
								</div>

								{ytView === "categories" && (
									<div className="bgm-yt-categories">
										{CATEGORIES.map((cat) => (
											<button
												key={cat.id}
												type="button"
												className="bgm-yt-cat-btn"
												data-usage-event="bgm-player.button-19.click"
												onClick={() => loadCategory(cat.query)}
											>
												{standalone && <GenreGlyph id={cat.id} />}<span>{t(cat.labelKey)}</span>
											</button>
										))}
									</div>
								)}

								{ytView === "search" && (
									<div className="bgm-yt-list">
										<form
											className="bgm-yt-search-row"
											data-usage-event="bgm-player.form-20.submit"
											onSubmit={(e) => {
												e.preventDefault();
												doSearch(searchQuery);
											}}
										>
											<input
												type="text"
												className="bgm-yt-search-input"
												aria-label={t("bgm.searchPlaceholder")}
												placeholder={t("bgm.searchPlaceholder")}
												value={searchQuery}
												onChange={(e) => setSearchQuery(e.target.value)}
											/>
											<button data-track-id="web.bgm-player.search"
												type="submit"
												className="bgm-btn"
												disabled={searching} aria-label={t(searching ? "bgm.searching" : "discover.search")}
											>
												<ActionArt name="search" size={28}><MusicSearchIcon /></ActionArt>
											</button>
										</form>

										{searching && (
											<div className="bgm-yt-status">{t("bgm.searching")}</div>
										)}
										{!searching && searchError && (
											<div className="bgm-yt-status bgm-yt-status--error">
												{searchError}
											</div>
										)}
										{!searching &&
											!searchError &&
											searchResults.length === 0 && (
												<div className="bgm-yt-status">
													{t("bgm.noResults")}
												</div>
											)}
										{searchResults.map((v) => (
											<YtTrackRow
												key={v.id}
												video={v}
												loading={false}
												playing={currentYt?.id === v.id && playing}
												fav={isFav(v.id)}
												onPlay={() =>
													handleYtSelect(v, undefined, {
														fallbackCandidates: searchResults,
													})
												}
												onFav={() => toggleFav(v)}
												onAdd={() => addToActivePlaylist(ytVideoToLibraryTrack(v))}
											/>
										))}
									</div>
								)}

								{ytView === "likes" && (
									<div className="bgm-yt-list">
										{favs.length === 0 && (
											<div className="bgm-yt-status">{t("bgm.favEmpty")}</div>
										)}
										{favs.map((v) => (
											<YtTrackRow
												key={v.id}
												video={v}
												loading={false}
												playing={currentYt?.id === v.id && playing}
												fav={true}
												onPlay={() =>
													handleYtSelect(v, undefined, {
														fallbackCandidates: favs,
													})
												}
												onFav={() => toggleFav(v)}
												onAdd={() => addToActivePlaylist(ytVideoToLibraryTrack(v))}
											/>
										))}
									</div>
								)}

							</>
						)}

						{appTab === "playlists" && (
									<div className="bgm-playlists">
										<form className="bgm-playlist-create" data-usage-event="bgm-player.set-new-playlist-name-21.submit" onSubmit={(event) => {
											event.preventDefault();
											updateLibrary((state) => createPlaylist(state, newPlaylistName));
											setNewPlaylistName("");
										}}>
											<input aria-label={t("bgm.newPlaylist")} value={newPlaylistName} onChange={(event) => setNewPlaylistName(event.target.value)} placeholder={t("bgm.newPlaylist")} />
											<button data-track-id="web.bgm-player.add-track" type="submit" className="bgm-btn" aria-label={t("discover.create")}><MusicPlusIcon /></button>
										</form>
										{activePlaylist?.tracks.length === 0 && <div className="bgm-yt-status">{t("bgm.playlistEmpty")}</div>}
										<div className="bgm-yt-list">
											{activePlaylist?.tracks.map((track, index) => (
												<div
													key={`${track.id}-${index}`}
													className={`bgm-yt-row bgm-playlist-row${library.currentIndex === index ? " bgm-yt-row--playing" : ""}${dragOverTrackIndex === index && dragTrackIndex !== null && dragTrackIndex !== index ? " bgm-playlist-row--drop" : ""}${dragTrackIndex === index ? " bgm-playlist-row--dragging" : ""}`}
													data-track-index={index}
												>
													<span
													className="bgm-drag-handle"
													title={t("bgm.dragToReorder")}
													aria-hidden="true"
													onPointerDown={(event) => {
														event.preventDefault();
														dragOverRef.current = index;
														setDragOverTrackIndex(index);
														setDragTrackIndex(index);
													}}
												><svg aria-hidden="true" width="17" height="20" viewBox="0 0 16 20" fill="currentColor">{[4,12].flatMap(x => [4,10,16].map(y => <circle key={x*20+y} cx={x} cy={y} r="1.6" />))}</svg></span>
													<button type="button" className="bgm-playlist-track" data-usage-event="bgm-player.button-22.click" onClick={() => playLibraryTrack(track, index, activePlaylist.id)}>
														<span>{track.source === "youtube" ? <MusicPlayIcon /> : <MusicNoteIcon />}</span>
														<span>{track.title}</span>
													</button>
													<button data-track-id="web.bgm-player.remove-track" type="button" className="bgm-yt-fav-btn" title={t("bgm.removeFromPlaylist")} data-usage-event="bgm-player.remove-track-from-playlist-23.click" onClick={() => updateLibrary((state) => removeTrackFromPlaylist(state, activePlaylist.id, index))}><MusicTrashIcon /></button>
												</div>
											))}
										</div>
									</div>
								)}

						{/* ── Local tab ── */}
						{appTab === "local" && (
							<div className="bgm-yt-list">
								{webLocalImport && (
									<div className="bgm-local-import">
										<input
											ref={localFileInputRef}
											type="file"
											accept="audio/*,.mp3,.m4a,.aac,.ogg,.oga,.opus,.wav,.flac,.weba"
											multiple
											hidden
											data-testid="bgm-local-file-input"
											onChange={(event) => {
												const input = event.currentTarget;
												void importLocalFiles(input.files).finally(() => {
													input.value = "";
												});
											}}
										/>
										<button
											type="button"
											className="bgm-local-import-btn"
											data-testid="bgm-local-upload"
											disabled={localImportBusy}
											onClick={() => localFileInputRef.current?.click()}
										>
											{localImportBusy ? t("bgm.webUploading") : t("bgm.webUpload")}
										</button>
										{localImportMessage && (
											<div
												className={`bgm-yt-status${localImportMessage.error ? " bgm-yt-status--error" : ""}`}
												role={localImportMessage.error ? "alert" : "status"}
												data-testid="bgm-local-import-message"
											>
												{localImportMessage.text}
											</div>
										)}
									</div>
								)}
								{localTracks.length === 0 && (
									<div className="bgm-yt-status">
										{webLocalImport ? t("bgm.webNoTracks") : t("bgm.noTracks")}
									</div>
								)}
								{localTracks.map((url, idx) => {
									const isActive = source === "local" && localIndex === idx;
									return (
										<div
											key={url}
											className={`bgm-yt-row bgm-local-row${isActive && playing ? " bgm-yt-row--playing" : ""}`}
											data-usage-event="bgm-player.div-24.click"
											onClick={() => playLocalAt(idx)}
											onKeyDown={(e) => e.key === "Enter" && playLocalAt(idx)}
											role="button"
											tabIndex={0}
											title={localNames[idx]}
										>
											<div className="bgm-local-icon">
												{isActive && playing ? <MusicPlayIcon /> : <MusicNoteIcon />}
											</div>
											<div className="bgm-yt-row-info">
												<div className="bgm-yt-row-title">
													{localNames[idx]}
												</div>
											</div>
											<button
												type="button"
												className="bgm-yt-fav-btn"
												title={t("bgm.addToPlaylist")}
					aria-label={t("bgm.addToPlaylist")}
					data-usage-event="bgm-player.stop-propagation-25.click"
												onClick={(event) => {
													event.stopPropagation();
													addToActivePlaylist(localLibraryTrack(localPaths[idx], localNames[idx]));
												}}
											>
												<MusicPlusIcon />
											</button>
											{webLocalImport && (
												<button
													type="button"
													className="bgm-yt-fav-btn"
													title={t("bgm.webRemove")}
													aria-label={`${t("bgm.webRemove")} ${localNames[idx]}`}
													data-testid="bgm-local-remove"
													onClick={(event) => {
														event.stopPropagation();
														void removeLocalFile(localPaths[idx]);
													}}
												>
													<MusicCloseIcon />
												</button>
											)}
										</div>
									);
								})}
							</div>
						)}
						{/* ── Drawer handle — inside app so it moves as one unit, no desync ── */}
						{!standalone && <button data-track-id="web.bgm-player.drawer"
							type="button"
							className="bgm-yt-drawer-handle"
							title={t("bgm.drawerTitle")}
							onPointerDown={(e) => {
								e.currentTarget.setPointerCapture(e.pointerId);
								handleDragRef.current = {
									startY: e.clientY,
									startH: effectiveYtAppHeight,
									moved: false,
								};
								dragHeightRef.current = effectiveYtAppHeight;
							}}
							onPointerMove={(e) => {
								const ref = handleDragRef.current;
								if (!ref) return;
								const delta = e.clientY - ref.startY;
								if (!ref.moved && Math.abs(delta) > DRAWER_HANDLE_DRAG_THRESHOLD_PX) ref.moved = true;
								if (ref.moved) {
									const next = Math.max(
										YT_APP_H_MIN,
											Math.min(YT_APP_H_MAX, ref.startH + delta),
										);
										setYtAppHeight(next);
										dragHeightRef.current = next;
									}
							}}
							onPointerUp={() => {
								const ref = handleDragRef.current;
									handleDragRef.current = null;
									if (!ref?.moved) setAppExpanded(false);
									else
										void patchUiPreferences({
											[UI_PREFERENCE_KEYS.youtubeAppHeight]: dragHeightRef.current,
										});
							}}
							onPointerCancel={() => {
								handleDragRef.current = null;
							}}
						>
							<span className="bgm-yt-drawer-handle__bar" />
							<span className="bgm-yt-drawer-handle__arrow"><ShellIcon name="chevronUp" size={18} /></span>
						</button>}
					</div>
					</>,
					standalone ? musicHost! : document.body,
				)}
			{!standalone && mobileYtDockMode === "mini" &&
				!appExpanded &&
				!settingsOpen &&
				!(nowPlayingCardKey && currentYt && nowPlayingCardShown) &&
				createPortal(
					<div
						className="bgm-mobile-mini-bar"
						data-testid="bgm-mobile-mini-bar"
						role="region"
						aria-label={t("hardkoG1a.bgm.youtubePlayingAria")}
					>
						<div
							className="bgm-mobile-mini-bar__title"
							title={currentYt?.title || t("bgm.tabOnline")}
						>
							{currentYt?.title || t("bgm.tabOnline")}
						</div>
						<div className="bgm-mobile-mini-bar__actions">
							<button
								type="button"
								className="bgm-mobile-mini-bar__btn"
								data-testid="bgm-mobile-mini-open"
								onClick={() => {
									setAppTab("youtube");
									setAppExpanded(true);
								}}
								title={t("bgm.appToggleTitle")}
								aria-label={t("bgm.appToggleTitle")}
							>
								<MusicNoteIcon />
							</button>
							<button
								type="button"
								className="bgm-mobile-mini-bar__btn bgm-mobile-mini-bar__btn--stop"
								data-testid="bgm-mobile-mini-stop"
								onClick={stopAndDismissMobileYoutube}
								title={t("bgm.stop")}
								aria-label={t("bgm.stop")}
							>
								<MusicStopIcon />
							</button>
						</div>
					</div>,
					document.body,
				)}
			{!standalone && nowPlayingCardKey &&
				currentYt &&
				nowPlayingCardShown &&
				!settingsOpen &&
				createPortal(
					<div
						className="bgm-web-now-playing"
						data-testid="bgm-youtube-now-playing"
						role="region"
						aria-label={t("hardkoG1a.bgm.youtubePlayingAria")}
						onPointerEnter={() => setNowPlayingCardHovered(true)}
						onPointerLeave={() => setNowPlayingCardHovered(false)}
						onFocus={() => setNowPlayingCardFocused(true)}
						onBlur={(event) => {
							if (!event.currentTarget.contains(event.relatedTarget)) {
								setNowPlayingCardFocused(false);
							}
						}}
					>
						<div className="bgm-web-now-playing__preview">
							<img
								className="bgm-web-now-playing__thumb"
								src={
									currentYt.thumbnail ||
									`https://i.ytimg.com/vi/${currentYt.id}/hqdefault.jpg`
								}
								alt=""
								onError={(e) => {
									e.currentTarget.style.display = "none";
								}}
							/>
							<span className="bgm-web-now-playing__badge"><MusicPlayIcon /> {t("webHome.musicLabel")}</span>
						</div>
						<div className="bgm-web-now-playing__meta">
							<div
								className="bgm-web-now-playing__title"
								data-testid="bgm-youtube-now-playing-title"
								title={currentYt.title}
							>
								{currentYt.title}
							</div>
							<div className="bgm-web-now-playing__sub">
								{t("hardkoG1a.bgm.youtubePlaying", { channel: currentYt.channel || t("bgm.tabOnline") })}
							</div>
						</div>
						<div className="bgm-web-now-playing__actions">
							<button
								type="button"
								className="bgm-web-now-playing__btn"
								onClick={() => setAppExpanded((prev) => !prev)}
								title={t("bgm.appToggleTitle")}
								aria-label={t("bgm.appToggleTitle")}
							>
								<MusicNoteIcon />
							</button>
							<button
								type="button"
								className="bgm-web-now-playing__btn bgm-web-now-playing__btn--stop"
								data-testid="bgm-web-stop-btn"
								onClick={isMobileOrPortrait ? stopAndDismissMobileYoutube : togglePlay}
								title={t("bgm.stop")}
								aria-label={t("bgm.stop")}
							>
								<MusicStopIcon />
							</button>
						</div>
					</div>,
					document.body,
				)}
		</div>
	);
}

// ── YtTrackRow ───────────────────────────────────────────────────────────────── ────────────────────────────────────────────────────────────────

interface RowProps {
	video: YtVideo;
	loading: boolean;
	playing: boolean;
	fav: boolean;
	onPlay: () => void;
	onFav: () => void;
	onAdd: () => void;
}

function YtTrackRow({ video, loading, playing, fav, onPlay, onFav, onAdd }: RowProps) {
	return (
		<div
			className={`bgm-yt-row${playing ? " bgm-yt-row--playing" : ""}`}
			>
			<button data-track-id="web.bgm-player.play-result" type="button" className="music-result-play"
				data-usage-event="bgm-player.on-play-26.click"
			onClick={onPlay}
			aria-label={video.title}
			title={video.title}
		>
			{video.thumbnail && (
				<img
					className="bgm-yt-thumb"
					src={video.thumbnail}
					alt=""
					loading="lazy"
				/>
			)}
			<span className="bgm-yt-row-info">
				<span className="bgm-yt-row-title">
					{loading
						? t("bgm.loading")
						: playing
							? <><MusicPlayIcon width="15" height="15" /> {video.title}</>
							: video.title}
				</span>
				<span className="bgm-yt-row-meta">
					{video.channel && <span>{video.channel}</span>}
					{video.duration && <span>{video.duration}</span>}
				</span>
			</span>
			</button>
			<button
				type="button"
				className="bgm-yt-fav-btn"
				title={t("bgm.addToPlaylist")}
					aria-label={t("bgm.addToPlaylist")}
					data-usage-event="bgm-player.stop-propagation-27.click"
				onClick={(event) => {
					event.stopPropagation();
					onAdd();
				}}
			>
				<MusicPlusIcon />
			</button>
			<button data-track-id="web.bgm-player.favourite-result"
				type="button"
				className={`bgm-yt-fav-btn${fav ? " bgm-yt-fav-btn--on" : ""}`}
				aria-pressed={fav} aria-label={fav ? t("bgm.favRemove") : t("bgm.favAdd")}
				title={fav ? t("bgm.favRemove") : t("bgm.favAdd")}
				data-usage-event="bgm-player.stop-propagation-28.click"
				onClick={(e) => {
					e.stopPropagation();
					onFav();
				}}
			>
				<MusicHeartIcon filled={fav} />
			</button>
		</div>
	);
}
