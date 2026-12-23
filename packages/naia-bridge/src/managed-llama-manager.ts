import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { redactSecretString } from "./audit-log.js";
import { detectLocalGpus, type LocalGpuInfo } from "./local-hardware.js";
import {
	buildManagedLlamaServerArgs,
	discoverExistingLlamaServerBinary,
	discoverExistingModelFile,
	getManagedModelSpec,
	MANAGED_LOCAL_MODEL_CATALOG,
	type ManagedLocalModelSpec,
	type ManagedLlamaServerResolvedPaths,
	type ManagedModelId,
	resolveLlamaCppAssetUrls,
	resolveSafeChildPath,
} from "./managed-llama-catalog.js";
import {
	downloadFileResumable,
	type DownloadProgress,
	extractLlamaArchive,
	type StatfsFn,
} from "./managed-llama-downloader.js";

export type ManagedLlamaPhase =
	| "idle"
	| "downloading"
	| "starting"
	| "ready"
	| "stopping"
	| "error";

export interface ManagedLlamaErrorInfo {
	code: string;
	message: string;
}

export interface ManagedLlamaStatus {
	phase: ManagedLlamaPhase;
	activeModelId: ManagedModelId | null;
	activeAlias: string | null;
	endpoint: string | null;
	port: number | null;
	gpuIndex: number | null;
	pid: number | null;
	downloadProgress: DownloadProgress | null;
	lastError: ManagedLlamaErrorInfo | null;
	recentLogs: string[];
}

export interface ManagedCatalogModelStatus {
	spec: ManagedLocalModelSpec;
	installed: boolean;
	missingArtifacts: string[];
	resolvedPaths: Partial<Record<"model" | "mmproj" | "draft", string>>;
	totalBytesOnDisk: number;
	fitsGpu: boolean;
	gpuWarning: string | null;
}

export class ManagedLlamaError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "ManagedLlamaError";
		this.code = code;
	}
}

export interface GpuSelectionResult {
	gpu: LocalGpuInfo | null;
	warning: string | null;
}

export function selectBestGpuForModel(
	gpus: readonly LocalGpuInfo[],
	spec: ManagedLocalModelSpec,
	requestedGpuIndex?: number,
): GpuSelectionResult {
	if (requestedGpuIndex !== undefined) {
		const found = gpus.find((g) => g.index === requestedGpuIndex);
		if (!found) {
			throw new ManagedLlamaError(
				"gpu_not_found",
				`Requested GPU index ${requestedGpuIndex} not found (available: ${gpus.map((g) => g.index).join(", ") || "none"})`,
			);
		}
		const freeReported = found.memoryFreeReported !== false && Number.isFinite(found.memoryFreeMb);
		const warning =
			freeReported && found.memoryFreeMb < spec.minFreeVramMb
				? `GPU ${found.index} (${found.name}) has ${found.memoryFreeMb} MiB free, below recommended ${spec.minFreeVramMb} MiB for ${spec.id}`
				: null;
		return { gpu: found, warning };
	}

	if (gpus.length === 0) {
		return {
			gpu: null,
			warning: "No NVIDIA GPU detected; running llama-server without CUDA_VISIBLE_DEVICES.",
		};
	}

	const ranked = gpus
		.slice()
		.sort((a, b) => {
			const aFree = a.memoryFreeReported !== false ? a.memoryFreeMb : -1;
			const bFree = b.memoryFreeReported !== false ? b.memoryFreeMb : -1;
			return bFree - aFree || b.memoryTotalMb - a.memoryTotalMb || a.index - b.index;
		});

	const best = ranked[0]!;
	const freeReported = best.memoryFreeReported !== false && Number.isFinite(best.memoryFreeMb);
	if (freeReported && best.memoryFreeMb < spec.minFreeVramMb) {
		throw new ManagedLlamaError(
			"insufficient_vram",
			`Insufficient free VRAM for ${spec.id}: best GPU ${best.index} (${best.name}) has ${best.memoryFreeMb} MiB free, requires ${spec.minFreeVramMb} MiB`,
		);
	}

	return { gpu: best, warning: null };
}

