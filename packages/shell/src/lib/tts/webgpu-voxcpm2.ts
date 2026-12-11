/**
 * Browser-native VoxCPM2 ONNX WebGPU voice engine (2nd-stage implementation).
 *
 * Design constraints:
 * - Zero static import of `onnxruntime-web` so `packages/shell/bundle-budget.json`
 *   is unaffected until the user explicitly enables WebGPU VoxCPM2.
 * - Strict VRAM mutual exclusion with in-browser WebLLM (`provider === "webllm"`):
 *   a single browser WebGPU adapter cannot safely hold both a quantized 4B LLM
 *   and the ~1.5 GB VoxCPM2 ONNX graph simultaneously without OOM/device loss.
 * - OPFS cache (`naia-webgpu-voxcpm2/`) stores quantized ONNX artifacts locally
 *   (`danyalmalik/VoxCPM2-ONNX-WebGPU` ~1.45 GB + `audio_vae_encoder.onnx`).
 */

import { WEBGPU_VOXCPM2_MODEL_ID } from "../llm/model-defaults";
import { Logger } from "../logger";
import { emitModelDownloadEvent } from "../telemetry/ui-click-tracker";

export const WEBGPU_VOXCPM2_CONFIG_KEY = "naia-webgpu-voxcpm2-config";
export const WEBGPU_VOXCPM2_OPFS_DIR = "naia-webgpu-voxcpm2";
export const WEBGPU_VOXCPM2_SAMPLE_RATE = 24_000;

export const DEFAULT_WEBGPU_VOXCPM2_BASE_URL =
	"https://huggingface.co/danyalmalik/VoxCPM2-ONNX-WebGPU/resolve/main";
export const DEFAULT_WEBGPU_VOXCPM2_ENCODER_URL =
	"https://huggingface.co/ai4all8/VoxCPM2-ONNX/resolve/main/audio_vae_encoder.onnx";

export interface WebGpuVoxCpm2Artifact {
	id: string;
	/** Flat file name stored inside OPFS cache directory (no slashes). */
	fileName: string;
	/** Remote relative path (e.g. `onnx/base_lm_q4.onnx`) or full URL. */
	url: string;
	approxBytes: number;
	/** `"onnx"` creates an ORT InferenceSession; `"asset"` / `"external-data"` is fetched & cached only. */
	kind: "onnx" | "asset" | "external-data";
	/** Optional external weights file name (e.g. `audio_vae_encoder.onnx.data`). */
	externalDataId?: string;
	optional?: boolean;
}

export interface WebGpuVoxCpm2Config {
	enabled: boolean;
	modelBaseUrl: string;
	encoderUrl: string;
	useReferenceAudio: boolean;
}

export type WebGpuVoxCpm2IneligibleReason =
	| "webgpu-unsupported"
	| "webllm-vram-conflict";

export interface WebGpuVoxCpm2Eligibility {
	allowed: boolean;
	reason?: WebGpuVoxCpm2IneligibleReason;
	message?: string;
}

export interface WebGpuVoxCpm2Progress {
	phase: "checking" | "downloading" | "loading" | "ready" | "error";
	artifactId?: string;
	loadedBytes: number;
	totalBytes: number;
	percent: number;
	message: string;
}

export interface WebGpuVoxCpm2CacheStatus {
	supported: boolean;
	cachedFiles: string[];
	cachedBytes: number;
	totalExpectedBytes: number;
	complete: boolean;
}

export interface OrtInferenceSessionLike {
	run(
		feeds: Record<string, unknown>,
	): Promise<Record<string, { data: Float32Array | Int16Array | number[] }>>;
	release?: () => Promise<void> | void;
}

export interface OrtWebGpuModuleLike {
	env?: {
		wasm?: {
			wasmPaths?: string | { mjs?: string; wasm?: string };
		};
	};
	InferenceSession: {
		create(
			bufferOrUri: Uint8Array | ArrayBuffer | string,
			options?: {
				executionProviders?: string[];
				externalData?: Array<{ path: string; data: Uint8Array }>;
			},
		): Promise<OrtInferenceSessionLike>;
	};
	Tensor?: new (
		type: string,
		data: Float32Array | BigInt64Array | Int32Array,
		dims: readonly number[],
	) => unknown;
}

