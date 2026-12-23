import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findExecutableInPath } from "./adapters.js";
import { isLoopbackBindHost } from "./security.js";

export const MANAGED_LLAMA_RELEASE_TAG = "b13638";

export type ManagedModelId =
	| "qwen4-35b-a3b-q4km"
	| "qwen4-35b-a3b-iq3xxs"
	| "muse-glimmer-1.5-30b"
	| "gemma3-4b";

export type ManagedModelTier = "8gb_fallback" | "12_16gb" | "24gb_plus";
export type ManagedModelArtifactRole = "model" | "mmproj" | "draft";

export interface ManagedModelArtifact {
	readonly role: ManagedModelArtifactRole;
	readonly filename: string;
	readonly url: string;
	readonly expectedBytes: number;
	readonly sha256?: string;
}

export interface ManagedLocalModelSpec {
	readonly id: ManagedModelId;
	readonly alias: string;
	readonly label: string;
	readonly tier: ManagedModelTier;
	readonly minFreeVramMb: number;
	readonly minTotalVramMb: number;
	readonly minSystemRamGb: number;
	readonly multimodal: boolean;
	readonly speculativeDflash: boolean;
	readonly numCtx: number;
	readonly summary: string;
	readonly artifacts: readonly ManagedModelArtifact[];
}

export const MANAGED_LOCAL_MODEL_CATALOG: readonly ManagedLocalModelSpec[] = [
	{
		id: "qwen4-35b-a3b-q4km",
		alias: "Qwen4-35B-A3B",
		label: "Qwen4-35B-A3B (Q4_K_M)",
		tier: "24gb_plus",
		minFreeVramMb: 22000,
		minTotalVramMb: 24000,
		minSystemRamGb: 32,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 16384,
		summary:
			"Qwen4 35B-A3B MoE Q4_K_M with per-layer token embedding CPU offload (-ot per_layer_token_embd=CPU) and mmap.",
		artifacts: [
			{
				role: "model",
				filename: "Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf",
				url: "https://huggingface.co/fstory97/Qwen4-35B-A3B-Unleashed-GGUF/resolve/main/Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf",
				expectedBytes: 34_800_000_000,
			},
		],
	},
	{
		id: "muse-glimmer-1.5-30b",
		alias: "Muse-Glimmer-1.5-30B",
		label: "Muse Glimmer 1.5 30B (INT4 + Vision + DFlash)",
		tier: "24gb_plus",
		minFreeVramMb: 21500,
		minTotalVramMb: 24000,
		minSystemRamGb: 24,
		multimodal: true,
		speculativeDflash: true,
		numCtx: 16384,
		summary:
			"Muse Glimmer 1.5 30B INT4-Q4_K with ViT-G/14 mmproj vision and DFlash speculative drafter.",
		artifacts: [
			{
				role: "model",
				filename: "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
				url: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/main/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
				expectedBytes: 17_200_000_000,
			},
			{
				role: "mmproj",
				filename: "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
				url: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/main/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
				expectedBytes: 1_200_000_000,
			},
			{
				role: "draft",
				filename: "dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
				url: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/main/dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
				expectedBytes: 900_000_000,
			},
		],
	},
	{
		id: "qwen4-35b-a3b-iq3xxs",
		alias: "Qwen4-35B-A3B",
		label: "Qwen4-35B-A3B (IQ3_XXS)",
		tier: "12_16gb",
		minFreeVramMb: 11264,
		minTotalVramMb: 12000,
		minSystemRamGb: 16,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 16384,
		summary:
			"Qwen4 35B-A3B MoE IQ3_XXS with mmap + per-layer token embedding CPU offload for 12-16 GB GPUs.",
		artifacts: [
			{
				role: "model",
				filename: "Qwen4-35B-A3B-Unleashed-IQ3_XXS.gguf",
				url: "https://huggingface.co/fstory97/Qwen4-35B-A3B-Unleashed-GGUF/resolve/main/Qwen4-35B-A3B-Unleashed-IQ3_XXS.gguf",
				expectedBytes: 25_200_000_000,
			},
		],
	},
	{
		id: "gemma3-4b",
		alias: "Gemma-3-4B",
		label: "Gemma 3 4B (Q4_K_M)",
		tier: "8gb_fallback",
		minFreeVramMb: 3500,
		minTotalVramMb: 4000,
		minSystemRamGb: 8,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 8192,
		summary: "Compact Gemma 3 4B Q4_K_M fallback for 8 GB GPUs or shared VRAM.",
		artifacts: [
			{
				role: "model",
				filename: "gemma-3-4b-it-Q4_K_M.gguf",
				url: "https://huggingface.co/ggml-org/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf",
				expectedBytes: 2_500_000_000,
			},
		],
	},
];

