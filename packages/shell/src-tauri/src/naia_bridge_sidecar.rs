//! `naia-bridge` embedded sidecar launcher and lifecycle manager [M8, H6].
//!
//! Spawns `naia-bridge` with a fixed argv array (`--host 127.0.0.1 --port 0
//! --print-ready-json --state-dir <dir>`), parses the single-line ready JSON
//! from stdout, and shuts down cleanly via stdin EOF (falling back to kill+wait
//! to guarantee zero orphan processes).
//!
//! Security note: raw `pairingCode` values are never logged or persisted to
//! disk; they are returned once in the `start()` IPC response only.

use std::io::{BufRead, BufReader, Read};
use std::net::IpAddr;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::distribution::{self, Channel};

#[cfg(windows)]
pub const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(45);
#[cfg(not(windows))]
pub const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(20);
const STOP_GRACE_TIMEOUT: Duration = Duration::from_secs(2);
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(20);
const MAX_READY_LINE_BYTES: u64 = 8192;
const MAX_STARTUP_STDERR_BYTES: usize = 4096;
const STDERR_DRAIN_WAIT: Duration = Duration::from_millis(150);

fn strip_win_verbatim_prefix(raw: String) -> String {
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw
    }
}

fn normalize_host_path(path: PathBuf) -> String {
    let resolved = dunce::canonicalize(&path)
        .unwrap_or_else(|_| dunce::simplified(&path).to_path_buf());
    strip_win_verbatim_prefix(resolved.to_string_lossy().to_string())
}

/// Returns `true` when compiled for the DEV instance (`Naia-dev` / DEV gateway).
pub fn is_dev_instance() -> bool {
    matches!(option_env!("NAIA_INSTALLER_INSTANCE"), Some("dev"))
        || matches!(
            option_env!("VITE_NAIA_USE_DEV_GATEWAY"),
            Some("1") | Some("true")
        )
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SidecarReadyPayload {
    pub r#type: String,
    pub host: String,
    pub port: u16,
    #[serde(rename = "pairingCode")]
    pub pairing_code: String,
    #[serde(rename = "bridgeId", default)]
    pub bridge_id: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SidecarStateSnapshot {
    pub running: bool,
    pub mode: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub pairing_code: Option<String>,
    #[serde(rename = "bridgeId")]
    pub bridge_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct SidecarLaunchConfig {
    pub channel: Channel,
    pub node_bin: String,
    pub entry_script: String,
    pub state_dir: String,
    pub ready_timeout: Duration,
    pub workspace_allow: Option<Vec<String>>,
    pub allow_exec: Option<bool>,
    pub allow_browser: Option<bool>,
    pub relay_url: Option<String>,
    pub dev_mode: bool,
    pub local_voice_url: Option<String>,
    pub local_voice_token: Option<String>,
}

impl std::fmt::Debug for SidecarLaunchConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SidecarLaunchConfig")
            .field("channel", &self.channel)
            .field("node_bin", &self.node_bin)
            .field("entry_script", &self.entry_script)
            .field("state_dir", &self.state_dir)
            .field("ready_timeout", &self.ready_timeout)
            .field("workspace_allow", &self.workspace_allow)
            .field("allow_exec", &self.allow_exec)
            .field("allow_browser", &self.allow_browser)
            .field("relay_url", &self.relay_url)
            .field("dev_mode", &self.dev_mode)
            .field("local_voice_url", &self.local_voice_url)
            .field(
                "local_voice_token",
                &self.local_voice_token.as_ref().map(|_| "[REDACTED]"),
            )
            .finish()
    }
}

fn is_loopback_host(host: &str) -> bool {
    let trimmed = host.trim();
    if trimmed.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let bare = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    bare.parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

/// Parses and validates the first-line ready JSON emitted by `naia-bridge --print-ready-json`.
///
/// Validates `type == "ready"`, `port > 0`, loopback-only `host`, and a 6-digit
/// numeric `pairingCode`. Never echoes raw `pairingCode` in error messages.
pub fn parse_ready_json(line: &str) -> Result<SidecarReadyPayload, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Err("empty ready JSON line from naia-bridge sidecar".to_string());
    }
    let payload: SidecarReadyPayload = serde_json::from_str(trimmed)
        .map_err(|_| "invalid ready JSON payload from naia-bridge sidecar".to_string())?;

    if payload.r#type != "ready" {
        return Err(format!(
            "unexpected naia-bridge ready payload type: {}",
            payload.r#type
        ));
    }
    if payload.port == 0 {
        return Err("naia-bridge ready payload reported port 0".to_string());
    }
    if !is_loopback_host(&payload.host) {
        return Err(format!(
            "naia-bridge ready payload rejected non-loopback host: {}",
            payload.host
        ));
    }
    if payload.pairing_code.len() != 6
        || !payload.pairing_code.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("naia-bridge ready payload has invalid 6-digit pairingCode".to_string());
    }

    Ok(payload)
}

fn resolve_loopback_voice_env(
    url: Option<&str>,
    token: Option<&str>,
) -> Vec<(&'static str, String)> {
    let Some(raw_url) = url.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return Vec::new();
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return Vec::new();
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Vec::new();
    }
    let Some(host) = parsed.host_str() else {
        return Vec::new();
    };
    if !is_loopback_host(host) {
        return Vec::new();
    }
    let origin = parsed.origin().ascii_serialization();
    if origin.is_empty() || origin == "null" {
        return Vec::new();
    }
    let mut env_vars = vec![("NAIA_LOCAL_VOICE_URL", origin)];
    if let Some(tok) = token.map(str::trim).filter(|s| !s.is_empty()) {
        env_vars.push(("NAIA_LOCAL_VOICE_TOKEN", tok.to_string()));
    }
    env_vars
}

