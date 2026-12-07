//! Native `{adkPath}` IPC commands for MAS Web+Bridge core (Spec v3.0 §2.9 #2)
//! and `naia-bridge` config persistence IPC (`naia_bridge_{get,set}_config`).
//! All filesystem operations enforce a strict relative-path jail inside `adk_path`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(any(target_os = "macos", test))]
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static FACT_SEQ: AtomicU64 = AtomicU64::new(1);

const MEMORY_STORE_REL_PATH: &str = "naia-settings/memory/store.json";
const MAX_CONV_BYTES: usize = 16 * 1024 * 1024; // 16 MiB
#[cfg(any(target_os = "macos", test))]
const MAS_BOOKMARKS_FILE: &str = "mas-adk-bookmarks.json";

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_valid_knowledge_scope(scope: &str) -> bool {
    let trimmed = scope.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return false;
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return false;
    }
    !trimmed.ends_with(['.', ' '])
}

fn atomic_write_bytes(target: &Path, content: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "target path has no parent directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let seq = FACT_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));
    fs::write(&tmp, content).map_err(|e| e.to_string())?;
    if let Err(rename_err) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        fs::write(target, content).map_err(|e| format!("{rename_err}; fallback write failed: {e}"))?;
    }
    Ok(())
}

fn atomic_write_file(target: &Path, content: &str) -> Result<(), String> {
    atomic_write_bytes(target, content.as_bytes())
}

fn resolve_jailed_path(adk_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    let base = Path::new(adk_path);
    if !base.is_absolute() {
        return Err("adk_path must be absolute".to_string());
    }
    let rel = Path::new(rel_path);
    if rel.is_absolute() {
        return Err("relative path required".to_string());
    }
    for comp in rel.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err("path traversal forbidden".to_string());
        }
    }
    let canonical_base = fs::canonicalize(base)
        .or_else(|_| {
            fs::create_dir_all(base)?;
            fs::canonicalize(base)
        })
        .map_err(|e| format!("failed to resolve adk_path: {e}"))?;
    let target = canonical_base.join(rel);
    let mut probe = target.as_path();
    while probe != canonical_base {
        if let Ok(meta) = fs::symlink_metadata(probe) {
            if meta.file_type().is_symlink() {
                match fs::canonicalize(probe) {
                    Ok(existing) if existing.starts_with(&canonical_base) => break,
                    _ => return Err("symlink escape forbidden".to_string()),
                }
            }
            if let Ok(existing) = fs::canonicalize(probe) {
                if !existing.starts_with(&canonical_base) {
                    return Err("symlink escape forbidden".to_string());
                }
            }
            break;
        }
        let Some(parent) = probe.parent() else {
            break;
        };
        probe = parent;
    }
    Ok(target)
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct NaiaBridgeConfigPayload {
    pub base_url: Option<String>,
    pub transport_mode: Option<String>,
    pub relay_url: Option<String>,
    pub bridge_id: Option<String>,
    #[serde(default)]
    pub workspace_allow: Vec<String>,
    #[serde(default)]
    pub allow_exec: bool,
    #[serde(default)]
    pub allow_browser: bool,
}

fn normalize_rel_for_policy(rel_path: &str) -> String {
    let replaced = rel_path.trim().replace('\\', "/");
    let parts: Vec<&str> = replaced
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .collect();
    parts.join("/").to_ascii_lowercase()
}

fn is_protected_knowledge_config_file(rel_path: &str) -> bool {
    let norm = normalize_rel_for_policy(rel_path);
    norm == "naia-settings/knowledge.json" || norm.ends_with("/naia-settings/knowledge.json")
}

fn is_protected_knowledge_config_dir(rel_path: &str) -> bool {
    let norm = normalize_rel_for_policy(rel_path);
    norm == "naia-settings"
        || norm.ends_with("/naia-settings")
        || is_protected_knowledge_config_file(rel_path)
}

#[tauri::command]
pub fn memory_save_fact(
    adk_path: String,
    content: Option<String>,
    fact: Option<String>,
    namespace: Option<String>,
    tags: Option<Vec<String>>,
    topics: Option<Vec<String>>,
    entities: Option<Vec<String>>,
    importance: Option<f64>,
) -> Result<Value, String> {
    let raw_content = content.or(fact).unwrap_or_default();
    let trimmed_content = raw_content.trim();
    if trimmed_content.is_empty() {
        return Err("fact content is required".to_string());
    }

    let ns = namespace
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("personal")
        .to_string();

    let target = resolve_jailed_path(&adk_path, MEMORY_STORE_REL_PATH)?;
    let default_store = || {
        json!({
            "version": 1,
            "facts": [],
            "episodes": [],
            "skills": [],
            "reflections": [],
            "associations": {},
        })
    };
    let mut store: Value = if target.exists() {
        let raw = fs::read_to_string(&target).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).unwrap_or_else(|_| default_store())
    } else {
        default_store()
    };

    if !store.is_object() {
        store = default_store();
    }
    let obj = store.as_object_mut().ok_or_else(|| "invalid memory store".to_string())?;
    if !obj.contains_key("version") {
        obj.insert("version".to_string(), json!(1));
    }
    for key in ["facts", "episodes", "skills", "reflections"] {
        if !obj.get(key).map(Value::is_array).unwrap_or(false) {
            obj.insert(key.to_string(), json!([]));
        }
    }
    if !obj.get("associations").map(Value::is_object).unwrap_or(false) {
        obj.insert("associations".to_string(), json!({}));
    }

    let now_ms = now_epoch_ms();
    let seq = FACT_SEQ.fetch_add(1, Ordering::Relaxed);
    let id = format!("fact-{now_ms}-{seq}");
    let resolved_topics = topics.or(tags.clone()).unwrap_or_default();
    let resolved_entities = entities.unwrap_or_default();
    let resolved_importance = importance.unwrap_or(1.0).clamp(0.0, 1.0);

    let record = json!({
        "id": id,
        "content": trimmed_content,
        "entities": resolved_entities,
        "topics": resolved_topics,
        "createdAt": now_ms,
        "updatedAt": now_ms,
        "importance": resolved_importance,
        "recallCount": 0,
        "lastAccessed": now_ms,
        "strength": 1.0,
        "sourceEpisodes": [],
        "status": "active",
        "namespace": ns,
        "tags": tags.unwrap_or_default(),
    });

    if let Some(facts) = obj.get_mut("facts").and_then(Value::as_array_mut) {
        facts.push(record.clone());
    }

    let serialized = serde_json::to_string_pretty(&store).map_err(|e| e.to_string())?;
    atomic_write_file(&target, &serialized)?;
    Ok(record)
}

