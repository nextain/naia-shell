//! Single configuration point for model-name constants used by src-tauri.
//! Other modules must reference these names — never repeat the id strings.
//! (alpha-shell-model-defaults-1211; mirrors the TS model-defaults tables.)

// ─── Local small-model install candidates (S10) ────────────────────────────
// (size, tag, published_size, quantization, parameter_size, id, display_name)
pub(crate) const QWEN_MODEL_SPECS: &[(
    &str,
    &str,
    &str,
    &str,
    &str,
    &str,
    &str,
)] = &[
    (
        "0.8B",
        "huihui_ai/qwen3.5-abliterated:0.8B",
        "1.0 GB",
        "Q8_0",
        "0.8B",
        "qwen35-abliterated-08b",
        "Qwen 3.5 Abliterated 0.8B",
    ),
    (
        "2B",
        "huihui_ai/qwen3.5-abliterated:2B",
        "1.9 GB",
        "Q4_K_M",
        "2B",
        "qwen35-abliterated-2b",
        "Qwen 3.5 Abliterated 2B",
    ),
    (
        "4B",
        "huihui_ai/qwen3.5-abliterated:4B",
        "3.3 GB",
        "Q4_K_M",
        "4B",
        "qwen35-abliterated-4b",
        "Qwen 3.5 Abliterated 4B",
    ),
    (
        "9b",
        "huihui_ai/qwen3.5-abliterated:9b",
        "6.6 GB",
        "Q4_K_M",
        "9B",
        "qwen35-abliterated-9b",
        "Qwen 3.5 Abliterated 9B",
    ),
];

pub(crate) const QWEN_DEFAULT_MODEL_TAG: &str = "huihui_ai/qwen3.5-abliterated:4B";

// ─── STT whisper model ids (review finding #1) ────────────────────────────
// Moved verbatim from stt_models.rs. Values unchanged.
pub(crate) const STT_WHISPER_TINY: &str = "whisper-tiny";
pub(crate) const STT_WHISPER_BASE: &str = "whisper-base";
pub(crate) const STT_WHISPER_SMALL: &str = "whisper-small";
pub(crate) const STT_WHISPER_MEDIUM: &str = "whisper-medium";
pub(crate) const STT_WHISPER_LARGE_V3: &str = "whisper-large-v3";

// ─── opencode naia provider fallback + limits (S11) ─────────────────────────
pub(crate) const OPENCODE_NAIA_FALLBACK_MODEL: &str = "deepseek-v4-flash";

#[derive(Clone, Copy)]
pub(crate) struct OpenCodeNaiaModelLimit {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    pub(crate) context: u64,
    pub(crate) output: u64,
}

// The gateway catalog currently exposes capabilities and status, not token
// limits. DeepSeek publishes its limit; the other Naia aliases use conservative
// per-model defaults until the catalog gains authoritative limit fields.
pub(crate) const OPENCODE_NAIA_MODEL_LIMITS: &[OpenCodeNaiaModelLimit] = &[
    OpenCodeNaiaModelLimit {
        id: "deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        context: 1_048_576,
        output: 32_768,
    },
    OpenCodeNaiaModelLimit {
        id: "solar-pro4",
        name: "Solar Pro 4",
        context: 131_072,
        output: 8_192,
    },
    OpenCodeNaiaModelLimit {
        id: "solar-mini",
        name: "Solar Mini",
        context: 131_072,
        output: 8_192,
    },
    OpenCodeNaiaModelLimit {
        id: "gpt-5.6-luna",
        name: "Naia Luna",
        context: 131_072,
        output: 8_192,
    },
];
