/**
 * PulipTTS Web Worker for naia-shell Korean browser-default TTS and custom
 * uploaded PulipTTS / TinyVocaEmotion ONNX voice models.
 *
 * Adapted from PulipTTS (`https://github.com/heavyrain39/PulipTTS`, Apache-2.0)
 * by Nextain for naia-shell:
 * - Self-hosted ORT JS glue (`./ort.wasm.min.mjs`, `./ort-wasm-simd-threaded.mjs`)
 *   to comply with strict `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'` CSP,
 *   while fetching only the `.wasm` binary lazily from pinned jsDelivr `@1.31.1`.
 * - Single-threaded WASM (`numThreads = 1`) for mobile Safari / Android Chrome without COOP/COEP.
 * - Explicit `DecompressionStream("gzip")` feature detection for older iOS WebViews.
 * - Dedicated Cache API bucket (`naia-pulip-tts-v2`) with legacy bucket eviction,
 *   best-effort `HEAD` header revalidation (`ETag` / `Content-Length` / `Last-Modified`),
 *   and monotonic request-id cancellation.
 * - Supports pre-save schema inspection (`inspect`), custom ONNX model switching
 *   (`modelKey` + `modelBytes` / `load-custom` / `invalidate-custom`) with clean
 *   session release, and optional 4-axis emotion tensor (`[1, 4]` float32) forwarding.
 */
import * as ort from "./ort.wasm.min.mjs";
import "./korean-g2p.js";
import {
	parseOnnxVoicePackMetadata,
	resolveVoicePackAgainstProbedCount,
} from "./voice-pack-meta.js";

const SAMPLE_RATE = 24000;
const MODEL_URL = new URL("./model.int8.onnx.gz", import.meta.url).href;
const MODEL_FALLBACK_URL = new URL("./model.int8.onnx", import.meta.url).href;
const CACHE_PREFIX = "naia-pulip-tts-";
const CACHE_NAME = "naia-pulip-tts-v2";
const HEAD_REVALIDATE_TIMEOUT_MS = 3000;
const ORT_WASM_URL =
	"https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm";

const REQUIRED_INPUT_NAMES = [
	"tokens",
	"stress",
	"voice",
	"speed",
	"pitch_shift",
	"pitch_range",
];
const REQUIRED_OUTPUT_NAME = "audio";
const BUILTIN_MODEL_KEY = "builtin";
const MAX_DECOMPRESSED_MODEL_BYTES = 45 * 1024 * 1024; // 45 MiB strict cap against gzip bombs

let session = null;
let activeModelKey = null;
let loadingModelKey = null;
let modelEpoch = 0;
const invalidatedKeyEpoch = new Map();
let initPromise = null;
let latestRequestId = 0;
let ortOpChain = Promise.resolve();

function isModelLoadInvalidated(modelKey, loadEpoch) {
	const invalidatedAt = invalidatedKeyEpoch.get(modelKey) ?? 0;
	return invalidatedAt > loadEpoch;
}

ort.env.wasm.numThreads = 1; // Works without COOP/COEP / SharedArrayBuffer on mobile Safari & Android Chrome
ort.env.wasm.wasmPaths = {
	mjs: new URL("./ort-wasm-simd-threaded.mjs", import.meta.url).href,
	wasm: ORT_WASM_URL,
};

function makeError(code, message) {
	const err = new Error(message);
	err.code = code;
	return err;
}

function enqueueOrtOp(task) {
	const next = ortOpChain.then(task, task);
	ortOpChain = next.catch(() => {});
	return next;
}

function toUint8Array(data) {
	if (data instanceof Uint8Array) return data;
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) {
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	}
	return null;
}

function sanitizeEmotionVec(raw) {
	if (!raw || typeof raw.length !== "number" || raw.length < 4) {
		return [0, 0, 0, 0];
	}
	const out = [0, 0, 0, 0];
	for (let i = 0; i < 4; i++) {
		const val = Number(raw[i]);
		out[i] = Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : 0;
	}
	return out;
}