#[derive(Clone, PartialEq, Eq)]
struct EffectiveSidecarFlags {
    workspace_allow: Vec<String>,
    allow_exec: bool,
    allow_browser: bool,
    relay_url: Option<String>,
    dev_mode: bool,
    local_voice_env: Vec<(&'static str, String)>,
}

impl std::fmt::Debug for EffectiveSidecarFlags {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let redacted_env: Vec<(&'static str, &str)> = self
            .local_voice_env
            .iter()
            .map(|(k, v)| {
                if *k == "NAIA_LOCAL_VOICE_TOKEN" {
                    (*k, "[REDACTED]")
                } else {
                    (*k, v.as_str())
                }
            })
            .collect();
        f.debug_struct("EffectiveSidecarFlags")
            .field("workspace_allow", &self.workspace_allow)
            .field("allow_exec", &self.allow_exec)
            .field("allow_browser", &self.allow_browser)
            .field("relay_url", &self.relay_url)
            .field("dev_mode", &self.dev_mode)
            .field("local_voice_env", &redacted_env)
            .finish()
    }
}

impl EffectiveSidecarFlags {
    fn from_config(cfg: &SidecarLaunchConfig) -> Self {
        let workspace_allow = cfg
            .workspace_allow
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        let allow_exec = cfg.allow_exec == Some(true);
        let allow_browser = cfg.allow_browser == Some(true);
        let relay_url = cfg
            .relay_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let local_voice_env = resolve_loopback_voice_env(
            cfg.local_voice_url.as_deref(),
            cfg.local_voice_token.as_deref(),
        );
        Self {
            workspace_allow,
            allow_exec,
            allow_browser,
            relay_url,
            dev_mode: cfg.dev_mode,
            local_voice_env,
        }
    }
}

struct RunningSidecar {
    child: Child,
    stdin: Option<ChildStdin>,
    host: String,
    port: u16,
    pairing_code: String,
    bridge_id: Option<String>,
    flags: EffectiveSidecarFlags,
}

#[derive(Default)]
pub struct NaiaBridgeSidecarManager {
    running: Option<RunningSidecar>,
    last_error: Option<String>,
    starting: bool,
    start_generation: u64,
}

fn env_no_relay_enabled() -> bool {
    matches!(
        std::env::var("NAIA_BRIDGE_NO_RELAY").as_deref(),
        Ok("1") | Ok("true")
    )
}

fn build_sidecar_argv(cfg: &SidecarLaunchConfig) -> Result<Vec<String>, String> {
    build_sidecar_argv_with_no_relay(cfg, env_no_relay_enabled())
}

fn build_sidecar_argv_with_no_relay(
    cfg: &SidecarLaunchConfig,
    no_relay: bool,
) -> Result<Vec<String>, String> {
    let mut argv = vec![
        cfg.entry_script.clone(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--port".to_string(),
        "0".to_string(),
        "--print-ready-json".to_string(),
        "--require-approval".to_string(),
        "--state-dir".to_string(),
        cfg.state_dir.clone(),
    ];

    let mut workspaces: Vec<String> = cfg
        .workspace_allow
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();

    if workspaces.is_empty() {
        let default_workspace = PathBuf::from(&cfg.state_dir).join("workspace");
        std::fs::create_dir_all(&default_workspace).map_err(|err| {
            format!(
                "failed to create default naia-bridge workspace directory: {err}"
            )
        })?;
        workspaces.push(strip_win_verbatim_prefix(
            dunce::simplified(&default_workspace)
                .to_string_lossy()
                .to_string(),
        ));
    }

    for dir in workspaces {
        argv.push("--workspace-allow".to_string());
        argv.push(dir);
    }

    if cfg.allow_exec == Some(true) {
        argv.push("--allow-exec".to_string());
    }

    if cfg.allow_browser == Some(true) {
        argv.push("--allow-browser".to_string());
    }

    if cfg.dev_mode {
        argv.push("--dev".to_string());
    }

    if no_relay {
        argv.push("--no-relay".to_string());
    } else if let Some(relay) = cfg
        .relay_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--relay-url".to_string());
        argv.push(relay.to_string());
    }

    Ok(argv)
}

fn redact_after_marker(text: &str, marker: &str, case_insensitive: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let marker_lower = marker.to_ascii_lowercase();
    while !rest.is_empty() {
        let found = if case_insensitive {
            rest.to_ascii_lowercase().find(&marker_lower)
        } else {
            rest.find(marker)
        };
        let Some(idx) = found else {
            out.push_str(rest);
            break;
        };
        let after_idx = idx + marker.len();
        out.push_str(&rest[..after_idx]);
        let tail = &rest[after_idx..];
        let sep_len = tail
            .bytes()
            .take_while(|b| matches!(b, b' ' | b'\t' | b':' | b'=' | b'"' | b'\''))
            .count();
        out.push_str(&tail[..sep_len]);
        let val_tail = &tail[sep_len..];
        let val_len = val_tail
            .bytes()
            .take_while(|b| {
                !b.is_ascii_whitespace() && !matches!(b, b'"' | b'\'' | b',' | b'}' | b')' | b';')
            })
            .count();
        if val_len > 0 {
            out.push_str("[REDACTED]");
            rest = &val_tail[val_len..];
        } else {
            rest = val_tail;
        }
    }
    out
}

fn sanitize_stderr_excerpt(raw: &[u8]) -> Option<String> {
    let lossy = String::from_utf8_lossy(raw);
    let trimmed = lossy.trim();
    if trimmed.is_empty() {
        return None;
    }
    let redacted = redact_after_marker(trimmed, "Bearer ", true);
    let redacted = redact_after_marker(&redacted, "pairingCode", true);
    let redacted = redact_after_marker(&redacted, "pairing_code", true);
    let redacted = redact_after_marker(&redacted, "local_access_token", true);
    let redacted = redact_after_marker(&redacted, "NAIA_LOCAL_VOICE_TOKEN", false);
    Some(redacted)
}

struct StderrCollector {
    state: Arc<(Mutex<(Vec<u8>, bool)>, Condvar)>,
}

impl StderrCollector {
    fn spawn(stderr: std::process::ChildStderr) -> Self {
        let state = Arc::new((Mutex::new((Vec::new(), false)), Condvar::new()));
        let state_bg = Arc::clone(&state);
        thread::spawn(move || {
            let mut reader = stderr;
            let mut chunk = [0u8; 1024];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let (lock, _) = &*state_bg;
                        let mut guard = match lock.lock() {
                            Ok(g) => g,
                            Err(poisoned) => poisoned.into_inner(),
                        };
                        if guard.0.len() < MAX_STARTUP_STDERR_BYTES {
                            let remaining = MAX_STARTUP_STDERR_BYTES - guard.0.len();
                            let to_copy = n.min(remaining);
                            guard.0.extend_from_slice(&chunk[..to_copy]);
                        }
                        // Continue draining and discarding excess so child never blocks on stderr.
                    }
                }
            }
            let (lock, cvar) = &*state_bg;
            let mut guard = match lock.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.1 = true;
            cvar.notify_all();
        });
        Self { state }
    }

    fn take_excerpt(&self) -> Option<String> {
        let (lock, cvar) = &*self.state;
        let guard = match lock.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let guard = if guard.1 {
            guard
        } else {
            match cvar.wait_timeout_while(guard, STDERR_DRAIN_WAIT, |s| !s.1) {
                Ok((g, _)) => g,
                Err(poisoned) => poisoned.into_inner().0,
            }
        };
        sanitize_stderr_excerpt(&guard.0)
    }
}

fn append_stderr_excerpt(base_err: String, stderr: Option<&StderrCollector>) -> String {
    match stderr.and_then(StderrCollector::take_excerpt) {
        Some(excerpt) if !excerpt.is_empty() => format!("{base_err}; stderr: {excerpt}"),
        _ => base_err,
    }
}

fn spawn_and_wait_for_ready(
    cfg: &SidecarLaunchConfig,
) -> Result<(RunningSidecar, SidecarReadyPayload), String> {
    let argv = build_sidecar_argv(cfg)?;

    let mut command = Command::new(&cfg.node_bin);
    command
        .args(&argv)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_remove("NAIA_LOCAL_VOICE_URL")
        .env_remove("NAIA_LOCAL_VOICE_TOKEN");
    for (key, value) in resolve_loopback_voice_env(
        cfg.local_voice_url.as_deref(),
        cfg.local_voice_token.as_deref(),
    ) {
        command.env(key, value);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|err| format!("failed to spawn naia-bridge sidecar: {err}"))?;

    let stderr_collector = child.stderr.take().map(StderrCollector::spawn);
    let stdin = child.stdin.take();
    let stdout = match child.stdout.take() {
        Some(out) => out,
        None => {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(append_stderr_excerpt(
                "failed to capture naia-bridge sidecar stdout".to_string(),
                stderr_collector.as_ref(),
            ));
        }
    };

    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout.take(MAX_READY_LINE_BYTES));
        let mut line = String::new();
        let res = match reader.read_line(&mut line) {
            Ok(0) => Err("naia-bridge sidecar exited before emitting ready JSON".to_string()),
            Ok(_) => Ok(line),
            Err(err) => Err(format!("failed reading naia-bridge sidecar stdout: {err}")),
        };
        let _ = tx.send(res);
    });

    let timeout = if cfg.ready_timeout.is_zero() {
        DEFAULT_READY_TIMEOUT
    } else {
        cfg.ready_timeout
    };

    let ready_line = match rx.recv_timeout(timeout) {
        Ok(Ok(line)) => line,
        Ok(Err(err)) => {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(append_stderr_excerpt(err, stderr_collector.as_ref()));
        }
        Err(_) => {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(append_stderr_excerpt(
                format!(
                    "timed out waiting for naia-bridge ready JSON after {}ms",
                    timeout.as_millis()
                ),
                stderr_collector.as_ref(),
            ));
        }
    };

    let payload = match parse_ready_json(&ready_line) {
        Ok(p) => p,
        Err(err) => {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(append_stderr_excerpt(err, stderr_collector.as_ref()));
        }
    };

    let running = RunningSidecar {
        child,
        stdin,
        host: payload.host.clone(),
        port: payload.port,
        pairing_code: payload.pairing_code.clone(),
        bridge_id: payload.bridge_id.clone(),
        flags: EffectiveSidecarFlags::from_config(cfg),
    };
    Ok((running, payload))
}

fn lock_mutex(
    mutex: &Mutex<NaiaBridgeSidecarManager>,
) -> std::sync::MutexGuard<'_, NaiaBridgeSidecarManager> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

