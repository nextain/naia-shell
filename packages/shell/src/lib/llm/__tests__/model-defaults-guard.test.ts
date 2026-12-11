/**
 * Guard: model-name literals live in exactly one place per runtime.
 *
 * Scanned: packages/shell/src, packages/shell/web-worker,
 * packages/naia-bridge/src, packages/shell/src-tauri/src, scripts.
 * Model-name judgement: quoted literals matching provider-family prefixes
 * (gpt- / claude- / deepseek- / solar- / motif- / grok- / gemini- / haiku /
 * hcx- / qwen / voxcpm / whisper / omni / azure-realtime).
 *
 * Blessed locations (literals allowed):
 * - packages/shell/src/lib/llm/model-defaults.ts (TS single source of truth,
 *   including WebLLM in-browser chat ids and voice live/TTS defaults)
 * - packages/shell/src-tauri/src/model_defaults.rs (Rust single module,
 *   including STT whisper ids)
 * - packages/naia-bridge/src/model-defaults.ts (bridge single config)
 * - packages/shell/src/components/ChatArea.tsx lines 3850/3870 only (owned by
 *   alpha-shell-chat-fallback-1211; remove after merge)
 *
 * Narrow file-scoped exemptions (with reason inline): ChatArea voice-domain
 * lines owned by the parallel worker (follow-up after merge), the UC1 harness
 * fixture model, and a Rust checkpoint dir path. Rust #[cfg(test)] modules
 * and #[test] fns are tests (inventory 다 classification). Test files,
 * __tests__, i18n locales, docs, comments, and dynamic template literals are
 * excluded too.
 *
 * Literals that match the family regex but provably are NOT model names
 * (Tauri IPC names, testids, CSS classes, i18n keys, capability tokens,
 * provider ids, log tags, service/file names, error codes, UC ids,
 * SCREAMING_SNAKE env names, relative imports, URLs, paths) are listed
 * in NON_MODEL below with their category.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as modelDefaults from "../model-defaults";

const HERE = dirname(fileURLToPath(import.meta.url));

function findRepoRoot(start: string): string {
	let dir = start;
	for (let i = 0; i < 12; i++) {
		try {
			readFileSync(join(dir, "pnpm-workspace.yaml"));
			return dir;
		} catch {
			dir = dirname(dir);
		}
	}
	throw new Error("repo root (pnpm-workspace.yaml) not found");
}

const ROOT = findRepoRoot(HERE);

const SCAN_DIRS = [
	"packages/shell/src",
	"packages/shell/web-worker",
	"packages/naia-bridge/src",
	"packages/shell/src-tauri/src",
	"scripts",
];

const CODE_EXTENSIONS = new Set([
	".ts",
	".tsx",
	".mts",
	".cts",
	".rs",
	".mjs",
	".cjs",
	".js",
]);

/** Whole files allowed to hold model-name literals. */
const CENTRAL_FILES = new Set([
	"packages/shell/src/lib/llm/model-defaults.ts",
	"packages/shell/src-tauri/src/model_defaults.rs",
	"packages/naia-bridge/src/model-defaults.ts",
]);

/**
 * ChatArea fallback lines owned by parallel worker
 * alpha-shell-chat-fallback-1211 — remove after merge.
 * Only these two lines (literal + line key) are exempt.
 */
const CHAT_AREA_FALLBACK_LINES = new Set([3850, 3870]);
const CHAT_AREA_PATH = "packages/shell/src/components/ChatArea.tsx";
const CHAT_AREA_FALLBACK_LITERAL = "gemini-2.5-flash";
/**
 * ChatArea voice-domain lines owned by parallel worker
 * alpha-shell-chat-fallback-1211 — remove after merge (review finding #2:
 * file-scoped exemptions were too wide, so these are keyed by line+literal;
 * a new literal on any other ChatArea line still fails the guard).
 */
const CHAT_AREA_VOICE_EXEMPT = new Map<number, string>([
	[492, "azure-realtime"],
	[5485, "azure-realtime"],
	[6508, "azure-realtime"],
	[6495, "naia-0.9-omni-24g"],
	[3940, "huihui_ai/qwen3.5-abliterated:"],
]);

/**
 * Quoted literals matching the family regex but provably NOT model names.
 * Compared case-insensitively.
 */