function validateSessionSchema(testSession) {
	const inputNames = Array.isArray(testSession.inputNames)
		? [...testSession.inputNames]
		: [];
	const outputNames = Array.isArray(testSession.outputNames)
		? [...testSession.outputNames]
		: [];
	const missingInputs = REQUIRED_INPUT_NAMES.filter(
		(name) => !inputNames.includes(name),
	);
	if (missingInputs.length > 0) {
		throw makeError(
			"INVALID_SCHEMA",
			`Missing required ONNX inputs: ${missingInputs.join(", ")}`,
		);
	}
	if (!outputNames.includes(REQUIRED_OUTPUT_NAME)) {
		throw makeError(
			"INVALID_SCHEMA",
			`Missing required ONNX output: ${REQUIRED_OUTPUT_NAME}`,
		);
	}
	return {
		inputNames,
		outputNames,
		supportsEmotion: inputNames.includes("emotion"),
	};
}

async function releaseActiveSession() {
	if (!session) {
		activeModelKey = null;
		return;
	}
	const prev = session;
	session = null;
	activeModelKey = null;
	try {
		await prev.release?.();
	} catch {
		// best-effort WASM memory release
	}
}

async function evictLegacyModelCaches() {
	if (typeof caches === "undefined" || typeof caches.keys !== "function") {
		return;
	}
	try {
		const keys = await caches.keys();
		await Promise.all(
			keys
				.filter(
					(k) =>
						typeof k === "string" &&
						k.startsWith(CACHE_PREFIX) &&
						k !== CACHE_NAME,
				)
				.map((k) => caches.delete(k).catch(() => false)),
		);
	} catch {
		// best-effort legacy cache eviction
	}
}

function buildCacheHeaders(sourceHeaders) {
	const headers = new Headers();
	if (sourceHeaders && typeof sourceHeaders.get === "function") {
		for (const key of ["etag", "content-length", "last-modified"]) {
			const val = sourceHeaders.get(key);
			if (val) headers.set(key, val);
		}
	}
	return headers;
}

function hasServerValidatorChanged(cachedHeaders, headHeaders) {
	const headEtag = headHeaders?.get("etag") || "";
	const headLen = headHeaders?.get("content-length") || "";
	const headMod = headHeaders?.get("last-modified") || "";
	const cachedEtag = cachedHeaders?.get("etag") || "";
	const cachedLen = cachedHeaders?.get("content-length") || "";
	const cachedMod = cachedHeaders?.get("last-modified") || "";

	if (headEtag) {
		return !cachedEtag || cachedEtag !== headEtag;
	}
	if (headLen || headMod) {
		if (headLen && (!cachedLen || cachedLen !== headLen)) return true;
		if (headMod && (!cachedMod || cachedMod !== headMod)) return true;
		return false;
	}
	return false;
}

function isHtmlResponse(response) {
	return (
		Boolean(response) &&
		response.ok &&
		(response.headers?.get?.("content-type") || "")
			.toLowerCase()
			.includes("text/html")
	);
}

