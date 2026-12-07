//! Native `{adkPath}` IPC commands for MAS Web+Bridge core (Spec v3.0 §2.9 #2)
//! and `naia-bridge` config persistence IPC (`naia_bridge_{get,set}_config`).
//! All filesystem operations enforce a strict relative-path jail inside `adk_path`.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path, PathBuf};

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
pub fn memory_save_fact(adk_path: String, fact: String, namespace: Option<String>) -> Result<String, String> {
    let ns = namespace.unwrap_or_else(|| "default".to_string());
    let safe_ns: String = ns
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let filename = format!(
        "memory/facts/{}.md",
        if safe_ns.is_empty() { "default" } else { &safe_ns }
    );
    let target = resolve_jailed_path(&adk_path, &filename)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut existing = fs::read_to_string(&target).unwrap_or_default();
    if !existing.is_empty() && !existing.ends_with('\n') {
        existing.push('\n');
    }
    existing.push_str(&format!("- {}\n", fact.trim()));
    fs::write(&target, existing).map_err(|e| e.to_string())?;
    Ok(filename)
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

#[tauri::command]
pub fn knowledge_read_sources(adk_path: String) -> Result<Vec<String>, String> {
    adk_list_dir(adk_path, Some("knowledge".to_string()))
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