const NON_MODEL_GLOBAL = new Set(
	[
		// provider / engine ids (not model ids)
		"naia-omni",
		"vllm-omni",
		"gemini-live",
		"openai-realtime",
		"azure-voice-live",
		"claude-code-cli",
		"claude-code",
		"llama.cpp",
		// capability / engine tokens + substring-match operands (not literals)
		"omni",
		"whisper",
		"qwen",
		// Tauri IPC commands + events
		"start_voxcpm2",
		"stop_voxcpm2",
		"voxcpm2_status",
		"voxcpm2_installation_status",
		"install_voxcpm2_runtime",
		"voxcpm2_runtime_status",
		"voxcpm2_install_progress",
		"voxcpm2_installation_verification_failed",
		"voxcpm2_naia_member_login_required",
		"voxcpm2_entitlement_rejected",
		// data-testids / CSS classes
		"voxcpm2-install-progress",
		"voxcpm2-install-progress-label",
		"voxcpm2-install-error",
		"webgpu-voxcpm2-section",
		"webgpu-voxcpm2-toggle",
		"webgpu-voxcpm2-vram-guard",
		"webgpu-voxcpm2-unsupported",
		"webgpu-voxcpm2-preload",
		"webgpu-voxcpm2-clear-cache",
		"webgpu-voxcpm2-progress",
		"webgpu-voxcpm2-error",
		"grok-readiness",
		"grok-readiness-status",
		"grok-readiness-check",
		"claude-readiness",
		"claude-readiness-status",
		"claude-readiness-check",
		"stt-omni-optional-hint",
		"omni-voice-select",
		// i18n keys
		"settings.sttOmniOptionalHint",
		"settings.sttWhisper",
		"settings.sttDescWhisperTiny",
		"settings.sttDescWhisperBase",
		"settings.sttDescWhisperSmall",
		"settings.sttDescWhisperMedium",
		"settings.sttDescWhisperLarge",
		"chat.omniVoiceOnly",
		// route / service / file names
		"local_voxcpm2",
		"local_voxcpm2_healthy",
		"local_voxcpm2_unhealthy",
		"local_voxcpm2_timeout",
		"local_voxcpm2_error",
		"local_voxcpm2_speech_failed",
		"direct-voxcpm2",
		"voxcpm2-tensorrt",
		"voxcpm2_trt",
		"voxcpm2-runtime",
		"voxcpm2-model-receipt.json",
		"voxcpm2-activation-contract.json",
		"voxcpm2-runtime-ready.json",
		"voxcpm2-install.log",
		"prepare-voxcpm2-model.sh",
		"prepare-voxcpm2-model.ps1",
		"voxcpm2_tensorrt.activation",
		"nextain/voxcpm2-tensorrt",
		"naia-webgpu-voxcpm2",
		"naia-webgpu-voxcpm2-config",
		"naia-omni-windows-manager",
		"bin/naia-claude-permission.mjs",
		"dist/claude-permission-helper.js",
		"naia-claude-permission.mjs",
		"/v1/internal/claude-permission/request",
		"/v1/internal/claude-permission/status",
		"/fake-home/.naia/voxcpm2-runtime",
		// log / prose tags
		"naia-omni ref audio resolved",
		"session has no sendContextUpdate — bridge is a no-op (likely vllm-omni or naia-omni; mid-session inject not supported)",
		// UC / audit ids
		"UC-GROK-SUBSCRIPTION",
		// voice-runtime service / profile / status names (Tauri core)
		"voxcpm2_tensorrt",
		"voxcpm2-model",
		"voxcpm2_naia_membership_required",
		"voxcpm2_entitlement_unavailable",
		"voxcpm2_activation_bootstrap_invalid",
		"voxcpm2_activation_error_invalid",
		"voxcpm2_profile_expectation_required",
		"voxcpm2_profile_manifest_not_ready",
		"voxcpm2_child_status_unavailable",
		"models--openbmb--VoxCPM2",
		"openbmb/VoxCPM2",
		"naia-omni-cascade",
	].map((s) => s.toLowerCase()),
);

/** Case-sensitive display names (must not mask the lowercase model ids). */
const NON_MODEL_CASE_SENSITIVE = new Set(["VoxCPM2"]);

/**
 * File-scoped exemptions: `relative/path::literal`. For ambiguous literals
 * (a real model id used as a process/service name, or a voice-domain
 * default outside this task's S-scope) with the reason inline.
 */
