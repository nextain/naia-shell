import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findExecutableInPath } from "./adapters.js";
import type { LocalGpuInfo } from "./local-hardware.js";
import { validateDownloadUrl } from "./managed-llama-downloader.js";
import { isLoopbackBindHost, validateModelName } from "./security.js";

export const MANAGED_LLAMA_RELEASE_TAG = "b13638";
export const MANAGED_CATALOG_SCHEMA_VERSION = 1 as const;
export const BUILTIN_CATALOG_VERSION = "2026.12.23";
export const BUILTIN_CATALOG_UPDATED_AT = "2026-12-23T00:00:00.000Z";

export type BuiltinManagedModelId =
	| "qwen4-35b-a3b-q4km"
	| "muse-glimmer-1.5-30b"
	| "gemma4-26b-a4b-q4km"
	| "qwen4-35b-a3b-iq2xs"
	| "gemma4-26b-a4b-iq4xs"
	| "gemma4-26b-a4b-iq3xxs"
	| "qwen35-9b-q4km"
	| "gemma4-e4b-q4km"
	| "qwen35-4b-q4km"
	| "gemma3-4b";

export type ManagedModelId = string;

export type ManagedModelTier = "8gb_fallback" | "12_16gb" | "24gb_plus";
export type ManagedModelArtifactRole = "model" | "model_shard" | "mmproj" | "draft";
export type ManagedLlamaArgsProfile = "qwen4_ple_cpu" | "muse_dflash_vision" | "standard";

const ALLOWED_TIERS = new Set<ManagedModelTier>(["8gb_fallback", "12_16gb", "24gb_plus"]);
const ALLOWED_ROLES = new Set<ManagedModelArtifactRole>([
	"model",
	"model_shard",
	"mmproj",
	"draft",
]);
const ALLOWED_ARGS_PROFILES = new Set<ManagedLlamaArgsProfile>([
	"qwen4_ple_cpu",
	"muse_dflash_vision",
	"standard",
]);
const CATALOG_MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

export const ALLOWED_CATALOG_HOSTS = new Set<string>([
	"www.naia.land",
	"dev.naia.land",
	"raw.githubusercontent.com",
	"huggingface.co",
]);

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
	readonly llamaArgsProfile: ManagedLlamaArgsProfile;
	readonly defaultForTier?: boolean;
	readonly tags?: readonly string[];
	readonly minFreeVramMb: number;
	readonly minTotalVramMb: number;
	readonly minSystemRamGb: number;
	readonly multimodal: boolean;
	readonly speculativeDflash: boolean;
	readonly numCtx: number;
	readonly summary: string;
	readonly artifacts: readonly ManagedModelArtifact[];
}

export interface ManagedCatalogDocument {
	readonly schemaVersion: 1;
	readonly catalogVersion: string;
	readonly updatedAt: string;
	readonly models: ManagedLocalModelSpec[];
}

