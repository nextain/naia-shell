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
	BUILTIN_CATALOG_UPDATED_AT,
	BUILTIN_CATALOG_VERSION,
	discoverExistingLlamaServerBinary,
	discoverExistingModelFile,
	getManagedModelSpec,
	MANAGED_LOCAL_MODEL_CATALOG,
	type ManagedLocalModelSpec,
	type ManagedLlamaServerResolvedPaths,
	type ManagedModelId,
	type ManagedModelTier,
	recommendTierAndModelForGpus,
	resolveLlamaCppAssetUrls,
	resolveSafeChildPath,
	validateCatalogUrl,
	validateManagedCatalogDocument,
} from "./managed-llama-catalog.js";
import {
	downloadFileResumable,
	type DownloadProgress,
	extractLlamaArchive,
	type HttpsRequestFn,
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

export type ManagedCatalogSource = "remote" | "cache" | "builtin";

export interface ManagedCatalogRefreshResult {
	source: ManagedCatalogSource;
	catalogVersion: string;
	updatedAt: string;
	modelCount: number;
	error?: string;
}

export interface ManagedCatalogSnapshot {
	catalogVersion: string;
	catalogSource: ManagedCatalogSource;
	updatedAt: string;
	catalogUrl: string | null;
	detectedGpus: LocalGpuInfo[];
	recommendedTier: ManagedModelTier;
	recommendedModelId: string | null;
	models: ManagedCatalogModelStatus[];
}

export interface ManagedModelDeleteResult {
	modelId: string;
	deletedFiles: string[];
	freedBytes: number;
	status: ManagedLlamaStatus;
}

export class ManagedLlamaError extends Error {
	readonly code: string;
	readonly status?: number;

	constructor(code: string, message: string, status?: number) {
		super(message);
		this.name = "ManagedLlamaError";
		this.code = code;
		this.status = status;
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
	stateDir?: string;
	catalogPath?: string;
	catalogUrl?: string;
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
	httpsRequestImpl?: HttpsRequestFn;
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
	deleteModel(modelId: string): Promise<ManagedModelDeleteResult>;
	cancelDownload(): void;
	getStatus(): ManagedLlamaStatus;
	getModelSpec(modelId: string): ManagedLocalModelSpec | undefined;
	refreshCatalog(): Promise<ManagedCatalogRefreshResult>;
	getCatalogWithInstallStatus(gpus?: readonly LocalGpuInfo[]): Promise<ManagedCatalogSnapshot>;
	subscribe(listener: (status: ManagedLlamaStatus) => void): () => void;
	dispose(): Promise<void>;
}

const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 250;
const DEFAULT_STOP_GRACE_MS = 5_000;
const DEFAULT_MAX_LOG_LINES = 100;
const MAX_CATALOG_BYTES = 256 * 1024;
const CATALOG_FETCH_TIMEOUT_MS = 10_000;
const MAX_CATALOG_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isSharedLibFilename(name: string, platform: NodeJS.Platform): boolean {
	const lower = name.toLowerCase();
	if (platform === "win32") return lower.endsWith(".dll");
	if (platform === "darwin") return lower.endsWith(".dylib");
	return lower.endsWith(".so") || lower.includes(".so.");
}

export function collectSharedLibraryDirs(
	binaryPath: string,
	runtimeDir: string,
	platform: NodeJS.Platform = process.platform,
): string[] {
	const resolvedBinDir = path.dirname(path.resolve(binaryPath));
	const resolvedRuntimeDir = path.resolve(runtimeDir);
	const dirs = new Set<string>([resolvedBinDir, resolvedRuntimeDir]);

	try {
		const entries = fs.readdirSync(resolvedRuntimeDir, { withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
			const subDir = path.join(resolvedRuntimeDir, entry.name);
			try {
				const files = fs.readdirSync(subDir, { withFileTypes: true });
				if (files.some((f) => f.isFile() && isSharedLibFilename(f.name, platform))) {
					dirs.add(subDir);
				}
			} catch {
				// ignore unreadable subdir
			}
		}
	} catch {
		// runtimeDir may not exist in mocked tests
	}

	return [...dirs];
}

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
	const stateDir = options.stateDir ?? path.join(homeDir, ".naia");
	const catalogPath = options.catalogPath ?? path.join(stateDir, "managed-llm-catalog.json");
	const catalogUrl = (options.catalogUrl ?? options.env?.NAIA_BRIDGE_CATALOG_URL ?? "").trim() || null;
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
	const explicitFetchImpl = options.fetchImpl;
	const fetchImpl = options.fetchImpl ?? fetch;
	const httpsRequestImpl = options.httpsRequestImpl;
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

	let catalogModels: readonly ManagedLocalModelSpec[] = MANAGED_LOCAL_MODEL_CATALOG;
	let catalogVersion = BUILTIN_CATALOG_VERSION;
	let catalogUpdatedAt = BUILTIN_CATALOG_UPDATED_AT;
	let catalogSource: ManagedCatalogSource = "builtin";
	let cacheLoaded = false;

	const loadCachedCatalogOnce = () => {
		if (cacheLoaded) return;
		cacheLoaded = true;
		try {
			const rawText = fs.readFileSync(catalogPath, "utf8");
			if (Buffer.byteLength(rawText, "utf8") > MAX_CATALOG_BYTES) return;
			const parsed = validateManagedCatalogDocument(JSON.parse(rawText));
			catalogModels = parsed.models;
			catalogVersion = parsed.catalogVersion;
			catalogUpdatedAt = parsed.updatedAt;
			catalogSource = "cache";
		} catch {
			// Fall back to built-in catalog when cache is missing or invalid
		}
	};
	loadCachedCatalogOnce();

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
			status.lastError = null;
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
		status.lastError = null;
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
				fetchImpl: explicitFetchImpl,
				httpsRequestImpl,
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

	const isModelArtifactPresent = (filePath: string): boolean =>
		options.isModelFile ? options.isModelFile(filePath) : getFileSize(filePath) > 0;

	const findColocatedModelGroupDir = (
		groupArtifacts: readonly ManagedLocalModelSpec["artifacts"][number][],
	): string | null => {
		const benchModelsDir = path.join(homeDir, "local-llm-bench-1223", "models");
		const candidateDirs = [modelsDir, benchModelsDir].filter(
			(dir, idx, arr) => Boolean(dir) && arr.indexOf(dir) === idx,
		);
		for (const dir of candidateDirs) {
			const allPresent = groupArtifacts.every((artifact) =>
				isModelArtifactPresent(resolveSafeChildPath(dir, artifact.filename)),
			);
			if (allPresent) {
				return dir;
			}
		}
		return null;
	};

	const ensureModelArtifacts = async (
		spec: ManagedLocalModelSpec,
		signal: AbortSignal,
	): Promise<ManagedLlamaServerResolvedPaths> => {
		await fsp.mkdir(modelsDir, { recursive: true });
		const resolved: Partial<ManagedLlamaServerResolvedPaths> = {};

		const hasShards = spec.artifacts.some((a) => a.role === "model_shard");
		const modelGroup = hasShards
			? spec.artifacts.filter((a) => a.role === "model" || a.role === "model_shard")
			: [];
		const remainingArtifacts = hasShards
			? spec.artifacts.filter((a) => a.role !== "model" && a.role !== "model_shard")
			: spec.artifacts;

		if (hasShards && modelGroup.length > 0) {
			const colocatedDir = findColocatedModelGroupDir(modelGroup);
			if (colocatedDir) {
				const primary = modelGroup.find((a) => a.role === "model");
				if (primary) {
					resolved.model = resolveSafeChildPath(colocatedDir, primary.filename);
				}
			} else {
				for (const artifact of modelGroup) {
					const destPath = resolveSafeChildPath(modelsDir, artifact.filename);
					if (!isModelArtifactPresent(destPath)) {
						status.phase = "downloading";
						emit();

						await downloadFileResumable({
							url: artifact.url,
							destPath,
							expectedBytes: artifact.expectedBytes,
							sha256: artifact.sha256,
							signal,
							fetchImpl: explicitFetchImpl,
							httpsRequestImpl,
							statfsImpl: options.statfsImpl,
							onProgress: (progress) => {
								status.downloadProgress = progress;
								emit();
							},
						});
					}
					if (artifact.role === "model") {
						resolved.model = destPath;
					}
				}
			}
		}

		for (const artifact of remainingArtifacts) {
			const existing = discoverExistingModelFile(artifact.filename, [modelsDir], {
				homeDir,
				isFile: options.isModelFile,
			});
			if (existing) {
				if (artifact.role !== "model_shard") {
					resolved[artifact.role] = existing;
				}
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
				fetchImpl: explicitFetchImpl,
				httpsRequestImpl,
				statfsImpl: options.statfsImpl,
				onProgress: (progress) => {
					status.downloadProgress = progress;
					emit();
				},
			});
			if (artifact.role !== "model_shard") {
				resolved[artifact.role] = destPath;
			}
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
		vramContext?: { spec: ManagedLocalModelSpec; selectedGpu: LocalGpuInfo | null },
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
					const gpu = vramContext?.selectedGpu;
					const modelSpec = vramContext?.spec;
					const freeReported =
						gpu !== null &&
						gpu !== undefined &&
						gpu.memoryFreeReported !== false &&
						Number.isFinite(gpu.memoryFreeMb);
					if (
						gpu &&
						modelSpec &&
						freeReported &&
						gpu.memoryFreeMb < modelSpec.minFreeVramMb
					) {
						const freeGb = (gpu.memoryFreeMb / 1024).toFixed(1);
						const reqGb = (modelSpec.minFreeVramMb / 1024).toFixed(1);
						throw new ManagedLlamaError(
							"insufficient_vram",
							`Insufficient GPU memory on GPU ${gpu.index} (${freeGb} GB free, ~${reqGb} GB required for ${modelSpec.alias})`,
						);
					}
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
		const spec = getManagedModelSpec(modelId, catalogModels);
		if (!spec) {
			throw new ManagedLlamaError("unknown_model", `Unknown managed model: ${modelId}`);
		}

		if (activeChild) {
			await stopChildInternal();
		}

		status = {
			...status,
			phase: "starting",
			activeModelId: spec.id,
			activeAlias: spec.alias,
			endpoint: null,
			port: null,
			gpuIndex: null,
			pid: null,
			downloadProgress: null,
			lastError: null,
			recentLogs: [],
		};
		emit();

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
			const libDirs = collectSharedLibraryDirs(binaryPath, runtimeDir, platform);
			if (platform === "linux") {
				spawnEnv.LD_LIBRARY_PATH = spawnEnv.LD_LIBRARY_PATH
					? `${libDirs.join(":")}:${spawnEnv.LD_LIBRARY_PATH}`
					: libDirs.join(":");
			} else if (platform === "darwin") {
				spawnEnv.DYLD_LIBRARY_PATH = spawnEnv.DYLD_LIBRARY_PATH
					? `${libDirs.join(":")}:${spawnEnv.DYLD_LIBRARY_PATH}`
					: libDirs.join(":");
			} else if (platform === "win32") {
				spawnEnv.PATH = spawnEnv.PATH
					? `${libDirs.join(";")};${spawnEnv.PATH}`
					: libDirs.join(";");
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

			await waitForHealth(port, child, abortController.signal, { spec, selectedGpu });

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
			const spec = getManagedModelSpec(modelId, catalogModels);
			if (spec && !disposed) {
				if (status.phase === "idle" || status.phase === "error") {
					status = {
						...status,
						phase: "starting",
						activeModelId: spec.id,
						activeAlias: spec.alias,
						lastError: null,
						downloadProgress: null,
					};
					emit();
				} else if (activeChild || status.phase === "ready") {
					status = {
						...status,
						phase: "stopping",
						lastError: null,
						downloadProgress: null,
					};
					emit();
				}
			}
			return serialize(() => startModelInternal(modelId, opts));
		},
		stopModel() {
			activeAbortController?.abort();
			return serialize(async () => {
				await stopChildInternal();
				return snapshot();
			});
		},
		deleteModel(modelId) {
			return serialize(async () => {
				if (disposed) {
					throw new ManagedLlamaError("manager_disposed", "ManagedLlamaManager has been disposed", 409);
				}
				const spec = getManagedModelSpec(modelId, catalogModels);
				if (!spec) {
					throw new ManagedLlamaError("unknown_model", `Unknown managed model: ${modelId}`, 404);
				}
				if (
					status.activeModelId === modelId &&
					(status.phase === "downloading" ||
						status.phase === "starting" ||
						status.phase === "ready" ||
						status.phase === "stopping")
				) {
					throw new ManagedLlamaError(
						"model_in_use",
						"Stop the running or downloading model before deleting its files",
						409,
					);
				}

				const deletedFiles: string[] = [];
				let freedBytes = 0;
				const seen = new Set<string>();

				for (const artifact of spec.artifacts) {
					for (const candidateName of [artifact.filename, `${artifact.filename}.part`]) {
						if (seen.has(candidateName)) continue;
						seen.add(candidateName);

						const targetPath = resolveSafeChildPath(modelsDir, candidateName);
						let stat: fs.Stats;
						try {
							stat = await fsp.lstat(targetPath);
						} catch (err) {
							if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
							throw err;
						}

						if (stat.isSymbolicLink()) {
							await fsp.unlink(targetPath);
							deletedFiles.push(candidateName);
						} else if (stat.isFile()) {
							await fsp.unlink(targetPath);
							freedBytes += stat.size;
							deletedFiles.push(candidateName);
						}
					}
				}

				return {
					modelId,
					deletedFiles,
					freedBytes,
					status: snapshot(),
				};
			});
		},
		cancelDownload() {
			activeAbortController?.abort();
		},
		getStatus() {
			return snapshot();
		},
		getModelSpec(modelId) {
			return getManagedModelSpec(modelId, catalogModels);
		},
		async refreshCatalog() {
			if (!catalogUrl) {
				return {
					source: catalogSource,
					catalogVersion,
					updatedAt: catalogUpdatedAt,
					modelCount: catalogModels.length,
				};
			}

			try {
				let currentUrl = validateCatalogUrl(catalogUrl).toString();
				const timeoutSignal = AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS);
				let response: Response | undefined;

				for (let hop = 0; hop <= MAX_CATALOG_REDIRECTS; hop++) {
					const res = await fetchImpl(currentUrl, {
						method: "GET",
						headers: { Accept: "application/json" },
						redirect: "manual",
						signal: timeoutSignal,
					});
					if (REDIRECT_STATUSES.has(res.status)) {
						try {
							await res.body?.cancel();
						} catch {
							// ignore
						}
						const loc = res.headers.get("location");
						if (!loc) {
							throw new Error(`Catalog redirect (${res.status}) missing Location`);
						}
						currentUrl = validateCatalogUrl(new URL(loc, currentUrl).toString()).toString();
						continue;
					}
					response = res;
					break;
				}

				if (!response) {
					throw new Error("Exceeded maximum catalog redirects");
				}
				if (!response.ok) {
					try {
						await response.body?.cancel();
					} catch {
						// ignore
					}
					throw new Error(`Catalog fetch failed with HTTP ${response.status}`);
				}

				const text = await response.text();
				if (Buffer.byteLength(text, "utf8") > MAX_CATALOG_BYTES) {
					throw new Error(`Catalog exceeds maximum size (${MAX_CATALOG_BYTES} bytes)`);
				}
				const doc = validateManagedCatalogDocument(JSON.parse(text));

				await fsp.mkdir(path.dirname(catalogPath), { recursive: true });
				const tmpPath = `${catalogPath}.${process.pid}.${Date.now()}.tmp`;
				await fsp.writeFile(tmpPath, JSON.stringify(doc, null, 2), {
					encoding: "utf8",
					mode: 0o600,
				});
				await fsp.rename(tmpPath, catalogPath);

				catalogModels = doc.models;
				catalogVersion = doc.catalogVersion;
				catalogUpdatedAt = doc.updatedAt;
				catalogSource = "remote";

				return {
					source: catalogSource,
					catalogVersion,
					updatedAt: catalogUpdatedAt,
					modelCount: catalogModels.length,
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return {
					source: catalogSource,
					catalogVersion,
					updatedAt: catalogUpdatedAt,
					modelCount: catalogModels.length,
					error: redactSecretString(message),
				};
			}
		},
		async getCatalogWithInstallStatus(gpusArg) {
			const detectedGpus = gpusArg ? [...gpusArg] : await detectGpusFn();
			let effectiveGpus: LocalGpuInfo[] = detectedGpus;
			if (
				status.activeModelId &&
				(status.phase === "ready" || status.phase === "starting" || status.phase === "stopping")
			) {
				const activeSpec = getManagedModelSpec(status.activeModelId, catalogModels);
				if (activeSpec && detectedGpus.length > 0) {
					let targetGpuIndex: number;
					if (typeof status.gpuIndex === "number") {
						targetGpuIndex = status.gpuIndex;
					} else if (detectedGpus.length === 1) {
						targetGpuIndex = detectedGpus[0]!.index;
					} else {
						let highestUsedGpu = detectedGpus[0]!;
						for (const gpu of detectedGpus) {
							if (gpu.memoryUsedMb > highestUsedGpu.memoryUsedMb) {
								highestUsedGpu = gpu;
							}
						}
						targetGpuIndex = highestUsedGpu.index;
					}

					effectiveGpus = detectedGpus.map((gpu) => {
						if (
							gpu.index === targetGpuIndex &&
							gpu.memoryFreeReported !== false &&
							Number.isFinite(gpu.memoryFreeMb)
						) {
							return {
								...gpu,
								memoryFreeMb: Math.min(gpu.memoryTotalMb, gpu.memoryFreeMb + activeSpec.minFreeVramMb),
							};
						}
						return gpu;
					});
				}
			}

			const { recommendedTier, recommendedModelId } = recommendTierAndModelForGpus(
				effectiveGpus,
				catalogModels,
			);
			const models = catalogModels.map((spec) => {
				const missingArtifacts: string[] = [];
				const resolvedPaths: Partial<Record<"model" | "mmproj" | "draft", string>> = {};
				let totalBytesOnDisk = 0;

				const hasShards = spec.artifacts.some((a) => a.role === "model_shard");
				const modelGroup = hasShards
					? spec.artifacts.filter((a) => a.role === "model" || a.role === "model_shard")
					: [];
				const colocatedDir =
					hasShards && modelGroup.length > 0 ? findColocatedModelGroupDir(modelGroup) : null;

				for (const artifact of spec.artifacts) {
					const found =
						hasShards && (artifact.role === "model" || artifact.role === "model_shard")
							? (() => {
									const dir = colocatedDir ?? modelsDir;
									const candidate = resolveSafeChildPath(dir, artifact.filename);
									return isModelArtifactPresent(candidate) ? candidate : null;
								})()
							: discoverExistingModelFile(artifact.filename, [modelsDir], {
									homeDir,
									isFile: options.isModelFile,
								});
					if (found) {
						if (artifact.role !== "model_shard") {
							resolvedPaths[artifact.role] = found;
						}
						totalBytesOnDisk += getFileSize(found);
					} else {
						missingArtifacts.push(artifact.filename);
					}
				}

				let fitsGpu = true;
				let gpuWarning: string | null = null;
				try {
					const sel = selectBestGpuForModel(effectiveGpus, spec);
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

			return {
				catalogVersion,
				catalogSource,
				updatedAt: catalogUpdatedAt,
				catalogUrl,
				detectedGpus,
				recommendedTier,
				recommendedModelId,
				models,
			};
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