impl NaiaBridgeSidecarManager {
    pub fn new() -> Self {
        Self::default()
    }

    fn refresh_running(&mut self) {
        let exited = match self.running.as_mut() {
            Some(active) => match active.child.try_wait() {
                Ok(Some(_)) | Err(_) => true,
                Ok(None) => false,
            },
            None => false,
        };
        if exited {
            self.running = None;
        }
    }

    fn prepare_start(
        &mut self,
        cfg: &SidecarLaunchConfig,
        force_restart: bool,
    ) -> Result<Option<SidecarStateSnapshot>, String> {
        if !cfg.channel.supports_embedded_naia_bridge() {
            let msg = match cfg.channel {
                Channel::MacAppStore => {
                    "external_loopback_required: macOS App Store sandbox uses user-launched naia-bridge on 127.0.0.1"
                }
                _ => {
                    "external_loopback_required: distribution channel does not support embedded naia-bridge"
                }
            };
            self.last_error = Some(msg.to_string());
            return Err(msg.to_string());
        }

        self.refresh_running();
        let requested_flags = EffectiveSidecarFlags::from_config(cfg);
        let needs_restart = if let Some(active) = &self.running {
            if !force_restart && active.flags == requested_flags {
                return Ok(Some(SidecarStateSnapshot {
                    running: true,
                    mode: "embedded".to_string(),
                    host: Some(active.host.clone()),
                    port: Some(active.port),
                    pairing_code: Some(active.pairing_code.clone()),
                    bridge_id: active.bridge_id.clone(),
                    error: None,
                }));
            }
            true
        } else {
            false
        };
        if needs_restart {
            // Requested launch flags changed or force_restart requested; stop the running sidecar so a fresh one spawns [R15-M2, R13-B7].
            self.stop()?;
        }

        if self.starting {
            return Err("naia-bridge sidecar is already starting".to_string());
        }

        if cfg.node_bin.trim().is_empty()
            || cfg.entry_script.trim().is_empty()
            || cfg.state_dir.trim().is_empty()
        {
            let msg = "invalid sidecar launch config: node_bin, entry_script, and state_dir are required".to_string();
            self.last_error = Some(msg.clone());
            return Err(msg);
        }

        Ok(None)
    }

    /// Starts the sidecar while releasing `mutex` across process spawn and the
    /// ready-JSON wait (`DEFAULT_READY_TIMEOUT`: 45s on Windows, 20s elsewhere)
    /// so concurrent `status()`/`stop()` IPC calls are never blocked.
    pub fn start_locked(
        mutex: &Mutex<NaiaBridgeSidecarManager>,
        cfg: SidecarLaunchConfig,
    ) -> Result<SidecarStateSnapshot, String> {
        Self::start_locked_with_force_restart(mutex, cfg, false)
    }

    pub fn start_locked_with_force_restart(
        mutex: &Mutex<NaiaBridgeSidecarManager>,
        cfg: SidecarLaunchConfig,
        force_restart: bool,
    ) -> Result<SidecarStateSnapshot, String> {
        let generation = {
            let mut mgr = lock_mutex(mutex);
            if let Some(existing) = mgr.prepare_start(&cfg, force_restart)? {
                return Ok(existing);
            }
            mgr.starting = true;
            mgr.start_generation = mgr.start_generation.wrapping_add(1);
            mgr.last_error = None;
            mgr.start_generation
        };

        // Spawn and wait for ready JSON WITHOUT holding the global mutex.
        let outcome = spawn_and_wait_for_ready(&cfg);

        let mut mgr = lock_mutex(mutex);
        mgr.starting = false;

        if mgr.start_generation != generation {
            if let Ok((mut spawned, _)) = outcome {
                drop(spawned.stdin.take());
                let _ = spawned.child.kill();
                let _ = spawned.child.wait();
            }
            let msg = "naia-bridge sidecar start cancelled by stop".to_string();
            mgr.last_error = Some(msg.clone());
            return Err(msg);
        }

        match outcome {
            Ok((running, payload)) => {
                crate::log_both(&format!("[Naia] node = {}", cfg.node_bin));
                crate::log_both(&format!(
                    "[Naia] naia-bridge sidecar ready @http://{}:{}",
                    payload.host, payload.port
                ));
                mgr.last_error = None;
                mgr.running = Some(running);
                Ok(SidecarStateSnapshot {
                    running: true,
                    mode: "embedded".to_string(),
                    host: Some(payload.host),
                    port: Some(payload.port),
                    pairing_code: Some(payload.pairing_code),
                    bridge_id: payload.bridge_id,
                    error: None,
                })
            }
            Err(err) => {
                mgr.last_error = Some(err.clone());
                Err(err)
            }
        }
    }

    #[cfg(test)]
    pub fn start(&mut self, cfg: SidecarLaunchConfig) -> Result<SidecarStateSnapshot, String> {
        self.start_with_force_restart(cfg, false)
    }

    #[cfg(test)]
    pub fn start_with_force_restart(
        &mut self,
        cfg: SidecarLaunchConfig,
        force_restart: bool,
    ) -> Result<SidecarStateSnapshot, String> {
        if let Some(existing) = self.prepare_start(&cfg, force_restart)? {
            return Ok(existing);
        }

        match spawn_and_wait_for_ready(&cfg) {
            Ok((running, payload)) => {
                self.last_error = None;
                self.running = Some(running);
                Ok(SidecarStateSnapshot {
                    running: true,
                    mode: "embedded".to_string(),
                    host: Some(payload.host),
                    port: Some(payload.port),
                    pairing_code: Some(payload.pairing_code),
                    bridge_id: payload.bridge_id,
                    error: None,
                })
            }
            Err(err) => {
                self.last_error = Some(err.clone());
                Err(err)
            }
        }
    }

    pub fn stop(&mut self) -> Result<(), String> {
        self.start_generation = self.start_generation.wrapping_add(1);
        self.starting = false;
        let Some(mut active) = self.running.take() else {
            return Ok(());
        };

        // Close stdin first to signal clean EOF shutdown [M8].
        drop(active.stdin.take());

        let deadline = Instant::now() + STOP_GRACE_TIMEOUT;
        loop {
            match active.child.try_wait() {
                Ok(Some(_)) => return Ok(()),
                Ok(None) => {
                    if Instant::now() >= deadline {
                        break;
                    }
                    thread::sleep(STOP_POLL_INTERVAL);
                }
                Err(_) => break,
            }
        }

        // Fallback: terminate and verify actual exit via try_wait() [M8].
        let kill_res = active.child.kill();
        let kill_deadline = Instant::now() + STOP_GRACE_TIMEOUT;
        loop {
            match active.child.try_wait() {
                Ok(Some(_)) => return Ok(()),
                Ok(None) => {
                    if Instant::now() >= kill_deadline {
                        return Err(format!(
                            "naia-bridge sidecar (pid {}) is still running after kill",
                            active.child.id()
                        ));
                    }
                    thread::sleep(STOP_POLL_INTERVAL);
                }
                Err(err) => {
                    if let Err(kill_err) = kill_res {
                        return Err(format!(
                            "failed to kill naia-bridge sidecar: {kill_err}; try_wait failed: {err}"
                        ));
                    }
                    return Err(format!(
                        "failed to confirm naia-bridge sidecar exit via try_wait: {err}"
                    ));
                }
            }
        }
    }

    pub fn status(&mut self, channel: Channel) -> SidecarStateSnapshot {
        self.refresh_running();
        if let Some(active) = &self.running {
            return SidecarStateSnapshot {
                running: true,
                mode: "embedded".to_string(),
                host: Some(active.host.clone()),
                port: Some(active.port),
                pairing_code: None,
                bridge_id: active.bridge_id.clone(),
                error: None,
            };
        }

        let mode = if channel.supports_embedded_naia_bridge() {
            "stopped"
        } else {
            "external-loopback"
        };

        SidecarStateSnapshot {
            running: false,
            mode: mode.to_string(),
            host: None,
            port: None,
            pairing_code: None,
            bridge_id: None,
            error: self.last_error.clone(),
        }
    }