#[tauri::command]
pub fn memory_search_facts(
    adk_path: String,
    query: Option<String>,
    limit: Option<usize>,
    namespace: Option<String>,
) -> Result<Vec<Value>, String> {
    let target = resolve_jailed_path(&adk_path, MEMORY_STORE_REL_PATH)?;
    if !target.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&target).map_err(|e| e.to_string())?;
    let store: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let Some(facts) = store.get("facts").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };

    let target_ns = namespace
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let query_lower = query.unwrap_or_default().trim().to_lowercase();
    let query_tokens: Vec<&str> = query_lower.split_whitespace().collect();
    let max_results = limit.unwrap_or(20).min(200);

    let mut matches: Vec<Value> = facts
        .iter()
        .filter(|item| {
            if let Some(ns) = target_ns {
                let item_ns = item
                    .get("namespace")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("personal");
                if !item_ns.eq_ignore_ascii_case(ns) {
                    return false;
                }
            }
            if query_tokens.is_empty() {
                return true;
            }
            let content = item
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            let topics_text = item
                .get("topics")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_lowercase()
                })
                .unwrap_or_default();
            let entities_text = item
                .get("entities")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_lowercase()
                })
                .unwrap_or_default();
            let haystack = format!("{content} {topics_text} {entities_text}");
            query_tokens.iter().all(|tok| haystack.contains(tok))
        })
        .cloned()
        .collect();

    matches.truncate(max_results);
    Ok(matches)
}

#[tauri::command]
pub fn write_naia_knowledge_kb(
    adk_path: String,
    scope: String,
    content: String,
) -> Result<String, String> {
    if !is_valid_knowledge_scope(&scope) {
        return Err("invalid scope".to_string());
    }
    let rel_path = format!("naia-settings/knowledge/{}/kb.json", scope.trim());
    let target = resolve_jailed_path(&adk_path, &rel_path)?;
    atomic_write_file(&target, &content)?;
    Ok(rel_path)
}

fn has_parent_dir_component(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}

fn resolve_jailed_target_under(canonical_root: &Path, candidate: &Path) -> Result<PathBuf, String> {
    if has_parent_dir_component(candidate) {
        return Err("path traversal forbidden".to_string());
    }
    if !candidate.starts_with(canonical_root) {
        return Err("path outside allowed root".to_string());
    }
    let mut probe = candidate;
    while probe != canonical_root {
        if let Ok(meta) = fs::symlink_metadata(probe) {
            if meta.file_type().is_symlink() {
                match fs::canonicalize(probe) {
                    Ok(existing) if existing.starts_with(canonical_root) => break,
                    _ => return Err("symlink escape forbidden".to_string()),
                }
            }
            if let Ok(existing) = fs::canonicalize(probe) {
                if !existing.starts_with(canonical_root) {
                    return Err("symlink escape forbidden".to_string());
                }
            }
            break;
        }
        let Some(parent) = probe.parent() else {
            break;
        };
        probe = parent;
    }
    Ok(candidate.to_path_buf())
}

fn normalize_abs_path_string(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn collect_allowed_knowledge_dirs(adk_path: &str, canonical_base: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![canonical_base.join("knowledge")];

    if let Ok(cfg_path) = resolve_jailed_path(adk_path, "naia-settings/knowledge.json") {
        if let Ok(raw) = fs::read_to_string(&cfg_path) {
            if let Ok(cfg) = serde_json::from_str::<Value>(&raw) {
                if let Some(sources) = cfg.get("sources").and_then(Value::as_array) {
                    for source in sources {
                        let raw_src = source
                            .as_str()
                            .or_else(|| source.get("path").and_then(Value::as_str))
                            .map(str::trim)
                            .unwrap_or("");
                        if raw_src.is_empty() {
                            continue;
                        }
                        let src_path = Path::new(raw_src);
                        if has_parent_dir_component(src_path) {
                            continue;
                        }
                        let resolved = if src_path.is_absolute() {
                            fs::canonicalize(src_path).ok()
                        } else {
                            resolve_jailed_path(adk_path, raw_src)
                                .ok()
                                .map(|p| fs::canonicalize(&p).unwrap_or(p))
                        };
                        let Some(candidate_dir) = resolved else {
                            continue;
                        };
                        if candidate_dir == canonical_base || candidate_dir.parent().is_none() {
                            continue;
                        }
                        if !src_path.is_absolute() && !candidate_dir.starts_with(canonical_base) {
                            continue;
                        }
                        if candidate_dir.is_file() {
                            continue;
                        }
                        if !dirs.contains(&candidate_dir) {
                            dirs.push(candidate_dir);
                        }
                    }
                }
            }
        }
    }

    dirs
}

fn collect_allowed_knowledge_files(adk_path: &str, canonical_base: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if let Ok(cfg_path) = resolve_jailed_path(adk_path, "naia-settings/knowledge.json") {
        if let Ok(raw) = fs::read_to_string(&cfg_path) {
            if let Ok(cfg) = serde_json::from_str::<Value>(&raw) {
                if let Some(sources) = cfg.get("sources").and_then(Value::as_array) {
                    for source in sources {
                        let raw_src = source
                            .as_str()
                            .or_else(|| source.get("path").and_then(Value::as_str))
                            .map(str::trim)
                            .unwrap_or("");
                        if raw_src.is_empty() {
                            continue;
                        }
                        let src_path = Path::new(raw_src);
                        if has_parent_dir_component(src_path) {
                            continue;
                        }
                        let resolved = if src_path.is_absolute() {
                            fs::canonicalize(src_path).ok()
                        } else {
                            resolve_jailed_path(adk_path, raw_src)
                                .ok()
                                .and_then(|p| fs::canonicalize(p).ok())
                        };
                        let Some(candidate_file) = resolved else {
                            continue;
                        };
                        if !src_path.is_absolute() && !candidate_file.starts_with(canonical_base) {
                            continue;
                        }
                        if candidate_file.is_file() && !files.contains(&candidate_file) {
                            files.push(candidate_file);
                        }
                    }
                }
            }
        }
    }
    files
}

#[tauri::command]
pub fn knowledge_store_markdown(adk_path: String, rel_path: String, markdown: String) -> Result<String, String> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("invalid knowledge markdown path".to_string());
    }
    let path_obj = Path::new(trimmed);
    if has_parent_dir_component(path_obj) {
        return Err("path traversal forbidden".to_string());
    }
    let base_target = resolve_jailed_path(&adk_path, ".")?;
    let canonical_base = fs::canonicalize(&base_target).unwrap_or(base_target);
    let allowed_dirs = collect_allowed_knowledge_dirs(&adk_path, &canonical_base);

    let target = if path_obj.is_absolute() {
        let mut matched: Option<PathBuf> = None;
        for dir in &allowed_dirs {
            let candidate = if let Some(parent) = path_obj.parent() {
                if let Ok(canon_parent) = fs::canonicalize(parent) {
                    if let Some(fname) = path_obj.file_name() {
                        canon_parent.join(fname)
                    } else {
                        path_obj.to_path_buf()
                    }
                } else {
                    path_obj.to_path_buf()
                }
            } else {
                path_obj.to_path_buf()
            };
            if let Ok(jailed) = resolve_jailed_target_under(dir, &candidate) {
                if jailed != *dir {
                    matched = Some(jailed);
                    break;
                }
            }
        }
        matched.ok_or_else(|| {
            "knowledge_store_markdown path must be inside knowledge/ or a configured knowledge.json source directory"
                .to_string()
        })?
    } else {
        let jailed = resolve_jailed_path(&adk_path, trimmed)?;
        let within_kb = allowed_dirs
            .iter()
            .any(|dir| jailed.starts_with(dir) && jailed != *dir);
        if !within_kb {
            return Err(
                "knowledge_store_markdown path must be inside knowledge/ or a configured knowledge.json source directory"
                    .to_string(),
            );
        }
        jailed
    };

    atomic_write_file(&target, &markdown)?;
    Ok(trimmed.to_string())
}

