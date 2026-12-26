import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { LOCAL_MODEL_RECOMMENDATION_CATALOG, LOCAL_MODEL_TIERS, resolveVoiceModel, type LocalModelTierId, type RecommendedLocalModelEntry } from "./model-defaults.js";
import { validateOpenAiEndpoint } from "./security.js";

const execFileAsync = promisify(execFile);

export interface LocalGpuInfo {
	index: number;
	name: string;
	memoryTotalMb: number;
	memoryFreeMb: number;
	memoryFreeReported?: boolean;
	memoryUsedMb: number;
	utilizationPct: number;
}

export interface LocalModelRecommendationOptions {
	systemRamGb?: number;
	platform?: NodeJS.Platform;
	arch?: string;
}

export interface LocalModelRecommendationResult {
	tier: LocalModelTierId;
	tierLabel: string;
	basis: "gpu_total_vram" | "gpu_free_vram_warning" | "no_gpu_fallback";
	selectedGpu: Pick<LocalGpuInfo, "index" | "name" | "memoryTotalMb" | "memoryFreeMb"> | null;
	systemRamGb: number | null;
	recommendedNumCtx: number;
	models: RecommendedLocalModelEntry[];
	warnings: string[];
}

function vramTier(mb: number): LocalModelTierId {
	if (mb >= 22528) return "24gb_plus";
	if (mb >= 11264) return "12_16gb";
	return "8gb_fallback";
}

/** Select on one GPU's total VRAM; unknown free memory never implies zero. */
export function recommendLocalModelsForGpus(gpus: readonly LocalGpuInfo[], options: LocalModelRecommendationOptions = {}): LocalModelRecommendationResult {
	const validFree = (gpu: LocalGpuInfo) => gpu.memoryFreeReported !== false && Number.isFinite(gpu.memoryFreeMb) && gpu.memoryFreeMb >= 0;
	const ranked = gpus.filter((gpu) => Number.isFinite(gpu.memoryTotalMb) && gpu.memoryTotalMb > 0).slice().sort((a, b) =>
		b.memoryTotalMb - a.memoryTotalMb || (validFree(b) ? b.memoryFreeMb : -1) - (validFree(a) ? a.memoryFreeMb : -1) || a.index - b.index,
	);
	const gpu = ranked[0];
	const tier = vramTier(gpu?.memoryTotalMb ?? 0);
	const spec = LOCAL_MODEL_TIERS.find((item) => item.id === tier)!;
	const warnings: string[] = [];
	let basis: LocalModelRecommendationResult["basis"] = "gpu_total_vram";
	if (!gpu) {
		basis = "no_gpu_fallback";
		warnings.push(options.platform === "darwin" && options.arch === "arm64"
			? "Apple Silicon unified memory is not queried by nvidia-smi. Use the 4B–7B fallback or manually choose 12_16gb with at least 24 GB unified memory or 24gb_plus with at least 36 GB."
			: "No NVIDIA GPU was detected via nvidia-smi. Start with a 4B–7B fallback model or choose a tier manually.");
	} else if (validFree(gpu) && LOCAL_MODEL_TIERS.findIndex((item) => item.id === vramTier(gpu.memoryFreeMb)) < LOCAL_MODEL_TIERS.findIndex((item) => item.id === tier)) {
		basis = "gpu_free_vram_warning";
		warnings.push(`GPU ${gpu.index} has ${gpu.memoryFreeMb} MiB free / ${gpu.memoryTotalMb} MiB total${gpu.memoryFreeMb === 0 ? " (100% occupied)" : ""}. Close competing VRAM consumers or temporarily use a lower tier.`);
	}
	if (tier === "12_16gb" && options.systemRamGb !== undefined) {
		if (options.systemRamGb < 16) warnings.push("Qwen4-35B-A3B IQ3_XXS with n-gram mmap offload expects 16–32 GB system RAM; use gemma3 or qwen3-4b if RAM-constrained.");
		else if (options.systemRamGb < 32) warnings.push("16–32 GB system RAM supports IQ3_XXS mmap offload; SSD speed and swap matter as context grows.");
	}
	return {
		tier, tierLabel: spec.label, basis,
		selectedGpu: gpu ? { index: gpu.index, name: gpu.name, memoryTotalMb: gpu.memoryTotalMb, memoryFreeMb: gpu.memoryFreeMb } : null,
		systemRamGb: options.systemRamGb ?? null, recommendedNumCtx: spec.defaultNumCtx,
		models: LOCAL_MODEL_RECOMMENDATION_CATALOG.filter((model) => model.tier === tier), warnings,
	};
}