export type OrtWebGpuLoader = () => Promise<OrtWebGpuModuleLike>;

const DEFAULT_CONFIG: WebGpuVoxCpm2Config = {
	enabled: false,
	modelBaseUrl: DEFAULT_WEBGPU_VOXCPM2_BASE_URL,
	encoderUrl: DEFAULT_WEBGPU_VOXCPM2_ENCODER_URL,
	useReferenceAudio: true,
};

function envOverride(key: string): string {
	try {
		const env = (import.meta as unknown as { env?: Record<string, string> })
			.env;
		return typeof env?.[key] === "string" ? env[key].trim() : "";
	} catch {
		return "";
	}
}

export function getDefaultWebGpuVoxCpm2Config(): WebGpuVoxCpm2Config {
	return {
		...DEFAULT_CONFIG,
		modelBaseUrl:
			envOverride("VITE_NAIA_WEBGPU_VOXCPM2_BASE_URL") ||
			DEFAULT_WEBGPU_VOXCPM2_BASE_URL,
		encoderUrl:
			envOverride("VITE_NAIA_WEBGPU_VOXCPM2_ENCODER_URL") ||
			DEFAULT_WEBGPU_VOXCPM2_ENCODER_URL,
	};
}

export function loadWebGpuVoxCpm2Config(): WebGpuVoxCpm2Config {
	const defaults = getDefaultWebGpuVoxCpm2Config();
	try {
		const raw = localStorage.getItem(WEBGPU_VOXCPM2_CONFIG_KEY);
		if (!raw) return defaults;
		const parsed = JSON.parse(raw) as Partial<WebGpuVoxCpm2Config>;
		return {
			enabled: Boolean(parsed.enabled),
			modelBaseUrl:
				typeof parsed.modelBaseUrl === "string" && parsed.modelBaseUrl.trim()
					? parsed.modelBaseUrl.trim().replace(/\/+$/, "")
					: defaults.modelBaseUrl,
			encoderUrl:
				typeof parsed.encoderUrl === "string" && parsed.encoderUrl.trim()
					? parsed.encoderUrl.trim()
					: defaults.encoderUrl,
			useReferenceAudio:
				typeof parsed.useReferenceAudio === "boolean"
					? parsed.useReferenceAudio
					: defaults.useReferenceAudio,
		};
	} catch {
		return defaults;
	}
}

export function saveWebGpuVoxCpm2Config(
	patch: Partial<WebGpuVoxCpm2Config>,
): WebGpuVoxCpm2Config {
	const next: WebGpuVoxCpm2Config = {
		...loadWebGpuVoxCpm2Config(),
		...patch,
	};
	try {
		localStorage.setItem(WEBGPU_VOXCPM2_CONFIG_KEY, JSON.stringify(next));
	} catch {
		// Ignore storage quota / private mode failures
	}
	return next;
}

export function isWebGpuVoxCpm2Enabled(): boolean {
	return loadWebGpuVoxCpm2Config().enabled;
}

export function hasNavigatorWebGpu(): boolean {
	return (
		typeof navigator !== "undefined" &&
		Boolean((navigator as unknown as { gpu?: { requestAdapter?: unknown } }).gpu)
	);
}

/**
 * Checks whether browser-native WebGPU VoxCPM2 can be enabled/executed.
 * Enforces strict mutual exclusion with in-browser WebLLM to prevent single-GPU
 * VRAM contention and WebGPU device loss.
 */
export function checkWebGpuVoxCpm2Eligibility(opts: {
	activeLlmProvider?: string | null;
	webLlmRunning?: boolean;
	hasWebGpu?: boolean;
}): WebGpuVoxCpm2Eligibility {
	const gpuOk = opts.hasWebGpu ?? hasNavigatorWebGpu();
	if (!gpuOk) {
		return {
			allowed: false,
			reason: "webgpu-unsupported",
			message:
				"이 브라우저는 기기 내 음성 합성을 지원하지 않습니다. 최신 Chrome 또는 Edge에서 사용해 주세요.",
		};
	}
	const provider = (opts.activeLlmProvider ?? "").trim().toLowerCase();
	if (provider === "webllm" || opts.webLlmRunning) {
		return {
			allowed: false,
			reason: "webllm-vram-conflict",
			message:
				"브라우저 내장 AI 모델과 브라우저 내장 음성은 그래픽 메모리 충돌을 막기 위해 동시에 사용할 수 없습니다. 클라우드 AI 또는 NAIA Bridge로 전환한 뒤 활성화하세요.",
		};
	}
	return { allowed: true };
}