export const MANAGED_LOCAL_MODEL_CATALOG: readonly ManagedLocalModelSpec[] = [
	// 24 GB+ tier
	{
		id: "qwen4-35b-a3b-q4km",
		alias: "Qwen4-35B-A3B",
		label: "Qwen4-35B-A3B (Q4_K_M)",
		tier: "24gb_plus",
		llamaArgsProfile: "qwen4_ple_cpu",
		defaultForTier: true,
		tags: ["recommended", "moe", "coding"],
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
				expectedBytes: 36_007_915_232,
			},
		],
	},
	{
		id: "muse-glimmer-1.5-30b",
		alias: "Muse-Glimmer-1.5-30B",
		label: "Muse Glimmer 1.5 30B (INT4 + Vision + DFlash)",
		tier: "24gb_plus",
		llamaArgsProfile: "muse_dflash_vision",
		tags: ["vision", "dflash", "multimodal"],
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
				expectedBytes: 15_686_273_440,
			},
			{
				role: "mmproj",
				filename: "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
				url: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/main/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
				expectedBytes: 1_664_293_760,
			},
			{
				role: "draft",
				filename: "dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
				url: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/main/dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
				expectedBytes: 1_883_980_192,
			},
		],
	},
	{
		id: "gemma4-26b-a4b-q4km",
		alias: "Gemma-4-26B-A4B",
		label: "Gemma 4 26B-A4B (UD-Q4_K_M)",
		tier: "24gb_plus",
		llamaArgsProfile: "standard",
		tags: ["gemma4", "moe"],
		minFreeVramMb: 18500,
		minTotalVramMb: 24000,
		minSystemRamGb: 16,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 16384,
		summary: "Gemma 4 26B-A4B MoE Unsloth Dynamic Q4_K_M for 24 GB GPUs.",
		artifacts: [
			{
				role: "model",
				filename: "gemma-4-26B-A4B-it-UD-Q4_K_M.gguf",
				url: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf",
				expectedBytes: 16_950_000_000,
			},
		],
	},

	// 16 GB tier
	{
		id: "qwen4-35b-a3b-iq2xs",
		alias: "Qwen4-35B-A3B",
		label: "Qwen4-35B-A3B (UD-IQ2_XS, 2-shard)",
		tier: "12_16gb",
		llamaArgsProfile: "qwen4_ple_cpu",
		defaultForTier: true,
		tags: ["recommended", "moe", "sharded"],
		minFreeVramMb: 13500,
		minTotalVramMb: 16000,
		minSystemRamGb: 24,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 16384,
		summary:
			"Qwen4 35B-A3B MoE UD-IQ2_XS (2 shards) with mmap + per-layer token embedding CPU offload for 16 GB GPUs.",
		artifacts: [
			{
				role: "model",
				filename: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
				url: "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
				expectedBytes: 12_954_108_000,
			},
			{
				role: "model_shard",
				filename: "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
				url: "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
				expectedBytes: 11_520_258_240,
			},
		],
	},
	{
		id: "gemma4-26b-a4b-iq4xs",
		alias: "Gemma-4-26B-A4B",
		label: "Gemma 4 26B-A4B (UD-IQ4_XS)",
		tier: "12_16gb",
		llamaArgsProfile: "standard",
		tags: ["gemma4", "moe"],
		minFreeVramMb: 14500,
		minTotalVramMb: 16000,
		minSystemRamGb: 16,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 16384,
		summary: "Gemma 4 26B-A4B MoE Unsloth Dynamic IQ4_XS for 16 GB GPUs.",
		artifacts: [
			{
				role: "model",
				filename: "gemma-4-26B-A4B-it-UD-IQ4_XS.gguf",
				url: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-IQ4_XS.gguf",
				expectedBytes: 13_600_000_000,
			},
		],
	},
	{
		id: "gemma4-26b-a4b-iq3xxs",
		alias: "Gemma-4-26B-A4B",
		label: "Gemma 4 26B-A4B (UD-IQ3_XXS)",
		tier: "12_16gb",
		llamaArgsProfile: "standard",
		tags: ["gemma4", "12gb"],
		minFreeVramMb: 12000,
		minTotalVramMb: 12000,
		minSystemRamGb: 16,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 16384,
		summary: "Gemma 4 26B-A4B MoE Unsloth Dynamic IQ3_XXS for 12-16 GB GPUs.",
		artifacts: [
			{
				role: "model",
				filename: "gemma-4-26B-A4B-it-UD-IQ3_XXS.gguf",
				url: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-IQ3_XXS.gguf",
				expectedBytes: 11_420_000_000,
			},
		],
	},

	// 8 GB tier
	{
		id: "qwen35-9b-q4km",
		alias: "Qwen3.5-9B",
		label: "Qwen3.5 9B (Q4_K_M)",
		tier: "8gb_fallback",
		llamaArgsProfile: "standard",
		defaultForTier: true,
		tags: ["recommended", "8gb"],
		minFreeVramMb: 6500,
		minTotalVramMb: 8000,
		minSystemRamGb: 12,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 8192,
		summary: "Qwen3.5 9B Q4_K_M default for 8 GB GPUs.",
		artifacts: [
			{
				role: "model",
				filename: "Qwen3.5-9B-Q4_K_M.gguf",
				url: "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/main/Qwen3.5-9B-Q4_K_M.gguf",
				expectedBytes: 5_680_000_000,
			},
		],
	},
	{
		id: "gemma4-e4b-q4km",
		alias: "Gemma-4-E4B",
		label: "Gemma 4 E4B (Q4_K_M)",
		tier: "8gb_fallback",
		llamaArgsProfile: "standard",
		tags: ["gemma4", "8gb"],
		minFreeVramMb: 5800,
		minTotalVramMb: 8000,
		minSystemRamGb: 8,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 8192,
		summary: "Gemma 4 E4B Q4_K_M for 8 GB GPUs.",
		artifacts: [
			{
				role: "model",
				filename: "gemma-4-E4B-it-Q4_K_M.gguf",
				url: "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q4_K_M.gguf",
				expectedBytes: 4_980_000_000,
			},
		],
	},
	{
		id: "qwen35-4b-q4km",
		alias: "Qwen3.5-4B",
		label: "Qwen3.5 4B (Q4_K_M)",
		tier: "8gb_fallback",
		llamaArgsProfile: "standard",
		tags: ["compact", "4gb"],
		minFreeVramMb: 3600,
		minTotalVramMb: 4000,
		minSystemRamGb: 8,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 8192,
		summary: "Compact Qwen3.5 4B Q4_K_M for 4-8 GB GPUs or shared VRAM.",
		artifacts: [
			{
				role: "model",
				filename: "Qwen3.5-4B-Q4_K_M.gguf",
				url: "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf",
				expectedBytes: 2_740_000_000,
			},
		],
	},
	{
		id: "gemma3-4b",
		alias: "Gemma-3-4B",
		label: "Gemma 3 4B (Q4_K_M)",
		tier: "8gb_fallback",
		llamaArgsProfile: "standard",
		tags: ["compact", "4gb"],
		minFreeVramMb: 3500,
		minTotalVramMb: 4000,
		minSystemRamGb: 8,
		multimodal: false,
		speculativeDflash: false,
		numCtx: 8192,
		summary: "Compact Gemma 3 4B Q4_K_M fallback for 4-8 GB GPUs or shared VRAM.",
		artifacts: [
			{
				role: "model",
				filename: "gemma-3-4b-it-Q4_K_M.gguf",
				url: "https://huggingface.co/ggml-org/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf",
				expectedBytes: 2_489_757_856,
			},
		],
	},
];