async function tryListenOnPort(port: number): Promise<number> {
	return await new Promise<number>((resolve, reject) => {
		const server = net.createServer();
		server.unref();
		server.once("error", (err) => {
			reject(err);
		});
		server.listen(port, "127.0.0.1", () => {
			const addr = server.address();
			const boundPort = typeof addr === "object" && addr ? addr.port : port;
			server.close((closeErr) => {
				if (closeErr) reject(closeErr);
				else resolve(boundPort);
			});
		});
	});
}

export async function findFreeLoopbackPort(preferredPort = 8080): Promise<number> {
	try {
		return await tryListenOnPort(preferredPort);
	} catch {
		return await tryListenOnPort(0);
	}
}

export type SpawnLike = (
	command: string,
	args: readonly string[],
	options: {
		shell: false;
		windowsHide: boolean;
		env: NodeJS.ProcessEnv;
		stdio: ["ignore", "pipe", "pipe"];
	},
) => ChildProcess;

export interface StartManagedModelOptions {
	gpuIndex?: number;
	ctxOverride?: number;
	preferredPort?: number;
	gpus?: readonly LocalGpuInfo[];
}

export interface ManagedLlamaManagerOptions {
	modelsDir?: string;
	runtimeDir?: string;
	homeDir?: string;
	preferredPort?: number;
	healthTimeoutMs?: number;
	healthPollIntervalMs?: number;
	stopGraceMs?: number;
	maxLogLines?: number;
	platform?: NodeJS.Platform;
	arch?: string;
	env?: NodeJS.ProcessEnv;
	detectGpus?: () => Promise<LocalGpuInfo[]>;
	fetchImpl?: typeof fetch;
	statfsImpl?: StatfsFn;
	spawnImpl?: SpawnLike;
	extractArchiveImpl?: (archivePath: string, destDir: string) => Promise<void>;
	allocatePort?: (preferredPort: number) => Promise<number>;
	isExecutableFile?: (filePath: string) => boolean;
	isModelFile?: (filePath: string) => boolean;
	getFileSize?: (filePath: string) => number;
}

export interface ManagedLlamaManager {
	startModel(modelId: ManagedModelId | string, opts?: StartManagedModelOptions): Promise<ManagedLlamaStatus>;
	stopModel(): Promise<ManagedLlamaStatus>;
	cancelDownload(): void;
	getStatus(): ManagedLlamaStatus;
	getCatalogWithInstallStatus(gpus?: readonly LocalGpuInfo[]): Promise<ManagedCatalogModelStatus[]>;
	subscribe(listener: (status: ManagedLlamaStatus) => void): () => void;
	dispose(): Promise<void>;
}

const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 250;
const DEFAULT_STOP_GRACE_MS = 5_000;
const DEFAULT_MAX_LOG_LINES = 100;

function defaultGetFileSize(filePath: string): number {
	try {
		const st = fs.statSync(filePath);
		return st.isFile() ? st.size : 0;
	} catch {
		return 0;
	}
}