async function downloadModelBytes() {
	await evictLegacyModelCaches();
	const cache =
		typeof caches !== "undefined"
			? await caches.open(CACHE_NAME).catch(() => null)
			: null;
	const hit = await cache?.match(MODEL_URL);
	if (hit) {
		let stale = false;
		let timer = null;
		try {
			const ctrl =
				typeof AbortController === "function" ? new AbortController() : null;
			if (ctrl) {
				timer = setTimeout(() => ctrl.abort(), HEAD_REVALIDATE_TIMEOUT_MS);
			}
			const headRes = await fetch(MODEL_URL, {
				method: "HEAD",
				cache: "no-cache",
				...(ctrl ? { signal: ctrl.signal } : {}),
			});
			if (
				headRes &&
				headRes.ok &&
				!isHtmlResponse(headRes) &&
				hasServerValidatorChanged(hit.headers, headRes.headers)
			) {
				stale = true;
			}
		} catch {
			// Offline or HEAD timeout/error: serve cached model bytes cleanly
		} finally {
			if (timer !== null) clearTimeout(timer);
		}
		if (!stale) {
			return new Uint8Array(await hit.arrayBuffer());
		}
	}

	let res = await fetch(MODEL_URL, { cache: "no-cache" });
	if (!res.ok || isHtmlResponse(res)) {
		const fallbackRes = await fetch(MODEL_FALLBACK_URL, {
			cache: "no-cache",
		}).catch(() => null);
		if (fallbackRes && fallbackRes.ok && !isHtmlResponse(fallbackRes)) {
			res = fallbackRes;
		}
	}
	if (!res.ok || isHtmlResponse(res)) {
		if (hit) {
			return new Uint8Array(await hit.arrayBuffer());
		}
		throw makeError(
			"DOWNLOAD_FAILED",
			isHtmlResponse(res) ? "Unexpected HTML response" : `HTTP ${res.status}`,
		);
	}

	const total = Number(res.headers.get("content-length")) || 6641374;
	let bytes;
	if (res.body && typeof res.body.getReader === "function") {
		const parts = [];
		let got = 0;
		const reader = res.body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			parts.push(value);
			got += value.length;
			postMessage({
				type: "progress",
				value: Math.min(0.9, (got / total) * 0.9),
			});
		}
		bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
	} else {
		bytes = new Uint8Array(await res.arrayBuffer());
	}

	if (cache) {
		const cacheHeaders = buildCacheHeaders(res.headers);
		await cache
			.put(MODEL_URL, new Response(bytes.slice(), { headers: cacheHeaders }))
			.catch(() => {});
	}
	return bytes;
}

async function maybeDecompressGzip(bytes) {
	if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
		if (typeof DecompressionStream !== "function") {
			throw makeError(
				"DECOMPRESSION_UNSUPPORTED",
				"DecompressionStream('gzip') is not supported in this browser",
			);
		}
		const stream = new Blob([bytes])
			.stream()
			.pipeThrough(new DecompressionStream("gzip"));
		const reader = stream.getReader();
		const chunks = [];
		let totalBytes = 0;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				const chunk =
					value instanceof Uint8Array ? value : new Uint8Array(value);
				totalBytes += chunk.byteLength;
				if (totalBytes > MAX_DECOMPRESSED_MODEL_BYTES) {
					await reader.cancel().catch(() => {});
					throw makeError(
						"MODEL_TOO_LARGE",
						`Decompressed model exceeds ${MAX_DECOMPRESSED_MODEL_BYTES} bytes limit`,
					);
				}
				chunks.push(chunk);
			}
		} finally {
			reader.releaseLock?.();
		}
		const out = new Uint8Array(totalBytes);
		let offset = 0;
		for (const chunk of chunks) {
			out.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return out;
	}
	if (bytes.byteLength > MAX_DECOMPRESSED_MODEL_BYTES) {
		throw makeError(
			"MODEL_TOO_LARGE",
			`Model exceeds ${MAX_DECOMPRESSED_MODEL_BYTES} bytes limit`,
		);
	}
	return bytes;
}