export function getManagedModelSpec(modelId: string): ManagedLocalModelSpec | undefined {
	return MANAGED_LOCAL_MODEL_CATALOG.find((entry) => entry.id === modelId);
}

export function assertSafeArtifactFilename(filename: string): string {
	if (
		typeof filename !== "string" ||
		filename.length === 0 ||
		filename === "." ||
		filename === ".." ||
		filename.includes("/") ||
		filename.includes("\\") ||
		filename.includes("\0") ||
		path.basename(filename) !== filename
	) {
		throw new Error(`unsafe_artifact_filename: ${String(filename)}`);
	}
	return filename;
}

export function resolveSafeChildPath(baseDir: string, filename: string): string {
	const safeName = assertSafeArtifactFilename(filename);
	const resolvedBase = path.resolve(baseDir);
	const resolvedTarget = path.resolve(resolvedBase, safeName);
	if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
		throw new Error(`path_traversal_forbidden: ${filename}`);
	}
	return resolvedTarget;
}

export interface ManagedLlamaServerResolvedPaths {
	model: string;
	mmproj?: string;
	draft?: string;
}

export interface BuildManagedLlamaServerArgsOptions {
	host?: string;
	port: number;
	ctxOverride?: number;
}

export function buildManagedLlamaServerArgs(
	spec: ManagedLocalModelSpec,
	resolvedPaths: ManagedLlamaServerResolvedPaths,
	opts: BuildManagedLlamaServerArgsOptions,
): string[] {
	const host = opts.host?.trim() || "127.0.0.1";
	if (!isLoopbackBindHost(host)) {
		throw new Error(`non_loopback_bind_forbidden: ${host}`);
	}
	if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
		throw new Error(`invalid_port: ${String(opts.port)}`);
	}
	const numCtx =
		opts.ctxOverride !== undefined && Number.isInteger(opts.ctxOverride) && opts.ctxOverride >= 512
			? opts.ctxOverride
			: spec.numCtx;

	const args: string[] = [
		"--model",
		resolvedPaths.model,
		"--alias",
		spec.alias,
		"--host",
		host,
		"--port",
		String(opts.port),
	];

	if (spec.id === "muse-glimmer-1.5-30b") {
		if (!resolvedPaths.mmproj) {
			throw new Error("missing_mmproj_artifact");
		}
		if (!resolvedPaths.draft) {
			throw new Error("missing_draft_artifact");
		}
		args.push(
			"--mmproj",
			resolvedPaths.mmproj,
			"--image-max-tokens",
			"4096",
			"--model-draft",
			resolvedPaths.draft,
			"--spec-type",
			"draft-dflash",
			"--spec-draft-n-max",
			"15",
			"-ngld",
			"999",
			"-ngl",
			"999",
			"-fa",
			"on",
			"-c",
			String(numCtx),
			"--jinja",
		);
		return args;
	}

	if (spec.id === "qwen4-35b-a3b-q4km" || spec.id === "qwen4-35b-a3b-iq3xxs") {
		args.push(
			"-c",
			String(numCtx),
			"-fa",
			"on",
			"--jinja",
			"--load-mode",
			"mmap",
			"-ot",
			"per_layer_token_embd=CPU",
			"-ngl",
			"99",
		);
		return args;
	}

	// gemma3-4b and any standard dense fallback
	args.push("-c", String(numCtx), "-fa", "on", "--jinja", "-ngl", "99");
	return args;
}

