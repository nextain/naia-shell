import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getAdkPath, readLocalBlob, toLocalBlobUrl } from "../lib/adk-store";
import { DEFAULT_NVA_MODEL } from "../lib/avatar-presets";
import { selectAmbientIdle } from "../lib/avatar/ambient-idle";
import {
	avatarSmoothingQuality,
	isMobileAvatarMode,
} from "../lib/avatar/avatar-perf";
import {
	clearCameraActions,
	getCameraActions,
	registerCameraActions,
} from "../lib/avatar/camera-actions";
import { resolveWebNvaAssetUrl } from "../lib/avatar/nva-speech/speech-asset-prewarm";
import {
	getSpeechTierBadgeLabel,
	resolveNvaSpeechTier,
} from "../lib/avatar/nva-speech/speech-tier-schema";
import {
	createDesktopNvaAssetBlobLoader,
	isAppleWebKitEngine,
	isManifestWebmOnlyWithoutStackedAlpha,
	isStackedAlphaClipUrl,
	isWebKitWithoutVp9Alpha,
	probeBundledPublicNvaUrl,
	resolveNvaClipCandidates,
	shouldUseStackedAlpha,
} from "../lib/avatar/nva-stacked-alpha";
import {
	PrebakedAvatarRenderer,
	type ResolvedNvaClipSource,
} from "../lib/avatar/prebaked-renderer";
import {
	isBroadcastActive,
	useBroadcastBridge,
} from "../lib/broadcast-audio-bridge";
import { getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { Logger } from "../lib/logger";
import {
	type NvaManifest,
	collectNvaManifestClipPaths,
	isPrebakedNvaManifest,
	parseNvaManifest,
	resolveNvaAssetPath,
} from "../lib/nva";
import {
	UI_PREFERENCE_KEYS,
	patchUiPreferences,
	useUiPreference,
} from "../lib/ui-preferences";
import {
	isDesktopWebCore,
	isNarrowPortraitScreen,
	isWebMode,
	resolveWebPublicAssetUrl,
	usesWebAgentCore,
} from "../lib/web-runtime/web-assets";
import {
	type LoadedWebNvaArchive,
	WEB_NVA_RETRY_EVENT,
	extractShowcaseNvaId,
	hydrateShowcaseWebNvaArchive,
	isAbortError,
	isCustomUploadedNvaFileName,
	loadWebUploadedNvaArchive,
} from "../lib/web-runtime/web-nva-archive";
import { hasParentDirectorySegment } from "../lib/web-runtime/web-adk-policy";
import { subscribeLocalBridgeWebFs } from "../lib/web-runtime/web-fs";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "../lib/web-runtime/web-nva-archive";
import { useAvatarStore } from "../stores/avatar";
import { useCascadeAvatarStore } from "../stores/cascade-avatar";
import type { EmotionName } from "../lib/vrm/expression";
import { scaledFontSize } from "../lib/ui-font-scale";

interface VideoAvatarCanvasProps {
	nvaModel?: string;
}
type Mode = "loading" | "prebaked" | "error";
interface LoadedAvatarSource {
	modelId: string | undefined;
	manifest: NvaManifest;
	bundleDir: string;
	webArchive: LoadedWebNvaArchive | null;
}
interface RendererSession {
	source: LoadedAvatarSource;
	renderer: PrebakedAvatarRenderer;
	video: HTMLVideoElement;
	ownedVideo: boolean;
	urls: Map<string, string>;
	promoted: boolean;
	disposed: boolean;
}
export interface NvaPan {
	x: number;
	y: number;
}
const DEFAULT_NVA_PAN: NvaPan = { x: 0, y: 0 };
const WEB_DEFAULT_NVA_ZOOM = 0.78;
const WEB_DEFAULT_NVA_PAN: NvaPan = { x: 0, y: -8 };

export function getDefaultNvaZoom(webMode = usesWebAgentCore()): number {
	return webMode ? WEB_DEFAULT_NVA_ZOOM : 1;
}

export function getDefaultNvaPan(webMode = usesWebAgentCore()): NvaPan {
	return webMode ? { ...WEB_DEFAULT_NVA_PAN } : { ...DEFAULT_NVA_PAN };
}

function videoTransform(pan: NvaPan, zoom = 1): string {
	const base = `translate(calc(var(--nva-center-offset, var(--naia-width, 320px) / 2 - calc(var(--naia-vw, 1vw) * 50)) + ${pan.x}px), ${pan.y}px)`;
	// Web renders zoom via canvas buffer sizing instead of CSS scale.
	return usesWebAgentCore() ? base : `${base} scale(${zoom})`;
}
const MIN_NVA_ZOOM = 0.5;
const MAX_NVA_ZOOM = 3;
const NVA_ZOOM_STEP = 0.1;
function clampNvaZoom(value: number): number {
	return Math.round(Math.min(MAX_NVA_ZOOM, Math.max(MIN_NVA_ZOOM, value)) * 100) / 100;
}
function normalizeNvaZoom(value: unknown, fallback = 1): number {
	return typeof value === "number" &&
		Number.isFinite(value) &&
		value >= MIN_NVA_ZOOM &&
		value <= MAX_NVA_ZOOM
		? value
		: fallback;
}
function resolveAvatarDpr(): number {
	const raw = typeof window !== "undefined" ? window.devicePixelRatio : 1;
	const maxDpr = isMobileAvatarMode() ? 1.5 : 2;
	return typeof raw === "number" && Number.isFinite(raw) && raw > 0
		? Math.min(maxDpr, Math.max(1, raw))
		: 1;
}
export function syncAvatarCanvasBufferSize(
	canvas: HTMLCanvasElement,
	manifest: NvaManifest,
	zoom: number,
): { width: number; height: number; dpr: number } {
	const dpr = resolveAvatarDpr();
	const rect =
		typeof canvas.getBoundingClientRect === "function"
			? canvas.getBoundingClientRect()
			: { width: 0, height: 0 };
	const displayW =
		rect.width > 0
			? rect.width
			: canvas.clientWidth > 0
				? canvas.clientWidth
				: manifest.canvas.width;
	const displayH =
		rect.height > 0
			? rect.height
			: canvas.clientHeight > 0
				? canvas.clientHeight
				: manifest.canvas.height;
	const nextW = Math.max(1, Math.round(displayW * zoom * dpr));
	const nextH = Math.max(1, Math.round(displayH * zoom * dpr));
	if (canvas.width !== nextW) canvas.width = nextW;
	if (canvas.height !== nextH) canvas.height = nextH;
	const ctx = canvas.getContext("2d", { alpha: true });
	if (ctx) {
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = avatarSmoothingQuality();
	}
	return { width: nextW, height: nextH, dpr };
}
const VIDEO_STYLE = {
	height: "92%",
	width: "auto",
	maxWidth: "min(100%, calc(var(--naia-vh, 1vh) * 56))",
	maxHeight: "92%",
	objectFit: "contain" as const,
};

function base64ToBlobUrl(base64: string, mimeType: string): string {
	const raw = atob(base64);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) {
		bytes[i] = raw.charCodeAt(i);
	}
	return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

/** GPU 없는 pre-baked NVA player. retired server-side avatar/cascade를 시작하지 않는다. */
export function VideoAvatarCanvas({ nvaModel }: VideoAvatarCanvasProps) {
	// FS 전환·에셋 변경에도 같은 모델명을 다시 읽는다(단일 ADK 루트).
	const [fsReload, setFsReload] = useState(0);
	useEffect(() => {
		if (!usesWebAgentCore()) return;
		const retry = (event: Event) => {
			if ((event as CustomEvent<string>).detail !== nvaModel) return;
			const store = useCascadeAvatarStore.getState();
			if (!store.nvaLoadError) return;
			store.setNvaLoadError(null);
			setFsReload((n) => n + 1);
		};
		window.addEventListener(WEB_NVA_RETRY_EVENT, retry);
		return () => window.removeEventListener(WEB_NVA_RETRY_EVENT, retry);
	}, [nvaModel]);
	useEffect(() => {
		const bump = (): void => setFsReload((n) => n + 1);
		const unsubscribe = subscribeLocalBridgeWebFs(bump);
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, bump);
		return () => {
			unsubscribe();
			window.removeEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, bump);
		};
	}, []);
	const setLoaded = useAvatarStore((state) => state.setLoaded);
	const [mode, setMode] = useState<Mode>("loading");
	const [error, setError] = useState("");
	// Foreground/touch auto-recovery while mode === "error": at most 2 remounts.
	const recoveryAttemptRef = useRef(0);
	const [mountAttempt, setMountAttempt] = useState<{
		source: LoadedAvatarSource;
		recoveryTick: number;
	} | null>(null);
	const [activeSource, setActiveSource] = useState<LoadedAvatarSource | null>(
		null,
	);
	const activeSourceRef = useRef<LoadedAvatarSource | null>(null);
	activeSourceRef.current = activeSource;
	const lastCommittedSourceRef = useRef<LoadedAvatarSource | null>(null);
	const manifest = activeSource?.manifest ?? null;
	const [video, setVideo] = useState<HTMLVideoElement | null>(null);
	const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
	const avatarAreaRef = useRef<HTMLDivElement>(null);
	const rendererRef = useRef<PrebakedAvatarRenderer | null>(null);
	const activeSessionRef = useRef<RendererSession | null>(null);
	const stagingSessionRef = useRef<RendererSession | null>(null);
	const mountedRef = useRef(true);
	const disposeSession = (session: RendererSession | null) => {
		if (!session || session.disposed) return;
		session.disposed = true;
		session.renderer.stop();
		if (rendererRef.current === session.renderer) {
			rendererRef.current = null;
		}
		if (useCascadeAvatarStore.getState().renderer === session.renderer) {
			useCascadeAvatarStore.getState().setRenderer(null);
		}
		try {
			session.video.pause();
			session.video.removeAttribute("src");
			if (typeof session.video.load === "function") session.video.load();
			if (session.ownedVideo) session.video.remove();
		} catch {
			// Ignore teardown errors (e.g. jsdom).
		}
		for (const url of session.urls.values()) {
			if (url.startsWith("blob:")) URL.revokeObjectURL(url);
		}
		session.urls.clear();
	};
	const cancelStagingSession = () => {
		const staging = stagingSessionRef.current;
		stagingSessionRef.current = null;
		disposeSession(staging);
	};
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			lastCommittedSourceRef.current = null;
			cancelStagingSession();
			const active = activeSessionRef.current;
			activeSessionRef.current = null;
			disposeSession(active);
		};
	}, []);
	const webMode = usesWebAgentCore();
	const defaultZoom = getDefaultNvaZoom(webMode);
	const defaultPan = useMemo(() => getDefaultNvaPan(webMode), [webMode]);
	const persistedPan = useUiPreference<NvaPan>(
		UI_PREFERENCE_KEYS.nvaPan,
		defaultPan,
	);
	const persistedZoom = useUiPreference<number>(
		UI_PREFERENCE_KEYS.nvaZoom,
		defaultZoom,
	);
	const [pan, setPan] = useState<NvaPan>(persistedPan);
	const [isDragging, setIsDragging] = useState(false);
	const [zoom, setZoom] = useState(() =>
		normalizeNvaZoom(persistedZoom, defaultZoom),
	);
	useEffect(() => setPan(persistedPan), [persistedPan]);
	useEffect(() => {
		const value = normalizeNvaZoom(persistedZoom, defaultZoom);
		setZoom(value);
		zoomRef.current = value;
	}, [persistedZoom, defaultZoom]);
	const panRef = useRef(pan);
	panRef.current = pan;
	const zoomRef = useRef(zoom);
	zoomRef.current = zoom;

	useEffect(() => {
		registerCameraActions({
			rotate: () => {},
			pan: (dx, dy) => {
				const next = { x: panRef.current.x + dx, y: panRef.current.y + dy };
				panRef.current = next;
				setPan(next);
			},
			zoom: (delta) => {
				const next = clampNvaZoom(zoomRef.current + delta);
				zoomRef.current = next;
				setZoom(next);
			},
			reset: () => {
				const nextPan = getDefaultNvaPan();
				const nextZoom = getDefaultNvaZoom();
				setPan(nextPan);
				panRef.current = nextPan;
				setZoom(nextZoom);
				zoomRef.current = nextZoom;
				void patchUiPreferences({
					[UI_PREFERENCE_KEYS.nvaPan]: undefined,
					[UI_PREFERENCE_KEYS.nvaZoom]: undefined,
				});
			},
			save: () => {
				const nextDefaultZoom = getDefaultNvaZoom();
				void patchUiPreferences({
					[UI_PREFERENCE_KEYS.nvaPan]: panRef.current,
					[UI_PREFERENCE_KEYS.nvaZoom]:
						zoomRef.current === nextDefaultZoom ? undefined : zoomRef.current,
				});
			},
			getGestureActions: () => rendererRef.current?.getGestureActions() ?? [],
			playAction: (key) =>
				rendererRef.current?.playAction(key) ?? Promise.resolve(false),
		});
		return () => clearCameraActions();
	}, []);

	useEffect(() => {
		const area = avatarAreaRef.current;
		if (!area) return;
		let saveTimer: ReturnType<typeof setTimeout> | undefined;
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			getCameraActions().zoom(
				event.deltaY < 0 ? NVA_ZOOM_STEP : -NVA_ZOOM_STEP,
			);
			if (saveTimer) clearTimeout(saveTimer);
			saveTimer = setTimeout(() => getCameraActions().save(), 180);
		};
		area.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			area.removeEventListener("wheel", onWheel);
			if (saveTimer) clearTimeout(saveTimer);
		};
	}, []);

	useEffect(() => {
		const area = avatarAreaRef.current;
		if (!area) return;
		let dragState: {
			pointerId: number;
			lastX: number;
			lastY: number;
			moved: boolean;
		} | null = null;

		const onPointerDown = (event: PointerEvent) => {
			if (dragState) return;
			if (typeof event.button === "number" && event.button !== 0) return;
			const target = event.target as Element | null;
			if (target?.closest?.("button, a, input, select, textarea")) return;
			const pointerId =
				typeof event.pointerId === "number" ? event.pointerId : 0;
			try {
				area.setPointerCapture?.(pointerId);
			} catch {
				// Ignore in jsdom / unsupported environments.
			}
			dragState = {
				pointerId,
				lastX: event.clientX,
				lastY: event.clientY,
				moved: false,
			};
			setIsDragging(true);
		};

		const onPointerMove = (event: PointerEvent) => {
			if (!dragState) return;
			const pointerId =
				typeof event.pointerId === "number" ? event.pointerId : 0;
			if (dragState.pointerId !== pointerId) return;
			const dx = event.clientX - dragState.lastX;
			const dy = event.clientY - dragState.lastY;
			dragState.lastX = event.clientX;
			dragState.lastY = event.clientY;
			if (dx === 0 && dy === 0) return;
			dragState.moved = true;
			getCameraActions().pan(dx, dy);
		};

		const finishDrag = (event: PointerEvent) => {
			if (!dragState) return;
			const pointerId =
				typeof event.pointerId === "number" ? event.pointerId : 0;
			if (dragState.pointerId !== pointerId) return;
			const didMove = dragState.moved;
			dragState = null;
			try {
				area.releasePointerCapture?.(pointerId);
			} catch {
				// Ignore in jsdom / unsupported environments.
			}
			setIsDragging(false);
			if (didMove) {
				getCameraActions().save();
			}
		};

		area.addEventListener("pointerdown", onPointerDown);
		area.addEventListener("pointermove", onPointerMove);
		area.addEventListener("pointerup", finishDrag);
		area.addEventListener("pointercancel", finishDrag);
		return () => {
			area.removeEventListener("pointerdown", onPointerDown);
			area.removeEventListener("pointermove", onPointerMove);
			area.removeEventListener("pointerup", finishDrag);
			area.removeEventListener("pointercancel", finishDrag);
		};
	}, []);

	useEffect(() => {
		let disposed = false;
		// Cancel any unpromoted staging candidate whenever a new load begins so
		// an older slow candidate can never overwrite the live avatar if the new
		// request fails preflight.
		cancelStagingSession();
		setMountAttempt(null);
		const preserveActive =
			activeSessionRef.current !== null ||
			(usesWebAgentCore() && lastCommittedSourceRef.current !== null);
		if (!preserveActive) {
			lastCommittedSourceRef.current = null;
			setMode("loading");
			setError("");
			setActiveSource(null);
			setLoaded(false);
			useCascadeAvatarStore.getState().setNvaLoadError(null);
		}
		if (usesWebAgentCore()) {
			const abortController = new AbortController();
			const trimmedModel = nvaModel?.trim() ?? "";
			const isTrustedStudioRemoteDir =
				!hasParentDirectorySegment(trimmedModel) &&
				(trimmedModel.startsWith("/api/nva-preview/") ||
					/^https:\/\/([a-z0-9-]+\.)?naia\.land\/[A-Za-z0-9/_-]+$/i.test(
						trimmedModel,
					));
			const reportWebLoadError = (message: string) => {
				if (disposed || abortController.signal.aborted) return;
				setError(message);
				useCascadeAvatarStore.getState().setNvaLoadError(message);
				if (!activeSessionRef.current && !activeSourceRef.current) {
					setMode("error");
					setLoaded(false);
				}
			};
			void (async () => {
				let fellBackToDefaultStock = false;
				if (!isTrustedStudioRemoteDir) {
					const uploaded = await loadWebUploadedNvaArchive(trimmedModel, {
						signal: abortController.signal,
					});
					if (disposed || abortController.signal.aborted) return;
					if (uploaded) {
						if (!preserveActive) {
							setError("");
							useCascadeAvatarStore.getState().setNvaLoadError(null);
						}
						setMountAttempt({
							source: {
								modelId: nvaModel,
								manifest: uploaded.manifest,
								bundleDir: uploaded.bundleDir,
								webArchive: uploaded,
							},
							recoveryTick: 0,
						});
						return;
					}
					if (extractShowcaseNvaId(trimmedModel)) {
						try {
							const hydrated = await hydrateShowcaseWebNvaArchive(
								trimmedModel,
								{ signal: abortController.signal },
							);
							if (disposed || abortController.signal.aborted) return;
							if (hydrated) {
								if (!preserveActive) {
									setError("");
									useCascadeAvatarStore.getState().setNvaLoadError(null);
								}
								setMountAttempt({
									source: {
										modelId: nvaModel,
										manifest: hydrated.manifest,
										bundleDir: hydrated.bundleDir,
										webArchive: hydrated,
									},
									recoveryTick: 0,
								});
								return;
							}
						} catch (hydrateErr) {
							if (
								disposed ||
								abortController.signal.aborted ||
								isAbortError(hydrateErr)
							) {
								return;
							}
							Logger.warn(
								"VideoAvatarCanvas",
								"Showcase NVA auto-hydrate failed; falling back to built-in naia",
								{
									nvaModel: trimmedModel,
									error:
										hydrateErr instanceof Error
											? hydrateErr.message
											: String(hydrateErr),
								},
							);
						}
						Logger.warn(
							"VideoAvatarCanvas",
							"Showcase NVA unavailable; falling back to built-in naia",
							{ nvaModel: trimmedModel },
						);
						fellBackToDefaultStock = true;
					} else if (isCustomUploadedNvaFileName(trimmedModel)) {
						Logger.warn(
							"VideoAvatarCanvas",
							"Custom NVA archive missing locally; falling back to built-in naia",
							{ nvaModel: trimmedModel },
						);
						fellBackToDefaultStock = true;
					}
				}
				let directory: string;
				if (fellBackToDefaultStock) {
					directory = resolveWebPublicAssetUrl(`/nva/${DEFAULT_NVA_MODEL}`);
				} else if (isTrustedStudioRemoteDir) {
					directory = trimmedModel
						.replace(/\/manifest\.json$/i, "")
						.replace(/\/+$/, "");
				} else {
					const segments = trimmedModel.split(/[/\\]/).filter(Boolean);
					const bundleName = segments.at(-1) ?? "";
					if (!bundleName || segments.includes("..")) {
						reportWebLoadError(
							!bundleName ? "missing-nva-model" : "invalid-nva-model",
						);
						return;
					}
					if (!/^[a-z0-9-]+$/.test(bundleName)) {
						if (
							/^[\p{L}\p{N}._\- ]+$/u.test(bundleName) &&
							!bundleName.includes("..")
						) {
							Logger.warn(
								"VideoAvatarCanvas",
								"Non-stock custom NVA identifier unavailable; falling back to built-in naia",
								{ nvaModel: trimmedModel },
							);
							directory = resolveWebPublicAssetUrl(`/nva/${DEFAULT_NVA_MODEL}`);
						} else {
							reportWebLoadError("invalid-nva-model");
							return;
						}
					} else {
						directory = resolveWebPublicAssetUrl(`/nva/${bundleName}`);
					}
				}
				const res = await fetch(`${directory}/manifest.json`, {
					signal: abortController.signal,
				});
				if (!res.ok) {
					throw new Error(`HTTP ${res.status}`);
				}
				const raw =
					typeof res.text === "function"
						? await res.text()
						: JSON.stringify(await res.json());
				if (disposed || abortController.signal.aborted) return;
				const parsed = parseNvaManifest(raw);
				if (!isPrebakedNvaManifest(parsed))
					throw new Error("NVA requires vrm_slots prebaked WebM assets");
				for (const clipPath of collectNvaManifestClipPaths(parsed)) {
					resolveNvaAssetPath(directory, clipPath);
				}
				if (!disposed && !abortController.signal.aborted) {
					if (!preserveActive) {
						setError("");
						useCascadeAvatarStore.getState().setNvaLoadError(null);
					}
					setMountAttempt({
						source: {
							modelId: nvaModel,
							manifest: parsed,
							bundleDir: directory,
							webArchive: null,
						},
						recoveryTick: 0,
					});
				}
			})().catch((cause) => {
				if (
					disposed ||
					abortController.signal.aborted ||
					isAbortError(cause)
				) {
					return;
				}
				reportWebLoadError(String(cause));
			});
			return () => {
				disposed = true;
				abortController.abort();
			};
		}
		const adkPath = getAdkPath();
		if (!adkPath || !nvaModel) {
			setError("missing-nva-model");
			useCascadeAvatarStore.getState().setNvaLoadError("missing-nva-model");
			if (!activeSessionRef.current) {
				setMode("error");
			}
			return;
		}
		const bundleName =
			nvaModel.split(/[/\\]/).filter(Boolean).pop() ?? nvaModel;
		const sep = adkPath.includes("\\") ? "\\" : "/";
		const directory = `${adkPath}${sep}naia-settings${sep}nva-files${sep}${bundleName}`;
		void invoke<string>("read_local_binary", {
			path: `${directory}${sep}manifest.json`,
			allowedBase: adkPath,
		})
			.then((base64) => {
				const raw = atob(base64);
				const parsed = parseNvaManifest(
					new TextDecoder().decode(
						Uint8Array.from(raw, (char) => char.charCodeAt(0)),
					),
				);
				if (!isPrebakedNvaManifest(parsed))
					throw new Error("NVA requires vrm_slots prebaked WebM assets");
				for (const clipPath of collectNvaManifestClipPaths(parsed)) {
					resolveNvaAssetPath(directory, clipPath);
				}
				if (!disposed) {
					setMountAttempt({
						source: {
							modelId: nvaModel,
							manifest: parsed,
							bundleDir: directory,
							webArchive: null,
						},
						recoveryTick: 0,
					});
				}
			})
			.catch((cause) => {
				if (!disposed) {
					setError(String(cause));
					useCascadeAvatarStore.getState().setNvaLoadError(String(cause));
					if (!activeSessionRef.current) {
						setMode("error");
					}
				}
			});
		return () => {
			disposed = true;
		};
	}, [nvaModel, fsReload, setLoaded]);

	// Broadcast / BGM ambient idle (keyboard-idle, singing-keyboard) when the bundle has it.
	const broadcastActive = isBroadcastActive(useBroadcastBridge().state);
	const bgmPlaying = useAvatarStore((s) => s.bgmPlaying);
	const currentEmotion = useAvatarStore((s) => s.currentEmotion);
	const isSpeaking = useAvatarStore((s) => s.isSpeaking);
	const applyEmotionToRenderer = (
		target: PrebakedAvatarRenderer | null,
		emotion: EmotionName,
	) => {
		(
			target as {
				setEmotion?: (emotion: EmotionName, intensity?: number) => void;
			} | null
		)?.setEmotion?.(emotion, emotion === "neutral" ? 0 : 1);
	};
	const ambientIdle = manifest
		? selectAmbientIdle({ broadcastActive, bgmPlaying }, manifest)
		: null;
	const ambientIdleRef = useRef(ambientIdle);
	ambientIdleRef.current = ambientIdle;
	useEffect(() => {
		rendererRef.current?.setIdleOverride(ambientIdle);
	}, [ambientIdle]);
	useEffect(() => {
		if (isSpeaking) return;
		applyEmotionToRenderer(rendererRef.current, currentEmotion);
	}, [currentEmotion, isSpeaking]);

	useEffect(() => {
		rendererRef.current?.setZoom(zoom);
		if (!canvas || !manifest) return;
		syncAvatarCanvasBufferSize(canvas, manifest, zoom);
	}, [canvas, manifest, zoom]);

	useEffect(() => {
		if (!canvas || !manifest) return;
		const sync = () => {
			syncAvatarCanvasBufferSize(canvas, manifest, zoomRef.current);
		};
		const observer =
			typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
		observer?.observe(canvas);
		if (avatarAreaRef.current) {
			observer?.observe(avatarAreaRef.current);
		}
		if (typeof window !== "undefined") {
			window.addEventListener("resize", sync);
		}
		return () => {
			observer?.disconnect();
			if (typeof window !== "undefined") {
				window.removeEventListener("resize", sync);
			}
		};
	}, [canvas, manifest]);

	useEffect(() => {
		recoveryAttemptRef.current = 0;
	}, [activeSource]);

	// Successful playback clears the recovery budget: only a renderer that
	// stays healthy past the stability window earns fresh retries, so the
	// transient "prebaked" set synchronously on every remount cannot reset it.
	useEffect(() => {
		if (mode !== "prebaked") return;
		const timer = setTimeout(() => {
			recoveryAttemptRef.current = 0;
		}, 2000);
		return () => clearTimeout(timer);
	}, [mode]);

	useEffect(() => {
		if (!video || !canvas || !mountAttempt) return;
		const { source: pendingSource, recoveryTick: attemptRecoveryTick } =
			mountAttempt;
		if (
			attemptRecoveryTick > 0 &&
			pendingSource !== lastCommittedSourceRef.current
		) {
			return;
		}
		const {
			modelId: activeModelId,
			manifest: nextManifest,
			bundleDir,
			webArchive,
		} = pendingSource;
		const hasLiveActive =
			activeSessionRef.current !== null && !activeSessionRef.current.disposed;
		const isStaging = hasLiveActive;
		if (isStaging) {
			cancelStagingSession();
		} else {
			syncAvatarCanvasBufferSize(canvas, nextManifest, zoomRef.current);
		}
		const urls = new Map<string, string>();
		// Web mode and Desktop WebCore serve bundled /nva/... and OPFS archives over fetch/blob URLs:
		// never touch the desktop ADK path (or its Tauri invoke) on that path.
		const unifiedWebCore = usesWebAgentCore();
		const desktopBundledOnly =
			isDesktopWebCore() && !isWebMode() && !webArchive;
		const adkPath = unifiedWebCore ? "" : (getAdkPath() ?? "");
		const bundleName =
			bundleDir.split(/[/\\]/).filter(Boolean).pop() ??
			activeModelId?.split(/[/\\]/).filter(Boolean).pop() ??
			"";
		const preferStacked = desktopBundledOnly ? true : shouldUseStackedAlpha();
		const webmUnsupported = desktopBundledOnly
			? true
			: isWebKitWithoutVp9Alpha();

		const resolveDirectLocalUrl = async (
			relativePath: string,
		): Promise<string> => {
			const cached = urls.get(relativePath);
			if (cached) return cached;
			if (unifiedWebCore && webArchive) {
				const url = await webArchive.resolveAssetUrl(
					relativePath,
					preferStacked,
				);
				urls.set(relativePath, url);
				return url;
			}
			if (unifiedWebCore) {
				const url = resolveNvaAssetPath(bundleDir, relativePath);
				urls.set(relativePath, url);
				return url;
			}
			const url = await toLocalBlobUrl(
				resolveNvaAssetPath(bundleDir, relativePath),
			);
			urls.set(relativePath, url);
			return url;
		};

		const resolveOptionalMp4FallbackUrl = async (
			relativePath: string,
		): Promise<string | null> => {
			const cached = urls.get(relativePath);
			if (cached) return cached;
			const localPath = resolveNvaAssetPath(bundleDir, relativePath);
			if (adkPath) {
				try {
					const b64 = await invoke<string>("read_local_binary", {
						path: localPath,
						allowedBase: adkPath,
					});
					if (b64) {
						const blobUrl = base64ToBlobUrl(b64, "video/mp4");
						urls.set(relativePath, blobUrl);
						return blobUrl;
					}
				} catch {
					// Not in ADK workspace; probe bundled public fallback next.
				}
			}
			const bundledUrl = await probeBundledPublicNvaUrl(
				bundleName,
				relativePath,
			);
			if (bundledUrl) {
				urls.set(relativePath, bundledUrl);
				return bundledUrl;
			}
			return null;
		};

		const loadAssetBlob = createDesktopNvaAssetBlobLoader({
			manifest: nextManifest,
			bundleName,
			readLocalAssetBlob: (relativePath) =>
				readLocalBlob(resolveNvaAssetPath(bundleDir, relativePath), adkPath),
			preferStackedAlpha: preferStacked,
			webmUnsupported,
		});

		const ownedVideo = isStaging;
		const sessionVideo = isStaging ? document.createElement("video") : video;
		if (ownedVideo) {
			sessionVideo.autoplay = true;
			sessionVideo.muted = true;
			sessionVideo.playsInline = true;
			sessionVideo.dataset.videoAvatarStaging = "true";
			sessionVideo.style.position = "absolute";
			sessionVideo.style.width = "16px";
			sessionVideo.style.height = "16px";
			sessionVideo.style.opacity = "0.01";
			sessionVideo.style.zIndex = "-1";
			sessionVideo.style.pointerEvents = "none";
			(avatarAreaRef.current ?? video.parentElement)?.appendChild(sessionVideo);
		}
		const sessionCanvas = isStaging ? document.createElement("canvas") : canvas;
		if (isStaging) {
			syncAvatarCanvasBufferSize(sessionCanvas, nextManifest, zoomRef.current);
		}

		const idleGestureIntervalMs = isKioskDemo() ? 0 : 18_000;
		const session: RendererSession = {
			source: pendingSource,
			renderer: null as unknown as PrebakedAvatarRenderer,
			video: sessionVideo,
			ownedVideo,
			urls,
			promoted: !isStaging,
			disposed: false,
		};

		const renderer = new PrebakedAvatarRenderer({
			modelId: activeModelId,
			manifest: nextManifest,
			locale: getLocale(),
			deferDisplay: isStaging,
			resolveAssetUrl: async (relativePath) => {
				const cached = urls.get(relativePath);
				if (cached) return cached;
				if (unifiedWebCore && webArchive) {
					const url = await webArchive.resolveAssetUrl(
						relativePath,
						preferStacked,
					);
					urls.set(relativePath, url);
					return url;
				}
				if (unifiedWebCore) {
					const url = resolveWebNvaAssetUrl(
						bundleDir,
						nextManifest,
						relativePath,
						preferStacked,
						resolveNvaAssetPath,
					);
					urls.set(relativePath, url);
					return url;
				}
				const url = await toLocalBlobUrl(
					resolveNvaAssetPath(bundleDir, relativePath),
				);
				urls.set(relativePath, url);
				return url;
			},
			resolveClipCandidates: async (
				relativePath: string,
			): Promise<ResolvedNvaClipSource[]> => {
				const candidates = resolveNvaClipCandidates(nextManifest, relativePath, {
					preferStackedAlpha: preferStacked,
					webmUnsupported,
				});
				const resolved: ResolvedNvaClipSource[] = [];
				for (const candidate of candidates) {
					if (candidate.inferredFallback) {
						if (desktopBundledOnly && resolved.length > 0) continue;
						// Only probe inferred `.stacked.mp4` / `.mp4` eagerly when VP9+Alpha WebM
						// is unsupported (macOS WKWebView / Safari) or after primary failure.
						if (!webmUnsupported) continue;
						const fallbackUrl = await resolveOptionalMp4FallbackUrl(
							candidate.path,
						);
						if (fallbackUrl) {
							resolved.push({
								url: fallbackUrl,
								stackedAlpha: candidate.stackedAlpha,
								resolvedPath: candidate.path,
							});
						}
						continue;
					}
					if (
						desktopBundledOnly &&
						/\.webm$/i.test(candidate.path) &&
						resolved.length > 0
					) {
						continue;
					}
					// Declared in `manifest.stacked_alpha.clips` or primary clip path.
					// If a declared `stacked_alpha` clip is missing from an un-synced ADK,
					// also fall back to bundled `/nva/<bundle>/...` when running on WebKit.
					if (
						candidate.stackedAlpha &&
						candidate.path !== relativePath &&
						webmUnsupported &&
						adkPath
					) {
						const fallbackUrl = await resolveOptionalMp4FallbackUrl(
							candidate.path,
						);
						if (fallbackUrl) {
							resolved.push({
								url: fallbackUrl,
								stackedAlpha: true,
								resolvedPath: candidate.path,
							});
							continue;
						}
					}
					const url = await resolveDirectLocalUrl(candidate.path);
					resolved.push({
						url,
						stackedAlpha:
							candidate.stackedAlpha || isStackedAlphaClipUrl(candidate.path),
						resolvedPath: candidate.path,
					});
				}
				return resolved;
			},
			// Read bytes directly: a Linux webm URL is MediaSource-backed and not fetch()able;
			// OPFS-uploaded web `.nva` archives also supply clip and speech blobs from memory.
			loadAssetBlob: unifiedWebCore
				? webArchive
					? (relativePath) =>
							webArchive.loadAssetBlob(relativePath, preferStacked)
					: undefined
				: loadAssetBlob,
			onSpeaking: (speaking) => {
				if (activeSessionRef.current === session && !session.disposed) {
					useAvatarStore.getState().setSpeaking(speaking);
				}
			},
			// 시연에서는 기다리는 동안 몸짓을 틀지 않는다(대표님 11/13 "대기중에 지나가 모션이 나오는데 이거 빼줘").
			idleGestureIntervalMs,
			onInitialPlaybackReady: isStaging
				? () => {
						if (
							!mountedRef.current ||
							session.disposed ||
							stagingSessionRef.current !== session
						) {
							return;
						}
						stagingSessionRef.current = null;
						const prev = activeSessionRef.current;
						session.promoted = true;
						if (session.ownedVideo) {
							session.video.dataset.videoAvatarStaging = "false";
						}
						activeSessionRef.current = session;
						lastCommittedSourceRef.current = pendingSource;
						rendererRef.current = renderer;
						useCascadeAvatarStore.getState().setRenderer(renderer);
						useCascadeAvatarStore.getState().setNvaLoadError(null);
						// Dispose prior active renderer immediately so no background
						// duplicate remains once the new renderer takes the display canvas.
						disposeSession(prev);
						syncAvatarCanvasBufferSize(canvas, nextManifest, zoomRef.current);
						renderer.setIdleOverride(ambientIdleRef.current);
						renderer.setZoom(zoomRef.current);
						if (!useAvatarStore.getState().isSpeaking) {
							applyEmotionToRenderer(
								renderer,
								useAvatarStore.getState().currentEmotion,
							);
						}
						renderer.activateDisplay(canvas, { idleGestureIntervalMs });
						setError("");
						setActiveSource(pendingSource);
						setMountAttempt((cur) => (cur === mountAttempt ? null : cur));
						setMode("prebaked");
						setLoaded(true);
					}
				: undefined,
			onPlaybackFailure: (reason) => {
				if (!mountedRef.current || session.disposed) return;
				if (!session.promoted) {
					// Staging replacement failed before first viable playback:
					// dispose the failed candidate and preserve the live avatar.
					if (stagingSessionRef.current === session) {
						stagingSessionRef.current = null;
					}
					disposeSession(session);
					setMountAttempt((cur) => (cur === mountAttempt ? null : cur));
					setError(reason);
					useCascadeAvatarStore.getState().setNvaLoadError(reason);
					return;
				}
				if (activeSessionRef.current === session) {
					activeSessionRef.current = null;
				}
				disposeSession(session);
				setError(reason);
				setMode("error");
				setLoaded(false);
				useCascadeAvatarStore.getState().setNvaLoadError(reason);
			},
		});
		session.renderer = renderer;
		renderer.setIdleOverride(ambientIdleRef.current);
		renderer.setZoom(zoomRef.current);
		if (!isStaging && !useAvatarStore.getState().isSpeaking) {
			applyEmotionToRenderer(
				renderer,
				useAvatarStore.getState().currentEmotion,
			);
		}
		renderer.start(sessionVideo, sessionCanvas);
		if (isStaging) {
			stagingSessionRef.current = session;
		} else {
			activeSessionRef.current = session;
			lastCommittedSourceRef.current = pendingSource;
			rendererRef.current = renderer;
			useCascadeAvatarStore.getState().setRenderer(renderer);
			useCascadeAvatarStore.getState().setNvaLoadError(null);
			setError("");
			setActiveSource(pendingSource);
			setMountAttempt((cur) => (cur === mountAttempt ? null : cur));
			setMode("prebaked");
			setLoaded(true);
		}
		return () => {
			if (!session.promoted && stagingSessionRef.current === session) {
				stagingSessionRef.current = null;
				disposeSession(session);
			}
		};
	}, [video, canvas, mountAttempt, setLoaded]);

	// While playback failed (mode === "error"), a foreground return or user
	// gesture retries ONLY the last committed renderer — never a canceled or
	// unpromoted staging candidate — at most twice, so a truly broken bundle
	// cannot loop forever.
	useEffect(() => {
		if (mode !== "error") return;
		let triggered = false;
		const tryRecover = () => {
			if (triggered) return;
			const target = lastCommittedSourceRef.current;
			if (!target) return;
			triggered = true;
			if (recoveryAttemptRef.current >= 2) return;
			recoveryAttemptRef.current += 1;
			setMountAttempt({
				source: target,
				recoveryTick: recoveryAttemptRef.current,
			});
		};
		const onForeground = () => {
			if (typeof document !== "undefined" && !document.hidden) tryRecover();
		};
		const onGesture = () => {
			tryRecover();
		};
		document.addEventListener("visibilitychange", onForeground);
		window.addEventListener("pageshow", onForeground);
		document.addEventListener("pointerdown", onGesture);
		document.addEventListener("touchstart", onGesture);
		return () => {
			document.removeEventListener("visibilitychange", onForeground);
			window.removeEventListener("pageshow", onForeground);
			document.removeEventListener("pointerdown", onGesture);
			document.removeEventListener("touchstart", onGesture);
		};
	}, [mode]);

	useEffect(() => {
		if (!video) return;
		const resumeOnGesture = () => {
			const activeVideo =
				activeSessionRef.current?.renderer.getActiveVideo() ??
				rendererRef.current?.getActiveVideo() ??
				video;
			if (activeVideo && activeVideo.paused && Boolean(activeVideo.src)) {
				void activeVideo.play()?.catch(() => {});
			}
		};
		document.addEventListener("pointerdown", resumeOnGesture, {
			passive: true,
		});
		document.addEventListener("touchstart", resumeOnGesture, {
			passive: true,
		});
		return () => {
			document.removeEventListener("pointerdown", resumeOnGesture);
			document.removeEventListener("touchstart", resumeOnGesture);
		};
	}, [video]);

	const speechTier = manifest ? resolveNvaSpeechTier(manifest) : "full";
	const speechTierBadge =
		mode === "prebaked" && manifest
			? getSpeechTierBadgeLabel(speechTier, getLocale())
			: null;
	const [macWebmNoticeDismissed, setMacWebmNoticeDismissed] = useState(false);
	useEffect(() => {
		setMacWebmNoticeDismissed(false);
	}, [activeSource?.modelId, nvaModel]);
	const showMacDesktopWebmChromeNotice =
		!webMode &&
		!macWebmNoticeDismissed &&
		isAppleWebKitEngine() &&
		isManifestWebmOnlyWithoutStackedAlpha(manifest);

	return (
		<div
			ref={avatarAreaRef}
			data-video-avatar
			data-nva-model={activeSource?.modelId ?? nvaModel ?? ""}
			data-video-avatar-mode={mode}
			data-video-avatar-loaded={mode === "prebaked" ? "true" : "false"}
			data-video-avatar-speech-tier={speechTier}
			data-video-avatar-error={error}
			data-video-avatar-dragging={isDragging ? "true" : "false"}
			data-video-avatar-pan={`${Math.round(pan.x)},${Math.round(pan.y)}`}
			style={{
				position: "relative",
				width: "100%",
				height: "100%",
				overflow: "hidden",
				display: "grid",
				placeItems: "center",
				cursor: isDragging ? "grabbing" : "grab",
				userSelect: "none",
				touchAction: "none",
			}}
		>
			{/* Hidden decode buffer — kept compositor-visible (16x16, opacity 0.01, zIndex -1)
			    so Android Chrome does not cull/freeze video decoding behind the canvas. */}
			{/* biome-ignore lint/a11y/useMediaCaption: speech text is already rendered in the chat transcript. */}
			<video
				ref={setVideo}
				autoPlay
				muted
				playsInline
				style={{
					position: "absolute",
					width: 16,
					height: 16,
					opacity: 0.01,
					zIndex: -1,
					pointerEvents: "none",
				}}
			/>
			<canvas
				ref={setCanvas}
				data-video-avatar-prebaked
				data-video-avatar-zoom={zoom}
				style={{
					...VIDEO_STYLE,
					aspectRatio: manifest
						? `${manifest.canvas.width} / ${manifest.canvas.height}`
						: undefined,
					transform: videoTransform(pan, zoom),
					visibility: mode === "error" ? "hidden" : "visible",
				}}
			/>
			{speechTierBadge && (
				<span
					data-video-avatar-speech-tier-badge={speechTier}
					style={{
						position: "absolute",
						top: webMode ? "calc(62px + env(safe-area-inset-top, 0px))" : 10,
						right: webMode ? "calc(14px + env(safe-area-inset-right, 0px))" : 10,
						zIndex: 2,
						padding: "3px 8px",
						borderRadius: 999,
						fontSize: scaledFontSize(11),
						fontWeight: 600,
						lineHeight: 1.3,
						background: "rgba(15, 23, 42, 0.78)",
						color: "#f8fafc",
						border: "1px solid rgba(148, 163, 184, 0.45)",
						pointerEvents: "none",
					}}
				>
					{speechTierBadge}
				</span>
			)}
			{showMacDesktopWebmChromeNotice &&
				typeof document !== "undefined" &&
				createPortal(
					<aside
						data-testid="mac-desktop-webm-chrome-notice"
						role="status"
						style={{
							position: "fixed",
							top: 40,
							left: "50%",
							transform: "translateX(-50%)",
							width: "min(640px, calc(100vw - 32px))",
							zIndex: 120,
							pointerEvents: "auto",
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 10,
							padding: "10px 12px",
							borderRadius: 10,
							background: "rgba(15, 23, 42, 0.9)",
							border: "1px solid rgba(148, 163, 184, 0.45)",
							color: "#f8fafc",
							fontSize: scaledFontSize(12),
							lineHeight: 1.4,
							boxShadow: "0 6px 20px rgba(0, 0, 0, 0.35)",
						}}
					>
						<span style={{ flex: "1 1 auto", minWidth: 0 }}>
							{t("avatar.macWebmChromeNotice")}{" "}
							<a
								href="https://www.naia.land/app"
								target="_blank"
								rel="noopener noreferrer"
								data-testid="mac-desktop-webm-open-chrome"
								data-track-id="desktop.video-avatar.mac-webm-open-chrome"
								style={{
									color: "#93c5fd",
									textDecoration: "underline",
									fontWeight: 600,
									whiteSpace: "nowrap",
								}}
							>
								{t("avatar.macWebmOpenChrome")}
							</a>
						</span>
						<button
							type="button"
							data-testid="mac-desktop-webm-chrome-dismiss"
							data-track-id="desktop.video-avatar.mac-webm-chrome-dismiss"
							aria-label={t("avatar.macWebmChromeDismiss")}
							onClick={() => setMacWebmNoticeDismissed(true)}
							style={{
								flexShrink: 0,
								minWidth: 28,
								minHeight: 28,
								display: "inline-flex",
								alignItems: "center",
								justifyContent: "center",
								border: "none",
								borderRadius: 6,
								background: "transparent",
								color: "#cbd5e1",
								fontSize: scaledFontSize(16),
								lineHeight: 1,
								cursor: "pointer",
							}}
						>
							×
						</button>
					</aside>,
					document.body,
				)}
			{mode !== "prebaked" && (
				<output data-video-avatar-status={mode} aria-live="polite">
					{mode === "loading"
						? t("avatar.videoLoading")
						: isNarrowPortraitScreen()
							? t("avatar.videoFailedNarrow")
							: t("avatar.videoFailed")}
				</output>
			)}
		</div>
	);
}