#[tauri::command]
pub fn adk_write_file(adk_path: String, rel_path: String, content: String) -> Result<String, String> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("invalid file path".to_string());
    }
    if is_protected_knowledge_config_file(trimmed) {
        return Err("naia-settings/knowledge.json is read-only for ADK file IPC".to_string());
    }
    let target = resolve_jailed_path(&adk_path, trimmed)?;
    atomic_write_file(&target, &content)?;
    Ok(trimmed.to_string())
}

#[tauri::command]
pub fn adk_read_file_base64(adk_path: String, rel_path: String) -> Result<Option<String>, String> {
    use base64::Engine as _;
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("invalid file path".to_string());
    }
    let target = resolve_jailed_path(&adk_path, trimmed)?;
    if !target.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&target).map_err(|e| e.to_string())?;
    Ok(Some(base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command]
pub fn adk_write_file_base64(
    adk_path: String,
    rel_path: String,
    data_base64: String,
) -> Result<String, String> {
    use base64::Engine as _;
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("invalid file path".to_string());
    }
    if is_protected_knowledge_config_file(trimmed) {
        return Err("naia-settings/knowledge.json is read-only for ADK file IPC".to_string());
    }
    let target = resolve_jailed_path(&adk_path, trimmed)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|e| format!("invalid base64 payload: {e}"))?;
    atomic_write_bytes(&target, &bytes)?;
    Ok(trimmed.to_string())
}

#[tauri::command]
pub fn adk_remove_file(adk_path: String, rel_path: String) -> Result<bool, String> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("invalid file path".to_string());
    }
    if is_protected_knowledge_config_file(trimmed) {
        return Err("naia-settings/knowledge.json is read-only for ADK file IPC".to_string());
    }
    let canonical_base = resolve_jailed_path(&adk_path, ".")?;
    let target = resolve_jailed_path(&adk_path, trimmed)?;
    if target == canonical_base {
        return Err("cannot remove ADK root".to_string());
    }
    let meta = match fs::symlink_metadata(&target) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.to_string()),
    };
    if meta.is_dir() {
        return Err("path is a directory".to_string());
    }
    fs::remove_file(&target).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn adk_remove_dir(adk_path: String, rel_path: String) -> Result<bool, String> {
    let trimmed = rel_path.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() || trimmed == "." {
        return Err("cannot remove ADK root".to_string());
    }
    if is_protected_knowledge_config_dir(trimmed) {
        return Err("naia-settings/knowledge.json is read-only for ADK file IPC".to_string());
    }
    let canonical_base = resolve_jailed_path(&adk_path, ".")?;
    let target = resolve_jailed_path(&adk_path, trimmed)?;
    if target == canonical_base {
        return Err("cannot remove ADK root".to_string());
    }
    let meta = match fs::symlink_metadata(&target) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.to_string()),
    };
    if meta.file_type().is_symlink() {
        return Err("symlink escape forbidden".to_string());
    }
    if !meta.is_dir() {
        return Err("path is not a directory".to_string());
    }
    let canonical_target = fs::canonicalize(&target).map_err(|e| e.to_string())?;
    if !canonical_target.starts_with(&canonical_base) || canonical_target == canonical_base {
        return Err("symlink escape forbidden".to_string());
    }
    fs::remove_dir_all(&canonical_target).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn adk_list_dir(adk_path: String, rel_path: Option<String>) -> Result<Vec<String>, String> {
    let rel = rel_path.unwrap_or_default();
    let target = if rel.is_empty() {
        resolve_jailed_path(&adk_path, ".")?
    } else {
        resolve_jailed_path(&adk_path, &rel)?
    };
    if !target.exists() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&target).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if let Some(name) = entry.file_name().to_str() {
            entries.push(name.to_string());
        }
    }
    entries.sort();
    Ok(entries)
}