async function ensureSession(modelKey = BUILTIN_MODEL_KEY, rawCustomBytes = null) {
	const targetKey =
		typeof modelKey === "string" && modelKey.length > 0
			? modelKey
			: BUILTIN_MODEL_KEY;
	const requestEpoch = ++modelEpoch;
	if (session && activeModelKey === targetKey) {
		return session;
	}
	if (initPromise) {
		try {
			await initPromise;
		} catch {
			// proceed with fresh init
		}
		if (isModelLoadInvalidated(targetKey, requestEpoch)) {
			throw makeError(
				"CUSTOM_MODEL_INVALIDATED",
				`Custom voice model ${targetKey} was invalidated during load`,
			);
		}
		if (session && activeModelKey === targetKey) {
			return session;
		}
	}

	initPromise = enqueueOrtOp(async () => {
		if (isModelLoadInvalidated(targetKey, requestEpoch)) {
			throw makeError(
				"CUSTOM_MODEL_INVALIDATED",
				`Custom voice model ${targetKey} was invalidated during load`,
			);
		}
		if (session && activeModelKey === targetKey) {
			return session;
		}
		await releaseActiveSession();
		loadingModelKey = targetKey;

		try {
			if (targetKey === BUILTIN_MODEL_KEY) {
				const rawBytes = await downloadModelBytes();
				const modelBytes = await maybeDecompressGzip(rawBytes);
				postMessage({ type: "progress", value: 0.92 });
				const nextSession = await ort.InferenceSession.create(modelBytes, {
					executionProviders: ["wasm"],
					graphOptimizationLevel: "all",
				});
				const supportsEmotion =
					Array.isArray(nextSession.inputNames) &&
					nextSession.inputNames.includes("emotion");
				session = nextSession;
				activeModelKey = BUILTIN_MODEL_KEY;
				postMessage({
					type: "ready",
					modelKey: BUILTIN_MODEL_KEY,
					supportsEmotion,
				});
				return session;
			}

			const customBytes = toUint8Array(rawCustomBytes);
			if (!customBytes || customBytes.byteLength === 0) {
				throw makeError(
					"CUSTOM_MODEL_MISSING",
					`Custom voice model bytes missing for ${targetKey}`,
				);
			}
			const modelBytes = await maybeDecompressGzip(customBytes);
			if (isModelLoadInvalidated(targetKey, requestEpoch)) {
				throw makeError(
					"CUSTOM_MODEL_INVALIDATED",
					`Custom voice model ${targetKey} was invalidated during load`,
				);
			}
			const nextSession = await ort.InferenceSession.create(modelBytes, {
				executionProviders: ["wasm"],
				graphOptimizationLevel: "all",
			});
			if (isModelLoadInvalidated(targetKey, requestEpoch)) {
				await nextSession.release?.().catch(() => {});
				throw makeError(
					"CUSTOM_MODEL_INVALIDATED",
					`Custom voice model ${targetKey} was invalidated during load`,
				);
			}
			let schema;
			try {
				schema = validateSessionSchema(nextSession);
			} catch (schemaErr) {
				await nextSession.release?.().catch(() => {});
				throw schemaErr;
			}
			if (isModelLoadInvalidated(targetKey, requestEpoch)) {
				await nextSession.release?.().catch(() => {});
				throw makeError(
					"CUSTOM_MODEL_INVALIDATED",
					`Custom voice model ${targetKey} was invalidated during load`,
				);
			}
			session = nextSession;
			activeModelKey = targetKey;
			postMessage({
				type: "ready",
				modelKey: targetKey,
				supportsEmotion: schema.supportsEmotion,
			});
			return session;
		} finally {
			if (loadingModelKey === targetKey) {
				loadingModelKey = null;
			}
		}
	});

	try {
		return await initPromise;
	} finally {
		initPromise = null;
	}
}

async function runDummySpeakerProbe(testSession, supportsEmotion, speakerIdx) {
	const i64 = (arr) => BigInt64Array.from(arr, BigInt);
	const f32 = (val) => new ort.Tensor("float32", Float32Array.of(val), [1]);
	const feeds = {
		tokens: new ort.Tensor("int64", i64([0, 1, 0]), [1, 3]),
		stress: new ort.Tensor("int64", i64([0, 0, 0]), [1, 3]),
		voice: new ort.Tensor("int64", i64([speakerIdx]), [1]),
		speed: f32(1.0),
		pitch_shift: f32(0.0),
		pitch_range: f32(1.0),
	};
	if (supportsEmotion) {
		feeds.emotion = new ort.Tensor(
			"float32",
			Float32Array.from([0, 0, 0, 0]),
			[1, 4],
		);
	}
	const out = await testSession.run(feeds);
	return Boolean(out && out.audio && out.audio.data);
}

