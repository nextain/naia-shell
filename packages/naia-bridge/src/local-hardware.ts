import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveVoiceModel } from "./model-defaults.js";
import { validateOpenAiEndpoint } from "./security.js";

const execFileAsync = promisify(execFile);

export interface LocalGpuInfo {
	index: number;
	name: string;
	memoryTotalMb: number;
	memoryFreeMb: number;
	memoryUsedMb: number;
	utilizationPct: number;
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

const DEFAULT_LOCAL_VOICE_URL = "http://127.0.0.1:8910";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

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

export async function probeLocalVoiceEngine(opts?: {
	voiceBaseUrl?: string;
	allowLanVoice?: boolean;
	fetchImpl?: typeof fetch;
}): Promise<LocalVoiceEngineStatus> {
	let url: string;
	try {
		const raw = (
			opts?.voiceBaseUrl ??
			process.env.NAIA_LOCAL_VOICE_URL ??
			DEFAULT_LOCAL_VOICE_URL
		)
			.trim()
			.replace(/\/+$/, "");
		const allowLan =
			opts?.allowLanVoice === true ||
			process.env.NAIA_BRIDGE_ALLOW_LAN_VOICE === "1" ||
			process.env.NAIA_BRIDGE_ALLOW_LAN_VOICE === "true";
		if (allowLan) {
			const validated = await validateOpenAiEndpoint(raw, { allowLanOpenAi: true });
			if (!validated.ok) {
				throw new Error(validated.reason ?? "local_voice_endpoint_blocked");
			}
			url = validated.url.origin;
		} else {
			url = resolveLocalVoiceBaseUrl(opts?.voiceBaseUrl);
			const validated = await validateOpenAiEndpoint(url, { allowLanOpenAi: false });
			if (!validated.ok) {
				throw new Error(validated.reason ?? "local_voice_non_loopback_forbidden");
			}
		}
	} catch (err) {
		return {
			reachable: false,
			ttsReady: false,
			url: DEFAULT_LOCAL_VOICE_URL,
			error: err instanceof Error ? err.message : String(err),
		};
	}
	const fetchFn = opts?.fetchImpl ?? fetch;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 2000);
	try {
		const res = await fetchFn(`${url}/health`, {
			method: "GET",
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

export async function relayLocalVoiceSpeech(
	req: LocalVoiceRelayRequest,
	opts?: {
		voiceBaseUrl?: string;
		allowLanVoice?: boolean;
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
		const raw = (
			opts?.voiceBaseUrl ??
			process.env.NAIA_LOCAL_VOICE_URL ??
			DEFAULT_LOCAL_VOICE_URL
		)
			.trim()
			.replace(/\/+$/, "");
		const allowLan =
			opts?.allowLanVoice === true ||
			process.env.NAIA_BRIDGE_ALLOW_LAN_VOICE === "1" ||
			process.env.NAIA_BRIDGE_ALLOW_LAN_VOICE === "true";
		if (allowLan) {
			const validated = await validateOpenAiEndpoint(raw, { allowLanOpenAi: true });
			if (!validated.ok) {
				throw new Error(validated.reason ?? "local_voice_endpoint_blocked");
			}
			url = validated.url.origin;
		} else {
			url = resolveLocalVoiceBaseUrl(opts?.voiceBaseUrl);
			const validated = await validateOpenAiEndpoint(url, { allowLanOpenAi: false });
			if (!validated.ok) {
				throw new Error(validated.reason ?? "local_voice_non_loopback_forbidden");
			}
		}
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
	};
	if (typeof req.gpuIndex === "number" && Number.isInteger(req.gpuIndex) && req.gpuIndex >= 0) {
		headers["X-Naia-Gpu-Index"] = String(req.gpuIndex);
	}
	const payload: Record<string, unknown> = {
		model: resolveVoiceModel(req.model),
		input,
		voice: req.voice?.trim() || "default",
		response_format: req.responseFormat?.trim() || "wav",
	};
	if (req.refAudioBase64) {
		payload.ref_audio_base64 = req.refAudioBase64;
	}
	if (req.refAudioUrl) {
		payload.ref_audio_url = req.refAudioUrl;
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
