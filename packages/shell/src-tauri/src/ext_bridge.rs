//! Desktop Tauri native `naia-ext-bridge:v1` (v1.2) backend.
//!
//! Security invariants:
//! - Zero arbitrary OS path acceptance from webview JS for `openFile` / `saveCopy`.
//! - Both pickers run strictly via `tauri_plugin_dialog::DialogExt` inside
//!   `tauri::async_runtime::spawn_blocking`.
//! - `saveCopy` uses `two_phase`: `prepare` opens the OS save dialog and stages
//!   bytes in a bounded in-memory CSPRNG session map (0 bytes written to disk);
//!   `commit` atomically removes the one-shot session and writes via
//!   `NamedTempFile` + `write_all` + `sync_all` + `persist`; `abort` removes
//!   the session with 0 bytes written.
//! - `draftSync` stores snapshots strictly under
//!   `<app_data_dir>/ext-drafts/<accountScopeHash>/<appId>/<sha256(docKey)>.json`
//!   pointing to generation-stamped `<sha256(docKey)>-<rand32hex>.bin` blobs,
//!   never inside `work/docs/`, with zero Unicode normalization.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, FilePath};
use tempfile::NamedTempFile;

pub const EXT_BRIDGE_MAX_BYTES: usize = 26_214_400; // 25 MiB
pub const EXT_BRIDGE_DEFAULT_MAX_SNAPSHOTS: usize = 5;
pub const EXT_BRIDGE_DEFAULT_TTL_DAYS: u64 = 7;
pub const EXT_BRIDGE_DEFAULT_APP_QUOTA_BYTES: usize = 128 * 1024 * 1024; // 128 MiB
pub const MAX_SAFE_JS_INT: u64 = 9_007_199_254_740_991; // Number.MAX_SAFE_INTEGER

const EXT_DRAFTS_DIR_NAME: &str = "ext-drafts";
const SAVE_SESSION_TTL: Duration = Duration::from_secs(5 * 60);
const MAX_PENDING_SAVE_SESSIONS: usize = 16;

const ZIP_MAGIC: [u8; 4] = [0x50, 0x4b, 0x03, 0x04];
const OLE2_MAGIC: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

// ---------------------------------------------------------------------------
// Typed JSON Envelopes (Lossless Canonical Error Codes)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeOpenFileResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeOpenFileResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            file_name: None,
            bytes_base64: None,
            source: None,
            source_path: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgePrepareSaveResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgePrepareSaveResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            session_id: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeCommitSaveResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc_revision: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeCommitSaveResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            confirmed: None,
            saved_path: None,
            doc_revision: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeAbortSaveResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aborted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TempRecoveryMetadata {
    pub doc_key: String,
    pub file_name: String,
    pub format: String,
    pub source: String,
    pub source_path: Option<String>,
    pub base_sha256: String,
    pub snapshot_sha256: String,
    pub doc_revision: u64,
    pub saved_at_ms: u64,
    pub active_page: u64,
    pub byte_length: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeDraftProbeResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_bytes_per_snapshot: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_snapshots: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_days: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeDraftProbeResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            available: None,
            max_bytes_per_snapshot: None,
            max_snapshots: None,
            ttl_days: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeDraftGetResponse {
    pub ok: bool,
    pub record: Option<TempRecoveryMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeDraftGetResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            record: None,
            bytes_base64: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeDraftListResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub records: Option<Vec<TempRecoveryMetadata>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeDraftListResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            records: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeDraftPutResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeDraftPutResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            saved_at_ms: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeDraftDiscardResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discarded: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeDraftDiscardResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            discarded: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtBridgeDraftPurgeResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExtBridgeDraftPurgeResponse {
    fn err(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            removed: None,
            error_code: Some(code.to_string()),
            error: Some(msg.into()),
        }
    }
}

// ---------------------------------------------------------------------------
// Strict Validators (ZERO Unicode Normalization)
// ---------------------------------------------------------------------------

fn is_lower_hex(s: &str, expected_len: usize) -> bool {
    s.len() == expected_len
        && s.bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_lower_uuid(s: &str) -> bool {
    if s.len() != 36 {
        return false;
    }
    let bytes = s.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

pub fn validate_account_scope_hash(s: &str) -> bool {
    s == "local-anon" || is_lower_hex(s, 64)
}

pub fn validate_app_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s != "."
        && !s.starts_with('.')
        && !s.ends_with('.')
        && !s.contains("..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

pub fn validate_doc_key(s: &str) -> bool {
    if let Some(rest) = s.strip_prefix("host:") {
        let mut parts = rest.split(':');
        let (Some(a), Some(b), None) = (parts.next(), parts.next(), parts.next()) else {
            return false;
        };
        return is_lower_hex(a, 64) && is_lower_hex(b, 64);
    }
    if let Some(rest) = s.strip_prefix("local:") {
        let mut parts = rest.split(':');
        let (Some(a), Some(b), None) = (parts.next(), parts.next(), parts.next()) else {
            return false;
        };
        return is_lower_hex(a, 64) && is_lower_uuid(b);
    }
    if let Some(rest) = s.strip_prefix("new:") {
        return is_lower_uuid(rest);
    }
    false
}

pub fn validate_key_prefix(s: &str) -> bool {
    if s == "local:" || s == "new:" {
        return true;
    }
    if let Some(rest) = s.strip_prefix("host:").and_then(|v| v.strip_suffix(':')) {
        return is_lower_hex(rest, 64);
    }
    if let Some(rest) = s.strip_prefix("local:").and_then(|v| v.strip_suffix(':')) {
        return is_lower_hex(rest, 64);
    }
    false
}

pub fn validate_raw_source_path(s: &str) -> bool {
    if s.is_empty() || s.encode_utf16().count() > 512 {
        return false;
    }
    if s.starts_with('/') || s.contains('\\') {
        return false;
    }
    if s.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return false;
    }
    if s.split('/').any(|seg| seg == "..") {
        return false;
    }
    true
}

pub fn validate_save_file_name(s: &str) -> bool {
    if s.is_empty() || s.len() > 255 || s == "." || s == ".." {
        return false;
    }
    if s.contains('/') || s.contains('\\') || s.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return false;
    }
    let path = Path::new(s);
    let has_stem = path
        .file_stem()
        .and_then(|st| st.to_str())
        .is_some_and(|st| !st.is_empty());
    let valid_ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("docx") || ext.eq_ignore_ascii_case("hwpx"));
    has_stem && valid_ext
}

pub fn validate_doc_revision(revision: u64) -> bool {
    revision <= MAX_SAFE_JS_INT
}

pub fn is_zip_magic(bytes: &[u8]) -> bool {
    bytes.len() >= ZIP_MAGIC.len() && bytes[..ZIP_MAGIC.len()] == ZIP_MAGIC
}

pub fn is_ole2_magic(bytes: &[u8]) -> bool {
    bytes.len() >= OLE2_MAGIC.len() && bytes[..OLE2_MAGIC.len()] == OLE2_MAGIC
}

fn has_valid_magic_for_extension(bytes: &[u8], ext: &str) -> bool {
    match ext {
        "docx" | "hwpx" => is_zip_magic(bytes),
        "hwp" => is_ole2_magic(bytes),
        _ => false,
    }
}

fn random_hex_32() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|e| format!("CSPRNG failed: {e}"))?;
    let mut out = String::with_capacity(32);
    for byte in random {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    Ok(out)
}

fn is_valid_blob_file_name(name: &str, expected_leaf: Option<&str>) -> bool {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.bytes().any(|b| b <= 0x1f || b == 0x7f)
    {
        return false;
    }
    let Some(stem) = name.strip_suffix(".bin") else {
        return false;
    };
    if let Some((leaf_part, gen_part)) = stem.split_once('-') {
        if !is_lower_hex(leaf_part, 64) {
            return false;
        }
        if let Some(expected) = expected_leaf {
            if leaf_part != expected {
                return false;
            }
        }
        let gen_len = gen_part.len();
        (16..=32).contains(&gen_len)
            && gen_part
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    } else {
        if !is_lower_hex(stem, 64) {
            return false;
        }
        if let Some(expected) = expected_leaf {
            if stem != expected {
                return false;
            }
        }
        true
    }
}

fn is_regular_non_symlink_file(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| !meta.file_type().is_symlink() && meta.is_file())
        .unwrap_or(false)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(unix)]
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    let dir_file = File::open(dir)?;
    dir_file.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
fn sync_dir(_dir: &Path) -> std::io::Result<()> {
    Ok(())
}

fn atomic_rename_file(dest: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = dest.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "Destination has no parent")
    })?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(dest).map_err(|e| e.error)?;
    Ok(())
}

fn atomic_write_file(dest: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = dest.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "Destination has no parent")
    })?;
    atomic_rename_file(dest, bytes)?;
    sync_dir(parent)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Workspace-Relative Raw UTF-8 Source Path Extraction (Zero Normalization)
// ---------------------------------------------------------------------------

fn compute_workspace_source(path: &Path, workspace_root: Option<&Path>) -> (String, Option<String>) {
    let Some(root) = workspace_root else {
        return ("local-file".to_string(), None);
    };
    let (Ok(canonical_root), Ok(canonical_file)) = (dunce::canonicalize(root), dunce::canonicalize(path))
    else {
        return ("local-file".to_string(), None);
    };
    let Ok(rel) = canonical_file.strip_prefix(&canonical_root) else {
        return ("local-file".to_string(), None);
    };
    let mut parts = Vec::new();
    for component in rel.components() {
        match component {
            Component::Normal(os) => {
                let Some(seg) = os.to_str() else {
                    return ("local-file".to_string(), None);
                };
                parts.push(seg);
            }
            _ => return ("local-file".to_string(), None),
        }
    }
    if parts.is_empty() {
        return ("local-file".to_string(), None);
    }
    // Join raw UTF-8 components with '/' without ANY NFC/NFD normalization.
    let joined = parts.join("/");
    if validate_raw_source_path(&joined) {
        ("host-file".to_string(), Some(joined))
    } else {
        ("local-file".to_string(), None)
    }
}

// ---------------------------------------------------------------------------
// 1. OS-Dialog-Only `openFile`
// ---------------------------------------------------------------------------

fn parse_accept_extensions(accept: Option<&[String]>) -> Result<Vec<&'static str>, String> {
    let Some(list) = accept else {
        return Ok(vec!["docx", "hwpx", "hwp"]);
    };
    if list.is_empty() {
        return Ok(vec!["docx", "hwpx", "hwp"]);
    }
    let mut out = Vec::new();
    for item in list {
        let lower = item.to_ascii_lowercase();
        let mapped = match lower.as_str() {
            ".docx" => Some("docx"),
            ".hwpx" => Some("hwpx"),
            ".hwp" => Some("hwp"),
            _ => None,
        };
        if let Some(ext) = mapped {
            if !out.contains(&ext) {
                out.push(ext);
            }
        }
    }
    if out.is_empty() {
        return Err("Unsupported accept filter list".to_string());
    }
    Ok(out)
}