export interface LocalVoiceEngineStatus {
	reachable: boolean;
	ttsReady: boolean;
	url: string;
	error?: string;
}

export interface LocalHardwareInfo {
	gpus: LocalGpuInfo[];
	gpuCount: number;
	voiceEngine: LocalVoiceEngineStatus;
}

export interface LocalVoiceRelayRequest {
	input: string;
	voice?: string;
	model?: string;
	responseFormat?: string;
	refAudioBase64?: string;
	referenceSha256?: string;
	refAudioUrl?: string;
	gpuIndex?: number;
}

export interface LocalVoiceRelayResponse {
	ok: boolean;
	status: number;
	contentType: string;
	audioBytes?: Buffer;
	error?: string;
}

export type NvidiaSmiRunner = () => Promise<string>;

export const DEFAULT_LOCAL_VOICE_CANDIDATE_URLS = [
	"http://127.0.0.1:22620",
	"http://127.0.0.1:8910",
] as const;

const DEFAULT_LOCAL_VOICE_URL = "http://127.0.0.1:8910";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackVoiceUrl(urlStr: string): boolean {
	try {
		const parsed = new URL(urlStr);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return false;
		}
		return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
	} catch {
		return false;
	}
}

export function buildLoopbackVoiceAuthHeaders(
	targetUrl: string,
	tokenOverride?: string,
): Record<string, string> {
	if (!isLoopbackVoiceUrl(targetUrl)) {
		return {};
	}
	const rawToken = tokenOverride ?? process.env.NAIA_LOCAL_VOICE_TOKEN;
	const token = typeof rawToken === "string" ? rawToken.trim() : "";
	if (!token || /[\r\n\0]/.test(token)) {
		return {};
	}
	return { Authorization: `Bearer ${token}` };
}

function resolveExplicitLocalVoiceBaseUrl(voiceBaseUrl?: string): string | null {
	const fromOpt = typeof voiceBaseUrl === "string" ? voiceBaseUrl.trim() : "";
	if (fromOpt) return fromOpt;
	const fromEnv =
		typeof process.env.NAIA_LOCAL_VOICE_URL === "string"
			? process.env.NAIA_LOCAL_VOICE_URL.trim()
			: "";
	if (fromEnv) return fromEnv;
	return null;
}

async function validateLocalVoiceUrl(
	rawUrl: string,
	allowLanVoice?: boolean,
): Promise<string> {
	const raw = rawUrl.trim().replace(/\/+$/, "");
	const allowLan =
		allowLanVoice === true ||
		process.env.NAIA_BRIDGE_ALLOW_LAN_VOICE === "1" ||
		process.env.NAIA_BRIDGE_ALLOW_LAN_VOICE === "true";
	if (allowLan) {
		const validated = await validateOpenAiEndpoint(raw, { allowLanOpenAi: true });
		if (!validated.ok) {
			throw new Error(validated.reason ?? "local_voice_endpoint_blocked");
		}
		return validated.url.origin;
	}
	const url = resolveLocalVoiceBaseUrl(raw);
	const validated = await validateOpenAiEndpoint(url, { allowLanOpenAi: false });
	if (!validated.ok) {
		throw new Error(validated.reason ?? "local_voice_non_loopback_forbidden");
	}
	return url;
}