    #[cfg(test)]
    pub fn active_pid(&self) -> Option<u32> {
        self.running.as_ref().map(|r| r.child.id())
    }
}

impl Drop for NaiaBridgeSidecarManager {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

static GLOBAL_SIDECAR: OnceLock<Mutex<NaiaBridgeSidecarManager>> = OnceLock::new();

fn global_sidecar() -> &'static Mutex<NaiaBridgeSidecarManager> {
    GLOBAL_SIDECAR.get_or_init(|| Mutex::new(NaiaBridgeSidecarManager::new()))
}

fn lock_sidecar() -> std::sync::MutexGuard<'static, NaiaBridgeSidecarManager> {
    match global_sidecar().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

pub fn stop_global_sidecar() {
    let mut mgr = lock_sidecar();
    let _ = mgr.stop();
}

fn default_state_dir_for_instance(is_dev: bool) -> String {
    let dir_name = if is_dev {
        "naia-bridge-dev"
    } else {
        "naia-bridge"
    };
    if let Ok(xdg) = std::env::var("XDG_STATE_HOME") {
        if !xdg.trim().is_empty() {
            return normalize_host_path(PathBuf::from(xdg).join(dir_name));
        }
    }
    if let Some(local) = dirs::data_local_dir() {
        return normalize_host_path(local.join("naia-shell").join(dir_name));
    }
    normalize_host_path(std::env::temp_dir().join(dir_name))
}

fn default_state_dir() -> String {
    default_state_dir_for_instance(is_dev_instance())
}

const BUNDLED_NODE_FILENAME: &str = if cfg!(windows) { "node.exe" } else { "node" };

fn resolve_default_node_bin_in_dir(dir: &std::path::Path) -> Option<String> {
    let direct = dir.join(BUNDLED_NODE_FILENAME);
    if direct.is_file() {
        return Some(normalize_host_path(direct));
    }
    let nested = dir.join("resources").join(BUNDLED_NODE_FILENAME);
    if nested.is_file() {
        return Some(normalize_host_path(nested));
    }
    #[cfg(target_os = "macos")]
    {
        let resources = dir.join("../Resources").join(BUNDLED_NODE_FILENAME);
        if resources.is_file() {
            return Some(normalize_host_path(resources));
        }
    }
    None
}

fn default_node_bin(resource_dir: Option<&std::path::Path>) -> String {
    if let Some(res_dir) = resource_dir {
        if let Some(bundled) = resolve_default_node_bin_in_dir(res_dir) {
            return bundled;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if let Some(bundled) = resolve_default_node_bin_in_dir(dir) {
                return bundled;
            }
        }
    }
    BUNDLED_NODE_FILENAME.to_string()
}

fn resolve_default_entry_script_in_dir(dir: &std::path::Path) -> Option<String> {
    let direct = dir.join("naia-bridge").join("bin").join("naia-bridge.mjs");
    if direct.is_file() {
        return Some(normalize_host_path(direct));
    }
    let nested = dir
        .join("resources")
        .join("naia-bridge")
        .join("bin")
        .join("naia-bridge.mjs");
    if nested.is_file() {
        return Some(normalize_host_path(nested));
    }
    #[cfg(target_os = "macos")]
    {
        let resources = dir
            .join("../Resources")
            .join("naia-bridge")
            .join("bin")
            .join("naia-bridge.mjs");
        if resources.is_file() {
            return Some(normalize_host_path(resources));
        }
    }
    None
}

fn default_entry_script(resource_dir: Option<&std::path::Path>) -> String {
    if let Some(res_dir) = resource_dir {
        if let Some(bundled) = resolve_default_entry_script_in_dir(res_dir) {
            return bundled;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if let Some(bundled) = resolve_default_entry_script_in_dir(dir) {
                return bundled;
            }
        }
    }
    PathBuf::from("naia-bridge")
        .join("bin")
        .join("naia-bridge.mjs")
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
pub fn naia_bridge_sidecar_status() -> SidecarStateSnapshot {
    let channel = distribution::detect_current_channel();
    let mut mgr = lock_sidecar();
    mgr.status(channel)
}

#[tauri::command]
pub fn naia_bridge_sidecar_start(
    app: tauri::AppHandle,
    node_bin: Option<String>,
    entry_script: Option<String>,
    state_dir: Option<String>,
    workspace_allow: Option<Vec<String>>,
    allow_exec: Option<bool>,
    allow_browser: Option<bool>,
    relay_url: Option<String>,
    force_restart: Option<bool>,
) -> Result<SidecarStateSnapshot, String> {
    let channel = distribution::detect_current_channel();
    let resource_dir = app.path().resource_dir().ok();
    let (local_voice_url, local_voice_token) =
        match crate::active_voxcpm2_loopback_voice(&app) {
            Some((url, token)) => (Some(url), Some(token)),
            None => (None, None),
        };
    let cfg = SidecarLaunchConfig {
        channel,
        node_bin: node_bin
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_node_bin(resource_dir.as_deref())),
        entry_script: entry_script
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_entry_script(resource_dir.as_deref())),
        state_dir: state_dir
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(default_state_dir),
        ready_timeout: DEFAULT_READY_TIMEOUT,
        workspace_allow,
        allow_exec,
        allow_browser,
        relay_url,
        dev_mode: is_dev_instance(),
        local_voice_url,
        local_voice_token,
    };
    NaiaBridgeSidecarManager::start_locked_with_force_restart(
        global_sidecar(),
        cfg,
        force_restart.unwrap_or(false),
    )
}

/// Auto-starts the embedded `naia-bridge` sidecar during Desktop WebCore boot
/// so bundled `node` + `naia-bridge` are ready immediately for zero-latency
/// auto-pairing and installed-binary smoke verification.
pub fn auto_start_sidecar_on_boot(app: &tauri::AppHandle) {
    let channel = distribution::detect_current_channel();
    if !channel.supports_embedded_naia_bridge() {
        return;
    }
    let resource_dir = app.path().resource_dir().ok();
    let (local_voice_url, local_voice_token) =
        match crate::active_voxcpm2_loopback_voice(app) {
            Some((url, token)) => (Some(url), Some(token)),
            None => (None, None),
        };
    let cfg = SidecarLaunchConfig {
        channel,
        node_bin: default_node_bin(resource_dir.as_deref()),
        entry_script: default_entry_script(resource_dir.as_deref()),
        state_dir: default_state_dir(),
        ready_timeout: DEFAULT_READY_TIMEOUT,
        workspace_allow: None,
        allow_exec: None,
        allow_browser: None,
        relay_url: None,
        dev_mode: is_dev_instance(),
        local_voice_url,
        local_voice_token,
    };
    if let Err(err) = NaiaBridgeSidecarManager::start_locked(global_sidecar(), cfg) {
        crate::log_both(&format!(
            "[Naia] naia-bridge sidecar auto-start failed: {err}"
        ));
    }
}

#[tauri::command]
pub fn naia_bridge_sidecar_stop() -> Result<(), String> {
    let mut mgr = lock_sidecar();
    mgr.stop()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "naia-sidecar-test-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn resolve_or_create_node_entry(temp_dir: &std::path::Path) -> PathBuf {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let real_dist = manifest_dir.join("../../naia-bridge/dist/index.js");
        let real_bin = manifest_dir.join("../../naia-bridge/bin/naia-bridge.mjs");
        if real_dist.is_file() && real_bin.is_file() {
            return real_bin;
        }

        let mock_script = temp_dir.join("mock-naia-bridge.mjs");
        let code = r#"
import net from "node:net";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
let host = "127.0.0.1";
let port = 3940;
let stateDir = "";
let printReadyJson = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--host" && args[i + 1]) { host = args[++i]; }
  else if (args[i] === "--port" && args[i + 1]) { port = Number(args[++i]); }
  else if (args[i] === "--state-dir" && args[i + 1]) { stateDir = args[++i]; }
  else if (args[i] === "--print-ready-json") { printReadyJson = true; }
}

if (stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "started.txt"), "ok\n");
}