pub(crate) fn read_selected_document_file(
    path: &Path,
    allowed_exts: &[&str],
    workspace_root: Option<&Path>,
) -> ExtBridgeOpenFileResponse {
    let ext = match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
    {
        Some(ext)
            if matches!(ext.as_str(), "docx" | "hwpx" | "hwp")
                && allowed_exts
                    .iter()
                    .any(|allowed| allowed.eq_ignore_ascii_case(&ext)) =>
        {
            ext
        }
        _ => {
            return ExtBridgeOpenFileResponse::err(
                "INVALID_FORMAT",
                "Selected file extension is not permitted",
            );
        }
    };

    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) => {
            return ExtBridgeOpenFileResponse::err(
                "IO_ERROR",
                format!("Failed to open selected file: {e}"),
            );
        }
    };

    let mut bytes = Vec::new();
    if let Err(e) = file
        .take((EXT_BRIDGE_MAX_BYTES as u64) + 1)
        .read_to_end(&mut bytes)
    {
        return ExtBridgeOpenFileResponse::err(
            "IO_ERROR",
            format!("Failed to read selected file: {e}"),
        );
    }

    if bytes.is_empty() {
        return ExtBridgeOpenFileResponse::err("IO_ERROR", "Selected file is empty");
    }
    if bytes.len() > EXT_BRIDGE_MAX_BYTES {
        return ExtBridgeOpenFileResponse::err(
            "FILE_TOO_LARGE",
            format!("Selected file exceeds {EXT_BRIDGE_MAX_BYTES} bytes"),
        );
    }

    if !has_valid_magic_for_extension(&bytes, &ext) {
        return ExtBridgeOpenFileResponse::err(
            "INVALID_FORMAT",
            "Selected file content signature does not match its extension",
        );
    }

    let (source, source_path) = compute_workspace_source(path, workspace_root);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document")
        .to_string();
    let bytes_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);

    ExtBridgeOpenFileResponse {
        ok: true,
        file_name: Some(file_name),
        bytes_base64: Some(bytes_base64),
        source: Some(source),
        source_path,
        error_code: None,
        error: None,
    }
}

#[tauri::command]
pub async fn ext_bridge_open_file(
    app: tauri::AppHandle,
    accept: Option<Vec<String>>,
) -> ExtBridgeOpenFileResponse {
    let allowed_exts = match parse_accept_extensions(accept.as_deref()) {
        Ok(exts) => exts,
        Err(msg) => return ExtBridgeOpenFileResponse::err("INVALID_FORMAT", msg),
    };

    let dialog_exts = allowed_exts.clone();
    let picked = match tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Documents", &dialog_exts)
            .blocking_pick_file()
    })
    .await
    {
        Ok(res) => res,
        Err(e) => {
            return ExtBridgeOpenFileResponse::err(
                "IO_ERROR",
                format!("File picker task failed: {e}"),
            );
        }
    };

    let path = match picked {
        None => {
            return ExtBridgeOpenFileResponse::err("CANCELLED", "User cancelled file picker");
        }
        Some(FilePath::Path(p)) => p,
        Some(_) => {
            return ExtBridgeOpenFileResponse::err(
                "IO_ERROR",
                "Unsupported non-filesystem picker result",
            );
        }
    };

    let workspace_root = crate::workspace::canonical_workspace_root().ok();
    let response = read_selected_document_file(&path, &allowed_exts, workspace_root.as_deref());
    if response.ok {
        if let Some(path_str) = path.to_str() {
            let _ = crate::workspace::grant_open_file(path_str);
        }
    }
    response
}

// ---------------------------------------------------------------------------
// 2. OS-Dialog-Only `two_phase` `saveCopy`
// ---------------------------------------------------------------------------

struct PendingSaveSession {
    dest_path: PathBuf,
    bytes: Vec<u8>,
    doc_revision: Option<u64>,
    created_at: Instant,
}

static PENDING_SAVE_SESSIONS: OnceLock<Mutex<HashMap<String, PendingSaveSession>>> =
    OnceLock::new();

fn pending_save_sessions() -> &'static Mutex<HashMap<String, PendingSaveSession>> {
    PENDING_SAVE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn generate_session_id() -> Result<String, String> {
    random_hex_32()
}

fn stage_pending_save_session_at(
    dest_path: PathBuf,
    bytes: Vec<u8>,
    doc_revision: Option<u64>,
    created_at: Instant,
) -> Result<String, String> {
    let session_id = generate_session_id()?;
    let mut map = pending_save_sessions()
        .lock()
        .map_err(|_| "Save session lock poisoned".to_string())?;

    // Prune expired sessions first.
    map.retain(|_, session| session.created_at.elapsed() <= SAVE_SESSION_TTL);

    // Enforce bounded capacity with oldest-first eviction.
    while map.len() >= MAX_PENDING_SAVE_SESSIONS {
        let oldest_key = map
            .iter()
            .min_by_key(|(_, session)| session.created_at)
            .map(|(k, _)| k.clone());
        match oldest_key {
            Some(k) => {
                map.remove(&k);
            }
            None => break,
        }
    }

    map.insert(
        session_id.clone(),
        PendingSaveSession {
            dest_path,
            bytes,
            doc_revision,
            created_at,
        },
    );
    Ok(session_id)
}

#[cfg(test)]
pub(crate) fn stage_pending_save_for_test(
    dest_path: PathBuf,
    bytes: Vec<u8>,
    doc_revision: Option<u64>,
    created_at: Instant,
) -> Result<String, String> {
    stage_pending_save_session_at(dest_path, bytes, doc_revision, created_at)
}

pub(crate) fn commit_save_session(session_id: &str) -> ExtBridgeCommitSaveResponse {
    let session = {
        let Ok(mut map) = pending_save_sessions().lock() else {
            return ExtBridgeCommitSaveResponse::err("IO_ERROR", "Save session lock poisoned");
        };
        map.remove(session_id)
    };

    let Some(session) = session else {
        return ExtBridgeCommitSaveResponse::err(
            "CANCELLED",
            "Save session not found or expired",
        );
    };

    if session.created_at.elapsed() > SAVE_SESSION_TTL {
        return ExtBridgeCommitSaveResponse::err(
            "CANCELLED",
            "Save session not found or expired",
        );
    }

    if let Err(e) = atomic_write_file(&session.dest_path, &session.bytes) {
        return ExtBridgeCommitSaveResponse::err(
            "IO_ERROR",
            format!("Failed to write saved file atomically: {e}"),
        );
    }

    ExtBridgeCommitSaveResponse {
        ok: true,
        confirmed: Some(true),
        saved_path: Some(session.dest_path.to_string_lossy().into_owned()),
        doc_revision: session.doc_revision,
        error_code: None,
        error: None,
    }
}

pub(crate) fn abort_save_session(session_id: &str) -> ExtBridgeAbortSaveResponse {
    let removed = pending_save_sessions()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(session_id))
        .is_some();
    ExtBridgeAbortSaveResponse {
        ok: true,
        aborted: Some(removed),
        error_code: None,
        error: None,
    }
}

#[tauri::command]
pub async fn ext_bridge_prepare_save_copy(
    app: tauri::AppHandle,
    file_name: String,
    _mime_type: String,
    bytes_base64: String,
    suggested_path: Option<String>,
    doc_revision: Option<u64>,
) -> ExtBridgePrepareSaveResponse {
    if !validate_save_file_name(&file_name) {
        return ExtBridgePrepareSaveResponse::err(
            "INVALID_NAME",
            "Invalid fileName for saveCopy",
        );
    }
    if let Some(rev) = doc_revision {
        if !validate_doc_revision(rev) {
            return ExtBridgePrepareSaveResponse::err(
                "INVALID_REVISION",
                "docRevision exceeds MAX_SAFE_INTEGER",
            );
        }
    }
    if let Some(ref sp) = suggested_path {
        if !validate_raw_source_path(sp) {
            return ExtBridgePrepareSaveResponse::err(
                "INVALID_NAME",
                "Invalid suggestedPath for saveCopy",
            );
        }
    }

    let bytes = match base64::engine::general_purpose::STANDARD.decode(&bytes_base64) {
        Ok(b) => b,
        Err(e) => {
            return ExtBridgePrepareSaveResponse::err(
                "IO_ERROR",
                format!("Invalid base64 payload for saveCopy: {e}"),
            );
        }
    };
    if bytes.is_empty() {
        return ExtBridgePrepareSaveResponse::err("IO_ERROR", "saveCopy payload is empty");
    }
    if bytes.len() > EXT_BRIDGE_MAX_BYTES {
        return ExtBridgePrepareSaveResponse::err(
            "FILE_TOO_LARGE",
            format!("saveCopy payload exceeds {EXT_BRIDGE_MAX_BYTES} bytes"),
        );
    }
    if !is_zip_magic(&bytes) {
        return ExtBridgePrepareSaveResponse::err(
            "INVALID_FORMAT",
            "saveCopy payload must have a valid ZIP document signature",
        );
    }

    let ext = Path::new(&file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_else(|| "docx".to_string());
    let dialog_file_name = file_name.clone();

    let picked = match tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_file_name(&dialog_file_name)
            .add_filter("Document", &[ext.as_str()])
            .blocking_save_file()
    })
    .await
    {
        Ok(res) => res,
        Err(e) => {
            return ExtBridgePrepareSaveResponse::err(
                "IO_ERROR",
                format!("Save dialog task failed: {e}"),
            );
        }
    };

    let dest_path = match picked {
        None => {
            return ExtBridgePrepareSaveResponse::err("CANCELLED", "User cancelled save dialog");
        }
        Some(FilePath::Path(p)) => p,
        Some(_) => {
            return ExtBridgePrepareSaveResponse::err(
                "IO_ERROR",
                "Unsupported non-filesystem save destination",
            );
        }
    };

    match stage_pending_save_session_at(dest_path, bytes, doc_revision, Instant::now()) {
        Ok(session_id) => ExtBridgePrepareSaveResponse {
            ok: true,
            session_id: Some(session_id),
            error_code: None,
            error: None,
        },
        Err(e) => ExtBridgePrepareSaveResponse::err("IO_ERROR", e),
    }
}

#[tauri::command]
pub fn ext_bridge_commit_save_copy(session_id: String) -> ExtBridgeCommitSaveResponse {
    commit_save_session(&session_id)
}

#[tauri::command]
pub fn ext_bridge_abort_save_copy(session_id: String) -> ExtBridgeAbortSaveResponse {
    abort_save_session(&session_id)
}