/**
 * Called when the user switches the active LLM provider. If switching to
 * `webllm`, automatically disables WebGPU VoxCPM2 and releases ONNX sessions.
 * Returns `true` if WebGPU VoxCPM2 was disabled due to the VRAM guard.
 */
export async function enforceWebGpuVoiceVramGuard(
	nextLlmProvider: string | null | undefined,
): Promise<boolean> {
	const normalized = (nextLlmProvider ?? "").trim().toLowerCase();
	if (normalized !== "webllm") return false;
	const cfg = loadWebGpuVoxCpm2Config();
	if (!cfg.enabled) return false;
	saveWebGpuVoxCpm2Config({ enabled: false });
	await getWebGpuVoxCpm2Runtime().dispose();
	Logger.info(
		"tts-webgpu",
		"Auto-disabled WebGPU VoxCPM2 because active LLM switched to WebLLM (VRAM mutual exclusion)",
	);
	return true;
}

export function buildWebGpuVoxCpm2Artifacts(
	cfg: WebGpuVoxCpm2Config = loadWebGpuVoxCpm2Config(),
): WebGpuVoxCpm2Artifact[] {
	const base = cfg.modelBaseUrl.replace(/\/+$/, "");
	const artifacts: WebGpuVoxCpm2Artifact[] = [
		{
			id: "config",
			fileName: "config.json",
			url: `${base}/config.json`,
			approxBytes: 4_000,
			kind: "asset",
		},
		{
			id: "tokenizer",
			fileName: "tokenizer.json",
			url: `${base}/tokenizer.json`,
			approxBytes: 3_900_000,
			kind: "asset",
		},
		{
			id: "text-embed",
			fileName: "text_embed_q4.onnx",
			url: `${base}/onnx/text_embed_q4.onnx`,
			approxBytes: 98_600_000,
			kind: "onnx",
		},
		{
			id: "base-lm",
			fileName: "base_lm_q4.onnx",
			url: `${base}/onnx/base_lm_q4.onnx`,
			approxBytes: 902_500_000,
			kind: "onnx",
		},
		{
			id: "residual-lm",
			fileName: "residual_lm_q4.onnx",
			url: `${base}/onnx/residual_lm_q4.onnx`,
			approxBytes: 247_800_000,
			kind: "onnx",
		},
		{
			id: "feat-encoder",
			fileName: "feat_encoder_q4.onnx",
			url: `${base}/onnx/feat_encoder_q4.onnx`,
			approxBytes: 173_500_000,
			kind: "onnx",
		},
		{
			id: "bridge",
			fileName: "bridge_q4.onnx",
			url: `${base}/onnx/bridge_q4.onnx`,
			approxBytes: 9_650_000,
			kind: "onnx",
		},
		{
			id: "dit-step",
			fileName: "dit_step_q4.onnx",
			url: `${base}/onnx/dit_step_q4.onnx`,
			approxBytes: 142_600_000,
			kind: "onnx",
		},
		{
			id: "vae-decoder",
			fileName: "vae_decoder_q4c8.onnx",
			url: `${base}/onnx/vae_decoder_q4c8.onnx`,
			approxBytes: 54_400_000,
			kind: "onnx",
		},
	];
	if (cfg.useReferenceAudio && cfg.encoderUrl) {
		const encDataUrl = cfg.encoderUrl.endsWith(".onnx")
			? `${cfg.encoderUrl}.data`
			: `${cfg.encoderUrl.replace(/\/+$/, "")}/audio_vae_encoder.onnx.data`;
		artifacts.push(
			{
				id: "audio-vae-encoder-data",
				fileName: "audio_vae_encoder.onnx.data",
				url: encDataUrl,
				approxBytes: 201_500_000,
				kind: "external-data",
				optional: true,
			},
			{
				id: "audio-vae-encoder",
				fileName: "audio_vae_encoder.onnx",
				url: cfg.encoderUrl,
				approxBytes: 750_000,
				kind: "onnx",
				externalDataId: "audio-vae-encoder-data",
				optional: true,
			},
		);
	}
	return artifacts;
}

