/**
 * PulipTTS Web Worker for naia-shell Korean browser-default TTS.
 *
 * Adapted from PulipTTS (`https://github.com/heavyrain39/PulipTTS`, Apache-2.0)
 * by Nextain for naia-shell:
 * - Self-hosted ORT JS glue (`./ort.wasm.min.mjs`, `./ort-wasm-simd-threaded.mjs`)
 *   to comply with strict `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'` CSP,
 *   while fetching only the `.wasm` binary lazily from pinned jsDelivr `@1.31.1`.
 * - Single-threaded WASM (`numThreads = 1`) for mobile Safari / Android Chrome without COOP/COEP.
 * - Explicit `DecompressionStream("gzip")` feature detection for older iOS WebViews.
 * - Dedicated Cache API bucket (`naia-pulip-tts-v1`) and monotonic request-id cancellation.
 */
import * as ort from "./ort.wasm.min.mjs";
import "./korean-g2p.js";

const SAMPLE_RATE = 24000;
const MODEL_URL = new URL("./model.int8.onnx.gz", import.meta.url).href;
const CACHE_NAME = "naia-pulip-tts-v1";
const ORT_WASM_URL =
	"https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm";

let session = null;
let initPromise = null;
let latestRequestId = 0;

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

async function downloadModelBytes() {
	const cache =
		typeof caches !== "undefined"
			? await caches.open(CACHE_NAME).catch(() => null)
			: null;
	const hit = await cache?.match(MODEL_URL);
	if (hit) {
		return new Uint8Array(await hit.arrayBuffer());
	}

	const res = await fetch(MODEL_URL);
	if (!res.ok) {
		throw makeError("DOWNLOAD_FAILED", `HTTP ${res.status}`);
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
		await cache
			.put(MODEL_URL, new Response(bytes.slice()))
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
		return new Uint8Array(await new Response(stream).arrayBuffer());
	}
	return bytes;
}

async function ensureSession() {
	if (session) return session;
	if (initPromise) return initPromise;
	initPromise = (async () => {
		const rawBytes = await downloadModelBytes();
		const modelBytes = await maybeDecompressGzip(rawBytes);
		postMessage({ type: "progress", value: 0.92 });
		session = await ort.InferenceSession.create(modelBytes, {
			executionProviders: ["wasm"],
			graphOptimizationLevel: "all",
		});
		postMessage({ type: "ready" });
		return session;
	})();
	try {
		return await initPromise;
	} catch (err) {
		initPromise = null;
		throw err;
	}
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
		voice = 0,
		speed = 1.0,
		pitch = 0.0,
		range = 1.0,
	} = msg;
	const activeSession = await ensureSession();
	if (id !== latestRequestId) return;

	const i64 = (arr) => BigInt64Array.from(arr, BigInt);
	const f32 = (val) => new ort.Tensor("float32", Float32Array.of(val), [1]);
	const list = Array.isArray(sentences) ? sentences : [];

	for (let i = 0; i < list.length; i++) {
		await new Promise((r) => setTimeout(r, 0));
		if (id !== latestRequestId) return;
		const text = String(list[i] ?? "");
		const ph = self.PulipG2P.phonemize(text);
		let pcm = new Float32Array(0);
		if (ph.ids.length > 2) {
			const out = await activeSession.run({
				tokens: new ort.Tensor("int64", i64(ph.ids), [1, ph.ids.length]),
				stress: new ort.Tensor("int64", i64(ph.stress), [1, ph.ids.length]),
				voice: new ort.Tensor("int64", i64([voice]), [1]),
				speed: f32(speed),
				pitch_shift: f32(pitch * 0.057762265),
				pitch_range: f32(range),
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
	if (data.type === "init") {
		ensureSession().catch((err) => {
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