export function getManagedModelSpec(
	modelId: string,
	catalog: readonly ManagedLocalModelSpec[] = MANAGED_LOCAL_MODEL_CATALOG,
): ManagedLocalModelSpec | undefined {
	return catalog.find((entry) => entry.id === modelId);
}

export function validateCatalogUrl(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error(`invalid_catalog_url: ${rawUrl}`);
	}
	if (parsed.protocol !== "https:") {
		throw new Error(`invalid_catalog_url: only HTTPS is allowed (${parsed.protocol})`);
	}
	if (parsed.username !== "" || parsed.password !== "") {
		throw new Error("invalid_catalog_url: credentials in URL are forbidden");
	}
	const host = parsed.hostname.trim().toLowerCase();
	if (!ALLOWED_CATALOG_HOSTS.has(host)) {
		throw new Error(`disallowed_catalog_host: ${host}`);
	}
	return parsed;
}

export function validateManagedCatalogDocument(raw: unknown): ManagedCatalogDocument {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("invalid_catalog_document: expected JSON object");
	}
	const doc = raw as Record<string, unknown>;
	if (doc.schemaVersion !== MANAGED_CATALOG_SCHEMA_VERSION) {
		throw new Error(
			`invalid_catalog_schema_version: expected ${MANAGED_CATALOG_SCHEMA_VERSION}`,
		);
	}
	if (typeof doc.catalogVersion !== "string" || doc.catalogVersion.trim().length === 0) {
		throw new Error("invalid_catalog_version");
	}
	if (typeof doc.updatedAt !== "string" || doc.updatedAt.trim().length === 0) {
		throw new Error("invalid_catalog_updated_at");
	}
	if (!Array.isArray(doc.models) || doc.models.length === 0) {
		throw new Error("invalid_catalog_models: expected non-empty array");
	}

	const seenIds = new Set<string>();
	const validatedModels: ManagedLocalModelSpec[] = [];

	for (const entry of doc.models) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error("invalid_catalog_model_entry");
		}
		const m = entry as Record<string, unknown>;
		if (typeof m.id !== "string" || !CATALOG_MODEL_ID_RE.test(m.id)) {
			throw new Error(`invalid_catalog_model_id: ${String(m.id)}`);
		}
		if (seenIds.has(m.id)) {
			throw new Error(`duplicate_catalog_model_id: ${m.id}`);
		}
		seenIds.add(m.id);

		if (typeof m.alias !== "string" || !validateModelName(m.alias)) {
			throw new Error(`invalid_catalog_model_alias: ${String(m.alias)}`);
		}
		if (typeof m.label !== "string" || m.label.trim().length === 0) {
			throw new Error(`invalid_catalog_model_label: ${m.id}`);
		}
		if (typeof m.summary !== "string" || m.summary.trim().length === 0) {
			throw new Error(`invalid_catalog_model_summary: ${m.id}`);
		}
		if (typeof m.tier !== "string" || !ALLOWED_TIERS.has(m.tier as ManagedModelTier)) {
			throw new Error(`invalid_catalog_model_tier: ${String(m.tier)}`);
		}
		if (
			typeof m.llamaArgsProfile !== "string" ||
			!ALLOWED_ARGS_PROFILES.has(m.llamaArgsProfile as ManagedLlamaArgsProfile)
		) {
			throw new Error(`invalid_catalog_args_profile: ${String(m.llamaArgsProfile)}`);
		}
		for (const numField of [
			"minFreeVramMb",
			"minTotalVramMb",
			"minSystemRamGb",
			"numCtx",
		] as const) {
			const val = m[numField];
			if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
				throw new Error(`invalid_catalog_${numField}: ${m.id}`);
			}
		}
		if ((m.numCtx as number) < 512) {
			throw new Error(`invalid_catalog_numCtx: ${m.id}`);
		}
		if (typeof m.multimodal !== "boolean" || typeof m.speculativeDflash !== "boolean") {
			throw new Error(`invalid_catalog_booleans: ${m.id}`);
		}
		if (m.defaultForTier !== undefined && typeof m.defaultForTier !== "boolean") {
			throw new Error(`invalid_catalog_defaultForTier: ${m.id}`);
		}
		let tags: readonly string[] | undefined;
		if (m.tags !== undefined) {
			if (!Array.isArray(m.tags) || !m.tags.every((t) => typeof t === "string")) {
				throw new Error(`invalid_catalog_tags: ${m.id}`);
			}
			tags = [...m.tags];
		}

		if (!Array.isArray(m.artifacts) || m.artifacts.length === 0) {
			throw new Error(`invalid_catalog_artifacts: ${m.id}`);
		}

		let hasPrimaryModel = false;
		const validatedArtifacts: ManagedModelArtifact[] = [];
		for (const rawArt of m.artifacts) {
			if (!rawArt || typeof rawArt !== "object" || Array.isArray(rawArt)) {
				throw new Error(`invalid_catalog_artifact: ${m.id}`);
			}
			const art = rawArt as Record<string, unknown>;
			if (
				typeof art.role !== "string" ||
				!ALLOWED_ROLES.has(art.role as ManagedModelArtifactRole)
			) {
				throw new Error(`invalid_catalog_artifact_role: ${String(art.role)}`);
			}
			if (art.role === "model") hasPrimaryModel = true;
			const filename = assertSafeArtifactFilename(String(art.filename ?? ""));
			if (typeof art.url !== "string") {
				throw new Error(`invalid_catalog_artifact_url: ${m.id}`);
			}
			validateDownloadUrl(art.url);
			if (
				typeof art.expectedBytes !== "number" ||
				!Number.isFinite(art.expectedBytes) ||
				art.expectedBytes <= 0
			) {
				throw new Error(`invalid_catalog_artifact_expectedBytes: ${m.id}`);
			}
			if (
				art.sha256 !== undefined &&
				(typeof art.sha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(art.sha256))
			) {
				throw new Error(`invalid_catalog_artifact_sha256: ${m.id}`);
			}
			validatedArtifacts.push({
				role: art.role as ManagedModelArtifactRole,
				filename,
				url: art.url,
				expectedBytes: art.expectedBytes,
				...(typeof art.sha256 === "string" ? { sha256: art.sha256 } : {}),
			});
		}

		if (!hasPrimaryModel) {
			throw new Error(`missing_primary_model_artifact_in_catalog: ${m.id}`);
		}

		validatedModels.push({
			id: m.id,
			alias: m.alias,
			label: m.label.trim(),
			tier: m.tier as ManagedModelTier,
			llamaArgsProfile: m.llamaArgsProfile as ManagedLlamaArgsProfile,
			...(m.defaultForTier !== undefined ? { defaultForTier: m.defaultForTier } : {}),
			...(tags ? { tags } : {}),
			minFreeVramMb: m.minFreeVramMb as number,
			minTotalVramMb: m.minTotalVramMb as number,
			minSystemRamGb: m.minSystemRamGb as number,
			multimodal: m.multimodal,
			speculativeDflash: m.speculativeDflash,
			numCtx: m.numCtx as number,
			summary: m.summary.trim(),
			artifacts: validatedArtifacts,
		});
	}

	return {
		schemaVersion: 1,
		catalogVersion: doc.catalogVersion.trim(),
		updatedAt: doc.updatedAt.trim(),
		models: validatedModels,
	};
}