#[tauri::command]
pub fn adk_read_file(adk_path: String, rel_path: String) -> Result<Option<String>, String> {
    let path_obj = Path::new(&rel_path);
    if path_obj.is_absolute() {
        if has_parent_dir_component(path_obj) {
            return Err("path traversal forbidden".to_string());
        }
        let base_target = resolve_jailed_path(&adk_path, ".")?;
        let canonical_base = fs::canonicalize(&base_target).unwrap_or(base_target);
        let allowed_dirs = collect_allowed_knowledge_dirs(&adk_path, &canonical_base);
        let allowed_files = collect_allowed_knowledge_files(&adk_path, &canonical_base);

        let canonical_opt = fs::canonicalize(path_obj).ok();
        let matched_target = if let Some(ref canon) = canonical_opt {
            if allowed_files.iter().any(|f| f == canon)
                || allowed_dirs
                    .iter()
                    .any(|dir| canon.starts_with(dir) && canon != dir)
            {
                Some(canon.clone())
            } else {
                None
            }
        } else {
            // File does not exist yet: still verify parent is inside an allowed dir
            let candidate = path_obj
                .parent()
                .and_then(|p| fs::canonicalize(p).ok())
                .and_then(|cp| path_obj.file_name().map(|f| cp.join(f)))
                .unwrap_or_else(|| path_obj.to_path_buf());
            allowed_dirs
                .iter()
                .find_map(|dir| {
                    resolve_jailed_target_under(dir, &candidate)
                        .ok()
                        .filter(|p| p != dir)
                })
        };

        let Some(target) = matched_target else {
            return Err("path outside allowed knowledge sources".to_string());
        };
        if !target.exists() {
            return Ok(None);
        }
        return fs::read_to_string(&target).map(Some).map_err(|e| e.to_string());
    }

    let target = resolve_jailed_path(&adk_path, &rel_path)?;
    if !target.exists() {
        return Ok(None);
    }
    fs::read_to_string(&target).map(Some).map_err(|e| e.to_string())
}

fn collect_external_knowledge_files_recursive(
    canonical_jail: &Path,
    dir: &Path,
    depth: usize,
    out: &mut BTreeSet<String>,
) {
    if depth > 16 || !dir.exists() {
        return;
    }
    let Ok(canonical_dir) = fs::canonicalize(dir) else {
        return;
    };
    if !canonical_dir.starts_with(canonical_jail) {
        return;
    }
    let Ok(entries) = fs::read_dir(&canonical_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(canonical_entry) = fs::canonicalize(&path) else {
            continue;
        };
        if !canonical_entry.starts_with(canonical_jail) {
            continue;
        }
        if canonical_entry.is_dir() {
            collect_external_knowledge_files_recursive(
                canonical_jail,
                &canonical_entry,
                depth + 1,
                out,
            );
        } else if canonical_entry.is_file() {
            let normalized = normalize_abs_path_string(&canonical_entry);
            if !normalized.is_empty() {
                out.insert(normalized);
            }
        }
    }
}

fn collect_knowledge_files_recursive(
    canonical_jail: &Path,
    strip_root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut BTreeSet<String>,
) {
    if depth > 16 || !dir.exists() {
        return;
    }
    let Ok(canonical_dir) = fs::canonicalize(dir) else {
        return;
    };
    if !canonical_dir.starts_with(canonical_jail) {
        return;
    }
    let Ok(entries) = fs::read_dir(&canonical_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(canonical_entry) = fs::canonicalize(&path) else {
            continue;
        };
        if !canonical_entry.starts_with(canonical_jail) {
            continue;
        }
        if canonical_entry.is_dir() {
            collect_knowledge_files_recursive(
                canonical_jail,
                strip_root,
                &canonical_entry,
                depth + 1,
                out,
            );
        } else if canonical_entry.is_file() {
            let rel = canonical_entry
                .strip_prefix(strip_root)
                .or_else(|_| canonical_entry.strip_prefix(canonical_jail));
            if let Ok(rel_path) = rel {
                let normalized = rel_path
                    .components()
                    .filter_map(|c| c.as_os_str().to_str())
                    .collect::<Vec<_>>()
                    .join("/");
                if !normalized.is_empty() {
                    out.insert(normalized);
                }
            }
        }
    }
}