// ---------------------------------------------------------------------------
// 3. Account-Scoped App-Private `draftSync` Store Core
// ---------------------------------------------------------------------------

static DRAFT_STORE_MUTEX: OnceLock<Mutex<()>> = OnceLock::new();

fn draft_store_mutex() -> &'static Mutex<()> {
    DRAFT_STORE_MUTEX.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDraftEnvelope {
    record: TempRecoveryMetadata,
    blob_file: String,
    bytes_sha256: String,
}

#[derive(Debug, Clone)]
struct LoadedDraftMeta {
    record: TempRecoveryMetadata,
    blob_file: String,
    bytes_sha256: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct DraftStoreCore {
    base_dir: PathBuf,
    max_bytes_per_snapshot: usize,
    max_snapshots: usize,
    ttl_days: u64,
    quota_bytes: usize,
}

#[derive(Debug)]
pub(crate) struct DraftStoreErr {
    pub code: &'static str,
    pub message: String,
}

impl DraftStoreErr {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl DraftStoreCore {
    pub(crate) fn new(base_dir: PathBuf) -> Self {
        Self {
            base_dir,
            max_bytes_per_snapshot: EXT_BRIDGE_MAX_BYTES,
            max_snapshots: EXT_BRIDGE_DEFAULT_MAX_SNAPSHOTS,
            ttl_days: EXT_BRIDGE_DEFAULT_TTL_DAYS,
            quota_bytes: EXT_BRIDGE_DEFAULT_APP_QUOTA_BYTES,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_limits(
        base_dir: PathBuf,
        max_bytes_per_snapshot: usize,
        max_snapshots: usize,
        ttl_days: u64,
        quota_bytes: usize,
    ) -> Self {
        Self {
            base_dir,
            max_bytes_per_snapshot,
            max_snapshots,
            ttl_days,
            quota_bytes,
        }
    }

    fn drafts_root(&self) -> PathBuf {
        self.base_dir.join(EXT_DRAFTS_DIR_NAME)
    }

    fn scope_dir(&self, account_scope_hash: &str) -> Result<PathBuf, DraftStoreErr> {
        if !validate_account_scope_hash(account_scope_hash) {
            return Err(DraftStoreErr::new(
                "PERMISSION_DENIED",
                "Invalid accountScopeHash",
            ));
        }
        Ok(self.drafts_root().join(account_scope_hash))
    }

    fn app_dir(&self, account_scope_hash: &str, app_id: &str) -> Result<PathBuf, DraftStoreErr> {
        let scope = self.scope_dir(account_scope_hash)?;
        if !validate_app_id(app_id) {
            return Err(DraftStoreErr::new("INVALID_KEY", "Invalid appId"));
        }
        Ok(scope.join(app_id))
    }

    fn ttl_ms(&self) -> u64 {
        self.ttl_days.saturating_mul(24 * 60 * 60 * 1000)
    }

    fn is_expired(&self, saved_at_ms: u64, now_ms: u64) -> bool {
        now_ms.saturating_sub(saved_at_ms) > self.ttl_ms()
    }

    fn leaf_key(doc_key: &str) -> String {
        sha256_hex(doc_key.as_bytes())
    }

    fn leaf_json_path(app_dir: &Path, leaf: &str) -> PathBuf {
        app_dir.join(format!("{leaf}.json"))
    }

    fn generate_blob_file_name(leaf: &str) -> Result<String, DraftStoreErr> {
        let rand32 = random_hex_32()
            .map_err(|e| DraftStoreErr::new("IO_ERROR", format!("Failed to generate blob name: {e}")))?;
        Ok(format!("{leaf}-{rand32}.bin"))
    }

    fn remove_leaf_blobs(app_dir: &Path, leaf: &str, keep_blob_name: Option<&str>) -> bool {
        let Ok(entries) = fs::read_dir(app_dir) else {
            return false;
        };
        let mut removed_any = false;
        for entry in entries.flatten() {
            let file_name = entry.file_name();
            let Some(name_str) = file_name.to_str() else {
                continue;
            };
            if !is_valid_blob_file_name(name_str, Some(leaf)) {
                continue;
            }
            if keep_blob_name == Some(name_str) {
                continue;
            }
            if fs::remove_file(entry.path()).is_ok() {
                removed_any = true;
            }
        }
        removed_any
    }

    fn read_envelope(
        app_dir: &Path,
        json_path: &Path,
        expected_leaf: &str,
    ) -> Result<(LoadedDraftMeta, PathBuf), DraftStoreErr> {
        if !is_regular_non_symlink_file(json_path) {
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                "Draft metadata file is not a regular file",
            ));
        }
        let raw_json = fs::read(json_path).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to read draft metadata: {e}"))
        })?;
        if let Ok(envelope) = serde_json::from_slice::<StoredDraftEnvelope>(&raw_json) {
            if !is_valid_blob_file_name(&envelope.blob_file, Some(expected_leaf))
                || !is_lower_hex(&envelope.bytes_sha256, 64)
                || !validate_doc_key(&envelope.record.doc_key)
                || sha256_hex(envelope.record.doc_key.as_bytes()) != expected_leaf
            {
                return Err(DraftStoreErr::new(
                    "IO_ERROR",
                    "Corrupt draft envelope metadata, blob reference, or hash",
                ));
            }
            let blob_path = app_dir.join(&envelope.blob_file);
            return Ok((
                LoadedDraftMeta {
                    record: envelope.record,
                    blob_file: envelope.blob_file,
                    bytes_sha256: Some(envelope.bytes_sha256),
                },
                blob_path,
            ));
        }
        let record: TempRecoveryMetadata = serde_json::from_slice(&raw_json).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Corrupt draft metadata: {e}"))
        })?;
        if !validate_doc_key(&record.doc_key)
            || sha256_hex(record.doc_key.as_bytes()) != expected_leaf
        {
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                "Corrupt legacy draft metadata docKey or leaf mismatch",
            ));
        }
        let blob_file = format!("{expected_leaf}.bin");
        let blob_path = app_dir.join(&blob_file);
        Ok((
            LoadedDraftMeta {
                record,
                blob_file,
                bytes_sha256: None,
            },
            blob_path,
        ))
    }

    fn ensure_no_symlink_dir(path: &Path) -> Result<(), DraftStoreErr> {
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(DraftStoreErr::new(
                    "PERMISSION_DENIED",
                    "Draft storage directory must not be a symlink",
                ));
            }
        }
        Ok(())
    }

    fn ensure_app_dir_safe(
        &self,
        account_scope_hash: &str,
        app_id: &str,
    ) -> Result<PathBuf, DraftStoreErr> {
        let root = self.drafts_root();
        let scope = self.scope_dir(account_scope_hash)?;
        let app_dir = self.app_dir(account_scope_hash, app_id)?;
        Self::ensure_no_symlink_dir(&root)?;
        Self::ensure_no_symlink_dir(&scope)?;
        Self::ensure_no_symlink_dir(&app_dir)?;
        fs::create_dir_all(&app_dir)
            .map_err(|e| DraftStoreErr::new("IO_ERROR", format!("Failed to create draft dir: {e}")))?;
        Ok(app_dir)
    }

    #[allow(dead_code)]
    fn read_all_app_entries_pruning_expired(
        &self,
        app_dir: &Path,
        now_ms: u64,
    ) -> Result<Vec<(PathBuf, PathBuf, TempRecoveryMetadata)>, DraftStoreErr> {
        self.read_all_app_entries_pruning_expired_with_sync(app_dir, now_ms, sync_dir)
    }

    fn read_all_app_entries_pruning_expired_with_sync<F>(
        &self,
        app_dir: &Path,
        now_ms: u64,
        mut sync_app_dir: F,
    ) -> Result<Vec<(PathBuf, PathBuf, TempRecoveryMetadata)>, DraftStoreErr>
    where
        F: FnMut(&Path) -> std::io::Result<()>,
    {
        if !app_dir.exists() {
            return Ok(Vec::new());
        }
        Self::ensure_no_symlink_dir(app_dir)?;
        let read_dir = fs::read_dir(app_dir).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to read draft dir: {e}"))
        })?;
        let mut out = Vec::new();
        let mut referenced_blobs = HashSet::new();
        let mut bin_candidates: Vec<(String, PathBuf)> = Vec::new();
        let mut stale_leaves: Vec<String> = Vec::new();

        for entry in read_dir {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            let ext = path.extension().and_then(|e| e.to_str());
            if ext == Some("bin") {
                if let Some(name) = entry.file_name().to_str() {
                    if is_valid_blob_file_name(name, None) && is_regular_non_symlink_file(&path) {
                        bin_candidates.push((name.to_string(), path));
                    }
                }
                continue;
            }
            if ext != Some("json") {
                continue;
            }
            if !is_regular_non_symlink_file(&path) {
                continue;
            }
            let Some(leaf) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if !is_lower_hex(leaf, 64) {
                continue;
            }
            let Ok((envelope, blob_path)) = Self::read_envelope(app_dir, &path, leaf) else {
                let _ = fs::remove_file(&path);
                stale_leaves.push(leaf.to_string());
                continue;
            };
            if self.is_expired(envelope.record.saved_at_ms, now_ms)
                || !is_regular_non_symlink_file(&blob_path)
            {
                let _ = fs::remove_file(&path);
                stale_leaves.push(leaf.to_string());
                continue;
            }
            referenced_blobs.insert(envelope.blob_file);
            out.push((path, blob_path, envelope.record));
        }

        // Collect unreferenced stale <leaf>-*.bin or legacy <leaf>.bin files and
        // ONLY sweep them after syncing app_dir so an unsynced metadata rename's
        // retained fallback blob is never deleted before the directory entry is durable.
        let unreferenced_bins: Vec<PathBuf> = bin_candidates
            .into_iter()
            .filter_map(|(name, path)| (!referenced_blobs.contains(&name)).then_some(path))
            .collect();

        if (!unreferenced_bins.is_empty() || !stale_leaves.is_empty())
            && sync_app_dir(app_dir).is_ok()
        {
            for path in unreferenced_bins {
                let _ = fs::remove_file(&path);
            }
            for leaf in stale_leaves {
                let _ = Self::remove_leaf_blobs(app_dir, &leaf, None);
            }
        }

        Ok(out)
    }

    pub(crate) fn probe(
        &self,
        account_scope_hash: &str,
        app_id: &str,
    ) -> Result<(bool, usize, usize, u64), DraftStoreErr> {
        let _ = self.app_dir(account_scope_hash, app_id)?;
        Ok((
            true,
            self.max_bytes_per_snapshot,
            self.max_snapshots,
            self.ttl_days,
        ))
    }

    pub(crate) fn get(
        &self,
        account_scope_hash: &str,
        app_id: &str,
        doc_key: &str,
        now_ms: u64,
    ) -> Result<(Option<TempRecoveryMetadata>, Option<Vec<u8>>), DraftStoreErr> {
        let app_dir = self.app_dir(account_scope_hash, app_id)?;
        if !validate_doc_key(doc_key) {
            return Err(DraftStoreErr::new("INVALID_KEY", "Invalid docKey"));
        }
        let _guard = draft_store_mutex()
            .lock()
            .map_err(|_| DraftStoreErr::new("IO_ERROR", "Draft store lock poisoned"))?;
        if !app_dir.exists() {
            return Ok((None, None));
        }
        Self::ensure_no_symlink_dir(&app_dir)?;
        let leaf = Self::leaf_key(doc_key);
        let json_path = Self::leaf_json_path(&app_dir, &leaf);
        if !json_path.exists() {
            return Ok((None, None));
        }
        let (loaded, blob_path) = Self::read_envelope(&app_dir, &json_path, &leaf)?;
        if self.is_expired(loaded.record.saved_at_ms, now_ms) {
            let _ = fs::remove_file(&json_path);
            let _ = fs::remove_file(&blob_path);
            let _ = Self::remove_leaf_blobs(&app_dir, &leaf, None);
            return Ok((None, None));
        }
        if !is_regular_non_symlink_file(&blob_path) {
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                "Draft payload blob is missing or invalid",
            ));
        }
        let bytes = fs::read(&blob_path).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to read draft payload: {e}"))
        })?;
        if let Some(expected_hash) = loaded.bytes_sha256.as_deref() {
            if sha256_hex(&bytes) != expected_hash {
                return Err(DraftStoreErr::new(
                    "IO_ERROR",
                    "Draft payload integrity check failed (SHA-256 mismatch)",
                ));
            }
        } else if bytes.len() as u64 != loaded.record.byte_length {
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                "Legacy draft payload integrity check failed (byteLength mismatch)",
            ));
        }
        Ok((Some(loaded.record), Some(bytes)))
    }

    pub(crate) fn list(
        &self,
        account_scope_hash: &str,
        app_id: &str,
        key_prefix: Option<&str>,
        now_ms: u64,
    ) -> Result<Vec<TempRecoveryMetadata>, DraftStoreErr> {
        self.list_with_dir_sync(account_scope_hash, app_id, key_prefix, now_ms, sync_dir)
    }

    fn list_with_dir_sync<S>(
        &self,
        account_scope_hash: &str,
        app_id: &str,
        key_prefix: Option<&str>,
        now_ms: u64,
        sync_app_dir: S,
    ) -> Result<Vec<TempRecoveryMetadata>, DraftStoreErr>
    where
        S: FnMut(&Path) -> std::io::Result<()>,
    {
        let app_dir = self.app_dir(account_scope_hash, app_id)?;
        if let Some(prefix) = key_prefix {
            if !validate_key_prefix(prefix) {
                return Err(DraftStoreErr::new("INVALID_KEY", "Invalid keyPrefix"));
            }
        }
        let _guard = draft_store_mutex()
            .lock()
            .map_err(|_| DraftStoreErr::new("IO_ERROR", "Draft store lock poisoned"))?;
        let entries =
            self.read_all_app_entries_pruning_expired_with_sync(&app_dir, now_ms, sync_app_dir)?;
        let mut records: Vec<TempRecoveryMetadata> = entries
            .into_iter()
            .map(|(_, _, record)| record)
            .filter(|rec| match key_prefix {
                Some(prefix) => rec.doc_key.starts_with(prefix),
                None => true,
            })
            .collect();
        records.sort_by(|a, b| {
            b.saved_at_ms
                .cmp(&a.saved_at_ms)
                .then_with(|| a.doc_key.cmp(&b.doc_key))
        });
        Ok(records)
    }

    pub(crate) fn put(
        &self,
        account_scope_hash: &str,
        app_id: &str,
        record: TempRecoveryMetadata,
        bytes: &[u8],
        now_ms: u64,
    ) -> Result<u64, DraftStoreErr> {
        self.put_with_hooks(
            account_scope_hash,
            app_id,
            record,
            bytes,
            now_ms,
            atomic_rename_file,
            sync_dir,
        )
    }

    fn put_with_hooks<F, S>(
        &self,
        account_scope_hash: &str,
        app_id: &str,
        mut record: TempRecoveryMetadata,
        bytes: &[u8],
        now_ms: u64,
        rename_metadata: F,
        sync_metadata_dir: S,
    ) -> Result<u64, DraftStoreErr>
    where
        F: FnOnce(&Path, &[u8]) -> std::io::Result<()>,
        S: Fn(&Path) -> std::io::Result<()>,
    {
        let _ = self.app_dir(account_scope_hash, app_id)?;
        if !validate_doc_key(&record.doc_key) {
            return Err(DraftStoreErr::new("INVALID_KEY", "Invalid docKey"));
        }
        if let Some(ref sp) = record.source_path {
            if !validate_raw_source_path(sp) {
                return Err(DraftStoreErr::new("INVALID_KEY", "Invalid sourcePath"));
            }
        }
        if !validate_doc_revision(record.doc_revision) {
            return Err(DraftStoreErr::new(
                "INVALID_REVISION",
                "docRevision exceeds MAX_SAFE_INTEGER",
            ));
        }
        if bytes.is_empty() {
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                "Draft snapshot bytes must not be empty",
            ));
        }
        if bytes.len() > self.max_bytes_per_snapshot {
            return Err(DraftStoreErr::new(
                "PAYLOAD_TOO_LARGE",
                format!("Draft snapshot exceeds {} bytes", self.max_bytes_per_snapshot),
            ));
        }

        let _guard = draft_store_mutex()
            .lock()
            .map_err(|_| DraftStoreErr::new("IO_ERROR", "Draft store lock poisoned"))?;
        let app_dir = self.ensure_app_dir_safe(account_scope_hash, app_id)?;

        let leaf = Self::leaf_key(&record.doc_key);
        let json_path = Self::leaf_json_path(&app_dir, &leaf);
        let prev_blob_path = if json_path.exists() {
            Self::read_envelope(&app_dir, &json_path, &leaf)
                .ok()
                .map(|(_, blob_path)| blob_path)
        } else {
            None
        };

        // Prune expired and collect other existing entries (excluding overwritten docKey).
        let existing = self.read_all_app_entries_pruning_expired_with_sync(
            &app_dir,
            now_ms,
            &sync_metadata_dir,
        )?;
        let mut others: Vec<(PathBuf, PathBuf, TempRecoveryMetadata)> = existing
            .into_iter()
            .filter(|(_, _, rec)| rec.doc_key != record.doc_key)
            .collect();

        // Sort newest-first by savedAtMs DESC so we know which entries survive maxSnapshots.
        others.sort_by(|a, b| {
            b.2.saved_at_ms
                .cmp(&a.2.saved_at_ms)
                .then_with(|| a.2.doc_key.cmp(&b.2.doc_key))
        });

        let keep_count = self.max_snapshots.saturating_sub(1);
        let surviving_bytes: usize = others
            .iter()
            .take(keep_count)
            .map(|(_, bin_path, rec)| {
                fs::metadata(bin_path)
                    .map(|m| m.len() as usize)
                    .unwrap_or(rec.byte_length as usize)
            })
            .sum();

        if surviving_bytes.saturating_add(bytes.len()) > self.quota_bytes {
            return Err(DraftStoreErr::new(
                "QUOTA_EXCEEDED",
                format!(
                    "Draft storage quota exceeded for app {app_id} ({} > {})",
                    surviving_bytes.saturating_add(bytes.len()),
                    self.quota_bytes
                ),
            ));
        }

        let saved_at_ms = if record.saved_at_ms > 0 {
            record.saved_at_ms
        } else {
            now_ms
        };
        record.saved_at_ms = saved_at_ms;
        record.byte_length = bytes.len() as u64;

        let new_blob_name = Self::generate_blob_file_name(&leaf)?;
        let new_blob_path = app_dir.join(&new_blob_name);
        let envelope = StoredDraftEnvelope {
            record,
            blob_file: new_blob_name.clone(),
            bytes_sha256: sha256_hex(bytes),
        };
        let envelope_bytes = serde_json::to_vec(&envelope).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to serialize draft metadata: {e}"))
        })?;

        // Step A: Stage new generation-stamped .bin and sync directory — NEVER overwrite prev_blob_path.
        if let Err(e) = atomic_rename_file(&new_blob_path, bytes).and_then(|()| sync_dir(&app_dir)) {
            let _ = fs::remove_file(&new_blob_path);
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                format!("Failed to write draft payload: {e}"),
            ));
        }

        // Step B: Atomically rename <leaf>.json. On failure (rename did not occur), delete ONLY
        // new_blob_path so the previous <leaf>.json + prev_blob_path pair stays 100% untouched.
        if let Err(e) = rename_metadata(&json_path, &envelope_bytes) {
            let _ = fs::remove_file(&new_blob_path);
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                format!("Failed to write draft metadata: {e}"),
            ));
        }

        // Step C: Sync parent directory after <leaf>.json rename. If this fails, <leaf>.json has
        // ALREADY been atomically replaced to point at new_blob_path, so we MUST NOT delete
        // new_blob_path or prev_blob_path (nor run stale-blob cleanup or eviction).
        if let Err(e) = sync_metadata_dir(&app_dir) {
            return Err(DraftStoreErr::new(
                "IO_ERROR",
                format!("Failed to sync draft directory after metadata rename: {e}"),
            ));
        }

        // Step D: Only AFTER both metadata rename and directory sync succeed: best-effort delete
        // previous blob and any stale blobs, then evict oldest excess entries.
        if let Some(prev_blob) = prev_blob_path {
            if prev_blob != new_blob_path {
                let _ = fs::remove_file(&prev_blob);
            }
        }
        let _ = Self::remove_leaf_blobs(&app_dir, &leaf, Some(&new_blob_name));

        // Evict oldest excess entries beyond max_snapshots.
        for (evict_json, evict_bin, evict_rec) in others.into_iter().skip(keep_count) {
            let _ = fs::remove_file(&evict_json);
            let _ = fs::remove_file(&evict_bin);
            let evict_leaf = Self::leaf_key(&evict_rec.doc_key);
            let _ = Self::remove_leaf_blobs(&app_dir, &evict_leaf, None);
        }

        Ok(saved_at_ms)
    }

    pub(crate) fn discard(
        &self,
        account_scope_hash: &str,
        app_id: &str,
        doc_key: &str,
    ) -> Result<bool, DraftStoreErr> {
        let app_dir = self.app_dir(account_scope_hash, app_id)?;
        if !validate_doc_key(doc_key) {
            return Err(DraftStoreErr::new("INVALID_KEY", "Invalid docKey"));
        }
        let _guard = draft_store_mutex()
            .lock()
            .map_err(|_| DraftStoreErr::new("IO_ERROR", "Draft store lock poisoned"))?;
        if !app_dir.exists() {
            return Ok(false);
        }
        Self::ensure_no_symlink_dir(&app_dir)?;
        let leaf = Self::leaf_key(doc_key);
        let json_path = Self::leaf_json_path(&app_dir, &leaf);
        let mut existed = false;
        if json_path.exists() {
            if let Ok((_, blob_path)) = Self::read_envelope(&app_dir, &json_path, &leaf) {
                if fs::remove_file(&blob_path).is_ok() {
                    existed = true;
                }
            }
            if fs::remove_file(&json_path).is_ok() {
                existed = true;
            }
        }
        if Self::remove_leaf_blobs(&app_dir, &leaf, None) {
            existed = true;
        }
        Ok(existed)
    }

    fn count_json_files_in_dir(dir: &Path) -> usize {
        let Ok(entries) = fs::read_dir(dir) else {
            return 0;
        };
        entries
            .flatten()
            .filter(|entry| entry.path().extension().and_then(|e| e.to_str()) == Some("json"))
            .count()
    }

    fn remove_verified_subdir(root: &Path, target: &Path) -> Result<usize, DraftStoreErr> {
        if !target.exists() {
            return Ok(0);
        }
        let meta = fs::symlink_metadata(target).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to inspect draft dir: {e}"))
        })?;
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(DraftStoreErr::new(
                "PERMISSION_DENIED",
                "Refusing to remove non-directory or symlink draft path",
            ));
        }
        let canonical_root = dunce::canonicalize(root).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to canonicalize drafts root: {e}"))
        })?;
        let canonical_target = dunce::canonicalize(target).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to canonicalize target dir: {e}"))
        })?;
        if !canonical_target.starts_with(&canonical_root) || canonical_target == canonical_root {
            return Err(DraftStoreErr::new(
                "PERMISSION_DENIED",
                "Target draft dir escapes drafts root",
            ));
        }
        let count = Self::count_json_files_in_dir(&canonical_target);
        fs::remove_dir_all(&canonical_target).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to remove draft dir: {e}"))
        })?;
        Ok(count)
    }

    pub(crate) fn purge_app(
        &self,
        account_scope_hash: &str,
        app_id: &str,
    ) -> Result<usize, DraftStoreErr> {
        let app_dir = self.app_dir(account_scope_hash, app_id)?;
        let _guard = draft_store_mutex()
            .lock()
            .map_err(|_| DraftStoreErr::new("IO_ERROR", "Draft store lock poisoned"))?;
        Self::remove_verified_subdir(&self.drafts_root(), &app_dir)
    }

    pub(crate) fn purge_account(&self, account_scope_hash: &str) -> Result<usize, DraftStoreErr> {
        let scope_dir = self.scope_dir(account_scope_hash)?;
        let _guard = draft_store_mutex()
            .lock()
            .map_err(|_| DraftStoreErr::new("IO_ERROR", "Draft store lock poisoned"))?;
        if !scope_dir.exists() {
            return Ok(0);
        }
        let meta = fs::symlink_metadata(&scope_dir).map_err(|e| {
            DraftStoreErr::new("IO_ERROR", format!("Failed to inspect scope dir: {e}"))
        })?;
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(DraftStoreErr::new(
                "PERMISSION_DENIED",
                "Refusing to purge symlink scope dir",
            ));
        }
        let mut total = 0usize;
        if let Ok(entries) = fs::read_dir(&scope_dir) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    total += Self::count_json_files_in_dir(&entry.path());
                }
            }
        }
        let _ = Self::remove_verified_subdir(&self.drafts_root(), &scope_dir)?;
        Ok(total)
    }
}