const NON_MODEL_FILE_SCOPED = new Set([
	// process component / pid-file service names, not model defaults
	"packages/shell/src-tauri/src/platform/linux.rs::voxcpm2",
	"packages/shell/src-tauri/src/platform/macos.rs::voxcpm2",
	"packages/shell/src-tauri/src/platform/windows.rs::voxcpm2",
	"packages/shell/src-tauri/src/lib.rs::voxcpm2",
	"packages/shell/src-tauri/src/voice_cache.rs::voxcpm2",
	// UC1 trace harness fixture (ollama model input, not a product default)
	"scripts/builds/uc1-trace-harness.mjs::gemma4",
	// Rust checkpoint dir path, not a model id
	"packages/shell/src-tauri/src/voice_cache.rs::checkpoints/voxcpm2_trt",
]);

// Note: `llama`/`gemma` use \b so the `ollama` provider id (which contains
// `llama`) is not flagged; only real llama/gemma model ids match.
const FAMILY_RE =
	/(gpt-|claude-|deepseek-|solar-|motif-|grok-|gemini-|qwen|voxcpm|whisper|hcx-|azure-realtime|\bhaiku\b|\bgemma|\bllama|omni)/i;

/** Strip // and block comments while respecting string literals. */
function stripComments(source: string): string {
	let out = "";
	let i = 0;
	let quote: string | null = null;
	while (i < source.length) {
		const ch = source[i];
		if (quote) {
			out += ch;
			if (ch === "\\") {
				out += source[i + 1] ?? "";
				i += 2;
				continue;
			}
			if (ch === quote) quote = null;
			i++;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			quote = ch;
			out += ch;
			i++;
			continue;
		}
		if (ch === "/" && source[i + 1] === "/") {
			const end = source.indexOf("\n", i);
			i = end === -1 ? source.length : end;
			continue;
		}
		if (ch === "/" && source[i + 1] === "*") {
			const end = source.indexOf("*/", i + 2);
			const stop = end === -1 ? source.length : end + 2;
			// Preserve newlines so reported line numbers match the source.
			for (let k = i; k < stop; k++) if (source[k] === "\n") out += "\n";
			i = stop;
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

/**
 * Strip Rust test code: `#[cfg(test)] mod x { ... }` blocks and
 * `#[test] fn f(...) { ... }` bodies (brace-balanced). Inventory 다.
 */
function stripRustTests(source: string): string {
	let out = source;
	// #[cfg(test)] mod name { balanced }
	out = stripBalancedAfter(out, /#\[cfg\(test\)\]\s*mod\s+[A-Za-z0-9_]+\s*\{/g);
	// #[test] ... fn name(...) { balanced }
	out = stripBalancedAfter(
		out,
		/#\[test\][\s\S]{0,400}?\bfn\s+[A-Za-z0-9_]+\s*\([^)]*\)[^{]*\{/g,
	);
	return out;
}

function stripBalancedAfter(source: string, pattern: RegExp): string {
	let out = "";
	let last = 0;
	pattern.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = pattern.exec(source)) !== null) {
		const openBrace = m[0].length - 1;
		let depth = 0;
		let i = m.index + openBrace;
		for (; i < source.length; i++) {
			if (source[i] === "{") depth++;
			else if (source[i] === "}") {
				depth--;
				if (depth === 0) break;
			}
		}
		out += source.slice(last, m.index) + " ";
		last = i + 1;
		pattern.lastIndex = last;
	}
	return out + source.slice(last);
}

const QUOTED_RE = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;

function collectFiles(dir: string, acc: string[]): void {
	for (const entry of readdirSync(dir)) {
		if (entry === "node_modules" || entry === "dist") continue;
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			collectFiles(full, acc);
			continue;
		}
		const dot = entry.lastIndexOf(".");
		const ext = dot === -1 ? "" : entry.slice(dot);
		if (CODE_EXTENSIONS.has(ext)) acc.push(full);
	}
}

function isExcludedPath(rel: string): boolean {
	if (rel.includes("__tests__")) return true;
	if (rel.includes("/test/")) return true;
	if (rel.includes("/locales/")) return true;
	if (/(^|\.)test\.(m?[jt]s|[jt]sx?)$/.test(rel)) return true;
	if (/\.spec\.(m?[jt]s|[jt]sx?)$/.test(rel)) return true;
	return false;
}

/** Structural non-models: model ids never look like these. */
function isStructuralNonModel(literal: string): boolean {
	if (/\s/.test(literal)) return true; // prose / labels / sentences
	if (literal.includes("${")) return true; // dynamic template
	if (literal.startsWith(".")) return true; // relative import
	if (literal.includes("://")) return true; // URL
	if (literal.includes("\\")) return true; // Windows path / escapes
	if (/^[A-Z0-9_]+$/.test(literal)) return true; // SCREAMING_SNAKE env/error names
	if (/\.(json|log|py|sh|ps1|mjs|cjs|js|bin|tmp|onnx)(\.\w+)?$/i.test(literal))
		return true; // file names, not model ids
	return false;
}

interface Violation {
	file: string;
	line: number;
	literal: string;
}

function scanForModelLiterals(): Violation[] {
	const violations: Violation[] = [];
	for (const dir of SCAN_DIRS) {
		const files: string[] = [];
		collectFiles(join(ROOT, dir), files);
		for (const full of files) {
			const rel = relative(ROOT, full).replace(/\\/g, "/");
			if (CENTRAL_FILES.has(rel) || isExcludedPath(rel)) continue;
			let text = stripComments(readFileSync(full, "utf8"));
			if (full.endsWith(".rs")) text = stripRustTests(text);
			const lines = text.split("\n");
			for (let n = 0; n < lines.length; n++) {
				QUOTED_RE.lastIndex = 0;
				let m: RegExpExecArray | null;
				while ((m = QUOTED_RE.exec(lines[n])) !== null) {
					const literal = m[1] ?? m[2] ?? m[3] ?? "";
					if (!literal || isStructuralNonModel(literal)) continue;
					if (!FAMILY_RE.test(literal)) continue;
					if (
						rel === CHAT_AREA_PATH &&
						literal === CHAT_AREA_FALLBACK_LITERAL &&
						CHAT_AREA_FALLBACK_LINES.has(n + 1)
					)
						continue;
					if (
						rel === CHAT_AREA_PATH &&
						CHAT_AREA_VOICE_EXEMPT.get(n + 1) === literal
					)
						continue;
					if (NON_MODEL_GLOBAL.has(literal.toLowerCase())) continue;
					if (NON_MODEL_CASE_SENSITIVE.has(literal)) continue;
					if (NON_MODEL_FILE_SCOPED.has(`${rel}::${literal}`)) continue;
					violations.push({ file: rel, line: n + 1, literal });
				}
			}
		}
	}
	return violations;
}

describe("model-defaults guard", () => {
	it("exposes the single-source-of-truth tables", () => {
		expect(modelDefaults.NEXTAIN_DEFAULT_MODEL).toBe("gpt-6-luna");
		expect(modelDefaults.CLAUDE_CODE_DEFAULT_MODEL).toBe(
			"claude-sonnet-5",
		);
		expect(modelDefaults.CODEX_DEFAULT_MODEL).toBe("gpt-5.6-sol");
		expect(modelDefaults.GROK_DEFAULT_MODEL).toBe("grok-4.6");
		expect(modelDefaults.RETIRED_NEXTAIN_MODEL_IDS.has("gpt-5.6-sol")).toBe(
			true,
		);
		expect(modelDefaults.OPENCODE_NAIA_FALLBACK_MODEL).toBe(
			"deepseek-v4-flash",
		);
		expect(modelDefaults.RETIRED_LIVE_MODELS.has("gpt-4o-realtime")).toBe(
			true,
		);
		expect(modelDefaults.MIRROR_TRANSLATE_GEMINI_MODEL).toBe(
			"gemini-3.5-flash-lite",
		);
		expect(modelDefaults.MIRROR_TRANSLATE_DEFAULT_MODEL).toBe("haiku");
		// Finding #1: WebLLM in-browser chat ids live in the central file.
		expect(modelDefaults.WEB_LLM_MODEL_ID).toBe("Qwen3.5-4B-q4f16_1-MLC");
		expect(modelDefaults.WEB_LLM_FALLBACK_F32).toBe("Qwen3.5-4B-q4f32_1-MLC");
		expect(modelDefaults.WEB_LLM_GEMMA_MODEL_ID).toBe(
			"gemma3-1b-it-q4f16_1-MLC",
		);
		// Finding #1: voice live/TTS defaults live in the central file.
		expect(modelDefaults.AZURE_REALTIME_VOICE_MODEL_ID).toBe("azure-realtime");
		expect(modelDefaults.NAIA_OMNI_VOICE_MODEL_ID).toBe("naia-0.9-omni-24g");
		expect(modelDefaults.VOXCPM2_TTS_MODEL_ID).toBe("voxcpm2");
	});

	it("holds every model-name literal in the central files", () => {
		const violations = scanForModelLiterals();
		const detail = violations
			.map((v) => `${v.file}:${v.line} ${JSON.stringify(v.literal)}`)
			.join("\n");
		expect(
			violations,
			`model-name literals outside the central files:\n${detail}`,
		).toEqual([]);
	});
});
