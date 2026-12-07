import type { VRM } from "@pixiv/three-vrm";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import {
	AmbientLight,
	AnimationMixer,
	Clock,
	DirectionalLight,
	LoopRepeat,
	MOUSE,
	Object3D,
	PerspectiveCamera,
	Scene,
	Vector3,
	WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { randFloat } from "three/src/math/MathUtils.js";
import { getAdkPath } from "../lib/adk-store";
import { normalizeTauriAssetUrl } from "../lib/asset-url";
import { avatarEmptyNotice } from "../lib/avatar-notice";
import { clearSavedCamera, getCameraActions } from "../lib/avatar/camera-actions";
import { Logger } from "../lib/logger";
import { scaledFontSize } from "../lib/ui-font-scale";
import {
	UI_PREFERENCE_KEYS,
	getUiPreference,
	patchUiPreferences,
	subscribeUiPreferences,
} from "../lib/ui-preferences";
import {
	clipFromVRMAnimation,
	loadVRMAnimation,
	reAnchorRootPositionTrack,
} from "../lib/vrm/animation";

export function resolveVrmPixelRatio(
	rawDpr: number = typeof window !== "undefined" ? window.devicePixelRatio : 1,
	userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : "",
): number {
	const dpr =
		typeof rawDpr === "number" && Number.isFinite(rawDpr) && rawDpr > 0
			? rawDpr
			: 1;
	const maxDpr = /(Macintosh|Mac OS X)/i.test(userAgent) ? 1.5 : 2;
	return Math.min(maxDpr, dpr);
}
import { loadVrm, loadVrmFromArrayBuffer } from "../lib/vrm/core";
import {
	buildExpressionResolver,
	createEmotionController,
} from "../lib/vrm/expression";
import { randomSaccadeInterval } from "../lib/vrm/eye-motions";
import { applyRelaxedFists } from "../lib/vrm/hand-pose";
import { createVrmMouthController } from "../lib/vrm/lip-sync";
import {
	isWebMode,
	resolveWebPublicAssetUrl,
	usesWebAgentCore,
} from "../lib/web-runtime/web-assets";
import { readWebSettingsAssetBlob } from "../lib/web-runtime/web-settings-assets";
import { useAvatarStore } from "../stores/avatar";

// 카메라 액션 브리지는 lib/avatar/camera-actions 로 분리(VRM·NVA 공용). 아래에서는
// getCameraActions() 로 얻은 싱글턴 필드를 직접 교체해 VRM three.js 카메라를 등록한다.
const _cameraActions = getCameraActions();

const LOOK_AT_TARGET = { x: 0, y: 0, z: -1 };

// Compute camera filmOffset so world x=0 projects to the chat app center.
// filmOffset > 0 shifts the frustum right → scene objects appear to the left on screen.
//
// Chat app (.naia-chat-area): left=8px, width=naiaWidth-16px → center = naiaWidth/2 px.
//   targetNDC = 2 * (naiaWidth/2) / canvasWidth - 1 = naiaWidth/canvasWidth - 1
//   filmOffset = -targetNDC * tan(fov/2) * aspect * filmGauge
function computeFilmOffset(camera: PerspectiveCamera, canvasWidth: number): number {
	const naiaWidth = parseFloat(
		getComputedStyle(document.documentElement).getPropertyValue("--naia-width"),
	) || 320;
	// NDC of the chat app center = naiaWidth/2 pixels from left
	const targetNDC = naiaWidth / canvasWidth - 1;
	const halfFovTan = Math.tan((camera.fov * Math.PI) / 360);
	const aspect = camera.aspect > 0 ? camera.aspect : canvasWidth / 1;
	return -targetNDC * halfFovTan * aspect * camera.filmGauge;
}
const MAX_DELTA = 0.05;
const DEFAULT_CAMERA = {
	// X=0: filmOffset already centers world-origin on the naia column → auto-aligns with chat app.
	position: { x: 0, y: 1.27, z: -1.83 },
	target: { x: 0, y: 1.09, z: -0.02 },
};

interface SavedCamera {
	px: number;
	py: number;
	pz: number;
	tx: number;
	ty: number;
	tz: number;
}

function loadCameraState(): SavedCamera | null {
	const value = getUiPreference<unknown>(
		UI_PREFERENCE_KEYS.avatarCamera,
		null,
	);
	if (!value || typeof value !== "object") return null;
	const camera = value as Partial<SavedCamera>;
	const values = [camera.px, camera.py, camera.pz, camera.tx, camera.ty, camera.tz];
	return values.every((part) => typeof part === "number" && Number.isFinite(part))
		? (camera as SavedCamera)
		: null;
}

function cameraStateSignature(camera: SavedCamera | null): string {
	return camera
		? [camera.px, camera.py, camera.pz, camera.tx, camera.ty, camera.tz].join(",")
		: "default";
}

export { clearSavedCamera } from "../lib/avatar/camera-actions";

function saveCameraState(camera: PerspectiveCamera, target: Vector3): void {
	const state: SavedCamera = {
		px: camera.position.x,
		py: camera.position.y,
		pz: camera.position.z,
		tx: target.x,
		ty: target.y,
		tz: target.z,
	};
	void patchUiPreferences({ [UI_PREFERENCE_KEYS.avatarCamera]: state });
}

const BLINK_DURATION = 0.2;
const MIN_BLINK_INTERVAL = 1;
const MAX_BLINK_INTERVAL = 6;

function randomBlinkInterval() {
	return (
		Math.random() * (MAX_BLINK_INTERVAL - MIN_BLINK_INTERVAL) +
		MIN_BLINK_INTERVAL
	);
}

function normalizeLocalPath(path: string): string {
	if (!path.startsWith("file://")) return path;
	try {
		return decodeURIComponent(new URL(path).pathname);
	} catch {
		return path.replace(/^file:\/\//, "");
	}
}

function isAbsoluteLocalFilePath(path: string): boolean {
	// Unix absolute path
	if (path.startsWith("/")) return true;
	// Windows absolute path: C:\ or D:/ etc.
	return /^[A-Za-z]:[/\\]/.test(path);
}

function resolveAssetUrl(path: string): string {
	const normalized = normalizeLocalPath(path);
	if (normalized.startsWith("http://localhost")) {
		return normalized.replace(
			/^http:\/\/localhost\/?/,
			"http://asset.localhost/",
		);
	}
	// Relative web-asset paths — normalize to absolute web path
	if (normalized.startsWith("avatars/") || normalized.startsWith("assets/")) {
		return isWebMode()
			? resolveWebPublicAssetUrl(`/${normalized}`)
			: `/${normalized}`;
	}
	if (
		normalized.startsWith("/assets/") ||
		normalized.startsWith("/avatars/") ||
		normalized.startsWith("asset:") ||
		normalized.startsWith("http://asset.localhost") ||
		normalized.startsWith("tauri://") ||
		normalized.startsWith("blob:") ||
		normalized.startsWith("data:")
	) {
		return isWebMode() ? resolveWebPublicAssetUrl(normalized) : normalized;
	}
	const assetUrl = convertFileSrc(normalized);
	return normalizeTauriAssetUrl(assetUrl);
}

interface AnimationState {
	isBlinking: boolean;
	blinkProgress: number;
	timeSinceLastBlink: number;
	nextBlinkTime: number;
	nextSaccadeAfter: number;
	fixationTarget: Vector3;
	timeSinceLastSaccade: number;
}

function createAnimationState(): AnimationState {
	return {
		isBlinking: false,
		blinkProgress: 0,
		timeSinceLastBlink: 0,
		nextBlinkTime: randomBlinkInterval(),
		nextSaccadeAfter: -1,
		fixationTarget: new Vector3(),
		timeSinceLastSaccade: 0,
	};
}

function updateBlink(
	vrm: VRM,
	delta: number,
	state: AnimationState,
	blinkName: string,
) {
	if (!vrm.expressionManager) return;

	state.timeSinceLastBlink += delta;

	if (!state.isBlinking && state.timeSinceLastBlink >= state.nextBlinkTime) {
		state.isBlinking = true;
		state.blinkProgress = 0;
	}

	if (state.isBlinking) {
		state.blinkProgress += delta / BLINK_DURATION;
		const blinkValue = Math.sin(Math.PI * state.blinkProgress);
		vrm.expressionManager.setValue(blinkName, blinkValue);

		if (state.blinkProgress >= 1) {
			state.isBlinking = false;
			state.timeSinceLastBlink = 0;
			vrm.expressionManager.setValue(blinkName, 0);
			state.nextBlinkTime = randomBlinkInterval();
		}
	}
}

function updateSaccade(vrm: VRM, delta: number, state: AnimationState) {
	if (!vrm.expressionManager || !vrm.lookAt) return;

	if (state.timeSinceLastSaccade >= state.nextSaccadeAfter) {
		state.fixationTarget.set(
			LOOK_AT_TARGET.x + randFloat(-0.25, 0.25),
			LOOK_AT_TARGET.y + randFloat(-0.25, 0.25),
			LOOK_AT_TARGET.z,
		);
		state.timeSinceLastSaccade = 0;
		state.nextSaccadeAfter = randomSaccadeInterval() / 1000;
	}

	if (!vrm.lookAt.target) {
		vrm.lookAt.target = new Object3D();
	}

	vrm.lookAt.target.position.lerp(state.fixationTarget, 1);
	vrm.lookAt.update(delta);

	state.timeSinceLastSaccade += delta;
}

// Background is now handled by the app-level video/image layer — canvas is transparent.

export function AvatarCanvas() {
	const containerRef = useRef<HTMLDivElement>(null);
	const debugRef = useRef<HTMLDivElement>(null);
	const modelPath = useAvatarStore((s) => s.modelPath);
	const isLoaded = useAvatarStore((s) => s.isLoaded);
	const animationPath = useAvatarStore((s) => s.animationPath);
	const setLoaded = useAvatarStore((s) => s.setLoaded);
	const setLoadProgress = useAvatarStore((s) => s.setLoadProgress);
	const [loadError, setLoadError] = useState("");
	const [loadStage, setLoadStage] = useState("idle");

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		if (!modelPath) {
			setLoaded(false);
			setLoadStage("idle");
			return;
		}

		let disposed = false;
		let frameId = 0;
		const clock = new Clock();
		const animState = createAnimationState();
		let vrm: VRM | null = null;
		const createdObjectUrls: string[] = [];
		let mixer: AnimationMixer | null = null;
		let emotionCtrl: ReturnType<typeof createEmotionController> | null = null;
		let mouth: ReturnType<typeof createVrmMouthController> | null = null;
		let blinkExprName = "blink";

		// Renderer — WebGL context creation can fail on a host without a usable
		// graphics context. Keep that failure in the component state so the shell
		// shows the same localized load notice used for model failures.
		let initializedRenderer: WebGLRenderer | null = null;
		try {
			initializedRenderer = new WebGLRenderer({ antialias: true, alpha: true });
			initializedRenderer.setPixelRatio(resolveVrmPixelRatio());
			initializedRenderer.setSize(
				container.clientWidth,
				container.clientHeight,
			);
			container.appendChild(initializedRenderer.domElement);
			// Prevent WebView2 context menu so right-click drag (pan) reaches OrbitControls
			initializedRenderer.domElement.addEventListener(
				"contextmenu",
				(e) => e.preventDefault(),
			);
		} catch (err) {
			if (initializedRenderer) {
				if (container.contains(initializedRenderer.domElement)) {
					container.removeChild(initializedRenderer.domElement);
				}
				try {
					initializedRenderer.dispose();
				} catch (disposeErr) {
					Logger.warn(
						"AvatarCanvas",
						"Failed to dispose WebGL renderer after setup error",
						{
							error: String(disposeErr),
						},
					);
				}
			}
			const error = String(err);
			setLoadError(`webgl: ${error}`);
			setLoadStage("error:webgl");
			setLoaded(false);
			Logger.error("AvatarCanvas", "WebGL renderer initialization failed", {
				error,
				modelPath,
			});
			return () => {
				Logger.debug("AvatarCanvas", "Disposed");
			};
		}
		if (!initializedRenderer) return;
		const renderer = initializedRenderer;

		// Scene — transparent background (background video/image is handled by the app layer)
		const scene = new Scene();

		// Lighting — required for VRM MToon/PBR materials
		const ambientLight = new AmbientLight(0xffffff, 0.7);
		scene.add(ambientLight);

		const directionalLight = new DirectionalLight(0xffffff, 0.8);
		directionalLight.position.set(0.5, 1.0, 0.5).normalize();
		scene.add(directionalLight);

		// Camera — FOV 50 gives enough horizontal room to prevent edge-clipping during orbit.
		const camera = new PerspectiveCamera(
			50,
			container.clientWidth / container.clientHeight,
			0.1,
			100,
		);

		// OrbitControls
		const controls = new OrbitControls(camera, renderer.domElement);
		controls.enableDamping = true;
		controls.dampingFactor = 0.1;
		controls.enablePan = false;
		controls.enableRotate = false;
		controls.enableZoom = true;
		controls.minDistance = 0.1;
		controls.maxDistance = 10;
		controls.maxPolarAngle = Math.PI * 0.85;
		controls.minPolarAngle = 0.1;
		// Prevent OrbitControls from capturing left/right pointer events —
		// rotate and pan are handled by AiControlBar buttons instead.
		controls.mouseButtons = { LEFT: null as unknown as MOUSE, MIDDLE: MOUSE.DOLLY, RIGHT: null as unknown as MOUSE };

		_cameraActions.rotate = (dx, _dy) => {
			// Rotate the VRM model in place (Y-axis) instead of orbiting the camera.
			// This avoids pivot-drift issues and feels natural for a character viewer.
			if (vrm) {
				vrm.scene.rotation.y -= dx * 0.005;
			}
		};
		let lastModelCenter: Vector3 | null = null;

		_cameraActions.pan = (dx, dy) => {
			// Pan in camera-local XY plane (speed scales with distance to target)
			const dist = camera.position.distanceTo(controls.target);
			const panSpeed = dist * 0.001;
			const right = new Vector3()
				.crossVectors(
					camera.position.clone().sub(controls.target).normalize(),
					camera.up,
				)
				.normalize();
			const panOffset = new Vector3();
			panOffset.addScaledVector(right, -dx * panSpeed);
			panOffset.addScaledVector(camera.up, dy * panSpeed);
			controls.target.add(panOffset);
			camera.position.add(panOffset);
			controls.update();
		};
		_cameraActions.reset = () => {
			// X: use VRM model center X for auto-alignment with chat app (filmOffset centers x=0).
			const centerX = lastModelCenter ? lastModelCenter.x : DEFAULT_CAMERA.target.x;
			camera.position.set(centerX, DEFAULT_CAMERA.position.y, DEFAULT_CAMERA.position.z);
			controls.target.set(centerX, DEFAULT_CAMERA.target.y, DEFAULT_CAMERA.target.z);
			camera.lookAt(controls.target);
			camera.filmOffset = computeFilmOffset(camera, container.clientWidth);
			camera.updateProjectionMatrix();
			controls.update();
			clearSavedCamera();
		};
		_cameraActions.save = () => {
			saveCameraState(camera, controls.target);
		};

		const applyCameraState = (savedCam: SavedCamera | null) => {
			if (savedCam) {
				camera.position.set(savedCam.px, savedCam.py, savedCam.pz);
				controls.target.set(savedCam.tx, savedCam.ty, savedCam.tz);
				Logger.info("AvatarCanvas", "Camera restored from saved state");
			} else {
				camera.position.set(
					DEFAULT_CAMERA.position.x,
					DEFAULT_CAMERA.position.y,
					DEFAULT_CAMERA.position.z,
				);
				controls.target.set(
					DEFAULT_CAMERA.target.x,
					DEFAULT_CAMERA.target.y,
					DEFAULT_CAMERA.target.z,
				);
				Logger.info("AvatarCanvas", "Camera set to default position");
			}
			// Apply filmOffset so avatar appears in left naia column.
			camera.filmOffset = computeFilmOffset(camera, container.clientWidth);
			camera.updateProjectionMatrix();
			controls.update();
		};

		// Set the initial camera immediately, then listen for the ADK hydration
		// publish. Only a changed camera value is applied, so unrelated UI
		// preference hydration cannot reset a user's live camera.
		let appliedCameraSignature = "";
		const applyHydratedCamera = () => {
			const nextCamera = loadCameraState();
			const nextSignature = cameraStateSignature(nextCamera);
			if (nextSignature === appliedCameraSignature) return;
			appliedCameraSignature = nextSignature;
			applyCameraState(nextCamera);
		};
		applyHydratedCamera();
		const unsubscribeUiPreferences = subscribeUiPreferences(applyHydratedCamera);

		// Save camera on control change
		let saveTimeout: ReturnType<typeof setTimeout> | null = null;
		controls.addEventListener("change", () => {
			if (saveTimeout) clearTimeout(saveTimeout);
			saveTimeout = setTimeout(() => {
				saveCameraState(camera, controls.target);
			}, 500);
		});

		// Render loop — capped at 30 fps to free main thread
		const FRAME_MS = 1000 / 30;
		let lastRenderTime = 0;
		function tick(now: number) {
			if (disposed) return;
			frameId = requestAnimationFrame(tick);
			if (now - lastRenderTime < FRAME_MS) return;
			lastRenderTime = now;

			const delta = Math.min(clock.getDelta(), MAX_DELTA);

			controls.update();
			mouth?.restore();

			if (mixer) {
				mixer.update(delta);
			}

			if (vrm) {
				// idle 손이 펼쳐져 어색 → 살짝 주먹(humanoid.update 직전, 정규화 본 override).
				applyRelaxedFists(vrm);
				vrm.humanoid?.update();
				updateBlink(vrm, delta, animState, blinkExprName);
				updateSaccade(vrm, delta, animState);
				emotionCtrl?.update(delta);
				if (mouth) {
					const { isSpeaking, lipSyncSource } = useAvatarStore.getState();
					if (isSpeaking && lipSyncSource) mouth.apply(lipSyncSource());
				}
				vrm.expressionManager?.update();
				vrm.springBoneManager?.update(delta);
			}

			renderer.render(scene, camera);

			// Debug: show camera position
			if (debugRef.current) {
				const p = camera.position;
				const t = controls.target;
				debugRef.current.textContent =
					`pos: ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}\n` +
					`tgt: ${t.x.toFixed(2)}, ${t.y.toFixed(2)}, ${t.z.toFixed(2)}`;
			}
		}

		async function init() {
			let stage = "init";
			let localReadError = "";
			try {
				setLoadError("");
				setLoaded(false);
				setLoadStage(stage);
				// Convert absolute file paths for custom VRM models
				const normalizedModelPath = normalizeLocalPath(modelPath);
				const vrmUrl = resolveAssetUrl(normalizedModelPath);
				let localVrmBytes: Uint8Array | null = null;
				let resourcePath = "";
				if (isWebMode() && normalizedModelPath.startsWith("opfs://")) {
					try {
						stage = "read-opfs-vrm";
						setLoadStage(stage);
						const blob = await readWebSettingsAssetBlob(normalizedModelPath);
						localVrmBytes = new Uint8Array(await blob.arrayBuffer());
					} catch (err) {
						localReadError = String(err);
						Logger.warn("AvatarCanvas", "Failed to read OPFS VRM file", {
							error: String(err),
							path: normalizedModelPath,
						});
					}
				} else if (
					isAbsoluteLocalFilePath(normalizedModelPath) &&
					!normalizedModelPath.startsWith("/assets/") &&
					!normalizedModelPath.startsWith("/avatars/")
				) {
					try {
						stage = "read-local-binary";
						setLoadStage(stage);
						// Rust returns base64 to avoid JSON number-array OOM (14-26 MB VRM → ~200 MB JS heap).
						const b64 = await invoke<string>("read_local_binary", {
							path: normalizedModelPath,
							allowedBase: getAdkPath() ?? "",
						});
						const raw = atob(b64);
						const buf = new Uint8Array(raw.length);
						for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
						localVrmBytes = buf;
						const slash = Math.max(
							normalizedModelPath.lastIndexOf("/"),
							normalizedModelPath.lastIndexOf("\\"),
						);
						if (slash > 0) {
							resourcePath = resolveAssetUrl(
								normalizedModelPath.slice(0, slash + 1),
							);
						}
					} catch (err) {
						localReadError = String(err);
						Logger.warn("AvatarCanvas", "Failed to read local VRM file", {
							error: String(err),
							path: normalizedModelPath,
						});
					}
				}
				Logger.info("AvatarCanvas", "Loading VRM model", { modelPath, vrmUrl });

				const result = localVrmBytes
					? await (() => {
							stage = "load-local-vrm";
							setLoadStage(stage);
							const localVrmBuffer = new ArrayBuffer(localVrmBytes.byteLength);
							new Uint8Array(localVrmBuffer).set(localVrmBytes);
							return loadVrmFromArrayBuffer(
								localVrmBuffer,
								{
									scene,
									lookAt: true,
								},
								resourcePath,
							);
						})()
					: await (() => {
							stage = "load-url-vrm";
							setLoadStage(stage);
							return loadVrm(vrmUrl, {
								scene,
								lookAt: true,
								onProgress: (progress) => {
									if (progress.lengthComputable) {
										setLoadProgress(progress.loaded / progress.total);
									}
								},
							});
						})();

				if (disposed || !result) {
					if (!result) Logger.error("AvatarCanvas", "Failed to load VRM model");
					return;
				}

				vrm = result._vrm;

				// Always snap orbit pivot to model center so rotation orbits the character.
				lastModelCenter = result.modelCenter.clone();
				const pivotDiff = result.modelCenter.clone().sub(controls.target);
				camera.position.add(pivotDiff);
				controls.target.copy(result.modelCenter);
				controls.update();

				emotionCtrl = createEmotionController(vrm);
				const avatarState = useAvatarStore.getState();
				emotionCtrl.setEmotion(avatarState.currentEmotion);

				// Resolve blink expression name for VRM 0.0/1.0 compat
				if (vrm.expressionManager) {
					if (usesWebAgentCore()) {
						mouth = createVrmMouthController(vrm.expressionManager);
					}
					const resolve = buildExpressionResolver(
						vrm.expressionManager.expressionMap,
					);
					blinkExprName = resolve("blink") ?? "blink";
					const available = Object.keys(vrm.expressionManager.expressionMap);
					Logger.info("AvatarCanvas", "VRM expressions available", {
						count: available.length,
						names: available.join(", "),
						blinkResolved: blinkExprName,
					});
				}

				Logger.info("AvatarCanvas", "VRM model loaded", {
					center: `${result.modelCenter.x.toFixed(2)},${result.modelCenter.y.toFixed(2)},${result.modelCenter.z.toFixed(2)}`,
				});

				stage = "vrm-loaded";
				setLoadStage(stage);
				setLoaded(true);
				try {
					stage = "load-idle-animation";
					setLoadStage(stage);
					const vrmAnimation = await loadVRMAnimation(animationPath);
					if (disposed || !vrmAnimation) return;

					const clip = clipFromVRMAnimation(vrm, vrmAnimation);
					if (clip) {
						reAnchorRootPositionTrack(clip, vrm);
						mixer = new AnimationMixer(vrm.scene);
						const action = mixer.clipAction(clip);
						action.setLoop(LoopRepeat, Number.POSITIVE_INFINITY);
						action.play();
						Logger.info("AvatarCanvas", "Idle animation started");
					}
					stage = "ready";
					setLoadStage(stage);
				} catch (animationErr) {
					Logger.warn("AvatarCanvas", "Idle animation load failed", {
						error: String(animationErr),
						animationPath,
					});
					stage = "ready";
					setLoadStage(stage);
				}
			} catch (err) {
				setLoadError(
					`${stage}: ${String(err)}${localReadError ? ` | local-read: ${localReadError}` : ""}`,
				);
				setLoadStage(`error:${stage}`);
				setLoaded(false);
				Logger.error("AvatarCanvas", "VRM initialization failed", {
					error: String(err),
					modelPath,
				});
			}
		}

		// Subscribe to currentEmotion changes for avatar expression
		let prevEmotion = "neutral";
		const unsubEmotion = useAvatarStore.subscribe((state) => {
			if (state.currentEmotion !== prevEmotion) {
				prevEmotion = state.currentEmotion;
				mouth?.restore();
				emotionCtrl?.setEmotion(state.currentEmotion);
			}
		});

		init();
		clock.start();
		frameId = requestAnimationFrame(tick);

		function onResize() {
			if (disposed || !container) return;
			const w = container.clientWidth;
			const h = container.clientHeight;
			if (w === 0 || h === 0) return;
			renderer.setSize(w, h);
			camera.aspect = w / h;
			camera.filmOffset = computeFilmOffset(camera, w);
			camera.updateProjectionMatrix();
		}
		// Also update filmOffset when naia column width changes
		window.addEventListener("naia-width-changed", onResize);
		const ro = new ResizeObserver(onResize);
		ro.observe(container);

		return () => {
			disposed = true;
			ro.disconnect();
			window.removeEventListener("naia-width-changed", onResize);
			cancelAnimationFrame(frameId);
			unsubEmotion();
			unsubscribeUiPreferences();
			if (saveTimeout) clearTimeout(saveTimeout);
			// Save camera position on unmount
			saveCameraState(camera, controls.target);
			_cameraActions.rotate = () => {};
			_cameraActions.pan = () => {};
			_cameraActions.reset = () => {};
			_cameraActions.save = () => {};
			controls.dispose();
			renderer.dispose();
			for (const url of createdObjectUrls) {
				URL.revokeObjectURL(url);
			}
			if (container.contains(renderer.domElement)) {
				container.removeChild(renderer.domElement);
			}
			Logger.debug("AvatarCanvas", "Disposed");
		};
	}, [modelPath, animationPath, setLoaded, setLoadProgress]);

	// 화면이 비었을 때 **왜 비었는지** 를 말한다.
	//
	// 아바타 모델은 ADK 가 가진 자산이라 기본값이 빈 문자열이다. 그래서 아직
	// 캐릭터를 고르지 않았거나, 골라 둔 파일이 사라졌거나, 불러오다 실패하면
	// 이 자리가 그냥 검게 남는다. 예전에는 그 사실이 `data-avatar-load-error`
	// 속성과 로그에만 있었다 — 사람이 보는 화면에는 한 글자도 없었다. 첫 실행
	// 탐색에서 스플래시가 걷힌 뒤 아무것도 없는 화면이 나온 것이 그것이다(#574).
	const notice = avatarEmptyNotice(modelPath, loadStage);

	return (
		<div
			ref={containerRef}
			data-avatar-loaded={isLoaded ? "true" : "false"}
			data-avatar-model-path={modelPath}
			data-avatar-load-error={loadError}
			data-avatar-load-stage={loadStage}
			style={{
				width: "100%",
				height: "100%",
				position: "relative",
				opacity:
					loadStage === "ready" || loadStage.startsWith("error:") || !modelPath
						? 1
						: 0,
				transition: "opacity 0.3s ease",
			}}
		>
			{notice && (
				<div
					data-testid="avatar-empty-state"
					style={{
						position: "absolute",
						inset: 0,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						padding: "0 32px",
						textAlign: "center",
						fontSize: scaledFontSize(13),
						lineHeight: 1.6,
						color: "rgba(255,255,255,0.55)",
						// 이 안내가 클릭을 먹으면 그 뒤의 화면을 못 쓴다. 브라우저 앱의
						// 오류 덮개가 정확히 그 사고를 낸 적이 있다(92-browser-app-clicks).
						pointerEvents: "none",
					}}
				>
					{notice}
				</div>
			)}
			<div
				ref={debugRef}
				style={{
					position: "absolute",
					bottom: 4,
					left: 4,
					fontSize: scaledFontSize(9),
					fontFamily: "monospace",
					color: "rgba(255,255,255,0.5)",
					whiteSpace: "pre",
					pointerEvents: "none",
					zIndex: 1,
				}}
			/>
		</div>
	);
}