pub fn purge_app_across_all_accounts_in_dir(
    base_dir: &Path,
    app_id: &str,
) -> Result<usize, String> {
    if !validate_app_id(app_id) {
        return Err("Invalid appId".to_string());
    }
    let store = DraftStoreCore::new(base_dir.to_path_buf());
    let root = store.drafts_root();
    let _guard = draft_store_mutex()
        .lock()
        .map_err(|_| "Draft store lock poisoned".to_string())?;
    if !root.exists() {
        return Ok(0);
    }
    let read_dir = fs::read_dir(&root).map_err(|e| format!("Failed to read drafts root: {e}"))?;
    let mut total = 0usize;
    for entry in read_dir.flatten() {
        let scope_name = entry.file_name();
        let Some(scope_str) = scope_name.to_str() else {
            continue;
        };
        if !validate_account_scope_hash(scope_str) {
            continue;
        }
        let app_dir = entry.path().join(app_id);
        if app_dir.exists() {
            if let Ok(removed) = DraftStoreCore::remove_verified_subdir(&root, &app_dir) {
                total += removed;
            }
        }
    }
    Ok(total)
}

pub fn purge_app_across_all_accounts(
    app: &tauri::AppHandle,
    app_id: &str,
) -> Result<usize, String> {
    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;
    purge_app_across_all_accounts_in_dir(&base_dir, app_id)
}