async function probeSpeakers(testSession, supportsEmotion, hintSpeakerCount = 0) {
	const ok0 = await runDummySpeakerProbe(testSession, supportsEmotion, 0);
	if (!ok0) {
		throw makeError("INVALID_MODEL", "Model did not produce audio output");
	}
	const maxProbe = Math.min(
		16,
		Math.max(4, Number.isInteger(hintSpeakerCount) ? hintSpeakerCount : 0),
	);
	let voiceCount = 1;
	for (let idx = 1; idx < maxProbe; idx++) {
		let ok = false;
		try {
			ok = await runDummySpeakerProbe(testSession, supportsEmotion, idx);
		} catch {
			ok = false;
		}
		if (!ok) break;
		voiceCount = idx + 1;
	}
	return voiceCount;
}

async function handleInspect(msg) {
	const { id, bytes } = msg;
	return enqueueOrtOp(async () => {
		const rawBytes = toUint8Array(bytes);
		if (!rawBytes || rawBytes.byteLength === 0) {
			throw makeError("INVALID_MODEL", "Empty model payload");
		}
		const modelBytes = await maybeDecompressGzip(rawBytes);
		const voicePack = parseOnnxVoicePackMetadata(modelBytes);
		let tempSession = null;
		try {
			tempSession = await ort.InferenceSession.create(modelBytes, {
				executionProviders: ["wasm"],
				graphOptimizationLevel: "all",
				logSeverityLevel: 4,
			});
			const schema = validateSessionSchema(tempSession);
			const hintSpeakerCount = voicePack?.speakers?.length ?? 0;
			const probedVoiceCount = await probeSpeakers(
				tempSession,
				schema.supportsEmotion,
				hintSpeakerCount,
			);
			const resolved = resolveVoicePackAgainstProbedCount(
				voicePack,
				probedVoiceCount,
				schema.supportsEmotion,
			);
			postMessage({
				type: "inspect-result",
				id,
				ok: true,
				supportsEmotion: schema.supportsEmotion,
				voiceCount: resolved.voiceCount,
				defaultSpeakerIndex: resolved.defaultSpeakerIndex,
				...(resolved.packName ? { packName: resolved.packName } : {}),
				...(resolved.speakers ? { speakers: resolved.speakers } : {}),
				...(resolved.emotions ? { emotions: resolved.emotions } : {}),
				inputNames: schema.inputNames,
				outputNames: schema.outputNames,
			});
		} finally {
			if (tempSession) {
				try {
					await tempSession.release?.();
				} catch {
					// ignore release failure
				}
			}
		}
	});
}

function trimSilence(samples) {
	let start = 0;
	let end = samples.length - 1;
	while (start < samples.length && Math.abs(samples[start]) < 0.008) start++;
	if (start >= samples.length) return new Float32Array(0);
	while (end > start && Math.abs(samples[end]) < 0.008) end--;
	const out = samples.slice(
		Math.max(0, start - 600),
		Math.min(samples.length, end + 1320),
	);
	const fade = Math.min(192, out.length);
	for (let i = 0; i < fade; i++) {
		out[out.length - 1 - i] *= i / fade;
	}
	return out;
}