export function resolveLocalVoiceBaseUrl(override?: string): string {
	const raw = (
		override ??
		process.env.NAIA_LOCAL_VOICE_URL ??
		DEFAULT_LOCAL_VOICE_URL
	)
		.trim()
		.replace(/\/+$/, "");
	try {
		const parsed = new URL(raw);
		if (
			(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
			!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
		) {
			throw new Error("local_voice_non_loopback_forbidden");
		}
		return parsed.origin;
	} catch (err) {
		if (
			err instanceof Error &&
			err.message === "local_voice_non_loopback_forbidden"
		) {
			throw err;
		}
		return DEFAULT_LOCAL_VOICE_URL;
	}
}

export function parseNvidiaSmiCsv(output: string): LocalGpuInfo[] {
	const gpus: LocalGpuInfo[] = [];
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const parts = line.split(",").map((s) => s.trim());
		if (parts.length < 6) continue;
		const index = Number.parseInt(parts[0], 10);
		const name = parts[1];
		const memoryTotalMb = Number.parseInt(parts[2], 10);
		const memoryFreeMb = Number.parseInt(parts[3], 10);
		const memoryUsedMb = Number.parseInt(parts[4], 10);
		const utilizationPct = Number.parseInt(parts[5], 10);
		if (!Number.isFinite(index) || !name) continue;
		gpus.push({
			index,
			name,
			memoryTotalMb: Number.isFinite(memoryTotalMb) ? memoryTotalMb : 0,
			memoryFreeMb: Number.isFinite(memoryFreeMb) ? memoryFreeMb : 0,
			memoryFreeReported: /^\d+$/.test(parts[3]) && Number.isInteger(Number(parts[3])),
			memoryUsedMb: Number.isFinite(memoryUsedMb) ? memoryUsedMb : 0,
			utilizationPct: Number.isFinite(utilizationPct) ? utilizationPct : 0,
		});
	}
	return gpus;
}

async function defaultNvidiaSmiRunner(): Promise<string> {
	const { stdout } = await execFileAsync(
		"nvidia-smi",
		[
			"--query-gpu=index,name,memory.total,memory.free,memory.used,utilization.gpu",
			"--format=csv,noheader,nounits",
		],
		{ timeout: 3000, windowsHide: true },
	);
	return stdout;
}

export async function detectLocalGpus(
	runner: NvidiaSmiRunner = defaultNvidiaSmiRunner,
): Promise<LocalGpuInfo[]> {
	try {
		const stdout = await runner();
		return parseNvidiaSmiCsv(stdout);
	} catch {
		return [];
	}
}

async function probeSingleLocalVoiceEngine(
	rawUrl: string,
	opts?: {
		allowLanVoice?: boolean;
		localVoiceToken?: string;
		fetchImpl?: typeof fetch;
	},
): Promise<LocalVoiceEngineStatus> {
	let url: string;
	try {
		url = await validateLocalVoiceUrl(rawUrl, opts?.allowLanVoice);
	} catch (err) {
		return {
			reachable: false,
			ttsReady: false,
			url: DEFAULT_LOCAL_VOICE_URL,
			error: err instanceof Error ? err.message : String(err),
		};
	}
	const fetchFn = opts?.fetchImpl ?? fetch;
	const authHeaders = buildLoopbackVoiceAuthHeaders(url, opts?.localVoiceToken);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 2000);
	try {
		const res = await fetchFn(`${url}/health`, {
			method: "GET",
			...(Object.keys(authHeaders).length > 0 ? { headers: authHeaders } : {}),
			redirect: "manual",
			signal: controller.signal,
		});
		if (res.status >= 300 && res.status < 400) {
			return {
				reachable: false,
				ttsReady: false,
				url,
				error: "local_voice_redirect_blocked",
			};
		}
		if (!res.ok) {
			return {
				reachable: true,
				ttsReady: false,
				url,
				error: `http_${res.status}`,
			};
		}
		const body = (await res.json().catch(() => ({}))) as Record<
			string,
			unknown
		>;
		const ttsReady =
			body.tts_ready === true ||
			body.ttsReady === true ||
			body.ready === true ||
			body.ok === true ||
			body.status === "ok";
		return { reachable: true, ttsReady, url };
	} catch (err) {
		return {
			reachable: false,
			ttsReady: false,
			url,
			error: err instanceof Error ? err.message : String(err),
		};
	} finally {
		clearTimeout(timer);
	}
}