export function createManagedLlamaManager(
	options: ManagedLlamaManagerOptions = {},
): ManagedLlamaManager {
	const homeDir = options.homeDir ?? os.homedir();
	const modelsDir = options.modelsDir ?? path.join(homeDir, ".naia", "models");
	const runtimeDir = options.runtimeDir ?? path.join(homeDir, ".naia", "llama-runtime");
	const preferredPortDefault = options.preferredPort ?? 8080;
	const healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
	const healthPollIntervalMs = options.healthPollIntervalMs ?? DEFAULT_HEALTH_POLL_INTERVAL_MS;
	const stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
	const maxLogLines = options.maxLogLines ?? DEFAULT_MAX_LOG_LINES;
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const baseEnv = options.env ?? process.env;
	const fetchImpl = options.fetchImpl ?? fetch;
	const detectGpusFn = options.detectGpus ?? (() => detectLocalGpus());
	const spawnImpl: SpawnLike =
		options.spawnImpl ??
		((command, args, spawnOpts) => spawn(command, args as string[], spawnOpts));
	const extractArchiveImpl =
		options.extractArchiveImpl ??
		((archivePath, destDir) => extractLlamaArchive(archivePath, destDir, platform));
	const allocatePortFn =
		options.allocatePort ?? ((preferred) => findFreeLoopbackPort(preferred));
	const getFileSize = options.getFileSize ?? defaultGetFileSize;

	let status: ManagedLlamaStatus = {
		phase: "idle",
		activeModelId: null,
		activeAlias: null,
		endpoint: null,
		port: null,
		gpuIndex: null,
		pid: null,
		downloadProgress: null,
		lastError: null,
		recentLogs: [],
	};

	let activeChild: ChildProcess | null = null;
	let activeAbortController: AbortController | null = null;
	let stoppingIntent = false;
	let disposed = false;
	let transitionQueue: Promise<void> = Promise.resolve();
	const listeners = new Set<(snapshot: ManagedLlamaStatus) => void>();

	const snapshot = (): ManagedLlamaStatus => ({
		...status,
		downloadProgress: status.downloadProgress ? { ...status.downloadProgress } : null,
		lastError: status.lastError ? { ...status.lastError } : null,
		recentLogs: [...status.recentLogs],
	});

	const emit = () => {
		const snap = snapshot();
		for (const listener of listeners) {
			try {
				listener(snap);
			} catch {
				// isolate subscriber errors
			}
		}
	};

	const pushLogLine = (rawLine: string) => {
		const trimmed = rawLine.trimEnd();
		if (!trimmed) return;
		const safeLine = redactSecretString(trimmed);
		status.recentLogs.push(safeLine);
		if (status.recentLogs.length > maxLogLines) {
			status.recentLogs.splice(0, status.recentLogs.length - maxLogLines);
		}
	};

	const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
		const run = transitionQueue.then(fn, fn);
		transitionQueue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	};

	const stopChildInternal = async (): Promise<void> => {
		const child = activeChild;
		if (!child) {
			status.phase = "idle";
			status.activeModelId = null;
			status.activeAlias = null;
			status.endpoint = null;
			status.port = null;
			status.gpuIndex = null;
			status.pid = null;
			status.downloadProgress = null;
			emit();
			return;
		}

		stoppingIntent = true;
		status.phase = "stopping";
		emit();

		await new Promise<void>((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				clearTimeout(killTimer);
				resolve();
			};

			child.once("exit", done);
			child.once("close", done);

			try {
				child.kill("SIGTERM");
			} catch {
				done();
				return;
			}

			const killTimer = setTimeout(() => {
				try {
					child.kill("SIGKILL");
				} catch {
					// already exited
				}
			}, stopGraceMs);
			killTimer.unref?.();
		});

		activeChild = null;
		stoppingIntent = false;
		status.phase = "idle";
		status.activeModelId = null;
		status.activeAlias = null;
		status.endpoint = null;
		status.port = null;
		status.gpuIndex = null;
		status.pid = null;
		status.downloadProgress = null;
		emit();
	};

	const ensureLlamaServerBinary = async (
		hasNvidiaCuda: boolean,
		signal: AbortSignal,
	): Promise<string> => {
		const existing = await discoverExistingLlamaServerBinary({
			runtimeDir,
			env: baseEnv,
			platform,
			homeDir,
			isExecutableFile: options.isExecutableFile,
		});
		if (existing) return existing;

		const assetUrls = resolveLlamaCppAssetUrls(platform, arch, hasNvidiaCuda);
		await fsp.mkdir(runtimeDir, { recursive: true });

		for (const url of assetUrls) {
			const archiveName = path.basename(new URL(url).pathname);
			const archivePath = resolveSafeChildPath(runtimeDir, archiveName);
			status.phase = "downloading";
			emit();

			await downloadFileResumable({
				url,
				destPath: archivePath,
				signal,
				fetchImpl,
				statfsImpl: options.statfsImpl,
				onProgress: (progress) => {
					status.downloadProgress = progress;
					emit();
				},
			});

			await extractArchiveImpl(archivePath, runtimeDir);
			await fsp.rm(archivePath, { force: true });
		}

		const afterInstall = await discoverExistingLlamaServerBinary({
			runtimeDir,
			env: baseEnv,
			platform,
			homeDir,
			isExecutableFile: options.isExecutableFile,
		});
		if (!afterInstall) {
			throw new ManagedLlamaError(
				"llama_binary_missing",
				`Downloaded llama.cpp runtime into ${runtimeDir}, but llama-server executable was not found`,
			);
		}
		return afterInstall;
	};

	const ensureModelArtifacts = async (
		spec: ManagedLocalModelSpec,
		signal: AbortSignal,
	): Promise<ManagedLlamaServerResolvedPaths> => {
		await fsp.mkdir(modelsDir, { recursive: true });
		const resolved: Partial<ManagedLlamaServerResolvedPaths> = {};

		for (const artifact of spec.artifacts) {
			const existing = discoverExistingModelFile(artifact.filename, [modelsDir], {
				homeDir,
				isFile: options.isModelFile,
			});
			if (existing) {
				resolved[artifact.role] = existing;
				continue;
			}

			const destPath = resolveSafeChildPath(modelsDir, artifact.filename);
			status.phase = "downloading";
			emit();

			await downloadFileResumable({
				url: artifact.url,
				destPath,
				expectedBytes: artifact.expectedBytes,
				sha256: artifact.sha256,
				signal,
				fetchImpl,
				statfsImpl: options.statfsImpl,
				onProgress: (progress) => {
					status.downloadProgress = progress;
					emit();
				},
			});
			resolved[artifact.role] = destPath;
		}

		if (!resolved.model) {
			throw new ManagedLlamaError("missing_model_artifact", `Missing primary model file for ${spec.id}`);
		}
		return resolved as ManagedLlamaServerResolvedPaths;
	};

	const waitForHealth = async (
		port: number,
		child: ChildProcess,
		signal: AbortSignal,
	): Promise<void> => {
		const healthUrl = `http://127.0.0.1:${port}/health`;
		const deadline = Date.now() + healthTimeoutMs;

		let exitedPrematurely: { code: number | null; signal: NodeJS.Signals | null } | null = null;
		const onExit = (code: number | null, sig: NodeJS.Signals | null) => {
			exitedPrematurely = { code, signal: sig };
		};
		const getPrematureExit = () => exitedPrematurely;
		child.once("exit", onExit);

		try {
			while (Date.now() < deadline) {
				const premature = getPrematureExit();
				if (premature) {
					const tail = status.recentLogs.slice(-5).join(" | ");
					throw new ManagedLlamaError(
						"llama_server_exited",
						`llama-server exited prematurely (code=${premature.code}, signal=${premature.signal})${tail ? `: ${tail}` : ""}`,
					);
				}
				if (signal.aborted) {
					throw new ManagedLlamaError("start_aborted", "Model startup was cancelled");
				}
				try {
					const res = await fetchImpl(healthUrl, { method: "GET", signal });
					if (res.status === 200) {
						return;
					}
				} catch {
					// server still booting
				}
				await new Promise((r) => setTimeout(r, healthPollIntervalMs));
			}

			throw new ManagedLlamaError(
				"health_timeout",
				`Timed out waiting for llama-server /health on port ${port} after ${healthTimeoutMs}ms`,
			);
		} finally {
			child.removeListener("exit", onExit);
		}
	};

	const startModelInternal = async (
		modelId: string,
		opts?: StartManagedModelOptions,
	): Promise<ManagedLlamaStatus> => {
		if (disposed) {
			throw new ManagedLlamaError("manager_disposed", "ManagedLlamaManager has been disposed");
		}
		const spec = getManagedModelSpec(modelId);
		if (!spec) {
			throw new ManagedLlamaError("unknown_model", `Unknown managed model: ${modelId}`);
		}

		if (activeChild) {
			await stopChildInternal();
		}

		status.lastError = null;
		status.downloadProgress = null;
		status.recentLogs = [];
		status.activeModelId = spec.id;
		status.activeAlias = spec.alias;

		const abortController = new AbortController();
		activeAbortController = abortController;

		try {
			const gpus = opts?.gpus ?? (await detectGpusFn());
			const { gpu: selectedGpu, warning } = selectBestGpuForModel(gpus, spec, opts?.gpuIndex);
			if (warning) {
				pushLogLine(`[naia-managed-llama] ${warning}`);
			}
			status.gpuIndex = selectedGpu ? selectedGpu.index : null;

			const binaryPath = await ensureLlamaServerBinary(
				gpus.length > 0,
				abortController.signal,
			);
			const resolvedPaths = await ensureModelArtifacts(spec, abortController.signal);
			status.downloadProgress = null;

			const port = await allocatePortFn(opts?.preferredPort ?? preferredPortDefault);
			const args = buildManagedLlamaServerArgs(spec, resolvedPaths, {
				host: "127.0.0.1",
				port,
				ctxOverride: opts?.ctxOverride,
			});

			status.phase = "starting";
			status.port = port;
			status.endpoint = `http://127.0.0.1:${port}/v1`;
			emit();

			const spawnEnv: NodeJS.ProcessEnv = { ...baseEnv };
			if (selectedGpu !== null) {
				spawnEnv.CUDA_VISIBLE_DEVICES = String(selectedGpu.index);
			}
			if (platform === "linux") {
				const binDir = path.dirname(binaryPath);
				spawnEnv.LD_LIBRARY_PATH = spawnEnv.LD_LIBRARY_PATH
					? `${binDir}:${spawnEnv.LD_LIBRARY_PATH}`
					: binDir;
			}

			const child = spawnImpl(binaryPath, args, {
				shell: false,
				windowsHide: true,
				env: spawnEnv,
				stdio: ["ignore", "pipe", "pipe"],
			});
			activeChild = child;
			status.pid = child.pid ?? null;

			const attachStream = (stream: NodeJS.ReadableStream | null) => {
				if (!stream) return;
				let buf = "";
				stream.on("data", (chunk: Buffer | string) => {
					buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
					const lines = buf.split(/\r?\n/);
					buf = lines.pop() ?? "";
					for (const line of lines) {
						pushLogLine(line);
					}
				});
				stream.on("end", () => {
					if (buf) pushLogLine(buf);
					buf = "";
				});
			};
			attachStream(child.stdout);
			attachStream(child.stderr);

			child.once("exit", (code, sig) => {
				if (activeChild === child) {
					activeChild = null;
					status.pid = null;
					if (!stoppingIntent && status.phase !== "error") {
						status.phase = "error";
						status.endpoint = null;
						status.port = null;
						status.lastError = {
							code: "llama_server_exited",
							message: `llama-server exited unexpectedly (code=${code}, signal=${sig})`,
						};
						emit();
					}
				}
			});

			await waitForHealth(port, child, abortController.signal);

			status.phase = "ready";
			emit();
			return snapshot();
		} catch (err) {
			if (activeChild) {
				await stopChildInternal();
			}
			const code =
				err instanceof ManagedLlamaError
					? err.code
					: err instanceof Error && "code" in err && typeof (err as { code?: unknown }).code === "string"
						? String((err as { code: string }).code)
						: "managed_llama_error";
			const message = err instanceof Error ? err.message : String(err);
			status.phase = "error";
			status.endpoint = null;
			status.port = null;
			status.pid = null;
			status.downloadProgress = null;
			status.lastError = { code, message: redactSecretString(message) };
			emit();
			throw err;
		} finally {
			if (activeAbortController === abortController) {
				activeAbortController = null;
			}
		}
	};

	return {
		startModel(modelId, opts) {
			return serialize(() => startModelInternal(modelId, opts));
		},
		stopModel() {
			return serialize(async () => {
				activeAbortController?.abort();
				await stopChildInternal();
				return snapshot();
			});
		},
		cancelDownload() {
			activeAbortController?.abort();
		},
		getStatus() {
			return snapshot();
		},
		async getCatalogWithInstallStatus(gpusArg) {
			const gpus = gpusArg ?? (await detectGpusFn());
			return MANAGED_LOCAL_MODEL_CATALOG.map((spec) => {
				const missingArtifacts: string[] = [];
				const resolvedPaths: Partial<Record<"model" | "mmproj" | "draft", string>> = {};
				let totalBytesOnDisk = 0;

				for (const artifact of spec.artifacts) {
					const found = discoverExistingModelFile(artifact.filename, [modelsDir], {
						homeDir,
						isFile: options.isModelFile,
					});
					if (found) {
						resolvedPaths[artifact.role] = found;
						totalBytesOnDisk += getFileSize(found);
					} else {
						missingArtifacts.push(artifact.filename);
					}
				}

				let fitsGpu = true;
				let gpuWarning: string | null = null;
				try {
					const sel = selectBestGpuForModel(gpus, spec);
					gpuWarning = sel.warning;
				} catch (err) {
					fitsGpu = false;
					gpuWarning = err instanceof Error ? err.message : String(err);
				}

				return {
					spec,
					installed: missingArtifacts.length === 0,
					missingArtifacts,
					resolvedPaths,
					totalBytesOnDisk,
					fitsGpu,
					gpuWarning,
				};
			});
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		async dispose() {
			disposed = true;
			activeAbortController?.abort();
			await serialize(async () => {
				await stopChildInternal();
			});
			listeners.clear();
		},
	};
}