async function handleSpeak(msg) {
	const {
		id,
		sentences,
		voice = 2,
		speed = 1.0,
		pitch = 0.0,
		range = 1.0,
		modelKey = BUILTIN_MODEL_KEY,
		modelBytes = null,
		emotion = null,
	} = msg;
	const activeSession = await ensureSession(modelKey, modelBytes);
	if (id !== latestRequestId) return;

	const i64 = (arr) => BigInt64Array.from(arr, BigInt);
	const f32 = (val) => new ort.Tensor("float32", Float32Array.of(val), [1]);
	const list = Array.isArray(sentences) ? sentences : [];
	const supportsEmotion =
		Array.isArray(activeSession.inputNames) &&
		activeSession.inputNames.includes("emotion");
	const emotionVec = supportsEmotion ? sanitizeEmotionVec(emotion) : null;

	for (let i = 0; i < list.length; i++) {
		await new Promise((r) => setTimeout(r, 0));
		if (id !== latestRequestId) return;
		const text = String(list[i] ?? "");
		const ph = self.PulipG2P.phonemize(text);
		let pcm = new Float32Array(0);
		if (ph.ids.length > 2) {
			const feeds = {
				tokens: new ort.Tensor("int64", i64(ph.ids), [1, ph.ids.length]),
				stress: new ort.Tensor("int64", i64(ph.stress), [1, ph.ids.length]),
				voice: new ort.Tensor("int64", i64([voice]), [1]),
				speed: f32(speed),
				pitch_shift: f32(pitch * 0.057762265),
				pitch_range: f32(range),
			};
			if (supportsEmotion && emotionVec) {
				feeds.emotion = new ort.Tensor(
					"float32",
					Float32Array.from(emotionVec),
					[1, 4],
				);
			}
			const out = await enqueueOrtOp(() => {
				if (session !== activeSession) {
					throw makeError(
						"CUSTOM_MODEL_INVALIDATED",
						"Voice model session was released before synthesis",
					);
				}
				return activeSession.run(feeds);
			});
			if (id !== latestRequestId) return;
			pcm = trimSilence(Float32Array.from(out.audio.data));
		}
		postMessage(
			{
				type: "chunk",
				id,
				index: i,
				last: i === list.length - 1,
				sampleRate: SAMPLE_RATE,
				modelKey: activeModelKey,
				pcm,
			},
			[pcm.buffer],
		);
	}
}

self.onmessage = ({ data }) => {
	if (!data || typeof data !== "object") return;
	if (data.type === "cancel") {
		if (typeof data.id === "number" && data.id >= latestRequestId) {
			latestRequestId = data.id;
		} else {
			latestRequestId++;
		}
		return;
	}
	if (data.type === "inspect") {
		handleInspect(data).catch((err) => {
			postMessage({
				type: "inspect-result",
				id: data.id,
				ok: false,
				supportsEmotion: false,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
				code: err?.code,
				error: String(err?.message || err),
			});
		});
		return;
	}
	if (data.type === "invalidate-custom") {
		const targetKey = typeof data.modelKey === "string" ? data.modelKey : "";
		if (targetKey) {
			const invalidEpoch = ++modelEpoch;
			invalidatedKeyEpoch.set(targetKey, invalidEpoch);
			if (activeModelKey === targetKey || loadingModelKey === targetKey) {
				void enqueueOrtOp(async () => {
					if (activeModelKey === targetKey) {
						await releaseActiveSession();
					}
				});
			}
		}
		return;
	}
	if (data.type === "load-custom") {
		ensureSession(data.modelKey, data.modelBytes).catch((err) => {
			postMessage({
				type: "error",
				id: data.id,
				code: err?.code || "CUSTOM_LOAD_FAILED",
				message: String(err?.message || err),
			});
		});
		return;
	}
	if (data.type === "init") {
		ensureSession(BUILTIN_MODEL_KEY, null).catch((err) => {
			postMessage({
				type: "error",
				code: err?.code || "INIT_FAILED",
				message: String(err?.message || err),
			});
		});
		return;
	}
	if (data.type === "speak") {
		latestRequestId = data.id;
		handleSpeak(data).catch((err) => {
			postMessage({
				type: "error",
				id: data.id,
				code: err?.code || "SYNTH_FAILED",
				message: String(err?.message || err),
			});
		});
	}
};