fn resolve_store(app: &tauri::AppHandle) -> Result<DraftStoreCore, String> {
    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;
    Ok(DraftStoreCore::new(base_dir))
}

// ---------------------------------------------------------------------------
// 7 Tauri `draftSync` Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn ext_bridge_draft_probe(
    app: tauri::AppHandle,
    account_scope_hash: String,
    app_id: String,
) -> ExtBridgeDraftProbeResponse {
    let store = match resolve_store(&app) {
        Ok(s) => s,
        Err(e) => return ExtBridgeDraftProbeResponse::err("IO_ERROR", e),
    };
    match store.probe(&account_scope_hash, &app_id) {
        Ok((available, max_bytes_per_snapshot, max_snapshots, ttl_days)) => {
            ExtBridgeDraftProbeResponse {
                ok: true,
                available: Some(available),
                max_bytes_per_snapshot: Some(max_bytes_per_snapshot),
                max_snapshots: Some(max_snapshots),
                ttl_days: Some(ttl_days),
                error_code: None,
                error: None,
            }
        }
        Err(e) => ExtBridgeDraftProbeResponse::err(e.code, e.message),
    }
}

#[tauri::command]
pub fn ext_bridge_draft_get(
    app: tauri::AppHandle,
    account_scope_hash: String,
    app_id: String,
    doc_key: String,
) -> ExtBridgeDraftGetResponse {
    let store = match resolve_store(&app) {
        Ok(s) => s,
        Err(e) => return ExtBridgeDraftGetResponse::err("IO_ERROR", e),
    };
    match store.get(&account_scope_hash, &app_id, &doc_key, now_epoch_ms()) {
        Ok((record, bytes)) => ExtBridgeDraftGetResponse {
            ok: true,
            record,
            bytes_base64: bytes
                .map(|b| base64::engine::general_purpose::STANDARD.encode(&b)),
            error_code: None,
            error: None,
        },
        Err(e) => ExtBridgeDraftGetResponse::err(e.code, e.message),
    }
}

#[tauri::command]
pub fn ext_bridge_draft_list(
    app: tauri::AppHandle,
    account_scope_hash: String,
    app_id: String,
    key_prefix: Option<String>,
) -> ExtBridgeDraftListResponse {
    let store = match resolve_store(&app) {
        Ok(s) => s,
        Err(e) => return ExtBridgeDraftListResponse::err("IO_ERROR", e),
    };
    match store.list(
        &account_scope_hash,
        &app_id,
        key_prefix.as_deref(),
        now_epoch_ms(),
    ) {
        Ok(records) => ExtBridgeDraftListResponse {
            ok: true,
            records: Some(records),
            error_code: None,
            error: None,
        },
        Err(e) => ExtBridgeDraftListResponse::err(e.code, e.message),
    }
}

#[tauri::command]
pub fn ext_bridge_draft_put(
    app: tauri::AppHandle,
    account_scope_hash: String,
    app_id: String,
    record: TempRecoveryMetadata,
    bytes_base64: String,
) -> ExtBridgeDraftPutResponse {
    let store = match resolve_store(&app) {
        Ok(s) => s,
        Err(e) => return ExtBridgeDraftPutResponse::err("IO_ERROR", e),
    };
    let bytes = match base64::engine::general_purpose::STANDARD.decode(&bytes_base64) {
        Ok(b) => b,
        Err(e) => {
            return ExtBridgeDraftPutResponse::err(
                "IO_ERROR",
                format!("Invalid base64 draft payload: {e}"),
            );
        }
    };
    match store.put(&account_scope_hash, &app_id, record, &bytes, now_epoch_ms()) {
        Ok(saved_at_ms) => ExtBridgeDraftPutResponse {
            ok: true,
            saved_at_ms: Some(saved_at_ms),
            error_code: None,
            error: None,
        },
        Err(e) => ExtBridgeDraftPutResponse::err(e.code, e.message),
    }
}

#[tauri::command]
pub fn ext_bridge_draft_discard(
    app: tauri::AppHandle,
    account_scope_hash: String,
    app_id: String,
    doc_key: String,
) -> ExtBridgeDraftDiscardResponse {
    let store = match resolve_store(&app) {
        Ok(s) => s,
        Err(e) => return ExtBridgeDraftDiscardResponse::err("IO_ERROR", e),
    };
    match store.discard(&account_scope_hash, &app_id, &doc_key) {
        Ok(discarded) => ExtBridgeDraftDiscardResponse {
            ok: true,
            discarded: Some(discarded),
            error_code: None,
            error: None,
        },
        Err(e) => ExtBridgeDraftDiscardResponse::err(e.code, e.message),
    }
}

#[tauri::command]
pub fn ext_bridge_draft_purge_app(
    app: tauri::AppHandle,
    account_scope_hash: String,
    app_id: String,
) -> ExtBridgeDraftPurgeResponse {
    let store = match resolve_store(&app) {
        Ok(s) => s,
        Err(e) => return ExtBridgeDraftPurgeResponse::err("IO_ERROR", e),
    };
    match store.purge_app(&account_scope_hash, &app_id) {
        Ok(removed) => ExtBridgeDraftPurgeResponse {
            ok: true,
            removed: Some(removed),
            error_code: None,
            error: None,
        },
        Err(e) => ExtBridgeDraftPurgeResponse::err(e.code, e.message),
    }
}

