//! Native `{adkPath}` IPC commands for MAS Web+Bridge core (Spec v3.0 §2.9 #2)
//! and `naia-bridge` config persistence IPC (`naia_bridge_{get,set}_config`).
//! All filesystem operations enforce a strict relative-path jail inside `adk_path`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static FACT_SEQ: AtomicU64 = AtomicU64::new(1);

const MEMORY_STORE_REL_PATH: &str = "naia-settings/memory/store.json";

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

fn atomic_write_file(target: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let seq = FACT_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = target.with_extension(format!("tmp.{}.{seq}", std::process::id()));
    fs::write(&tmp, content).map_err(|e| e.to_string())?;
    if let Err(rename_err) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        fs::write(target, content).map_err(|e| format!("{rename_err}; fallback write failed: {e}"))?;
    }
    Ok(())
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
    if let Ok(existing) = fs::canonicalize(&target) {
        if !existing.starts_with(&canonical_base) {
            return Err("symlink escape forbidden".to_string());
        }
    }
    Ok(target)
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct NaiaBridgeConfigPayload {
    pub base_url: Option<String>,
    pub transport_mode: Option<String>,
    pub relay_url: Option<String>,
    pub bridge_id: Option<String>,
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

#[tauri::command]
pub fn knowledge_store_markdown(adk_path: String, rel_path: String, markdown: String) -> Result<String, String> {
    let target = resolve_jailed_path(&adk_path, &rel_path)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&target, markdown).map_err(|e| e.to_string())?;
    Ok(rel_path)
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
    let target = resolve_jailed_path(&adk_path, &rel_path)?;
    if !target.exists() {
        return Ok(None);
    }
    fs::read_to_string(&target).map(Some).map_err(|e| e.to_string())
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
                        if !canonical_src.starts_with(&canonical_base) {
                            continue;
                        }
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
    let mut existing = fs::read_to_string(&target).unwrap_or_default();
    for line in &lines {
        existing.push_str(line);
        if !line.ends_with('\n') {
            existing.push('\n');
        }
    }
    fs::write(&target, existing).map_err(|e| e.to_string())?;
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
    fs::write(&target, json).map_err(|e| e.to_string())?;
    Ok(true)
}