export function resolveLlamaCppAssetUrls(
	platform: NodeJS.Platform,
	arch: string,
	hasNvidiaCuda: boolean,
	cudaMajor = 12,
): string[] {
	const base = `https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}`;
	if (platform === "linux" && arch === "x64") {
		if (hasNvidiaCuda) {
			const cudaTag = cudaMajor >= 12 ? "12.8" : "12.4";
			return [
				`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-x64-cuda-${cudaTag}.tar.gz`,
				`${base}/cudart-llama-bin-ubuntu-x64-cuda-${cudaTag}.tar.gz`,
			];
		}
		return [`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-x64.tar.gz`];
	}
	if (platform === "darwin" && arch === "arm64") {
		return [`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-macos-arm64.tar.gz`];
	}
	if (platform === "win32" && arch === "x64") {
		if (hasNvidiaCuda) {
			const cudaTag = cudaMajor >= 12 ? "12.4" : "11.7";
			return [
				`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-win-cuda-${cudaTag}-x64.zip`,
				`${base}/cudart-llama-bin-win-cuda-${cudaTag}-x64.zip`,
			];
		}
		return [`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-win-cpu-x64.zip`];
	}
	throw new Error(`unsupported_platform_arch: ${platform}/${arch}`);
}

export interface DiscoverLlamaBinaryOptions {
	runtimeDir?: string;
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	homeDir?: string;
	isExecutableFile?: (filePath: string) => boolean;
}

function defaultIsExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
	try {
		const stat = fs.statSync(filePath);
		if (!stat.isFile()) return false;
		if (platform !== "win32") {
			fs.accessSync(filePath, fs.constants.X_OK);
		}
		return true;
	} catch {
		return false;
	}
}

export async function discoverExistingLlamaServerBinary(
	opts: DiscoverLlamaBinaryOptions = {},
): Promise<string | null> {
	const platform = opts.platform ?? process.platform;
	const env = opts.env ?? process.env;
	const homeDir = opts.homeDir ?? os.homedir();
	const binName = platform === "win32" ? "llama-server.exe" : "llama-server";
	const checkExec =
		opts.isExecutableFile ?? ((p: string) => defaultIsExecutableFile(p, platform));

	const fromEnv = env.NAIA_LLAMA_SERVER_BIN?.trim();
	if (fromEnv && checkExec(fromEnv)) {
		return path.resolve(fromEnv);
	}

	if (opts.runtimeDir) {
		const fromRuntime = path.join(path.resolve(opts.runtimeDir), binName);
		if (checkExec(fromRuntime)) {
			return fromRuntime;
		}
	}

	const fromBench = path.join(homeDir, "local-llm-bench-1223", "bin", binName);
	if (checkExec(fromBench)) {
		return fromBench;
	}

	return findExecutableInPath("llama-server", { platform, env });
}

function defaultIsNonEmptyFile(filePath: string): boolean {
	try {
		const stat = fs.statSync(filePath);
		return stat.isFile() && stat.size > 0;
	} catch {
		return false;
	}
}

export function discoverExistingModelFile(
	filename: string,
	dirs: readonly string[],
	opts?: {
		homeDir?: string;
		isFile?: (filePath: string) => boolean;
	},
): string | null {
	const safeName = assertSafeArtifactFilename(filename);
	const homeDir = opts?.homeDir ?? os.homedir();
	const checkFile = opts?.isFile ?? defaultIsNonEmptyFile;

	const candidateDirs = [
		...dirs,
		path.join(homeDir, "local-llm-bench-1223", "models"),
	];

	for (const dir of candidateDirs) {
		if (!dir) continue;
		const candidate = resolveSafeChildPath(dir, safeName);
		if (checkFile(candidate)) {
			return candidate;
		}
	}

	return null;
}