const server = net.createServer();
server.listen(port, host, () => {
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : 0;
  if (printReadyJson) {
    process.stdout.write(JSON.stringify({
      type: "ready",
      host,
      port: actualPort,
      pairingCode: "654321",
    }) + "\n");
  }
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 100);
};
process.stdin.resume();
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
"#;
        std::fs::write(&mock_script, code).unwrap();
        mock_script
    }

    #[test]
    fn parse_ready_json_accepts_valid_loopback_payload() {
        let line = r#"{"type":"ready","host":"127.0.0.1","port":41234,"pairingCode":"123456"}"#;
        let payload = parse_ready_json(line).expect("valid ready JSON should parse");
        assert_eq!(payload.r#type, "ready");
        assert_eq!(payload.host, "127.0.0.1");
        assert_eq!(payload.port, 41234);
        assert_eq!(payload.pairing_code, "123456");

        let localhost = r#"{"type":"ready","host":"localhost","port":3940,"pairingCode":"000001"}"#;
        assert!(parse_ready_json(localhost).is_ok());

        let ipv6 = r#"{"type":"ready","host":"::1","port":3940,"pairingCode":"999999"}"#;
        assert!(parse_ready_json(ipv6).is_ok());
    }

    #[test]
    fn parse_ready_json_rejects_non_loopback_host() {
        for bad_host in ["0.0.0.0", "192.168.1.10", "169.254.169.254", "evil.example", ""] {
            let line = format!(
                r#"{{"type":"ready","host":"{}","port":41234,"pairingCode":"123456"}}"#,
                bad_host
            );
            assert!(
                parse_ready_json(&line).is_err(),
                "non-loopback host `{bad_host}` must be rejected"
            );
        }
    }

    #[test]
    fn parse_ready_json_rejects_zero_port() {
        let line = r#"{"type":"ready","host":"127.0.0.1","port":0,"pairingCode":"123456"}"#;
        assert!(parse_ready_json(line).is_err());
    }

    #[test]
    fn parse_ready_json_rejects_invalid_pairing_code_and_type() {
        for bad_code in ["", "12345", "1234567", "12ab56", "12345 "] {
            let line = format!(
                r#"{{"type":"ready","host":"127.0.0.1","port":41234,"pairingCode":"{}"}}"#,
                bad_code
            );
            assert!(
                parse_ready_json(&line).is_err(),
                "invalid pairingCode `{bad_code}` must be rejected"
            );
        }

        let wrong_type = r#"{"type":"error","host":"127.0.0.1","port":41234,"pairingCode":"123456"}"#;
        assert!(parse_ready_json(wrong_type).is_err());
    }

    #[test]
    fn mas_channel_rejects_embedded_spawn_with_external_loopback_required() {
        let dir = make_temp_dir("mas-deny");
        let marker_file = dir.join("should-not-exist.txt");
        let script = dir.join("marker.mjs");
        std::fs::write(
            &script,
            format!(
                "import fs from 'node:fs'; fs.writeFileSync({:?}, 'spawned');",
                marker_file.to_string_lossy()
            ),
        )
        .unwrap();

        let mut mgr = NaiaBridgeSidecarManager::new();
        let err = mgr
            .start(SidecarLaunchConfig {
                channel: Channel::MacAppStore,
                node_bin: "node".to_string(),
                entry_script: script.to_string_lossy().to_string(),
                state_dir: dir.join("state").to_string_lossy().to_string(),
                ready_timeout: DEFAULT_READY_TIMEOUT,
                workspace_allow: None,
                allow_exec: None,
                allow_browser: None,
                relay_url: None,
                dev_mode: false,
                local_voice_url: None,
                local_voice_token: None,
            })
            .expect_err("MAS channel must not spawn embedded sidecar");

        assert!(
            err.contains("external_loopback_required"),
            "unexpected error: {err}"
        );
        assert!(
            !marker_file.exists(),
            "MAS channel must never execute the sidecar script"
        );
        assert_eq!(mgr.status(Channel::MacAppStore).mode, "external-loopback");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_node_sidecar_lifecycle_ephemeral_port_idempotent_and_stdin_eof_stop() {
        let dir = make_temp_dir("real-node");
        let state_dir = dir.join("state");
        let entry = resolve_or_create_node_entry(&dir);

        let cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: entry.to_string_lossy().to_string(),
            state_dir: state_dir.to_string_lossy().to_string(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            workspace_allow: None,
            allow_exec: None,
            allow_browser: None,
            relay_url: None,
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };

        let mut mgr = NaiaBridgeSidecarManager::new();
        let started = mgr
            .start(cfg.clone())
            .expect("real Node sidecar should start and emit ready JSON");
        assert!(started.running);
        assert_eq!(started.mode, "embedded");
        assert_eq!(started.host.as_deref(), Some("127.0.0.1"));
        let port = started.port.expect("port must be set");
        assert!(port > 0, "ephemeral port must be > 0");
        let pairing = started
            .pairing_code
            .as_deref()
            .expect("initial start must return pairing code once");
        assert_eq!(pairing.len(), 6);
        assert!(pairing.bytes().all(|b| b.is_ascii_digit()));

        let first_pid = mgr.active_pid().expect("running sidecar must have a PID");

        // Status must not re-expose raw pairing code.
        let st = mgr.status(Channel::Standard);
        assert!(st.running);
        assert_eq!(st.port, Some(port));
        assert!(st.pairing_code.is_none());

        // Second start() must be idempotent (no duplicate spawn, same port and PID)
        // and preserve pairing_code in memory so frontend auto-pair attaches cleanly.
        let second = mgr.start(cfg).expect("idempotent start must succeed");
        assert!(second.running);
        assert_eq!(second.port, Some(port));
        assert_eq!(second.pairing_code.as_deref(), Some(pairing));
        assert_eq!(mgr.active_pid(), Some(first_pid));
        // Status must still never expose pairing_code.
        assert!(mgr.status(Channel::Standard).pairing_code.is_none());

        // Stop must close stdin (EOF) and wait for clean exit with 0 orphan processes.
        mgr.stop().expect("stop should cleanly terminate sidecar");
        assert!(mgr.active_pid().is_none());
        let stopped = mgr.status(Channel::Standard);
        assert!(!stopped.running);
        assert_eq!(stopped.mode, "stopped");

        #[cfg(unix)]
        {
            // Verify process is no longer alive (kill(pid, 0) fails with ESRCH).
            let alive = unsafe { libc::kill(first_pid as libc::pid_t, 0) == 0 };
            assert!(!alive, "sidecar PID {first_pid} must not remain as orphan");
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sidecar_drop_cleans_up_child_process() {
        let dir = make_temp_dir("drop-cleanup");
        let state_dir = dir.join("state");
        let entry = resolve_or_create_node_entry(&dir);

        let pid: u32;
        {
            let mut mgr = NaiaBridgeSidecarManager::new();
            let started = mgr
                .start(SidecarLaunchConfig {
                    channel: Channel::Msix,
                    node_bin: "node".to_string(),
                    entry_script: entry.to_string_lossy().to_string(),
                    state_dir: state_dir.to_string_lossy().to_string(),
                    ready_timeout: DEFAULT_READY_TIMEOUT,
                    workspace_allow: None,
                    allow_exec: None,
                    allow_browser: None,
                    relay_url: None,
                    dev_mode: false,
                    local_voice_url: None,
                    local_voice_token: None,
                })
                .expect("MSIX channel should start embedded sidecar");
            assert!(started.running);
            pid = mgr.active_pid().expect("PID must be recorded");
        }

        #[cfg(unix)]
        {
            let alive = unsafe { libc::kill(pid as libc::pid_t, 0) == 0 };
            assert!(!alive, "sidecar PID {pid} must be reaped on Drop");
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sidecar_premature_exit_returns_error_without_leaving_running_state() {
        let dir = make_temp_dir("premature-exit");
        let bad_script = dir.join("exit-early.mjs");
        std::fs::write(&bad_script, "process.exit(1);\n").unwrap();

        let mut mgr = NaiaBridgeSidecarManager::new();
        let err = mgr
            .start(SidecarLaunchConfig {
                channel: Channel::Steam,
                node_bin: "node".to_string(),
                entry_script: bad_script.to_string_lossy().to_string(),
                state_dir: dir.join("state").to_string_lossy().to_string(),
                ready_timeout: Duration::from_secs(2),
                workspace_allow: None,
                allow_exec: None,
                allow_browser: None,
                relay_url: None,
                dev_mode: false,
                local_voice_url: None,
                local_voice_token: None,
            })
            .expect_err("premature exit must fail start");
        assert!(!err.is_empty());
        assert!(mgr.active_pid().is_none());
        assert!(!mgr.status(Channel::Steam).running);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn start_locked_does_not_block_status_while_waiting_for_ready() {
        use std::sync::Arc;

        let dir = make_temp_dir("nonblocking-start");
        let slow_script = dir.join("slow-naia-bridge.mjs");
        let code = r#"
import net from "node:net";
const server = net.createServer();
server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  setTimeout(() => {
    process.stdout.write(JSON.stringify({
      type: "ready",
      host: "127.0.0.1",
      port,
      pairingCode: "246810",
    }) + "\n");
  }, 600);
});
const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 100);
};
process.stdin.resume();
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
"#;
        std::fs::write(&slow_script, code).unwrap();

        let mgr = Arc::new(Mutex::new(NaiaBridgeSidecarManager::new()));
        let mgr_for_start = Arc::clone(&mgr);
        let cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: slow_script.to_string_lossy().to_string(),
            state_dir: dir.join("state").to_string_lossy().to_string(),
            ready_timeout: Duration::from_secs(5),
            workspace_allow: None,
            allow_exec: None,
            allow_browser: None,
            relay_url: None,
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };

        let start_handle = thread::spawn(move || {
            NaiaBridgeSidecarManager::start_locked(&mgr_for_start, cfg)
        });

        // Give the start thread a moment to enter spawn + recv_timeout wait.
        thread::sleep(Duration::from_millis(80));

        let status_start = Instant::now();
        let st = {
            let mut guard = mgr.lock().unwrap();
            guard.status(Channel::Standard)
        };
        let status_elapsed = status_start.elapsed();
        assert!(
            status_elapsed < Duration::from_millis(300),
            "status() was blocked by start() for {:?}",
            status_elapsed
        );
        assert!(!st.running);

        let started = start_handle
            .join()
            .expect("start thread should not panic")
            .expect("slow sidecar should eventually become ready");
        assert!(started.running);
        assert!(started.port.unwrap_or(0) > 0);

        {
            let mut guard = mgr.lock().unwrap();
            guard.stop().expect("stop should succeed");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_default_node_bin_prefers_bundled_binary_in_exe_dir() {
        let dir = make_temp_dir("bundled-node-present");
        let bundled = dir.join(BUNDLED_NODE_FILENAME);
        std::fs::write(&bundled, b"").unwrap();

        let resolved = resolve_default_node_bin_in_dir(&dir);
        assert_eq!(resolved, Some(bundled.to_string_lossy().to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_default_node_bin_returns_none_when_absent() {
        let dir = make_temp_dir("bundled-node-absent");

        let resolved = resolve_default_node_bin_in_dir(&dir);
        assert_eq!(resolved, None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_sidecar_argv_defaults_workspace_and_forwards_optional_flags() {
        let dir = make_temp_dir("argv-flags");
        let state_dir = dir.join("state");

        // 1. Default config creates state_dir/workspace and omits opt-in flags.
        let default_cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: "naia-bridge.mjs".to_string(),
            state_dir: state_dir.to_string_lossy().to_string(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            workspace_allow: None,
            allow_exec: None,
            allow_browser: None,
            relay_url: None,
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };
        let default_argv = build_sidecar_argv(&default_cfg).expect("default argv should build");
        let expected_ws = state_dir.join("workspace");
        assert!(expected_ws.is_dir(), "default workspace dir must be created");
        let ws_idx = default_argv
            .iter()
            .position(|a| a == "--workspace-allow")
            .expect("--workspace-allow must be present");
        assert_eq!(
            default_argv.get(ws_idx + 1).map(String::as_str),
            Some(expected_ws.to_string_lossy().as_ref())
        );
        assert!(!default_argv.contains(&"--allow-exec".to_string()));
        assert!(!default_argv.contains(&"--allow-browser".to_string()));
        assert!(!default_argv.contains(&"--relay-url".to_string()));

        // 2. Explicit flags are forwarded in order, skipping blank entries.
        let full_cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: "naia-bridge.mjs".to_string(),
            state_dir: state_dir.to_string_lossy().to_string(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            workspace_allow: Some(vec![
                " /tmp/ws-a ".to_string(),
                "".to_string(),
                "/tmp/ws-b".to_string(),
            ]),
            allow_exec: Some(true),
            allow_browser: Some(true),
            relay_url: Some(" wss://api.naia.land/relay ".to_string()),
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };
        let full_argv = build_sidecar_argv(&full_cfg).expect("full argv should build");
        let ws_pairs: Vec<&str> = full_argv
            .windows(2)
            .filter_map(|w| (w[0] == "--workspace-allow").then_some(w[1].as_str()))
            .collect();
        assert_eq!(ws_pairs, vec!["/tmp/ws-a", "/tmp/ws-b"]);
        assert!(full_argv.contains(&"--allow-exec".to_string()));
        assert!(full_argv.contains(&"--allow-browser".to_string()));
        let relay_idx = full_argv
            .iter()
            .position(|a| a == "--relay-url")
            .expect("--relay-url must be present");
        assert_eq!(
            full_argv.get(relay_idx + 1).map(String::as_str),
            Some("wss://api.naia.land/relay")
        );

        // 3. Explicit false / blank relay_url are omitted.
        let disabled_cfg = SidecarLaunchConfig {
            workspace_allow: Some(vec!["/tmp/ws-a".to_string()]),
            allow_exec: Some(false),
            allow_browser: Some(false),
            relay_url: Some("   ".to_string()),
            ..full_cfg
        };
        let disabled_argv = build_sidecar_argv(&disabled_cfg).expect("disabled argv should build");
        assert!(!disabled_argv.contains(&"--allow-exec".to_string()));
        assert!(!disabled_argv.contains(&"--allow-browser".to_string()));
        assert!(!disabled_argv.contains(&"--relay-url".to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_sidecar_argv_no_relay_suppresses_saved_relay_url() {
        let dir = make_temp_dir("argv-no-relay");
        let state_dir = dir.join("state");
        let cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: "naia-bridge.mjs".to_string(),
            state_dir: state_dir.to_string_lossy().to_string(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            workspace_allow: Some(vec!["/tmp/ws-a".to_string()]),
            allow_exec: Some(false),
            allow_browser: Some(false),
            relay_url: Some("wss://api.naia.land/relay".to_string()),
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };

        let suppressed = build_sidecar_argv_with_no_relay(&cfg, true)
            .expect("no-relay argv should build");
        assert!(suppressed.contains(&"--no-relay".to_string()));
        assert!(!suppressed.contains(&"--relay-url".to_string()));
        assert!(!suppressed.contains(&"wss://api.naia.land/relay".to_string()));

        let normal = build_sidecar_argv_with_no_relay(&cfg, false)
            .expect("normal argv should build");
        assert!(!normal.contains(&"--no-relay".to_string()));
        let relay_idx = normal
            .iter()
            .position(|a| a == "--relay-url")
            .expect("--relay-url must be present when no_relay is false");
        assert_eq!(
            normal.get(relay_idx + 1).map(String::as_str),
            Some("wss://api.naia.land/relay")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn start_restarts_running_sidecar_when_launch_flags_change() {
        let dir = make_temp_dir("config-change-restart");
        let state_dir = dir.join("state");
        let entry = resolve_or_create_node_entry(&dir);

        let mut mgr = NaiaBridgeSidecarManager::new();
        let base_cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: entry.to_string_lossy().to_string(),
            state_dir: state_dir.to_string_lossy().to_string(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            workspace_allow: None,
            allow_exec: Some(false),
            allow_browser: Some(false),
            relay_url: None,
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };

        let first = mgr
            .start(base_cfg.clone())
            .expect("initial start must succeed");
        assert!(first.running);
        let first_pid = mgr.active_pid().expect("first PID must be present");

        // Changing allow_exec / relay_url must stop the old process and spawn a fresh one.
        let updated_cfg = SidecarLaunchConfig {
            allow_exec: Some(true),
            relay_url: Some("wss://api.naia.land/relay".to_string()),
            ..base_cfg
        };
        let restarted = mgr
            .start(updated_cfg)
            .expect("start with updated flags must restart sidecar");
        assert!(restarted.running);
        assert!(
            restarted.pairing_code.is_some(),
            "restarted sidecar must emit a fresh pairing code"
        );
        let second_pid = mgr.active_pid().expect("second PID must be present");
        assert_ne!(
            first_pid, second_pid,
            "config-change restart must spawn a new sidecar process"
        );

        #[cfg(unix)]
        {
            let old_alive = unsafe { libc::kill(first_pid as libc::pid_t, 0) == 0 };
            assert!(!old_alive, "previous sidecar PID {first_pid} must be terminated");
        }

        mgr.stop().expect("stop should cleanly terminate restarted sidecar");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_loopback_voice_env_emits_url_and_token_for_loopback_and_never_in_argv() {
        let secret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

        assert_eq!(
            resolve_loopback_voice_env(Some("http://127.0.0.1:8910"), Some(secret)),
            vec![
                ("NAIA_LOCAL_VOICE_URL", "http://127.0.0.1:8910".to_string()),
                ("NAIA_LOCAL_VOICE_TOKEN", secret.to_string()),
            ]
        );
        assert_eq!(
            resolve_loopback_voice_env(
                Some("http://localhost:22620/v1/audio/speech"),
                Some(secret),
            ),
            vec![
                (
                    "NAIA_LOCAL_VOICE_URL",
                    "http://localhost:22620".to_string()
                ),
                ("NAIA_LOCAL_VOICE_TOKEN", secret.to_string()),
            ]
        );
        assert_eq!(
            resolve_loopback_voice_env(Some("http://[::1]:8910"), Some(secret)),
            vec![
                ("NAIA_LOCAL_VOICE_URL", "http://[::1]:8910".to_string()),
                ("NAIA_LOCAL_VOICE_TOKEN", secret.to_string()),
            ]
        );
        assert_eq!(
            resolve_loopback_voice_env(Some("http://127.0.0.1:8910"), Some("   ")),
            vec![("NAIA_LOCAL_VOICE_URL", "http://127.0.0.1:8910".to_string())]
        );

        let dir = make_temp_dir("voice-env-not-argv");
        let cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: "naia-bridge.mjs".to_string(),
            state_dir: dir.join("state").to_string_lossy().to_string(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            workspace_allow: None,
            allow_exec: None,
            allow_browser: None,
            relay_url: None,
            dev_mode: false,
            local_voice_url: Some("http://127.0.0.1:8910".to_string()),
            local_voice_token: Some(secret.to_string()),
        };

        let argv = build_sidecar_argv(&cfg).expect("argv should build");
        assert!(
            argv.iter().all(|arg| !arg.contains(secret)),
            "local_voice_token must never appear in sidecar argv"
        );
        assert!(
            argv.iter().all(|arg| !arg.contains("127.0.0.1:8910")),
            "local_voice_url must be passed via env, not argv"
        );
        let debug_repr = format!("{cfg:?}");
        assert!(
            !debug_repr.contains(secret),
            "Debug formatting of SidecarLaunchConfig must redact local_voice_token"
        );
        assert!(debug_repr.contains("[REDACTED]"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_loopback_voice_env_rejects_non_loopback_hosts() {
        let secret = "deadbeef-secret-token";
        for non_loopback in [
            "http://10.0.0.5:22620",
            "http://192.168.1.50:8910",
            "http://0.0.0.0:8910",
            "https://evil.example:8910",
            "http://127.0.0.1.evil.example:8910",
        ] {
            assert!(
                resolve_loopback_voice_env(Some(non_loopback), Some(secret)).is_empty(),
                "non-loopback URL `{non_loopback}` must emit empty env (fail-closed)"
            );
        }
        assert!(
            resolve_loopback_voice_env(None, Some(secret)).is_empty(),
            "missing URL must never emit NAIA_LOCAL_VOICE_TOKEN"
        );
    }

    #[test]
    fn resolve_loopback_voice_env_rejects_invalid_schemes_and_credentials() {
        let secret = "deadbeef-secret-token";
        for bad_url in [
            "file:///tmp/voice.sock",
            "file://127.0.0.1/tmp/voice",
            "ws://127.0.0.1:8910",
            "javascript:alert(1)",
            "http://user:pass@127.0.0.1:8910",
            "not-a-url",
        ] {
            assert!(
                resolve_loopback_voice_env(Some(bad_url), Some(secret)).is_empty(),
                "invalid URL `{bad_url}` must emit empty env"
            );
        }
    }

    #[test]
    fn parse_voxcpm2_loopback_voice_ready_extracts_port_and_token() {
        let token = "a".repeat(64);
        assert_eq!(
            crate::parse_voxcpm2_loopback_voice_ready(&format!(
                r#"{{"service":"voxcpm2-tensorrt","port":8910,"local_access_token":"{token}"}}"#
            )),
            Some(("http://127.0.0.1:8910".to_string(), token.clone()))
        );
        assert_eq!(
            crate::parse_voxcpm2_loopback_voice_ready(&format!(
                r#"{{"facade_port":22620,"local_access_token":"{token}"}}"#
            )),
            Some(("http://127.0.0.1:22620".to_string(), token.clone()))
        );
        assert_eq!(
            crate::parse_voxcpm2_loopback_voice_ready(&format!(
                r#"{{"local_access_token":"{token}"}}"#
            )),
            Some(("http://127.0.0.1:8910".to_string(), token.clone()))
        );
        assert_eq!(
            crate::parse_voxcpm2_loopback_voice_ready(r#"{"facade_port":8910}"#),
            None
        );
        assert_eq!(
            crate::parse_voxcpm2_loopback_voice_ready(&format!(
                r#"{{"facade_port":0,"local_access_token":"{token}"}}"#
            )),
            None
        );
    }

    #[test]
    fn spawn_passes_loopback_voice_env_to_child_and_redacts_non_loopback() {
        let dir = make_temp_dir("voice-env-spawn");
        let capture_file = dir.join("captured-env.json");
        let script = dir.join("env-capture-bridge.mjs");
        let code = format!(
            r#"
import fs from "node:fs";
import net from "node:net";

fs.writeFileSync(
  {capture:?},
  JSON.stringify({{
    url: process.env.NAIA_LOCAL_VOICE_URL ?? null,
    token: process.env.NAIA_LOCAL_VOICE_TOKEN ?? null,
    argv: process.argv.slice(2),
  }})
);

const server = net.createServer();
server.listen(0, "127.0.0.1", () => {{
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  process.stdout.write(JSON.stringify({{
    type: "ready",
    host: "127.0.0.1",
    port,
    pairingCode: "135790",
  }}) + "\n");
}});
const shutdown = () => {{
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 100);
}};
process.stdin.resume();
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
"#,
            capture = capture_file.to_string_lossy()
        );
        std::fs::write(&script, code).unwrap();

        let secret = "f0e1d2c3b4a5968778695a4b3c2d1e0f0123456789abcdef0123456789abcdef";
        let mut mgr = NaiaBridgeSidecarManager::new();
        let snap = mgr
            .start(SidecarLaunchConfig {
                channel: Channel::Standard,
                node_bin: "node".to_string(),
                entry_script: script.to_string_lossy().to_string(),
                state_dir: dir.join("state").to_string_lossy().to_string(),
                ready_timeout: DEFAULT_READY_TIMEOUT,
                workspace_allow: None,
                allow_exec: None,
                allow_browser: None,
                relay_url: None,
                dev_mode: false,
                local_voice_url: Some("http://127.0.0.1:8910".to_string()),
                local_voice_token: Some(secret.to_string()),
            })
            .expect("sidecar should start with loopback voice env");
        let snap_json = serde_json::to_string(&snap).expect("snapshot serializes");
        assert!(
            !snap_json.contains(secret),
            "SidecarStateSnapshot must never expose local_voice_token"
        );

        let captured: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&capture_file).unwrap()).unwrap();
        assert_eq!(captured["url"], "http://127.0.0.1:8910");
        assert_eq!(captured["token"], secret);
        assert!(
            !captured["argv"].to_string().contains(secret),
            "spawned child argv must never contain local_voice_token"
        );

        mgr.stop().expect("stop should succeed");

        // Non-loopback URL must fail closed: child must receive neither URL nor token.
        let _ = std::fs::remove_file(&capture_file);
        let snap_non_loopback = mgr
            .start(SidecarLaunchConfig {
                channel: Channel::Standard,
                node_bin: "node".to_string(),
                entry_script: script.to_string_lossy().to_string(),
                state_dir: dir.join("state").to_string_lossy().to_string(),
                ready_timeout: DEFAULT_READY_TIMEOUT,
                workspace_allow: None,
                allow_exec: None,
                allow_browser: None,
                relay_url: None,
                dev_mode: false,
                local_voice_url: Some("http://10.0.0.5:22620".to_string()),
                local_voice_token: Some(secret.to_string()),
            })
            .expect("sidecar should start with non-loopback voice env stripped");
        let snap_non_loopback_json =
            serde_json::to_string(&snap_non_loopback).expect("snapshot serializes");
        assert!(!snap_non_loopback_json.contains(secret));

        let captured_non_loopback: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&capture_file).unwrap()).unwrap();
        assert!(
            captured_non_loopback["url"].is_null(),
            "non-loopback URL must not be passed to child env"
        );
        assert!(
            captured_non_loopback["token"].is_null(),
            "local_voice_token must never be passed to child env for non-loopback URL"
        );
        assert!(
            !captured_non_loopback["argv"].to_string().contains(secret),
            "spawned child argv must never contain local_voice_token"
        );

        mgr.stop().expect("stop should succeed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dev_mode_injects_dev_flag_and_isolates_state_dir() {
        let dir = make_temp_dir("dev-mode-argv");
        let state_dir = dir.join("state");

        let prod_cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: "naia-bridge.mjs".to_string(),
            state_dir: state_dir.to_string_lossy().to_string(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            workspace_allow: None,
            allow_exec: None,
            allow_browser: None,
            relay_url: None,
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };
        let prod_argv = build_sidecar_argv(&prod_cfg).expect("prod argv should build");
        assert!(
            !prod_argv.contains(&"--dev".to_string()),
            "prod mode must not pass --dev"
        );

        let dev_cfg = SidecarLaunchConfig {
            dev_mode: true,
            ..prod_cfg
        };
        let dev_argv = build_sidecar_argv(&dev_cfg).expect("dev argv should build");
        assert!(
            dev_argv.contains(&"--dev".to_string()),
            "dev mode must pass --dev so embedded sidecar connects to api-dev.naia.land"
        );

        let prod_state = PathBuf::from(default_state_dir_for_instance(false));
        let dev_state = PathBuf::from(default_state_dir_for_instance(true));
        assert_eq!(
            prod_state.file_name().and_then(|s| s.to_str()),
            Some("naia-bridge")
        );
        assert_eq!(
            dev_state.file_name().and_then(|s| s.to_str()),
            Some("naia-bridge-dev")
        );
        assert_ne!(prod_state, dev_state);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_host_path_strips_windows_verbatim_prefix_and_preserves_normal_paths() {
        assert_eq!(
            normalize_host_path(PathBuf::from(r"\\?\C:\Program Files\Naia\node.exe")),
            r"C:\Program Files\Naia\node.exe"
        );
        assert_eq!(
            normalize_host_path(PathBuf::from(r"\\?\UNC\server\share\naia-bridge.mjs")),
            r"\\server\share\naia-bridge.mjs"
        );
        assert_eq!(
            normalize_host_path(PathBuf::from("/opt/naia/resources/node")),
            "/opt/naia/resources/node"
        );
    }

    #[test]
    fn spawn_and_wait_for_ready_surfaces_bounded_redacted_stderr_on_early_exit() {
        let dir = make_temp_dir("stderr-capture");
        let bad_script = dir.join("fail-with-stderr.mjs");
        std::fs::write(
            &bad_script,
            r#"
process.stderr.write("ERR_MODULE_NOT_FOUND: cannot load naia-bridge.mjs pairingCode=123456 Bearer secret-token-xyz\n");
process.stderr.write("x".repeat(8192) + "\n");
process.exit(1);
"#,
        )
        .unwrap();

        let err = spawn_and_wait_for_ready(&SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: bad_script.to_string_lossy().to_string(),
            state_dir: dir.join("state").to_string_lossy().to_string(),
            ready_timeout: Duration::from_secs(5),
            workspace_allow: None,
            allow_exec: None,
            allow_browser: None,
            relay_url: None,
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        })
        .err()
        .expect("stub sidecar exiting non-zero must fail");

        assert!(
            err.contains("ERR_MODULE_NOT_FOUND: cannot load naia-bridge.mjs"),
            "error must include stderr excerpt: {err}"
        );
        assert!(
            !err.contains("123456"),
            "stderr excerpt must redact pairingCode: {err}"
        );
        assert!(
            !err.contains("secret-token-xyz"),
            "stderr excerpt must redact Bearer token: {err}"
        );
        assert!(
            err.len() <= MAX_STARTUP_STDERR_BYTES + 256,
            "stderr excerpt must remain bounded, got {} bytes",
            err.len()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn start_restarts_running_sidecar_when_force_restart_is_true() {
        let dir = make_temp_dir("force-restart");
        let counter_path = dir.join("counter.txt");
        let mock_script = dir.join("mock-force-restart-bridge.mjs");
        std::fs::write(
            &mock_script,
            format!(
                r#"
import net from "node:net";
import fs from "node:fs";

const counterFile = {};
let n = 0;
try {{
  n = Number(fs.readFileSync(counterFile, "utf8").trim()) || 0;
}} catch {{}}
n += 1;
fs.writeFileSync(counterFile, String(n));
const pairingCode = String(100000 + n).padStart(6, "0");

const server = net.createServer();
server.listen(0, "127.0.0.1", () => {{
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : 0;
  process.stdout.write(JSON.stringify({{
    type: "ready",
    host: "127.0.0.1",
    port: actualPort,
    pairingCode,
  }}) + "\n");
}});

const shutdown = () => {{
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 100);
}};
process.stdin.resume();
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
"#,
                serde_json::to_string(&counter_path.to_string_lossy().to_string()).unwrap()
            ),
        )
        .unwrap();

        let cfg = SidecarLaunchConfig {
            channel: Channel::Standard,
            node_bin: "node".to_string(),
            entry_script: mock_script.to_string_lossy().to_string(),
            state_dir: dir.join("state").to_string_lossy().to_string(),
            ready_timeout: Duration::from_secs(5),
            workspace_allow: None,
            allow_exec: None,
            allow_browser: None,
            relay_url: None,
            dev_mode: false,
            local_voice_url: None,
            local_voice_token: None,
        };

        let mut mgr = NaiaBridgeSidecarManager::new();
        let first = mgr.start(cfg.clone()).expect("first start should succeed");
        let first_pid = mgr.active_pid().expect("first pid should exist");
        assert_eq!(first.pairing_code.as_deref(), Some("100001"));

        // Without force_restart, identical flags return the existing sidecar snapshot.
        let reused = mgr.start(cfg.clone()).expect("idempotent start should reuse");
        assert_eq!(mgr.active_pid(), Some(first_pid));
        assert_eq!(reused.pairing_code.as_deref(), Some("100001"));

        // With force_restart = true, identical flags restart the sidecar and mint a fresh code.
        let restarted = mgr
            .start_with_force_restart(cfg, true)
            .expect("force_restart should respawn sidecar");
        let restarted_pid = mgr.active_pid().expect("restarted pid should exist");
        assert_ne!(restarted_pid, first_pid);
        assert_eq!(restarted.pairing_code.as_deref(), Some("100002"));

        mgr.stop().expect("stop should clean up restarted sidecar");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