async function openOpfsCacheDir(
	create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
	if (
		typeof navigator === "undefined" ||
		typeof navigator.storage?.getDirectory !== "function"
	) {
		return null;
	}
	try {
		const root = await navigator.storage.getDirectory();
		return await root.getDirectoryHandle(WEBGPU_VOXCPM2_OPFS_DIR, { create });
	} catch {
		return null;
	}
}

export async function getWebGpuVoxCpm2CacheStatus(
	cfg: WebGpuVoxCpm2Config = loadWebGpuVoxCpm2Config(),
): Promise<WebGpuVoxCpm2CacheStatus> {
	const artifacts = buildWebGpuVoxCpm2Artifacts(cfg);
	const totalExpectedBytes = artifacts.reduce(
		(sum, a) => sum + a.approxBytes,
		0,
	);
	const dir = await openOpfsCacheDir(false);
	if (!dir) {
		const supported =
			typeof navigator !== "undefined" &&
			typeof navigator.storage?.getDirectory === "function";
		return {
			supported,
			cachedFiles: [],
			cachedBytes: 0,
			totalExpectedBytes,
			complete: false,
		};
	}
	const cachedFiles: string[] = [];
	let cachedBytes = 0;
	for (const art of artifacts) {
		try {
			const fh = await dir.getFileHandle(art.fileName, { create: false });
			const file = await fh.getFile();
			if (file.size > 0) {
				cachedFiles.push(art.fileName);
				cachedBytes += file.size;
			}
		} catch {
			// File not cached yet
		}
	}
	const requiredFiles = artifacts
		.filter((a) => !a.optional)
		.map((a) => a.fileName);
	const complete = requiredFiles.every((f) => cachedFiles.includes(f));
	return {
		supported: true,
		cachedFiles,
		cachedBytes,
		totalExpectedBytes,
		complete,
	};
}

export async function clearWebGpuVoxCpm2Cache(): Promise<void> {
	await getWebGpuVoxCpm2Runtime().dispose();
	if (
		typeof navigator === "undefined" ||
		typeof navigator.storage?.getDirectory !== "function"
	) {
		return;
	}
	try {
		const root = await navigator.storage.getDirectory();
		await root.removeEntry(WEBGPU_VOXCPM2_OPFS_DIR, { recursive: true });
	} catch {
		// Directory did not exist
	}
}