export async function probeLocalVoiceEngine(opts?: {
	voiceBaseUrl?: string;
	allowLanVoice?: boolean;
	localVoiceToken?: string;
	fetchImpl?: typeof fetch;
}): Promise<LocalVoiceEngineStatus> {
	const explicitUrl = resolveExplicitLocalVoiceBaseUrl(opts?.voiceBaseUrl);
	if (explicitUrl) {
		return probeSingleLocalVoiceEngine(explicitUrl, opts);
	}
	let firstReachable: LocalVoiceEngineStatus | null = null;
	let firstResult: LocalVoiceEngineStatus | null = null;
	for (const candidateUrl of DEFAULT_LOCAL_VOICE_CANDIDATE_URLS) {
		const status = await probeSingleLocalVoiceEngine(candidateUrl, opts);
		if (firstResult === null) {
			firstResult = status;
		}
		if (status.reachable && status.ttsReady) {
			return status;
		}
		if (status.reachable && firstReachable === null) {
			firstReachable = status;
		}
	}
	return (
		firstReachable ??
		firstResult ?? {
			reachable: false,
			ttsReady: false,
			url: DEFAULT_LOCAL_VOICE_CANDIDATE_URLS[0],
			error: "local_voice_unavailable",
		}
	);
}

const DEFAULT_VOICE_ALIASES = new Set(["", "default", "naia-default", "naia-current"]);

async function resolveValidatedLocalVoiceTargetUrl(opts?: {
	voiceBaseUrl?: string;
	allowLanVoice?: boolean;
	localVoiceToken?: string;
	fetchImpl?: typeof fetch;
}): Promise<string> {
	const explicitUrl = resolveExplicitLocalVoiceBaseUrl(opts?.voiceBaseUrl);
	if (explicitUrl) {
		return validateLocalVoiceUrl(explicitUrl, opts?.allowLanVoice);
	}
	const probed = await probeLocalVoiceEngine({
		allowLanVoice: opts?.allowLanVoice,
		localVoiceToken: opts?.localVoiceToken,
		fetchImpl: opts?.fetchImpl,
	});
	const targetUrl = probed.reachable
		? probed.url
		: DEFAULT_LOCAL_VOICE_CANDIDATE_URLS[0];
	return validateLocalVoiceUrl(targetUrl, opts?.allowLanVoice);
}

async function sendLocalVoiceReferencePut(
	url: string,
	audioBase64: string,
	opts?: {
		localVoiceToken?: string;
		fetchImpl?: typeof fetch;
	},
): Promise<{ ok: boolean; status: number; error?: string }> {
	const fetchFn = opts?.fetchImpl ?? fetch;
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		...buildLoopbackVoiceAuthHeaders(url, opts?.localVoiceToken),
	};
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 10_000);
	try {
		const res = await fetchFn(`${url}/voice`, {
			method: "PUT",
			headers,
			body: JSON.stringify({ audio_base64: audioBase64 }),
			redirect: "manual",
			signal: controller.signal,
		});
		if (res.status >= 300 && res.status < 400) {
			return {
				ok: false,
				status: 403,
				error: "local_voice_redirect_blocked",
			};
		}
		if (!res.ok) {
			const errText = await res.text().catch(() => "");
			return {
				ok: false,
				status: res.status,
				error: errText.slice(0, 300) || `local_voice_http_${res.status}`,
			};
		}
		return {
			ok: true,
			status: res.status,
		};
	} catch (err) {
		return {
			ok: false,
			status: 502,
			error: err instanceof Error ? err.message : String(err),
		};
	} finally {
		clearTimeout(timer);
	}
}

export async function uploadLocalVoiceReference(
	audioBase64: string,
	opts?: {
		voiceBaseUrl?: string;
		allowLanVoice?: boolean;
		localVoiceToken?: string;
		fetchImpl?: typeof fetch;
	},
): Promise<{ ok: boolean; status: number; error?: string }> {
	const trimmed = typeof audioBase64 === "string" ? audioBase64.trim() : "";
	if (!trimmed) {
		return {
			ok: false,
			status: 400,
			error: "empty_audio_base64",
		};
	}
	let url: string;
	try {
		url = await resolveValidatedLocalVoiceTargetUrl(opts);
	} catch (err) {
		return {
			ok: false,
			status: 400,
			error: err instanceof Error ? err.message : String(err),
		};
	}
	return sendLocalVoiceReferencePut(url, trimmed, {
		localVoiceToken: opts?.localVoiceToken,
		fetchImpl: opts?.fetchImpl,
	});
}