#[tauri::command]
pub fn ext_bridge_draft_purge_account(
    app: tauri::AppHandle,
    account_scope_hash: String,
) -> ExtBridgeDraftPurgeResponse {
    let store = match resolve_store(&app) {
        Ok(s) => s,
        Err(e) => return ExtBridgeDraftPurgeResponse::err("IO_ERROR", e),
    };
    match store.purge_account(&account_scope_hash) {
        Ok(removed) => ExtBridgeDraftPurgeResponse {
            ok: true,
            removed: Some(removed),
            error_code: None,
            error: None,
        },
        Err(e) => ExtBridgeDraftPurgeResponse::err(e.code, e.message),
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample_scope_a() -> String {
        "a".repeat(64)
    }

    fn sample_scope_b() -> String {
        "b".repeat(64)
    }

    fn make_record(doc_key: &str, saved_at_ms: u64) -> TempRecoveryMetadata {
        TempRecoveryMetadata {
            doc_key: doc_key.to_string(),
            file_name: "report.docx".to_string(),
            format: "docx".to_string(),
            source: "host-file".to_string(),
            source_path: Some("docs/report.docx".to_string()),
            base_sha256: "1".repeat(64),
            snapshot_sha256: "2".repeat(64),
            doc_revision: 1,
            saved_at_ms,
            active_page: 1,
            byte_length: 8,
            preview_snippet: Some("hello".to_string()),
        }
    }

    fn make_zip(body: &[u8]) -> Vec<u8> {
        let mut out = ZIP_MAGIC.to_vec();
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn validators_reject_traversal_and_malformed_inputs() {
        assert!(validate_account_scope_hash("local-anon"));
        assert!(validate_account_scope_hash(&"0".repeat(64)));
        assert!(!validate_account_scope_hash("../escape"));
        assert!(!validate_account_scope_hash(&"A".repeat(64)));
        assert!(!validate_account_scope_hash("short"));

        assert!(validate_app_id("land.naia.word"));
        assert!(!validate_app_id("../evil"));
        assert!(!validate_app_id("."));
        assert!(!validate_app_id(".hidden"));
        assert!(!validate_app_id("trailing."));
        assert!(!validate_app_id("a..b"));
        assert!(!validate_app_id("a/b"));

        let h64 = "a".repeat(64);
        let uuid = "11111111-2222-3333-4444-555555555555";
        assert!(validate_doc_key(&format!("host:{h64}:{h64}")));
        assert!(validate_doc_key(&format!("local:{h64}:{uuid}")));
        assert!(validate_doc_key(&format!("new:{uuid}")));
        assert!(!validate_doc_key("../etc/passwd"));
        assert!(!validate_doc_key(&format!("host:{}:{}", "A".repeat(64), h64)));
        assert!(!validate_doc_key("new:not-a-uuid"));

        assert!(validate_key_prefix("local:"));
        assert!(validate_key_prefix("new:"));
        assert!(validate_key_prefix(&format!("host:{h64}:")));
        assert!(validate_key_prefix(&format!("local:{h64}:")));
        assert!(!validate_key_prefix("host:"));
        assert!(!validate_key_prefix("../"));

        assert!(validate_raw_source_path("docs/report.docx"));
        assert!(!validate_raw_source_path(""));
        assert!(!validate_raw_source_path("/abs/path.docx"));
        assert!(!validate_raw_source_path("docs\\win.docx"));
        assert!(!validate_raw_source_path("docs/../secret.docx"));
        assert!(!validate_raw_source_path("docs/a\x00.docx"));
        assert!(!validate_raw_source_path(&"x".repeat(513)));

        assert!(validate_save_file_name("report.docx"));
        assert!(validate_save_file_name("report.HWPX"));
        assert!(!validate_save_file_name("report.exe"));
        assert!(!validate_save_file_name("../report.docx"));
        assert!(!validate_save_file_name("dir/report.docx"));
        assert!(!validate_save_file_name(".docx"));
        assert!(!validate_doc_revision(MAX_SAFE_JS_INT + 1));
        assert!(validate_doc_revision(MAX_SAFE_JS_INT));
    }

    #[test]
    fn nfc_vs_nfd_keys_are_distinct_and_leaf_filenames_are_windows_safe() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope = sample_scope_a();
        let app_id = "land.naia.word";

        // NFC "가.docx" (U+AC00) vs NFD "가.docx" (U+1100 U+1161)
        let nfc = "\u{AC00}.docx";
        let nfd = "\u{1100}\u{1161}.docx";
        assert_ne!(nfc.as_bytes(), nfd.as_bytes());

        let nfc_hash = sha256_hex(nfc.as_bytes());
        let nfd_hash = sha256_hex(nfd.as_bytes());
        assert_ne!(nfc_hash, nfd_hash);

        let base = "c".repeat(64);
        let nfc_key = format!("host:{nfc_hash}:{base}");
        let nfd_key = format!("host:{nfd_hash}:{base}");

        let mut rec_nfc = make_record(&nfc_key, 1_000);
        rec_nfc.source_path = Some(nfc.to_string());
        let mut rec_nfd = make_record(&nfd_key, 2_000);
        rec_nfd.source_path = Some(nfd.to_string());

        store
            .put(&scope, app_id, rec_nfc, &make_zip(b"nfc"), 1_000)
            .unwrap();
        store
            .put(&scope, app_id, rec_nfd, &make_zip(b"nfd"), 2_000)
            .unwrap();

        // Verify zero ':' in filenames on disk (Windows-safe SHA-256 leaf names).
        let app_dir = tmp
            .path()
            .join(EXT_DRAFTS_DIR_NAME)
            .join(&scope)
            .join(app_id);
        let names: Vec<String> = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names.len(), 4); // 2 x (.json + .bin)
        assert!(names.iter().all(|n| !n.contains(':')));

        let list_nfc = store
            .list(&scope, app_id, Some(&format!("host:{nfc_hash}:")), 2_000)
            .unwrap();
        assert_eq!(list_nfc.len(), 1);
        assert_eq!(list_nfc[0].source_path.as_deref(), Some(nfc));

        let list_nfd = store
            .list(&scope, app_id, Some(&format!("host:{nfd_hash}:")), 2_000)
            .unwrap();
        assert_eq!(list_nfd.len(), 1);
        assert_eq!(list_nfd[0].source_path.as_deref(), Some(nfd));
    }

    #[test]
    fn put_get_list_discard_ttl_lru_quota_and_payload_limits() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::with_limits(
            tmp.path().to_path_buf(),
            64,  // max_bytes_per_snapshot
            2,   // max_snapshots
            7,   // ttl_days
            100, // quota_bytes
        );
        let scope = sample_scope_a();
        let app_id = "land.naia.word";

        let k1 = "new:00000001-0000-0000-0000-000000000001";
        let k2 = "new:00000002-0000-0000-0000-000000000002";
        let k3 = "new:00000003-0000-0000-0000-000000000003";

        // PAYLOAD_TOO_LARGE (> 64 bytes)
        let err = store
            .put(&scope, app_id, make_record(k1, 1_000), &[0u8; 65], 1_000)
            .unwrap_err();
        assert_eq!(err.code, "PAYLOAD_TOO_LARGE");

        // Put k1 (60 bytes) -> OK
        store
            .put(&scope, app_id, make_record(k1, 1_000), &[1u8; 60], 1_000)
            .unwrap();

        // Put k2 (50 bytes) -> 60 + 50 = 110 > 100 => QUOTA_EXCEEDED
        let err = store
            .put(&scope, app_id, make_record(k2, 2_000), &[2u8; 50], 2_000)
            .unwrap_err();
        assert_eq!(err.code, "QUOTA_EXCEEDED");

        // Put k2 (30 bytes) -> 60 + 30 = 90 <= 100 => OK
        store
            .put(&scope, app_id, make_record(k2, 2_000), &[2u8; 30], 2_000)
            .unwrap();

        // List sorted newest-first (k2 then k1)
        let listed = store.list(&scope, app_id, None, 2_000).unwrap();
        assert_eq!(
            listed.iter().map(|r| r.doc_key.as_str()).collect::<Vec<_>>(),
            vec![k2, k1]
        );

        // Put k3 (30 bytes) -> maxSnapshots=2 evicts oldest (k1), surviving k2(30)+k3(30)=60 <= 100
        store
            .put(&scope, app_id, make_record(k3, 3_000), &[3u8; 30], 3_000)
            .unwrap();
        let listed = store.list(&scope, app_id, None, 3_000).unwrap();
        assert_eq!(
            listed.iter().map(|r| r.doc_key.as_str()).collect::<Vec<_>>(),
            vec![k3, k2]
        );

        // Get k3 returns exact bytes
        let (rec, bytes) = store.get(&scope, app_id, k3, 3_000).unwrap();
        assert_eq!(rec.unwrap().doc_key, k3);
        assert_eq!(bytes.unwrap(), vec![3u8; 30]);

        // Discard k2
        assert!(store.discard(&scope, app_id, k2).unwrap());
        assert!(!store.discard(&scope, app_id, k2).unwrap());

        // TTL expiry (> 7 days) prunes k3 on get & list
        let eight_days_ms = 8 * 24 * 60 * 60 * 1000;
        let (expired_rec, _) = store.get(&scope, app_id, k3, 3_000 + eight_days_ms).unwrap();
        assert!(expired_rec.is_none());
        assert!(store
            .list(&scope, app_id, None, 3_000 + eight_days_ms)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn purge_app_purge_account_and_purge_across_all_accounts_respect_isolation() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope_a = sample_scope_a();
        let scope_b = sample_scope_b();
        let k1 = "new:10000001-0000-0000-0000-000000000001";
        let k2 = "new:10000002-0000-0000-0000-000000000002";

        store
            .put(&scope_a, "app.one", make_record(k1, 100), &make_zip(b"a1"), 100)
            .unwrap();
        store
            .put(&scope_a, "app.two", make_record(k2, 100), &make_zip(b"a2"), 100)
            .unwrap();
        store
            .put(&scope_b, "app.one", make_record(k1, 100), &make_zip(b"b1"), 100)
            .unwrap();
        store
            .put(&scope_b, "app.two", make_record(k2, 100), &make_zip(b"b2"), 100)
            .unwrap();

        // purge_app only affects scope_a / app.one
        assert_eq!(store.purge_app(&scope_a, "app.one").unwrap(), 1);
        assert!(store.list(&scope_a, "app.one", None, 100).unwrap().is_empty());
        assert_eq!(store.list(&scope_a, "app.two", None, 100).unwrap().len(), 1);
        assert_eq!(store.list(&scope_b, "app.one", None, 100).unwrap().len(), 1);

        // purge_app_across_all_accounts removes app.two from BOTH accounts
        assert_eq!(
            purge_app_across_all_accounts_in_dir(tmp.path(), "app.two").unwrap(),
            2
        );
        assert!(store.list(&scope_a, "app.two", None, 100).unwrap().is_empty());
        assert!(store.list(&scope_b, "app.two", None, 100).unwrap().is_empty());
        assert_eq!(store.list(&scope_b, "app.one", None, 100).unwrap().len(), 1);

        // purge_account removes remaining scope_b drafts
        assert_eq!(store.purge_account(&scope_b).unwrap(), 1);
        assert!(store.list(&scope_b, "app.one", None, 100).unwrap().is_empty());
    }

    #[test]
    fn two_phase_save_commit_replay_expiry_and_abort_zero_bytes() {
        let tmp = TempDir::new().unwrap();
        let dest_commit = tmp.path().join("committed.docx");
        let dest_abort = tmp.path().join("aborted.docx");
        let dest_expired = tmp.path().join("expired.docx");
        let payload = make_zip(b"two-phase-atomic-content");

        // 1. Prepare -> Commit writes atomically and rejects replay
        let sid = stage_pending_save_for_test(
            dest_commit.clone(),
            payload.clone(),
            Some(7),
            Instant::now(),
        )
        .unwrap();
        // Before commit: 0 bytes on disk
        assert!(!dest_commit.exists());

        let committed = commit_save_session(&sid);
        assert!(committed.ok);
        assert_eq!(committed.confirmed, Some(true));
        assert_eq!(committed.doc_revision, Some(7));
        assert_eq!(fs::read(&dest_commit).unwrap(), payload);

        // Replay of same session_id is rejected
        let replay = commit_save_session(&sid);
        assert!(!replay.ok);
        assert_eq!(replay.error_code.as_deref(), Some("CANCELLED"));

        // 2. Prepare -> Abort writes 0 bytes
        let sid_abort = stage_pending_save_for_test(
            dest_abort.clone(),
            payload.clone(),
            Some(8),
            Instant::now(),
        )
        .unwrap();
        let aborted = abort_save_session(&sid_abort);
        assert!(aborted.ok);
        assert_eq!(aborted.aborted, Some(true));
        assert!(!dest_abort.exists());

        // 3. Expired session is rejected with 0 bytes written
        let expired_time = Instant::now() - SAVE_SESSION_TTL - Duration::from_secs(5);
        let sid_expired = stage_pending_save_for_test(
            dest_expired.clone(),
            payload,
            Some(9),
            expired_time,
        )
        .unwrap();
        let exp_res = commit_save_session(&sid_expired);
        assert!(!exp_res.ok);
        assert_eq!(exp_res.error_code.as_deref(), Some("CANCELLED"));
        assert!(!dest_expired.exists());
    }

    fn make_ole2(body: &[u8]) -> Vec<u8> {
        let mut out = OLE2_MAGIC.to_vec();
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn draft_overwrite_failure_preserves_original_pair_and_cleans_orphan_blob() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope = sample_scope_a();
        let app_id = "land.naia.word";
        let doc_key = "new:20000001-0000-0000-0000-000000000001";

        let mut rec_v1 = make_record(doc_key, 1_000);
        rec_v1.doc_revision = 1;
        rec_v1.preview_snippet = Some("v1-preview".to_string());
        let bytes_v1 = make_zip(b"version-1-payload");
        rec_v1.byte_length = bytes_v1.len() as u64;

        store
            .put(&scope, app_id, rec_v1.clone(), &bytes_v1, 1_000)
            .unwrap();

        let app_dir = tmp
            .path()
            .join(EXT_DRAFTS_DIR_NAME)
            .join(&scope)
            .join(app_id);
        let initial_files: Vec<String> = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(initial_files.len(), 2);

        let mut rec_v2 = make_record(doc_key, 2_000);
        rec_v2.doc_revision = 2;
        rec_v2.preview_snippet = Some("v2-preview".to_string());
        let bytes_v2 = make_zip(b"version-2-payload-longer");

        let err = store
            .put_with_hooks(
                &scope,
                app_id,
                rec_v2,
                &bytes_v2,
                2_000,
                |_path, _bytes| Err(std::io::Error::other("injected metadata write failure")),
                sync_dir,
            )
            .unwrap_err();
        assert_eq!(err.code, "IO_ERROR");

        // Original (record_v1, bytes_v1) pair is 100% intact.
        let (got_rec, got_bytes) = store.get(&scope, app_id, doc_key, 2_000).unwrap();
        assert_eq!(got_rec.unwrap(), rec_v1);
        assert_eq!(got_bytes.unwrap(), bytes_v1);

        // Newly staged orphan blob was cleaned up; exact original 2 files remain.
        let after_files: Vec<String> = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(after_files, initial_files);
    }

    #[test]
    fn draft_overwrite_success_replaces_pair_and_deletes_previous_blob() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope = sample_scope_a();
        let app_id = "land.naia.word";
        let doc_key = "new:20000002-0000-0000-0000-000000000002";

        let mut rec_v1 = make_record(doc_key, 1_000);
        rec_v1.doc_revision = 1;
        let bytes_v1 = make_zip(b"v1-bytes");
        store
            .put(&scope, app_id, rec_v1, &bytes_v1, 1_000)
            .unwrap();

        let app_dir = tmp
            .path()
            .join(EXT_DRAFTS_DIR_NAME)
            .join(&scope)
            .join(app_id);
        let v1_blob_name = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .find(|n| n.ends_with(".bin"))
            .unwrap();

        let mut rec_v2 = make_record(doc_key, 2_000);
        rec_v2.doc_revision = 2;
        rec_v2.preview_snippet = Some("v2-updated".to_string());
        let bytes_v2 = make_zip(b"v2-bytes-new");
        rec_v2.byte_length = bytes_v2.len() as u64;

        store
            .put(&scope, app_id, rec_v2.clone(), &bytes_v2, 2_000)
            .unwrap();

        let (got_rec, got_bytes) = store.get(&scope, app_id, doc_key, 2_000).unwrap();
        assert_eq!(got_rec.unwrap(), rec_v2);
        assert_eq!(got_bytes.unwrap(), bytes_v2);

        // Previous blob was deleted and replaced by a fresh generation-stamped blob.
        assert!(!app_dir.join(&v1_blob_name).exists());
        let after_files: Vec<String> = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(after_files.len(), 2);
        let v2_blob_name = after_files.iter().find(|n| n.ends_with(".bin")).unwrap();
        assert_ne!(v2_blob_name, &v1_blob_name);
    }

    #[test]
    fn draft_get_fails_closed_on_blob_sha256_tamper() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope = sample_scope_a();
        let app_id = "land.naia.word";
        let doc_key = "new:20000003-0000-0000-0000-000000000003";

        let rec = make_record(doc_key, 1_000);
        let bytes = make_zip(b"authentic-payload");
        store.put(&scope, app_id, rec, &bytes, 1_000).unwrap();

        let app_dir = tmp
            .path()
            .join(EXT_DRAFTS_DIR_NAME)
            .join(&scope)
            .join(app_id);
        let blob_path = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .find(|p| p.extension().and_then(|e| e.to_str()) == Some("bin"))
            .unwrap();
        fs::write(&blob_path, make_zip(b"tampered-payload!")).unwrap();

        let err = store.get(&scope, app_id, doc_key, 1_000).unwrap_err();
        assert_eq!(err.code, "IO_ERROR");
    }

    #[test]
    fn open_file_validates_extension_and_extension_paired_magic_bytes() {
        let ws = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        let docs_dir = ws.path().join("docs");
        fs::create_dir_all(&docs_dir).unwrap();

        let default_exts = &["docx", "hwpx", "hwp"];

        // 1. ZIP bytes in fake.hwp -> rejected even under default filters
        let fake_hwp = docs_dir.join("fake.hwp");
        fs::write(&fake_hwp, make_zip(b"zip-pretending-to-be-hwp")).unwrap();
        let res = read_selected_document_file(&fake_hwp, default_exts, Some(ws.path()));
        assert!(!res.ok);
        assert_eq!(res.error_code.as_deref(), Some("INVALID_FORMAT"));

        // 2. OLE2 bytes in fake.docx and fake.hwpx -> rejected
        let fake_docx = docs_dir.join("fake.docx");
        fs::write(&fake_docx, make_ole2(b"ole2-pretending-to-be-docx")).unwrap();
        let res = read_selected_document_file(&fake_docx, default_exts, Some(ws.path()));
        assert!(!res.ok);
        assert_eq!(res.error_code.as_deref(), Some("INVALID_FORMAT"));

        let fake_hwpx = docs_dir.join("fake.hwpx");
        fs::write(&fake_hwpx, make_ole2(b"ole2-pretending-to-be-hwpx")).unwrap();
        let res = read_selected_document_file(&fake_hwpx, default_exts, Some(ws.path()));
        assert!(!res.ok);
        assert_eq!(res.error_code.as_deref(), Some("INVALID_FORMAT"));

        // 3. Disallowed extension notes.txt (even with ZIP bytes) -> rejected
        let notes_txt = docs_dir.join("notes.txt");
        fs::write(&notes_txt, make_zip(b"zip-in-txt")).unwrap();
        let res = read_selected_document_file(&notes_txt, default_exts, Some(ws.path()));
        assert!(!res.ok);
        assert_eq!(res.error_code.as_deref(), Some("INVALID_FORMAT"));

        // 4. Valid report.docx rejected when allowed_exts = &["hwp"]
        let report_docx = docs_dir.join("report.docx");
        let zip_payload = make_zip(b"valid-docx-content");
        fs::write(&report_docx, &zip_payload).unwrap();
        let res = read_selected_document_file(&report_docx, &["hwp"], Some(ws.path()));
        assert!(!res.ok);
        assert_eq!(res.error_code.as_deref(), Some("INVALID_FORMAT"));

        // 5. Valid ZIP report.docx inside workspace -> accepted with host-file + relative sourcePath
        let res = read_selected_document_file(&report_docx, default_exts, Some(ws.path()));
        assert!(res.ok);
        assert_eq!(res.file_name.as_deref(), Some("report.docx"));
        assert_eq!(res.source.as_deref(), Some("host-file"));
        assert_eq!(res.source_path.as_deref(), Some("docs/report.docx"));
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(res.bytes_base64.unwrap())
                .unwrap(),
            zip_payload
        );

        // 6. Valid ZIP report.hwpx with NFD filename inside workspace -> preserves raw UTF-8
        let nfd_name = "\u{1100}\u{1161}.hwpx";
        let report_hwpx = docs_dir.join(nfd_name);
        let hwpx_payload = make_zip(b"valid-hwpx-content");
        fs::write(&report_hwpx, &hwpx_payload).unwrap();
        let res = read_selected_document_file(&report_hwpx, default_exts, Some(ws.path()));
        assert!(res.ok);
        assert_eq!(res.file_name.as_deref(), Some(nfd_name));
        assert_eq!(res.source.as_deref(), Some("host-file"));
        assert_eq!(res.source_path.as_deref(), Some(format!("docs/{nfd_name}").as_str()));

        // 7. Valid OLE2 legacy.hwp outside workspace -> accepted with local-file + None sourcePath
        let legacy_hwp = outside.path().join("legacy.hwp");
        let ole2_payload = make_ole2(b"valid-hwp-content");
        fs::write(&legacy_hwp, &ole2_payload).unwrap();
        let res = read_selected_document_file(&legacy_hwp, default_exts, Some(ws.path()));
        assert!(res.ok);
        assert_eq!(res.file_name.as_deref(), Some("legacy.hwp"));
        assert_eq!(res.source.as_deref(), Some("local-file"));
        assert_eq!(res.source_path, None);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(res.bytes_base64.unwrap())
                .unwrap(),
            ole2_payload
        );
    }

    #[test]
    fn legacy_bare_draft_is_readable_survives_failed_overwrite_and_upgrades_atomically() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope = sample_scope_a();
        let app_id = "land.naia.word";
        let doc_key = "new:30000001-0000-0000-0000-000000000001";
        let leaf = DraftStoreCore::leaf_key(doc_key);

        let app_dir = tmp
            .path()
            .join(EXT_DRAFTS_DIR_NAME)
            .join(&scope)
            .join(app_id);
        fs::create_dir_all(&app_dir).unwrap();

        let legacy_bytes = make_zip(b"legacy-v1-payload");
        let mut legacy_rec = make_record(doc_key, 1_000);
        legacy_rec.doc_revision = 1;
        legacy_rec.byte_length = legacy_bytes.len() as u64;
        legacy_rec.preview_snippet = Some("legacy-preview".to_string());

        let legacy_json_path = app_dir.join(format!("{leaf}.json"));
        let legacy_bin_path = app_dir.join(format!("{leaf}.bin"));
        let legacy_json_bytes = serde_json::to_vec(&legacy_rec).unwrap();
        fs::write(&legacy_json_path, &legacy_json_bytes).unwrap();
        fs::write(&legacy_bin_path, &legacy_bytes).unwrap();

        // 1. list() and get() cleanly read the legacy bare entry without deleting it.
        let listed = store.list(&scope, app_id, None, 1_500).unwrap();
        assert_eq!(listed, vec![legacy_rec.clone()]);
        assert!(legacy_json_path.exists());
        assert!(legacy_bin_path.exists());

        let (got_rec, got_bytes) = store.get(&scope, app_id, doc_key, 1_500).unwrap();
        assert_eq!(got_rec.unwrap(), legacy_rec);
        assert_eq!(got_bytes.unwrap(), legacy_bytes);

        // 2. A failed put() overwrite preserves legacy bare JSON + <leaf>.bin intact
        //    and removes only the newly staged blob.
        let mut rec_v2 = make_record(doc_key, 2_000);
        rec_v2.doc_revision = 2;
        rec_v2.preview_snippet = Some("upgraded-v2-preview".to_string());
        let bytes_v2 = make_zip(b"upgraded-v2-payload-longer");
        rec_v2.byte_length = bytes_v2.len() as u64;

        let err = store
            .put_with_hooks(
                &scope,
                app_id,
                rec_v2.clone(),
                &bytes_v2,
                2_000,
                |_path, _bytes| Err(std::io::Error::other("injected legacy upgrade failure")),
                sync_dir,
            )
            .unwrap_err();
        assert_eq!(err.code, "IO_ERROR");

        assert_eq!(fs::read(&legacy_json_path).unwrap(), legacy_json_bytes);
        assert_eq!(fs::read(&legacy_bin_path).unwrap(), legacy_bytes);
        let files_after_fail: Vec<String> = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(files_after_fail.len(), 2);

        let (still_rec, still_bytes) = store.get(&scope, app_id, doc_key, 2_000).unwrap();
        assert_eq!(still_rec.unwrap(), legacy_rec);
        assert_eq!(still_bytes.unwrap(), legacy_bytes);

        // 3. A subsequent successful put() atomically upgrades to StoredDraftEnvelope
        //    + <leaf>-<rand32hex>.bin and removes legacy <leaf>.bin.
        store
            .put(&scope, app_id, rec_v2.clone(), &bytes_v2, 2_500)
            .unwrap();

        let (upgraded_rec, upgraded_bytes) = store.get(&scope, app_id, doc_key, 2_500).unwrap();
        assert_eq!(upgraded_rec.unwrap(), rec_v2);
        assert_eq!(upgraded_bytes.unwrap(), bytes_v2);

        assert!(!legacy_bin_path.exists());
        let upgraded_envelope: StoredDraftEnvelope =
            serde_json::from_slice(&fs::read(&legacy_json_path).unwrap()).unwrap();
        assert_eq!(upgraded_envelope.record, rec_v2);
        assert_eq!(upgraded_envelope.bytes_sha256, sha256_hex(&bytes_v2));
        assert!(upgraded_envelope.blob_file.starts_with(&format!("{leaf}-")));
        assert!(upgraded_envelope.blob_file.ends_with(".bin"));
        assert!(app_dir.join(&upgraded_envelope.blob_file).exists());

        let files_after_upgrade: Vec<String> = fs::read_dir(&app_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(files_after_upgrade.len(), 2);
    }

    #[test]
    fn legacy_bare_draft_get_fails_closed_on_byte_length_mismatch() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope = sample_scope_a();
        let app_id = "land.naia.word";
        let doc_key = "new:30000002-0000-0000-0000-000000000002";
        let leaf = DraftStoreCore::leaf_key(doc_key);

        let app_dir = tmp
            .path()
            .join(EXT_DRAFTS_DIR_NAME)
            .join(&scope)
            .join(app_id);
        fs::create_dir_all(&app_dir).unwrap();

        let mut legacy_rec = make_record(doc_key, 1_000);
        legacy_rec.byte_length = 999;
        fs::write(
            app_dir.join(format!("{leaf}.json")),
            serde_json::to_vec(&legacy_rec).unwrap(),
        )
        .unwrap();
        fs::write(app_dir.join(format!("{leaf}.bin")), make_zip(b"short")).unwrap();

        let err = store.get(&scope, app_id, doc_key, 1_500).unwrap_err();
        assert_eq!(err.code, "IO_ERROR");
    }

    #[test]
    fn put_overwrite_post_rename_dir_sync_failure_preserves_committed_pair() {
        let tmp = TempDir::new().unwrap();
        let store = DraftStoreCore::new(tmp.path().to_path_buf());
        let scope = sample_scope_a();
        let app_id = "land.naia.word";
        let doc_key = "new:30000003-0000-0000-0000-000000000003";
        let leaf = DraftStoreCore::leaf_key(doc_key);

        let app_dir = tmp
            .path()
            .join(EXT_DRAFTS_DIR_NAME)
            .join(&scope)
            .join(app_id);
        fs::create_dir_all(&app_dir).unwrap();

        let legacy_bytes = make_zip(b"legacy-v1-before-sync-fail");
        let mut legacy_rec = make_record(doc_key, 1_000);
        legacy_rec.doc_revision = 1;
        legacy_rec.byte_length = legacy_bytes.len() as u64;
        legacy_rec.preview_snippet = Some("legacy-preview".to_string());

        let legacy_json_path = app_dir.join(format!("{leaf}.json"));
        let legacy_bin_path = app_dir.join(format!("{leaf}.bin"));
        fs::write(&legacy_json_path, serde_json::to_vec(&legacy_rec).unwrap()).unwrap();
        fs::write(&legacy_bin_path, &legacy_bytes).unwrap();

        let mut rec_v2 = make_record(doc_key, 2_000);
        rec_v2.doc_revision = 2;
        rec_v2.preview_snippet = Some("v2-post-rename-sync-fail".to_string());
        let bytes_v2 = make_zip(b"v2-committed-payload-bytes");
        rec_v2.byte_length = bytes_v2.len() as u64;

        let err = store
            .put_with_hooks(
                &scope,
                app_id,
                rec_v2.clone(),
                &bytes_v2,
                2_000,
                atomic_rename_file,
                |_dir| {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::Other,
                        "simulated dir sync failure",
                    ))
                },
            )
            .unwrap_err();
        assert_eq!(err.code, "IO_ERROR");

        // Legacy <leaf>.bin STILL exists immediately after the failed put_with_hooks.
        assert!(legacy_bin_path.exists());

        // Newly created <leaf>-<rand32hex>.bin STILL exists and is referenced by <leaf>.json.
        let committed_envelope: StoredDraftEnvelope =
            serde_json::from_slice(&fs::read(&legacy_json_path).unwrap()).unwrap();
        assert_eq!(committed_envelope.record, rec_v2);
        assert!(committed_envelope.blob_file.starts_with(&format!("{leaf}-")));
        assert!(committed_envelope.blob_file.ends_with(".bin"));
        let new_blob_path = app_dir.join(&committed_envelope.blob_file);
        assert!(new_blob_path.exists());

        // 1) While dir sync is still failing, list_with_dir_sync returns [record_v2]
        //    AND preserves the retained legacy <leaf>.bin as well as new_blob_path.
        let listed_while_unsynced = store
            .list_with_dir_sync(&scope, app_id, None, 2_000, |_dir| {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    "dir sync still failing",
                ))
            })
            .unwrap();
        assert_eq!(listed_while_unsynced, vec![rec_v2.clone()]);
        assert!(legacy_bin_path.exists());
        assert!(new_blob_path.exists());

        // 2) get() returns the exact intact (record_v2, bytes_v2) pair.
        let (got_rec, got_bytes) = store.get(&scope, app_id, doc_key, 2_000).unwrap();
        assert_eq!(got_rec.unwrap(), rec_v2);
        assert_eq!(got_bytes.unwrap(), bytes_v2);

        // 3) Once dir sync recovers, list_with_dir_sync(..., sync_dir) returns [record_v2],
        //    keeps new_blob_path intact, and only now sweeps the unreferenced legacy <leaf>.bin.
        let listed_after_recovery = store
            .list_with_dir_sync(&scope, app_id, None, 2_000, sync_dir)
            .unwrap();
        assert_eq!(listed_after_recovery, vec![rec_v2]);
        assert!(new_blob_path.exists());
        assert!(!legacy_bin_path.exists());
    }

    #[test]
    fn atomic_write_file_and_sync_dir_persist_and_validate_directory() {
        let tmp = TempDir::new().unwrap();
        let dest = tmp.path().join("durable.bin");

        atomic_write_file(&dest, b"durable-v1").unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"durable-v1");

        atomic_write_file(&dest, b"durable-v2").unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"durable-v2");

        sync_dir(tmp.path()).unwrap();

        #[cfg(unix)]
        {
            let missing = tmp.path().join("nonexistent-subdir");
            assert!(sync_dir(&missing).is_err());
        }
    }
}