async function readOrDownloadArtifact(
	artifact: WebGpuVoxCpm2Artifact,
	opts: {
		fetchImpl: typeof fetch;
		signal?: AbortSignal;
		onChunk?: (loadedInFile: number) => void;
	},
): Promise<Uint8Array> {
	const dir = await openOpfsCacheDir(true);
	if (dir) {
		try {
			const existing = await dir.getFileHandle(artifact.fileName, {
				create: false,
			});
			const file = await existing.getFile();
			if (file.size > 0) {
				opts.onChunk?.(file.size);
				return new Uint8Array(await file.arrayBuffer());
			}
		} catch {
			// Not cached yet
		}
	}

	const resp = await opts.fetchImpl(artifact.url, { signal: opts.signal });
	if (!resp.ok) {
		throw new Error(
			`브라우저 내장 음성 모델 다운로드 실패 (${artifact.fileName}: HTTP ${resp.status})`,
		);
	}
	const buf = new Uint8Array(await resp.arrayBuffer());
	opts.onChunk?.(buf.byteLength);

	if (dir) {
		try {
			const fh = await dir.getFileHandle(artifact.fileName, { create: true });
			const writable = await fh.createWritable();
			await writable.write(buf);
			await writable.close();
		} catch (err) {
			Logger.warn("tts-webgpu", "Failed to persist artifact to OPFS cache", {
				fileName: artifact.fileName,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
	return buf;
}

const DEFAULT_ORT_WEBGPU_WASM_URL =
	"https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.asyncify.wasm";

/**
 * Dynamically loads `onnxruntime-web/webgpu` at runtime in a lazy deferred
 * chunk without adding it to the static entry bundle.
 *
 * Uses the external-wasm build (aliased in vite.config.ts) with the JS glue
 * served from `'self'` (`?url`, CSP-compliant) and the ~28 MB `.wasm` binary
 * fetched lazily from CDN (or `VITE_NAIA_ORT_WEBGPU_WASM_URL`) so `dist/` and
 * `dist-web/` stay within bundle size budgets.
 */
async function defaultLoadOrtWebGpu(): Promise<OrtWebGpuModuleLike> {
	const mod = (await import("onnxruntime-web/webgpu")) as unknown as
		| OrtWebGpuModuleLike
		| { default?: OrtWebGpuModuleLike };
	const ort =
		"InferenceSession" in mod && mod.InferenceSession
			? mod
			: "default" in mod && mod.default?.InferenceSession
				? mod.default
				: null;
	if (!ort) {
		throw new Error("브라우저 음성 런타임을 불러올 수 없습니다.");
	}
	if (ort.env?.wasm && !ort.env.wasm.wasmPaths) {
		const mjsMod = await import(
			"onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url"
		);
		ort.env.wasm.wasmPaths = {
			mjs: mjsMod.default,
			wasm:
				envOverride("VITE_NAIA_ORT_WEBGPU_WASM_URL") ||
				DEFAULT_ORT_WEBGPU_WASM_URL,
		};
	}
	return ort;
}

function encodeFloat32PcmToWavBase64(
	samples: Float32Array | Int16Array | number[],
	sampleRate: number,
): string {
	const count = samples.length;
	const buf = new ArrayBuffer(44 + count * 2);
	const v = new DataView(buf);
	const writeStr = (offset: number, s: string) => {
		for (let i = 0; i < s.length; i++) v.setUint8(offset + i, s.charCodeAt(i));
	};
	writeStr(0, "RIFF");
	v.setUint32(4, 36 + count * 2, true);
	writeStr(8, "WAVE");
	writeStr(12, "fmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true);
	v.setUint16(22, 1, true);
	v.setUint32(24, sampleRate, true);
	v.setUint32(28, sampleRate * 2, true);
	v.setUint16(32, 2, true);
	v.setUint16(34, 16, true);
	writeStr(36, "data");
	v.setUint32(40, count * 2, true);

	let offset = 44;
	const isInt16 = samples instanceof Int16Array;
	for (let i = 0; i < count; i++) {
		const sample = isInt16
			? samples[i]
			: Math.max(-1, Math.min(1, Number(samples[i]) || 0)) * 0x7fff;
		v.setInt16(offset, Math.round(sample), true);
		offset += 2;
	}
	const bytes = new Uint8Array(buf);
	let binary = "";
	const CHUNK = 0x8000;
	for (let i = 0; i < bytes.length; i += CHUNK) {
		binary += String.fromCharCode(
			...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)),
		);
	}
	return btoa(binary);
}

function encodeTextTokens(text: string): BigInt64Array {
	const encoded = new TextEncoder().encode(text.trim());
	const tokens = new BigInt64Array(encoded.length);
	for (let i = 0; i < encoded.length; i++) {
		tokens[i] = BigInt(encoded[i]);
	}
	return tokens;
}

function decodeBase64ToFloat32(base64: string): Float32Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	const pcmOffset = bytes.length > 44 && binary.startsWith("RIFF") ? 44 : 0;
	const sampleCount = Math.floor((bytes.length - pcmOffset) / 2);
	const view = new DataView(bytes.buffer, pcmOffset, sampleCount * 2);
	const out = new Float32Array(sampleCount);
	for (let i = 0; i < sampleCount; i++) {
		out[i] = view.getInt16(i * 2, true) / 0x8000;
	}
	return out;
}

export class WebGpuVoxCpm2Runtime {
	private sessions = new Map<string, OrtInferenceSessionLike>();
	private ortModule: OrtWebGpuModuleLike | null = null;
	private loadingPromise: Promise<void> | null = null;
	private ortLoader: OrtWebGpuLoader;
	private fetchImpl: typeof fetch;

	constructor(opts?: {
		ortLoader?: OrtWebGpuLoader;
		fetchImpl?: typeof fetch;
	}) {
		this.ortLoader = opts?.ortLoader ?? defaultLoadOrtWebGpu;
		this.fetchImpl = opts?.fetchImpl ?? ((...args) => fetch(...args));
	}

	isReady(): boolean {
		return (
			this.sessions.has("text-embed") &&
			this.sessions.has("base-lm") &&
			this.sessions.has("residual-lm") &&
			this.sessions.has("dit-step") &&
			this.sessions.has("vae-decoder")
		);
	}

	async preload(opts?: {
		activeLlmProvider?: string | null;
		webLlmRunning?: boolean;
		onProgress?: (progress: WebGpuVoxCpm2Progress) => void;
		signal?: AbortSignal;
	}): Promise<void> {
		const eligibility = checkWebGpuVoxCpm2Eligibility({
			activeLlmProvider: opts?.activeLlmProvider,
			webLlmRunning: opts?.webLlmRunning,
		});
		if (!eligibility.allowed) {
			throw new Error(eligibility.message || "브라우저 내장 음성을 사용할 수 없습니다.");
		}
		if (this.isReady()) {
			opts?.onProgress?.({
				phase: "ready",
				loadedBytes: 1,
				totalBytes: 1,
				percent: 100,
				message: "브라우저 내장 음성 준비 완료",
			});
			return;
		}
		if (this.loadingPromise) return this.loadingPromise;

		this.loadingPromise = (async () => {
			const cfg = loadWebGpuVoxCpm2Config();
			const artifacts = buildWebGpuVoxCpm2Artifacts(cfg);
			const totalBytes = artifacts.reduce((sum, a) => sum + a.approxBytes, 0);
			let loadedSoFar = 0;

			opts?.onProgress?.({
				phase: "checking",
				loadedBytes: 0,
				totalBytes,
				percent: 0,
				message: "음성 런타임 확인 중...",
			});

			this.ortModule = await this.ortLoader();
			const externalDataBuffers = new Map<string, { fileName: string; bytes: Uint8Array }>();

			for (const art of artifacts) {
				if (opts?.signal?.aborted) {
					throw new DOMException("Aborted", "AbortError");
				}
				opts?.onProgress?.({
					phase: "downloading",
					artifactId: art.id,
					loadedBytes: loadedSoFar,
					totalBytes,
					percent: Math.min(95, Math.round((loadedSoFar / totalBytes) * 100)),
					message: `${art.fileName} 준비 중...`,
				});
				try {
					const bytes = await readOrDownloadArtifact(art, {
						fetchImpl: this.fetchImpl,
						signal: opts?.signal,
					});
					loadedSoFar += art.approxBytes;
					if (art.kind === "external-data") {
						externalDataBuffers.set(art.id, { fileName: art.fileName, bytes });
						continue;
					}
					if (art.kind === "asset") {
						continue;
					}
					opts?.onProgress?.({
						phase: "loading",
						artifactId: art.id,
						loadedBytes: loadedSoFar,
						totalBytes,
						percent: Math.min(99, Math.round((loadedSoFar / totalBytes) * 100)),
						message: "음성 엔진 초기화 중...",
					});
					const ext = art.externalDataId
						? externalDataBuffers.get(art.externalDataId)
						: undefined;
					const session = await this.ortModule.InferenceSession.create(bytes, {
						executionProviders: ["webgpu"],
						...(ext
							? { externalData: [{ path: ext.fileName, data: ext.bytes }] }
							: {}),
					});
					this.sessions.set(art.id, session);
				} catch (err) {
					if (art.optional) {
						Logger.warn(
							"tts-webgpu",
							"Optional audio_vae_encoder unavailable; continuing without zero-shot cloning",
							{ error: err instanceof Error ? err.message : String(err) },
						);
						continue;
					}
					throw err;
				}
			}

			opts?.onProgress?.({
				phase: "ready",
				loadedBytes: totalBytes,
				totalBytes,
				percent: 100,
				message: "브라우저 내장 음성 준비 완료",
			});
			emitModelDownloadEvent({
				category: "local_tts",
				model_id: WEBGPU_VOXCPM2_MODEL_ID,
			});
		})();

		try {
			await this.loadingPromise;
		} finally {
			this.loadingPromise = null;
		}
	}

	async synthesize(opts: {
		text: string;
		referenceAudioBase64?: string;
		activeLlmProvider?: string | null;
		webLlmRunning?: boolean;
		signal?: AbortSignal;
	}): Promise<{ audioBase64: string; sampleRate: number }> {
		const text = opts.text.trim();
		if (!text) {
			throw new Error("합성할 텍스트가 비어 있습니다.");
		}
		await this.preload({
			activeLlmProvider: opts.activeLlmProvider,
			webLlmRunning: opts.webLlmRunning,
			signal: opts.signal,
		});
		if (opts.signal?.aborted) {
			throw new DOMException("Aborted", "AbortError");
		}
		const textEmbed = this.sessions.get("text-embed");
		const baseLm = this.sessions.get("base-lm");
		const residualLm = this.sessions.get("residual-lm");
		const dit = this.sessions.get("dit-step");
		const decoder = this.sessions.get("vae-decoder");
		if (!textEmbed || !baseLm || !residualLm || !dit || !decoder) {
			throw new Error("브라우저 내장 음성 엔진이 초기화되지 않았습니다.");
		}

		const makeTensor = (
			type: string,
			data: Float32Array | BigInt64Array | Int32Array,
			dims: readonly number[],
		) => (this.ortModule?.Tensor ? new this.ortModule.Tensor(type, data, dims) : { type, data, dims });

		let promptLatent: unknown;
		const encoder = this.sessions.get("audio-vae-encoder");
		if (encoder && opts.referenceAudioBase64) {
			const refPcm = decodeBase64ToFloat32(opts.referenceAudioBase64);
			const encOut = await encoder.run({
				audio: makeTensor("float32", refPcm, [1, 1, refPcm.length]),
			});
			promptLatent = Object.values(encOut)[0];
		}

		const tokens = encodeTextTokens(text);
		const embedOut = await textEmbed.run({
			input_ids: makeTensor("int64", tokens, [1, tokens.length]),
		});
		const textHidden = Object.values(embedOut)[0];

		const lmFeeds: Record<string, unknown> = {
			inputs_embeds: textHidden,
		};
		if (promptLatent) {
			lmFeeds.prompt_latent = promptLatent;
		}
		const baseOut = await baseLm.run(lmFeeds);
		const baseHidden = Object.values(baseOut)[0];

		const resOut = await residualLm.run({
			hidden_states: baseHidden,
		});
		const resHidden = Object.values(resOut)[0];

		const ditOut = await dit.run({
			conditioning: resHidden,
		});
		const latent = Object.values(ditOut)[0];

		const decOut = await decoder.run({
			latent,
		});
		const audioOut = Object.values(decOut)[0];
		if (!audioOut || !audioOut.data || audioOut.data.length === 0) {
			throw new Error("브라우저 내장 음성 합성이 빈 오디오를 반환했습니다.");
		}

		return {
			audioBase64: encodeFloat32PcmToWavBase64(
				audioOut.data,
				WEBGPU_VOXCPM2_SAMPLE_RATE,
			),
			sampleRate: WEBGPU_VOXCPM2_SAMPLE_RATE,
		};
	}

	async dispose(): Promise<void> {
		const entries = Array.from(this.sessions.values());
		this.sessions.clear();
		for (const session of entries) {
			try {
				await session.release?.();
			} catch {
				// Best-effort VRAM cleanup
			}
		}
	}
}

let singletonRuntime: WebGpuVoxCpm2Runtime | null = null;

export function getWebGpuVoxCpm2Runtime(): WebGpuVoxCpm2Runtime {
	if (!singletonRuntime) {
		singletonRuntime = new WebGpuVoxCpm2Runtime();
	}
	return singletonRuntime;
}

export function setWebGpuVoxCpm2RuntimeForTests(
	runtime: WebGpuVoxCpm2Runtime | null,
): void {
	singletonRuntime = runtime;
}

export async function synthesizeViaWebGpuVoxCpm2(opts: {
	text: string;
	referenceAudioBase64?: string;
	activeLlmProvider?: string | null;
	webLlmRunning?: boolean;
	signal?: AbortSignal;
}): Promise<{ audioBase64: string; sampleRate: number }> {
	return getWebGpuVoxCpm2Runtime().synthesize(opts);
}