export async function relayLocalVoiceSpeech(
	req: LocalVoiceRelayRequest,
	opts?: {
		voiceBaseUrl?: string;
		allowLanVoice?: boolean;
		localVoiceToken?: string;
		fetchImpl?: typeof fetch;
	},
): Promise<LocalVoiceRelayResponse> {
	const input = req.input.trim();
	if (!input) {
		return {
			ok: false,
			status: 400,
			contentType: "application/json",
			error: "empty_input",
		};
	}
	let url: string;
	try {
		url = await resolveValidatedLocalVoiceTargetUrl(opts);
	} catch (err) {
		return {
			ok: false,
			status: 400,
			contentType: "application/json",
			error: err instanceof Error ? err.message : String(err),
		};
	}

	const fetchFn = opts?.fetchImpl ?? fetch;
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		Accept: "audio/wav, audio/mpeg, application/octet-stream",
		...buildLoopbackVoiceAuthHeaders(url, opts?.localVoiceToken),
	};
	if (typeof req.gpuIndex === "number" && Number.isInteger(req.gpuIndex) && req.gpuIndex >= 0) {
		headers["X-Naia-Gpu-Index"] = String(req.gpuIndex);
	}
	const requestedVoice = req.voice?.trim() ?? "";
	const payload: Record<string, unknown> = {
		model: resolveVoiceModel(req.model),
		input,
		voice: requestedVoice || "default",
		response_format: req.responseFormat?.trim() || "wav",
	};
	const refAudioBase64 = req.refAudioBase64?.trim();
	if (refAudioBase64) {
		payload.ref_audio_base64 = refAudioBase64;
		payload.reference_audio_base64 = refAudioBase64;
	}
	const referenceSha256 = req.referenceSha256?.trim();
	if (referenceSha256) {
		payload.reference_sha256 = referenceSha256;
	}
	if (req.refAudioUrl) {
		payload.ref_audio_url = req.refAudioUrl;
	}

	if (refAudioBase64) {
		const putResult = await sendLocalVoiceReferencePut(url, refAudioBase64, {
			localVoiceToken: opts?.localVoiceToken,
			fetchImpl: fetchFn,
		});
		if (putResult.ok) {
			if (DEFAULT_VOICE_ALIASES.has(requestedVoice)) {
				payload.voice = "naia-current";
			}
		} else if (
			putResult.status === 400 ||
			putResult.status === 401 ||
			putResult.status === 403
		) {
			return {
				ok: false,
				status: putResult.status,
				contentType: "application/json",
				error: putResult.error ?? `local_voice_http_${putResult.status}`,
			};
		}
	}

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 45_000);
	try {
		const res = await fetchFn(`${url}/v1/audio/speech`, {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
			redirect: "manual",
			signal: controller.signal,
		});
		if (res.status >= 300 && res.status < 400) {
			return {
				ok: false,
				status: 403,
				contentType: "application/json",
				error: "local_voice_redirect_blocked",
			};
		}
		if (!res.ok) {
			const errText = await res.text().catch(() => "");
			return {
				ok: false,
				status: res.status,
				contentType: "application/json",
				error: errText.slice(0, 300) || `local_voice_http_${res.status}`,
			};
		}
		const arrBuf = await res.arrayBuffer();
		return {
			ok: true,
			status: 200,
			contentType: res.headers.get("content-type") || "audio/wav",
			audioBytes: Buffer.from(arrBuf),
		};
	} catch (err) {
		return {
			ok: false,
			status: 502,
			contentType: "application/json",
			error: err instanceof Error ? err.message : String(err),
		};
	} finally {
		clearTimeout(timer);
	}
}