export function recommendTierAndModelForGpus(
	gpus: readonly LocalGpuInfo[],
	models: readonly ManagedLocalModelSpec[] = MANAGED_LOCAL_MODEL_CATALOG,
): { recommendedTier: ManagedModelTier; recommendedModelId: string | null } {
	let bestVramMb = 0;
	for (const gpu of gpus) {
		const candidate =
			gpu.memoryFreeReported !== false && Number.isFinite(gpu.memoryFreeMb)
				? gpu.memoryFreeMb
				: gpu.memoryTotalMb;
		if (Number.isFinite(candidate) && candidate > bestVramMb) {
			bestVramMb = candidate;
		}
	}

	let recommendedTier: ManagedModelTier = "8gb_fallback";
	if (bestVramMb >= 20_000) {
		recommendedTier = "24gb_plus";
	} else if (bestVramMb >= 11_000) {
		recommendedTier = "12_16gb";
	}

	const tierModels = models.filter((m) => m.tier === recommendedTier);
	const defaultModel =
		tierModels.find((m) => m.defaultForTier) ?? tierModels[0] ?? models[0] ?? null;

	return {
		recommendedTier,
		recommendedModelId: defaultModel ? defaultModel.id : null,
	};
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

	if (spec.llamaArgsProfile === "muse_dflash_vision") {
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

	if (spec.llamaArgsProfile === "qwen4_ple_cpu") {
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

	// "standard" profile (Gemma 4, Qwen3.5, Gemma 3, etc.)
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
			const cudaTag = cudaMajor >= 13 ? "13.5" : "12.8";
			return [
				`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-cuda-${cudaTag}-x64.tar.gz`,
				`${base}/cudart-llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-cuda-${cudaTag}-x64.tar.gz`,
			];
		}
		return [`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-x64.tar.gz`];
	}
	if (platform === "darwin" && arch === "arm64") {
		return [`${base}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-macos-arm64.tar.gz`];
	}
	if (platform === "win32" && arch === "x64") {
		if (hasNvidiaCuda) {
			const cudaTag = cudaMajor >= 13 ? "13.5" : "12.4";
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

function findBinaryInRuntimeTree(
	runtimeDir: string,
	binName: string,
	checkExec: (filePath: string) => boolean,
): string | null {
	const resolvedRuntime = path.resolve(runtimeDir);
	let realRuntime: string;
	try {
		realRuntime = fs.realpathSync(resolvedRuntime);
	} catch {
		realRuntime = resolvedRuntime;
	}

	const direct = path.join(resolvedRuntime, binName);
	if (checkExec(direct)) {
		return direct;
	}

	// Search up to depth 2 inside runtimeDir without following symlinks outside runtimeDir
	const searchDir = (dir: string, depthRemaining: number): string | null => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return null;
		}
		const subdirs: string[] = [];
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				try {
					const realSub = fs.realpathSync(fullPath);
					if (realSub !== realRuntime && !realSub.startsWith(`${realRuntime}${path.sep}`)) {
						continue;
					}
				} catch {
					continue;
				}
				const candidate = path.join(fullPath, binName);
				if (checkExec(candidate)) {
					return candidate;
				}
				if (depthRemaining > 1) {
					subdirs.push(fullPath);
				}
			}
		}
		for (const sub of subdirs) {
			const nested = searchDir(sub, depthRemaining - 1);
			if (nested) return nested;
		}
		return null;
	};

	return searchDir(resolvedRuntime, 2);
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
		const fromRuntime = findBinaryInRuntimeTree(opts.runtimeDir, binName, checkExec);
		if (fromRuntime) {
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