#[tauri::command]
pub fn knowledge_read_sources(adk_path: String) -> Result<Vec<String>, String> {
    let base_target = resolve_jailed_path(&adk_path, ".")?;
    let canonical_base = fs::canonicalize(&base_target).unwrap_or(base_target);
    let knowledge_root = resolve_jailed_path(&adk_path, "knowledge")?;
    let mut files = BTreeSet::new();

    if knowledge_root.exists() {
        if let Ok(canonical_knowledge) = fs::canonicalize(&knowledge_root) {
            if canonical_knowledge.starts_with(&canonical_base) {
                collect_knowledge_files_recursive(
                    &canonical_base,
                    &canonical_knowledge,
                    &canonical_knowledge,
                    0,
                    &mut files,
                );
            }
        }
    }

    // Also inspect `naia-settings/knowledge.json` `sources[]` for configured directories/files.
    let knowledge_cfg_path = resolve_jailed_path(&adk_path, "naia-settings/knowledge.json")?;
    if knowledge_cfg_path.exists() {
        if let Ok(raw) = fs::read_to_string(&knowledge_cfg_path) {
            if let Ok(cfg) = serde_json::from_str::<Value>(&raw) {
                if let Some(sources) = cfg.get("sources").and_then(Value::as_array) {
                    let canonical_knowledge = fs::canonicalize(&knowledge_root).ok();
                    for source in sources {
                        let raw_src = source
                            .as_str()
                            .or_else(|| source.get("path").and_then(Value::as_str))
                            .map(str::trim)
                            .unwrap_or("");
                        if raw_src.is_empty() {
                            continue;
                        }
                        let src_path = Path::new(raw_src);
                        if has_parent_dir_component(src_path) {
                            continue;
                        }
                        let resolved = if src_path.is_absolute() {
                            fs::canonicalize(src_path).ok()
                        } else {
                            resolve_jailed_path(&adk_path, raw_src)
                                .ok()
                                .and_then(|p| fs::canonicalize(p).ok())
                        };
                        let Some(canonical_src) = resolved else {
                            continue;
                        };
                        if canonical_src == canonical_base || canonical_src.parent().is_none() {
                            continue;
                        }
                        if canonical_src.starts_with(&canonical_base) {
                            let strip_root: &Path = canonical_knowledge
                                .as_deref()
                                .filter(|kr| canonical_src.starts_with(kr))
                                .unwrap_or(canonical_base.as_path());
                            if canonical_src.is_dir() {
                                collect_knowledge_files_recursive(
                                    &canonical_base,
                                    strip_root,
                                    &canonical_src,
                                    0,
                                    &mut files,
                                );
                            } else if canonical_src.is_file() {
                                if let Ok(rel_path) = canonical_src.strip_prefix(strip_root) {
                                    let normalized = rel_path
                                        .components()
                                        .filter_map(|c| c.as_os_str().to_str())
                                        .collect::<Vec<_>>()
                                        .join("/");
                                    if !normalized.is_empty() {
                                        files.insert(normalized);
                                    }
                                }
                            }
                        } else if src_path.is_absolute() {
                            if canonical_src.is_dir() {
                                collect_external_knowledge_files_recursive(
                                    &canonical_src,
                                    &canonical_src,
                                    0,
                                    &mut files,
                                );
                            } else if canonical_src.is_file() {
                                let normalized = normalize_abs_path_string(&canonical_src);
                                if !normalized.is_empty() {
                                    files.insert(normalized);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(files.into_iter().collect())
}

#[tauri::command]
pub fn append_conversation_messages(
    adk_path: String,
    session_id: String,
    lines: Vec<String>,
) -> Result<usize, String> {
    let safe_sid: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe_sid.is_empty() {
        return Err("invalid session_id".to_string());
    }
    let rel = format!("conversations/{safe_sid}.jsonl");
    let target = resolve_jailed_path(&adk_path, &rel)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut payload = String::new();
    for line in &lines {
        payload.push_str(line);
        if !line.ends_with('\n') {
            payload.push('\n');
        }
    }
    let existing_len = match fs::metadata(&target) {
        Ok(meta) => usize::try_from(meta.len()).unwrap_or(usize::MAX),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => 0,
        Err(err) => return Err(err.to_string()),
    };
    if existing_len.saturating_add(payload.len()) > MAX_CONV_BYTES {
        return Err(format!(
            "conversation file exceeds max size ({MAX_CONV_BYTES} bytes)"
        ));
    }
    let mut existing = match fs::read_to_string(&target) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(err) => return Err(err.to_string()),
    };
    if existing.len().saturating_add(payload.len()) > MAX_CONV_BYTES {
        return Err(format!(
            "conversation file exceeds max size ({MAX_CONV_BYTES} bytes)"
        ));
    }
    existing.push_str(&payload);
    atomic_write_file(&target, &existing)?;
    Ok(lines.len())
}

#[tauri::command]
pub fn naia_bridge_get_config(adk_path: String) -> Result<NaiaBridgeConfigPayload, String> {
    let target = resolve_jailed_path(&adk_path, ".naia-bridge-config.json")?;
    if !target.exists() {
        return Ok(NaiaBridgeConfigPayload::default());
    }
    let raw = fs::read_to_string(&target).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn naia_bridge_set_config(adk_path: String, config: NaiaBridgeConfigPayload) -> Result<bool, String> {
    let target = resolve_jailed_path(&adk_path, ".naia-bridge-config.json")?;
    let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    atomic_write_file(&target, &json)?;
    Ok(true)
}

/* ───────── MAS macOS Security-Scoped Bookmarks [R6-C6] ───────── */

#[cfg(target_os = "macos")]
fn bookmark_store_path(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager as _;
    let dir = app_handle
        .path()
        .app_data_dir()
        .or_else(|_| app_handle.path().app_config_dir())
        .map_err(|e| format!("failed to resolve app data dir for bookmarks: {e}"))?;
    Ok(dir.join(MAS_BOOKMARKS_FILE))
}

#[cfg(any(target_os = "macos", test))]
fn load_bookmark_store(path: &Path) -> BTreeMap<String, String> {
    let Ok(raw) = fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<BTreeMap<String, String>>(&raw).unwrap_or_default()
}

#[cfg(any(target_os = "macos", test))]
fn save_bookmark_store(path: &Path, store: &BTreeMap<String, String>) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    atomic_write_file(path, &serialized)
}

#[cfg(target_os = "macos")]
mod macos_bookmarks {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::path::Path;
    use std::ptr;
    use std::sync::{Mutex, OnceLock};

    type CFTypeRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFURLRef = *const c_void;
    type CFDataRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFErrorRef = *mut c_void;
    type CFIndex = isize;
    type CFOptionFlags = usize;
    type Boolean = u8;
    type CFURLPathStyle = CFIndex;
    type CFStringEncoding = u32;

    const K_CF_URL_POSIX_PATH_STYLE: CFURLPathStyle = 0;
    const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
    const K_CF_URL_BOOKMARK_CREATION_WITH_SECURITY_SCOPE: CFOptionFlags = 1 << 11;
    const K_CF_URL_BOOKMARK_RESOLUTION_WITH_SECURITY_SCOPE: CFOptionFlags = 1 << 10;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: CFTypeRef);
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: CFIndex,
            encoding: CFStringEncoding,
            is_external_representation: Boolean,
        ) -> CFStringRef;
        fn CFURLCreateWithFileSystemPath(
            allocator: CFAllocatorRef,
            file_path: CFStringRef,
            path_style: CFURLPathStyle,
            is_directory: Boolean,
        ) -> CFURLRef;
        fn CFURLCreateBookmarkData(
            allocator: CFAllocatorRef,
            url: CFURLRef,
            options: CFOptionFlags,
            resource_properties_to_include: CFArrayRef,
            relative_to_url: CFURLRef,
            error: *mut CFErrorRef,
        ) -> CFDataRef;
        fn CFDataGetLength(the_data: CFDataRef) -> CFIndex;
        fn CFDataGetBytePtr(the_data: CFDataRef) -> *const u8;
        fn CFDataCreate(
            allocator: CFAllocatorRef,
            bytes: *const u8,
            length: CFIndex,
        ) -> CFDataRef;
        fn CFURLCreateByResolvingBookmarkData(
            allocator: CFAllocatorRef,
            bookmark: CFDataRef,
            options: CFOptionFlags,
            relative_to_url: CFURLRef,
            resource_properties_to_include: CFArrayRef,
            is_stale: *mut Boolean,
            error: *mut CFErrorRef,
        ) -> CFURLRef;
        fn CFURLStartAccessingSecurityScopedResource(url: CFURLRef) -> Boolean;
        fn CFURLStopAccessingSecurityScopedResource(url: CFURLRef);
    }

    static ACTIVE_URLS: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();

    fn active_urls() -> &'static Mutex<HashMap<String, usize>> {
        ACTIVE_URLS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn bookmark_data_from_cfurl(url: CFURLRef) -> Result<Vec<u8>, String> {
        unsafe {
            let mut err: CFErrorRef = ptr::null_mut();
            let data = CFURLCreateBookmarkData(
                ptr::null(),
                url,
                K_CF_URL_BOOKMARK_CREATION_WITH_SECURITY_SCOPE,
                ptr::null(),
                ptr::null(),
                &mut err,
            );
            if !err.is_null() {
                CFRelease(err as CFTypeRef);
            }
            if data.is_null() {
                return Err("CFURLCreateBookmarkData returned null".to_string());
            }
            let len = CFDataGetLength(data);
            let ptr_bytes = CFDataGetBytePtr(data);
            let bytes = if len > 0 && !ptr_bytes.is_null() {
                std::slice::from_raw_parts(ptr_bytes, len as usize).to_vec()
            } else {
                Vec::new()
            };
            CFRelease(data as CFTypeRef);
            if bytes.is_empty() {
                return Err("CFURLCreateBookmarkData produced empty bookmark".to_string());
            }
            Ok(bytes)
        }
    }

    pub fn create_security_scoped_bookmark(path: &Path) -> Result<Vec<u8>, String> {
        let path_str = path
            .to_str()
            .ok_or_else(|| "path is not valid UTF-8".to_string())?;
        let is_dir: Boolean = if path.is_dir() { 1 } else { 0 };
        unsafe {
            let cf_str = CFStringCreateWithBytes(
                ptr::null(),
                path_str.as_ptr(),
                path_str.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
                0,
            );
            if cf_str.is_null() {
                return Err("CFStringCreateWithBytes returned null".to_string());
            }
            let cf_url = CFURLCreateWithFileSystemPath(
                ptr::null(),
                cf_str,
                K_CF_URL_POSIX_PATH_STYLE,
                is_dir,
            );
            CFRelease(cf_str as CFTypeRef);
            if cf_url.is_null() {
                return Err("CFURLCreateWithFileSystemPath returned null".to_string());
            }
            let result = bookmark_data_from_cfurl(cf_url);
            CFRelease(cf_url as CFTypeRef);
            result
        }
    }

    pub fn resolve_and_start_security_scoped_bookmark(
        key: &str,
        bytes: &[u8],
    ) -> Result<Option<Vec<u8>>, String> {
        unsafe {
            let cf_data = CFDataCreate(ptr::null(), bytes.as_ptr(), bytes.len() as CFIndex);
            if cf_data.is_null() {
                return Err("CFDataCreate returned null".to_string());
            }
            let mut is_stale: Boolean = 0;
            let mut err: CFErrorRef = ptr::null_mut();
            let cf_url = CFURLCreateByResolvingBookmarkData(
                ptr::null(),
                cf_data,
                K_CF_URL_BOOKMARK_RESOLUTION_WITH_SECURITY_SCOPE,
                ptr::null(),
                ptr::null(),
                &mut is_stale,
                &mut err,
            );
            CFRelease(cf_data as CFTypeRef);
            if !err.is_null() {
                CFRelease(err as CFTypeRef);
            }
            if cf_url.is_null() {
                return Err("CFURLCreateByResolvingBookmarkData returned null".to_string());
            }
            let started = CFURLStartAccessingSecurityScopedResource(cf_url);
            if started == 0 {
                CFRelease(cf_url as CFTypeRef);
                return Err("CFURLStartAccessingSecurityScopedResource returned false".to_string());
            }
            let refreshed = if is_stale != 0 {
                bookmark_data_from_cfurl(cf_url).ok()
            } else {
                None
            };
            if let Ok(mut guard) = active_urls().lock() {
                if let Some(prev) = guard.insert(key.to_string(), cf_url as usize) {
                    let prev_url = prev as CFURLRef;
                    CFURLStopAccessingSecurityScopedResource(prev_url);
                    CFRelease(prev_url as CFTypeRef);
                }
            } else {
                CFURLStopAccessingSecurityScopedResource(cf_url);
                CFRelease(cf_url as CFTypeRef);
                return Err("active bookmark mutex poisoned".to_string());
            }
            Ok(refreshed)
        }
    }
}

pub fn persist_mas_adk_bookmark(
    app_handle: &tauri::AppHandle,
    adk_path: &str,
) -> Result<bool, String> {
    let trimmed = adk_path.trim();
    if trimmed.is_empty() {
        return Err("adk_path is empty".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        use base64::Engine as _;
        let path = Path::new(trimmed);
        let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let bytes = macos_bookmarks::create_security_scoped_bookmark(&canonical)?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let store_path = bookmark_store_path(app_handle)?;
        let mut store = load_bookmark_store(&store_path);
        store.insert(canonical.to_string_lossy().to_string(), encoded);
        save_bookmark_store(&store_path, &store)?;
        Ok(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app_handle, trimmed);
        Ok(false)
    }
}

#[tauri::command]
pub fn save_mas_adk_bookmark(
    app_handle: tauri::AppHandle,
    adk_path: String,
) -> Result<bool, String> {
    persist_mas_adk_bookmark(&app_handle, &adk_path)
}

pub fn restore_mas_adk_bookmarks(app_handle: &tauri::AppHandle) -> usize {
    #[cfg(target_os = "macos")]
    {
        use base64::Engine as _;
        let Ok(store_path) = bookmark_store_path(app_handle) else {
            return 0;
        };
        let mut store = load_bookmark_store(&store_path);
        if store.is_empty() {
            return 0;
        }
        let mut restored = 0usize;
        let mut updates: Vec<(String, String)> = Vec::new();
        for (key, b64) in &store {
            let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64.trim()) else {
                continue;
            };
            if let Ok(refreshed) = macos_bookmarks::resolve_and_start_security_scoped_bookmark(key, &bytes) {
                restored += 1;
                if let Some(new_bytes) = refreshed {
                    updates.push((
                        key.clone(),
                        base64::engine::general_purpose::STANDARD.encode(new_bytes),
                    ));
                }
            }
        }
        if !updates.is_empty() {
            for (k, v) in updates {
                store.insert(k, v);
            }
            let _ = save_bookmark_store(&store_path, &store);
        }
        restored
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app_handle;
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "naia-mas-adk-ipc-{}-{}-{}",
            tag,
            std::process::id(),
            FACT_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn knowledge_store_markdown_enforces_kb_boundaries() {
        let adk = temp_dir("kb_boundary");
        let adk_str = adk.to_string_lossy().to_string();

        // Allowed: inside knowledge/
        let ok_res = knowledge_store_markdown(
            adk_str.clone(),
            "knowledge/notes/hello.md".to_string(),
            "# Hello".to_string(),
        );
        assert_eq!(ok_res.unwrap(), "knowledge/notes/hello.md");
        assert_eq!(
            fs::read_to_string(adk.join("knowledge/notes/hello.md")).unwrap(),
            "# Hello"
        );

        // Rejected: arbitrary paths outside knowledge/
        for forbidden in [
            "SOUL.md",
            "naia-settings/memory/store.json",
            ".naia-bridge-config.json",
            "knowledge",
            "knowledge/../escape.md",
        ] {
            let err = knowledge_store_markdown(
                adk_str.clone(),
                forbidden.to_string(),
                "bad".to_string(),
            );
            assert!(err.is_err(), "expected {forbidden} to be rejected");
        }

        // Allowed: explicitly listed knowledge.json sources[] directory
        fs::create_dir_all(adk.join("naia-settings")).unwrap();
        fs::write(
            adk.join("naia-settings/knowledge.json"),
            r#"{"sources": ["docs", {"path": "wiki"}, "."]}"#,
        )
        .unwrap();

        assert!(knowledge_store_markdown(
            adk_str.clone(),
            "docs/guide.md".to_string(),
            "# Guide".to_string(),
        )
        .is_ok());
        assert!(knowledge_store_markdown(
            adk_str.clone(),
            "wiki/index.md".to_string(),
            "# Wiki".to_string(),
        )
        .is_ok());
        // "." in sources[] must NOT open the ADK root
        assert!(knowledge_store_markdown(
            adk_str.clone(),
            "SOUL.md".to_string(),
            "nope".to_string(),
        )
        .is_err());

        fs::remove_dir_all(&adk).unwrap();
    }

    #[test]
    fn bookmark_store_persists_and_reloads_atomically() {
        let dir = temp_dir("bookmarks");
        let store_path = dir.join(MAS_BOOKMARKS_FILE);
        assert!(load_bookmark_store(&store_path).is_empty());

        let mut store = BTreeMap::new();
        store.insert("/Users/test/naia-adk".to_string(), "Ym9va21hcms=".to_string());
        save_bookmark_store(&store_path, &store).unwrap();

        let reloaded = load_bookmark_store(&store_path);
        assert_eq!(reloaded, store);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn adk_write_file_jails_writes_inside_adk_path() {
        let adk = temp_dir("adk_write");
        let adk_str = adk.to_string_lossy().to_string();

        let res = adk_write_file(
            adk_str.clone(),
            ".naia/compaction-state.json".to_string(),
            r#"{"version":1}"#.to_string(),
        );
        assert_eq!(res.unwrap(), ".naia/compaction-state.json");
        assert_eq!(
            fs::read_to_string(adk.join(".naia/compaction-state.json")).unwrap(),
            r#"{"version":1}"#
        );

        assert!(adk_write_file(
            adk_str.clone(),
            "../escape.txt".to_string(),
            "bad".to_string(),
        )
        .is_err());
        assert!(adk_write_file(
            adk_str.clone(),
            "/tmp/escape.txt".to_string(),
            "bad".to_string(),
        )
        .is_err());

        fs::remove_dir_all(&adk).unwrap();
    }

    #[test]
    fn external_configured_knowledge_dir_is_permitted_while_unconfigured_is_rejected() {
        let adk = temp_dir("ext_kb_adk");
        let ext_allowed = temp_dir("ext_kb_allowed");
        let ext_denied = temp_dir("ext_kb_denied");

        fs::write(ext_allowed.join("note.md"), "# External Note").unwrap();
        fs::write(ext_denied.join("secret.md"), "# Secret").unwrap();

        let adk_str = adk.to_string_lossy().to_string();
        let ext_allowed_canon = fs::canonicalize(&ext_allowed).unwrap();
        let ext_denied_canon = fs::canonicalize(&ext_denied).unwrap();

        fs::create_dir_all(adk.join("naia-settings")).unwrap();
        fs::write(
            adk.join("naia-settings/knowledge.json"),
            json!({
                "version": 1,
                "scope": "default",
                "sources": [{ "path": ext_allowed_canon.to_string_lossy() }]
            })
            .to_string(),
        )
        .unwrap();

        // 1. knowledge_read_sources includes external configured file
        let sources = knowledge_read_sources(adk_str.clone()).unwrap();
        let expected_note = normalize_abs_path_string(&ext_allowed_canon.join("note.md"));
        assert!(
            sources.contains(&expected_note),
            "expected {expected_note} in {sources:?}"
        );

        // 2. adk_read_file allows reading external configured file, rejects unconfigured & traversal
        let content = adk_read_file(adk_str.clone(), expected_note.clone()).unwrap();
        assert_eq!(content.as_deref(), Some("# External Note"));

        let denied_file = normalize_abs_path_string(&ext_denied_canon.join("secret.md"));
        assert!(adk_read_file(adk_str.clone(), denied_file).is_err());

        let traversal_file = format!(
            "{}/../{}/secret.md",
            normalize_abs_path_string(&ext_allowed_canon),
            ext_denied_canon.file_name().unwrap().to_string_lossy()
        );
        assert!(adk_read_file(adk_str.clone(), traversal_file).is_err());

        // 3. knowledge_store_markdown allows writing into external configured dir, rejects unconfigured
        let new_ext_note = normalize_abs_path_string(&ext_allowed_canon.join("added.md"));
        assert!(knowledge_store_markdown(
            adk_str.clone(),
            new_ext_note.clone(),
            "# Added".to_string(),
        )
        .is_ok());
        assert_eq!(
            fs::read_to_string(ext_allowed_canon.join("added.md")).unwrap(),
            "# Added"
        );

        let denied_write = normalize_abs_path_string(&ext_denied_canon.join("bad.md"));
        assert!(knowledge_store_markdown(adk_str, denied_write, "nope".to_string()).is_err());

        fs::remove_dir_all(&adk).unwrap();
        fs::remove_dir_all(&ext_allowed).unwrap();
        fs::remove_dir_all(&ext_denied).unwrap();
    }

    #[test]
    fn adk_binary_base64_roundtrip_and_remove_jail() {
        use base64::Engine as _;
        let adk = temp_dir("bin_and_rm");
        let outside = temp_dir("bin_outside");
        let adk_str = adk.to_string_lossy().to_string();

        // Arbitrary binary bytes (ZIP/XLSX/HWPX magic + invalid UTF-8 sequences)
        let raw_bytes: Vec<u8> = vec![0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0x80, 0x9f, 0xc0];
        let encoded = base64::engine::general_purpose::STANDARD.encode(&raw_bytes);

        let written = adk_write_file_base64(
            adk_str.clone(),
            "work/report.xlsx".to_string(),
            encoded.clone(),
        )
        .unwrap();
        assert_eq!(written, "work/report.xlsx");

        let read_back = adk_read_file_base64(adk_str.clone(), "work/report.xlsx".to_string())
            .unwrap()
            .unwrap();
        assert_eq!(read_back, encoded);
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&read_back)
            .unwrap();
        assert_eq!(decoded, raw_bytes);

        // Missing file returns Ok(None)
        assert_eq!(
            adk_read_file_base64(adk_str.clone(), "work/missing.xlsx".to_string()).unwrap(),
            None
        );

        // Reject root deletion & path traversal
        assert!(adk_remove_dir(adk_str.clone(), "".to_string()).is_err());
        assert!(adk_remove_dir(adk_str.clone(), ".".to_string()).is_err());
        assert!(adk_remove_dir(adk_str.clone(), "../".to_string()).is_err());
        assert!(adk_remove_file(adk_str.clone(), ".".to_string()).is_err());
        assert!(adk_remove_file(adk_str.clone(), "../escape.bin".to_string()).is_err());

        // Reject symlink escape on unix
        #[cfg(unix)]
        {
            fs::write(outside.join("secret.bin"), b"secret").unwrap();
            std::os::unix::fs::symlink(&outside, adk.join("escape_link")).unwrap();
            assert!(adk_read_file_base64(
                adk_str.clone(),
                "escape_link/secret.bin".to_string()
            )
            .is_err());
            assert!(adk_write_file_base64(
                adk_str.clone(),
                "escape_link/pwn.bin".to_string(),
                encoded.clone(),
            )
            .is_err());
            assert!(adk_remove_dir(adk_str.clone(), "escape_link".to_string()).is_err());
            assert!(adk_remove_file(adk_str.clone(), "escape_link/secret.bin".to_string()).is_err());
            // Ensure outside directory is untouched
            assert!(outside.join("secret.bin").exists());
        }

        // Remove file & idempotent second remove
        assert_eq!(
            adk_remove_file(adk_str.clone(), "work/report.xlsx".to_string()).unwrap(),
            true
        );
        assert!(!adk.join("work/report.xlsx").exists());
        assert_eq!(
            adk_remove_file(adk_str.clone(), "work/report.xlsx".to_string()).unwrap(),
            false
        );

        // Remove nested dir & idempotent second remove
        adk_write_file_base64(adk_str.clone(), "work/sub/a.bin".to_string(), encoded).unwrap();
        assert_eq!(
            adk_remove_dir(adk_str.clone(), "work".to_string()).unwrap(),
            true
        );
        assert!(!adk.join("work").exists());
        assert_eq!(
            adk_remove_dir(adk_str.clone(), "work".to_string()).unwrap(),
            false
        );

        fs::remove_dir_all(&adk).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn append_conversation_messages_enforces_max_conv_bytes_and_writes_atomically() {
        let adk = temp_dir("conv_cap");
        let adk_str = adk.to_string_lossy().to_string();

        let count = append_conversation_messages(
            adk_str.clone(),
            "sess-1".to_string(),
            vec!["{\"role\":\"user\",\"text\":\"hi\"}".to_string()],
        )
        .unwrap();
        assert_eq!(count, 1);

        let oversized = "x".repeat(MAX_CONV_BYTES);
        let err = append_conversation_messages(
            adk_str.clone(),
            "sess-1".to_string(),
            vec![oversized],
        )
        .unwrap_err();
        assert!(err.contains("exceeds max size"));

        // Existing content must remain intact after rejected oversized append
        let saved = fs::read_to_string(adk.join("conversations/sess-1.jsonl")).unwrap();
        assert_eq!(saved, "{\"role\":\"user\",\"text\":\"hi\"}\n");

        fs::remove_dir_all(&adk).unwrap();
    }

    #[test]
    fn adk_file_ipc_rejects_knowledge_json_mutation() {
        use base64::Engine as _;
        let adk = temp_dir("protect_kb_cfg");
        let adk_str = adk.to_string_lossy().to_string();
        fs::create_dir_all(adk.join("naia-settings")).unwrap();
        fs::write(adk.join("naia-settings/knowledge.json"), r#"{"sources":[]}"#).unwrap();

        let b64 = base64::engine::general_purpose::STANDARD.encode(b"{}");
        for variant in [
            "naia-settings/knowledge.json",
            "./naia-settings/knowledge.json",
            "NAIA-SETTINGS\\Knowledge.JSON",
            "naia-settings//knowledge.json",
        ] {
            assert!(
                adk_write_file(adk_str.clone(), variant.to_string(), "{}".to_string()).is_err(),
                "adk_write_file must reject {variant}"
            );
            assert!(
                adk_write_file_base64(adk_str.clone(), variant.to_string(), b64.clone()).is_err(),
                "adk_write_file_base64 must reject {variant}"
            );
            assert!(
                adk_remove_file(adk_str.clone(), variant.to_string()).is_err(),
                "adk_remove_file must reject {variant}"
            );
        }
        assert!(adk_remove_dir(adk_str.clone(), "naia-settings".to_string()).is_err());
        assert_eq!(
            fs::read_to_string(adk.join("naia-settings/knowledge.json")).unwrap(),
            r#"{"sources":[]}"#
        );

        fs::remove_dir_all(&adk).unwrap();
    }

    #[test]
    fn naia_bridge_config_roundtrip_and_legacy_defaults() {
        let adk = temp_dir("bridge_cfg");
        let adk_str = adk.to_string_lossy().to_string();

        // Legacy JSON without new fields deserializes with safe defaults
        fs::write(
            adk.join(".naia-bridge-config.json"),
            r#"{"base_url":"http://127.0.0.1:3940","transport_mode":"http"}"#,
        )
        .unwrap();
        let legacy = naia_bridge_get_config(adk_str.clone()).unwrap();
        assert_eq!(legacy.base_url.as_deref(), Some("http://127.0.0.1:3940"));
        assert!(legacy.workspace_allow.is_empty());
        assert!(!legacy.allow_exec);
        assert!(!legacy.allow_browser);

        // Full payload roundtrips cleanly
        let updated = NaiaBridgeConfigPayload {
            base_url: Some("http://127.0.0.1:41234".to_string()),
            transport_mode: Some("relay".to_string()),
            relay_url: Some("wss://api.naia.land/relay".to_string()),
            bridge_id: Some("br_test1234".to_string()),
            workspace_allow: vec!["/tmp/ws".to_string()],
            allow_exec: true,
            allow_browser: true,
        };
        assert!(naia_bridge_set_config(adk_str.clone(), updated.clone()).unwrap());
        let reloaded = naia_bridge_get_config(adk_str).unwrap();
        assert_eq!(reloaded, updated);

        fs::remove_dir_all(&adk).unwrap();
    }
}
