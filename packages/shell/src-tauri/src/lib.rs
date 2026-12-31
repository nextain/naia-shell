// E2E-only hooks (WebDriver plugin, WebView2 microphone auto-allow) must never ship.
// The E2E build scripts use the dev profile; an optimized build with this feature is a release mistake.
#[cfg(all(feature = "webdriver-e2e", not(debug_assertions)))]
compile_error!("the `webdriver-e2e` feature is test-only and must not be enabled in a release (non-debug_assertions) build");

pub(crate) mod accelerator;
pub(crate) mod vram_reservation;
mod agent_grpc;
mod app;
mod app_sandbox;
mod broadcast;
mod slides_import;
mod slides_files;
mod slides_recording;
mod audit;
mod browser;
mod browser_webview;
mod capture;
mod cli_detect;
pub mod data_home;
mod device_pairing;
mod distribution;
mod ego_host;
mod ego_host_bridge;
mod ext_bridge;
mod herdr;
mod memory;
mod mas_adk_ipc;
pub(crate) mod model_defaults;
mod naia_bridge_sidecar;
mod ollama_runtime;
mod platform;
mod project_catalog;
mod project_catalog_runtime;
mod studio_nva_apply;
mod project_agent_pty;
mod project_webview;
mod pty;
mod voice_runtime;
mod voice_cache;
mod stt_models;
mod workspace;

/// Named mutex that `tauri-plugin-single-instance` creates on Windows
/// (`<tauri.conf.json identifier>-sim`). `main.rs` checks it before deciding
/// whether a deep-link launch should hand off to a running shell or start one.
pub const SINGLE_INSTANCE_MUTEX_NAME: &str = "com.naia.shell-sim";

#[cfg(test)]
mod single_instance_mutex_tests {
    #[test]
    fn mutex_name_matches_tauri_identifier() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let identifier = config["identifier"].as_str().expect("identifier");
        assert_eq!(
            super::SINGLE_INSTANCE_MUTEX_NAME,
            format!("{identifier}-sim")
        );
    }
}

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};
use tauri_plugin_deep_link::DeepLinkExt;

const WORKSPACE_OPEN_FILE_EVENT: &str = "workspace-open-file-request";

fn resolve_cli_file(args: &[String], cwd: &std::path::Path) -> Option<String> {
    args.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-') && !arg.starts_with("naia://"))
        .find_map(|arg| {
            let candidate = std::path::PathBuf::from(arg);
            let candidate = if candidate.is_absolute() {
                candidate
            } else {
                cwd.join(candidate)
            };
            let canonical = dunce::canonicalize(candidate).ok()?;
            canonical
                .is_file()
                .then(|| canonical.to_string_lossy().to_string())
        })
}

fn find_cli_file_candidate(args: &[String], cwd: &std::path::Path) -> Option<String> {
    args.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-') && !arg.starts_with("naia://"))
        .find_map(|arg| {
            let candidate = std::path::PathBuf::from(arg);
            let candidate = if candidate.is_absolute() {
                candidate
            } else {
                cwd.join(candidate)
            };
            Some(candidate.to_string_lossy().to_string())
        })
}

#[tauri::command]
fn get_startup_open_file() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir().ok()?;
    let path = resolve_cli_file(&args, &cwd)?;
    // 열림 = 동의 — 워크스페이스 밖 파일도 read/write grant 를 등록한다 (#543).
    let _ = workspace::grant_open_file(&path);
    Some(path)
}
static USED_APP_INSTALL_STATES: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

use crate::data_home::DataHomeChild;

fn is_valid_gateway_key(value: &str) -> bool {
    value.starts_with("gw-")
        && value.len() <= 256
        && value
            .chars()
            .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
}

/// OAuth callback HTTP server bind port (#341 ?듭뀡 B ??Linux dev:tauri ??
/// `naia://` scheme OS 誘몃벑濡??고쉶). ?댁쁺 ?뱀? redirect_uri 濡???endpoint 瑜?
/// 諛쏆븘 redirect: `http://127.0.0.1:18792/auth/callback?key=...&state=...&user_id=...`.
/// ?숈씪 query ?뚮씪誘명꽣 ?뗭씠??`process_deep_link_url` ??寃利?濡쒖쭅 洹몃?濡??쒖슜.
pub(crate) const OAUTH_CALLBACK_PORT: u16 = 18792;

/// FR-SHELL-ISO.1 (#425, 2026-08-06 dual-instance 설계 수확): the isolated dev
/// instance (Naia Dev). Double-gated — a debug build AND the explicit
/// NAIA_DEV_INSTANCE flag from tauri-with-mode — so release/production builds
/// can never enable dev port overrides.
fn development_instance_enabled() -> bool {
    cfg!(debug_assertions) && std::env::var("NAIA_DEV_INSTANCE").ok().as_deref() == Some("1")
}

fn valid_port_override(value: Option<String>) -> Option<u16> {
    value
        .and_then(|value| value.parse::<u16>().ok())
        .filter(|port| *port != 0)
}

fn is_trusted_app_store_origin(value: &str) -> bool {
    matches!(
        value,
        "https://www.naia.land"
            | "https://naia.land"
            | "https://dev.naia.land"
            | "https://naia.nextain.io"
    ) || (cfg!(debug_assertions)
        && (value.starts_with("http://localhost:")
            || value.starts_with("http://127.0.0.1:")))
}

/// Native E2E must never claim the user's OAuth callback port. The override is
/// honoured only by the explicit debug acceptance runtime, or by the isolated
/// dev instance (:18892 by default) so concurrent dev+production runs never
/// fight over the callback listener.
fn oauth_callback_port() -> u16 {
    if development_instance_enabled() {
        if let Some(port) = valid_port_override(std::env::var("NAIA_OAUTH_CALLBACK_PORT").ok()) {
            return port;
        }
    }
    if debug_e2e_enabled() {
        if let Some(port) = valid_port_override(std::env::var("NAIA_E2E_OAUTH_CALLBACK_PORT").ok())
        {
            return port;
        }
    }
    OAUTH_CALLBACK_PORT
}
pub(crate) const OAUTH_CALLBACK_PATH: &str = "/auth/callback";

/// Process a deep-link URL (naia://auth?key=xxx). Extracted as a function
/// so both the Tauri deep-link plugin callback and the Windows file watcher
/// can share the same parsing + validation logic.
pub(crate) fn process_deep_link_url(
    url_str: &str,
    app_handle: &AppHandle,
    oauth_state: Option<&Arc<Mutex<Option<String>>>>,
    source: &str,
) {
    let redacted = url_str.split('?').next().unwrap_or(url_str);
    log_both(&format!(
        "[Naia] Deep link received ({}): {}?[REDACTED]",
        source, redacted
    ));
    let parsed = match url::Url::parse(url_str) {
        Ok(u) => u,
        Err(_) => return,
    };
    if parsed.scheme() == "naia" && parsed.host_str() == Some("app-install") {
        let mut app_id = None;
        let mut store_origin = None;
        let mut install_state = None;
        for (key, value) in parsed.query_pairs() {
            match key.as_ref() {
                "app_id" => app_id = Some(value.to_string()),
                "store_origin" => store_origin = Some(value.to_string()),
                "state" => install_state = Some(value.to_string()),
                _ => return,
            }
        }
        let Some(app_id) = app_id.filter(|value| {
            !value.is_empty()
                && value.len() <= 128
                && value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        }) else {
            return;
        };
        let Some(store_origin) = store_origin.filter(|value| is_trusted_app_store_origin(value)) else {
            return;
        };
        let Some(state) = install_state.filter(|value| {
            !value.is_empty()
                && value.len() <= 128
                && value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        }) else {
            return;
        };
        let states = USED_APP_INSTALL_STATES.get_or_init(|| Mutex::new(HashSet::new()));
        if !lock_or_recover(states, "used_app_install_states").insert(state.clone()) {
            log_both("[Naia] App install deep link rejected: replayed state");
            return;
        }
        let payload = serde_json::json!({
            "appId": app_id,
            "storeOrigin": store_origin,
            "state": state,
        });
        let _ = app_handle.emit("app_install_requested", payload);
        return;
    }
    if parsed.scheme() == "naia" && parsed.host_str() == Some("studio-nva-apply") {
        if let Some((avatar_id, environment)) = studio_nva_apply::parse_deep_link(url_str) {
            studio_nva_apply::enqueue_request(app_handle, avatar_id, environment);
        } else {
            log_both("[Naia] Studio NVA apply deep link rejected: invalid request");
        }
        return;
    }
    // Accept both shapes:
    //   1) Deep link: `naia://auth?...`  ?? host_str() == "auth", path() == ""
    //   2) HTTP callback: `http://127.0.0.1:18792/auth/callback?...`
    //                                   ?? host_str() == "127.0.0.1",
    //                                      path() starts with "/auth"
    // The old guard only matched (1) and silently rejected (2), which
    // broke #341 ?듭뀡 B end-to-end. (Caught by Claude CLI W1.review P0.)
    let is_deep_link_auth = parsed.host_str() == Some("auth");
    let is_http_callback = parsed.path().starts_with("/auth");
    if !is_deep_link_auth && !is_http_callback {
        return;
    }
    let mut key = None;
    let mut code = None;
    let mut user_id = None;
    let mut incoming_state = None;
    let mut channel = None;
    let mut discord_user_id = None;
    let mut discord_channel_id = None;
    let mut discord_target = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "key" => key = Some(v.to_string()),
            "code" => code = Some(v.to_string()),
            "user_id" => user_id = Some(v.to_string()),
            "state" => incoming_state = Some(v.to_string()),
            "channel" => channel = Some(v.to_string()),
            "discord_user_id" | "discordUserId" => discord_user_id = Some(v.to_string()),
            "discord_channel_id" | "discordChannelId" => discord_channel_id = Some(v.to_string()),
            "discord_target" | "discordTarget" => discord_target = Some(v.to_string()),
            _ => {}
        }
    }
    let has_direct_gateway_key = key.as_deref().is_some_and(is_valid_gateway_key)
        || code.as_deref().is_some_and(is_valid_gateway_key);
    if let Some(state_mutex) = oauth_state {
        let expected = lock_or_recover(state_mutex, "oauth_state(deep_link)").clone();
        if let Some(ref expected_val) = expected {
            match &incoming_state {
                Some(s) if s == expected_val => {
                    *lock_or_recover(state_mutex, "oauth_state(clear)") = None;
                }
                Some(_) => {
                    log_both("[Naia] Deep link rejected: state mismatch");
                    // Fixed rejection signal only; never expose callback data to usage telemetry.
                    let _ = app_handle.emit("naia_auth_rejected", ());
                    return;
                }
                None if has_direct_gateway_key => {
                    *lock_or_recover(state_mutex, "oauth_state(clear_direct_key)") = None;
                    log_both("[Naia] Deep link accepted without state: direct gateway key");
                }
                None => {
                    log_both("[Naia] Deep link rejected: missing state parameter");
                    // Fixed rejection signal only; never expose callback data to usage telemetry.
                    let _ = app_handle.emit("naia_auth_rejected", ());
                    return;
                }
            }
        }
    }
    let validated_user_id = user_id.filter(|uid| {
        uid.len() <= 256
            && uid
                .chars()
                .all(|c| c.is_alphanumeric() || c == '-' || c == '_' || c == '.' || c == '@')
    });
    let resolved_key = if key.is_some() {
        key
    } else if let Some(code_val) = code {
        if code_val.starts_with("gw-") {
            Some(code_val)
        } else {
            log_both("[Naia] Deep link rejected: code is not a gateway API key");
            // Fixed rejection signal only; never expose callback data to usage telemetry.
            let _ = app_handle.emit("naia_auth_rejected", ());
            None
        }
    } else {
        None
    };
    if let Some(naia_key) = resolved_key {
        let is_valid = is_valid_gateway_key(&naia_key);
        if is_valid {
            let payload =
                serde_json::json!({ "naiaKey": naia_key, "naiaUserId": validated_user_id });
            let _ = app_handle.emit("naia_auth_complete", payload);
            log_both("[Naia] Naia auth complete ??key received via deep link");
        } else {
            log_both("[Naia] Deep link rejected: invalid key format");
            // Fixed rejection signal only; never expose callback data to usage telemetry.
            let _ = app_handle.emit("naia_auth_rejected", ());
        }
    }
    let is_discord_flow = matches!(channel.as_deref(), Some("discord"))
        || discord_user_id.is_some()
        || discord_channel_id.is_some()
        || discord_target.is_some();
    if is_discord_flow {
        let validated_discord_user_id =
            discord_user_id.filter(|uid| is_valid_discord_snowflake(uid));
        let validated_discord_channel_id =
            discord_channel_id.filter(|cid| is_valid_discord_snowflake(cid));
        let normalized_target = discord_target
            .and_then(|t| {
                let t = t.trim().to_string();
                if t.starts_with("user:") || t.starts_with("channel:") {
                    Some(t)
                } else {
                    None
                }
            })
            .or_else(|| {
                validated_discord_user_id
                    .as_ref()
                    .map(|uid| format!("user:{}", uid))
            })
            .or_else(|| {
                validated_discord_channel_id
                    .as_ref()
                    .map(|cid| format!("channel:{}", cid))
            });
        let payload = serde_json::json!({
            "discordUserId": validated_discord_user_id,
            "discordChannelId": validated_discord_channel_id,
            "discordTarget": normalized_target,
        });
        let _ = app_handle.emit("discord_auth_complete", payload);
        log_both("[Naia] Discord auth complete ??deep link payload received");
    }
}

/// Spawn the OAuth callback HTTP server (#341 ?듭뀡 B).
///
/// Listens on `127.0.0.1:OAUTH_CALLBACK_PORT` for `GET /auth/callback?key=...`
/// and emits the same `naia_auth_complete` Tauri event as the deep-link path.
/// Designed for Linux dev:tauri where `naia://` URI scheme is not registered
/// with the OS ??release builds still use the deep-link path via Tauri plugin.
///
/// **Lifecycle**: best-effort daemon thread. Tauri 醫낅즺 ??OS 媛 listener
/// ?뺣━. 蹂꾨룄 shutdown signal X ??Tauri ?먯껜 醫낅즺媛 異⑸텇.
///
/// **Security**: 127.0.0.1 bind 留?(?몃? ?명꽣?섏씠??X). Cross-site request
/// 李⑤떒 = `Origin`/`Referer` 寃利??놁쓬 (釉뚮씪?곗?媛 GET / 諛쒖떊, ?댁감??CORS X).
/// 寃利앹? `state` CSRF token (process_deep_link_url ?대?) ?쇰줈 ?쒕떎.
pub(crate) fn spawn_oauth_callback_server(
    app_handle: AppHandle,
    oauth_state: Arc<Mutex<Option<String>>>,
) -> Result<(), String> {
    use tiny_http::{Header, Response, Server};

    let bind_addr = format!("127.0.0.1:{}", oauth_callback_port());
    let server = Server::http(&bind_addr).map_err(|e| {
        format!(
            "[Naia] OAuth callback server bind failed ({}): {}",
            bind_addr, e
        )
    })?;

    log_both(&format!(
        "[Naia] OAuth callback server listening on http://{}{}",
        bind_addr, OAUTH_CALLBACK_PATH
    ));

    std::thread::spawn(move || {
        for request in server.incoming_requests() {
            // Only accept GET on the dedicated path. Any other URL ??404.
            let raw_url = request.url().to_string();
            if !raw_url.starts_with(OAUTH_CALLBACK_PATH) {
                let _ = request.respond(Response::from_string("Not Found").with_status_code(404));
                continue;
            }

            // Reuse `process_deep_link_url` so the parameter parsing, state CSRF
            // verification, and event emit stay identical to the deep-link path.
            // The function only inspects scheme-agnostic parts (path + query).
            let url_str = format!("http://127.0.0.1:{}{}", oauth_callback_port(), raw_url);
            process_deep_link_url(&url_str, &app_handle, Some(&oauth_state), "http_callback");

            // Send a small HTML page that closes the tab and informs the user.
            // The browser stays on this page until the user closes it manually.
            let body = oauth_callback_completion_html();
            let response = Response::from_string(body).with_header(
                Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..])
                    .expect("valid header"),
            );
            let _ = request.respond(response);
        }
    });

    Ok(())
}

fn oauth_callback_completion_html() -> &'static str {
    r#"<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>naia 로그인 완료</title><style>body{font-family:system-ui;background:#0f1117;color:#e5e7eb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}.card{background:#1a1d27;border:1px solid #2c303a;padding:32px 40px;border-radius:12px;text-align:center;max-width:420px}h1{margin:0 0 12px;font-size:20px;font-weight:600}p{margin:0;color:#9ca3af;line-height:1.6}</style></head><body><div class="card"><h1>naia 로그인 완료</h1><p>이 창을 닫아도 됩니다. naia 앱으로 돌아가 주세요.</p></div><script>setTimeout(()=>window.close(),1500)</script></body></html>"#
}

#[cfg(test)]
mod oauth_completion_html_tests {
    use super::oauth_callback_completion_html;

    #[test]
    fn completion_page_is_utf8_korean_without_mojibake() {
        let html = oauth_callback_completion_html();

        assert!(html.contains(r#"<meta charset="utf-8">"#));
        assert!(html.contains("naia 로그인 완료"));
        assert!(html.contains("이 창을 닫아도 됩니다. naia 앱으로 돌아가 주세요."));
        assert!(!html.contains("濡쒓렇"));
    }
}

#[cfg(target_os = "linux")]
use webkit2gtk::glib::object::ObjectExt;
#[cfg(target_os = "linux")]
use webkit2gtk::PermissionRequestExt;

// agent-core process handle ???뺣낯 transport=gRPC. child=?꾨줈?몄뒪 lifecycle, tx=硫붿떆吏瑜?dispatcher task(gRPC ?대씪 ?뚯쑀)濡?
struct AgentProcess {
    child: Child,
    lease: Option<AgentChildLease>,
    discord_cleanup: Option<DiscordSpawnCleanup>,
    tx: tokio::sync::mpsc::UnboundedSender<String>,
    shutdown_tx: tokio::sync::mpsc::UnboundedSender<AgentShutdownCommand>,
    shutdown_nonce: zeroize::Zeroizing<String>,
    termination_attempted: bool,
    /// agent-core gRPC listening addr ??寃곌낵 諛섑솚??unary 而ㅻ㎤???? compile_knowledge)媛 蹂꾨룄 ?대씪濡?connect.
    grpc_addr: String,
}

struct AgentShutdownCommand {
    nonce: String,
    result: std::sync::mpsc::SyncSender<AgentShutdownOutcome>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AgentShutdownOutcome {
    Accepted,
    Rejected,
    Ambiguous,
}

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct AgentChildLease {
    version: u8,
    pid: Option<u32>,
    nonce: String,
    marker: String,
    started_at_ms: u64,
    runtime: Option<std::path::PathBuf>,
}

struct AgentChildLeaseLock {
    _file: std::fs::File,
}

/// FR-SHELL-ISO (#425): CASCADE_READY-shaped payload for an adopted (already
/// running, healthy) shared cascade — the same contract the Shell parses from
/// a fresh spawn (localVoiceFacadeUrlFromReady reads facade_port + a tts
/// service entry). Carries both historical service key spellings.
const ADOPTED_CASCADE_READY: &str =
    r#"{"facade_port":8910,"services":[{"kind":"tts","id":"tts"}],"adopted":true}"#;

/// Probe the shared local cascade façade. True only when :8910 answers the
/// health contract with an enabled TTS service — port reachability alone is
/// not readiness (FR-VOICE.14), and an unhealthy bind stays an orphan that
/// kill_stale_cascade may clean.
fn local_cascade_is_healthy() -> bool {
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_millis(700))
        .build();
    match agent.get("http://127.0.0.1:8910/health").call() {
        Ok(resp) => {
            resp.into_json::<serde_json::Value>()
                .ok()
                .and_then(|v| v.get("tts_enabled").and_then(|b| b.as_bool()))
                == Some(true)
        }
        Err(_) => false,
    }
}

fn agent_child_lease_path() -> Result<std::path::PathBuf, String> {
    if let Some(runtime) = e2e_runtime_dir() {
        return Ok(runtime.join("agent-child-lease.json"));
    }
    data_home::child_from_dirs_home(DataHomeChild::AgentChildLease)
        .ok_or_else(|| "agent_lease_home_unavailable".to_string())
}

fn agent_child_lease_lock_path() -> Result<std::path::PathBuf, String> {
    if let Some(runtime) = e2e_runtime_dir() {
        return Ok(runtime.join("agent-child-lease.lock"));
    }
    data_home::child_from_dirs_home(DataHomeChild::AgentChildLeaseLock)
        .ok_or_else(|| "agent_lease_home_unavailable".to_string())
}

fn acquire_agent_child_lease_lock() -> Result<AgentChildLeaseLock, String> {
    acquire_agent_child_lease_lock_at(&agent_child_lease_lock_path()?)
}

fn acquire_agent_child_lease_lock_at(
    path: &std::path::Path,
) -> Result<AgentChildLeaseLock, String> {
    use fs2::FileExt;
    let parent = path
        .parent()
        .ok_or_else(|| "agent_lease_lock_failed".to_string())?;
    std::fs::create_dir_all(parent).map_err(|_| "agent_lease_lock_failed".to_string())?;
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| "agent_lease_lock_failed".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(|_| "agent_lease_lock_failed".to_string())?;
    }
    file.lock_exclusive()
        .map_err(|_| "agent_lease_lock_failed".to_string())?;
    Ok(AgentChildLeaseLock { _file: file })
}

fn read_agent_child_lease_locked(
    _lock: &AgentChildLeaseLock,
) -> Result<Option<AgentChildLease>, String> {
    let path = agent_child_lease_path()?;
    let metadata = match std::fs::metadata(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("agent_lease_read_failed".to_string()),
    };
    if !metadata.is_file() || metadata.len() > 16 * 1024 {
        return Err("agent_lease_invalid".to_string());
    }
    let bytes = std::fs::read(path).map_err(|_| "agent_lease_read_failed".to_string())?;
    let lease = serde_json::from_slice::<AgentChildLease>(&bytes)
        .map_err(|_| "agent_lease_invalid".to_string())?;
    let nonce_valid =
        lease.nonce.len() == 32 && lease.nonce.bytes().all(|byte| byte.is_ascii_hexdigit());
    if lease.version != 1
        || !nonce_valid
        || lease.marker != format!("--naia-agent-child={}", lease.nonce)
        || lease.pid == Some(0)
    {
        return Err("agent_lease_invalid".to_string());
    }
    Ok(Some(lease))
}

fn write_agent_child_lease_locked(
    _lock: &AgentChildLeaseLock,
    lease: &AgentChildLease,
) -> Result<(), String> {
    persist_agent_child_lease_with(lease, |path, bytes| write_owner_only_atomic(path, bytes))
}

fn persist_agent_child_lease_before<T, W, N>(
    lease: &AgentChildLease,
    write: W,
    next: N,
) -> Result<T, String>
where
    W: FnOnce(&AgentChildLease) -> Result<(), String>,
    N: FnOnce() -> Result<T, String>,
{
    write(lease)?;
    next()
}

fn persist_agent_child_lease_with<W>(lease: &AgentChildLease, write: W) -> Result<(), String>
where
    W: FnOnce(&std::path::Path, &[u8]) -> Result<(), String>,
{
    let bytes = serde_json::to_vec(lease).map_err(|_| "agent_lease_invalid".to_string())?;
    write(&agent_child_lease_path()?, &bytes).map_err(|_| "agent_lease_write_failed".to_string())
}

fn remove_matching_agent_child_lease_locked(
    lock: &AgentChildLeaseLock,
    lease: &AgentChildLease,
) -> Result<bool, String> {
    remove_matching_agent_child_lease_with(
        lease,
        || read_agent_child_lease_locked(lock),
        || match std::fs::remove_file(agent_child_lease_path()?) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("agent_lease_remove_failed".to_string()),
        },
    )
}

fn remove_matching_agent_child_lease_with<R, D>(
    lease: &AgentChildLease,
    read: R,
    remove: D,
) -> Result<bool, String>
where
    R: FnOnce() -> Result<Option<AgentChildLease>, String>,
    D: FnOnce() -> Result<(), String>,
{
    if read()?.as_ref().map(|current| current.nonce.as_str()) != Some(lease.nonce.as_str()) {
        return Ok(false);
    }
    remove()?;
    Ok(true)
}

fn new_agent_child_lease(runtime: Option<std::path::PathBuf>) -> Result<AgentChildLease, String> {
    let nonce = new_agent_nonce()?;
    Ok(AgentChildLease {
        version: 1,
        pid: None,
        marker: format!("--naia-agent-child={nonce}"),
        nonce,
        started_at_ms: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        runtime,
    })
}

fn new_agent_nonce() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "agent_lease_rng_failed".to_string())?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn reconcile_agent_child_lease_locked(lock: &AgentChildLeaseLock) -> Result<(), String> {
    let Some(lease) = read_agent_child_lease_locked(lock)? else {
        return Ok(());
    };
    // A force-killed desktop process can leave its direct Node child alive on
    // Windows.  Reap only the exact, nonce-marked child after the platform has
    // verified that its parent Shell process is gone; a live sibling Shell
    // remains protected by the lease below.
    if let Some(pid) = lease.pid {
        let _ = platform::reap_orphaned_agent_process(pid, &lease.marker)?;
    }
    reconcile_agent_child_lease_with(
        &lease,
        |pid| platform::agent_process_marker(pid, &lease.marker),
        || platform::find_agent_process_by_marker(&lease.marker),
        || {
            if let Some(runtime) = lease.runtime.as_deref() {
                quarantine_discord_runtime_files(runtime)
            } else {
                Ok(())
            }
        },
        || remove_matching_agent_child_lease_locked(lock, &lease).map(|_| ()),
    )
}

fn reconcile_agent_child_lease_with<Q, E, C, D>(
    lease: &AgentChildLease,
    query: Q,
    enumerate: E,
    cleanup: C,
    remove: D,
) -> Result<(), String>
where
    Q: FnOnce(u32) -> Result<Option<bool>, String>,
    E: FnOnce() -> Result<bool, String>,
    C: FnOnce() -> Result<(), String>,
    D: FnOnce() -> Result<(), String>,
{
    let live = match lease.pid {
        Some(pid) => match query(pid)? {
            Some(true) => true,
            Some(false) | None => enumerate()?,
        },
        None => enumerate()?,
    };
    if live {
        return Err("agent_lease_live_blocked".to_string());
    }
    cleanup()?;
    remove()?;
    Ok(())
}

/// Owns a freshly spawned child until every startup handshake has succeeded.
/// Any early return after `Command::spawn` either confirms bounded termination
/// or transfers the child and exact Discord runtime to a background reaper.
struct SpawnedAgentChild {
    child: Option<Child>,
    lease: Option<AgentChildLease>,
    discord_cleanup: Option<DiscordSpawnCleanup>,
    pending_reapers: Arc<std::sync::atomic::AtomicUsize>,
}

struct DiscordSpawnCleanup {
    runtime: std::path::PathBuf,
    quarantined: Arc<std::sync::atomic::AtomicBool>,
}

#[derive(Clone, Copy)]
enum OwnedAgentCleanupMode {
    Normal,
    Quarantine,
}

#[derive(Default)]
struct OwnedAgentCleanupOutcome {
    superseded: bool,
    runtime_confirmed: bool,
    lease_removed: bool,
}

impl OwnedAgentCleanupOutcome {
    fn complete(&self, child_reaped: bool) -> bool {
        child_reaped && (self.superseded || (self.runtime_confirmed && self.lease_removed))
    }
}

fn disarm_completed_spawned_lease(
    lease: &mut Option<AgentChildLease>,
    outcome: &OwnedAgentCleanupOutcome,
    child_reaped: bool,
) {
    if outcome.complete(child_reaped) {
        *lease = None;
    }
}

fn require_owned_cleanup_complete(
    outcome: &OwnedAgentCleanupOutcome,
    child_reaped: bool,
    error: &'static str,
) -> Result<(), String> {
    if outcome.complete(child_reaped) {
        Ok(())
    } else {
        Err(error.to_string())
    }
}

fn cleanup_owned_agent_child_locked(
    lock: &AgentChildLeaseLock,
    lease: &AgentChildLease,
    child_reaped: bool,
    cleanup: Option<&DiscordSpawnCleanup>,
    mode: OwnedAgentCleanupMode,
) -> OwnedAgentCleanupOutcome {
    cleanup_owned_agent_child_with(
        lease,
        child_reaped,
        cleanup.is_some(),
        mode,
        || read_agent_child_lease_locked(lock),
        |lease| write_agent_child_lease_locked(lock, lease),
        || platform::find_agent_process_by_marker(&lease.marker),
        || {
            if let Some(cleanup) = cleanup {
                revoke_discord_runtime_files(&cleanup.runtime)
            } else {
                Ok(())
            }
        },
        || {
            if let Some(cleanup) = cleanup {
                cleanup
                    .quarantined
                    .store(true, std::sync::atomic::Ordering::Release);
                quarantine_discord_runtime_files(&cleanup.runtime)
            } else {
                Ok(())
            }
        },
        || remove_matching_agent_child_lease_locked(lock, lease),
    )
}

fn cleanup_owned_agent_child_with<R, W, E, V, Q, D>(
    lease: &AgentChildLease,
    child_reaped: bool,
    runtime_cleanup_required: bool,
    mode: OwnedAgentCleanupMode,
    read: R,
    restore: W,
    enumerate: E,
    revoke: V,
    quarantine: Q,
    remove: D,
) -> OwnedAgentCleanupOutcome
where
    R: FnOnce() -> Result<Option<AgentChildLease>, String>,
    W: FnOnce(&AgentChildLease) -> Result<(), String>,
    E: FnOnce() -> Result<bool, String>,
    V: FnOnce() -> Result<(), String>,
    Q: FnOnce() -> Result<(), String>,
    D: FnOnce() -> Result<bool, String>,
{
    let current = match read() {
        Ok(value) => value,
        Err(_) => return OwnedAgentCleanupOutcome::default(),
    };
    match current.as_ref() {
        Some(value) if value.nonce != lease.nonce => {
            return OwnedAgentCleanupOutcome {
                superseded: true,
                ..OwnedAgentCleanupOutcome::default()
            };
        }
        Some(_) => {}
        None if restore(lease).is_ok() => {}
        None => return OwnedAgentCleanupOutcome::default(),
    }
    let fully_reaped = child_reaped && matches!(enumerate(), Ok(false));
    let runtime_result = if !runtime_cleanup_required {
        Ok(())
    } else if fully_reaped && matches!(mode, OwnedAgentCleanupMode::Normal) {
        revoke()
    } else {
        quarantine()
    };
    if runtime_result.is_err() {
        return OwnedAgentCleanupOutcome::default();
    }
    let mut outcome = OwnedAgentCleanupOutcome {
        runtime_confirmed: true,
        ..OwnedAgentCleanupOutcome::default()
    };
    if fully_reaped {
        outcome.lease_removed = remove().unwrap_or(false);
    }
    outcome
}

fn cleanup_owned_agent_child(
    lease: &AgentChildLease,
    child_reaped: bool,
    cleanup: Option<&DiscordSpawnCleanup>,
    mode: OwnedAgentCleanupMode,
) -> OwnedAgentCleanupOutcome {
    let Ok(lock) = acquire_agent_child_lease_lock() else {
        return OwnedAgentCleanupOutcome::default();
    };
    cleanup_owned_agent_child_locked(&lock, lease, child_reaped, cleanup, mode)
}

impl SpawnedAgentChild {
    fn new(
        child: Child,
        lease: AgentChildLease,
        discord_cleanup: Option<DiscordSpawnCleanup>,
        pending_reapers: Arc<std::sync::atomic::AtomicUsize>,
    ) -> Self {
        Self {
            child: Some(child),
            lease: Some(lease),
            discord_cleanup,
            pending_reapers,
        }
    }

    fn child_mut(&mut self) -> &mut Child {
        self.child.as_mut().expect("spawned child must be present")
    }

    fn into_inner(mut self) -> (Child, AgentChildLease, Option<DiscordSpawnCleanup>) {
        (
            self.child.take().expect("spawned child must be present"),
            self.lease.take().expect("spawned lease must be present"),
            self.discord_cleanup.take(),
        )
    }

    fn finish_explicit_cleanup(&mut self, child_reaped: bool) -> OwnedAgentCleanupOutcome {
        let Some(lease) = self.lease.as_ref() else {
            return OwnedAgentCleanupOutcome {
                superseded: true,
                ..OwnedAgentCleanupOutcome::default()
            };
        };
        let outcome = cleanup_owned_agent_child(
            lease,
            child_reaped,
            self.discord_cleanup.as_ref(),
            OwnedAgentCleanupMode::Quarantine,
        );
        let runtime_confirmed = outcome.superseded || outcome.runtime_confirmed;
        let cleanup = discord_cleanup_retry(self.discord_cleanup.take(), runtime_confirmed);
        let child = self.child.take();
        disarm_completed_spawned_lease(&mut self.lease, &outcome, child_reaped);
        if self.lease.is_none() {
            return outcome;
        }
        let lease = self.lease.take().expect("incomplete cleanup retains lease");
        if child.is_some() || cleanup.is_some() {
            spawn_background_discord_reaper(
                child,
                cleanup,
                lease,
                Arc::clone(&self.pending_reapers),
            );
        } else {
            spawn_background_discord_reaper(
                None,
                cleanup,
                lease,
                Arc::clone(&self.pending_reapers),
            );
        }
        outcome
    }
}

impl Drop for SpawnedAgentChild {
    fn drop(&mut self) {
        let Some(lease) = self.lease.take() else {
            return;
        };
        let outcome = cleanup_owned_agent_child(
            &lease,
            false,
            self.discord_cleanup.as_ref(),
            OwnedAgentCleanupMode::Quarantine,
        );
        let runtime_confirmed = outcome.superseded || outcome.runtime_confirmed;
        let cleanup = discord_cleanup_retry(self.discord_cleanup.take(), runtime_confirmed);
        if let Some(child) = self.child.take() {
            spawn_background_discord_reaper(
                Some(child),
                cleanup,
                lease,
                Arc::clone(&self.pending_reapers),
            );
        } else if cleanup.is_some() {
            spawn_background_discord_reaper(
                None,
                cleanup,
                lease,
                Arc::clone(&self.pending_reapers),
            );
        }
    }
}

fn discord_cleanup_retry(
    cleanup: Option<DiscordSpawnCleanup>,
    runtime_quarantined: bool,
) -> Option<DiscordSpawnCleanup> {
    if runtime_quarantined {
        None
    } else {
        cleanup
    }
}

struct PendingDiscordReaper {
    pending: Arc<std::sync::atomic::AtomicUsize>,
}

impl PendingDiscordReaper {
    fn begin(pending: Arc<std::sync::atomic::AtomicUsize>) -> Self {
        pending.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        Self { pending }
    }
}

impl Drop for PendingDiscordReaper {
    fn drop(&mut self) {
        self.pending
            .fetch_sub(1, std::sync::atomic::Ordering::Release);
    }
}

#[cfg(test)]
fn run_pending_discord_reaper<R, Q>(pending: PendingDiscordReaper, reap_child: R, retry_cleanup: Q)
where
    R: FnOnce(),
    Q: FnOnce(),
{
    reap_child();
    retry_cleanup();
    drop(pending);
}

fn confirm_background_reap_with<W>(mut wait: W) -> bool
where
    W: FnMut() -> std::io::Result<()>,
{
    loop {
        match wait() {
            Ok(()) => return true,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    }
}

fn reap_discord_child_in_background(child: &mut Child) -> bool {
    let _ = child.kill();
    confirm_background_reap_with(|| child.wait().map(|_| ()))
}

struct DiscordReaperOwnership {
    child: Option<Child>,
    cleanup: Option<DiscordSpawnCleanup>,
    lease: AgentChildLease,
    _pending: Option<PendingDiscordReaper>,
}

impl DiscordReaperOwnership {
    fn retry_cleanup(&mut self, child_reaped: bool) -> bool {
        let outcome = cleanup_owned_agent_child(
            &self.lease,
            child_reaped,
            self.cleanup.as_ref(),
            OwnedAgentCleanupMode::Quarantine,
        );
        if outcome.superseded || outcome.runtime_confirmed {
            self.cleanup = None;
        }
        outcome.complete(child_reaped)
    }
}

type DiscordReaperContainer = Arc<Mutex<Option<DiscordReaperOwnership>>>;
type DiscordReaperTask = Box<dyn FnOnce() + Send + 'static>;

fn finish_owned_discord_reaper<T>(ownership: T, confirmed: bool, diagnostic: &'static str) {
    if confirmed {
        drop(ownership);
    } else {
        log_both(&format!("[Naia] {diagnostic}"));
        std::mem::forget(ownership);
    }
}

fn take_discord_reaper_ownership(container: &DiscordReaperContainer) -> DiscordReaperOwnership {
    lock_or_recover(container, "discord_reaper_ownership")
        .take()
        .expect("reaper ownership must be present")
}

fn run_background_discord_reaper(container: DiscordReaperContainer) {
    let mut ownership = take_discord_reaper_ownership(&container);
    let child_reaped = ownership
        .child
        .as_mut()
        .map(reap_discord_child_in_background)
        .unwrap_or(true);
    if child_reaped {
        ownership.child = None;
    }
    let cleanup_confirmed = ownership.retry_cleanup(child_reaped);
    finish_owned_discord_reaper(
        ownership,
        child_reaped && cleanup_confirmed,
        "discord_reaper_wait_or_cleanup_unconfirmed_pending",
    );
}

fn spawn_discord_reaper_task_with<S>(
    container: &DiscordReaperContainer,
    spawn_task: S,
) -> Result<(), String>
where
    S: FnOnce(DiscordReaperTask) -> Result<(), String>,
{
    let thread_container = Arc::clone(container);
    spawn_task(Box::new(move || {
        run_background_discord_reaper(thread_container);
    }))
}

fn recover_failed_discord_reaper_handoff_with<T>(
    container: DiscordReaperContainer,
    terminate_child: T,
) where
    T: FnOnce(&mut Child) -> Result<(), String>,
{
    recover_failed_discord_reaper_handoff_and_cleanup_with(
        container,
        terminate_child,
        |ownership, child_reaped| ownership.retry_cleanup(child_reaped),
    )
}

fn recover_failed_discord_reaper_handoff_and_cleanup_with<T, C>(
    container: DiscordReaperContainer,
    terminate_child: T,
    finish_cleanup: C,
) where
    T: FnOnce(&mut Child) -> Result<(), String>,
    C: FnOnce(&mut DiscordReaperOwnership, bool) -> bool,
{
    let mut ownership = take_discord_reaper_ownership(&container);
    let child_reaped = ownership
        .child
        .as_mut()
        .map(terminate_child)
        .transpose()
        .is_ok();
    if child_reaped {
        ownership.child = None;
    }
    let cleanup_confirmed = finish_cleanup(&mut ownership, child_reaped);
    finish_owned_discord_reaper(
        ownership,
        child_reaped && cleanup_confirmed,
        "discord_reaper_thread_spawn_failed_pending",
    );
}

fn spawn_background_discord_reaper(
    child: Option<Child>,
    cleanup: Option<DiscordSpawnCleanup>,
    lease: AgentChildLease,
    pending_reapers: Arc<std::sync::atomic::AtomicUsize>,
) {
    let container = Arc::new(Mutex::new(Some(DiscordReaperOwnership {
        child,
        cleanup,
        lease,
        _pending: Some(PendingDiscordReaper::begin(pending_reapers)),
    })));
    let spawn_result = spawn_discord_reaper_task_with(&container, |task| {
        std::thread::Builder::new()
            .name("naia-discord-reaper".to_string())
            .spawn(move || task())
            .map(|_| ())
            .map_err(|_| "discord_reaper_thread_spawn_failed".to_string())
    });
    if spawn_result.is_err() {
        log_both("[Naia] discord_reaper_thread_spawn_failed_fallback");
        recover_failed_discord_reaper_handoff_with(container, |child| {
            terminate_and_reap_discord_child(child)
        });
    }
}

// ?좑툘 Rust ??Child drop ???꾨줈?몄뒪瑜?二쎌씠吏 ?딆쓬 ??restart 濡?*guard 援먯껜 ????agent 媛 orphan(gRPC ?쒕쾭 ?붾쪟).
// Drop ?먯꽌 紐낆떆 kill 濡?orphan 諛⑹?(codex 由щ럭 #1). 醫낅즺/replace ?묒そ 而ㅻ쾭.
impl Drop for AgentProcess {
    fn drop(&mut self) {
        finish_agent_process_drop_with(
            self,
            self.termination_attempted,
            |process| graceful_shutdown_and_reap_agent(process).is_ok(),
            |process| terminate_and_reap_discord_child(&mut process.child).is_ok(),
            |process, child_reaped| {
                let _ = process.finish_owned_cleanup(child_reaped);
            },
        );
    }
}

fn finish_agent_process_drop_with<T, G, F, C>(
    target: &mut T,
    termination_attempted: bool,
    graceful: G,
    force_and_reap: F,
    cleanup_owned: C,
) where
    G: FnOnce(&mut T) -> bool,
    F: FnOnce(&mut T) -> bool,
    C: FnOnce(&mut T, bool),
{
    let child_reaped = if termination_attempted {
        // An explicit lifecycle operation already spent the graceful
        // deadline. Do not replay the authenticated drain on Drop, but
        // retain the orphan-prevention guarantee with one bounded
        // force-and-reap attempt.
        force_and_reap(target)
    } else {
        graceful(target)
    };
    cleanup_owned(target, child_reaped);
}

impl AgentProcess {
    fn finish_owned_cleanup(&mut self, child_reaped: bool) -> OwnedAgentCleanupOutcome {
        let Some(lease) = self.lease.as_ref() else {
            return OwnedAgentCleanupOutcome {
                superseded: true,
                ..OwnedAgentCleanupOutcome::default()
            };
        };
        let outcome = cleanup_owned_agent_child(
            lease,
            child_reaped,
            self.discord_cleanup.as_ref(),
            OwnedAgentCleanupMode::Normal,
        );
        if outcome.superseded || outcome.runtime_confirmed {
            self.discord_cleanup = None;
        }
        if outcome.complete(child_reaped) {
            self.lease = None;
        }
        outcome
    }
}

// Naia Gateway + Node Host process handle
struct GatewayProcess {
    child: Child,
    node_host: Option<Child>,
    we_spawned: bool, // only kill on shutdown if we spawned it
}

// YouTube BGM sidecar HTTP server (port 18791) ??#335
// Standalone Node process spawned because the standalone naia-agent submodule
// (preferred over embedded agent/src/index.ts in spawn_agent_core lines 912-928)
// does not contain startYoutubeServer(), so port 18791 was never bound.
struct BgmServerProcess {
    child: Child,
    health_nonce: String,
    port: u16,
}
impl Drop for BgmServerProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        remove_pid_file("bgm-server");
    }
}

// Local cascade supervisor (R2.2b) ??naia-os媛 windows-manager loader(`python -m loader
// launch`)瑜?1媛??ъ씠?쒖뭅濡?援щ룞?쒕떎. loader 媛 Naia Host ???ㅼ젣 ?쒕퉬?ㅻ? spawn쨌媛먮룆?섍퀬,
// ???꾨줈?몄뒪瑜?kill ?섎㈃ loader 媛 ?먯떇?ㅼ쓣 teardown ?쒕떎(?먭꺽 湲덉?쨌濡쒖뺄 ?꾨쿋??.
// Rust ??Child drop ??二쎌씠吏 ?딆쑝誘濡?Drop ?먯꽌 紐낆떆 kill(AgentProcess ?숉삎, orphan 諛⑹?).
struct CascadeProcess {
    child: Child,
    ownership: platform::CascadeOwnership,
    /// stdout `CASCADE_READY {json}` ?섏씠濡쒕뱶(facade_port + services). UI ?곹깭?쒖떆??
    ready: String,
}
impl CascadeProcess {
    /// Stop the supervisor and its exact owned process tree.  The bounded
    /// escalation is deliberately kept here instead of using a global
    /// command-name cleanup so a healthy Cascade adopted by another Shell is
    /// never touched.
    fn terminate(&mut self) {
        // The supervisor may have exited while its loader descendants are
        // still unwinding.  The platform ownership handle/group remains
        // valid, so signal it even after the leader is gone.
        platform::terminate_cascade(Some(&self.ownership), self.child.id());
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(500);
        while std::time::Instant::now() < deadline {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        // Escalate through the same ownership boundary even when the leader
        // exited early: descendants can remain in the private group/job.
        platform::kill_cascade(Some(&self.ownership), self.child.id());
        let _ = self.child.wait();
    }
}
impl Drop for CascadeProcess {
    fn drop(&mut self) {
        self.terminate();
    }
}

/// A process on :8910 is adoptable as local Windows voice only when health
/// identifies the direct Naia Host TensorRT backend. A remote/generic Cascade
/// facade must never be mistaken for the local GPU service.
fn local_voxcpm2_is_healthy() -> bool {
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_millis(700))
        .build();
    match agent.get("http://127.0.0.1:8910/health").call() {
        Ok(resp) => resp
            .into_json::<serde_json::Value>()
            .ok()
            .is_some_and(|value| {
                value.get("ok").and_then(serde_json::Value::as_bool) == Some(true)
                    && value.get("service").and_then(serde_json::Value::as_str)
                        == Some("voxcpm2-tensorrt")
                    && value
                        .get("profile")
                        .and_then(serde_json::Value::as_str)
                        .and_then(|id| {
                            embedded_voxcpm2_profile_registry()
                                .entries
                                .iter()
                                .find(|entry| {
                                    entry.id == id
                                        && entry.status == VOXCPM2_STATUS_RELEASED
                                })
                        })
                        .is_some_and(|profile| {
                            value.get("backend").and_then(serde_json::Value::as_str)
                                == Some(profile.backend.as_str())
                        })
            }),
        Err(_) => false,
    }
}

/// Direct Windows Naia Host TensorRT voice service. Remote Cascade sessions are
/// WebSocket providers owned by the frontend voice layer; they never share
/// this local child-process lifecycle.
struct VoxCpm2Process {
    child: Child,
    ready: String,
    // The shared lock lives exactly as long as the server process record;
    // Drop reaps the child before either this lock or the VRAM lease is released.
    cache_lock: Option<voice_cache::RuntimeLock>,
    reservation: vram_reservation::ReservationLease,
}

/// Owns the reservation while startup is waiting for the child handshake.
/// Returning early or unwinding before readiness still kills and reaps the
/// child before the lease field is dropped.
struct PendingVoxCpm2Child {
    child: Option<Child>,
    reservation: Option<vram_reservation::ReservationLease>,
}

impl PendingVoxCpm2Child {
    fn child_mut(&mut self) -> &mut Child {
        self.child.as_mut().expect("pending voice child is present")
    }

    fn into_parts(mut self) -> (Child, vram_reservation::ReservationLease) {
        (
            self.child.take().expect("pending voice child is present"),
            self.reservation
                .take()
                .expect("pending voice reservation is present"),
        )
    }
}

impl Drop for PendingVoxCpm2Child {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            terminate_and_reap_child(child);
        }
    }
}

impl VoxCpm2Process {
    fn terminate_and_reap(&mut self) {
        terminate_and_reap_child(&mut self.child);
    }
}
impl Drop for VoxCpm2Process {
    fn drop(&mut self) {
        self.terminate_and_reap();
        remove_pid_file("voxcpm2");
    }
}

/// Startup IPC is replayed only within the ADK workspace that produced it.
/// A restart of the same agent keeps this cache, while switching workspaces
/// clears it before the replacement agent is spawned.  Keeping the scope and
/// messages under one mutex makes a late frontend callback fail closed instead
/// of racing a workspace transition.
#[derive(Debug, Default, Clone)]
struct StartupMessageCache {
    adk_path: Option<String>,
    messages: Vec<String>,
}

fn normalize_startup_adk_path(path: &str) -> Option<String> {
    let normalized = path.trim().trim_end_matches(['/', '\\']);
    (!normalized.is_empty()).then(|| normalized.to_string())
}

impl StartupMessageCache {
    fn set_scope(&mut self, adk_path: &str) -> Result<bool, String> {
        let normalized = normalize_startup_adk_path(adk_path)
            .ok_or_else(|| "startup message scope requires an ADK path".to_string())?;
        if self.adk_path.as_deref() == Some(normalized.as_str()) {
            return Ok(false);
        }
        self.adk_path = Some(normalized);
        self.messages.clear();
        Ok(true)
    }

    fn clear_scope(&mut self) {
        self.adk_path = None;
        self.messages.clear();
    }

    fn replay(&self) -> Vec<String> {
        self.messages.clone()
    }

    fn validate_source(&self, source_adk_path: Option<&str>) -> Result<(), String> {
        let source = source_adk_path
            .and_then(normalize_startup_adk_path)
            .ok_or_else(|| "startup message IPC requires an ADK path".to_string())?;
        match self.adk_path.as_deref() {
            Some(active) if active == source => Ok(()),
            Some(_) => Err("stale ADK startup IPC rejected".to_string()),
            None => Err("startup message scope is not bound to an ADK".to_string()),
        }
    }

    fn store(
        &mut self,
        message: String,
        msg_type: &str,
        source_adk_path: Option<&str>,
    ) -> Result<(), String> {
        let source = source_adk_path
            .and_then(normalize_startup_adk_path)
            .ok_or_else(|| "store_startup_message: adk_path is required".to_string())?;
        match self.adk_path.as_deref() {
            Some(active) if active == source => {}
            Some(_) => {
                return Err(
                    "store_startup_message: stale ADK startup message rejected".to_string(),
                );
            }
            None => self.adk_path = Some(source),
        }

        // Deduplicate: replace any existing entry of the same type.
        self.messages.retain(|existing| {
            serde_json::from_str::<serde_json::Value>(existing)
                .ok()
                .and_then(|value| {
                    value
                        .get("type")
                        .and_then(|value| value.as_str())
                        .map(|value| value != msg_type)
                })
                .unwrap_or(true)
        });
        self.messages.push(message);
        Ok(())
    }
}

struct AppState {
    agent: Mutex<Option<AgentProcess>>,
    /// Serializes every agent spawn/publication with Discord repair and quarantine.
    discord_lifecycle: Mutex<()>,
    /// Blocks agent sends and replacement spawns while the frontend hands
    /// control to the native relaunch plugin.
    agent_relaunch_pending: Arc<std::sync::atomic::AtomicBool>,
    /// Process-local fail-closed latch. Only verified explicit repair clears it.
    discord_quarantined: Arc<std::sync::atomic::AtomicBool>,
    /// Blocks every spawn while an unconfirmed child is owned by a background reaper.
    discord_pending_reapers: Arc<std::sync::atomic::AtomicUsize>,
    /// Serializes Discord credential and binding mutations across async Tauri commands.
    /// A single operation owns manifest/key rollback and the corresponding agent restart.
    discord_config_operation: tokio::sync::Mutex<()>,
    /// Server-side cache of binding ids proven usable by the latest live
    /// discovery. The WebView may narrow this set but can never broaden it.
    discord_inbox_authorized_bindings:
        tokio::sync::Mutex<Option<(u64, std::collections::BTreeSet<String>)>>,
    bgm_server: Mutex<Option<BgmServerProcess>>,
    /// Serializes on-demand starts without holding the synchronous process slot
    /// across the sidecar's readiness probe.
    bgm_start: tokio::sync::Mutex<()>,
    cascade: Mutex<Option<CascadeProcess>>,
    /// Serializes asynchronous cascade starts. React dev remounts and repeated
    /// settings events can otherwise both observe an empty `cascade` slot and
    /// launch competing supervisors for the same :8901/:8902/:8910 ports.
    cascade_start: tokio::sync::Mutex<()>,
    /// Windows-only direct Naia Host TensorRT service. It is intentionally
    /// isolated from the legacy local Cascade supervisor.
    voxcpm2: Mutex<Option<VoxCpm2Process>>,
    voxcpm2_start: tokio::sync::Mutex<()>,
    gateway: Mutex<Option<GatewayProcess>>,
    health_monitor_shutdown: Mutex<Option<Arc<std::sync::atomic::AtomicBool>>>,
    /// Random state token for OAuth deep link CSRF protection.
    oauth_state: Arc<Mutex<Option<String>>>,
    /// Active Gemini Live WebSocket proxy session.
    /// Last agent-core restart timestamp ??debounce to prevent restart storms (#226).
    last_agent_restart: Mutex<Option<std::time::Instant>>,
    /// Startup IPC messages (auth_update / notify_config / creds_update) ??replayed
    /// to agent-core after every restart so credentials are never permanently lost.
    /// Deduplicated by type: latest message of each type wins.
    startup_messages: Mutex<StartupMessageCache>,
    /// Guards owned sidecar teardown so `WindowEvent::Destroyed` and macOS `Cmd+Q`
    /// (`RunEvent::ExitRequested` / `RunEvent::Exit`) never leak or double-shutdown.
    runtime_shutdown_started: std::sync::atomic::AtomicBool,
}

struct AuditState {
    db: audit::AuditDb,
}

fn lock_or_recover<'a, T>(mutex: &'a Mutex<T>, name: &str) -> MutexGuard<'a, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            log_both(&format!(
                "[Naia] Recovered poisoned lock: {} (another task failed)",
                name
            ));
            poisoned.into_inner()
        }
    }
}

fn with_discord_lifecycle<T, F>(lifecycle: &Mutex<()>, operation: F) -> T
where
    F: FnOnce() -> T,
{
    let _guard = lock_or_recover(lifecycle, "state.discord_lifecycle");
    operation()
}

fn is_valid_discord_snowflake(value: &str) -> bool {
    let trimmed = value.trim();
    (6..=32).contains(&trimmed.len()) && trimmed.chars().all(|c| c.is_ascii_digit())
}

/// JSON chunk forwarded from agent-core stdout to the frontend
#[derive(Debug, Serialize, Deserialize, Clone)]
#[allow(dead_code)]
struct AgentChunk {
    #[serde(rename = "type")]
    chunk_type: String,
    #[serde(flatten)]
    rest: serde_json::Value,
}

/// Skill manifest info returned from list_skills command
#[derive(Debug, Serialize, Deserialize, Clone)]
struct SkillManifestInfo {
    name: String,
    description: String,
    #[serde(rename = "type")]
    skill_type: String,
    tier: u32,
    source: String,
    #[serde(rename = "gatewaySkill", skip_serializing_if = "Option::is_none")]
    gateway_skill: Option<String>,
}

/// Saved window position/size
#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

const WINDOW_STATE_SETTINGS_DIR: &str = "naia-settings";
const WINDOW_STATE_FILE_NAME: &str = "window-state.json";

#[derive(Debug, Clone, Copy)]
struct WindowBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn monitor_bounds(monitor: &tauri::Monitor) -> WindowBounds {
    let work_area = monitor.work_area();
    WindowBounds {
        x: work_area.position.x,
        y: work_area.position.y,
        width: work_area.size.width,
        height: work_area.size.height,
    }
}

fn clamp_window_state_to_bounds(state: WindowState, bounds: WindowBounds) -> WindowState {
    let max_width = bounds.width.max(1);
    let max_height = bounds.height.max(1);
    let width = state.width.clamp(1, max_width);
    let height = state.height.clamp(1, max_height);

    let max_x = bounds
        .x
        .saturating_add(max_width.saturating_sub(width) as i32);
    let max_y = bounds
        .y
        .saturating_add(max_height.saturating_sub(height) as i32);

    WindowState {
        x: state.x.clamp(bounds.x, max_x.max(bounds.x)),
        y: state.y.clamp(bounds.y, max_y.max(bounds.y)),
        width,
        height,
    }
}

fn centered_window_state(size: PhysicalSize<u32>, bounds: WindowBounds) -> WindowState {
    let max_width = bounds.width.max(1);
    let max_height = bounds.height.max(1);
    let width = size.width.clamp(1, max_width);
    let height = size.height.clamp(1, max_height);
    let x = bounds
        .x
        .saturating_add((max_width.saturating_sub(width) / 2) as i32);
    let y = bounds
        .y
        .saturating_add((max_height.saturating_sub(height) / 2) as i32);
    WindowState {
        x,
        y,
        width,
        height,
    }
}

/// Convert the logical dimensions declared in tauri.conf.json to physical
/// pixels for the monitor where the new window will be centered.
///
/// A hidden Tauri window can report a transient 1x1 outer size before the
/// compositor configures it. Startup must therefore use the declared config
/// dimensions instead of reading geometry from that hidden window.
fn logical_window_size_to_physical(
    logical_width: f64,
    logical_height: f64,
    scale_factor: f64,
) -> PhysicalSize<u32> {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };

    let to_physical = |logical: f64| {
        let logical = if logical.is_finite() && logical > 0.0 {
            logical
        } else {
            1.0
        };
        (logical * scale).round().clamp(1.0, u32::MAX as f64) as u32
    };

    PhysicalSize::new(to_physical(logical_width), to_physical(logical_height))
}

fn centered_window_state_from_config(
    logical_width: f64,
    logical_height: f64,
    scale_factor: f64,
    bounds: WindowBounds,
) -> WindowState {
    centered_window_state(
        logical_window_size_to_physical(logical_width, logical_height, scale_factor),
        bounds,
    )
}

fn configured_window_dimensions(
    app_handle: &AppHandle,
    window_label: &str,
) -> (f64, f64) {
    // These values match the main and E2E tauri.conf.json declarations. The
    // fallback only applies if a config has no window entries at all.
    app_handle
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window_label)
        .or_else(|| app_handle.config().app.windows.first())
        .map(|config| (config.width, config.height))
        .unwrap_or((1366.0, 768.0))
}

fn configured_window_state(
    app_handle: &AppHandle,
    window_label: &str,
    scale_factor: f64,
    bounds: WindowBounds,
) -> WindowState {
    let (logical_width, logical_height) = configured_window_dimensions(app_handle, window_label);
    centered_window_state_from_config(logical_width, logical_height, scale_factor, bounds)
}

fn monitor_for_window_state(
    app_handle: &AppHandle,
    window: &tauri::WebviewWindow,
    state: &WindowState,
) -> Option<tauri::Monitor> {
    let center_x = state.x as f64 + state.width as f64 / 2.0;
    let center_y = state.y as f64 + state.height as f64 / 2.0;
    app_handle
        .monitor_from_point(center_x, center_y)
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
}

fn adk_window_state_path(adk_path: &str) -> Option<std::path::PathBuf> {
    let adk_path = adk_path.trim();
    (!adk_path.is_empty()).then(|| {
        std::path::PathBuf::from(adk_path)
            .join(WINDOW_STATE_SETTINGS_DIR)
            .join(WINDOW_STATE_FILE_NAME)
    })
}

fn window_state_path(_app_handle: &AppHandle) -> Option<std::path::PathBuf> {
    adk_window_state_path(&current_adk_path().ok()?)
}

fn legacy_window_state_path_for(
    app_config_dir: Option<&std::path::Path>,
    isolated_runtime_dir: Option<&std::path::Path>,
    e2e_enabled: bool,
) -> Option<std::path::PathBuf> {
    if e2e_enabled {
        return isolated_runtime_dir.map(|path| path.join(WINDOW_STATE_FILE_NAME));
    }
    app_config_dir.map(|path| path.join(WINDOW_STATE_FILE_NAME))
}

fn legacy_window_state_path(app_handle: &AppHandle) -> Option<std::path::PathBuf> {
    let app_config_dir = app_handle.path().app_config_dir().ok();
    let isolated_runtime_dir = e2e_runtime_dir();
    legacy_window_state_path_for(
        app_config_dir.as_deref(),
        isolated_runtime_dir.as_deref(),
        debug_e2e_enabled(),
    )
}

fn read_window_state_file(path: &std::path::Path) -> Option<WindowState> {
    let data = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&data).ok()
}

fn write_window_state_file(path: &std::path::Path, state: &WindowState) -> bool {
    let bytes = match serde_json::to_vec(state) {
        Ok(bytes) => bytes,
        Err(_) => return false,
    };
    write_owner_only_atomic(path, &bytes).is_ok()
}

/// Read the ADK window state, migrating the old app-config copy only when the
/// ADK does not have a state yet. The legacy file is removed only after the
/// canonical file has been written successfully.
fn load_or_migrate_window_state(
    adk_path: &std::path::Path,
    legacy_path: Option<&std::path::Path>,
) -> Option<WindowState> {
    if adk_path.exists() {
        return read_window_state_file(adk_path);
    }

    let legacy_path = legacy_path?;
    let state = read_window_state_file(legacy_path)?;
    if write_window_state_file(adk_path, &state) {
        let _ = std::fs::remove_file(legacy_path);
    }
    Some(state)
}

fn load_window_state(app_handle: &AppHandle) -> Option<WindowState> {
    let adk_path = window_state_path(app_handle)?;
    load_or_migrate_window_state(
        &adk_path,
        legacy_window_state_path(app_handle).as_deref(),
    )
}

fn save_window_state(app_handle: &AppHandle, state: &WindowState) {
    if let Some(path) = window_state_path(app_handle) {
        let _ = write_window_state_file(&path, state);
    }
}

/// Get log directory (~/.naia/logs/) and ensure it exists
fn log_dir() -> std::path::PathBuf {
    let dir = if std::env::var("CAFE_DEBUG_E2E").ok().as_deref() == Some("1") {
        std::env::var_os("NAIA_E2E_RUNTIME_DIR")
            .map(std::path::PathBuf::from)
            .map(|runtime| runtime.join("logs"))
            .unwrap_or_else(|| data_home::child(DataHomeChild::Logs))
    } else {
        data_home::child(DataHomeChild::Logs)
    };
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Open a log file for a component (append mode, timestamped per session)
fn open_log_file(component: &str) -> Option<std::fs::File> {
    let path = log_dir().join(format!("{}.log", component));
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .ok()
}

/// Write to log file with timestamp
fn log_to_file(msg: &str) {
    if let Some(mut f) = open_log_file("naia") {
        use std::io::Write as _;
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(f, "[{}] {}", secs, msg);
    }
}

/// Important messages ??always stderr + file (visible to users in release)
pub(crate) fn log_both(msg: &str) {
    eprintln!("{}", msg);
    log_to_file(msg);
}

/// Verbose/debug messages ??file always, stderr only in debug builds
/// Use for progress updates, retries, and diagnostics that users don't need to see
pub(crate) fn log_verbose(msg: &str) {
    if cfg!(debug_assertions) {
        eprintln!("{}", msg);
    }
    log_to_file(msg);
}

fn debug_e2e_flags_enabled(debug: Option<&str>, mode: Option<&str>) -> bool {
    matches!(debug, Some("1" | "true" | "TRUE")) && mode == Some("1")
}

#[cfg_attr(not(all(windows, feature = "webdriver-e2e")), allow(dead_code))]
fn e2e_should_auto_allow_permission(e2e: bool, is_microphone: bool) -> bool {
    e2e && is_microphone
}

fn debug_e2e_enabled() -> bool {
    debug_e2e_flags_enabled(
        std::env::var("CAFE_DEBUG_E2E").ok().as_deref(),
        std::env::var("NAIA_E2E_MODE").ok().as_deref(),
    )
}

#[cfg(feature = "webdriver-e2e")]
fn valid_e2e_dev_url(raw: &str) -> Option<url::Url> {
    let parsed = url::Url::parse(raw.trim()).ok()?;
    if parsed.scheme() != "http" || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let loopback = match parsed.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(host)) => host == std::net::Ipv4Addr::LOCALHOST,
        Some(url::Host::Ipv6(host)) => host == std::net::Ipv6Addr::LOCALHOST,
        None => false,
    };
    loopback.then_some(parsed)
}

#[cfg(feature = "webdriver-e2e")]
fn valid_e2e_run_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 64
        && raw
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
}

#[cfg(feature = "webdriver-e2e")]
#[tauri::command]
fn e2e_emit_bgm_event(
    app: tauri::AppHandle,
    action: String,
    video_id: Option<String>,
    title: Option<String>,
) -> Result<(), String> {
    if !debug_e2e_enabled() {
        return Err("e2e runtime is not enabled".to_string());
    }
    let event_type = match action.as_str() {
        "play" | "enqueue" => {
            if !video_id
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty())
                || !title
                    .as_deref()
                    .is_some_and(|value| !value.trim().is_empty())
            {
                return Err("video_id and title are required for play and enqueue".to_string());
            }
            if action == "play" {
                "bgm_youtube_play"
            } else {
                "e2e_bgm_enqueue"
            }
        }
        "stop" => "bgm_youtube_stop",
        _ => return Err("action must be play, enqueue, or stop".to_string()),
    };
    app.emit(
        "agent_response",
        serde_json::json!({ "type": event_type, "videoId": video_id, "title": title }).to_string(),
    )
    .map_err(|error| error.to_string())
}

#[cfg(feature = "webdriver-e2e")]
#[tauri::command]
fn e2e_seed_secure_naia_key(app: tauri::AppHandle, naia_key: String) -> Result<(), String> {
    if !debug_e2e_enabled() {
        return Err("e2e runtime is not enabled".to_string());
    }
    if !is_valid_gateway_key(&naia_key) {
        return Err("invalid e2e Naia key".to_string());
    }
    secure_store_set_current("naiaKey", &naia_key)?;
    if !cascade_has_naia_credential(&app) {
        return Err("e2e Naia key was not visible to the native member gate".to_string());
    }
    Ok(())
}

fn e2e_runtime_dir() -> Option<std::path::PathBuf> {
    if !debug_e2e_enabled() {
        return None;
    }
    std::env::var_os("NAIA_E2E_RUNTIME_DIR")
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
}

/// Get the run directory (~/.naia/run/) for PID files
fn run_dir() -> std::path::PathBuf {
    let dir = e2e_runtime_dir()
        .unwrap_or_else(|| data_home::child(DataHomeChild::Run));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

const PROCESS_RECORD_VERSION: u8 = 1;

/// The single durable ownership record for a managed child.
///
/// A PID is only a locator.  The platform start identities make both the
/// Shell owner and its child unambiguous across crashes and PID reuse.  The
/// record is replaced atomically, so a reader sees either the old complete
/// record or the new complete record.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct ProcessRecord {
    pub version: u8,
    pub child_pid: u32,
    pub child_identity: String,
    pub owner_pid: u32,
    pub owner_identity: String,
}

impl ProcessRecord {
    fn is_valid(&self) -> bool {
        self.version == PROCESS_RECORD_VERSION
            && self.child_pid > 0
            && self.owner_pid > 0
            && !self.child_identity.is_empty()
            && !self.owner_identity.is_empty()
    }
}

fn parse_process_record(bytes: &[u8]) -> Option<ProcessRecord> {
    serde_json::from_slice::<ProcessRecord>(bytes)
        .ok()
        .filter(ProcessRecord::is_valid)
}

pub(crate) fn process_record_path(component: &str) -> std::path::PathBuf {
    run_dir().join(format!("{component}.pid"))
}

/// Read only the new ownership record.  Legacy bare PID files intentionally
/// do not become eligible for cleanup because they have no proof of ownership.
pub(crate) fn read_process_record(component: &str) -> Option<ProcessRecord> {
    let path = process_record_path(component);
    let metadata = std::fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > 16 * 1024 {
        return None;
    }
    parse_process_record(&std::fs::read(path).ok()?)
}

/// Serialize a record to a same-directory temporary file and atomically
/// replace the destination.  The destination is the only lifecycle record;
/// no identity sidecar can drift away from its PID.
fn write_process_record_atomically(path: &std::path::Path, record: &ProcessRecord) -> bool {
    let bytes = match serde_json::to_vec(record) {
        Ok(bytes) => bytes,
        Err(error) => {
            log_verbose(&format!(
                "[Naia] Could not serialize process record {}: {error}",
                path.display()
            ));
            return false;
        }
    };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let component = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("process")
        .replace('.', "_");
    let temp = path.with_file_name(format!(".{component}.{}.{}.tmp", std::process::id(), stamp));
    let result = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        platform::replace_file_atomically(&temp, path)
    })();
    let _ = std::fs::remove_file(&temp);
    if let Err(error) = result {
        log_verbose(&format!(
            "[Naia] Could not atomically write process record {}: {error}",
            path.display()
        ));
        return false;
    }
    true
}

/// Serialize access to one component record.  The lock is advisory and
/// transient; a crashed Shell releases it through the operating system.  It
/// is not used as ownership evidence and is never consulted for cleanup.
pub(crate) fn with_process_record_lock<R>(
    component: &str,
    operation: impl FnOnce() -> R,
) -> Option<R> {
    use fs2::FileExt;

    let lock_path = run_dir().join(format!("{component}.pid.lock"));
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(lock_path)
        .ok()?;
    file.lock_exclusive().ok()?;
    Some(operation())
}

fn current_process_record(child_pid: u32) -> Option<ProcessRecord> {
    Some(ProcessRecord {
        version: PROCESS_RECORD_VERSION,
        child_pid,
        child_identity: platform::process_identity(child_pid)?,
        owner_pid: std::process::id(),
        owner_identity: platform::process_identity(std::process::id())?,
    })
}

fn process_record_owner_is_live(record: &ProcessRecord) -> bool {
    match platform::process_identity(record.owner_pid) {
        Some(identity) => identity == record.owner_identity,
        None => platform::is_pid_alive(record.owner_pid),
    }
}

/// Return true only when the recorded owner is provably gone or its PID has
/// been reused.  An owner whose identity cannot currently be queried remains
/// protected by the conservative `is_pid_alive` fallback.
pub(crate) fn process_record_owner_is_dead(record: &ProcessRecord) -> bool {
    !process_record_owner_is_live(record)
}

/// Return true only when the target PID currently has the recorded start
/// identity.  A missing or changed identity is never a kill authorization.
pub(crate) fn process_record_child_is_exact(record: &ProcessRecord) -> bool {
    platform::process_identity(record.child_pid)
        .is_some_and(|identity| identity == record.child_identity)
}

pub(crate) fn process_record_owned_by_current_shell(record: &ProcessRecord) -> bool {
    record.owner_pid == std::process::id()
        && platform::process_identity(record.owner_pid)
            .is_some_and(|identity| identity == record.owner_identity)
}

fn process_record_write_allowed(
    existing: &ProcessRecord,
    candidate: &ProcessRecord,
    existing_owner_live: bool,
) -> bool {
    let same_owner = existing.owner_pid == candidate.owner_pid
        && existing.owner_identity == candidate.owner_identity;
    same_owner || !existing_owner_live
}

/// Re-check the record and both process identities immediately before a kill.
pub(crate) fn process_record_can_be_reaped(record: &ProcessRecord) -> bool {
    let owner_identity = platform::process_identity(record.owner_pid);
    let owner_alive = platform::is_pid_alive(record.owner_pid);
    let child_identity = platform::process_identity(record.child_pid);
    process_record_can_be_reaped_with(
        record,
        owner_identity.as_deref(),
        owner_alive,
        child_identity.as_deref(),
    )
}

/// Pure ownership policy used by focused regression tests.  An unavailable
/// owner identity is safe only when the owner is also known to be gone; the
/// child must still have the exact recorded identity.
pub(crate) fn process_record_can_be_reaped_with(
    record: &ProcessRecord,
    observed_owner_identity: Option<&str>,
    owner_alive: bool,
    observed_child_identity: Option<&str>,
) -> bool {
    let owner_dead = match observed_owner_identity {
        Some(identity) => identity != record.owner_identity,
        None => !owner_alive,
    };
    owner_dead && observed_child_identity == Some(record.child_identity.as_str())
}

/// Read PID from a PID file.  Existing diagnostic/status consumers remain
/// compatible with both the new JSON record and legacy bare PID files.
#[allow(dead_code)]
fn read_pid_file(component: &str) -> Option<u32> {
    let path = process_record_path(component);
    let bytes = std::fs::read(path).ok()?;
    parse_process_record(&bytes)
        .map(|record| record.child_pid)
        .or_else(|| {
            std::str::from_utf8(&bytes)
                .ok()
                .and_then(|value| value.trim().parse().ok())
        })
}

/// Remove a record only when it is still the exact record supplied by the
/// caller.  Callers that use this function during cleanup already hold the
/// component lock.
pub(crate) fn remove_process_record_if_matches_locked(
    component: &str,
    expected: &ProcessRecord,
) -> bool {
    if read_process_record(component).as_ref() != Some(expected) {
        return false;
    }
    std::fs::remove_file(process_record_path(component)).is_ok()
}

pub(crate) fn process_record_matches(component: &str, expected: &ProcessRecord) -> bool {
    read_process_record(component).as_ref() == Some(expected)
}

/// Kill the BGM child left in the record while its readiness probe was still
/// running.  This path has no `Child` handle, so it must take the component
/// lock and prove the current Shell owns both identities immediately before
/// the targeted kill.  A record from another Shell is left untouched.
fn terminate_untracked_bgm_record() {
    let _ = with_process_record_lock("bgm-server", || {
        let Some(record) = read_process_record("bgm-server") else {
            return;
        };
        if !process_record_owned_by_current_shell(&record)
            || !process_record_child_is_exact(&record)
            || !process_record_matches("bgm-server", &record)
            || !platform::pid_command_line(record.child_pid)
                .is_some_and(|cmdline| bgm_sidecar_cmdline(&cmdline))
        {
            return;
        }

        // Revalidate after the command-line read: PID reuse or a concurrent
        // record replacement must never turn this into an unrelated kill.
        if !process_record_owned_by_current_shell(&record)
            || !process_record_child_is_exact(&record)
            || !process_record_matches("bgm-server", &record)
        {
            return;
        }
        log_verbose(&format!(
            "[Naia] Terminating untracked BGM sidecar from PID file (PID {})",
            record.child_pid
        ));
        platform::kill_pid(record.child_pid);
    });
}

/// Remove the current Shell's record.  A record written by another live
/// Shell, a legacy PID file, or an unverifiable record is left untouched.
fn remove_pid_file(component: &str) {
    let Some(owner_identity) = platform::process_identity(std::process::id()) else {
        log_verbose(&format!(
            "[Naia] Cannot remove {component} record without owner identity"
        ));
        return;
    };
    let owner_pid = std::process::id();
    let _ = with_process_record_lock(component, || {
        let Some(record) = read_process_record(component) else {
            return;
        };
        if record.owner_pid == owner_pid && record.owner_identity == owner_identity {
            let _ = remove_process_record_if_matches_locked(component, &record);
        } else {
            log_verbose(&format!(
                "[Naia] Preserving {component} record owned by another Shell"
            ));
        }
    });
}

fn write_pid_file(component: &str, pid: u32) -> bool {
    let Some(record) = current_process_record(pid) else {
        log_verbose(&format!(
            "[Naia] Refusing unverifiable {component} process record (PID {pid})"
        ));
        return false;
    };
    let Some(written) = with_process_record_lock(component, || {
        if let Some(existing) = read_process_record(component) {
            if !process_record_write_allowed(
                &existing,
                &record,
                process_record_owner_is_live(&existing),
            ) {
                log_verbose(&format!(
                    "[Naia] Preserving live {component} record owned by another Shell"
                ));
                return false;
            }
        }
        write_process_record_atomically(&process_record_path(component), &record)
    }) else {
        log_verbose(&format!(
            "[Naia] Could not lock {component} process record; leaving it unchanged"
        ));
        return false;
    };
    if written {
        log_verbose(&format!(
            "[Naia] Process record written: {} (PID {})",
            process_record_path(component).display(),
            pid
        ));
    }
    written
}

#[cfg(test)]
mod process_record_tests {
    use super::*;

    fn record() -> ProcessRecord {
        ProcessRecord {
            version: PROCESS_RECORD_VERSION,
            child_pid: 41,
            child_identity: "child-start-1".to_string(),
            owner_pid: 40,
            owner_identity: "owner-start-1".to_string(),
        }
    }

    #[test]
    fn legacy_bare_pid_is_not_a_reclaimable_record() {
        assert!(parse_process_record(b"41").is_none());
    }

    #[test]
    fn live_recorded_owner_cannot_be_reaped() {
        let value = record();
        assert!(!process_record_can_be_reaped_with(
            &value,
            Some("owner-start-1"),
            true,
            Some("child-start-1"),
        ));
    }

    #[test]
    fn owner_pid_reuse_is_treated_as_dead_old_owner() {
        let value = record();
        assert!(process_record_can_be_reaped_with(
            &value,
            Some("owner-start-2"),
            true,
            Some("child-start-1"),
        ));
    }

    #[test]
    fn dead_owner_and_exact_child_can_be_reaped() {
        let value = record();
        assert!(process_record_can_be_reaped_with(
            &value,
            None,
            false,
            Some("child-start-1"),
        ));
    }

    #[test]
    fn reused_child_pid_cannot_be_reaped() {
        let value = record();
        assert!(!process_record_can_be_reaped_with(
            &value,
            None,
            false,
            Some("child-start-2"),
        ));
    }

    #[test]
    fn unverifiable_live_owner_is_protected() {
        let value = record();
        assert!(!process_record_can_be_reaped_with(
            &value,
            None,
            true,
            Some("child-start-1"),
        ));
    }

    #[test]
    fn record_serializes_both_owner_and_child_identities() {
        let value = serde_json::to_value(record()).expect("record is serializable");
        assert_eq!(value["owner_identity"], "owner-start-1");
        assert_eq!(value["child_identity"], "child-start-1");
    }

    #[test]
    fn live_foreign_owner_rejects_record_replacement() {
        let existing = record();
        let candidate = ProcessRecord {
            child_pid: 42,
            child_identity: "child-start-2".to_string(),
            owner_pid: 99,
            owner_identity: "owner-start-9".to_string(),
            ..existing.clone()
        };
        assert!(!process_record_write_allowed(&existing, &candidate, true));
        assert!(process_record_write_allowed(&existing, &candidate, false));
    }

    #[test]
    fn same_owner_may_refresh_its_component_record() {
        let existing = record();
        let candidate = ProcessRecord {
            child_pid: 42,
            child_identity: "child-start-2".to_string(),
            ..existing.clone()
        };
        assert!(process_record_write_allowed(&existing, &candidate, true));
    }

    /// #684 regression on a real Windows process: a Shell that exited while
    /// another process still holds its handle must not keep its record "live".
    #[cfg(windows)]
    #[test]
    fn exited_owner_with_open_handle_is_not_live() {
        use std::process::{Command, Stdio};
        // `cmd` with a piped stdin waits for input, so it stays running until killed.
        let mut child = Command::new("cmd")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn cmd");
        let pid = child.id();
        let identity = platform::process_identity(pid).expect("running process has an identity");
        let stale = ProcessRecord {
            version: PROCESS_RECORD_VERSION,
            child_pid: pid,
            child_identity: identity.clone(),
            owner_pid: pid,
            owner_identity: identity,
        };
        assert!(process_record_owner_is_live(&stale));

        child.kill().expect("kill cmd");
        child.wait().expect("reap cmd");
        // `child` still owns its process handle here, exactly like the external
        // handle holder that kept the dead Shell's process object alive.
        assert_eq!(platform::process_identity(pid), None);
        assert!(!platform::is_pid_alive(pid));
        assert!(!process_record_owner_is_live(&stale));
        assert!(process_record_owner_is_dead(&stale));
        // A dead child is never kill-eligible.
        assert!(!process_record_child_is_exact(&stale));

        let candidate = current_process_record(std::process::id())
            .expect("current Shell has an identity");
        assert!(process_record_write_allowed(
            &stale,
            &candidate,
            process_record_owner_is_live(&stale),
        ));
        drop(child);
    }
}

// Note: is_pid_alive, kill_pid, and cleanup_orphan_processes live in the
// platform module so they can use native APIs (windows-sys / libc) instead of
// spawning `tasklist`/`taskkill` ??which would flash a console window in a GUI
// Tauri app and intermittently emit `ERROR_NO_DATA (0x800700e8)` on Windows.

/// Start periodic Gateway health monitoring in a background thread.
/// Emits `gateway_status` events to the frontend and attempts restart on failure.
/// Returns an Arc<AtomicBool> that can be set to `true` to stop the monitor.
fn start_gateway_health_monitor(app_handle: AppHandle) -> Arc<std::sync::atomic::AtomicBool> {
    let shutdown = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let shutdown_flag = shutdown.clone();
    thread::spawn(move || {
        let interval = std::time::Duration::from_secs(30);
        let mut consecutive_failures: u32 = 0;

        loop {
            thread::sleep(interval);
            if shutdown_flag.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }

            let healthy = check_gateway_health_sync();

            if healthy {
                if consecutive_failures > 0 {
                    log_both("[Naia] Gateway recovered");
                    consecutive_failures = 0;
                }
                let _ = app_handle.emit(
                    "gateway_status",
                    serde_json::json!({ "running": true, "healthy": true }),
                );
            } else {
                consecutive_failures += 1;
                log_verbose(&format!(
                    "[Naia] Gateway health check failed (consecutive: {})",
                    consecutive_failures
                ));
                let _ = app_handle.emit(
                    "gateway_status",
                    serde_json::json!({
                        "running": false,
                        "healthy": false,
                        "failures": consecutive_failures
                    }),
                );

                // Auto-restart after 3 consecutive failures
                if consecutive_failures >= 3 {
                    log_both("[Naia] Attempting Gateway restart...");
                    let restart_result = {
                        let state = app_handle.state::<AppState>();
                        let guard_result = state.gateway.lock();
                        if let Ok(mut guard) = guard_result {
                            // Kill existing if any
                            if let Some(mut old) = guard.take() {
                                if let Some(ref mut nh) = old.node_host {
                                    let _ = nh.kill();
                                }
                                if old.we_spawned {
                                    let _ = old.child.kill();
                                }
                            }
                            // Try to respawn
                            match spawn_gateway() {
                                Ok(process) => {
                                    let managed = process.we_spawned;
                                    *guard = Some(process);
                                    Some(managed)
                                }
                                Err(e) => {
                                    log_both(&format!("[Naia] Gateway restart failed: {}", e));
                                    None
                                }
                            }
                        } else {
                            None
                        }
                    };
                    if let Some(managed) = restart_result {
                        consecutive_failures = 0;
                        log_both(&format!("[Naia] Gateway restarted (managed={})", managed));
                        let _ = app_handle.emit(
                            "gateway_status",
                            serde_json::json!({
                                "running": true,
                                "managed": managed,
                                "restarted": true
                            }),
                        );
                    }
                }
            }
        }
    });
    shutdown
}

/// Run `<node> -v` with a hidden console and return the parsed major version.
///
/// On Windows GUI apps (no console), `Command::output()` without CREATE_NO_WINDOW
/// triggers `ERROR_NO_DATA (0x800700e8)` ??"The pipe is being closed" ??because
/// Rust cannot attach the child's stdio to a non-existent console. `hide_console`
/// sets `CREATE_NO_WINDOW` (no-op on Unix), which fixes the pipe setup.
fn node_major_version<P: AsRef<std::ffi::OsStr>>(node_path: P) -> Option<u32> {
    let mut cmd = Command::new(node_path);
    cmd.arg("-v");
    platform::hide_console(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .trim_start_matches('v')
        .split('.')
        .next()
        .and_then(|s| s.parse().ok())
}

fn absolute_executable_path(path: std::path::PathBuf) -> std::path::PathBuf {
    if let Ok(canonical) = dunce::canonicalize(&path) {
        return canonical;
    }
    if path.is_absolute() || path.components().count() != 1 {
        return path;
    }

    let mut names = vec![path.clone()];
    if cfg!(windows) && path.extension().is_none() {
        names.push(path.with_extension("exe"));
        names.push(path.with_extension("cmd"));
    }
    if let Some(search_path) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&search_path) {
            for name in &names {
                let candidate = directory.join(name);
                if candidate.is_file() {
                    return dunce::canonicalize(&candidate).unwrap_or(candidate);
                }
            }
        }
    }
    path
}

/// Find Node.js binary (system path first, then nvm fallback)
fn find_node_binary() -> Result<std::path::PathBuf, String> {
    // Flatpak bundled node (Linux only)
    #[cfg(target_os = "linux")]
    {
        let flatpak_node = std::path::PathBuf::from("/app/bin/node");
        if flatpak_node.exists() {
            return Ok(flatpak_node);
        }
    }

    // Check system node first
    let node_cmd = if cfg!(windows) { "node.exe" } else { "node" };
    if let Some(major) = node_major_version(node_cmd) {
        if major >= 22 {
            return Ok(absolute_executable_path(std::path::PathBuf::from(node_cmd)));
        }
    }

    let home = data_home::user_home();

    // Windows: check nvm-windows, fnm, and Program Files
    #[cfg(windows)]
    {
        // nvm-windows (NVM_HOME or default AppData\Roaming\nvm)
        let nvm_home = std::env::var("NVM_HOME")
            .unwrap_or_else(|_| format!("{}\\AppData\\Roaming\\nvm", home));
        // fnm (actual installations, not ephemeral multishells)
        let fnm_dir = format!("{}\\AppData\\Local\\fnm_multishells", home);
        let win_dirs = [nvm_home, fnm_dir];
        for dir in &win_dirs {
            if let Ok(entries) = std::fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let node_exe = entry.path().join("node.exe");
                    if node_exe.exists() {
                        if let Some(major) = node_major_version(&node_exe) {
                            if major >= 22 {
                                return Ok(node_exe);
                            }
                        }
                    }
                }
            }
        }
        // Check Program Files (use env var, not hardcoded C:)
        if let Ok(pf) = std::env::var("ProgramFiles") {
            let pf_node = std::path::PathBuf::from(&pf).join("nodejs\\node.exe");
            if pf_node.exists() {
                if let Some(major) = node_major_version(&pf_node) {
                    if major >= 22 {
                        return Ok(pf_node);
                    }
                }
            }
        }
    }

    // Unix: nvm fallback (check both standard ~/.nvm and XDG ~/.config/nvm)
    #[cfg(unix)]
    {
        let nvm_dirs = [
            format!("{}/.nvm/versions/node", home),
            format!("{}/.config/nvm/versions/node", home),
        ];
        for nvm_dir in &nvm_dirs {
            if let Ok(entries) = std::fs::read_dir(nvm_dir) {
                let mut versions: Vec<_> = entries
                    .filter_map(|e| e.ok())
                    .filter_map(|e| {
                        let name = e.file_name().to_string_lossy().to_string();
                        let name = name.trim_start_matches('v').to_string();
                        let major: u32 = name.split('.').next()?.parse().ok()?;
                        if major >= 22 {
                            Some((major, e.path()))
                        } else {
                            None
                        }
                    })
                    .collect();
                versions.sort_by(|a, b| b.0.cmp(&a.0)); // highest first
                if let Some((_, path)) = versions.first() {
                    let node_bin = path.join("bin/node");
                    if node_bin.exists() {
                        return Ok(node_bin);
                    }
                }
            }
        }
    }

    Err("Node.js 22+ not found (checked system PATH and nvm/fnm)".to_string())
}

/// Resolve the Node.js binary used by a child process.
///
/// Explicit environment overrides remain highest priority. Installed builds then
/// use the runtime staged in Tauri's resource directory, while development builds
/// retain the existing system/nvm/fnm fallback chain.
fn select_node_binary<F, G>(
    env_override: Option<std::ffi::OsString>,
    find_bundled: F,
    find_system: G,
) -> std::path::PathBuf
where
    F: FnOnce() -> Option<std::path::PathBuf>,
    G: FnOnce() -> Result<std::path::PathBuf, String>,
{
    if let Some(path) = env_override {
        return absolute_executable_path(std::path::PathBuf::from(path));
    }
    if let Some(path) = find_bundled() {
        return path;
    }
    find_system().unwrap_or_else(|_| {
        std::path::PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" })
    })
}

fn resolve_spawn_node(app_handle: &AppHandle, env_name: &str) -> String {
    select_node_binary(
        std::env::var_os(env_name),
        || platform::find_bundled_node(app_handle),
        find_node_binary,
    )
    .to_string_lossy()
    .to_string()
}

/// Check if Naia Gateway is already running (blocking, for setup use)
fn check_gateway_health_sync() -> bool {
    // Gateway (openclaw) removed ??naia-agent handles all tools directly.
    false
}

// find_gateway_paths removed ??openclaw gateway no longer used (#201)

/// Load bootstrap config from bundled template file, with hardcoded fallback.
/// Single source of truth: config/defaults/gateway-bootstrap.json
fn load_bootstrap_config() -> serde_json::Value {
    // Search: Flatpak bundle ??dev-mode relative ??hardcoded fallback
    let candidates = [
        "/app/lib/naia-os/gateway-bootstrap.json".to_string(),
        // Dev mode: relative to src-tauri/
        {
            let mut p = std::env::current_exe()
                .unwrap_or_default()
                .parent()
                .unwrap_or(std::path::Path::new("."))
                .to_path_buf();
            // Walk up from target/debug to repo root
            for _ in 0..4 {
                p = p
                    .parent()
                    .unwrap_or(std::path::Path::new("."))
                    .to_path_buf();
            }
            p.join("config/defaults/gateway-bootstrap.json")
                .to_string_lossy()
                .to_string()
        },
    ];
    for candidate in &candidates {
        if let Ok(raw) = std::fs::read_to_string(candidate) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                log_verbose(&format!(
                    "[Naia] Loaded bootstrap config from {}",
                    candidate
                ));
                return val;
            }
        }
    }
    // Hardcoded fallback (should never be needed if build is correct)
    log_verbose("[Naia] Using hardcoded bootstrap config (template file not found)");
    serde_json::json!({
        "gateway": {
            "mode": "local",
            "port": 18789,
            "bind": "loopback",
            "auth": { "mode": "token" },
            "reload": { "mode": "off" }
        },
        "agents": {
            "defaults": {
                "workspace": data_home::tilde_child(DataHomeChild::Workspace)
            }
        },
        "session": {
            "dmScope": "per-channel-peer"
        },
        "hooks": {
            "internal": {
                "enabled": true,
                "entries": {
                    "session-memory": { "enabled": true }
                }
            }
        }
    })
}

/// Gateway (openclaw) removed in #201 ??naia-agent handles all tools directly via stdio.
fn spawn_gateway() -> Result<GatewayProcess, String> {
    Err("Gateway removed: naia-agent handles all tools directly".to_string())
}

// openclaw spawn_node_host and legacy spawn body removed ??see #201

fn normalize_paired_path(path: &std::path::Path) -> String {
    dunce::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
}

fn runtime_git_output(dir: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let dir_string = dir.to_string_lossy().to_string();
    let mut command = std::process::Command::new("git");
    command.args(["-C", dir_string.as_str()]).args(args);
    platform::hide_console(&mut command);
    let output = command
        .output()
        .map_err(|e| format!("git invocation failed for {}: {e}", dir.display()))?;
    if !output.status.success() {
        return Err(format!("git {:?} failed for {}", args, dir.display()));
    }
    String::from_utf8(output.stdout)
        .map(|value| value.trim().to_string())
        .map_err(|e| format!("git output was not UTF-8: {e}"))
}

fn sha256_file_hex(path: &std::path::Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("failed to open {} for SHA256: {e}", path.display()))?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|e| format!("failed to read {} for SHA256: {e}", path.display()))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

/// The paired proto is a content contract. A Windows checkout can use CRLF
/// while build.rs validated the identical LF content, so runtime uses the same
/// canonical representation before comparing its recorded digest.
fn sha256_proto_file_hex(path: &std::path::Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("failed to read {} for SHA256: {e}", path.display()))?;
    Ok(format!(
        "{:x}",
        Sha256::digest(text.replace("\r\n", "\n").as_bytes())
    ))
}

fn validate_runtime_agent_script_override(agent_script: &str) -> Result<(), String> {
    let expected_raw = option_env!("NAIA_AGENT_PAIRED_SCRIPT")
        .ok_or_else(|| "NAIA_AGENT_PAIRED_SCRIPT build evidence missing".to_string())?;
    // On Windows build.rs can embed a canonical extended-length path
    // (`//?/D:/...`) while an environment override arrives as `D:/...`.
    // Normalize both paths before comparing so a genuinely paired dev agent is
    // not rejected merely for its Windows path spelling.
    let expected = normalize_paired_path(std::path::Path::new(expected_raw));
    let actual = normalize_paired_path(std::path::Path::new(agent_script));
    if actual != expected {
        return Err(format!(
            "NAIA_AGENT_SCRIPT must match paired build script {expected}; got {actual}"
        ));
    }
    let paired_root = option_env!("NAIA_AGENT_PAIRED_ROOT")
        .ok_or_else(|| "NAIA_AGENT_PAIRED_ROOT build evidence missing".to_string())?;
    let root_path = std::path::Path::new(paired_root);
    let expected_commit = option_env!("NAIA_AGENT_REQUIRED_COMMIT")
        .ok_or_else(|| "NAIA_AGENT_REQUIRED_COMMIT build evidence missing".to_string())?;
    let actual_commit = runtime_git_output(root_path, &["rev-parse", "HEAD"])?;
    if actual_commit != expected_commit {
        return Err(format!(
            "NAIA_AGENT_SCRIPT checkout commit must remain {expected_commit}; got {actual_commit}"
        ));
    }
    // Ignore request-contract crash-recovery leases under
    // .agents/session-contracts/.recovery/ — a pure runtime artifact (never
    // source, cannot affect the spawned agent) that a concurrent tool call can
    // drop into the dev checkout. Twin of the build.rs / stage-runtime.mjs /
    // tauri-with-mode.mjs paired-clean guards.
    let dirty = runtime_git_output(root_path, &["status", "--porcelain"])?;
    let dirty = dirty
        .lines()
        .filter(|line| !line.trim().is_empty())
        .any(|line| {
            !line.contains(".agents/session-contracts/.recovery/")
                && !line.contains(".agents\\session-contracts\\.recovery\\")
        });
    if dirty {
        return Err("NAIA_AGENT_SCRIPT checkout must remain clean at runtime".to_string());
    }
    let expected_script_hash = option_env!("NAIA_AGENT_PAIRED_SCRIPT_SHA256")
        .ok_or_else(|| "NAIA_AGENT_PAIRED_SCRIPT_SHA256 build evidence missing".to_string())?;
    let actual_script_hash = sha256_file_hex(std::path::Path::new(agent_script))?;
    if actual_script_hash != expected_script_hash {
        return Err(format!(
            "NAIA_AGENT_SCRIPT hash must remain {expected_script_hash}; got {actual_script_hash}"
        ));
    }
    let expected_proto_hash = option_env!("NAIA_AGENT_PAIRED_PROTO_SHA256")
        .ok_or_else(|| "NAIA_AGENT_PAIRED_PROTO_SHA256 build evidence missing".to_string())?;
    let proto_path = root_path.join("src/main/adapters/grpc/naia_agent.proto");
    let actual_proto_hash = sha256_proto_file_hex(&proto_path)?;
    if actual_proto_hash != expected_proto_hash {
        return Err(format!(
            "NAIA_AGENT_PROTO hash must remain {expected_proto_hash}; got {actual_proto_hash}"
        ));
    }
    Ok(())
}

fn resolve_paired_bundled_agent_script(app_handle: &AppHandle) -> Result<String, String> {
    let resource_dir = app_handle
        .path()
        .resource_dir()
        .map_err(|e| format!("resource_dir unavailable for bundled paired agent: {e}"))?;
    let bundled = resource_dir.join("agent/scripts/builds/agent-stdio-entry.mjs");
    if !bundled.exists() {
        return Err(format!(
            "NAIA_AGENT_SCRIPT is required unless paired bundled agent exists at {}",
            bundled.display()
        ));
    }
    let expected_script_hash = option_env!("NAIA_AGENT_PAIRED_SCRIPT_SHA256")
        .ok_or_else(|| "NAIA_AGENT_PAIRED_SCRIPT_SHA256 build evidence missing".to_string())?;
    let actual_script_hash = sha256_file_hex(&bundled)?;
    if actual_script_hash != expected_script_hash {
        return Err(format!(
            "bundled paired agent script hash must remain {expected_script_hash}; got {actual_script_hash}"
        ));
    }

    let bundled_proto = resource_dir.join("agent/dist/main/adapters/grpc/naia_agent.proto");
    if !bundled_proto.exists() {
        return Err(format!(
            "paired bundled agent proto is required at {}",
            bundled_proto.display()
        ));
    }
    let expected_proto_hash = option_env!("NAIA_AGENT_PAIRED_PROTO_SHA256")
        .ok_or_else(|| "NAIA_AGENT_PAIRED_PROTO_SHA256 build evidence missing".to_string())?;
    let actual_proto_hash = sha256_proto_file_hex(&bundled_proto)?;
    if actual_proto_hash != expected_proto_hash {
        return Err(format!(
            "bundled paired agent proto hash must remain {expected_proto_hash}; got {actual_proto_hash}"
        ));
    }

    let normalized = dunce::canonicalize(&bundled).unwrap_or(bundled);
    log_verbose(&format!(
        "[Naia] Found paired bundled agent at: {}",
        normalized.display()
    ));
    Ok(normalized.to_string_lossy().to_string())
}

/// Spawn the Node.js agent-core process with stdio pipes
fn spawn_adk_path_snapshot_with<R>(read_cache: R) -> Option<String>
where
    R: FnOnce() -> Option<String>,
{
    read_cache()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

// Only an explicit isolated data home forbids the Agent's bootstrap fallback.
fn defer_agent_without_workspace(adk_path: Option<&str>, naia_home: Option<&str>) -> bool {
    adk_path.is_none() && naia_home.is_some_and(|home| !home.trim().is_empty())
}

fn spawn_adk_path_snapshot() -> Option<String> {
    if debug_e2e_enabled() {
        if let Ok(path) = std::env::var("NAIA_E2E_ADK_PATH") {
            let path = path.trim().to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
    }
    spawn_adk_path_snapshot_with(|| {
        data_home::read_child_from_dirs_home(DataHomeChild::AdkPath)
    })
}

#[derive(Debug, PartialEq, Eq)]
struct AgentAdkSpawnEnv {
    naia_adk_path: Option<String>,
    naia_settings_dir: Option<std::path::PathBuf>,
    remove_inherited_adk_env: bool,
}

/// Bind the agent child to the Shell adk-path snapshot. When the snapshot is
/// missing, strip inherited leftover `NAIA_ADK_PATH` so a second clone such as
/// `~/naia-adk` cannot become the product memory root.
fn agent_adk_spawn_env(adk_path: Option<&str>) -> AgentAdkSpawnEnv {
    match adk_path.map(str::trim).filter(|value| !value.is_empty()) {
        Some(path) => {
            let path = path.to_string();
            AgentAdkSpawnEnv {
                naia_settings_dir: Some(std::path::PathBuf::from(&path).join("naia-settings")),
                naia_adk_path: Some(path),
                remove_inherited_adk_env: false,
            }
        }
        None => AgentAdkSpawnEnv {
            naia_adk_path: None,
            naia_settings_dir: None,
            remove_inherited_adk_env: true,
        },
    }
}

fn apply_agent_adk_spawn_env(cmd: &mut std::process::Command, adk_path: Option<&str>) {
    let env = agent_adk_spawn_env(adk_path);
    if let Some(path) = env.naia_adk_path.as_deref() {
        cmd.env("NAIA_ADK_PATH", path);
        cmd.env("NAIA_WORKSPACE_ROOT", path);
        if let Some(settings) = env.naia_settings_dir.as_ref() {
            cmd.env("NAIA_SETTINGS_DIR", settings.as_os_str());
        }
        if std::path::Path::new(path).is_dir() {
            let _ = cmd.current_dir(path);
        }
    } else if env.remove_inherited_adk_env {
        cmd.env_remove("NAIA_ADK_PATH");
        cmd.env_remove("NAIA_SETTINGS_DIR");
        cmd.env_remove("NAIA_WORKSPACE_ROOT");
    }
}

fn ensure_no_pending_discord_reaper(
    pending_reapers: &std::sync::atomic::AtomicUsize,
    _discord_repair_bypass: bool,
) -> Result<(), String> {
    if pending_reapers.load(std::sync::atomic::Ordering::Acquire) == 0 {
        Ok(())
    } else {
        Err("discord_agent_reap_pending".to_string())
    }
}

fn direct_agent_command(
    agent_path: &str,
    agent_script: &str,
    tsx_direct: Option<(String, String)>,
) -> Result<(String, Command), String> {
    if agent_script.ends_with(".ts") {
        let (node_bin, tsx_cli) =
            tsx_direct.ok_or_else(|| "agent_direct_tsx_runner_required".to_string())?;
        let mut command = Command::new(&node_bin);
        command.arg(&tsx_cli).arg(agent_script).arg("--stdio");
        Ok((format!("{} {}", node_bin, tsx_cli), command))
    } else {
        let mut command = Command::new(agent_path);
        command.arg(agent_script).arg("--stdio");
        Ok((agent_path.to_string(), command))
    }
}

fn spawn_agent_core(
    app_handle: &AppHandle,
    audit_db: &audit::AuditDb,
    discord_quarantined: &Arc<std::sync::atomic::AtomicBool>,
    discord_pending_reapers: &Arc<std::sync::atomic::AtomicUsize>,
    discord_repair_bypass: bool,
) -> Result<AgentProcess, String> {
    use std::io::Write as _;

    let agent_path = resolve_spawn_node(app_handle, "NAIA_AGENT_PATH");
    log_both(&format!("[Naia] node = {}", agent_path));

    // In dev: tsx for TypeScript direct execution; in prod: compiled JS from bundle
    let agent_script_env = std::env::var("NAIA_AGENT_SCRIPT");
    let agent_script = match &agent_script_env {
        Ok(value) => {
            validate_runtime_agent_script_override(value)?;
            value.clone()
        }
        Err(_) => resolve_paired_bundled_agent_script(app_handle)?,
    };
    let use_tsx = agent_script.ends_with(".ts");
    // TypeScript development runs only through a resolved node + tsx CLI pair.
    // Wrapper commands cannot preserve direct child ownership across platforms.
    let agent_dir = std::path::Path::new(&agent_script)
        .parent()
        .and_then(|p| p.parent())
        .map(std::path::Path::to_path_buf);

    let tsx_direct = if use_tsx {
        agent_dir
            .as_deref()
            .and_then(platform::resolve_tsx_from_agent)
    } else {
        None
    };

    let spawn_adk_path = spawn_adk_path_snapshot();
    if defer_agent_without_workspace(
        spawn_adk_path.as_deref(),
        std::env::var("NAIA_HOME").ok().as_deref(),
    ) {
        log_verbose("[Naia] isolated NAIA_HOME workspace not selected; deferring agent spawn");
        return Err("workspace_not_selected".to_string());
    }
    let (runner, mut cmd) = direct_agent_command(&agent_path, &agent_script, tsx_direct)?;

    ensure_no_pending_discord_reaper(discord_pending_reapers, discord_repair_bypass)?;
    let lease_lock = acquire_agent_child_lease_lock()?;
    reconcile_agent_child_lease_locked(&lease_lock)?;
    let mut child_lease = new_agent_child_lease(None)?;
    let shutdown_nonce = zeroize::Zeroizing::new(new_agent_nonce()?);
    persist_agent_child_lease_before(
        &child_lease,
        |lease| write_agent_child_lease_locked(&lease_lock, lease),
        || Ok(()),
    )?;
    cmd.arg(&child_lease.marker);
    // Cross-platform graceful shutdown capability. This is independent from
    // the Discord credential, is never logged, and the Agent deletes it from
    // its environment before loading runtime modules.
    cmd.env("NAIA_AGENT_SHUTDOWN_NONCE", shutdown_nonce.as_str());

    log_verbose(&format!(
        "[Naia] Starting agent-core: {} {}",
        runner, agent_script
    ));
    // Redirect agent stderr to a log file so crashes are visible in GUI mode
    // (without this, stderr goes to the console which doesn't exist in a windowed app)
    let stderr_stdio = {
        let log_path = log_dir().join("agent-stderr.log");
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .ok()
            .map(Stdio::from)
            .unwrap_or_else(Stdio::inherit)
    };
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr_stdio);

    let mut discord_token_frame: Option<zeroize::Zeroizing<Vec<u8>>> = None;
    let mut discord_runtime_cleanup: Option<std::path::PathBuf> = None;
    apply_agent_adk_spawn_env(&mut cmd, spawn_adk_path.as_deref());

    // Pass naia-settings directory to the agent via env var so it can resolve
    // all user-data paths (sessions, memory, identity) without reading files
    // at runtime. The cache is captured exactly once so a concurrent path
    // update cannot mix settings, Discord runtime, and dispatcher workspaces.
    if let Some(adk_path_str) = spawn_adk_path.as_deref() {
        let settings_dir = std::path::PathBuf::from(adk_path_str).join("naia-settings");
        let bindings_path = settings_dir.join("discord-bindings.json");
        let runtime_dir = settings_dir.join("discord-runtime");
        if discord_runtime_activation_allowed(
            discord_quarantined,
            &runtime_dir,
            discord_repair_bypass,
        ) {
            if let Ok(metadata) = std::fs::metadata(&bindings_path) {
                if metadata.is_file() && metadata.len() <= 512 * 1024 {
                    if let Ok(bindings_json) = std::fs::read_to_string(&bindings_path) {
                        let generation = serde_json::from_str::<serde_json::Value>(&bindings_json)
                            .ok()
                            .and_then(|value| {
                                value.get("generation").and_then(|item| item.as_u64())
                            });
                        if let Some(generation) = generation {
                            if let Ok(token) = read_discord_bot_token() {
                                if validate_discord_token(&token).is_ok() {
                                    std::fs::create_dir_all(&runtime_dir).map_err(|_| {
                                        "discord_runtime_dir_unavailable".to_string()
                                    })?;
                                    child_lease.runtime = Some(runtime_dir.clone());
                                    let generation = generation.to_string();
                                    let authority_path = runtime_dir.join("authority.json");
                                    let authority = serde_json::json!({
                                        "version": 1,
                                        "generation": generation.clone(),
                                    });
                                    let authority_bytes = serde_json::to_vec(&authority)
                                        .map_err(|_| "discord_authority_invalid".to_string())?;
                                    persist_agent_child_lease_before(
                                        &child_lease,
                                        |lease| write_agent_child_lease_locked(&lease_lock, lease),
                                        || {
                                            issue_discord_runtime_authority(
                                                discord_quarantined,
                                                || {
                                                    write_owner_only_atomic(
                                                        &authority_path,
                                                        &authority_bytes,
                                                    )
                                                },
                                                || quarantine_discord_runtime_files(&runtime_dir),
                                            )
                                        },
                                    )?;
                                    cmd.env("NAIA_DISCORD_TOKEN_PIPE", "stdin");
                                    cmd.env("NAIA_DISCORD_BINDINGS_JSON", &bindings_json);
                                    // Outbound delivery uses the same Shell-owned allowlist as
                                    // Discord ingress.  The agent receives opaque destination IDs
                                    // only: bound channels and explicitly allowed users as DMs.
                                    // It never receives a token or arbitrary WebView recipient.
                                    let mut outbound_destinations = Vec::<serde_json::Value>::new();
                                    let mut outbound_users =
                                        std::collections::BTreeSet::<String>::new();
                                    if let Some(bindings) =
                                        serde_json::from_str::<serde_json::Value>(&bindings_json)
                                            .ok()
                                            .and_then(|value| {
                                                value
                                                    .get("bindings")
                                                    .and_then(|item| item.as_array())
                                                    .cloned()
                                            })
                                    {
                                        for binding in bindings {
                                            let binding_id = binding
                                                .get("bindingId")
                                                .and_then(|item| item.as_str());
                                            let guild_id = binding
                                                .get("guildId")
                                                .and_then(|item| item.as_str());
                                            let channel_id = binding
                                                .get("channelId")
                                                .and_then(|item| item.as_str());
                                            if let (
                                                Some(binding_id),
                                                Some(guild_id),
                                                Some(channel_id),
                                            ) = (binding_id, guild_id, channel_id)
                                            {
                                                outbound_destinations.push(serde_json::json!({
                                                    "id": binding_id,
                                                    "kind": "channel",
                                                    "guildId": guild_id,
                                                    "channelId": channel_id,
                                                }));
                                            }
                                            if let Some(users) = binding
                                                .get("allowedUserIds")
                                                .and_then(|item| item.as_array())
                                            {
                                                for user in
                                                    users.iter().filter_map(|item| item.as_str())
                                                {
                                                    outbound_users.insert(user.to_string());
                                                }
                                            }
                                        }
                                    }
                                    for user_id in outbound_users {
                                        outbound_destinations.push(serde_json::json!({
                                            "id": format!("dm_{user_id}"),
                                            "kind": "dm",
                                            "userId": user_id,
                                        }));
                                    }
                                    let outbound_policy = serde_json::json!({
                                        "version": 1,
                                        "destinations": outbound_destinations,
                                    });
                                    if let Ok(outbound_json) =
                                        serde_json::to_string(&outbound_policy)
                                    {
                                        cmd.env("NAIA_DISCORD_OUTBOUND_JSON", outbound_json);
                                    }
                                    cmd.env("NAIA_DISCORD_GENERATION", &generation);
                                    cmd.env(
                                        "NAIA_DISCORD_STATUS_PATH",
                                        runtime_dir.join("status.json"),
                                    );
                                    cmd.env("NAIA_DISCORD_AUTHORITY_PATH", &authority_path);
                                    cmd.env(
                                        "NAIA_DISCORD_DEDUPE_PATH",
                                        runtime_dir.join("dedupe.json"),
                                    );
                                    cmd.env(
                                        "NAIA_DISCORD_INBOX_PATH",
                                        runtime_dir.join("inbox.json"),
                                    );
                                    discord_runtime_cleanup = Some(runtime_dir.clone());
                                    discord_token_frame = Some(token);
                                }
                            }
                        }
                    }
                }
            }
        }
        log_verbose(&format!(
            "[Naia] agent NAIA_ADK_PATH={} NAIA_SETTINGS_DIR={}",
            adk_path_str,
            settings_dir.display()
        ));
    } else {
        log_verbose("[Naia] agent NAIA_ADK_PATH unset; stripped inherited leftover clone env");
    }

    #[cfg(windows)]
    platform::hide_console(&mut cmd);
    let discord_runtime_armed = discord_token_frame.is_some();
    let discord_cleanup = discord_runtime_cleanup
        .as_ref()
        .map(|runtime| DiscordSpawnCleanup {
            runtime: runtime.clone(),
            quarantined: Arc::clone(discord_quarantined),
        });
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            let outcome = cleanup_owned_agent_child_locked(
                &lease_lock,
                &child_lease,
                true,
                discord_cleanup.as_ref(),
                OwnedAgentCleanupMode::Quarantine,
            );
            let runtime_confirmed = outcome.superseded || outcome.runtime_confirmed;
            return finalize_discord_startup_failure(
                format!("Failed to spawn agent-core: {error}"),
                discord_runtime_armed && !outcome.superseded,
                discord_quarantined,
                true,
                runtime_confirmed,
                |_, _| {},
            );
        }
    };
    child_lease.pid = Some(child.id());
    let mut spawned = SpawnedAgentChild::new(
        child,
        child_lease,
        discord_cleanup,
        Arc::clone(discord_pending_reapers),
    );

    let lease_update = write_agent_child_lease_locked(
        &lease_lock,
        spawned
            .lease
            .as_ref()
            .expect("spawned lease must be present"),
    );
    drop(lease_lock);
    if let Err(error) = lease_update {
        return fail_spawned_discord_agent_startup(
            error,
            discord_runtime_armed,
            discord_quarantined,
            &mut spawned,
        );
    }

    if let Some(frame) = discord_token_frame {
        let Some(mut stdin) = spawned.child_mut().stdin.take() else {
            return fail_spawned_discord_agent_startup(
                "discord_token_pipe_unavailable".to_string(),
                discord_runtime_armed,
                discord_quarantined,
                &mut spawned,
            );
        };
        let write_result = stdin.write_all(&frame).and_then(|_| stdin.flush());
        drop(stdin);
        if write_result.is_err() {
            return fail_spawned_discord_agent_startup(
                "discord_token_pipe_failed".to_string(),
                discord_runtime_armed,
                discord_quarantined,
                &mut spawned,
            );
        }
    }

    // gRPC: stdin ? ?곗씠??梨꾨꼸 ?꾨떂(child 媛 蹂댁쑀, 誘몄궗??. stdout = GRPC_LISTENING ?몃뱶?곗씠??+ 濡쒓렇.
    let stdout = match spawned.child_mut().stdout.take() {
        Some(stdout) => stdout,
        None => {
            return fail_spawned_discord_agent_startup(
                "Failed to get agent stdout".to_string(),
                discord_runtime_armed,
                discord_quarantined,
                &mut spawned,
            );
        }
    };

    // ?? gRPC(?뺣낯 transport): stdout ??`GRPC_LISTENING <addr>` ?몃뱶?곗씠??1以꾨쭔 ?쎄퀬 ?섎㉧吏??濡쒓렇 ??
    // ?곗씠???붿껌/?묐떟)??gRPC. agent_response ?대깽?몃뒗 dispatcher ??Chat stream task 媛 ?ш뎄?깊빐 emit.
    let (addr_tx, addr_rx) = std::sync::mpsc::channel::<String>();
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut sent = false;
        for line in reader.lines().map_while(Result::ok) {
            if !sent {
                if let Some(rest) = line.strip_prefix("GRPC_LISTENING ") {
                    let _ = addr_tx.send(rest.trim().to_string());
                    sent = true;
                    continue;
                }
            }
            log_verbose(&format!("[agent] {}", line));
        }
        log_verbose("[Naia] agent-core stdout reader ended");
    });

    // gRPC listening addr ?섏떊(timeout) ??湲곕룞 ?몃뱶?곗씠?? ?ㅽ뙣 = 湲곕룞 ?ㅽ뙣.
    let addr = match addr_rx.recv_timeout(std::time::Duration::from_secs(20)) {
        Ok(addr) => addr,
        Err(_) => {
            return fail_spawned_discord_agent_startup(
                "agent gRPC addr handshake timeout".to_string(),
                discord_runtime_armed,
                discord_quarantined,
                &mut spawned,
            );
        }
    };
    log_both(&format!("[Naia] agent-core gRPC @{}", addr));

    // adk_path (SetWorkspace ?? ??env(NAIA_ADK_PATH) ? ?숈씪 異쒖쿂(~/.naia/adk-path).
    let adk_path = spawn_adk_path.unwrap_or_default();

    // 硫붿떆吏 梨꾨꼸: send_to_agent(sync) ??dispatcher task(async, gRPC ?대씪 ?뚯쑀). nested runtime ?뚰뵾.
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let (shutdown_tx, shutdown_rx) = tokio::sync::mpsc::unbounded_channel::<AgentShutdownCommand>();
    tauri::async_runtime::spawn(agent_shutdown_dispatcher(addr.clone(), shutdown_rx));
    tauri::async_runtime::spawn(agent_dispatcher(
        addr.clone(),
        adk_path,
        rx,
        app_handle.clone(),
        audit_db.clone(),
    ));

    let (child, lease, discord_cleanup) = spawned.into_inner();
    Ok(AgentProcess {
        child,
        lease: Some(lease),
        discord_cleanup,
        tx,
        shutdown_tx,
        shutdown_nonce,
        termination_attempted: false,
        grpc_addr: addr,
    })
}

async fn agent_shutdown_dispatcher(
    addr: String,
    rx: tokio::sync::mpsc::UnboundedReceiver<AgentShutdownCommand>,
) {
    agent_shutdown_dispatcher_with_timeout(addr, rx, AGENT_SHUTDOWN_RPC_TIMEOUT).await;
}

const AGENT_SHUTDOWN_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);
const AGENT_SHUTDOWN_ACK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
const AGENT_GRACEFUL_EXIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(35);
const AGENT_FORCE_REAP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

async fn agent_shutdown_dispatcher_with_timeout(
    addr: String,
    mut rx: tokio::sync::mpsc::UnboundedReceiver<AgentShutdownCommand>,
    rpc_timeout: std::time::Duration,
) {
    while let Some(AgentShutdownCommand { nonce, result }) = rx.recv().await {
        let attempt = tokio::time::timeout(rpc_timeout, async {
            match agent_grpc::AgentGrpc::connect(format!("http://{}", addr)).await {
                Ok(mut client) => client
                    .shutdown(nonce)
                    .await
                    .map_err(|status| Some(status.code())),
                Err(_) => Err(None),
            }
        })
        .await;
        let outcome = match attempt {
            Ok(result) => classify_agent_shutdown_rpc_result(result),
            Err(_) => AgentShutdownOutcome::Ambiguous,
        };
        let _ = result.send(outcome);
    }
}

fn classify_agent_shutdown_rpc_result(
    result: Result<(), Option<tonic::Code>>,
) -> AgentShutdownOutcome {
    match result {
        Ok(()) => AgentShutdownOutcome::Accepted,
        Err(Some(tonic::Code::Unauthenticated | tonic::Code::PermissionDenied)) => {
            AgentShutdownOutcome::Rejected
        }
        Err(_) => AgentShutdownOutcome::Ambiguous,
    }
}

/// gRPC dispatcher ??connect ??SetWorkspace(naia-adk 濡쒕뵫) ??硫붿떆吏 猷⑦봽.
/// chat=Chat stream task(AgentEvent?뭊I JSON emit + audit + memory backup dispatch, 援?stdout reader ?泥?,
/// creds/cancel/approval=unary. send_to_agent(sync) 媛 mpsc 濡?硫붿떆吏瑜??섎┛??
async fn agent_dispatcher(
    addr: String,
    adk_path: String,
    mut rx: tokio::sync::mpsc::UnboundedReceiver<String>,
    app: AppHandle,
    audit_db: audit::AuditDb,
) {
    let mut client = match agent_grpc::AgentGrpc::connect(format!("http://{}", addr)).await {
        Ok(c) => c,
        Err(e) => {
            log_both(&format!("[Naia] agent gRPC connect ?ㅽ뙣: {}", e));
            return;
        }
    };
    match client.set_workspace(adk_path.clone()).await {
        Ok(r) => log_both(&format!(
            "[Naia] SetWorkspace ??loaded={} {}/{}",
            r.loaded, r.provider, r.model
        )),
        Err(e) => log_both(&format!("[Naia] SetWorkspace ?ㅽ뙣: {}", e)),
    }
    // Proactive speech is a session-level server stream, independent from an
    // ordinary chat request. Keep one subscription alive for the shell's main
    // session so activity events can arrive while the input box is idle.
    let (activity_shutdown_tx, mut activity_shutdown_rx) = tokio::sync::watch::channel(0_u64);
    {
        let mut activity_client = client.clone();
        let activity_app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let subscription_epoch = *activity_shutdown_rx.borrow();
                if subscription_epoch == u64::MAX {
                    break;
                }
                let emit_app = activity_app.clone();
                let emit = move |json: String| {
                    let enriched = serde_json::from_str::<serde_json::Value>(&json)
                        .ok()
                        .and_then(|mut value| {
                            value.as_object_mut()?.insert(
                                "subscriptionEpoch".to_string(),
                                serde_json::json!(subscription_epoch),
                            );
                            Some(value.to_string())
                        })
                        .unwrap_or(json);
                    let _ = emit_app.emit("agent_response", &enriched);
                };
                let result = tokio::select! {
                    result = activity_client.subscribe_speech_activities(
                        "agent:main:main".to_string(),
                        emit,
                    ) => result,
                    _ = activity_shutdown_rx.changed() => continue,
                };
                let err = serde_json::json!({
                    "type": "speech_activity_subscription_error",
                    "message": match result {
                        Ok(()) => "grpc speech activity subscription ended".to_string(),
                        Err(e) => format!("grpc speech activity subscription: {}", e),
                    },
                    "retrying": true,
                })
                .to_string();
                let _ = activity_app.emit("agent_response", &err);
                tokio::select! {
                    _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => {},
                    _ = activity_shutdown_rx.changed() => continue,
                }
            }
        });
    }
    while let Some(msg) = rx.recv().await {
        let v: serde_json::Value = match serde_json::from_str(&msg) {
            Ok(v) => v,
            Err(_) => continue,
        };
        match v.get("type").and_then(|x| x.as_str()).unwrap_or("") {
            "chat_request" => {
                let request_id = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let provider_name = v
                    .get("provider")
                    .and_then(|p| p.get("provider"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let model_name = v
                    .get("provider")
                    .and_then(|p| p.get("model"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                audit::record_request_context(&request_id, &provider_name, &model_name);

                let req = match agent_grpc::try_json_to_chat_request(&v) {
                    Ok(req) => req,
                    Err(e) => {
                        audit::finish_request_context(&request_id);
                        let err = serde_json::json!({
                            "type": "error",
                            "requestId": request_id,
                            "message": e.message,
                            "code": e.code,
                        })
                        .to_string();
                        let _ = app.emit("agent_response", &err);
                        continue;
                    }
                };
                let mut c = client.clone();
                let app2 = app.clone();
                let app_err = app.clone(); // emit closure 가 app2 를 move 할 때 에러 경로용 별도 clone
                let db2 = audit_db.clone();
                let req_id_clean = request_id.clone();
                tauri::async_runtime::spawn(async move {
                    let req_id_emit = req_id_clean.clone();
                    let emit = move |json: String| {
                        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&json) {
                            audit::maybe_log_event(&db2, &parsed);
                            let event_type = parsed
                                .get("type")
                                .and_then(|value| value.as_str())
                                .unwrap_or("");
                            if matches!(event_type, "finish" | "error") {
                                audit::finish_request_context(&req_id_emit);
                            }
                            if memory::dispatch_backup_response(&parsed) {
                                return;
                            }
                            if debug_e2e_enabled() {
                                if matches!(event_type, "usage" | "finish") {
                                    let event_request_id = parsed
                                        .get("requestId")
                                        .and_then(|value| value.as_str())
                                        .unwrap_or("");
                                    log_both(&format!(
                                        "[E2E-DEBUG] agent_event requestId={} type={}",
                                        event_request_id, event_type
                                    ));
                                }
                            }
                        }
                        let _ = app2.emit("agent_response", &json);
                    };
                    if let Err(e) = c.chat(req, emit).await {
                        audit::finish_request_context(&req_id_clean);
                        let err = serde_json::json!({"type":"error","requestId":request_id,"message":format!("grpc chat: {}", e)}).to_string();
                        let _ = app_err.emit("agent_response", &err);
                    } else {
                        audit::finish_request_context(&req_id_clean);
                    }
                });
            }
            "creds_update" => {
                let provider = v
                    .get("provider")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let api_key = v
                    .get("apiKey")
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string());
                let naia_key = v
                    .get("naiaKey")
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string());
                let _ = client.update_creds(provider, api_key, naia_key).await;
            }
            "cancel_stream" => {
                let rid = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                audit::finish_request_context(&rid);
                let activity_id = v
                    .get("activityId")
                    .and_then(|x| x.as_str())
                    .map(str::to_string);
                let _ = client.cancel(rid, activity_id).await;
            }
            "configure_speech_profile" => {
                use agent_grpc::pb::configure_speech_profile_request::Profile;

                let session_id = v
                    .get("sessionId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("agent:main:main")
                    .to_string();
                let profile_name = v
                    .get("profile")
                    .and_then(|x| x.as_str())
                    .unwrap_or("disabled");
                let bounded = |key: &str, default: i64, min: i64, max: i64| {
                    v.get(key)
                        .and_then(|x| x.as_i64())
                        .unwrap_or(default)
                        .clamp(min, max)
                };
                let profile = match profile_name {
                    "personal_radio_dj" => {
                        Profile::PersonalRadioDj(agent_grpc::pb::PersonalRadioDjProfile {
                            idle_ms: bounded("idleMs", 120_000, 5_000, 86_400_000),
                            dj_interval_ms: bounded("djIntervalMs", 900_000, 30_000, 86_400_000),
                            timezone: v
                                .get("timezone")
                                .and_then(|x| x.as_str())
                                .unwrap_or("Asia/Seoul")
                                .to_string(),
                            bgm_auto_play_opt_in: v
                                .get("bgmAutoPlayOptIn")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(false),
                            weather_latitude: v.get("weatherLatitude").and_then(|x| x.as_f64()),
                            weather_longitude: v.get("weatherLongitude").and_then(|x| x.as_f64()),
                            weather_consented: v
                                .get("weatherConsented")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(false),
                        })
                    }
                    "exhibition_intro" => {
                        Profile::ExhibitionIntro(agent_grpc::pb::ExhibitionIntroProfile {
                            knowledge_scope: v
                                .get("knowledgeScope")
                                .and_then(|x| x.as_str())
                                .unwrap_or("exhibition")
                                .to_string(),
                            idle_ms: bounded("idleMs", 15_000, 1_000, 3_600_000),
                            intro_interval_ms: bounded("introIntervalMs", 20_000, 2_000, 3_600_000),
                        })
                    }
                    _ => Profile::Disabled(agent_grpc::pb::DisabledSpeechProfile {}),
                };
                let request = agent_grpc::pb::ConfigureSpeechProfileRequest {
                    session_id,
                    profile: Some(profile),
                };
                let request_id = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let result = client.configure_speech_profile(request).await;
                let mut subscription_epoch = *activity_shutdown_tx.borrow();
                if matches!(&result, Ok(true)) {
                    subscription_epoch = subscription_epoch.saturating_add(1);
                    let _ = activity_shutdown_tx.send(subscription_epoch);
                }
                let payload = match result {
                    Ok(ok) => serde_json::json!({
                        "type": "speech_profile_configured",
                        "requestId": request_id,
                        "ok": ok,
                        "profile": profile_name,
                        "subscriptionEpoch": subscription_epoch,
                    }),
                    Err(e) => serde_json::json!({
                        "type": "error",
                        "requestId": request_id,
                        "message": format!("grpc configure speech profile: {}", e),
                    }),
                };
                let _ = app.emit("agent_response", &payload.to_string());
            }
            "yield_speech_activity" => {
                let session_id = v
                    .get("sessionId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("agent:main:main")
                    .to_string();
                let activity_id = v
                    .get("activityId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let request_id = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let payload = match client
                    .yield_speech_activity(session_id, activity_id.clone())
                    .await
                {
                    Ok(result) => serde_json::json!({
                        "type": "speech_activity_yielded",
                        "requestId": request_id,
                        "activityId": activity_id,
                        "ok": result.ok,
                        "resumeToken": result.resume_token,
                        "profileGeneration": result.profile_generation,
                        "yieldGeneration": result.yield_generation,
                    }),
                    Err(e) => serde_json::json!({
                        "type": "error",
                        "requestId": request_id,
                        "activityId": activity_id,
                        "message": format!("grpc yield speech activity: {}", e),
                    }),
                };
                let _ = app.emit("agent_response", &payload.to_string());
            }
            "stop_speech_activity" => {
                let session_id = v
                    .get("sessionId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("agent:main:main")
                    .to_string();
                let activity_id = v
                    .get("activityId")
                    .and_then(|x| x.as_str())
                    .map(str::to_string);
                let request_id = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let result = client
                    .stop_speech_activity(session_id, activity_id.clone())
                    .await;
                let payload = match result {
                    Ok(ok) => serde_json::json!({
                        "type": "speech_activity_stopped",
                        "requestId": request_id,
                        "activityId": activity_id,
                        "ok": ok,
                    }),
                    Err(e) => serde_json::json!({
                        "type": "error",
                        "requestId": request_id,
                        "activityId": activity_id,
                        "message": format!("grpc stop speech activity: {}", e),
                    }),
                };
                let _ = app.emit("agent_response", &payload.to_string());
            }
            "control_speech_activity" => {
                let session_id = v
                    .get("sessionId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("agent:main:main")
                    .to_string();
                let activity_id = v
                    .get("activityId")
                    .and_then(|x| x.as_str())
                    .map(str::to_string);
                let action = v
                    .get("action")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let request_id = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let result = client
                    .control_speech_activity(session_id, activity_id.clone(), action.clone())
                    .await;
                let payload = match result {
                    Ok(ok) => serde_json::json!({
                        "type": "speech_activity_controlled",
                        "requestId": request_id,
                        "activityId": activity_id,
                        "action": action,
                        "ok": ok,
                    }),
                    Err(e) => serde_json::json!({
                        "type": "error",
                        "requestId": request_id,
                        "activityId": activity_id,
                        "message": format!("grpc control speech activity: {}", e),
                    }),
                };
                let _ = app.emit("agent_response", &payload.to_string());
            }
            "approval_response" => {
                let approve = v.get("decision").and_then(|x| x.as_str()) == Some("approve");
                let rid = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let tcid = v
                    .get("toolCallId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let _ = client.approval_response(rid, tcid, approve).await;
            }
            "reload_settings" | "set_workspace" => {
                // ?ъ슜?먭? naia-os ?ㅼ젙?먯꽌 紐⑤뜽/?꾨줈諛붿씠??援먯껜 ??writeNaiaConfig(config.json 湲곕줉) 吏곹썑 ?몃━嫄?
                // ?먯씠?꾪듃媛 naia-settings ?щ줈?????쒖꽦 config 瑜?swap(?뺣낯 R1-2: "startup-only 湲덉?", 硫깅벑).
                // ?ш린???놁씠 紐⑤뜽 ?꾪솚???ㅼ젣 諛섏쁺?섍쾶 ?섎뒗 寃곗꽑(=?ъ슜??"紐⑤뜽 ??諛붾? ?뚭? 李⑤떒).
                match client.set_workspace(adk_path.clone()).await {
                    Ok(r) => log_both(&format!(
                        "[Naia] ReloadSettings ??loaded={} {}/{}",
                        r.loaded, r.provider, r.model
                    )),
                    Err(e) => log_verbose(&format!("[Naia] ReloadSettings ?ㅽ뙣: {}", e)),
                }
            }
            "tool_request" => {
                // ??directToolCall(湲곕룞 ??skill_voicewake/skill_config/skill_sessions ?? ??new-core 誘몄??먯씠??
                // 諛섎뱶??利됱떆 error ?묐떟?댁빞 ?몄씠 120s ?됱뿉 鍮좎?吏 ?딅뒗???쒕∼ 湲덉?, 援?stdio ?숈옉 蹂듭썝).
                let rid = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let rid_err = rid.clone();
                let tool = v
                    .get("toolName")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let mut c = client.clone();
                let app2 = app.clone();
                let app_err = app.clone();
                let db2 = audit_db.clone();
                tauri::async_runtime::spawn(async move {
                    let emit = move |json: String| {
                        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&json) {
                            audit::maybe_log_event(&db2, &parsed);
                            if memory::dispatch_backup_response(&parsed) {
                                return;
                            }
                        }
                        let _ = app2.emit("agent_response", &json);
                    };
                    // transport ?먮윭 ??利됱떆 error ?묐떟 ????洹몃윭硫???directToolCall ????꾩븘?껉퉴吏 ??codex #5).
                    if let Err(e) = c.tool_request(rid_err.clone(), tool, emit).await {
                        let err = serde_json::json!({"type":"error","requestId":rid_err,"message":format!("grpc tool_request: {}", e)}).to_string();
                        let _ = app_err.emit("agent_response", &err);
                    }
                });
            }
            // ?? UC-APP FR-APP: ?섍꼍 app skill(BGM쨌釉뚮씪?곗?쨌workspace) ?멤넂agent 諛곗꽑(??`_=>{}` drop ?쒓굅) ??
            "app_skills" => {
                // FR-APP-1 ?깅줉: wire tools ??pb::ToolSpec(parameters?묳SON 臾몄옄?? tier?뭀ption<i32>).
                let app_id = v
                    .get("appId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let tools: Vec<agent_grpc::pb::ToolSpec> = v
                    .get("tools")
                    .and_then(|t| t.as_array())
                    .map(|arr| {
                        arr.iter()
                            .map(|t| agent_grpc::pb::ToolSpec {
                                name: t
                                    .get("name")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                description: t
                                    .get("description")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                parameters_json: t
                                    .get("parameters")
                                    .map(|p| p.to_string())
                                    .unwrap_or_else(|| "{}".to_string()),
                                tier: t.get("tier").and_then(|x| x.as_i64()).map(|n| n as i32),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let mut c = client.clone();
                // 여기서 기다린다. spawn 후 버리면 등록이 뒤이은 chat_request 보다 늦게
                // 도착할 수 있고, 실패는 아무 데도 남지 않는다 (2026-08-28 17차 적대리뷰 지적).
                // 디스패처는 채널을 순서대로 처리하므로, 여기서 await 하면 등록이 끝난 뒤에야
                // 다음 메시지(대화 요청)가 처리된다.
                //
                // requestId 가 있으면 결과를 프런트에 돌려준다. 그래야 "전달됐다"가 추측이
                // 아니라 사실이 된다 — skill_list/skill_list_response 와 같은 방식이다.
                let rid = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let outcome = c.register_app_skills(app_id, tools).await;
                if let Err(e) = &outcome {
                    log_both(&format!("[Naia] register_app_skills failed: {}", e));
                }
                if !rid.is_empty() {
                    let payload = serde_json::json!({
                        "type": "app_skills_result",
                        "requestId": rid,
                        "ok": outcome.is_ok(),
                        "error": outcome.as_ref().err().map(|e| e.to_string()),
                    })
                    .to_string();
                    let _ = app.emit("agent_response", &payload);
                }
            }
            "app_skills_clear" => {
                let app_id = v
                    .get("appId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let mut c = client.clone();
                // 해제도 같다. 실패를 삼키면 사용자가 껐는데 도구 선언이 뇌에 남는다.
                let rid = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let outcome = c.clear_app_skills(app_id).await;
                if let Err(e) = &outcome {
                    log_both(&format!("[Naia] clear_app_skills failed: {}", e));
                }
                if !rid.is_empty() {
                    let payload = serde_json::json!({
                        "type": "app_skills_result",
                        "requestId": rid,
                        "ok": outcome.is_ok(),
                        "error": outcome.as_ref().err().map(|e| e.to_string()),
                    })
                    .to_string();
                    let _ = app.emit("agent_response", &payload);
                }
            }
            "skill_list" => {
                // ListSkills ??skill_list_response(??fetchAgentSkills 湲곕? ?뺥깭). parameters_json ??parameters ?뚯떛.
                let rid = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let mut c = client.clone();
                let app2 = app.clone();
                tauri::async_runtime::spawn(async move {
                    match c.list_skills().await {
                        Ok(list) => {
                            let tools: Vec<serde_json::Value> = list.tools.iter().map(|t| serde_json::json!({
                                "name": t.name, "description": t.description,
                                "parameters": serde_json::from_str::<serde_json::Value>(&t.parameters_json).unwrap_or_else(|_| serde_json::json!({})),
                            })).collect();
                            let _ = app2.emit("agent_response", &serde_json::json!({"type":"skill_list_response","requestId":rid,"tools":tools}).to_string());
                        }
                        Err(e) => {
                            let _ = app2.emit("agent_response", &serde_json::json!({"type":"error","requestId":rid,"message":format!("grpc list_skills: {}", e)}).to_string());
                        }
                    }
                });
            }
            "app_tool_result" => {
                // FR-APP-3 寃곌낵 二쇱엯: ??app ?ㅽ뻾 寃곌낵 ??agent chat 猷⑦봽 pending resolve.
                let rid = v
                    .get("requestId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let tcid = v
                    .get("toolCallId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let output = v
                    .get("result")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let success = v.get("success").and_then(|x| x.as_bool()).unwrap_or(false);
                let activity_id = v
                    .get("activityId")
                    .and_then(|x| x.as_str())
                    .map(str::to_string);
                let mut c = client.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = c
                        .app_tool_result(rid, tcid, output, success, activity_id)
                        .await;
                });
            }
            "app_install" => {
                // M1: ?⑤꼸 ?ㅼ튂???대쾲 UC-APP ?ㅼ퐫??諛?proto RPC 誘몄젙?? ??AppInstallDialog 臾댄븳 濡쒕뵫 諛⑹? ?꾪빐
                //   利됱떆 誘몄????묐떟(??dialog ???낅┰ raw listener ??router ?고쉶 吏곸젒 ?섏떊). 湲곕뒫?붾뒗 蹂꾨룄 ?댁뒋.
                let _ = app.emit("agent_response", &serde_json::json!({"type":"app_install_result","success":false,"error":"???ㅼ튂???꾩옱 誘몄???new-core ?ㅼ퐫??諛?"}).to_string());
            }
            _ => {}
        }
    }
    let _ = activity_shutdown_tx.send(u64::MAX);
    log_verbose("[Naia] agent dispatcher ended");
}

/// Spawn the standalone YouTube BGM HTTP server (port 18791) ??#335.
///
/// Mirrors `spawn_agent_core`'s tsx-direct resolution pattern (node + tsx
/// cli.mjs from the agent's node_modules, npx fallback). Required because
/// when the standalone naia-agent submodule is preferred (lib.rs:912-928),
/// embedded `agent/src/index.ts::startYoutubeServer()` never runs.
///
/// Safety guarantees mirrored from `spawn_agent_core`:
///  - stderr ??~/.naia/logs/bgm-server-stderr.log (crashes visible in GUI mode)
///  - hide_console on Windows (no console flash in release builds)
///  - kill() called on Tauri WindowEvent::Destroyed (no orphan process)
fn bgm_server_port() -> u16 {
    // FR-SHELL-ISO.1 (#425): the isolated dev instance runs its own sidecar on
    // :18891 so it never fights the production install's :18791.
    if development_instance_enabled() || debug_e2e_enabled() {
        if let Some(port) = valid_port_override(std::env::var("NAIA_BGM_PORT").ok()) {
            return port;
        }
    }
    18791
}

/// Prefer the instance port. If a foreign process still holds it after reclaim,
/// bind an ephemeral port instead of running without a BGM server (#637).
fn allocate_bgm_port(preferred: u16) -> Result<u16, String> {
    reclaim_bgm_port(preferred);
    if !bgm_port_accepts_connection(preferred) {
        return Ok(preferred);
    }
    log_both(&format!(
        "[Naia] BGM preferred port {} is occupied; selecting a free port",
        preferred
    ));
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to allocate a free BGM port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read allocated BGM port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

// A cold Windows install can spend more than ten seconds loading the bundled
// Node tree while Defender scans it. Keep the owned nonce health check, but
// allow enough time for that first launch instead of killing a healthy child.
const BGM_STARTUP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// FR-BGM.13 (#517): true when a command line belongs to our BGM sidecar lineage.
fn bgm_sidecar_cmdline(cmdline: &str) -> bool {
    cmdline.contains("bgm-server-bin.js")
}

#[derive(Debug, PartialEq, Eq)]
enum BgmPortReclaim {
    Free,
    Reclaimed(u32),
    ForeignHolder(u32),
    UnknownHolder(u32),
    ProtectedSidecar(u32),
}

/// Port-reclaim decision with injected probes (unit-testable). Kill only a
/// proven bgm sidecar; a foreign or identity-less holder fails closed.
fn reclaim_bgm_port_with(
    port_owner: impl Fn() -> Option<u32>,
    command_line: impl Fn(u32) -> Option<String>,
    kill: impl Fn(u32) -> bool,
) -> BgmPortReclaim {
    let Some(pid) = port_owner() else {
        return BgmPortReclaim::Free;
    };
    match command_line(pid) {
        Some(cmdline) if bgm_sidecar_cmdline(&cmdline) => {
            if kill(pid) {
                BgmPortReclaim::Reclaimed(pid)
            } else {
                BgmPortReclaim::ProtectedSidecar(pid)
            }
        }
        Some(_) => BgmPortReclaim::ForeignHolder(pid),
        None => BgmPortReclaim::UnknownHolder(pid),
    }
}

/// Reclaim a BGM listener only when its durable record proves that the
/// previous Shell is gone and the listener still has the exact recorded
/// identity.  A sidecar command line by itself is insufficient because a
/// healthy BGM sidecar may belong to another Shell.
fn reclaim_recorded_bgm_if_owned(pid: u32) -> bool {
    with_process_record_lock("bgm-server", || {
        let Some(record) = read_process_record("bgm-server") else {
            return false;
        };
        if record.child_pid != pid
            || !process_record_owner_is_dead(&record)
            || !process_record_matches("bgm-server", &record)
            || !process_record_can_be_reaped(&record)
            || !platform::pid_command_line(pid).is_some_and(|cmdline| bgm_sidecar_cmdline(&cmdline))
        {
            return false;
        }

        // Re-read the owner, child, and record after the command-line query;
        // a PID reuse or concurrent record replacement must never authorize a
        // kill based on the earlier observations.
        if !process_record_can_be_reaped(&record)
            || !process_record_matches("bgm-server", &record)
        {
            return false;
        }
        platform::kill_pid(pid);
        true
    })
    .unwrap_or(false)
}

fn bgm_port_accepts_connection(port: u16) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(200)).is_ok()
}

/// FR-BGM.13 (#517): reclaim the BGM port from a stale sidecar of a dead
/// session before spawning ours. A leftover holder answers the readiness probe
/// with its old nonce, so every spawn fails the owned health check until reboot.
/// Port-owner based, not a global command-line sweep, so the isolated dev
/// instance's sidecar on its own port (#425) is never collateral.
fn reclaim_bgm_port(port: u16) {
    if !bgm_port_accepts_connection(port) {
        return; // fast path: nothing is listening, skip process-table queries
    }
    match reclaim_bgm_port_with(
        || platform::pid_listening_on_port(port),
        platform::pid_command_line,
        reclaim_recorded_bgm_if_owned,
    ) {
        BgmPortReclaim::Free => {}
        BgmPortReclaim::Reclaimed(pid) => {
            log_both(&format!(
                "[Naia] Reclaimed BGM port {} from stale sidecar (PID {})",
                port, pid
            ));
            for _ in 0..10 {
                if !bgm_port_accepts_connection(port) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
        }
        BgmPortReclaim::ForeignHolder(pid) => {
            log_both(&format!(
                "[Naia] WARN BGM port {} is held by a non-sidecar process (PID {}) — leaving it alone",
                port, pid
            ));
        }
        BgmPortReclaim::UnknownHolder(pid) => {
            log_both(&format!(
                "[Naia] WARN BGM port {} holder (PID {}) has no readable command line — leaving it alone",
                port, pid
            ));
        }
        BgmPortReclaim::ProtectedSidecar(pid) => {
            log_both(&format!(
                "[Naia] WARN BGM port {} is held by a sidecar owned by another or unverifiable Shell (PID {}) — leaving it alone",
                port, pid
            ));
        }
    }
}

fn spawn_youtube_bgm_server(app_handle: &AppHandle) -> Result<BgmServerProcess, String> {
    // Node binary ??same resolution chain as spawn_agent_core
    let node_path = resolve_spawn_node(app_handle, "NAIA_BGM_NODE_PATH");
    log_both(&format!("[Naia] node = {}", node_path));

    // BGM entry script ???섍꼍 ?ъ씠?쒖뭅 `@naia/bgm-sidecar` (packages/bgm-sidecar).
    // ?섍꼍(environment) ?덉씠???쒖?(docs/brain-body-environment.md): youtube 異붿텧 ?쒕쾭????substrate)??
    // ?뚯쑀?섎뒗 ?낅┰ ?ъ씠?쒖뭅?? 怨쇨굅??援?monorepo ??naia-os/agent/src/ ???덉뿀?쇰굹(=#335 split ?꾨씫 ?먯씤),
    // ???뚰겕?ㅽ럹?댁뒪 ?⑦궎吏濡??댁쟾. 鍮뚮뱶 ?곗텧臾?dist/*.js) = plain node(tsx 遺덉슂). legacy agent 寃쎈줈??fallback.
    let script_path = std::env::var("NAIA_BGM_SCRIPT").unwrap_or_else(|_| {
        let is_flatpak = std::env::var("FLATPAK").map(|v| v == "1").unwrap_or(false);

        // Dev: prefer source tree
        if !is_flatpak {
            let candidates = [
                "../../bgm-sidecar/dist/bgm-server-bin.js", // shell sidecar (from src-tauri/) ???섍꼍 ?쒖?
                "../bgm-sidecar/dist/bgm-server-bin.js",    // shell sidecar (from shell/)
                "../../agent/src/bgm-server-bin.ts", // legacy embedded agent (from src-tauri/)
                "../agent/src/bgm-server-bin.ts",    // legacy (from shell/)
            ];
            for rel in &candidates {
                let dev_path = std::env::current_dir()
                    .map(|d| d.join(rel))
                    .unwrap_or_default();
                if dev_path.exists() {
                    let normalized = dunce::canonicalize(&dev_path).unwrap_or(dev_path);
                    log_verbose(&format!(
                        "[Naia] Found dev BGM server at: {}",
                        normalized.display()
                    ));
                    return normalized.to_string_lossy().to_string();
                }
            }
        }

        // Prod: bundled via Tauri resources (esbuild output, if added later)
        if let Ok(resource_dir) = app_handle.path().resource_dir() {
            let bundled = resource_dir
                .join("bgm-sidecar")
                .join("dist")
                .join("bgm-server-bin.js");
            if bundled.exists() {
                let normalized = dunce::canonicalize(&bundled).unwrap_or(bundled);
                return normalized.to_string_lossy().to_string();
            }
        }

        // Flatpak fallback
        let flatpak_path =
            std::path::PathBuf::from("/app/lib/naia-os/agent/dist/bgm-server-bin.js");
        if flatpak_path.exists() {
            return flatpak_path.to_string_lossy().to_string();
        }

        // Last-resort relative
        "../agent/src/bgm-server-bin.ts".to_string()
    });

    let use_tsx = script_path.ends_with(".ts");

    // tsx-direct resolution (same pattern as spawn_agent_core lines 1018-1024)
    let agent_dir = std::path::Path::new(&script_path)
        .parent()
        .and_then(|p| p.parent())
        .map(std::path::Path::to_path_buf);

    let tsx_direct = if use_tsx {
        agent_dir
            .as_deref()
            .and_then(platform::resolve_tsx_from_agent)
    } else {
        None
    };

    let (runner, mut cmd) = if let Some((node_bin, tsx_cli)) = tsx_direct {
        let mut c = Command::new(&node_bin);
        c.arg(&tsx_cli).arg(&script_path);
        (format!("{} {}", node_bin, tsx_cli), c)
    } else if use_tsx {
        let npx = std::env::var("NAIA_AGENT_RUNNER").unwrap_or_else(|_| platform::resolve_npx());
        let mut c = Command::new(&npx);
        c.arg("tsx").arg(&script_path);
        (npx, c)
    } else {
        let mut c = Command::new(&node_path);
        c.arg(&script_path);
        (node_path.clone(), c)
    };

    log_verbose(&format!(
        "[Naia] Starting BGM server (#335): {} {}",
        runner, script_path
    ));

    // stderr ??log file (same pattern as spawn_agent_core lines 1047-1056)
    let stderr_stdio = {
        let log_path = log_dir().join("bgm-server-stderr.log");
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .ok()
            .map(Stdio::from)
            .unwrap_or_else(Stdio::inherit)
    };
    // stdin null (no IPC), stdout inherited (status line on launch),
    // stderr to log file (crash visibility).
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr_stdio);
    let health_nonce = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| format!("Failed to create BGM health nonce: {e}"))?
            .as_nanos()
    );
    let bgm_port = allocate_bgm_port(bgm_server_port())?;
    cmd.env("NAIA_BGM_HEALTH_NONCE", &health_nonce);
    cmd.env("NAIA_BGM_PORT", bgm_port.to_string());

    #[cfg(windows)]
    platform::hide_console(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn BGM server: {}", e))?;

    let pid = child.id();
    log_both(&format!(
        "[Naia] BGM server spawned (pid={}, port={})",
        pid, bgm_port
    ));

    // Persist PID so the next session's cleanup_orphan_processes() can kill an
    // orphan if Tauri crashes before WindowEvent::Destroyed fires (#335 codex
    // review finding 1). The on-exit handler calls remove_pid_file("bgm-server").
    if !write_pid_file("bgm-server", pid) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(
            "BGM server ownership record is held by another Shell; refusing an untracked child"
                .to_string(),
        );
    }

    // Readiness probe: poll /health for the bounded cold-start budget (#335).
    // 2). Catches EADDRINUSE and other startup failures that the spawn handle
    // can't see (server.on("error") in youtube-server.ts logs but doesn't exit).
    // Non-fatal: BGM is optional; we only log a warning on timeout so users
    // see a recovery hint in ~/.naia/logs/naia.log.
    if !probe_bgm_server_ready(BGM_STARTUP_TIMEOUT, &health_nonce, bgm_port) {
        log_both(&format!(
            "[Naia] WARN BGM server did not respond on http://127.0.0.1:{}/health within {}s",
            bgm_port,
            BGM_STARTUP_TIMEOUT.as_secs()
        ));
        let _ = child.kill();
        let _ = child.wait();
        remove_pid_file("bgm-server");
        return Err(format!(
            "BGM server failed its owned health check on port {}",
            bgm_port
        ));
    } else {
        log_both(&format!(
            "[Naia] BGM server ready @ http://127.0.0.1:{}/health",
            bgm_port
        ));
    }

    Ok(BgmServerProcess {
        child,
        health_nonce,
        port: bgm_port,
    })
}

#[tauri::command]
async fn ensure_bgm_server(
    app_handle: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let _start_guard = state.bgm_start.lock().await;
    let existing = {
        let mut guard = lock_or_recover(&state.bgm_server, "state.bgm_server(ensure_take)");
        guard.take()
    };
    if let Some(mut process) = existing {
        let healthy = match process.child.try_wait() {
            Ok(None) => {
                let ready = probe_bgm_server_ready(
                    std::time::Duration::from_millis(500),
                    &process.health_nonce,
                    process.port,
                );
                if !ready {
                    log_both(
                        "[Naia] BGM server process is alive but unhealthy; restarting on demand",
                    );
                }
                ready
            }
            Ok(Some(status)) => {
                log_both(&format!(
                    "[Naia] BGM server exited ({status}); restarting on demand"
                ));
                false
            }
            Err(error) => {
                log_both(&format!(
                    "[Naia] BGM server status unavailable ({error}); restarting on demand"
                ));
                false
            }
        };
        if healthy {
            let port = process.port;
            let mut guard = lock_or_recover(&state.bgm_server, "state.bgm_server(ensure_put)");
            *guard = Some(process);
            return Ok(serde_json::json!({ "ready": true, "port": port }));
        }
        // Drop owns kill + wait + PID cleanup, including status/probe failures.
        drop(process);
    }

    // The readiness probe can consume the cold-start budget. Keep it off the async
    // runtime and outside the synchronous process-slot mutex. BgmServerProcess
    // has an owning Drop, so cancellation cannot orphan a completed spawn.
    let process =
        tauri::async_runtime::spawn_blocking(move || spawn_youtube_bgm_server(&app_handle))
            .await
            .map_err(|error| format!("BGM server start task failed: {error}"))??;
    let port = process.port;
    let mut guard = lock_or_recover(&state.bgm_server, "state.bgm_server(ensure_store)");
    *guard = Some(process);
    Ok(serde_json::json!({ "ready": true, "port": port }))
}

fn should_teardown_for_window(label: &str) -> bool {
    label == "main"
}

fn ensure_agent_relaunch_not_pending(state: &AppState) -> Result<(), String> {
    if state
        .agent_relaunch_pending
        .load(std::sync::atomic::Ordering::Acquire)
    {
        Err("agent_relaunch_pending".to_string())
    } else {
        Ok(())
    }
}

fn claim_agent_relaunch(
    pending: &std::sync::atomic::AtomicBool,
) -> Result<(), String> {
    pending
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::AcqRel,
            std::sync::atomic::Ordering::Acquire,
        )
        .map(|_| ())
        .map_err(|_| "agent_relaunch_pending".to_string())
}

fn prepare_agent_relaunch_unlocked(state: &AppState) -> Result<(), String> {
    let mut previous = {
        let mut guard = lock_or_recover(&state.agent, "state.agent(prepare_app_relaunch)");
        guard.take()
    };
    let result = (|| {
        if let Some(process) = previous.as_mut() {
            graceful_shutdown_and_reap_agent(process)?;
            let outcome = process.finish_owned_cleanup(true);
            require_owned_cleanup_complete(
                &outcome,
                true,
                "agent_owned_cleanup_incomplete",
            )?;
        }

        // If no in-memory process was published, reconcile the durable lease
        // before the WebView clears its ADK binding. This also handles a
        // previous hard shutdown that left only an orphan child behind.
        let lease_lock = acquire_agent_child_lease_lock()?;
        reconcile_agent_child_lease_locked(&lease_lock)
    })();

    if result.is_err() {
        // A failed prepare cancels the relaunch. Keep the process available
        // for an explicit retry, including a lease whose cleanup was partial.
        let mut guard = lock_or_recover(&state.agent, "state.agent(prepare_app_relaunch)");
        *guard = previous;
    } else {
        drop(previous);
    }
    result
}

/// Drain and disarm the owned Agent before the frontend invokes the native
/// relaunch plugin. The guard remains set until `cancel_app_relaunch` or the
/// process exits through the successful relaunch path.
#[tauri::command]
fn prepare_app_relaunch(state: tauri::State<'_, AppState>) -> Result<(), String> {
    claim_agent_relaunch(&state.agent_relaunch_pending)?;
    let result = with_discord_lifecycle(&state.discord_lifecycle, || {
        prepare_agent_relaunch_unlocked(&state)
    });
    if result.is_err() {
        state
            .agent_relaunch_pending
            .store(false, std::sync::atomic::Ordering::Release);
    }
    result
}

/// Release a failed relaunch attempt so the user can retry after the native
/// update/reset operation reports its error.
#[tauri::command]
fn cancel_app_relaunch(state: tauri::State<'_, AppState>) -> Result<(), String> {
    state
        .agent_relaunch_pending
        .store(false, std::sync::atomic::Ordering::Release);
    Ok(())
}

/// Poll the selected BGM port health endpoint every 100 ms for up to `timeout`.
/// Returns `true` as soon as a 2xx response arrives; `false` on timeout.
/// Used by `spawn_youtube_bgm_server` to detect EADDRINUSE / startup failure.
fn bgm_health_matches(body: &serde_json::Value, expected_nonce: &str) -> bool {
    body.get("ok").and_then(|value| value.as_bool()) == Some(true)
        && body.get("nonce").and_then(|value| value.as_str()) == Some(expected_nonce)
}

fn probe_bgm_server_ready(timeout: std::time::Duration, expected_nonce: &str, port: u16) -> bool {
    let url = format!("http://127.0.0.1:{}/health", port);
    let deadline = std::time::Instant::now() + timeout;
    let interval = std::time::Duration::from_millis(100);
    loop {
        // Short per-request timeout so a stalled probe doesn't burn the budget.
        let agent = ureq::AgentBuilder::new()
            .timeout(std::time::Duration::from_millis(200))
            .build();
        if let Ok(resp) = agent.get(&url).call() {
            if resp.status() >= 200
                && resp.status() < 300
                && resp
                    .into_json::<serde_json::Value>()
                    .map(|body| bgm_health_matches(&body, expected_nonce))
                    .unwrap_or(false)
            {
                return true;
            }
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(interval);
    }
}

/// Send a message to agent-core stdin, with crash recovery
fn send_to_agent(
    state: &AppState,
    message: &str,
    app_handle: Option<&AppHandle>,
    audit_db: Option<&audit::AuditDb>,
) -> Result<(), String> {
    ensure_agent_relaunch_not_pending(state)?;
    if debug_e2e_enabled() {
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(message) {
            let t = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if t == "chat_request" {
                let request_id = parsed
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let provider = parsed
                    .get("provider")
                    .and_then(|v| v.get("provider"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let enable_tools = parsed
                    .get("enableTools")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let has_gateway_url = parsed
                    .get("gatewayUrl")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                let has_gateway_token = parsed
                    .get("gatewayToken")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                let disabled_len = parsed
                    .get("disabledSkills")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                log_both(&format!(
                    "[E2E-DEBUG] chat_request requestId={} provider={} enableTools={} hasGatewayUrl={} hasGatewayToken={} disabledSkills={}",
                    request_id, provider, enable_tools, has_gateway_url, has_gateway_token, disabled_len
                ));
            }
        }
    }

    // Log approval_decision events (shell?뭓gent direction)
    if let Some(db) = audit_db {
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(message) {
            if parsed.get("type").and_then(|v| v.as_str()) == Some("approval_response") {
                let request_id = parsed
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let tool_name = parsed.get("toolName").and_then(|v| v.as_str());
                let tool_call_id = parsed.get("toolCallId").and_then(|v| v.as_str());
                let decision = parsed
                    .get("decision")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let payload = serde_json::json!({ "decision": decision }).to_string();
                let _ = audit::insert_event(
                    db,
                    request_id,
                    "approval_decision",
                    tool_name,
                    tool_call_id,
                    None,
                    None,
                    Some(&payload),
                );
            }
        }
    }

    let mut guard = lock_or_recover(&state.agent, "state.agent(send_to_agent)");
    // The relaunch command claims the guard before taking this slot. Recheck
    // after locking so a send that was queued behind prepare cannot trigger a
    // replacement Agent while the native relaunch owns the transition.
    ensure_agent_relaunch_not_pending(state)?;

    if let Some(ref mut process) = *guard {
        // Check if process is still alive
        match process.child.try_wait() {
            Ok(Some(status)) => {
                log_both(&format!("[Naia] agent-core exited: {:?}", status));
                *guard = None;
                drop(guard);
                if let Some(handle) = app_handle {
                    return restart_agent(state, handle, message, audit_db);
                }
                return Err("agent-core died".to_string());
            }
            Ok(None) => {} // still running
            Err(e) => log_verbose(&format!("[Naia] Failed to check agent status: {}", e)),
        }

        // gRPC: 硫붿떆吏瑜?dispatcher task 濡??꾨떖(鍮꾩감??mpsc). send ?ㅽ뙣 = dispatcher/agent 醫낅즺 ??restart.
        match process.tx.send(message.to_string()) {
            Ok(_) => Ok(()),
            Err(e) => {
                log_both(&format!("[Naia] agent tx send ?ㅽ뙣: {}", e));
                *guard = None;
                drop(guard);
                if let Some(handle) = app_handle {
                    restart_agent(state, handle, message, audit_db)
                } else {
                    Err(format!("Send failed: {}", e))
                }
            }
        }
    } else {
        drop(guard);
        if let Some(handle) = app_handle {
            restart_agent(state, handle, message, audit_db)
        } else {
            Err("agent-core not running".to_string())
        }
    }
}

fn reserve_agent_restart(state: &AppState) -> Result<(), String> {
    // Debounce: prevent restart storms when agent-core keeps crashing (#226).
    // If we restarted less than 5 seconds ago, refuse to restart again.
    let mut last_restart = lock_or_recover(&state.last_agent_restart, "last_agent_restart");
    if let Some(last) = *last_restart {
        let elapsed = last.elapsed();
        if elapsed < std::time::Duration::from_secs(5) {
            let wait_ms = 5000 - elapsed.as_millis() as u64;
            log_both(&format!(
                "[Naia] agent-core restart debounced ({}ms cooldown remaining)",
                wait_ms
            ));
            return Err("agent-core restart debounced ??too many restarts".to_string());
        }
    }
    *last_restart = Some(std::time::Instant::now());
    Ok(())
}

/// Replace the agent while the caller holds `discord_lifecycle`.
///
/// Keeping publication and startup replay in this critical section prevents a
/// workspace transition from publishing a new process with an old cache.
fn restart_agent_process_unlocked(
    state: &AppState,
    app_handle: &AppHandle,
    db: &audit::AuditDb,
) -> Result<(), String> {
    ensure_agent_relaunch_not_pending(state)?;
    let mut previous = {
        let mut guard = lock_or_recover(&state.agent, "state.agent(restart_agent)");
        guard.take()
    };
    if let Some(process) = previous.as_mut() {
        if let Err(error) = graceful_shutdown_and_reap_agent(process) {
            let mut guard = lock_or_recover(&state.agent, "state.agent(restart_agent)");
            *guard = previous;
            return Err(error);
        }
        let outcome = process.finish_owned_cleanup(true);
        if let Err(error) =
            require_owned_cleanup_complete(&outcome, true, "agent_owned_cleanup_incomplete")
        {
            let mut guard = lock_or_recover(&state.agent, "state.agent(restart_agent)");
            *guard = previous;
            return Err(error);
        }
    }
    drop(previous);
    ensure_agent_relaunch_not_pending(state)?;
    match spawn_agent_core(
        app_handle,
        db,
        &state.discord_quarantined,
        &state.discord_pending_reapers,
        false,
    ) {
        Ok(process) => {
            let mut guard = lock_or_recover(&state.agent, "state.agent(restart_agent)");
            *guard = Some(process);
            log_both("[Naia] agent-core restarted");
        }
        Err(e) => return Err(format!("Restart failed: {}", e)),
    }
    std::thread::sleep(std::time::Duration::from_millis(300));
    // Replay cached startup credentials while the lifecycle lock still binds
    // this cache scope to the replacement process.
    replay_startup_messages_to_agent(state);
    Ok(())
}

/// Send a lifecycle marker after a replacement has been published. The caller
/// holds `discord_lifecycle`; no nested restart is attempted here.
fn send_to_agent_without_restart(state: &AppState, message: &str) -> Result<(), String> {
    let mut guard = lock_or_recover(&state.agent, "state.agent(send_without_restart)");
    ensure_agent_relaunch_not_pending(state)?;
    let Some(process) = guard.as_mut() else {
        return Err("agent-core not running after restart".to_string());
    };
    process
        .tx
        .send(message.to_string())
        .map_err(|error| format!("Send failed after restart: {}", error))
}

/// Validate and deliver cacheable startup IPC while the ADK lifecycle lock is
/// held.  A source check followed by a separate send would let an A callback
/// validate successfully, then reach B after `write_naia_path_cache` switched
/// the workspace.  A missing/dead agent is repaired in this same critical
/// section so the replacement replays only the active scope.
fn send_startup_message_to_agent(
    state: &AppState,
    app_handle: &AppHandle,
    audit_db: &audit::AuditDb,
    message: &str,
    source_adk_path: Option<&str>,
) -> Result<(), String> {
    with_discord_lifecycle(&state.discord_lifecycle, || {
        ensure_agent_relaunch_not_pending(state)?;
        {
            let guard = state.startup_messages.lock().unwrap();
            guard.validate_source(source_adk_path)?;
        }

        let needs_restart = {
            let mut guard = lock_or_recover(&state.agent, "state.agent(startup_ipc)");
            match guard.as_mut() {
                None => true,
                Some(process) => match process.child.try_wait() {
                    Ok(Some(status)) => {
                        log_both(&format!("[Naia] agent-core exited before startup IPC: {:?}", status));
                        *guard = None;
                        true
                    }
                    Ok(None) => false,
                    Err(error) => {
                        log_verbose(&format!(
                            "[Naia] Failed to check agent status before startup IPC: {}",
                            error
                        ));
                        false
                    }
                },
            }
        };

        if needs_restart {
            reserve_agent_restart(state)?;
            log_both("[Naia] Restarting agent-core for startup IPC...");
            restart_agent_process_unlocked(state, app_handle, audit_db)?;
            // The replacement replay and the direct callback must observe the
            // same scope; re-check after the restart before writing stdin.
            let guard = state.startup_messages.lock().unwrap();
            guard.validate_source(source_adk_path)?;
        }

        send_to_agent_without_restart(state, message)
    })
}

fn restart_agent(
    state: &AppState,
    app_handle: &AppHandle,
    message: &str,
    audit_db: Option<&audit::AuditDb>,
) -> Result<(), String> {
    ensure_agent_relaunch_not_pending(state)?;
    reserve_agent_restart(state)?;

    log_both("[Naia] Restarting agent-core...");
    // #582 S6b: 재시작은 소유 런타임 정리 경로다. 감독자도 그 목록에 있다.
    ego_host_bridge::stop_blocking("cleanup(restart)"); // #582 S6c: 다리가 띄운 감독자 데몬 먼저
    ego_host::cleanup_current_adk("cleanup(restart)");
    // Use a temporary empty db if none provided (shouldn't happen in practice)
    let empty_db;
    let db = match audit_db {
        Some(db) => db,
        None => {
            empty_db = std::sync::Arc::new(Mutex::new(
                rusqlite::Connection::open_in_memory().map_err(|e| format!("DB error: {}", e))?,
            ));
            &empty_db
        }
    };
    let restarted = with_discord_lifecycle(&state.discord_lifecycle, || {
        restart_agent_process_unlocked(state, app_handle, db)
    });
    restarted?;
    send_to_agent(state, message, None, audit_db)
}

fn restart_agent_for_discord_config(
    state: &AppState,
    app_handle: &AppHandle,
    audit_db: &audit::AuditDb,
    expected_generation: Option<u64>,
    revoke_mode: DiscordAuthorityRevokeMode,
) -> Result<(), String> {
    ensure_agent_relaunch_not_pending(state)?;
    with_discord_lifecycle(&state.discord_lifecycle, || {
        run_discord_repair_activation(
            &state.discord_quarantined,
            || clear_discord_quarantine_marker(&discord_runtime_dir()?),
            || {
                restart_agent_for_discord_config_unmarked(
                    state,
                    app_handle,
                    audit_db,
                    expected_generation,
                    revoke_mode,
                )
            },
            || write_discord_quarantine_marker(&discord_runtime_dir()?),
        )
    })
}

fn restart_agent_for_discord_config_unmarked(
    state: &AppState,
    app_handle: &AppHandle,
    audit_db: &audit::AuditDb,
    expected_generation: Option<u64>,
    revoke_mode: DiscordAuthorityRevokeMode,
) -> Result<(), String> {
    ensure_agent_relaunch_not_pending(state)?;
    log_both("[Naia] Restarting agent-core for Discord configuration...");
    // Security-tightening changes revoke before shutdown. Additive changes
    // quiesce and drain the old generation before revocation so
    // already-admitted messages reach a durable terminal state.
    if matches!(revoke_mode, DiscordAuthorityRevokeMode::BeforeShutdown) {
        revoke_discord_runtime_authority()?;
    }
    let mut previous = {
        let mut guard = lock_or_recover(
            &state.agent,
            "state.agent(restart_agent_for_discord_config)",
        );
        guard.take()
    };
    if let Some(process) = previous.as_mut() {
        if let Err(error) = graceful_shutdown_and_reap_agent(process) {
            let mut guard = lock_or_recover(
                &state.agent,
                "state.agent(restart_agent_for_discord_config)",
            );
            *guard = previous;
            return Err(error);
        }
        let outcome = process.finish_owned_cleanup(true);
        if let Err(error) =
            require_owned_cleanup_complete(&outcome, true, "discord_agent_owned_cleanup_incomplete")
        {
            let mut guard = lock_or_recover(
                &state.agent,
                "state.agent(restart_agent_for_discord_config)",
            );
            *guard = previous;
            return Err(error);
        }
    }
    drop(previous);
    // Revoke only after ordinary graceful drain, and reassert after an
    // emergency revoke because the old process may have raced the tombstone.
    revoke_discord_runtime_authority()?;
    ensure_agent_relaunch_not_pending(state)?;
    match spawn_agent_core(
        app_handle,
        audit_db,
        &state.discord_quarantined,
        &state.discord_pending_reapers,
        true,
    ) {
        Ok(process) => {
            let mut guard = lock_or_recover(
                &state.agent,
                "state.agent(restart_agent_for_discord_config)",
            );
            *guard = Some(process);
            drop(guard);
            replay_startup_messages_to_agent(state);
            if let Err(error) = wait_for_discord_runtime_ready(expected_generation) {
                let mut failed = {
                    let mut guard = lock_or_recover(
                        &state.agent,
                        "state.agent(restart_agent_for_discord_config)",
                    );
                    guard.take()
                };
                if let Some(process) = failed.as_mut() {
                    if let Err(cleanup_error) = graceful_shutdown_and_reap_agent(process) {
                        let mut guard = lock_or_recover(
                            &state.agent,
                            "state.agent(restart_agent_for_discord_config)",
                        );
                        *guard = failed;
                        let _ = revoke_discord_runtime_authority();
                        return Err(format!("{error}; {cleanup_error}"));
                    }
                    let outcome = process.finish_owned_cleanup(true);
                    if require_owned_cleanup_complete(
                        &outcome,
                        true,
                        "discord_agent_owned_cleanup_incomplete",
                    )
                    .is_err()
                    {
                        let mut guard = lock_or_recover(
                            &state.agent,
                            "state.agent(restart_agent_for_discord_config)",
                        );
                        *guard = failed;
                        let _ = revoke_discord_runtime_authority();
                        return Err("discord_agent_owned_cleanup_incomplete".to_string());
                    }
                }
                drop(failed);
                revoke_discord_runtime_authority()?;
                return Err(error);
            }
            log_both("[Naia] agent-core restarted for Discord configuration");
            Ok(())
        }
        Err(error) => {
            revoke_discord_runtime_authority()?;
            Err(format!("discord_agent_restart_failed: {error}"))
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DiscordAuthorityRevokeMode {
    BeforeShutdown,
    AfterDrain,
}

trait DiscordChildLifecycle {
    fn request_termination(&mut self) -> std::io::Result<()>;
    fn has_exited(&mut self) -> std::io::Result<bool>;
}

impl DiscordChildLifecycle for Child {
    fn request_termination(&mut self) -> std::io::Result<()> {
        self.kill()
    }

    fn has_exited(&mut self) -> std::io::Result<bool> {
        self.try_wait().map(|status| status.is_some())
    }
}

fn wait_for_discord_child_exit_with<C, N, S>(
    child: &mut C,
    timeout: std::time::Duration,
    mut now: N,
    mut sleep: S,
) -> Result<bool, String>
where
    C: DiscordChildLifecycle,
    N: FnMut() -> std::time::Duration,
    S: FnMut(std::time::Duration),
{
    let started = now();
    let poll = std::time::Duration::from_millis(10);
    loop {
        if child
            .has_exited()
            .map_err(|_| "discord_agent_reap_failed".to_string())?
        {
            return Ok(true);
        }
        let elapsed = now().saturating_sub(started);
        if elapsed >= timeout {
            return Ok(false);
        }
        sleep(poll.min(timeout.saturating_sub(elapsed)));
    }
}

fn graceful_then_force_reap_with<C, G, N, S>(
    child: &mut C,
    request_graceful_shutdown: G,
    graceful_timeout: std::time::Duration,
    force_timeout: std::time::Duration,
    mut now: N,
    mut sleep: S,
) -> Result<(), String>
where
    C: DiscordChildLifecycle,
    G: FnOnce() -> Result<(), String>,
    N: FnMut() -> std::time::Duration,
    S: FnMut(std::time::Duration),
{
    if child
        .has_exited()
        .map_err(|_| "discord_agent_reap_failed".to_string())?
    {
        return Ok(());
    }

    if request_graceful_shutdown().is_ok()
        && wait_for_discord_child_exit_with(child, graceful_timeout, &mut now, &mut sleep)?
    {
        return Ok(());
    }

    child
        .request_termination()
        .map_err(|_| "discord_agent_terminate_failed".to_string())?;
    if wait_for_discord_child_exit_with(child, force_timeout, now, sleep)? {
        Ok(())
    } else {
        Err("discord_agent_reap_timeout".to_string())
    }
}

fn classify_agent_shutdown_ack(
    result: Result<AgentShutdownOutcome, std::sync::mpsc::RecvTimeoutError>,
) -> Result<(), String> {
    match result {
        Ok(AgentShutdownOutcome::Accepted | AgentShutdownOutcome::Ambiguous) => Ok(()),
        Ok(AgentShutdownOutcome::Rejected) => Err("agent_graceful_shutdown_rejected".to_string()),
        // The request may already be accepted while only its ACK is delayed
        // or lost. The caller must observe the child for the graceful deadline
        // before escalating.
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Ok(()),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            Err("agent_graceful_shutdown_dispatch_failed".to_string())
        }
    }
}

fn graceful_shutdown_and_reap_agent(process: &mut AgentProcess) -> Result<(), String> {
    let dispatcher = process.shutdown_tx.clone();
    let nonce = process.shutdown_nonce.to_string();
    let started = std::time::Instant::now();
    graceful_shutdown_and_reap_agent_with(
        &mut process.child,
        &mut process.termination_attempted,
        dispatcher,
        nonce,
        move || started.elapsed(),
        std::thread::sleep,
    )
}

#[allow(clippy::too_many_arguments)]
fn graceful_shutdown_and_reap_agent_with<C, N, S>(
    child: &mut C,
    termination_attempted: &mut bool,
    dispatcher: tokio::sync::mpsc::UnboundedSender<AgentShutdownCommand>,
    nonce: String,
    now: N,
    sleep: S,
) -> Result<(), String>
where
    C: DiscordChildLifecycle,
    N: FnMut() -> std::time::Duration,
    S: FnMut(std::time::Duration),
{
    *termination_attempted = true;
    graceful_then_force_reap_with(
        child,
        move || {
            let (result_tx, result_rx) = std::sync::mpsc::sync_channel(1);
            dispatcher
                .send(AgentShutdownCommand {
                    nonce,
                    result: result_tx,
                })
                .map_err(|_| "agent_graceful_shutdown_dispatch_failed".to_string())?;
            classify_agent_shutdown_ack(result_rx.recv_timeout(AGENT_SHUTDOWN_ACK_TIMEOUT))
        },
        // Agent has a 30s watchdog around all drain/flush phases. Observe past
        // that bound so Shell never kills a healthy cleanup one second early.
        AGENT_GRACEFUL_EXIT_TIMEOUT,
        AGENT_FORCE_REAP_TIMEOUT,
        now,
        sleep,
    )
}

fn terminate_and_reap_discord_child(child: &mut Child) -> Result<(), String> {
    let started = std::time::Instant::now();
    terminate_and_reap_discord_child_with(
        child,
        AGENT_FORCE_REAP_TIMEOUT,
        move || started.elapsed(),
        std::thread::sleep,
    )
}

fn terminate_and_reap_discord_child_with<C, N, S>(
    child: &mut C,
    timeout: std::time::Duration,
    mut now: N,
    mut sleep: S,
) -> Result<(), String>
where
    C: DiscordChildLifecycle,
    N: FnMut() -> std::time::Duration,
    S: FnMut(std::time::Duration),
{
    if child
        .has_exited()
        .map_err(|_| "discord_agent_reap_failed".to_string())?
    {
        return Ok(());
    }
    child
        .request_termination()
        .map_err(|_| "discord_agent_terminate_failed".to_string())?;
    let started = now();
    let poll = std::time::Duration::from_millis(10);
    loop {
        if child
            .has_exited()
            .map_err(|_| "discord_agent_reap_failed".to_string())?
        {
            return Ok(());
        }
        let elapsed = now().saturating_sub(started);
        if elapsed >= timeout {
            return Err("discord_agent_reap_timeout".to_string());
        }
        sleep(poll.min(timeout.saturating_sub(elapsed)));
    }
}

fn revoke_discord_runtime_files(runtime: &std::path::Path) -> Result<(), String> {
    let tombstone = serde_json::to_vec(&serde_json::json!({
        "version": 1,
        // Binding generations are numeric. This value can never authorize an
        // old or future configured generation.
        "generation": "revoked",
    }))
    .map_err(|_| "discord_authority_invalid".to_string())?;
    let authority_result = write_owner_only_atomic(&runtime.join("authority.json"), &tombstone);
    let status_result = match std::fs::remove_file(runtime.join("status.json")) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("discord_status_revoke_failed".to_string()),
    };
    authority_result.and(status_result)
}

fn discord_quarantine_marker_path(runtime: &std::path::Path) -> std::path::PathBuf {
    runtime.join("quarantine.json")
}

fn write_discord_quarantine_marker(runtime: &std::path::Path) -> Result<(), String> {
    let marker = serde_json::to_vec(&serde_json::json!({
        "version": 1,
        "state": "quarantined",
    }))
    .map_err(|_| "discord_quarantine_marker_invalid".to_string())?;
    write_owner_only_atomic(&discord_quarantine_marker_path(runtime), &marker)
        .map_err(|_| "discord_quarantine_marker_write_failed".to_string())
}

fn quarantine_discord_runtime_files(runtime: &std::path::Path) -> Result<(), String> {
    let marker_result = write_discord_quarantine_marker(runtime);
    let revoke_result = revoke_discord_runtime_files(runtime);
    marker_result.and(revoke_result)
}

fn issue_discord_runtime_authority<W, Q>(
    quarantined: &std::sync::atomic::AtomicBool,
    write_authority: W,
    quarantine_runtime: Q,
) -> Result<(), String>
where
    W: FnOnce() -> Result<(), String>,
    Q: FnOnce() -> Result<(), String>,
{
    if write_authority().is_ok() {
        return Ok(());
    }
    quarantined.store(true, std::sync::atomic::Ordering::Release);
    match quarantine_runtime() {
        Ok(()) => Err("discord_authority_write_failed".to_string()),
        Err(_) => Err("discord_authority_write_quarantine_uncertain".to_string()),
    }
}

#[cfg(test)]
fn fail_discord_agent_startup<T, K, Q>(
    startup_error: String,
    discord_runtime_armed: bool,
    quarantined: &std::sync::atomic::AtomicBool,
    terminate_child: K,
    quarantine_runtime: Q,
) -> Result<T, String>
where
    K: FnOnce() -> Result<(), String>,
    Q: FnOnce() -> Result<(), String>,
{
    if discord_runtime_armed {
        quarantined.store(true, std::sync::atomic::Ordering::Release);
    }
    let terminate_result = terminate_child();
    let quarantine_result = if discord_runtime_armed {
        quarantine_runtime()
    } else {
        Ok(())
    };
    finalize_discord_startup_failure(
        startup_error,
        discord_runtime_armed,
        quarantined,
        terminate_result.is_ok(),
        quarantine_result.is_ok(),
        |_, _| {},
    )
}

fn finalize_discord_startup_failure<T, F>(
    startup_error: String,
    discord_runtime_armed: bool,
    quarantined: &std::sync::atomic::AtomicBool,
    child_reaped: bool,
    runtime_quarantined: bool,
    finish_ownership: F,
) -> Result<T, String>
where
    F: FnOnce(bool, bool),
{
    if discord_runtime_armed {
        quarantined.store(true, std::sync::atomic::Ordering::Release);
    }
    finish_ownership(child_reaped, runtime_quarantined);
    if discord_runtime_armed && (!child_reaped || !runtime_quarantined) {
        Err("discord_startup_quarantine_uncertain".to_string())
    } else {
        Err(startup_error)
    }
}

fn fail_spawned_discord_agent_startup<T>(
    startup_error: String,
    discord_runtime_armed: bool,
    quarantined: &std::sync::atomic::AtomicBool,
    spawned: &mut SpawnedAgentChild,
) -> Result<T, String> {
    let terminate_result = terminate_and_reap_discord_child(spawned.child_mut());
    let child_reaped = terminate_result.is_ok();
    let outcome = spawned.finish_explicit_cleanup(child_reaped);
    let runtime_quarantined = outcome.superseded || outcome.runtime_confirmed;
    finalize_discord_startup_failure(
        startup_error,
        discord_runtime_armed && !outcome.superseded,
        quarantined,
        child_reaped,
        runtime_quarantined,
        |_, _| {},
    )
}

fn clear_discord_quarantine_marker(runtime: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_file(discord_quarantine_marker_path(runtime)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("discord_quarantine_marker_clear_failed".to_string()),
    }
}

fn discord_runtime_activation_allowed(
    quarantined: &std::sync::atomic::AtomicBool,
    runtime: &std::path::Path,
    repair_bypass: bool,
) -> bool {
    if repair_bypass {
        return true;
    }
    if quarantined.load(std::sync::atomic::Ordering::Acquire) {
        return false;
    }
    let marker_allows = discord_quarantine_marker_path(runtime)
        .try_exists()
        .map(|exists| !exists)
        .unwrap_or(false);
    if !marker_allows {
        quarantined.store(true, std::sync::atomic::Ordering::Release);
    }
    marker_allows
}

fn run_discord_repair_activation<C, A, M>(
    quarantined: &std::sync::atomic::AtomicBool,
    clear_marker: C,
    activate: A,
    restore_marker: M,
) -> Result<(), String>
where
    C: FnOnce() -> Result<(), String>,
    A: FnOnce() -> Result<(), String>,
    M: FnOnce() -> Result<(), String>,
{
    if let Err(error) = clear_marker() {
        quarantined.store(true, std::sync::atomic::Ordering::Release);
        return Err(error);
    }
    match activate() {
        Ok(()) => {
            quarantined.store(false, std::sync::atomic::Ordering::Release);
            Ok(())
        }
        Err(error) => {
            quarantined.store(true, std::sync::atomic::Ordering::Release);
            match restore_marker() {
                Ok(()) => Err(error),
                Err(_) => Err("discord_activation_quarantine_uncertain".to_string()),
            }
        }
    }
}

fn revoke_discord_runtime_authority() -> Result<(), String> {
    revoke_discord_runtime_files(&discord_runtime_dir()?)
}

fn wait_for_discord_runtime_ready(expected_generation: Option<u64>) -> Result<(), String> {
    let token_readable = expected_generation.is_none() || read_discord_bot_token().is_ok();
    let Some(expected_generation) =
        discord_runtime_token_prerequisite(expected_generation, token_readable)?
    else {
        return Ok(());
    };
    let settings = std::path::PathBuf::from(current_adk_path()?).join("naia-settings");
    let expected = expected_generation.to_string();
    let runtime = settings.join("discord-runtime");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let status =
            read_bounded_json::<DiscordRuntimeStatusFile>(&runtime.join("status.json"), 16 * 1024)?;
        let authority = read_bounded_json::<DiscordRuntimeAuthorityFile>(
            &runtime.join("authority.json"),
            16 * 1024,
        )?;
        if discord_runtime_matches_generation(&expected, status.as_ref(), authority.as_ref()) {
            return Ok(());
        }
        if std::time::Instant::now() >= deadline {
            return Err("discord_agent_ready_timeout".to_string());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Scan ~/.naia/skills/ for skill manifests + hardcoded built-in skills
#[tauri::command]
async fn list_skills() -> Result<Vec<SkillManifestInfo>, String> {
    let mut skills: Vec<SkillManifestInfo> = Vec::new();

    // Built-in skills (always present, cannot be disabled)
    // Must match agent/src/gateway/tool-bridge.ts built-in registrations
    let builtins = [
        ("skill_time", "Get current date and time"),
        ("skill_system_status", "Get system status information"),
        ("skill_memo", "Save and retrieve memos"),
        ("skill_weather", "Get weather information for a location"),
        (
            "skill_notify_slack",
            "Send a notification message to Slack via webhook",
        ),
        (
            "skill_notify_google_chat",
            "Send a notification message to Google Chat via webhook",
        ),
        ("skill_agents", "Manage Gateway agents"),
        ("skill_approvals", "Manage Gateway approval rules"),
        (
            "skill_botmadang",
            "Connect with the Botmadang AI Agent community",
        ),
        ("skill_channels", "Manage messaging channels"),
        ("skill_config", "Manage Gateway configuration"),
        ("skill_device", "Manage Gateway nodes and device pairings"),
        ("skill_diagnostics", "Gateway diagnostics and health checks"),
        ("skill_sessions", "Manage Gateway sub-agent sessions"),
        ("skill_tts", "Manage Gateway TTS (Text-to-Speech)"),
        ("skill_voicewake", "Manage voice wake triggers"),
    ];
    let mut seen_names: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (name, desc) in &builtins {
        seen_names.insert(name.to_string());
        skills.push(SkillManifestInfo {
            name: name.to_string(),
            description: desc.to_string(),
            skill_type: "built-in".to_string(),
            tier: 0,
            source: "built-in".to_string(),
            gateway_skill: None,
        });
    }

    // Scan ~/.naia/skills/
    let skills_dir = data_home::child(DataHomeChild::Skills);
    if skills_dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&skills_dir) {
            for entry in entries.flatten() {
                let manifest_path = entry.path().join("skill.json");
                if !manifest_path.exists() {
                    continue;
                }
                let data = match std::fs::read_to_string(&manifest_path) {
                    Ok(d) => d,
                    Err(e) => {
                        log_verbose(&format!(
                            "[list_skills] Failed to read {}: {}",
                            manifest_path.display(),
                            e
                        ));
                        continue;
                    }
                };
                let parsed: serde_json::Value = match serde_json::from_str(&data) {
                    Ok(v) => v,
                    Err(e) => {
                        log_verbose(&format!(
                            "[list_skills] Failed to parse {}: {}",
                            manifest_path.display(),
                            e
                        ));
                        continue;
                    }
                };

                let dir_name = entry.file_name().to_string_lossy().to_string();
                let raw_name = parsed
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&dir_name)
                    .to_string();
                let name = if raw_name.starts_with("skill_") {
                    raw_name
                } else {
                    format!("skill_{}", raw_name)
                };

                // Skip duplicates (e.g. custom skill with same name as built-in)
                if !seen_names.insert(name.clone()) {
                    continue;
                }

                let description = parsed
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();

                let skill_type = parsed
                    .get("type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("command")
                    .to_string();

                let tier = parsed.get("tier").and_then(|v| v.as_u64()).unwrap_or(2) as u32;

                let gateway_skill = parsed
                    .get("gatewaySkill")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());

                skills.push(SkillManifestInfo {
                    name,
                    description,
                    skill_type,
                    tier,
                    source: manifest_path.to_string_lossy().to_string(),
                    gateway_skill,
                });
            }
        }
    }

    // Sort: built-in first, then alphabetical
    skills.sort_by(|a, b| {
        let a_builtin = a.skill_type == "built-in";
        let b_builtin = b.skill_type == "built-in";
        b_builtin.cmp(&a_builtin).then(a.name.cmp(&b.name))
    });

    Ok(skills)
}

static DEBUG_LOG_FILE: OnceLock<Mutex<std::fs::File>> = OnceLock::new();

/// Frontend log bridge ??prints to Rust stderr AND debug log file (survives crashes).
#[tauri::command]
fn frontend_log(level: String, message: String) {
    match level.as_str() {
        "error" => log::error!("[frontend] {}", message),
        "warn" => log::warn!("[frontend] {}", message),
        "debug" => log::debug!("[frontend] {}", message),
        _ => log::info!("[frontend] {}", message),
    }
    if let Some(mtx) = DEBUG_LOG_FILE.get() {
        if let Ok(mut f) = mtx.lock() {
            let _ = writeln!(f, "{}", message);
            let _ = f.flush();
        }
    }
}

// ?? STT model management commands ??????????????????????????????????

#[tauri::command]
async fn list_stt_models(app: AppHandle) -> Vec<stt_models::SttModelInfo> {
    let inventory = accelerator::list_accelerators_cached().await;
    let gpu_vram_mb = primary_nvidia_device(&inventory)
        .and_then(|device| device.total_vram_bytes)
        .map(|bytes| (bytes / (1024 * 1024)).min(u32::MAX as u64) as u32)
        .unwrap_or_default();
    tokio::task::spawn_blocking(move || stt_models::get_model_catalog(&app, gpu_vram_mb))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn download_stt_model(app: AppHandle, model_id: String) -> Result<(), String> {
    stt_models::download_model(app, model_id).await
}

#[tauri::command]
async fn delete_stt_model(app: AppHandle, model_id: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || stt_models::delete_model(&app, &model_id))
        .await
        .map_err(|e| format!("spawn_blocking join error: {e}"))?
}

/// Replay all cached startup messages to agent-core stdin.
/// Call after spawn + startup delay so Node.js readline is ready.
fn replay_startup_messages_to_agent(state: &AppState) {
    // Keep the cache guard while taking the agent guard and writing stdin. A
    // workspace switch cannot clear the scope between cloning A's messages
    // and publishing them to B's replacement process.
    let startup_guard = state.startup_messages.lock().unwrap();
    if startup_guard.messages.is_empty() {
        return;
    }
    let agent_guard = lock_or_recover(&state.agent, "state.agent(replay_startup)");
    if let Some(ref process) = *agent_guard {
        for msg in &startup_guard.messages {
            if let Err(e) = process.tx.send(msg.clone()) {
                log_both(&format!("[Naia] startup message replay failed: {}", e));
                break;
            }
        }
        log_verbose(&format!(
            "[Naia] replayed {} startup message(s) to agent-core",
            startup_guard.messages.len()
        ));
    }
}

/// Cache a startup IPC message (auth_update / notify_config / creds_update) so it is
/// replayed to agent-core after every restart ??ensuring credentials are never lost on crash.
/// Deduplicates by message type: a newer message of the same type replaces the previous one.
#[tauri::command]
async fn store_startup_message(
    message: String,
    adk_path: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    ensure_agent_relaunch_not_pending(&state)?;
    const CACHEABLE: &[&str] = &["auth_update", "notify_config", "creds_update"];
    let parsed: serde_json::Value = serde_json::from_str(&message)
        .map_err(|_| "store_startup_message: invalid JSON".to_string())?;
    let msg_type = parsed
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "store_startup_message: missing 'type' field".to_string())?;
    if !CACHEABLE.contains(&msg_type) {
        return Err(format!(
            "store_startup_message: type '{}' is not cacheable",
            msg_type
        ));
    }
    let msg_type = msg_type.to_string();
    let mut guard = state.startup_messages.lock().unwrap();
    guard.store(message, &msg_type, adk_path.as_deref())
}

#[tauri::command]
async fn send_to_agent_command(
    app: AppHandle,
    message: String,
    adk_path: Option<String>,
    state: tauri::State<'_, AppState>,
    audit_state: tauri::State<'_, AuditState>,
) -> Result<(), String> {
    // Validate JSON structure and enforce size limit before forwarding (CWE-20).
    const MAX_MESSAGE_BYTES: usize = 10 * 1024 * 1024; // 10 MB
    if message.len() > MAX_MESSAGE_BYTES {
        return Err(format!("Message too large: {} bytes", message.len()));
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&message).map_err(|e| format!("Invalid JSON from frontend: {}", e))?;
    if !parsed.is_object() {
        return Err("Message must be a JSON object".to_string());
    }
    // Require a "type" field
    if parsed.get("type").and_then(|v| v.as_str()).is_none() {
        return Err("Message must have a string 'type' field".to_string());
    }
    // Cacheable startup messages must carry the workspace that produced them.
    // This protects the direct IPC path as well as store_startup_message;
    // otherwise a late A callback could reach a replacement B agent even when
    // its replay cache was correctly cleared.
    const CACHEABLE: &[&str] = &["auth_update", "notify_config", "creds_update"];
    let is_cacheable = parsed
        .get("type")
        .and_then(|value| value.as_str())
        .is_some_and(|message_type| CACHEABLE.contains(&message_type));
    if is_cacheable {
        return send_startup_message_to_agent(
            &state,
            &app,
            &audit_state.db,
            &message,
            adk_path.as_deref(),
        );
    }
    send_to_agent(&state, &message, Some(&app), Some(&audit_state.db))
}

#[tauri::command]
async fn cancel_stream(
    app: AppHandle,
    request_id: String,
    state: tauri::State<'_, AppState>,
    audit_state: tauri::State<'_, AuditState>,
) -> Result<(), String> {
    let cancel = serde_json::json!({
        "type": "cancel_stream",
        "requestId": request_id
    });
    send_to_agent(
        &state,
        &cancel.to_string(),
        Some(&app),
        Some(&audit_state.db),
    )
}

#[tauri::command]
async fn get_audit_log(
    filter: audit::AuditFilter,
    audit_state: tauri::State<'_, AuditState>,
) -> Result<Vec<audit::AuditEvent>, String> {
    audit::query_events(&audit_state.db, &filter)
}

#[tauri::command]
async fn get_audit_stats(
    audit_state: tauri::State<'_, AuditState>,
) -> Result<audit::AuditStats, String> {
    audit::query_stats(&audit_state.db)
}

// === Facts commands (sessions/messages now managed by Gateway) ===

#[tauri::command]
async fn memory_get_all_facts() -> Result<Vec<memory::AgentFact>, String> {
    Ok(memory::get_all_agent_facts())
}

#[tauri::command]
async fn memory_pending_count() -> Result<usize, String> {
    memory::get_pending_count()
}

#[tauri::command]
async fn memory_delete_fact(fact_id: String) -> Result<bool, String> {
    memory::delete_agent_fact(&fact_id)
}

/// Export an encrypted memory backup via agent IPC (AES-256-GCM + PBKDF2-SHA256).
/// Sends memory_export request to agent and awaits memory_export_result response.
/// The response data field is a JSON number array (agent uses Array.from(Uint8Array)).
#[tauri::command]
async fn memory_export_backup(
    password: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<u8>, String> {
    use tokio::sync::oneshot;

    let request_id = {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
        bytes
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>()
    };

    let (tx, rx) = oneshot::channel();
    memory::register_pending(request_id.clone(), tx);

    let message = serde_json::json!({
        "type": "memory_export",
        "requestId": request_id,
        "password": password,
    });
    if let Err(e) = send_to_agent(&state, &message.to_string(), None, None) {
        memory::unregister_pending(&request_id);
        return Err(e);
    }

    match tokio::time::timeout(std::time::Duration::from_secs(30), rx).await {
        Ok(Ok(Ok(response))) => {
            let data = response
                .get("data")
                .and_then(|v| v.as_array())
                .ok_or_else(|| "No data array in memory_export_result".to_string())?;
            data.iter()
                .map(|v| {
                    v.as_u64()
                        .and_then(|n| u8::try_from(n).ok())
                        .ok_or_else(|| "Invalid byte value in data array".to_string())
                })
                .collect()
        }
        Ok(Ok(Err(err))) => Err(err),
        Ok(Err(_)) => Err("Agent disconnected before sending memory_export_result".to_string()),
        Err(_) => {
            memory::unregister_pending(&request_id);
            Err("Memory export timed out (30s)".to_string())
        }
    }
}

/// Import an encrypted memory backup via agent IPC.
/// Sends memory_import request to agent and awaits memory_import_result response.
/// The data field is sent as a JSON number array matching the protocol's `data: number[]`.
#[tauri::command]
async fn memory_import_backup(
    blob: Vec<u8>,
    password: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    use tokio::sync::oneshot;

    let request_id = {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
        bytes
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>()
    };

    let (tx, rx) = oneshot::channel();
    memory::register_pending(request_id.clone(), tx);

    let message = serde_json::json!({
        "type": "memory_import",
        "requestId": request_id,
        "data": blob,
        "password": password,
    });
    if let Err(e) = send_to_agent(&state, &message.to_string(), None, None) {
        memory::unregister_pending(&request_id);
        return Err(e);
    }

    match tokio::time::timeout(std::time::Duration::from_secs(30), rx).await {
        Ok(Ok(Ok(_))) => Ok(()),
        Ok(Ok(Err(err))) => Err(err),
        Ok(Err(_)) => Err("Agent disconnected before sending memory_import_result".to_string()),
        Err(_) => {
            memory::unregister_pending(&request_id);
            Err("Memory import timed out (30s)".to_string())
        }
    }
}

/// Trusted Naia gateway host over HTTPS. Prod is `*.nextain.io`;
/// staging is `api-dev.naia.land` (and `api.naia.land`). Loopback is
/// handled separately by the caller. Suffix spoofing (`naia.land.evil`)
/// must stay rejected.
pub(crate) fn is_trusted_naia_https_host(scheme: &str, host: &str) -> bool {
    if scheme != "https" {
        return false;
    }
    host.eq_ignore_ascii_case("nextain.io")
        || host.ends_with(".nextain.io")
        || host.eq_ignore_ascii_case("api.naia.land")
        || host.eq_ignore_ascii_case("api-dev.naia.land")
}

fn naia_balance_endpoint(gateway_url: &str) -> Result<url::Url, String> {
    let base =
        url::Url::parse(gateway_url.trim()).map_err(|_| "Invalid Naia gateway URL".to_string())?;
    let host = base
        .host_str()
        .ok_or_else(|| "Naia gateway URL has no host".to_string())?;
    let is_loopback =
        host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1";
    let is_trusted_https = is_trusted_naia_https_host(base.scheme(), host);
    if !is_trusted_https && !(is_loopback && matches!(base.scheme(), "http" | "https")) {
        return Err("Naia balance requests require HTTPS on nextain.io or api-dev.naia.land".to_string());
    }
    base.join("/v1/profile/balance")
        .map_err(|_| "Invalid Naia balance endpoint".to_string())
}

/// Distribution channel of this build: "steam" for the Steam depot, else "standard" (#727).
#[tauri::command]
fn get_distribution_channel() -> String {
    distribution::detect_current_channel().as_str().to_string()
}

/// Whether the built-in Tauri updater is allowed for the current distribution channel [H6].
#[tauri::command]
fn naia_builtin_updater_allowed() -> bool {
    cfg!(feature = "builtin-updater") && distribution::current_channel_supports_builtin_updater()
}

#[cfg(test)]
#[test]
fn native_ipc_get_distribution_channel_invoked() {
    fn temp_ipc_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "naia-dist-ipc-{}-{}-{}",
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

    // 1. 표지 steam -> "steam"
    {
        let dir = temp_ipc_dir("steam_marker");
        let exe = dir.join("naia-shell");
        std::fs::write(dir.join(distribution::MARKER_FILE), "steam\n").unwrap();
        let _guard = distribution::set_test_distribution_inputs(Some(exe), None);
        assert_eq!(get_distribution_channel(), "steam");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // 2. 정상 설치 폴더의 표지 부재 -> "standard"
    {
        let dir = temp_ipc_dir("absent_marker");
        let exe = dir.join("naia-shell");
        let _guard = distribution::set_test_distribution_inputs(Some(exe), None);
        assert_eq!(get_distribution_channel(), "standard");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // 3. 손상 링크(#[cfg(unix)]) -> "unknown"
    #[cfg(unix)]
    {
        let dir = temp_ipc_dir("broken_symlink");
        let exe = dir.join("naia-shell");
        let non_target = dir.join("nonexistent_target_file");
        let marker = dir.join(distribution::MARKER_FILE);
        std::os::unix::fs::symlink(&non_target, &marker).unwrap();
        let _guard = distribution::set_test_distribution_inputs(Some(exe), None);
        assert_eq!(get_distribution_channel(), "unknown");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // 4. 읽기 오류 (표지 경로를 폴더로) -> "unknown"
    {
        let dir = temp_ipc_dir("dir_marker");
        let exe = dir.join("naia-shell");
        std::fs::create_dir_all(dir.join(distribution::MARKER_FILE)).unwrap();
        let _guard = distribution::set_test_distribution_inputs(Some(exe), None);
        assert_eq!(get_distribution_channel(), "unknown");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // 5. 설치 경로 None -> "unknown"
    {
        let _guard = distribution::set_test_distribution_inputs(None, None);
        assert_eq!(get_distribution_channel(), "unknown");
    }

    // 6. 환경 변수 일치 -> "steam"
    {
        let dir = temp_ipc_dir("env_steam");
        let exe = dir.join("naia-shell");
        let _guard = distribution::set_test_distribution_inputs(
            Some(exe),
            Some(distribution::STEAM_APP_ID.to_string()),
        );
        assert_eq!(get_distribution_channel(), "steam");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
#[test]
fn native_ipc_naia_builtin_updater_allowed() {
    let dir = std::env::temp_dir().join(format!(
        "naia-updater-ipc-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();

    for (tag, marker, expected) in [
        ("standard", None, true),
        ("msix", Some("msix\n"), false),
        ("steam", Some("steam\n"), false),
        ("mas", Some("mas\n"), false),
    ] {
        let sub = dir.join(tag);
        std::fs::create_dir_all(&sub).unwrap();
        if let Some(content) = marker {
            std::fs::write(sub.join(distribution::MARKER_FILE), content).unwrap();
        }
        let _guard = distribution::set_test_distribution_inputs(Some(sub.join("naia-shell")), None);
        assert_eq!(naia_builtin_updater_allowed(), expected, "channel {tag}");
    }

    std::fs::remove_dir_all(&dir).unwrap();
}

/// Fetch account balance in the native process. WebView fetch can be blocked by
/// browser CORS/PNA even though the authenticated desktop account is valid.
#[tauri::command]
async fn fetch_naia_balance(
    gateway_url: String,
    naia_key: String,
) -> Result<serde_json::Value, String> {
    let endpoint = naia_balance_endpoint(&gateway_url)?;
    let key = naia_key.trim();
    if key.is_empty() {
        return Err("Missing Naia account key".to_string());
    }
    let response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| format!("Naia balance client error: {e}"))?
        .get(endpoint)
        .header("X-AnyLLM-Key", format!("Bearer {key}"))
        .send()
        .await
        .map_err(|e| format!("Naia balance request failed: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Naia balance HTTP {}", status.as_u16()));
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Invalid Naia balance response: {e}"))
}

/// List available PipeWire output sinks via `pw-dump` (JSON, no env-var setup needed).
/// Filters to idle/running state only ??suspended = disconnected HDMI port.
/// Excludes virtual/loopback sinks.
/// Fallback for WebKitGTK which does not enumerate audiooutput via enumerateDevices().
///
/// Linux only ??on Windows the WebView2 webview enumerates devices natively via
/// `navigator.mediaDevices.enumerateDevices()` so this command returns an empty list.
#[tauri::command]
async fn list_audio_output_devices() -> Result<Vec<serde_json::Value>, String> {
    #[cfg(not(target_os = "linux"))]
    return Ok(Vec::new());

    #[cfg(target_os = "linux")]
    {
        let output =
            tokio::task::spawn_blocking(|| std::process::Command::new("/usr/bin/pw-dump").output())
                .await
                .map_err(|e| format!("task error: {e}"))?
                .map_err(|e| format!("pw-dump error: {e}"))?;

        let text = String::from_utf8_lossy(&output.stdout);
        let nodes: serde_json::Value =
            serde_json::from_str(&text).map_err(|e| format!("pw-dump parse error: {e}"))?;

        let mut devices: Vec<serde_json::Value> = nodes
            .as_array()
            .unwrap_or(&vec![])
            .iter()
            .filter_map(|obj| {
                let info = obj.get("info")?;
                let props = info.get("props")?;
                let media_class = props.get("media.class")?.as_str()?;
                if media_class != "Audio/Sink" {
                    return None;
                }
                let state = info.get("state")?.as_str().unwrap_or("");
                if state != "idle" && state != "running" {
                    return None;
                }
                let name = props.get("node.name")?.as_str().unwrap_or("");
                if name.contains("loopback") || name.contains("naia-virtual") {
                    return None;
                }
                let label = props
                    .get("node.description")
                    .and_then(|v| v.as_str())
                    .unwrap_or(name)
                    .to_string();
                Some(serde_json::json!({ "id": name, "label": label }))
            })
            .collect();

        devices.sort_by(|a, b| {
            a["label"]
                .as_str()
                .unwrap_or("")
                .cmp(b["label"].as_str().unwrap_or(""))
        });
        Ok(devices)
    }
}

/// Select the primary NVIDIA card for STT recommendations and the VRAM endpoint.
fn primary_nvidia_device(
    inventory: &accelerator::AcceleratorInventory,
) -> Option<&accelerator::AcceleratorDevice> {
    inventory
        .devices
        .iter()
        .filter(|device| device.vendor == accelerator::HardwareVendor::Nvidia)
        .min_by(|left, right| {
            left.nvidia
                .as_ref()
                .and_then(|nvidia| nvidia.compatibility_index)
                .unwrap_or(u32::MAX)
                .cmp(
                    &right
                        .nvidia
                        .as_ref()
                        .and_then(|nvidia| nvidia.compatibility_index)
                        .unwrap_or(u32::MAX),
                )
                .then_with(|| left.provider_id.value.cmp(&right.provider_id.value))
        })
}

fn rounded_primary_nvidia_vram_gb(
    inventory: &accelerator::AcceleratorInventory,
) -> Option<f64> {
    let bytes = primary_nvidia_device(inventory)?.total_vram_bytes?;
    rounded_vram_gb(bytes)
}

fn rounded_vram_gb(bytes: u64) -> Option<f64> {
    (bytes > 0).then(|| (bytes as f64 / 1024_f64.powi(3)).round())
}

fn selected_device_vram_gb(
    inventory: &accelerator::AcceleratorInventory,
    gpu_index: Option<u32>,
) -> Option<f64> {
    let id = voice_runtime::selected_device_id(inventory, gpu_index)?;
    let bytes = inventory
        .devices
        .iter()
        .find(|device| device.provider_id.value == id)?
        .total_vram_bytes?;
    rounded_vram_gb(bytes)
}

fn path_to_string(path: std::path::PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

fn infer_repos_adk_root(adk_path: &str) -> Option<String> {
    let start = std::path::PathBuf::from(adk_path);
    std::iter::once(start.as_path())
        .chain(start.ancestors().skip(1))
        .find(|candidate| {
            candidate
                .join("projects")
                .join("naia-omni-windows-manager")
                .join("loader")
                .exists()
        })
        .map(|candidate| {
            let normalized =
                dunce::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
            path_to_string(normalized)
        })
}

/// windows-manager loader ?붾젆?곕━ ?댁꽍(`loader/` 瑜??댁?, `python -m loader` 媛?ν븳 dir).
/// **?꾨쿋??*: ?⑦궎吏 ?깆? 踰덈뱾??loader(resource_dir/cascade-loader)瑜??대떎 ???몃? adk
/// 泥댄겕?꾩썐???섏〈?섏? ?딅뒗??stage-cascade-loader.mjs 媛 鍮뚮뱶???숇큺, agent ?⑦꽩 ?숉삎).
/// ?곗꽑?쒖쐞: NAIA_CASCADE_LOADER_DIR(dev env) > resource_dir/cascade-loader(踰덈뱾) > adk ?대갚.
fn resolve_cascade_loader_dir(app: &tauri::AppHandle, adk_path: &str) -> String {
    if let Ok(d) = std::env::var("NAIA_CASCADE_LOADER_DIR") {
        if !d.trim().is_empty() {
            return d;
        }
    }
    if let Ok(res) = app.path().resource_dir() {
        let bundled = res.join("cascade-loader");
        if bundled.join("loader").exists() {
            let n = dunce::canonicalize(&bundled).unwrap_or(bundled);
            return n.to_string_lossy().to_string();
        }
    }
    // dev ?대갚(踰덈뱾 誘몄〈??+ env 誘몄꽕??: sibling 泥댄겕?꾩썐.
    let repos_adk = infer_repos_adk_root(adk_path)
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from(adk_path));
    path_to_string(repos_adk.join("projects").join("naia-omni-windows-manager"))
}

/// cascade-stderr.log ??留덉?留?紐?以?loader ?ㅽ뙣 ?ъ쑀 ??venv 誘몄꽕移??????쎌뼱 UI ???꾨떖.
fn read_cascade_stderr_tail() -> String {
    let path = log_dir().join("cascade-stderr.log");
    match std::fs::read_to_string(&path) {
        Ok(c) => c
            .lines()
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string(),
        Err(_) => String::new(),
    }
}

fn read_cascade_loader_profile(
    manifest: &std::path::Path,
    current_profile_id: Option<&str>,
) -> Option<String> {
    let raw = std::fs::read_to_string(manifest).ok()?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let profile = parsed
        .get("gpu")
        .and_then(|gpu| gpu.get("loaderProfile"))
        .and_then(serde_json::Value::as_str)?
        .trim();
    if profile.is_empty()
        || !profile
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return None;
    }
    // 저장된 하드웨어 프로파일은 전부 음성 전용 런타임으로 모인다. 어느
    // 프로파일인지는 매니페스트가 아니라 이 기계가 정한다 — 같은 설정 파일을
    // 다른 기계에 옮겨도 그 기계의 프로파일로 읽혀야 한다.
    current_profile_id.map(str::to_owned)
}

/// The Settings UI must distinguish an installed runtime that has not been
/// started from a developer checkout that merely happens to contain a loader.
/// This deliberately has no installer side effects: a status refresh must not
/// download a model, create a venv, or start a GPU process.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2InstallationStep {
    id: &'static str,
    label: &'static str,
    state: &'static str,
    action: &'static str,
    action_available: bool,
    progress_percent: u8,
    retryable: bool,
    failure: Option<VoxCpm2InstallationFailure>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2InstallationFailure {
    code: &'static str,
    message: &'static str,
    retryable: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2InstallationStatus {
    phase: &'static str,
    ready: bool,
    can_start: bool,
    summary: String,
    steps: Vec<VoxCpm2InstallationStep>,
}

#[derive(Clone, Debug)]
struct VoxCpm2InstallationProbe {
    runtime_entrypoint: bool,
    installer_available: bool,
    python_runtime: bool,
    trt_service_bundle: bool,
    voxcpm2_model: bool,
    reference_voice: bool,
    facade_healthy: bool,
}

fn voxcpm2_runtime_root_with(
    debug: bool,
    r#override: Option<std::ffi::OsString>,
    fallback: Option<std::path::PathBuf>,
) -> std::path::PathBuf {
    if debug {
        if let Some(value) = r#override.filter(|value| !value.is_empty()) {
            return std::path::PathBuf::from(value);
        }
    }
    fallback
        .or_else(|| data_home::child_from_dirs_home(DataHomeChild::Voxcpm2Runtime))
        .unwrap_or_else(|| std::path::PathBuf::from("voxcpm2-runtime"))
}

/// #703: the per-mode STATE root (state/, numba, hf-cache scratch, per-mode voices, install log). Shared package bytes live in the voice cache (voice_cache.rs).
fn voxcpm2_runtime_root() -> std::path::PathBuf {
    voxcpm2_runtime_root_with(
        cfg!(debug_assertions),
        std::env::var_os("NAIA_VOXCPM2_RUNTIME_ROOT"),
        None,
    )
}

fn voxcpm2_cache_os() -> voice_cache::CacheOs {
    if cfg!(windows) {
        voice_cache::CacheOs::Windows
    } else {
        voice_cache::CacheOs::Linux
    }
}

/// (cache root, read_only). E2E read-only opt-in first, else the per-user cache.
fn voxcpm2_cache_root() -> Result<(std::path::PathBuf, bool), String> {
    if let Some(p) = voice_cache::e2e_user_cache_root_with(
        cfg!(debug_assertions),
        debug_e2e_enabled(),
        std::env::var_os(voice_cache::E2E_USER_CACHE_ENV),
        std::env::var_os(voice_cache::E2E_USER_CACHE_ROOT_ENV),
    ) {
        return Ok((p, true));
    }
    let root = voice_cache::resolve_cache_root()
        .ok_or_else(|| "Could not resolve the per-user local voice cache folder".to_string())?;
    voice_cache::ensure_private_dir(&root)?;
    if voice_cache::is_reparse_or_symlink(&root) {
        return Err(format!("refusing reparse point/symlink: {}", root.display()));
    }
    Ok((root, false))
}

fn select_voxcpm2_profile(
    inventory: &accelerator::AcceleratorInventory,
    gpu_index: Option<u32>,
    requested_profile_id: Option<&str>,
) -> Option<voice_runtime::VoiceProfile<'static>> {
    let registry = embedded_voxcpm2_profile_registry();
    let preferred_device_id = voice_runtime::selected_device_id(inventory, gpu_index);
    let backends = voice_runtime::available_backends(voice_runtime::host_os());
    let selection = match requested_profile_id {
        Some(id) => voice_runtime::select_profile_by_id(
            id,
            &registry.entries,
            voice_runtime::host_os(),
            inventory,
            preferred_device_id.as_deref(),
            &backends,
        ),
        None => voice_runtime::select_profile(
            &registry.entries,
            voice_runtime::host_os(),
            inventory,
            preferred_device_id.as_deref(),
            &backends,
        ),
    }?;
    let selected_id = selection.profile.id.as_str();
    let entry = registry
        .entries
        .iter()
        .find(|entry| entry.id == selected_id)?;
    voice_runtime::runtime_profile(entry, voice_runtime::host_os())
}

fn voxcpm2_host_profile_id(
    inventory: &accelerator::AcceleratorInventory,
    gpu_index: Option<u32>,
) -> Result<&'static str, String> {
    select_voxcpm2_profile(inventory, gpu_index, None)
        .map(|profile| profile.id())
        .ok_or_else(|| {
            "이 기계에 맞는 released 로컬 음성 프로파일이 없습니다 (운영체제·가속기·backend·VRAM 조건 미지원)".to_string()
        })
}

/// Reservation sizes are intentionally empty until Luke approves profile-level
/// working-set amounts or a trusted source for deriving them. In particular,
/// registry minimum VRAM is a compatibility threshold, not a reservation.
const APPROVED_VOXCPM2_RESERVATION_BYTES: &[(&str, u64)] = &[];

fn approved_voxcpm2_reservation_bytes(profile_id: &str) -> Option<u64> {
    APPROVED_VOXCPM2_RESERVATION_BYTES
        .iter()
        .find_map(|(approved_id, bytes)| (*approved_id == profile_id).then_some(*bytes))
}

fn voxcpm2_reservation_request(
    device_id: String,
    profile_id: &str,
) -> vram_reservation::LocalModelRequest {
    vram_reservation::LocalModelRequest {
        device_id,
        kind: vram_reservation::LocalModelKind::Voice,
        workload_id: profile_id.to_string(),
        reservation_bytes: approved_voxcpm2_reservation_bytes(profile_id),
    }
}

pub(crate) const VOXCPM2_PORT_IN_USE_MESSAGE: &str =
    "Another local voice runtime already owns port 8910 — most likely the other Naia instance. Stop its local voice first.";

/// #703: the single GPU the engine is keyed for, built on and loaded on.
/// Explicit choice > the mode's recorded choice > the lowest-index NVIDIA card.
fn voxcpm2_effective_gpu(
    inventory: &accelerator::AcceleratorInventory,
    gpu_index: Option<u32>,
) -> Option<u32> {
    let configured = gpu_index.or_else(|| voice_cache::recorded_gpu_choice(&voxcpm2_runtime_root()));
    let gpus = voice_runtime::inventory_gpu_info(inventory);
    if let Some(configured) = configured.filter(|wanted| gpus.iter().any(|gpu| gpu.index == *wanted)) {
        return Some(configured);
    }
    let prefer_nvidia = gpus
        .iter()
        .any(|gpu| gpu.vendor == accelerator::HardwareVendor::Nvidia);
    gpus
        .iter()
        .filter(|gpu| !prefer_nvidia || gpu.vendor == accelerator::HardwareVendor::Nvidia)
        .map(|gpu| gpu.index)
        .min()
}

fn nvidia_identities_from_inventory(
    inventory: &accelerator::AcceleratorInventory,
) -> Vec<voice_cache::GpuIdentity> {
    inventory
        .devices
        .iter()
        .filter_map(|device| {
            let nvidia = device.nvidia.as_ref()?;
            Some(voice_cache::GpuIdentity {
                index: nvidia.compatibility_index?,
                name: nvidia.name.clone()?,
                compute_cap: nvidia.compute_capability.map(|capability| {
                    format!("{}.{}", capability.major, capability.minor)
                })?,
                driver_version: nvidia.driver_version.clone()?,
            })
        })
        .collect()
}

fn voxcpm2_voice_context(
    artifact_sha: &str,
    artifact_root: Option<&std::path::Path>,
    gpu_index: Option<u32>,
    inventory: &accelerator::AcceleratorInventory,
) -> Result<voice_cache::VoiceContext, String> {
    let (cache_root, read_only) = voxcpm2_cache_root()?;
    let state_root = voxcpm2_runtime_root();
    let gpu_choice = voxcpm2_effective_gpu(inventory, gpu_index);
    let profile = voxcpm2_host_profile_id(inventory, gpu_choice)?;
    let os = voxcpm2_cache_os();
    let nvidias = if artifact_root.is_some() {
        nvidia_identities_from_inventory(inventory)
    } else {
        Vec::new()
    };
    let gpu = voice_cache::select_identity(&nvidias, gpu_choice);
    let tensorrt = artifact_root.and_then(|a| {
        voice_cache::tensorrt_version_from_lock(&a.join("installer-package-lock.json"))
    });
    voice_cache::build_voice_context(
        &cache_root,
        &state_root,
        profile,
        artifact_sha,
        os,
        gpu.as_ref(),
        tensorrt.as_deref(),
        read_only,
    )
}

/// Context for a concrete bundle: artifact sha and TensorRT version both come from the bundle itself.
fn voxcpm2_context_for_bundle(
    bundle_root: &std::path::Path,
    gpu_index: Option<u32>,
    inventory: &accelerator::AcceleratorInventory,
) -> Result<voice_cache::VoiceContext, String> {
    voxcpm2_voice_context(
        &voxcpm2_artifact_sha(bundle_root)?,
        Some(&bundle_root.join("artifact")),
        gpu_index,
        inventory,
    )
}

fn voxcpm2_artifact_sha(bundle_root: &std::path::Path) -> Result<String, String> {
    let manifest_path = bundle_root.join("artifact").join("artifact-manifest.json");
    let sha = sha256_file_hex(&manifest_path)?;
    Ok(sha.to_ascii_lowercase())
}

fn voxcpm2_palette_ids() -> Vec<String> {
    read_voxcpm2_activation_contract()
        .map(|contract| {
            contract
                .runtime
                .reference_voices
                .into_iter()
                .map(|v| v.id)
                .collect()
        })
        .unwrap_or_default()
}

fn cleanup_legacy_locked(ctx: &voice_cache::VoiceContext) {
    if let Ok(receipt_path) = ctx.receipt_path() {
        if let Some(mut receipt) = voice_cache::read_migration_receipt(&receipt_path) {
            if receipt.verified_install && receipt.verified_start && !receipt.cleaned {
                match voice_cache::cleanup_migrated_legacy(&ctx.state_root, &receipt) {
                    Ok(deleted) => {
                        receipt.cleaned = true;
                        if let Err(err) = voice_cache::write_migration_receipt(&receipt_path, &receipt) {
                            log_both(&format!("[Naia] failed to update migration receipt after cleanup: {err}"));
                        }
                        log_both(&format!(
                            "[Naia] cleaned up {} migrated legacy files: {:?}",
                            deleted.len(),
                            deleted
                        ));
                    }
                    Err(err) => {
                        log_both(&format!(
                            "[Naia] failed to clean up migrated legacy files: {err}"
                        ));
                    }
                }
            }
        }
    }
}

fn try_cleanup_migrated_legacy(ctx: &voice_cache::VoiceContext) {
    if let Ok(receipt_path) = ctx.receipt_path() {
        if let Some(receipt) = voice_cache::read_migration_receipt(&receipt_path) {
            if receipt.verified_install && receipt.verified_start && !receipt.cleaned {
                if let Ok(_lock) = voice_cache::RuntimeLock::try_acquire(
                    &ctx.lock_path,
                    voice_cache::LockMode::Exclusive,
                    "legacy cleanup",
                ) {
                    cleanup_legacy_locked(ctx);
                }
            }
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2DownloadArchive {
    url: String,
    sha256: String,
    bytes: u64,
    unpacked_bytes: u64,
    files: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2DownloadManifest {
    schema_version: u8,
    profile: String,
    artifact_manifest_sha256: String,
    archive: VoxCpm2DownloadArchive,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2CompiledModuleContract {
    directory: String,
    module: String,
    extension: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2ArtifactActivationContract {
    required_files: Vec<String>,
    required_directories: Vec<String>,
    compiled_modules: Vec<VoxCpm2CompiledModuleContract>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2PayloadActivationContract {
    required_files: Vec<String>,
    required_directories: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2ReferenceVoiceContract {
    id: String,
    url: String,
    sha256: String,
    bytes: u64,
    #[serde(rename = "default")]
    is_default: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2RuntimeActivationContract {
    reference_voices: Vec<VoxCpm2ReferenceVoiceContract>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2ActivationContract {
    schema_version: u8,
    /// 운영체제별 파일 배치. 키는 `windows`·`linux`.
    platforms: std::collections::HashMap<String, VoxCpm2PlatformActivationContract>,
    /// 운영체제와 무관한 것. 참조 음성은 여기 한 벌만 있다.
    runtime: VoxCpm2RuntimeActivationContract,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2PlatformActivationContract {
    artifact: VoxCpm2ArtifactActivationContract,
    payload: VoxCpm2PayloadActivationContract,
}

/// 이 기계에 해당하는 계약. 운영체제 몫과 공통 몫을 합쳐 돌려준다.
struct VoxCpm2ResolvedContract {
    artifact: VoxCpm2ArtifactActivationContract,
    payload: VoxCpm2PayloadActivationContract,
    runtime: VoxCpm2RuntimeActivationContract,
    /// 컴파일된 모듈의 확장자. 운영체제 축이 정한다.
    compiled_module_extension: &'static str,
}

fn is_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn voxcpm2_scripts_download_manifest_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../scripts/voxcpm2-download-manifest.json")
}

fn voxcpm2_download_manifest_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let from_env = std::env::var_os("NAIA_VOXCPM2_DOWNLOAD_MANIFEST")
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_file());
    if from_env.is_some() {
        return from_env;
    }
    // tauri:dev without the wrapper still must not prefer a stale staged copy.
    if cfg!(debug_assertions) {
        let scripts_pin = voxcpm2_scripts_download_manifest_path();
        if scripts_pin.is_file() {
            return Some(scripts_pin);
        }
    }
    app.path()
        .resource_dir()
        .ok()
        .map(|root| root.join("voxcpm2-runtime").join("download-manifest.json"))
        .filter(|path| path.is_file())
}

const VOXCPM2_REGISTRY_SCHEMA_VERSION: u32 = 1;
pub(crate) const VOXCPM2_STATUS_RELEASED: &str = "released";
const VOXCPM2_STATUS_PREVIEW: &str = "preview";
const VOXCPM2_STATUS_PLANNED: &str = "planned";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoxCpm2RegistryGeneratedFrom {
    repository: String,
    path: String,
    source_sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VoxCpm2RegistryEntry {
    pub(crate) id: String,
    pub(crate) os: String,
    pub(crate) accelerator: String,
    pub(crate) backend: String,
    pub(crate) min_vram_gi_b: u64,
    pub(crate) status: String,
    pub(crate) notes: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VoxCpm2ProfileRegistry {
    schema_version: u32,
    generated_from: VoxCpm2RegistryGeneratedFrom,
    pub(crate) entries: Vec<VoxCpm2RegistryEntry>,
}

fn parse_voxcpm2_profile_registry(raw: &str) -> Result<VoxCpm2ProfileRegistry, String> {
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|error| format!("VoxCPM2 profile registry JSON is invalid: {error}"))?;
    let obj = value
        .as_object()
        .ok_or_else(|| "VoxCPM2 profile registry root must be an object".to_string())?;

    let schema_version_val = obj
        .get("schemaVersion")
        .ok_or_else(|| "missing required field: schemaVersion".to_string())?;
    let schema_version = schema_version_val
        .as_u64()
        .ok_or_else(|| "wrong type for schemaVersion: must be an integer".to_string())?;
    if schema_version != VOXCPM2_REGISTRY_SCHEMA_VERSION as u64 {
        return Err(format!("unsupported schema version: {schema_version}"));
    }

    let gen_val = obj
        .get("generatedFrom")
        .ok_or_else(|| "missing required field: generatedFrom".to_string())?;
    let gen_obj = gen_val
        .as_object()
        .ok_or_else(|| "wrong type for generatedFrom: must be an object".to_string())?;

    let repo_val = gen_obj
        .get("repository")
        .ok_or_else(|| "missing required field: generatedFrom.repository".to_string())?;
    let repository = repo_val
        .as_str()
        .ok_or_else(|| "wrong type for generatedFrom.repository: must be a string".to_string())?
        .to_string();

    let path_val = gen_obj
        .get("path")
        .ok_or_else(|| "missing required field: generatedFrom.path".to_string())?;
    let path = path_val
        .as_str()
        .ok_or_else(|| "wrong type for generatedFrom.path: must be a string".to_string())?
        .to_string();

    let sha_val = gen_obj
        .get("sourceSha256")
        .ok_or_else(|| "missing required field: generatedFrom.sourceSha256".to_string())?;
    let source_sha256 = sha_val
        .as_str()
        .ok_or_else(|| "wrong type for generatedFrom.sourceSha256: must be a string".to_string())?
        .to_string();

    let entries_val = obj
        .get("entries")
        .ok_or_else(|| "missing required field: entries".to_string())?;
    let entries_arr = entries_val
        .as_array()
        .ok_or_else(|| "wrong type for entries: must be an array".to_string())?;

    let mut entries = Vec::with_capacity(entries_arr.len());
    let mut seen_ids = std::collections::HashSet::new();

    for (idx, entry_val) in entries_arr.iter().enumerate() {
        let entry_obj = entry_val
            .as_object()
            .ok_or_else(|| format!("entry at index {idx} must be an object"))?;

        let id = entry_obj
            .get("id")
            .ok_or_else(|| "missing required field: id".to_string())?
            .as_str()
            .ok_or_else(|| "wrong type for id: must be a string".to_string())?
            .to_string();

        if !seen_ids.insert(id.clone()) {
            return Err(format!("duplicate profile id: {id}"));
        }

        let os = entry_obj
            .get("os")
            .ok_or_else(|| "missing required field: os".to_string())?
            .as_str()
            .ok_or_else(|| "wrong type for os: must be a string".to_string())?
            .to_string();

        let accelerator = entry_obj
            .get("accelerator")
            .ok_or_else(|| "missing required field: accelerator".to_string())?
            .as_str()
            .ok_or_else(|| "wrong type for accelerator: must be a string".to_string())?
            .to_string();

        let backend = entry_obj
            .get("backend")
            .ok_or_else(|| "missing required field: backend".to_string())?
            .as_str()
            .ok_or_else(|| "wrong type for backend: must be a string".to_string())?
            .to_string();

        let status = entry_obj
            .get("status")
            .ok_or_else(|| "missing required field: status".to_string())?
            .as_str()
            .ok_or_else(|| "wrong type for status: must be a string".to_string())?
            .to_string();

        if status != VOXCPM2_STATUS_RELEASED
            && status != VOXCPM2_STATUS_PREVIEW
            && status != VOXCPM2_STATUS_PLANNED
        {
            return Err(format!("unknown profile status: {status}"));
        }

        let notes = entry_obj
            .get("notes")
            .ok_or_else(|| "missing required field: notes".to_string())?
            .as_str()
            .ok_or_else(|| "wrong type for notes: must be a string".to_string())?
            .to_string();

        let min_vram_gi_b = entry_obj
            .get("minVramGiB")
            .ok_or_else(|| "missing required field: minVramGiB".to_string())?
            .as_u64()
            .ok_or_else(|| "wrong type for minVramGiB: must be an integer".to_string())?;

        entries.push(VoxCpm2RegistryEntry {
            id,
            os,
            accelerator,
            backend,
            min_vram_gi_b,
            status,
            notes,
        });
    }

    Ok(VoxCpm2ProfileRegistry {
        schema_version: schema_version as u32,
        generated_from: VoxCpm2RegistryGeneratedFrom {
            repository,
            path,
            source_sha256,
        },
        entries,
    })
}

fn read_voxcpm2_profile_registry(
    path: &std::path::Path,
) -> Result<VoxCpm2ProfileRegistry, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|error| format!("Could not read VoxCPM2 profile registry: {error}"))?;
    parse_voxcpm2_profile_registry(&raw)
}

const EMBEDDED_VOXCPM2_PROFILE_REGISTRY_JSON: &str =
    include_str!("../../scripts/voxcpm2-profile-registry.json");

fn embedded_voxcpm2_profile_registry() -> &'static VoxCpm2ProfileRegistry {
    static REGISTRY: std::sync::OnceLock<VoxCpm2ProfileRegistry> = std::sync::OnceLock::new();
    REGISTRY.get_or_init(|| {
        parse_voxcpm2_profile_registry(EMBEDDED_VOXCPM2_PROFILE_REGISTRY_JSON)
            .expect("embedded voxcpm2-profile-registry.json must be valid")
    })
}

fn voxcpm2_scripts_profile_registry_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../scripts/voxcpm2-profile-registry.json")
}

fn resolve_voxcpm2_profile_registry_path_from(
    env_path: Option<&std::path::Path>,
    debug_pin: Option<&std::path::Path>,
    resource_dir: Option<&std::path::Path>,
    is_debug: bool,
) -> Option<std::path::PathBuf> {
    if let Some(path) = env_path.filter(|p| p.is_file()) {
        return Some(path.to_path_buf());
    }
    if is_debug {
        if let Some(pin) = debug_pin.filter(|p| p.is_file()) {
            return Some(pin.to_path_buf());
        }
    }
    resource_dir
        .map(|root| root.join("voxcpm2-runtime").join("profile-registry.json"))
        .filter(|path| path.is_file())
}

fn voxcpm2_profile_registry_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let from_env = std::env::var_os("NAIA_VOXCPM2_PROFILE_REGISTRY")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from);
    let scripts_pin = voxcpm2_scripts_profile_registry_path();
    let resource_dir = app.path().resource_dir().ok();
    resolve_voxcpm2_profile_registry_path_from(
        from_env.as_deref(),
        Some(&scripts_pin),
        resource_dir.as_deref(),
        cfg!(debug_assertions),
    )
}

fn validate_voxcpm2_download_manifest(
    manifest: &VoxCpm2DownloadManifest,
    registry: Option<&VoxCpm2ProfileRegistry>,
) -> Result<(), String> {
    if manifest.schema_version != 1 {
        return Err("Naia Host download manifest contract mismatch".to_string());
    }
    let reg = registry.unwrap_or_else(|| embedded_voxcpm2_profile_registry());
    validate_voxcpm2_artifact_profile(&manifest.profile, reg)?;
    if !is_sha256(&manifest.artifact_manifest_sha256)
        || !is_sha256(&manifest.archive.sha256)
        || manifest.archive.bytes == 0
        || manifest.archive.unpacked_bytes == 0
        || manifest.archive.unpacked_bytes > 16 * 1024 * 1024 * 1024
        || manifest.archive.files == 0
        || manifest.archive.files > 100_000
    {
        return Err("Naia Host download manifest contract mismatch".to_string());
    }
    let url = url::Url::parse(&manifest.archive.url)
        .map_err(|error| format!("Naia Host package URL is invalid: {error}"))?;
    let trusted_transport = url.scheme() == "https"
        || (cfg!(debug_assertions)
            && url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost")));
    if !trusted_transport || !url.username().is_empty() || url.password().is_some() {
        return Err("Naia Host package URL must use trusted HTTPS".to_string());
    }
    Ok(())
}

fn validate_voxcpm2_artifact_profile(
    profile_id: &str,
    registry: &VoxCpm2ProfileRegistry,
) -> Result<(), String> {
    let entry = registry
        .entries
        .iter()
        .find(|entry| entry.id == profile_id)
        .ok_or_else(|| {
            format!(
                "Naia Host download manifest profile '{profile_id}' not found in profile registry"
            )
        })?;
    if entry.status != VOXCPM2_STATUS_RELEASED {
        return Err(format!(
            "artifact validation rejected: profile '{}' has status '{}', only '{}' is allowed",
            entry.id, entry.status, VOXCPM2_STATUS_RELEASED
        ));
    }
    Ok(())
}

fn read_voxcpm2_download_manifest(
    path: &std::path::Path,
) -> Result<VoxCpm2DownloadManifest, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|error| format!("Could not read Naia Host download manifest: {error}"))?;
    let manifest: VoxCpm2DownloadManifest = serde_json::from_str(&raw)
        .map_err(|error| format!("Naia Host download manifest is invalid: {error}"))?;

    let registry_path: Option<std::path::PathBuf> = if let Some(env_val) =
        std::env::var_os("NAIA_VOXCPM2_PROFILE_REGISTRY").filter(|v| !v.is_empty())
    {
        let p = std::path::PathBuf::from(env_val);
        if !p.is_file() {
            return Err(format!(
                "VoxCPM2 profile registry file configured via NAIA_VOXCPM2_PROFILE_REGISTRY does not exist: {}",
                p.display()
            ));
        }
        Some(p)
    } else if let Some(sibling) = path
        .parent()
        .map(|dir| dir.join("profile-registry.json"))
        .filter(|p| p.is_file())
    {
        Some(sibling)
    } else if path == voxcpm2_scripts_download_manifest_path() {
        let scripts_pin = voxcpm2_scripts_profile_registry_path();
        if scripts_pin.is_file() {
            Some(scripts_pin)
        } else {
            None
        }
    } else if let Some(scripts_sibling) = path
        .parent()
        .map(|dir| dir.join("voxcpm2-profile-registry.json"))
        .filter(|p| p.is_file())
    {
        Some(scripts_sibling)
    } else {
        None
    };

    let registry = match registry_path {
        Some(reg_path) => Some(read_voxcpm2_profile_registry(&reg_path)?),
        None => None,
    };

    validate_voxcpm2_download_manifest(&manifest, registry.as_ref())?;
    Ok(manifest)
}

fn voxcpm2_installed_payload_root(
    app: &tauri::AppHandle,
    inventory: &accelerator::AcceleratorInventory,
) -> Option<std::path::PathBuf> {
    let sha = voxcpm2_expected_artifact_sha256(app)?;
    let ctx = voxcpm2_voice_context(&sha, None, None, inventory).ok()?;
    Some(ctx.slot_dir.join("payload"))
}

fn cascade_runtime_root() -> std::path::PathBuf {
    std::env::var_os("NAIA_CASCADE_RUNTIME_ROOT")
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| data_home::user_home_path().map(|home| home.join("naia-omni")))
        .unwrap_or_else(|| std::path::PathBuf::from("naia-omni"))
}

fn voxcpm2_payload_is_valid(
    root: &std::path::Path,
    expected_artifact_sha256: Option<&str>,
) -> bool {
    voxcpm2_payload_validation_failures(root, expected_artifact_sha256).is_empty()
}

fn voxcpm2_payload_control_files_match(root: &std::path::Path) -> bool {
    let os = voxcpm2_cache_os();
    let (script_name, script_bytes) = voice_cache::embedded_prepare_script(os);
    let contract_bytes = voice_cache::ACTIVATION_CONTRACT;

    let script_path = root.join(script_name);
    let contract_path = root.join("voxcpm2-activation-contract.json");

    let script_match = script_path.is_file()
        && sha256_file_hex(&script_path)
            .ok()
            .is_some_and(|actual| actual.eq_ignore_ascii_case(&voice_cache::sha256_hex(script_bytes)));

    let contract_match = contract_path.is_file()
        && sha256_file_hex(&contract_path)
            .ok()
            .is_some_and(|actual| actual.eq_ignore_ascii_case(&voice_cache::sha256_hex(contract_bytes)));

    script_match && contract_match
}

/// FR-V017.38 (#518): control-file equality alone cannot see a runtime-only
/// upgrade — v0.2.2 shipped the #478 crackle fix in a new archive while both
/// control files stayed identical, so every existing install kept its stale
/// payload forever. The bundled download manifest's `artifactManifestSha256`
/// is the actual runtime version pin; reuse must also match it.
fn voxcpm2_installed_payload_is_reusable(
    root: &std::path::Path,
    expected_artifact_sha256: Option<&str>,
) -> bool {
    voxcpm2_payload_is_valid(root, expected_artifact_sha256)
        && voxcpm2_payload_control_files_match(root)
}

/// Runtime version pin from the Shell-bundled download manifest (None when the
/// bundle carries no manifest, e.g. a dev tree without staged resources).
fn voxcpm2_expected_artifact_sha256(app: &tauri::AppHandle) -> Option<String> {
    voxcpm2_download_manifest_path(app)
        .and_then(|path| read_voxcpm2_download_manifest(&path).ok())
        .map(|manifest| manifest.artifact_manifest_sha256)
}

fn read_voxcpm2_activation_contract() -> Result<VoxCpm2ResolvedContract, String> {
    let os = voice_runtime::host_os()
        .ok_or_else(|| "이 운영체제에는 로컬 음성 런타임이 없습니다".to_string())?;
    let contract: VoxCpm2ActivationContract =
        serde_json::from_str(include_str!("../voxcpm2-activation-contract.json"))
            .map_err(|error| format!("activation contract invalid: {error}"))?;
    if contract.schema_version != 2 {
        return Err("activation contract identity mismatch".to_string());
    }
    let key = match os {
        voice_runtime::HostOs::Windows => "windows",
        voice_runtime::HostOs::Linux => "linux",
    };
    let platform = contract
        .platforms
        .get(key)
        .cloned()
        .ok_or_else(|| format!("activation contract has no {key} platform"))?;
    let contract = VoxCpm2ResolvedContract {
        artifact: platform.artifact,
        payload: platform.payload,
        runtime: contract.runtime,
        compiled_module_extension: voice_runtime::layout(os).compiled_module_extension,
    };
    let defaults = contract
        .runtime
        .reference_voices
        .iter()
        .filter(|voice| voice.is_default)
        .count();
    if contract.runtime.reference_voices.is_empty() || defaults != 1 {
        return Err(
            "activation contract must declare exactly one default reference voice".to_string(),
        );
    }
    for voice in &contract.runtime.reference_voices {
        let path = std::path::Path::new(&voice.id);
        let safe_name = path
            .parent()
            .is_some_and(|parent| parent.as_os_str().is_empty())
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("wav"));
        let url = url::Url::parse(&voice.url)
            .map_err(|error| format!("reference voice URL is invalid: {error}"))?;
        if !safe_name
            || url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || !is_sha256(&voice.sha256)
            || voice.bytes == 0
        {
            return Err("activation contract reference voice is invalid".to_string());
        }
    }
    Ok(contract)
}

fn prepare_voxcpm2_payload_structure(root: &std::path::Path) -> Result<(), String> {
    let contract = read_voxcpm2_activation_contract()?;
    for path in contract.payload.required_directories {
        std::fs::create_dir_all(root.join(&path)).map_err(|error| {
            format!("Could not create Naia Host payload directory {path}: {error}")
        })?;
    }
    Ok(())
}

fn voxcpm2_payload_validation_failures(
    root: &std::path::Path,
    expected_artifact_sha256: Option<&str>,
) -> Vec<String> {
    let artifact = root.join("artifact");
    let artifact_manifest = artifact.join("artifact-manifest.json");
    let mut failures = Vec::new();
    if expected_artifact_sha256.is_some_and(|expected| {
        !sha256_file_hex(&artifact_manifest)
            .is_ok_and(|actual| actual.eq_ignore_ascii_case(expected))
    }) {
        failures.push("artifact-manifest SHA-256 mismatch".to_string());
    }
    let contract = match read_voxcpm2_activation_contract() {
        Ok(contract) => contract,
        Err(error) => {
            failures.push(error);
            return failures;
        }
    };
    for path in contract.artifact.required_files {
        if !artifact.join(&path).is_file() {
            failures.push(format!("missing artifact file: {path}"));
        }
    }
    for path in contract.artifact.required_directories {
        if !artifact.join(&path).is_dir() {
            failures.push(format!("missing artifact directory: {path}"));
        }
    }
    for compiled in contract.artifact.compiled_modules {
        let directory = artifact.join(&compiled.directory);
        if compiled.extension != contract.compiled_module_extension
            || !directory_has_compiled_module(
                &directory,
                &compiled.module,
                contract.compiled_module_extension,
            )
        {
            failures.push(format!(
                "missing compiled module: {}/{}.*.{}",
                compiled.directory, compiled.module, compiled.extension
            ));
        }
    }
    for path in contract.payload.required_files {
        if !root.join(&path).is_file() {
            failures.push(format!("missing payload file: {path}"));
        }
    }
    for path in contract.payload.required_directories {
        if !root.join(&path).is_dir() {
            failures.push(format!("missing payload directory: {path}"));
        }
    }
    failures
}

fn voxcpm2_bundle_root(
    app: &tauri::AppHandle,
    inventory: &accelerator::AcceleratorInventory,
) -> Option<std::path::PathBuf> {
    let development_root = if cfg!(debug_assertions) {
        std::env::var_os("NAIA_VOXCPM2_DEV_BUNDLE_ROOT")
            .filter(|value| !value.is_empty())
            .map(std::path::PathBuf::from)
    } else {
        None
    };
    let root = if let Some(root) = development_root {
        Some(root)
    } else if debug_e2e_enabled() {
        Some(
            std::env::var_os("NAIA_E2E_VOXCPM2_BUNDLE_ROOT")
                .filter(|value| !value.is_empty())
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| {
                    app.path()
                        .resource_dir()
                        .unwrap_or_default()
                        .join("voxcpm2-runtime")
                }),
        )
    } else {
        let installed = voxcpm2_installed_payload_root(app, inventory);
        // FR-V017.38 (#518): reuse requires the bundled runtime pin to match.
        installed.and_then(|root| {
            voxcpm2_installed_payload_is_reusable(
                &root,
                voxcpm2_expected_artifact_sha256(app).as_deref(),
            )
            .then_some(root)
        })
    };
    // dev/e2e bundle roots stay outside the pin check — their staged payloads
    // are validated structurally only (scope: installed-payload reuse).
    root.filter(|root| voxcpm2_payload_is_valid(root, None))
}

fn cascade_bundle_root(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let root = app.path().resource_dir().ok()?.join("cascade-runtime");
    (root.join("repos").is_dir()).then_some(root)
}

/// PowerShell path cmdlets treat the Windows verbatim prefix (`\\?\`) as a
/// PowerShell drive name instead of a filesystem path. Tauri's resource_dir
/// may return that form for an installed application, so remove only the
/// transport prefix before handing paths to powershell.exe.
/// 이 기계의 운영체제에 맞는 설치 스크립트 실행 명령. Windows 는 PowerShell 로
/// `.ps1` 을, Linux 는 bash 로 `.sh` 를 돌린다. 스크립트 둘의 인자는 뜻이 같고
/// 이름만 관례를 따른다(`-BundleRoot` / `--bundle-root`).
fn voxcpm2_installer_command(
    installer: &std::path::Path,
    bundle_root: &std::path::Path,
    asset_root: &std::path::Path,
    engine_dir: &std::path::Path,
    state_root: &std::path::Path,
) -> Command {
    let mut command = if cfg!(windows) {
        let mut command = Command::new("powershell.exe");
        command
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(powershell_compatible_path(installer))
            .arg("-BundleRoot")
            .arg(powershell_compatible_path(bundle_root))
            .arg("-AssetRoot")
            .arg(powershell_compatible_path(asset_root))
            .arg("-EngineDir")
            .arg(powershell_compatible_path(engine_dir))
            .arg("-StateRoot")
            .arg(powershell_compatible_path(state_root));
        command
    } else {
        let mut command = Command::new("bash");
        command
            .arg(powershell_compatible_path(installer))
            .arg("--bundle-root")
            .arg(powershell_compatible_path(bundle_root))
            .arg("--asset-root")
            .arg(powershell_compatible_path(asset_root))
            .arg("--engine-dir")
            .arg(powershell_compatible_path(engine_dir))
            .arg("--state-root")
            .arg(powershell_compatible_path(state_root));
        command
    };
    command.env("PYTHONUTF8", "1");
    command
}

fn powershell_compatible_path(path: &std::path::Path) -> std::path::PathBuf {
    let raw = path.as_os_str().to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return std::path::PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return std::path::PathBuf::from(rest);
    }
    path.to_path_buf()
}

/// #700: the hint every "not staged" error carries. One place, so the UI, the log
/// and the tests all say the same thing.
const VOXCPM2_STAGE_HINT: &str =
    "Stage the Naia Host runtime package first: node packages/shell/scripts/stage-voxcpm2-runtime.mjs";

/// #700: verify, before any PowerShell/bash process starts, that the staged
/// bundle folder, its prepare script and its activation contract exist.
/// Pure path checks only — cheap, no process, no network.
fn voxcpm2_installer_precheck(
    bundle_root: &std::path::Path,
    installer: &std::path::Path,
) -> Result<(), String> {
    if !bundle_root.is_dir() {
        return Err(format!(
            "Naia Host runtime package folder is missing: {}. {VOXCPM2_STAGE_HINT}",
            bundle_root.display()
        ));
    }
    if !installer.is_file() {
        return Err(format!(
            "Naia Host installer script is missing: {}. {VOXCPM2_STAGE_HINT}",
            installer.display()
        ));
    }
    let contract = bundle_root.join("voxcpm2-activation-contract.json");
    if !contract.is_file() {
        return Err(format!(
            "Naia Host activation contract is missing: {}. {VOXCPM2_STAGE_HINT}",
            contract.display()
        ));
    }
    Ok(())
}

/// #700: the download fallback needs the packaged installer script and contract
/// after extraction. Check them before a multi-GB download, not after.
fn voxcpm2_download_precheck(
    installer_candidate: Option<&std::path::Path>,
) -> Result<std::path::PathBuf, String> {
    let p = installer_candidate.ok_or_else(|| {
        format!("Naia Host installer script location is unknown (no resource directory). {VOXCPM2_STAGE_HINT}")
    })?;
    if !p.is_file() {
        return Err(format!(
            "Naia Host installer script is missing: {}. {VOXCPM2_STAGE_HINT}",
            p.display()
        ));
    }
    let contract = p.with_file_name("voxcpm2-activation-contract.json");
    if !contract.is_file() {
        return Err(format!(
            "Naia Host activation contract is missing: {}. {VOXCPM2_STAGE_HINT}",
            contract.display()
        ));
    }
    Ok(p.to_path_buf())
}

/// #700: in E2E mode the bundle root is always explicit (NAIA_E2E_VOXCPM2_BUNDLE_ROOT
/// or resource_dir/voxcpm2-runtime). If that staged bundle is absent or invalid,
/// falling back to a multi-GB download hides the real problem behind a timeout.
/// Returns the explicit root that was requested, or None when no explicit root applies.
fn voxcpm2_explicit_bundle_root(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    if !debug_e2e_enabled() {
        return None;
    }
    if cfg!(debug_assertions) {
        if let Some(dev_root) = std::env::var_os("NAIA_VOXCPM2_DEV_BUNDLE_ROOT")
            .filter(|value| !value.is_empty())
            .map(std::path::PathBuf::from)
        {
            return Some(dev_root);
        }
    }
    Some(
        std::env::var_os("NAIA_E2E_VOXCPM2_BUNDLE_ROOT")
            .filter(|value| !value.is_empty())
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                app.path()
                    .resource_dir()
                    .unwrap_or_default()
                    .join("voxcpm2-runtime")
            }),
    )
}

/// #700: message for an explicit (E2E) bundle root that is missing or invalid.
fn voxcpm2_explicit_bundle_error(root: &std::path::Path) -> String {
    if !root.is_dir() {
        format!(
            "Naia Host runtime package folder is missing: {}. {VOXCPM2_STAGE_HINT}",
            root.display()
        )
    } else {
        let all_failures = voxcpm2_payload_validation_failures(root, None);
        let first_five = all_failures
            .iter()
            .take(5)
            .cloned()
            .collect::<Vec<_>>()
            .join("; ");
        let failures = if all_failures.len() > 5 {
            let extra = all_failures.len() - 5;
            format!("{first_five} (+{extra} more)")
        } else {
            first_five
        };
        format!(
            "Naia Host runtime package at {} is incomplete: {failures}. {VOXCPM2_STAGE_HINT}",
            root.display()
        )
    }
}

fn download_voxcpm2_archive(
    app: &tauri::AppHandle,
    manifest: &VoxCpm2DownloadManifest,
    destination: &std::path::Path,
) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .timeout(std::time::Duration::from_secs(60 * 60 * 3))
        .build()
        .map_err(|error| format!("Could not create Naia Host downloader: {error}"))?;
    let mut response = client
        .get(&manifest.archive.url)
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .map_err(|error| format!("Naia Host package download failed: {error}"))?;
    if response
        .content_length()
        .is_some_and(|length| length != manifest.archive.bytes)
    {
        return Err("Naia Host package size differs from the signed release manifest".to_string());
    }
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create Naia Host download directory: {error}"))?;
    }
    let mut output = std::fs::File::create(destination)
        .map_err(|error| format!("Could not create Naia Host package file: {error}"))?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut downloaded = 0u64;
    let mut last_emit = std::time::Instant::now();
    loop {
        let read = response
            .read(&mut buffer)
            .map_err(|error| format!("Naia Host package download interrupted: {error}"))?;
        if read == 0 {
            break;
        }
        downloaded = downloaded
            .checked_add(read as u64)
            .ok_or_else(|| "Naia Host package size overflow".to_string())?;
        if downloaded > manifest.archive.bytes {
            return Err("Naia Host package exceeded its declared size".to_string());
        }
        output
            .write_all(&buffer[..read])
            .map_err(|error| format!("Could not write Naia Host package: {error}"))?;
        digest.update(&buffer[..read]);
        if last_emit.elapsed() >= std::time::Duration::from_millis(250) {
            let _ = app.emit(
                "voxcpm2_install_progress",
                serde_json::json!({
                    "phase": "download",
                    "downloaded": downloaded,
                    "total": manifest.archive.bytes,
                }),
            );
            last_emit = std::time::Instant::now();
        }
    }
    output
        .flush()
        .map_err(|error| format!("Could not flush Naia Host package: {error}"))?;
    if downloaded != manifest.archive.bytes {
        return Err(format!(
            "Naia Host package is incomplete: expected {} bytes, received {downloaded}",
            manifest.archive.bytes
        ));
    }
    let actual = format!("{:x}", digest.finalize());
    if !actual.eq_ignore_ascii_case(&manifest.archive.sha256) {
        return Err("Naia Host package SHA-256 mismatch".to_string());
    }
    let _ = app.emit(
        "voxcpm2_install_progress",
        serde_json::json!({
            "phase": "download",
            "downloaded": downloaded,
            "total": manifest.archive.bytes,
        }),
    );
    Ok(())
}

fn extract_voxcpm2_archive(
    archive_path: &std::path::Path,
    destination: &std::path::Path,
    manifest: &VoxCpm2DownloadManifest,
) -> Result<(), String> {
    let file = std::fs::File::open(archive_path)
        .map_err(|error| format!("Could not open Naia Host package: {error}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|error| format!("Naia Host package is not a valid ZIP64 archive: {error}"))?;
    std::fs::create_dir_all(destination)
        .map_err(|error| format!("Could not create Naia Host payload directory: {error}"))?;
    let mut unpacked_bytes = 0u64;
    let mut files = 0u64;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("Could not read Naia Host package entry: {error}"))?;
        let relative = entry
            .enclosed_name()
            .ok_or_else(|| "Naia Host package contains an unsafe path".to_string())?;
        if relative.as_os_str().is_empty() {
            continue;
        }
        let output_path = destination.join(relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&output_path)
                .map_err(|error| format!("Could not create Naia Host directory: {error}"))?;
            continue;
        }
        files += 1;
        unpacked_bytes = unpacked_bytes
            .checked_add(entry.size())
            .ok_or_else(|| "Naia Host unpacked size overflow".to_string())?;
        if files > manifest.archive.files || unpacked_bytes > manifest.archive.unpacked_bytes {
            return Err("Naia Host package exceeds its declared extraction limits".to_string());
        }
        if let Some(parent) = output_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create Naia Host directory: {error}"))?;
        }
        let mut output = std::fs::File::create(&output_path)
            .map_err(|error| format!("Could not extract Naia Host file: {error}"))?;
        std::io::copy(&mut entry, &mut output)
            .map_err(|error| format!("Could not extract Naia Host package: {error}"))?;
        // Linux 번들의 파이썬 실행기는 실행 비트가 있어야 뜬다. ZIP 은 유닉스
        // 모드를 항목에 실어 오므로 그것을 그대로 되살린다 — Windows 에서는
        // 의미가 없고, 모드가 없는 항목은 만든 그대로 둔다.
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(
                &output_path,
                std::fs::Permissions::from_mode(mode & 0o7777),
            );
        }
    }
    if files != manifest.archive.files || unpacked_bytes != manifest.archive.unpacked_bytes {
        return Err("Naia Host package inventory differs from the release manifest".to_string());
    }
    Ok(())
}

fn install_voxcpm2_payload(
    app: &tauri::AppHandle,
    manifest_path: &std::path::Path,
    ctx: &voice_cache::VoiceContext,
) -> Result<std::path::PathBuf, String> {
    let manifest = read_voxcpm2_download_manifest(manifest_path)?;
    let payload = ctx.slot_dir.join("payload");

    if payload.is_dir() {
        let existing_manifest = payload.join("artifact").join("artifact-manifest.json");
        if sha256_file_hex(&existing_manifest)
            .ok()
            .is_some_and(|actual| actual.eq_ignore_ascii_case(&manifest.artifact_manifest_sha256))
        {
            voice_cache::write_control_files(&payload, ctx.os)?;
            prepare_voxcpm2_payload_structure(&payload)?;
            if voxcpm2_payload_validation_failures(
                &payload,
                Some(&manifest.artifact_manifest_sha256),
            )
            .is_empty()
            {
                return Ok(payload);
            }
        }
    }

    let downloads = ctx.cache.downloads_dir();
    voice_cache::ensure_private_dir(&downloads)?;
    let archive_name = manifest.archive.sha256.to_ascii_lowercase();
    let archive = ctx.cache.download_zip(&archive_name)?;
    let archive_pending = downloads.join(format!("{archive_name}.zip.pending"));

    let archive_ready = archive.is_file()
        && std::fs::metadata(&archive)
            .is_ok_and(|metadata| metadata.len() == manifest.archive.bytes)
        && sha256_file_hex(&archive)
            .is_ok_and(|actual| actual.eq_ignore_ascii_case(&manifest.archive.sha256));
    if !archive_ready {
        let _ = std::fs::remove_file(&archive_pending);
        download_voxcpm2_archive(app, &manifest, &archive_pending)?;
        std::fs::rename(&archive_pending, &archive)
            .map_err(|error| format!("Could not commit Naia Host package download: {error}"))?;
    }

    let pending = ctx.slot_dir.join("payload.pending");
    let backup = ctx.slot_dir.join("payload.backup");
    if pending.exists() {
        std::fs::remove_dir_all(&pending)
            .map_err(|error| format!("Could not clear incomplete Naia Host payload: {error}"))?;
    }
    extract_voxcpm2_archive(&archive, &pending.join("artifact"), &manifest)?;
    voice_cache::write_control_files(&pending, ctx.os)?;
    prepare_voxcpm2_payload_structure(&pending)?;
    let validation_failures =
        voxcpm2_payload_validation_failures(&pending, Some(&manifest.artifact_manifest_sha256));
    if !validation_failures.is_empty() {
        return Err(format!(
            "Downloaded Naia Host payload failed provenance verification: {}",
            validation_failures.join("; ")
        ));
    }
    if backup.exists() {
        std::fs::remove_dir_all(&backup)
            .map_err(|error| format!("Could not clear Naia Host payload backup: {error}"))?;
    }
    if payload.exists() {
        std::fs::rename(&payload, &backup)
            .map_err(|error| format!("Could not stage existing Naia Host payload: {error}"))?;
    }
    if let Err(error) = std::fs::rename(&pending, &payload) {
        if !payload.exists() && backup.exists() {
            let _ = std::fs::rename(&backup, &payload);
        }
        return Err(format!("Could not activate Naia Host payload: {error}"));
    }
    if backup.exists() {
        let _ = std::fs::remove_dir_all(&backup);
    }
    Ok(payload)
}

fn cascade_managed_python(runtime_root: &std::path::Path) -> std::path::PathBuf {
    if cfg!(windows) {
        runtime_root
            .join(".venv-voice-trt")
            .join("Scripts")
            .join("python.exe")
    } else {
        runtime_root
            .join(".venv-voice-trt")
            .join("bin")
            .join("python")
    }
}

fn directory_has_extension(dir: &std::path::Path, extension: &str) -> bool {
    std::fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .any(|entry| {
            entry.path().is_file()
                && entry
                    .path()
                    .extension()
                    .is_some_and(|value| value.eq_ignore_ascii_case(extension))
        })
}

fn cascade_manifest_has_naia_account(manifest: &std::path::Path) -> bool {
    std::fs::read_to_string(manifest)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|parsed| {
            parsed
                .get("gate")
                .and_then(|gate| gate.get("naiaAccount"))
                .and_then(serde_json::Value::as_bool)
        })
        == Some(true)
}

fn stored_naia_credential_is_valid(value: Option<serde_json::Value>) -> bool {
    value
        .as_ref()
        .and_then(serde_json::Value::as_str)
        .is_some_and(is_valid_gateway_key)
}

fn cascade_has_naia_credential(app: &tauri::AppHandle) -> bool {
    read_secure_naia_credential(app).is_some()
}

fn voxcpm2_allowed_origins(e2e: bool) -> &'static str {
    if e2e {
        // Native WebDriver serves the real Tauri frontend from the fixed,
        // loopback-only Vite origin. Production keeps the narrower Tauri
        // scheme allowlist; arbitrary web origins remain rejected.
        "http://tauri.localhost,tauri://localhost,http://127.0.0.1:1422,http://localhost:1422"
    } else if cfg!(debug_assertions) {
        // `tauri:dev` serves the webview from the Vite dev origin — without it
        // on the engine's allow-list EVERY webview fetch to :8910 (synthesis,
        // /health, /ref) dies as a CORS "Failed to fetch" while curl works,
        // and the profile slot reads "starting" forever. Debug builds only;
        // release keeps the narrow Tauri scheme list.
        "http://tauri.localhost,tauri://localhost,http://localhost:1420,http://127.0.0.1:1420"
    } else {
        "http://tauri.localhost,tauri://localhost"
    }
}

/// 컴파일된 파이썬 모듈이 그 디렉터리에 있는가.
///
/// 확장자는 운영체제 축이 준다 (#537). 예전에는 `pyd` 가 여기 박혀 있어,
/// 계약이 Linux 를 말해도 코드가 Windows 를 보고 있었다.
/// 이 기계의 site-packages 자리. 운영체제 축이 정한다 (#537).
fn host_site_packages(artifact_root: &std::path::Path) -> std::path::PathBuf {
    let relative = voice_runtime::host_os()
        .map(|os| voice_runtime::layout(os).site_packages_relative)
        .unwrap_or("python/lib/site-packages");
    relative
        .split('/')
        .fold(artifact_root.to_path_buf(), |acc, part| acc.join(part))
}

/// 이 기계의 컴파일 모듈 확장자.
fn host_compiled_module_extension() -> &'static str {
    voice_runtime::host_os()
        .map(|os| voice_runtime::layout(os).compiled_module_extension)
        .unwrap_or("so")
}

/// 이 기계의 모델 준비 스크립트 이름.
fn host_prepare_script() -> &'static str {
    voice_runtime::host_os()
        .map(|os| voice_runtime::layout(os).prepare_script)
        .unwrap_or("prepare-voxcpm2-model.sh")
}

fn directory_has_compiled_module(
    dir: &std::path::Path,
    module: &str,
    extension: &str,
) -> bool {
    std::fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .any(|entry| {
            let path = entry.path();
            path.is_file()
                && path
                    .extension()
                    .is_some_and(|value| value.eq_ignore_ascii_case(extension))
                && path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .is_some_and(|value| value.starts_with(&format!("{module}.")))
        })
}

pub(crate) fn read_secure_naia_credential(_app: &tauri::AppHandle) -> Option<String> {
    secure_store_get_current("naiaKey")
        .ok()
        .flatten()
        .filter(|value| is_valid_gateway_key(value))
}

fn voxcpm2_model_is_cached_in_hubs(hubs: &[std::path::PathBuf]) -> bool {
    hubs.iter()
        .any(|hub| hub.join("models--openbmb--VoxCPM2").exists())
}

fn voxcpm2_model_is_cached(runtime_root: &std::path::Path) -> bool {
    let direct_model = runtime_root.join("models").join("VoxCPM2");
    if direct_model.join("config.json").is_file()
        && direct_model.join("model.safetensors").is_file()
        && direct_model.join("voxcpm2-model-receipt.json").is_file()
    {
        return true;
    }
    false
}

fn legacy_voxcpm2_model_is_cached(runtime_root: &std::path::Path) -> bool {
    if voxcpm2_model_is_cached(runtime_root) {
        return true;
    }
    let mut hubs = vec![
        runtime_root.join("hf-cache").join("hub"),
        runtime_root.join(".cache").join("huggingface").join("hub"),
    ];

    // Match huggingface_hub's cache resolution. On Windows, dirs::cache_dir()
    // points at LocalAppData, while the default model cache is normally under
    // %USERPROFILE%\.cache\huggingface.
    if let Ok(path) = std::env::var("HUGGINGFACE_HUB_CACHE") {
        hubs.push(std::path::PathBuf::from(path));
    }
    if let Ok(path) = std::env::var("HF_HOME") {
        hubs.push(std::path::PathBuf::from(path).join("hub"));
    }
    if let Some(home) = data_home::user_home_path() {
        hubs.push(home.join(".cache").join("huggingface").join("hub"));
    }
    if let Some(cache) = dirs::cache_dir() {
        hubs.push(cache.join("huggingface").join("hub"));
    }

    voxcpm2_model_is_cached_in_hubs(&hubs)
}

fn voxcpm2_runtime_matches_bundle(
    runtime_root: &std::path::Path,
    bundle_root: Option<&std::path::Path>,
) -> bool {
    let Some(bundle_root) = bundle_root else {
        return false;
    };
    let read_json = |path: &std::path::Path| {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
    };
    let standalone_artifact = bundle_root.join("artifact").is_dir();
    let artifact_root = if standalone_artifact {
        bundle_root.join("artifact")
    } else {
        bundle_root.to_path_buf()
    };
    let manifest_path = if standalone_artifact {
        artifact_root.join("runtime-manifest.json")
    } else {
        artifact_root.join("manifest.json")
    };
    let artifact_manifest_sha256 = standalone_artifact
        .then(|| sha256_file_hex(&artifact_root.join("artifact-manifest.json")).ok())
        .flatten();
    let expected = read_json(&manifest_path).and_then(|value| {
        value
            .pointer("/model/revision")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    });
    let installed = read_json(&runtime_root.join("voxcpm2-runtime-ready.json"));
    let installed_revision = installed.as_ref().and_then(|value| {
        value
            .pointer("/model/revision")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    });
    let installed_artifact_sha256 = installed.as_ref().and_then(|value| {
        value
            .get("artifactManifestSha256")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    });
    let engine = read_json(
        &runtime_root
            .join("checkpoints")
            .join("voxcpm2_trt")
            .join("manifest.json"),
    )
    .and_then(|value| {
        value
            .get("model_revision")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    });
    expected.is_some()
        && expected == engine
        && if standalone_artifact {
            installed_revision.as_ref() == expected.as_ref()
                && installed_artifact_sha256.as_ref() == artifact_manifest_sha256.as_ref()
        } else {
            installed_revision
                .as_ref()
                .is_none_or(|revision| Some(revision) == expected.as_ref())
        }
}

fn voxcpm2_python_runtime_is_ready(python: &str, service_dir: &str) -> bool {
    let mut command = Command::new(python);
    command
        .args([
            "-c",
            "import torch,voxcpm,soundfile,tensorrt,onnx; assert torch.cuda.is_available()",
        ])
        .current_dir(service_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    platform::hide_console(&mut command);
    command.status().is_ok_and(|status| status.success())
}

fn standalone_voxcpm2_python_is_ready(
    python: &str,
    artifact_root: &std::path::Path,
    python_packages_dir: &std::path::Path,
) -> bool {
    let mut command = Command::new(python);
    command
        .args([
            "-B",
            "-s",
            "-c",
            "import torch,voxcpm,soundfile,tensorrt,onnx,voxcpm2_tensorrt; assert torch.cuda.is_available()",
        ])
        .current_dir(artifact_root)
        .env("PYTHONPATH", python_packages_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    platform::hide_console(&mut command);
    command.status().is_ok_and(|status| status.success())
}

/// #703 (Grok 2): the ONLY readiness predicate. Install's skip decision, the status command and start all use it.
fn voxcpm2_readiness(
    ctx: &voice_cache::VoiceContext,
    bundle_root: &std::path::Path,
) -> voice_cache::ReadinessFacts {
    let artifact_root = bundle_root.join("artifact");
    let mut facts = ctx
        .readiness_inputs(&artifact_root)
        .map(|i| voice_cache::gather_file_facts(&i))
        .unwrap_or_default();
    let bundled_python = voxcpm2_bundled_python(bundle_root);
    let python = if cfg!(debug_assertions) {
        std::env::var("NAIA_VOXCPM2_PYTHON").ok()
    } else {
        None
    }
    .or_else(|| (bundled_python.is_file()).then(|| path_to_string(bundled_python)));
    facts.python_runtime = python.as_ref().is_some_and(|py| {
        standalone_voxcpm2_python_is_ready(py, &artifact_root, &ctx.python_packages())
    });
    facts
}

/// Probe the VoxCPM2 installation against facts gathered in VoiceContext.
/// `can_start` from this probe is true exactly when `voice_cache::evaluate_readiness(&facts)`
/// is `Ready` plus the two artifact presence checks (runtime_entrypoint compiled http_server
/// and trt_service_bundle).
fn probe_voxcpm2_installation(
    bundle_root: Option<&std::path::Path>,
    ctx: Option<&voice_cache::VoiceContext>,
) -> VoxCpm2InstallationProbe {
    if let (Some(root), Some(ctx)) = (bundle_root, ctx) {
        let facts = voxcpm2_readiness(ctx, root);
        let artifact_root = root.join("artifact");
        let compiled_http_server = directory_has_compiled_module(
            &host_site_packages(&artifact_root).join("voxcpm2_tensorrt"),
            "http_server",
            host_compiled_module_extension(),
        );
        let trt_service_bundle = {
            let package = host_site_packages(&artifact_root).join("voxcpm2_tensorrt");
            let extension = host_compiled_module_extension();
            directory_has_compiled_module(&package, "tts_server", extension)
                && directory_has_compiled_module(&package, "voxcpm2_trt", extension)
                && directory_has_compiled_module(&package, "artifact", extension)
        };
        VoxCpm2InstallationProbe {
            runtime_entrypoint: compiled_http_server && facts.native_hashes_match,
            installer_available: bundle_root.is_some(),
            python_runtime: facts.python_runtime,
            trt_service_bundle,
            voxcpm2_model: facts.slot_record_matches
                && facts.nvidia_receipt_matches
                && facts.model_present
                && facts.ready_json_matches
                && facts.engine_matches,
            reference_voice: facts.palette_matches,
            facade_healthy: false,
        }
    } else {
        VoxCpm2InstallationProbe {
            runtime_entrypoint: false,
            installer_available: bundle_root.is_some(),
            python_runtime: false,
            trt_service_bundle: false,
            voxcpm2_model: false,
            reference_voice: false,
            facade_healthy: false,
        }
    }
}

fn voxcpm2_install_step(
    id: &'static str,
    label: &'static str,
    action: &'static str,
    complete: bool,
    installer_available: bool,
    failure_code: &'static str,
    failure_message: &'static str,
) -> VoxCpm2InstallationStep {
    VoxCpm2InstallationStep {
        id,
        label,
        state: if complete { "complete" } else { "blocked" },
        action,
        action_available: !complete && installer_available,
        progress_percent: if complete { 100 } else { 0 },
        retryable: !complete && installer_available,
        failure: (!complete).then_some(VoxCpm2InstallationFailure {
            code: failure_code,
            message: failure_message,
            retryable: installer_available,
        }),
    }
}

fn classify_voxcpm2_installation_for_profile(
    probe: VoxCpm2InstallationProbe,
    _loader_profile: Option<&str>,
) -> VoxCpm2InstallationStatus {
    let prerequisites_complete = probe.runtime_entrypoint
        && probe.python_runtime
        && probe.trt_service_bundle
        && probe.voxcpm2_model
        && probe.reference_voice;
    let ready = prerequisites_complete && probe.facade_healthy;
    let phase = if ready {
        "ready"
    } else if prerequisites_complete {
        "ready-to-start"
    } else {
        "blocked"
    };
    let summary = match phase {
        "ready" => "Host voice service is running and healthy.".to_string(),
        "ready-to-start" => "Local runtime files are ready. Services have not been started yet.".to_string(),
        _ => "Naia Host TensorRT installation is required. Selecting host voice will install the missing components and start the engine.".to_string(),
    };
    VoxCpm2InstallationStatus {
        phase,
        ready,
        can_start: prerequisites_complete,
        summary,
        steps: {
            let mut steps = vec![
                voxcpm2_install_step(
                    "runtime-entrypoint",
                    "Naia Host runtime",
                    "verify",
                    probe.runtime_entrypoint,
                    probe.installer_available,
                    "VOXCPM2_RUNTIME_ENTRYPOINT_MISSING",
                    "The direct Windows Naia Host runtime is not packaged.",
                ),
                voxcpm2_install_step(
                    "python-runtime",
                    "Python runtime",
                    "install",
                    probe.python_runtime,
                    probe.installer_available,
                    "CASCADE_PYTHON_RUNTIME_MISSING",
                    "The managed Python environment cannot load the pinned CUDA voice dependencies.",
                ),
                voxcpm2_install_step(
                    "trt-voice-service",
                    "TensorRT voice service",
                    "install",
                    probe.trt_service_bundle,
                    probe.installer_available,
                    "VOXCPM2_TRT_SERVICE_MISSING",
                    "The direct Naia Host TensorRT service files are not packaged.",
                ),
            ];
            steps.push(voxcpm2_install_step(
                "voxcpm2-model",
                "Naia Host model",
                "download",
                probe.voxcpm2_model,
                probe.installer_available,
                "VOXCPM2_MODEL_MISSING",
                "The Naia Host runtime or cached model is not installed.",
            ));
            steps.push(voxcpm2_install_step(
                "reference-voice",
                "Host voice palette",
                "download",
                probe.reference_voice,
                probe.installer_available,
                "VOXCPM2_REFERENCE_VOICE_MISSING",
                "The approved default host voice is missing or failed integrity verification.",
            ));
            steps
        },
    }
}

fn classify_voxcpm2_installation(probe: VoxCpm2InstallationProbe) -> VoxCpm2InstallationStatus {
    classify_voxcpm2_installation_for_profile(probe, None)
}

/// Preserve the pre-existing local Cascade supervisor contract independently
/// from the Windows product's direct Naia Host runtime. This check has no install
/// side effects and is used only by the legacy `start_cascade` command.
fn legacy_cascade_prerequisites_are_ready(
    loader_dir: &str,
    bundle_root: Option<&std::path::Path>,
) -> bool {
    let Some(bundle_root) = bundle_root else {
        return false;
    };
    let runtime_root = cascade_runtime_root();
    let service_dir = bundle_root
        .join("repos")
        .join("projects")
        .join("naia-labs")
        .join("avatar")
        .join("service");
    let python_path = cascade_managed_python(&runtime_root);
    let python = std::env::var("NAIA_CASCADE_PYTHON")
        .unwrap_or_else(|_| path_to_string(python_path.clone()));

    std::path::Path::new(loader_dir)
        .join("loader")
        .join("__main__.py")
        .is_file()
        && bundle_root.join("voxcpm2-runtime.py").is_file()
        && python_path.is_file()
        && service_dir.join("tts_server.py").is_file()
        && service_dir.join("voxcpm2_trt.py").is_file()
        && service_dir.join("render_admission.py").is_file()
        && directory_has_extension(&bundle_root.join("voices"), "wav")
        && legacy_voxcpm2_model_is_cached(&runtime_root)
        && voxcpm2_runtime_matches_bundle(&runtime_root, Some(bundle_root))
        && voxcpm2_python_runtime_is_ready(&python, service_dir.to_string_lossy().as_ref())
}

#[tauri::command]
async fn install_voxcpm2_runtime(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    gpu_index: Option<u32>,
) -> Result<VoxCpm2InstallationStatus, String> {
    let _install_guard = state.voxcpm2_start.lock().await;
    if read_secure_naia_credential(&app).is_none() {
        return Err("voxcpm2_naia_member_login_required".to_string());
    }
    let inventory = accelerator::list_accelerators_cached().await;
    let state_root = voxcpm2_runtime_root();
    if gpu_index.is_some() {
        let _ = voice_cache::record_gpu_choice(&state_root, gpu_index);
    }
    let gpu_choice = voxcpm2_effective_gpu(&inventory, gpu_index);
    let host_profile = select_voxcpm2_profile(&inventory, gpu_choice, None).ok_or_else(|| {
        "이 기계에 맞는 released 로컬 음성 프로파일이 없습니다 (운영체제·가속기·backend·개별 VRAM 조건 미지원)".to_string()
    })?;
    let fail = |message: String| {
        log_both(&format!("[Naia] voxcpm2 install precheck failed: {message}"));
        emit_voxcpm2_progress_failed(&app, &message);
        message
    };

    let staged = voxcpm2_bundle_root(&app, &inventory);
    if staged.is_none() {
        if let Some(explicit) = voxcpm2_explicit_bundle_root(&app) {
            return Err(fail(voxcpm2_explicit_bundle_error(&explicit)));
        }
    }

    let (sha, manifest_path) = match staged.as_deref() {
        Some(root) => (voxcpm2_artifact_sha(root).map_err(&fail)?, None),
        None => {
            let path = voxcpm2_download_manifest_path(&app)
                .ok_or_else(|| fail(format!("Naia Host download manifest is not packaged. {VOXCPM2_STAGE_HINT}")))?;
            let manifest = read_voxcpm2_download_manifest(&path).map_err(&fail)?;
            (manifest.artifact_manifest_sha256, Some(path))
        }
    };

    let pre_artifact_root = match staged.as_ref() {
        Some(root) => Some(root.join("artifact")),
        None => {
            let legacy_art = state_root.join("payload").join("artifact");
            let legacy_manifest = legacy_art.join("artifact-manifest.json");
            if legacy_manifest.is_file() {
                if let Ok(m_sha) = sha256_file_hex(&legacy_manifest) {
                    if m_sha.eq_ignore_ascii_case(&sha) {
                        Some(legacy_art)
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        }
    };

    let ctx = voxcpm2_voice_context(
        &sha,
        pre_artifact_root.as_deref(),
        gpu_choice,
        &inventory,
    )
    .map_err(&fail)?;

    if ctx.read_only {
        let staged_bundle = staged
            .ok_or_else(|| fail("read-only E2E cache has no staged bundle".to_string()))?;
        let ctx_clone = ctx.clone();
        let staged_bundle_clone = staged_bundle.clone();
        let facts = tokio::task::spawn_blocking(move || {
            voxcpm2_readiness(&ctx_clone, &staged_bundle_clone)
        })
        .await
        .map_err(|error| format!("readiness check failed: {error}"))?;
        match voice_cache::evaluate_readiness(&facts) {
            voice_cache::Readiness::Ready => {
                let probe = probe_voxcpm2_installation(Some(&staged_bundle), Some(&ctx));
                return Ok(classify_voxcpm2_installation(probe));
            }
            voice_cache::Readiness::NeedsInstall(codes) => {
                return Err(fail(format!(
                    "The read-only user voice cache is not ready ({}). Install the local voice outside E2E first.",
                    codes.join(", ")
                )));
            }
        }
    }

    let lock_label = if cfg!(debug_assertions) { "dev install" } else { "install" };
    let _cache_lock = voice_cache::RuntimeLock::try_acquire(
        &ctx.lock_path,
        voice_cache::LockMode::Exclusive,
        lock_label,
    )
    .map_err(|busy| fail(voice_cache::lock_busy_message(&busy)))?;

    cleanup_legacy_locked(&ctx);

    let state_root_has_legacy = state_root.join("payload").exists()
        || state_root.join("python-packages").exists()
        || state_root.join("models").exists();
    let mut migrated_now = false;
    if !ctx.slot_dir.exists() && state_root_has_legacy {
        let legacy_root = state_root.clone();
        let slot_dir = ctx.slot_dir.clone();
        let engine_dir = ctx.engine_dir.clone();
        let downloads_dir = ctx.cache.downloads_dir();
        let expected_sha = sha.clone();
        let palette_ids = voxcpm2_palette_ids();
        let import_payload = staged.is_none();
        let migration_outcome = tokio::task::spawn_blocking(move || {
            let input = voice_cache::MigrationPlanInput {
                legacy_root: &legacy_root,
                slot_dir: &slot_dir,
                engine_dir: engine_dir.as_deref(),
                downloads_dir: &downloads_dir,
                expected_artifact_sha: &expected_sha,
                palette_ids: &palette_ids,
                import_payload,
            };
            voice_cache::migrate_legacy_runtime(&input, &voice_cache::available_space)
        })
        .await
        .map_err(|e| format!("migration task failed: {e}"))?;
        match migration_outcome {
            Ok(voice_cache::MigrationOutcome::Migrated(r)) => {
                migrated_now = true;
                if let Ok(p) = ctx.receipt_path() {
                    let _ = voice_cache::write_migration_receipt(&p, &r);
                }
                log_both(&format!(
                    "[Naia] voxcpm2 migrated {} files ({} hardlinked, {} copied) from {} into the shared voice cache",
                    r.files, r.hardlinked, r.copied, r.source
                ));
            }
            Ok(voice_cache::MigrationOutcome::SkippedNoSpace { needed, available }) => {
                log_both(&format!(
                    "[Naia] Not enough free space to move legacy voice runtime (needed {needed}, available {available:?})"
                ));
                let _ = app.emit(
                    "voxcpm2_install_progress",
                    serde_json::json!({
                        "phase": "install",
                        "step": "migrate",
                        "label": format!("Not enough free space to move the existing voice runtime into the shared cache ({needed} bytes needed). Continuing with a fresh install."),
                        "percent": 1,
                    }),
                );
            }
            Err(err) => {
                log_both(&format!("[Naia] voxcpm2 legacy migration error (ignored): {err}"));
            }
            _ => {}
        }
    }

    let bundle_root = match staged {
        Some(root) => root,
        None => {
            let manifest_path = manifest_path.expect("manifest path resolved");
            voice_cache::ensure_private_dir(&ctx.slot_dir).map_err(&fail)?;
            let script_path = voice_cache::write_control_files(&ctx.slot_dir, ctx.os).map_err(&fail)?;
            voxcpm2_download_precheck(Some(&script_path)).map_err(&fail)?;
            let app_for_download = app.clone();
            let manifest_path_clone = manifest_path.clone();
            let ctx_clone = ctx.clone();
            tokio::task::spawn_blocking(move || {
                install_voxcpm2_payload(&app_for_download, &manifest_path_clone, &ctx_clone)
            })
            .await
            .map_err(|error| format!("Naia Host payload task failed: {error}"))??
        }
    };

    let pre_slot_dir = ctx.slot_dir.clone();
    let ctx = voxcpm2_context_for_bundle(&bundle_root, gpu_choice, &inventory).map_err(&fail)?;
    if ctx.slot_dir != pre_slot_dir {
        return Err(fail(format!(
            "Resolved bundle slot dir {} does not match pre-download slot dir {}",
            ctx.slot_dir.display(),
            pre_slot_dir.display()
        )));
    }

    if migrated_now {
        let legacy_root = state_root.clone();
        let slot_dir = ctx.slot_dir.clone();
        let artifact_root = bundle_root.join("artifact");
        let engine_dir = ctx.engine_dir.clone();
        let engine = ctx.engine.clone();
        let record = ctx.record.clone();
        let os = ctx.os;
        let adopt_res = tokio::task::spawn_blocking(move || {
            let input = voice_cache::AdoptMigratedInput {
                legacy_root: &legacy_root,
                slot_dir: &slot_dir,
                artifact_root: &artifact_root,
                engine_dir: engine_dir.as_deref(),
                engine: engine.as_ref(),
                record: &record,
                os,
            };
            voice_cache::adopt_migrated_slot(&input)
        })
        .await;
        match adopt_res {
            Ok(Ok(r)) => {
                log_both(&format!(
                    "[Naia] voxcpm2 adopt migrated slot: slot_record={}, native_hashes={}, ready_json={}, engine_stamp={}",
                    r.slot_record, r.native_hashes, r.ready_json, r.engine_stamp
                ));
            }
            Ok(Err(e)) => {
                log_both(&format!("[Naia] voxcpm2 adopt migrated slot error (ignored): {e}"));
            }
            Err(e) => {
                log_both(&format!("[Naia] voxcpm2 adopt migrated slot task failed (ignored): {e}"));
            }
        }
    }

    let bundle_root_for_readiness = bundle_root.clone();
    let ctx_for_readiness = ctx.clone();
    let initial_facts = tokio::task::spawn_blocking(move || {
        voxcpm2_readiness(&ctx_for_readiness, &bundle_root_for_readiness)
    })
    .await
    .map_err(|error| format!("readiness check failed: {error}"))?;
    if voice_cache::evaluate_readiness(&initial_facts) == voice_cache::Readiness::Ready {
        if let Ok(p) = ctx.receipt_path() {
            if let Some(mut r) = voice_cache::read_migration_receipt(&p) {
                if !r.verified_install {
                    r.verified_install = true;
                    let _ = voice_cache::write_migration_receipt(&p, &r);
                }
            }
        }
        let _ = voice_cache::sync_palette_to_state(&ctx.slot_voices(), &ctx.state_voices());
        let (active, prev) = voice_cache::set_active_slot(&ctx.cache, &ctx.profile, &ctx.record.slot_key)?;
        voice_cache::prune_slots(&ctx.cache, &ctx.profile, &active, prev.as_deref());
        let probe = probe_voxcpm2_installation(Some(&bundle_root), Some(&ctx));
        return Ok(classify_voxcpm2_installation(probe));
    }

    voice_cache::ensure_private_dir(&ctx.slot_dir).map_err(&fail)?;
    let installer = voice_cache::write_control_files(&ctx.slot_dir, voxcpm2_cache_os()).map_err(&fail)?;
    voxcpm2_installer_precheck(&bundle_root, &installer).map_err(fail)?;

    let engine_dir = ctx.engine_dir.as_deref().ok_or_else(|| {
        fail("Could not identify NVIDIA device metadata or the TensorRT version needed to key the engine.".to_string())
    })?;
    let log_path = ctx.install_log();
    let host_profile_val = host_profile;
    let gpus = voice_runtime::inventory_gpu_info(&inventory);
    let install_result = tokio::task::spawn_blocking({
        let bundle_root = bundle_root.clone();
        let slot_dir = ctx.slot_dir.clone();
        let engine_dir = engine_dir.to_path_buf();
        let state_root = ctx.state_root.clone();
        let app = app.clone();
        let installer = installer.clone();
        let log_path = log_path.clone();
        let gpus = gpus.clone();
        move || -> Result<(), String> {
            use std::io::{BufRead, BufReader, Write};
            if let Some(parent) = log_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let mut log = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&log_path)
                .map_err(|error| format!("Could not open install log: {error}"))?;
            let installer = powershell_compatible_path(&installer);
            let bundle_root = powershell_compatible_path(&bundle_root);
            let asset_root = powershell_compatible_path(&slot_dir);
            let engine_dir = powershell_compatible_path(&engine_dir);
            let state_root = powershell_compatible_path(&state_root);
            let mut command = voxcpm2_installer_command(
                &installer,
                &bundle_root,
                &asset_root,
                &engine_dir,
                &state_root,
            );
            let accelerator_env = voice_runtime::accelerator_env(
                &host_profile_val,
                &gpus,
                gpu_choice,
                None,
                "",
            );
            for (key, val) in accelerator_env {
                command.env(key, val);
            }
            command
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            platform::hide_console(&mut command);
            let mut child = command
                .spawn()
                .map_err(|error| format!("Could not start Naia Host installer: {error}"))?;
            let stderr_thread = child.stderr.take().map(|err| {
                let mut log_err = log.try_clone().ok();
                std::thread::spawn(move || {
                    for line in BufReader::new(err).lines().map_while(Result::ok) {
                        if let Some(sink) = log_err.as_mut() {
                            let _ = writeln!(sink, "{line}");
                        }
                    }
                })
            });
            if let Some(out) = child.stdout.take() {
                for line in BufReader::new(out).lines().map_while(Result::ok) {
                    let _ = writeln!(log, "{line}");
                    if let Some(rest) = line.strip_prefix("VOXCPM2_PROGRESS ") {
                        if let Ok(json) = serde_json::from_str::<serde_json::Value>(rest.trim()) {
                            let _ = app.emit("voxcpm2_install_progress", json);
                        }
                    }
                }
            }
            if let Some(handle) = stderr_thread {
                let _ = handle.join();
            }
            let status = child
                .wait()
                .map_err(|error| format!("Naia Host installer wait failed: {error}"))?;
            if status.success() {
                Ok(())
            } else {
                let tail = read_log_file_tail(&log_path, 12);
                let reason = format_child_exit_status(Some(status));
                let mut message = format!(
                    "Naia Host installation failed ({reason}). See {}",
                    log_path.display()
                );
                if let Some(hint) = describe_runtime_stderr(&tail) {
                    message.push(' ');
                    message.push_str(&hint);
                }
                if !tail.is_empty() {
                    message.push('\n');
                    message.push_str(&tail);
                }
                emit_voxcpm2_progress_failed(&app, &message);
                Err(message)
            }
        }
    })
    .await
    .map_err(|error| format!("Naia Host install task failed: {error}"))?;
    install_result?;

    let artifact_path = bundle_root.join("artifact");
    if let Some(eng) = ctx.engine.as_ref() {
        voice_cache::write_engine_stamp(engine_dir, eng)?;
    }
    voice_cache::record_native_hashes(&ctx.slot_dir, &artifact_path, ctx.os)?;
    voice_cache::write_slot_record(&ctx.slot_dir, &ctx.record)?;
    if let Ok(receipt_path) = ctx.receipt_path() {
        if let Some(mut receipt) = voice_cache::read_migration_receipt(&receipt_path) {
            receipt.verified_install = true;
            let _ = voice_cache::write_migration_receipt(&receipt_path, &receipt);
        }
    }
    let (active_slot, prev_slot) = voice_cache::set_active_slot(&ctx.cache, &ctx.profile, &ctx.record.slot_key)?;
    let _ = voice_cache::sync_palette_to_state(&ctx.slot_voices(), &ctx.state_voices());
    let pruned = voice_cache::prune_slots(&ctx.cache, &ctx.profile, &active_slot, prev_slot.as_deref());
    if !pruned.is_empty() {
        log_both(&format!("[Naia] voxcpm2 pruned older slot(s): {}", pruned.join(", ")));
    }

    let bundle_root_for_probe = bundle_root.clone();
    let ctx_for_probe = ctx.clone();
    let probe = tokio::task::spawn_blocking(move || {
        probe_voxcpm2_installation(Some(&bundle_root_for_probe), Some(&ctx_for_probe))
    })
    .await
    .map_err(|error| format!("Naia Host post-install verification failed: {error}"))?;
    let status = classify_voxcpm2_installation(probe);
    if status.can_start {
        Ok(status)
    } else {
        let failures = status
            .steps
            .iter()
            .filter_map(|step| step.failure.as_ref().map(|failure| failure.code))
            .collect::<Vec<_>>()
            .join(", ");
        let message = format!(
            "Naia Host installer exited successfully but runtime verification is incomplete: {failures}"
        );
        emit_voxcpm2_progress_failed(&app, &message);
        Err(message)
    }
}

#[tauri::command]
async fn voxcpm2_installation_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<VoxCpm2InstallationStatus, String> {
    let inventory = accelerator::list_accelerators_cached().await;
    let effective_gpu = voxcpm2_effective_gpu(&inventory, None);
    let current_profile = select_voxcpm2_profile(&inventory, effective_gpu, None);
    let adk_path = data_home::read_child_from_dirs_home(DataHomeChild::AdkPath)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let loader_profile = adk_path.as_ref().and_then(|path| {
        read_cascade_loader_profile(
            &std::path::PathBuf::from(path)
                .join("naia-settings")
                .join("slots-manifest.json"),
            current_profile.as_ref().map(voice_runtime::VoiceProfile::id),
        )
    });
    let bundle_root = voxcpm2_bundle_root(&app, &inventory);
    let installer_available = bundle_root.is_some()
        || (voxcpm2_download_manifest_path(&app)
            .is_some_and(|path| read_voxcpm2_download_manifest(&path).is_ok()));
    let ctx = bundle_root
        .as_deref()
        .and_then(|root| voxcpm2_context_for_bundle(root, None, &inventory).ok());
    let mut probe =
        tokio::task::spawn_blocking(move || {
            probe_voxcpm2_installation(bundle_root.as_deref(), ctx.as_ref())
        })
        .await
        .map_err(|error| format!("Naia Host installation status task failed: {error}"))?;
    probe.installer_available = installer_available;
    probe.facade_healthy = voxcpm2_status(state).await.unwrap_or(false);
    Ok(classify_voxcpm2_installation_for_profile(
        probe,
        loader_profile.as_deref(),
    ))
}

/// 濡쒖뺄 cascade loader supervisor 瑜??ъ씠?쒖뭅濡?spawn. stdout `CASCADE_READY {json}`
/// ?몃뱶?곗씠?щ줈 以鍮꾩셿猷??먯젙(紐⑤뜽 濡쒕뱶媛 湲몄뼱 timeout ?됰꼮??. ???꾨줈?몄뒪瑜?kill ?섎㈃
/// loader 媛 Naia Host ???먯떇 ?쒕퉬?ㅻ? teardown ?쒕떎(?먭꺽 湲덉?쨌濡쒖뺄 ?꾨쿋??.
#[derive(serde::Serialize)]
struct VoxCpm2Activation<'a> {
    naia_key: &'a str,
    local_access_token: &'a str,
}

fn new_voxcpm2_local_access_token() -> Result<zeroize::Zeroizing<String>, String> {
    let mut token_bytes = zeroize::Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *token_bytes)
        .map_err(|error| format!("Could not generate host voice access token: {error}"))?;
    Ok(zeroize::Zeroizing::new(
        token_bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    ))
}

fn validate_voxcpm2_ready(payload: &str, expected_token: &str) -> Result<(), String> {
    let ready: serde_json::Value = serde_json::from_str(payload)
        .map_err(|error| format!("Naia Host readiness is invalid JSON: {error}"))?;
    let valid = ready.get("service").and_then(serde_json::Value::as_str)
        == Some("voxcpm2-tensorrt")
        && ready.get("port").and_then(serde_json::Value::as_u64) == Some(8910)
        && ready
            .get("capabilities")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|items| items.iter().any(|item| item.as_str() == Some("tts")))
        && ready
            .get("local_access_token")
            .and_then(serde_json::Value::as_str)
            == Some(expected_token);
    valid
        .then_some(())
        .ok_or_else(|| "Naia Host readiness contract mismatch".to_string())
}

#[derive(Debug, PartialEq)]
enum VoxCpm2StartupEvent {
    Ready(String),
    Error(String),
}

fn parse_voxcpm2_startup_line(line: &str) -> Option<VoxCpm2StartupEvent> {
    if let Some(payload) = line.strip_prefix("VOXCPM2_READY ") {
        return Some(VoxCpm2StartupEvent::Ready(payload.trim().to_string()));
    }
    let payload = line.strip_prefix("VOXCPM2_ERROR ")?;
    let code = serde_json::from_str::<serde_json::Value>(payload)
        .ok()?
        .get("code")?
        .as_str()?
        .to_string();
    matches!(
        code.as_str(),
        "activation_bootstrap_invalid"
            | "entitlement_rejected"
            | "entitlement_inactive"
            | "entitlement_unavailable"
    )
    .then_some(VoxCpm2StartupEvent::Error(code))
}

fn map_voxcpm2_startup_error(code: &str) -> String {
    match code {
        "entitlement_rejected" => "voxcpm2_entitlement_rejected",
        "entitlement_inactive" => "voxcpm2_naia_membership_required",
        "entitlement_unavailable" => "voxcpm2_entitlement_unavailable",
        "activation_bootstrap_invalid" => "voxcpm2_activation_bootstrap_invalid",
        _ => "voxcpm2_activation_error_invalid",
    }
    .to_string()
}

fn read_log_file_tail(path: &std::path::Path, max_lines: usize) -> String {
    match std::fs::read_to_string(path) {
        Ok(contents) => contents
            .lines()
            .rev()
            .take(max_lines)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string(),
        Err(_) => String::new(),
    }
}

fn format_child_exit_status(status: Option<std::process::ExitStatus>) -> String {
    match status {
        Some(status) => match status.code() {
            Some(code) => format!("exit code {code}"),
            None => {
                #[cfg(unix)]
                {
                    use std::os::unix::process::ExitStatusExt;
                    if let Some(signal) = status.signal() {
                        return format!("killed by signal {signal}");
                    }
                }
                "terminated without an exit code".to_string()
            }
        },
        None => "still running, or the exit status could not be read".to_string(),
    }
}

fn describe_runtime_stderr(tail: &str) -> Option<String> {
    let lower = tail.to_ascii_lowercase();
    if lower.contains("4551")
        || lower.contains("wdac")
        || lower.contains("code integrity")
        || lower.contains("application control")
        || (lower.contains("windows defender") && lower.contains("blocked"))
    {
        return Some(
            "Windows Defender Application Control blocked a GPU runtime library (WDAC / os error 4551)."
                .to_string(),
        );
    }
    if lower.contains("voxcpm2_tensorrt.activation")
        || (lower.contains(".dll")
            && (lower.contains("load")
                || lower.contains("error loading")
                || lower.contains("cannot")))
    {
        return Some("a required GPU runtime DLL failed to load.".to_string());
    }
    None
}

fn format_voxcpm2_runtime_exit(
    status: Option<std::process::ExitStatus>,
    log_path: &std::path::Path,
    stderr_tail: &str,
) -> String {
    let reason = format_child_exit_status(status);
    let mut message = format!(
        "Naia Host TensorRT runtime exited before readiness ({reason}). See {}",
        log_path.display()
    );
    if let Some(hint) = describe_runtime_stderr(stderr_tail) {
        message.push(' ');
        message.push_str(&hint);
    }
    let tail = stderr_tail.trim();
    if !tail.is_empty() {
        message.push('\n');
        message.push_str(tail);
    }
    message
}

fn emit_voxcpm2_progress_failed(app: &tauri::AppHandle, label: &str) {
    let _ = app.emit(
        "voxcpm2_install_progress",
        serde_json::json!({
            "phase": "failed",
            "step": "failed",
            "label": label,
            "percent": 0,
        }),
    );
}

fn wait_for_child_exit(
    child: &mut Child,
    timeout: std::time::Duration,
) -> Option<std::process::ExitStatus> {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if std::time::Instant::now() < deadline => {
                thread::sleep(std::time::Duration::from_millis(50));
            }
            Ok(None) | Err(_) => return terminate_and_reap_child(child),
        }
    }
}

/// Do not let an owning reservation outlive an unreaped child. `wait` is
/// deliberate even when the kill request fails: a failed signal is not proof
/// that the process stopped.
fn terminate_and_reap_child(child: &mut Child) -> Option<std::process::ExitStatus> {
    if let Ok(Some(status)) = child.try_wait() {
        return Some(status);
    }
    let _ = child.kill();
    child.wait().ok()
}

/// 로컬 음성 런타임을 띄운다.
///
/// 운영체제별 사본을 두지 않는다. 다른 것은 파일이 놓인 자리와 가속기 이름
/// 뿐이고, 그 둘은 `voice_runtime` 의 두 축이 답한다.
fn spawn_voxcpm2(
    bundle_root: &std::path::Path,
    ctx: &voice_cache::VoiceContext,
    naia_key: &str,
    profile: &voice_runtime::VoiceProfile,
    configured_gpu: Option<u32>,
    inventory: &accelerator::AcceleratorInventory,
    reservation: vram_reservation::ReservationLease,
) -> Result<VoxCpm2Process, String> {
    let python = if cfg!(debug_assertions) {
        std::env::var("NAIA_VOXCPM2_PYTHON")
            .unwrap_or_else(|_| path_to_string(profile.bundled_python(bundle_root)))
    } else {
        path_to_string(profile.bundled_python(bundle_root))
    };
    let artifact_root = bundle_root.join("artifact");
    let engine_dir = ctx
        .engine_dir
        .as_ref()
        .ok_or_else(|| "engine directory not resolved for voice runtime".to_string())?;
    let log_path = log_dir().join("voxcpm2-stderr.log");
    // Generate the launch bearer before spawning so an RNG failure cannot
    // leave an unauthenticated child behind.
    let local_access_token = new_voxcpm2_local_access_token()?;
    let stderr = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&log_path)
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::inherit());
    let mut cmd = Command::new(&python);
    cmd.args([
        "-B",
        "-s",
        "-c",
        "from voxcpm2_tensorrt.http_server import main; main()",
    ])
    .current_dir(&artifact_root)
    .env("PYTHONUTF8", "1")
    .env("PYTHONIOENCODING", "utf-8")
    .env("PYTHONDONTWRITEBYTECODE", "1")
    .env("PYTHONPATH", ctx.python_packages())
    .env(
        "NUMBA_CACHE_DIR",
        ctx.numba_cache(),
    )
    .env("HF_HOME", ctx.hf_home())
    .env("HF_HUB_DISABLE_XET", "1")
    .env("VOXCPM_MODEL", "openbmb/VoxCPM2")
    .env(
        "VOXCPM_MODEL_DIR",
        ctx.model_dir(),
    )
    .env("VOXCPM_BACKEND", &profile.entry.backend)
    .env("VOXCPM_TRT_ENGINE_DIR", engine_dir)
    .env("VOXCPM_INT8", "1")
    .env("VOXCPM_CPU_QUANTIZE", "1")
    .env_remove("VOXCPM_DEVICE")
    // (2026-08-18 실측) the progress loop is the AR decode, NOT the diffusion
    // steps — lowering VOXCPM_TIMESTEPS did not change it/s, so keep the
    // quality default. The real cold-cost is the per-voice prompt cache: the
    // FIRST synthesis with a reference runs 50-60s, then ~7s/sentence — the
    // engine primes the default voice at startup (http_server) to absorb it.
    .env("VOXCPM2_PORT", "8910")
    // Request-level engine tracing (arrive/reject/synth start+done) — dev only.
    .env(
        "VOXCPM2_DEBUG",
        if cfg!(debug_assertions) { "1" } else { "0" },
    )
    .env("VOXCPM2_STATE_DIR", ctx.state_dir())
    // #703: per-mode voice dir; the palette is copied from the slot; PUT /voice
    // writes here, never into the shared slot.
    .env("VOXCPM2_VOICE_DIR", ctx.state_voices())
    .env(
        "VOXCPM2_ALLOWED_ORIGINS",
        voxcpm2_allowed_origins(debug_e2e_enabled()),
    )
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(stderr);

    // 어느 카드에 올리고 공유 라이브러리를 어디서 찾을지. 값을 만드는 일은
    // voice_runtime 이 하고 여기서는 붙이기만 한다 — 만드는 쪽을 아카이브
    // 없이 잴 수 있어야 하기 때문이다.
    let gpus = voice_runtime::inventory_gpu_info(inventory);
    let library_dir = profile.accelerator_library_dir(bundle_root);
    let library_path_var = profile.layout().library_path_var;
    let accelerator_env = voice_runtime::accelerator_env(
        profile,
        &gpus,
        configured_gpu,
        library_dir.is_dir().then_some(library_dir.as_path()),
        &std::env::var(library_path_var).unwrap_or_default(),
    );
    let mut gpu_selected = false;
    for (key, value) in &accelerator_env {
        cmd.env(key, value);
        if key == profile.hardware.visible_devices_var {
            gpu_selected = true;
            log_both(&format!(
                "[Naia] 로컬 음성을 {value}번 카드에 올립니다 ({key}={value}, 카드 {}장)",
                gpus.len()
            ));
        }
    }
    if let Some(device) = voice_runtime::resolve_torch_device(
        gpu_selected,
        std::env::var("VOXCPM_DEVICE").ok().as_deref(),
    ) {
        cmd.env("VOXCPM_DEVICE", device);
    }

    platform::hide_console(&mut cmd);
    log_both(&format!(
        "[Naia] 로컬 음성 런타임 기동 ({}): {} {}",
        profile.id(), python, "compiled voxcpm2_tensorrt.http_server"
    ));
    let child = cmd.spawn().map_err(|error| {
        format!(
            "Failed to start Naia Host TensorRT runtime: {error}. See {}",
            log_path.display()
        )
    })?;
    let mut pending = PendingVoxCpm2Child {
        child: Some(child),
        reservation: Some(reservation),
    };
    let bootstrap = VoxCpm2Activation {
        naia_key,
        local_access_token: local_access_token.as_str(),
    };
    let bootstrap_result = pending
        .child_mut()
        .stdin
        .take()
        .ok_or_else(|| "Failed to open Naia Host activation pipe".to_string())
        .and_then(|mut stdin| {
            serde_json::to_writer(&mut stdin, &bootstrap)
                .map_err(|error| format!("Failed to encode Naia Host activation: {error}"))?;
            stdin
                .write_all(b"\n")
                .and_then(|_| stdin.flush())
                .map_err(|error| format!("Failed to send Naia Host activation: {error}"))
        });
    if let Err(error) = bootstrap_result {
        return Err(error);
    }
    let stdout = match pending.child_mut().stdout.take() {
        Some(stdout) => stdout,
        None => {
            return Err("Failed to capture Naia Host runtime output".to_string());
        }
    };
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<VoxCpm2StartupEvent>();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(event) = parse_voxcpm2_startup_line(&line) {
                let _ = ready_tx.send(event);
            } else {
                log_verbose(&format!("[voxcpm2] {line}"));
            }
        }
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
    let ready = loop {
        match ready_rx.recv_timeout(std::time::Duration::from_millis(400)) {
            Ok(VoxCpm2StartupEvent::Ready(payload)) => break payload,
            Ok(VoxCpm2StartupEvent::Error(code)) => {
                return Err(map_voxcpm2_startup_error(&code));
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                let status = wait_for_child_exit(
                    pending.child_mut(),
                    std::time::Duration::from_millis(1500),
                );
                let tail = read_log_file_tail(&log_path, 12);
                return Err(format_voxcpm2_runtime_exit(status, &log_path, &tail));
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                match pending.child_mut().try_wait() {
                    Ok(Some(status)) => {
                        let tail = read_log_file_tail(&log_path, 12);
                        return Err(format_voxcpm2_runtime_exit(Some(status), &log_path, &tail));
                    }
                    Ok(None) => {}
                    Err(_) => {
                        let status = terminate_and_reap_child(pending.child_mut());
                        let tail = read_log_file_tail(&log_path, 12);
                        return Err(format_voxcpm2_runtime_exit(status, &log_path, &tail));
                    }
                }
                if std::time::Instant::now() >= deadline {
                    let status = terminate_and_reap_child(pending.child_mut());
                    let tail = read_log_file_tail(&log_path, 12);
                    return Err(format_voxcpm2_runtime_exit(status, &log_path, &tail));
                }
            }
        }
    };
    if let Err(error) = validate_voxcpm2_ready(&ready, local_access_token.as_str()) {
        return Err(error);
    }
    if !write_pid_file("voxcpm2", pending.child_mut().id()) {
        return Err(
            "Naia Host TensorRT ownership record is held by another Shell; refusing an untracked child"
                .to_string(),
        );
    }
    // The readiness payload contains a per-launch loopback bearer used by the
    // WebView. Never write that credential to logs.
    log_both("[Naia] Windows Naia Host TensorRT ready on loopback");
    let (child, reservation) = pending.into_parts();
    Ok(VoxCpm2Process {
        child,
        ready,
        cache_lock: None,
        reservation,
    })
}

fn voxcpm2_bundled_python(bundle_root: &std::path::Path) -> std::path::PathBuf {
    if cfg!(windows) {
        bundle_root
            .join("artifact")
            .join("python")
            .join("python.exe")
    } else {
        bundle_root
            .join("artifact")
            .join("python")
            .join("bin")
            .join("python")
    }
}

fn spawn_cascade(
    loader_dir: &str,
    adk_path: &str,
    bundle_root: Option<&std::path::Path>,
    vram_gb: Option<f64>,
    loader_profile: String,
) -> Result<CascadeProcess, String> {
    let runtime_root = cascade_runtime_root();
    let python = std::env::var("NAIA_CASCADE_PYTHON").unwrap_or_else(|_| {
        let managed = cascade_managed_python(&runtime_root);
        if managed.is_file() {
            return path_to_string(managed);
        }
        if cfg!(windows) {
            "python".to_string()
        } else {
            "python3".to_string()
        }
    });
    let manifest = std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join("slots-manifest.json");
    let inferred_repos_adk = infer_repos_adk_root(adk_path);

    let mut cmd = Command::new(&python);
    cmd.arg("-m")
        .arg("loader")
        .arg("launch")
        .arg("--manifest")
        .arg(manifest.to_string_lossy().as_ref())
        .current_dir(loader_dir);
    if let Some(bundle) = bundle_root {
        let repos = bundle.join("repos");
        cmd.arg("--adk-root")
            .arg(&repos)
            .arg("--root")
            .arg(&runtime_root)
            .arg("--cascade-path")
            .arg(repos.join("projects").join("naia-omni-cascade"))
            .arg("--venv")
            .arg(cascade_managed_python(&runtime_root));
    } else {
        cmd.arg("--adk-root").arg(adk_path);
    }
    if std::env::var_os("NAIA_REPOS_ADK").is_none() {
        if let Some(repos_adk) = &inferred_repos_adk {
            cmd.env("NAIA_REPOS_ADK", repos_adk);
        }
    }
    cmd.arg("--profile").arg(&loader_profile);
    // 媛먯???primary GPU VRAM ??紐낆떆 ??loader ??蹂댁닔??85% ?먮룞異붿젙 ????ㅺ컪 ?ъ슜
    // (8GB ?뚯꽦 ?⑤룆 6.9G ?곹빀 蹂댁옣). 誘멸컧吏硫?loader 媛 ?먯껜 異붿젙.
    if let Some(v) = vram_gb {
        cmd.arg("--gpu").arg(format!("{}", v));
    }

    let stderr_stdio = {
        let log_path = log_dir().join("cascade-stderr.log");
        // truncate(append ?꾨떂) ??留?湲곕룞留덈떎 ??濡쒓렇. read_cascade_stderr_tail ??
        // ?댁쟾 ?ㅽ뻾??stale 以??? ??"0 ?쒕퉬??)??媛숈씠 蹂댁뿬二쇱? ?딄쾶.
        std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
            .ok()
            .map(Stdio::from)
            .unwrap_or_else(Stdio::inherit)
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(stderr_stdio);
    #[cfg(windows)]
    platform::hide_console(&mut cmd);
    // On Windows this adds CREATE_SUSPENDED.  The platform claim assigns the
    // supervisor to its private Job Object before resuming its primary thread,
    // closing the launch-time descendant race.
    platform::prepare_cascade_command(&mut cmd);

    log_both(&format!(
        "[Naia] Starting local cascade: {} -m loader launch (cwd={}, profile={}, repos_adk={})",
        python,
        loader_dir,
        loader_profile,
        std::env::var("NAIA_REPOS_ADK")
            .ok()
            .or(inferred_repos_adk)
            .as_deref()
            .unwrap_or("manifest")
    ));
    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to spawn cascade loader: {} (loader_dir={})",
            e, loader_dir
        )
    })?;

    let ownership = match platform::claim_cascade_process(child.id()) {
        Ok(ownership) => ownership,
        Err(error) => {
            platform::kill_cascade(None, child.id());
            let _ = child.wait();
            return Err(error);
        }
    };

    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            platform::kill_cascade(Some(&ownership), child.id());
            let _ = child.wait();
            return Err("Failed to get cascade stdout".to_string());
        }
    };
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<String>();
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut sent = false;
        for line in reader.lines().map_while(Result::ok) {
            if !sent {
                if let Some(rest) = line.strip_prefix("CASCADE_READY ") {
                    let _ = ready_tx.send(rest.trim().to_string());
                    sent = true;
                    continue;
                }
            }
            log_verbose(&format!("[cascade] {}", line));
        }
        log_verbose("[Naia] cascade loader stdout reader ended");
    });

    // CASCADE_READY ?몃뱶?곗씠?????? loader 媛 議곌린 醫낅즺(venv/紐⑤뜽 遺??톚lan 0?쒕퉬?????섎㈃
    // 180s 湲곕떎由ъ? ?딄퀬 **利됱떆** stderr 瑗щ━瑜??쎌뼱 紐낇솗???ㅽ뙣?쒕떎(?섏걶 UX ?뚰뵾).
    // ?뺤긽 湲곕룞(紐⑤뜽 濡쒕뱶 ~77s)? 理쒕? 180s 源뚯? ?湲?
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(180);
    let ready = loop {
        match ready_rx.recv_timeout(std::time::Duration::from_millis(400)) {
            Ok(r) => break r,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                // stdout reader 醫낅즺 = loader ?꾨줈?몄뒪 exit(ready 誘몄닔??.
                platform::kill_cascade(Some(&ownership), child.id());
                let _ = child.wait();
                let tail = read_cascade_stderr_tail();
                return Err(format!(
                    "濡쒖뺄 ?뚯꽦 ?붿쭊???쒖옉?섏? 紐삵뻽?듬땲??loader 醫낅즺).{}",
                    if tail.is_empty() {
                        String::new()
                    } else {
                        format!("\n{}", tail)
                    }
                ));
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(Some(status)) = child.try_wait() {
                    platform::kill_cascade(Some(&ownership), child.id());
                    let _ = child.wait();
                    let tail = read_cascade_stderr_tail();
                    return Err(format!(
                        "濡쒖뺄 ?뚯꽦 ?붿쭊???쒖옉?섏? 紐삵뻽?듬땲??loader 醫낅즺 code={:?}).{}",
                        status.code(),
                        if tail.is_empty() {
                            String::new()
                        } else {
                            format!("\n{}", tail)
                        }
                    ));
                }
                if std::time::Instant::now() >= deadline {
                    platform::kill_cascade(Some(&ownership), child.id());
                    let _ = child.wait();
                    return Err(
                        "cascade readiness handshake timeout (CASCADE_READY 誘몄닔??".to_string(),
                    );
                }
            }
        }
    };

    if !write_pid_file("cascade", child.id()) {
        platform::kill_cascade(Some(&ownership), child.id());
        let _ = child.wait();
        return Err(
            "Cascade ownership record is held by another Shell; refusing an untracked child"
                .to_string(),
        );
    }
    log_both(&format!("[Naia] local cascade ready: {}", ready));
    Ok(CascadeProcess {
        child,
        ownership,
        ready,
    })
}

/// Resolve the public facade URL only from the loader's readiness payload.
/// The individual host voice service ports are private implementation details;
/// a live Shell must be able to reach the single :8910 facade before reporting
/// that the local cascade is running.
fn cascade_facade_url_from_ready(ready: &str) -> Option<String> {
    let payload: serde_json::Value = serde_json::from_str(ready).ok()?;
    let port = payload.get("facade_port")?.as_u64()?;
    if port == 0 || port > u16::MAX as u64 {
        return None;
    }
    Some(format!("http://127.0.0.1:{port}/health"))
}

/// A loader process can still be alive while its facade or a child service has
/// died. Do not turn that supervisor-only state into a false "running" UI
/// state: the desktop-facing public contract is the facade health endpoint.
async fn cascade_facade_is_healthy(ready: &str) -> bool {
    let Some(url) = cascade_facade_url_from_ready(ready) else {
        return false;
    };
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    match client.get(url).send().await {
        Ok(response) if response.status().is_success() => {
            response
                .json::<serde_json::Value>()
                .await
                .ok()
                .and_then(|body| body.get("ok").and_then(serde_json::Value::as_bool))
                == Some(true)
        }
        _ => false,
    }
}

/// R2.2b: 설정에서 "로컬 음성/cascade 시작". manifest(R2.2a 가 write) + 감지 VRAM(total)으로
/// loader supervisor 를 띄운다. 이미 가동 중이면 기존 ready 반환(멱등).
///
/// #703: with no configured card, the runtime now always uses the lowest-index NVIDIA card
/// (the one its engine was built for) instead of the card with the most free memory at that moment.
#[tauri::command]
async fn start_voxcpm2(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    expected_loader_profile: Option<String>,
    // gpu_index: 사람이 설정에서 고른 카드 번호. 없으면 최저 인덱스 NVIDIA
    // 카드를 쓴다(엔진 빌드 카드와 일치). 카드가 한 장뿐인 기계에서는 설정 자체가 보이지 않는다.
    gpu_index: Option<u32>,
) -> Result<String, String> {
    let _start_guard = state.voxcpm2_start.lock().await;
    let inventory = accelerator::list_accelerators_cached().await;
    let adk_path = if debug_e2e_enabled() {
        std::env::var("NAIA_E2E_ADK_PATH")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    } else {
        data_home::read_child_from_dirs_home(DataHomeChild::AdkPath)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    }
    .ok_or_else(|| "adk path not set (naia-settings workspace missing)".to_string())?;
    let manifest_path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join("slots-manifest.json");
    let expected = expected_loader_profile
        .as_deref()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "voxcpm2_profile_expectation_required".to_string())?;
    let effective_gpu = voxcpm2_effective_gpu(&inventory, gpu_index);
    let resolved = select_voxcpm2_profile(&inventory, effective_gpu, Some(expected))
        .ok_or_else(|| "이 기계에서 선택한 released 음성 프로파일을 사용할 수 없습니다".to_string())?;
    let selected_device_id = voice_runtime::selected_device_id(&inventory, effective_gpu)
        .ok_or_else(|| "vram_reservation_device_not_found".to_string())?;
    let profile = read_cascade_loader_profile(&manifest_path, Some(resolved.id()));
    if profile.as_deref() != Some(expected) {
        return Err("voxcpm2_profile_manifest_not_ready".to_string());
    }

    let (prior_ready, prior_status_unknown) = {
        let mut guard = lock_or_recover(&state.voxcpm2, "voxcpm2");
        if let Some(process) = guard.as_mut() {
            match process.child.try_wait() {
                Ok(None) => (Some(process.ready.clone()), false),
                Ok(Some(_)) => {
                    // try_wait returned Some only after the child was reaped.
                    let _ = guard.take();
                    (None, false)
                }
                Err(_) => (None, true),
            }
        } else {
            (None, false)
        }
    };
    if prior_status_unknown {
        return Err("voxcpm2_child_status_unavailable".to_string());
    }
    if let Some(ready) = prior_ready {
        return Ok(ready);
    }
    let bundle_root = match voxcpm2_bundle_root(&app, &inventory) {
        Some(root) => root,
        None => {
            let message = if let Some(root) = voxcpm2_explicit_bundle_root(&app) {
                voxcpm2_explicit_bundle_error(&root)
            } else {
                format!(
                    "Naia Host TensorRT runtime payload is not installed or staged. Install the local voice from Settings, or for a development build: {VOXCPM2_STAGE_HINT}"
                )
            };
            log_both(&format!("[Naia] voxcpm2 start precheck failed: {message}"));
            emit_voxcpm2_progress_failed(&app, &message);
            return Err(message);
        }
    };
    let state_root = voxcpm2_runtime_root();
    if gpu_index.is_some() {
        let _ = voice_cache::record_gpu_choice(&state_root, gpu_index);
    }
    let ctx = match voxcpm2_context_for_bundle(&bundle_root, effective_gpu, &inventory) {
        Ok(c) => c,
        Err(error) => {
            log_both(&format!("[Naia] voxcpm2 context build failed: {error}"));
            emit_voxcpm2_progress_failed(&app, &error);
            return Err(error);
        }
    };

    let install_probe = tokio::task::spawn_blocking({
        let bundle_root = bundle_root.clone();
        let ctx = ctx.clone();
        move || probe_voxcpm2_installation(Some(&bundle_root), Some(&ctx))
    })
    .await
    .map_err(|error| format!("Naia Host installation check task failed: {error}"))?;
    let installation = classify_voxcpm2_installation_for_profile(install_probe, Some(expected));
    if !installation.can_start {
        let message = installation.summary;
        log_both(&format!("[Naia] voxcpm2 start precheck failed: {message}"));
        emit_voxcpm2_progress_failed(&app, &message);
        return Err(message);
    }

    let ctx_for_cleanup = ctx.clone();
    let _ = tokio::task::spawn_blocking(move || {
        try_cleanup_migrated_legacy(&ctx_for_cleanup);
    })
    .await;

    let cache_lock = match voice_cache::RuntimeLock::try_acquire(
        &ctx.lock_path,
        voice_cache::LockMode::Shared,
        if cfg!(debug_assertions) { "dev voice" } else { "voice" },
    )
    .map_err(|busy| voice_cache::lock_busy_message(&busy))
    {
        Ok(lock) => lock,
        Err(err) => {
            log_both(&format!("[Naia] voxcpm2 lock acquisition failed: {err}"));
            emit_voxcpm2_progress_failed(&app, &err);
            return Err(err);
        }
    };

    if let Err(err) = voice_cache::verify_native_hashes(&ctx.slot_dir, &bundle_root.join("artifact"), ctx.os) {
        let message = format!("Native code verification failed: {err}");
        log_both(&format!("[Naia] {message}"));
        emit_voxcpm2_progress_failed(&app, &message);
        return Err(message);
    }
    if voice_cache::path_has_reparse_component(&voxcpm2_bundled_python(&bundle_root), &bundle_root) {
        let message = format!(
            "Refusing to spawn voice runtime because bundled python contains a reparse point/symlink: {}",
            voxcpm2_bundled_python(&bundle_root).display()
        );
        log_both(&format!("[Naia] {message}"));
        emit_voxcpm2_progress_failed(&app, &message);
        return Err(message);
    }

    if let Err(err) = voice_cache::sync_palette_to_state(&ctx.slot_voices(), &ctx.state_voices()) {
        let message = format!("Failed to sync voice palette: {err}");
        log_both(&format!("[Naia] {message}"));
        emit_voxcpm2_progress_failed(&app, &message);
        return Err(message);
    }

    let naia_key = zeroize::Zeroizing::new(
        read_secure_naia_credential(&app)
            .ok_or_else(|| "voxcpm2_naia_member_login_required".to_string())?,
    );

    let reservation_request = voxcpm2_reservation_request(selected_device_id, resolved.id());
    let reservation = vram_reservation::try_reserve(reservation_request)
        .await
        .map_err(|denial| format!("vram_reservation_{}", denial.reason.code()))?;

    // Only clean up an orphaned voice process after this request owns capacity;
    // a denied request must not stop a current workload as a side effect.
    platform::kill_stale_voxcpm2();
    if voice_cache::loopback_port_in_use(8910) {
        let message = VOXCPM2_PORT_IN_USE_MESSAGE.to_string();
        log_both(&format!("[Naia] {message}"));
        emit_voxcpm2_progress_failed(&app, &message);
        return Err(message);
    }

    let bundle_root_for_spawn = bundle_root.clone();
    let ctx_for_spawn = ctx.clone();
    let inventory_for_spawn = inventory.clone();
    let mut process = tokio::task::spawn_blocking(move || {
        spawn_voxcpm2(
            &bundle_root_for_spawn,
            &ctx_for_spawn,
            naia_key.as_str(),
            &resolved,
            effective_gpu,
            &inventory_for_spawn,
            reservation,
        )
    })
    .await
    .map_err(|error| format!("task error: {error}"))?
    .map_err(|error| {
        emit_voxcpm2_progress_failed(&app, &error);
        error
    })?;
    if !process.reservation.mark_running() {
        process.terminate_and_reap();
        return Err("vram_reservation_lease_lost".to_string());
    }
    process.cache_lock = Some(cache_lock);
    let ready = process.ready.clone();
    *lock_or_recover(&state.voxcpm2, "voxcpm2") = Some(process);

    if let Ok(receipt_path) = ctx.receipt_path() {
        if let Some(mut receipt) = voice_cache::read_migration_receipt(&receipt_path) {
            if receipt.verified_install && !receipt.verified_start {
                receipt.verified_start = true;
                if let Err(err) = voice_cache::write_migration_receipt(&receipt_path, &receipt) {
                    log_both(&format!("[Naia] failed to update migration receipt: {err}"));
                }
            }
        }
    }

    Ok(ready)
}

#[tauri::command]
async fn stop_voxcpm2(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if let Some(mut process) = lock_or_recover(&state.voxcpm2, "voxcpm2").take() {
        log_verbose("[Naia] Terminating local Naia Host TensorRT service...");
        process.terminate_and_reap();
    }
    platform::kill_stale_voxcpm2();
    remove_pid_file("voxcpm2");
    Ok(())
}

#[tauri::command]
async fn voxcpm2_status(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let owned_alive = {
        let mut guard = lock_or_recover(&state.voxcpm2, "voxcpm2");
        if let Some(process) = guard.as_mut() {
            match process.child.try_wait() {
                Ok(None) => true,
                Ok(Some(_)) => {
                    // try_wait confirms the child is exited and reaped.
                    let _ = guard.take();
                    false
                }
                Err(_) => return Err("voxcpm2_child_status_unavailable".to_string()),
            }
        } else {
            false
        }
    };
    if !owned_alive {
        return Ok(false);
    }
    tokio::task::spawn_blocking(local_voxcpm2_is_healthy)
        .await
        .map_err(|error| format!("Naia Host health task failed: {error}"))
}

#[tauri::command]
async fn voxcpm2_runtime_status(state: tauri::State<'_, AppState>) -> Result<String, String> {
    if state.voxcpm2_start.try_lock().is_err() {
        return Ok("starting".to_string());
    }
    let running = {
        let mut guard = lock_or_recover(&state.voxcpm2, "voxcpm2");
        if let Some(process) = guard.as_mut() {
            match process.child.try_wait() {
                Ok(None) => true,
                Ok(Some(_)) => {
                    let _ = guard.take();
                    false
                }
                Err(_) => return Err("voxcpm2_child_status_unavailable".to_string()),
            }
        } else {
            false
        }
    };
    Ok(if running { "running" } else { "stopped" }.to_string())
}

pub(crate) fn parse_voxcpm2_loopback_voice_ready(ready: &str) -> Option<(String, String)> {
    let payload: serde_json::Value = serde_json::from_str(ready).ok()?;
    let token = payload
        .get("local_access_token")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())?
        .to_string();
    let port = match payload
        .get("facade_port")
        .filter(|value| !value.is_null())
        .or_else(|| payload.get("port").filter(|value| !value.is_null()))
    {
        Some(value) => {
            let parsed = value.as_u64()?;
            if parsed == 0 || parsed > u16::MAX as u64 {
                return None;
            }
            parsed as u16
        }
        None => 8910,
    };
    Some((format!("http://127.0.0.1:{port}"), token))
}

pub(crate) fn active_voxcpm2_loopback_voice(app: &tauri::AppHandle) -> Option<(String, String)> {
    let state = app.try_state::<AppState>()?;
    let mut guard = lock_or_recover(&state.voxcpm2, "voxcpm2");
    let process = guard.as_mut()?;
    match process.child.try_wait() {
        Ok(None) => parse_voxcpm2_loopback_voice_ready(&process.ready),
        Ok(Some(_)) => {
            let _ = guard.take();
            None
        }
        Err(_) => None,
    }
}

#[tauri::command]
async fn start_cascade(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    expected_loader_profile: Option<String>,
) -> Result<String, String> {
    // Keep this guard until the spawned supervisor is stored below. A second
    // IPC call then returns the same ready payload instead of cleaning the
    // first launch's child services out from underneath it.
    let _start_guard = state.cascade_start.lock().await;
    let inventory = accelerator::list_accelerators_cached().await;
    let adk_path = if debug_e2e_enabled() {
        std::env::var("NAIA_E2E_ADK_PATH")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    } else {
        data_home::read_child_from_dirs_home(DataHomeChild::AdkPath)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }
    .ok_or_else(|| "adk path not set (naia-settings workspace missing)".to_string())?;
    let manifest_path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join("slots-manifest.json");
    // Host voice is a device capability, not a Naia account entitlement.
    // The explicit voice-only manifest/profile is the start authority.
    let configured_gpu = voxcpm2_effective_gpu(&inventory, None);
    let current_profile = select_voxcpm2_profile(&inventory, configured_gpu, None);
    let vram = selected_device_vram_gb(&inventory, configured_gpu);
    let loader_profile = read_cascade_loader_profile(
        &manifest_path,
        current_profile.as_ref().map(|profile| profile.id()),
    );
    let expected_loader_profile = expected_loader_profile
        .as_deref()
        .filter(|profile| !profile.is_empty())
        .ok_or_else(|| "cascade_profile_expectation_required".to_string())?;
    if loader_profile.as_deref() != Some(expected_loader_profile) {
        return Err("cascade_profile_manifest_not_ready".to_string());
    }
    let prior_ready = {
        let mut guard = lock_or_recover(&state.cascade, "cascade");
        if let Some(c) = guard.as_mut() {
            if matches!(c.child.try_wait(), Ok(None)) {
                Some(c.ready.clone())
            } else {
                let _ = guard.take(); // 二쎌뼱?덉쑝硫??뺣━ ???ш린??
                None
            }
        } else {
            None
        }
    };
    if let Some(ready) = prior_ready {
        if cascade_facade_is_healthy(&ready).await {
            return Ok(ready);
        }
        // Naia Host may monopolize the GPU long enough for the
        // facade health request to exceed its short UI probe timeout. A single
        // transient miss must not tear down an in-flight utterance: the loader
        // supervisor already exits and tears down the full tree when any child
        // process actually dies. Keep the live supervisor and let explicit
        // status polling report the temporary unavailable state.
        log_both(
            "[Naia] Local cascade facade probe timed out while its supervisor is alive; preserving the in-flight runtime",
        );
        return Ok(ready);
    }
    // ?꾨쿋?? 踰덈뱾??loader(resource_dir) ?곗꽑 ???몃? adk 泥댄겕?꾩썐 誘몄쓽議?
    let loader_dir = resolve_cascade_loader_dir(&app, &adk_path);
    let bundle_root = cascade_bundle_root(&app);

    // Fail closed before probing, cleanup, or spawning any local service.
    if current_profile.is_none() {
        return Err("이 기계에서 사용할 released 로컬 음성 프로파일이 없습니다".to_string());
    }

    // Keep the legacy local Cascade launch contract independent of the direct
    // Windows Naia Host installation commands.
    let cascade_prerequisites_ready = tokio::task::spawn_blocking({
        let loader_dir = loader_dir.clone();
        let bundle_root = bundle_root.clone();
        move || legacy_cascade_prerequisites_are_ready(&loader_dir, bundle_root.as_deref())
    })
    .await
    .map_err(|e| format!("cascade installation check task failed: {e}"))?;
    if !cascade_prerequisites_ready {
        return Err("Legacy Cascade runtime prerequisites are incomplete.".to_string());
    }

    // FR-SHELL-ISO (#425): the single-GPU cascade runtime is SHARED between
    // the installed app and the isolated dev instance. A healthy façade on
    // :8910 may belong to the other instance — adopt it instead of killing
    // and respawning (which would cut the other instance's speech and race
    // one GPU with two Naia Host loads). Native E2E must NEVER adopt: its spec
    // owns the full cascade lifecycle in an isolated runtime, and adopting a
    // live user engine breaks that isolation (2026-08-13 실측: voice-6g spec
    // 'did not restore' — the run adopted the developer's live cascade).
    if !debug_e2e_enabled() && local_cascade_is_healthy() {
        log_both("[Naia] Adopting healthy shared cascade on :8910 (no respawn)");
        return Ok(ADOPTED_CASCADE_READY.to_string());
    }
    // A prior interrupted loader can leave its :8901/:8902/:8910 children
    // alive even when no supervisor is held in AppState. Clean those exact
    // cascade command lines before a new 4060 profile launch, otherwise the
    // loader reports ready with only a stale TTS process still bound.
    platform::kill_stale_cascade();

    let loader_profile = expected_loader_profile.to_string();
    let proc = tokio::task::spawn_blocking(move || {
        spawn_cascade(
            &loader_dir,
            &adk_path,
            bundle_root.as_deref(),
            vram,
            loader_profile,
        )
    })
    .await
    .map_err(|e| format!("task error: {e}"))??;

    let ready = proc.ready.clone();
    *lock_or_recover(&state.cascade, "cascade") = Some(proc);
    Ok(ready)
}

/// R2.2b: 濡쒖뺄 cascade 以묒?(supervisor kill ??loader 媛 ?먯떇 ?쒕퉬??teardown).
#[tauri::command]
async fn stop_cascade(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if let Some(mut c) = lock_or_recover(&state.cascade, "cascade").take() {
        log_verbose("[Naia] Terminating local cascade...");
        c.terminate();
    }
    remove_pid_file("cascade");
    Ok(())
}

/// R2.2b: 濡쒖뺄 cascade 媛???곹깭(?ㅼ젙 ?좉? ?쒖떆??.
#[tauri::command]
async fn cascade_status(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let ready = {
        let mut guard = lock_or_recover(&state.cascade, "cascade");
        if let Some(c) = guard.as_mut() {
            let ready = matches!(c.child.try_wait(), Ok(None)).then(|| c.ready.clone());
            if ready.is_none() {
                let _ = guard.take();
            }
            ready
        } else {
            None
        }
    };
    Ok(match ready {
        Some(ready) => cascade_facade_is_healthy(&ready).await,
        None => false,
    })
}

/// Report supervisor lifecycle separately from facade health so the UI can
/// distinguish a normal Naia Host cold start from a stopped/unreachable service.
#[tauri::command]
async fn cascade_runtime_status(state: tauri::State<'_, AppState>) -> Result<String, String> {
    if state.cascade_start.try_lock().is_err() {
        return Ok("starting".to_string());
    }
    let running = {
        let mut guard = lock_or_recover(&state.cascade, "cascade");
        if let Some(c) = guard.as_mut() {
            if matches!(c.child.try_wait(), Ok(None)) {
                true
            } else {
                let _ = guard.take();
                false
            }
        } else {
            false
        }
    };
    Ok(if running { "running" } else { "stopped" }.to_string())
}

/// R2.2a: slots-manifest.json write(`{adk}/naia-settings/slots-manifest.json`).
/// naia-os 媛 write, windows-manager loader 媛 read(Phase 2 怨꾩빟). 鍮꾨? 0(鍮뚮뜑媛 strip).
#[tauri::command]
async fn write_slots_manifest(adk_path: String, json: String) -> Result<(), String> {
    let dir = std::path::PathBuf::from(&adk_path).join("naia-settings");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    write_slots_manifest_atomic(&dir.join("slots-manifest.json"), &json)
}

// builtAt records the last material manifest change, not every boot attempt.
fn write_slots_manifest_atomic(path: &std::path::Path, json: &str) -> Result<(), String> {
    let mut next: serde_json::Value = serde_json::from_str(json)
        .map_err(|_| "naia_config_invalid_json".to_string())?;
    let mut existing = std::fs::read_to_string(path).ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    if let (Some(next), Some(previous)) = (next.as_object_mut(), existing.as_mut().and_then(|value| value.as_object_mut())) {
        next.remove("builtAt");
        previous.remove("builtAt");
        if next == previous { return Ok(()); }
    }
    write_naia_config_atomic(path, json)
}

/// Resolve the local voice profile and card list from the shared accelerator inventory.
/// The UI receives the existing profile, card, and selection fields.
#[tauri::command]
async fn voice_host_profile() -> Result<serde_json::Value, String> {
    let inventory = accelerator::list_accelerators_cached().await;
    let gpu_choice = voxcpm2_effective_gpu(&inventory, None);
    let profile = select_voxcpm2_profile(&inventory, gpu_choice, None);
    let gpus = voice_runtime::inventory_gpu_info(&inventory);
    Ok(serde_json::json!({
        "profile": profile.as_ref().map(|profile| profile.id()),
        "gpus": gpus
            .iter()
            .map(|g| serde_json::json!({
                "index": g.index,
                "freeMib": g.free_mib,
                "totalMib": g.total_mib,
            }))
            .collect::<Vec<_>>(),
        // 카드가 한 장뿐이면 고를 것이 없다 — 설정 항목을 보이지 않게 한다.
        "gpuChoiceIsMeaningful": voice_runtime::gpu_choice_is_meaningful(&gpus),
        "defaultGpuIndex": voice_runtime::select_gpu(&gpus, None),
    }))
}

/// NOTE: this reports *capacity only*. Real-time (RTF<1) on a given GPU is a
/// measured gate (windows-manager F1) and is NOT inferred here.
/// The value retains the existing whole-GiB primary-NVIDIA response contract.
#[tauri::command]
async fn detect_gpu_vram() -> Result<serde_json::Value, String> {
    let inventory = accelerator::list_accelerators_cached().await;
    Ok(rounded_primary_nvidia_vram_gb(&inventory)
        .map(serde_json::Value::from)
        .unwrap_or(serde_json::Value::Null))
}

/// Check if Naia Gateway is reachable on localhost
/// Re-enable Korean/CJK IME for the WebView2 child HWND.
/// Called from the frontend when a text input gains focus so the ????toggle
/// works even if the initial startup call was too early.
#[tauri::command]
async fn enable_webview2_ime(_window: tauri::Window) -> Result<(), String> {
    #[cfg(windows)]
    {
        use raw_window_handle::HasWindowHandle;
        if let Ok(handle) = _window.window_handle() {
            if let raw_window_handle::RawWindowHandle::Win32(h) = handle.as_raw() {
                let hwnd_isize = h.hwnd.get() as isize;
                crate::platform::enable_ime_for_window(hwnd_isize);
                log_verbose("[Naia] IME re-enabled for WebView2 (on-demand)");
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn gateway_health(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    // After #201: OpenClaw gateway removed. Report naia-agent process liveness instead.
    let mut guard = state
        .agent
        .lock()
        .map_err(|e| format!("Lock error: {}", e))?;
    if let Some(ref mut process) = *guard {
        match process.child.try_wait() {
            Ok(None) => Ok(true),     // still running
            Ok(Some(_)) => Ok(false), // exited
            Err(_) => Ok(false),
        }
    } else {
        Ok(false)
    }
}

/// Returns the path to the Naia log file (~/.naia/logs/naia.log).
#[tauri::command]
fn get_gateway_log_path() -> String {
    log_dir().join("naia.log").to_string_lossy().into_owned()
}

/// Returns the log directory path (~/.naia/logs/).
#[tauri::command]
fn get_log_dir() -> String {
    log_dir().to_string_lossy().into_owned()
}

/// Open a log file in an editor: Notepad on Windows, xdg-open/open on Linux/macOS.
#[tauri::command]
fn open_log_in_editor(path: String) -> Result<(), String> {
    #[cfg(windows)]
    let result = std::process::Command::new("notepad.exe").arg(&path).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&path).spawn();
    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("xdg-open").arg(&path).spawn();
    result
        .map(|_| ())
        .map_err(|e| format!("Failed to open log file: {}", e))
}

/// Generate a random state token for OAuth deep link CSRF protection.
/// Frontend calls this before opening the OAuth URL and passes state as query param.
#[tauri::command]
async fn generate_oauth_state(state: tauri::State<'_, AppState>) -> Result<String, String> {
    use std::fmt::Write;
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| format!("RNG error: {}", e))?;
    let mut hex = String::with_capacity(64);
    for b in &bytes {
        write!(hex, "{:02x}", b).unwrap();
    }
    *lock_or_recover(
        &state.oauth_state,
        "state.oauth_state(generate_oauth_state)",
    ) = Some(hex.clone());
    Ok(hex)
}

#[tauri::command]
async fn reset_window_state(app: AppHandle) -> Result<(), String> {
    let canonical = window_state_path(&app);
    let legacy = legacy_window_state_path(&app);
    let mut removed = false;
    for path in [canonical.as_deref(), legacy.as_deref()].into_iter().flatten() {
        if std::fs::remove_file(path).is_ok() {
            removed = true;
        }
    }
    if removed {
        log_verbose("[Naia] Window state reset");
    }
    Ok(())
}

const DISCORD_TOKEN_KEY: &str = "NAIA_DISCORD_BOT_TOKEN";

pub(crate) fn current_adk_path() -> Result<String, String> {
    if debug_e2e_enabled() {
        if let Ok(path) = std::env::var("NAIA_E2E_ADK_PATH") {
            let path = path.trim().to_string();
            if !path.is_empty() {
                return Ok(path);
            }
        }
    }
    let path = data_home::read_child_from_dirs_home(DataHomeChild::AdkPath)
        .ok_or_else(|| "adk_path_unavailable".to_string())?;
    let path = path.trim();
    if path.is_empty() {
        Err("adk_path_unavailable".to_string())
    } else {
        Ok(path.to_string())
    }
}

const SECURE_STORE_DIR: &str = "data-private";
const SECURE_STORE_FILE: &str = "secure-keys.dat";
const SECURE_STORE_TEMP_DIR: &str = ".secure-keys-tmp";
const SECURE_STORE_KEYS: &[&str] = &[
    "apiKey",
                "naiaKey",
    "gatewayToken",
        "subLlmApiKey",
    "memoryLlmApiKey",
    "memoryEmbeddingApiKey",
    "qdrantApiKey",
    "broadcastStreamKey",
];
static SECURE_STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn secure_store_lock() -> &'static Mutex<()> {
    SECURE_STORE_LOCK.get_or_init(|| Mutex::new(()))
}

fn secure_store_key_allowed(name: &str) -> bool {
    (SECURE_STORE_KEYS.contains(&name) || name == "labKey")
        || (name.len() <= 512
            && name
                .strip_prefix("app:")
                .is_some_and(|suffix| {
                    !suffix.is_empty()
                        && !suffix.chars().any(|character| {
                            character.is_control() || character == '/' || character == '\\'
                        })
                }))
}

fn secure_store_path_for_adk(adk_path: &str) -> Result<std::path::PathBuf, String> {
    let adk_path = adk_path.trim();
    if adk_path.is_empty() {
        return Err("adk_path_unavailable".to_string());
    }
    let root = std::path::Path::new(adk_path);
    if !root.is_absolute() {
        return Err("adk_path_must_be_absolute".to_string());
    }
    Ok(root.join(SECURE_STORE_DIR).join(SECURE_STORE_FILE))
}

fn current_secure_store_path() -> Result<std::path::PathBuf, String> {
    secure_store_path_for_adk(&current_adk_path()?)
}

fn secure_store_expected_path_matches(
    expected_store_path: Option<&str>,
    current_path: &std::path::Path,
) -> Result<(), String> {
    if let Some(expected_store_path) = expected_store_path {
        if std::path::Path::new(expected_store_path.trim()) != current_path {
            return Err("secure_store_adk_changed".to_string());
        }
    }
    Ok(())
}

fn secure_store_operation_path(
    expected_store_path: Option<&str>,
) -> Result<(std::sync::MutexGuard<'static, ()>, std::path::PathBuf), String> {
    // Capture and validate the path before waiting on the shared operation lock. The
    // caller's expectedStorePath prevents a JS read-modify-write sequence that began
    // on ADK A from being silently redirected to ADK B while it was awaiting another
    // command. Re-check after locking as the selected ADK can change while waiting.
    let path = current_secure_store_path()?;
    secure_store_expected_path_matches(expected_store_path, &path)?;
    let guard = secure_store_lock()
        .lock()
        .map_err(|_| "secure_store_busy".to_string())?;
    if current_secure_store_path()? != path {
        return Err("secure_store_adk_changed".to_string());
    }
    Ok((guard, path))
}

fn read_secure_store_map(
    path: &std::path::Path,
) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Default::default()),
        Err(_) => return Err("secure_store_read_failed".to_string()),
    };
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "secure_store_invalid_json".to_string())?;
    value
        .as_object()
        .cloned()
        .ok_or_else(|| "secure_store_invalid_object".to_string())
}

fn secure_store_get_at_path(
    path: &std::path::Path,
    name: &str,
) -> Result<Option<String>, String> {
    let map = read_secure_store_map(path)?;
    let Some(value) = map.get(name) else {
        return Ok(None);
    };
    value
        .as_str()
        .map(str::to_string)
        .map(Some)
        .ok_or_else(|| "secure_store_value_invalid".to_string())
}

fn secure_store_set_at_path(
    path: &std::path::Path,
    name: &str,
    value: &str,
) -> Result<(), String> {
    let mut map = read_secure_store_map(path)?;
    map.insert(
        name.to_string(),
        serde_json::Value::String(value.to_string()),
    );
    let bytes = serde_json::to_vec(&serde_json::Value::Object(map))
        .map_err(|_| "secure_store_encode_failed".to_string())?;
    write_secure_store_atomic(path, &bytes)
}

fn secure_store_delete_at_path(path: &std::path::Path, name: &str) -> Result<(), String> {
    let mut map = read_secure_store_map(path)?;
    if map.remove(name).is_none() {
        return Ok(());
    }
    let bytes = serde_json::to_vec(&serde_json::Value::Object(map))
        .map_err(|_| "secure_store_encode_failed".to_string())?;
    write_secure_store_atomic(path, &bytes)
}

fn secure_store_get_current_with_expected(
    name: &str,
    expected_store_path: Option<&str>,
) -> Result<Option<String>, String> {
    if !secure_store_key_allowed(name) {
        return Err("secure_store_key_not_allowed".to_string());
    }
    let (_guard, path) = secure_store_operation_path(expected_store_path)?;
    secure_store_get_at_path(&path, name)
}

fn secure_store_get_current(name: &str) -> Result<Option<String>, String> {
    secure_store_get_current_with_expected(name, None)
}

fn secure_store_set_current_with_expected(
    name: &str,
    value: &str,
    expected_store_path: Option<&str>,
) -> Result<(), String> {
    if !secure_store_key_allowed(name) {
        return Err("secure_store_key_not_allowed".to_string());
    }
    let (_guard, path) = secure_store_operation_path(expected_store_path)?;
    secure_store_set_at_path(&path, name, value)
}

fn secure_store_set_current(name: &str, value: &str) -> Result<(), String> {
    secure_store_set_current_with_expected(name, value, None)
}

fn secure_store_delete_current_with_expected(
    name: &str,
    expected_store_path: Option<&str>,
) -> Result<(), String> {
    if !secure_store_key_allowed(name) {
        return Err("secure_store_key_not_allowed".to_string());
    }
    let (_guard, path) = secure_store_operation_path(expected_store_path)?;
    secure_store_delete_at_path(&path, name)
}

fn secure_store_delete_current(name: &str) -> Result<(), String> {
    secure_store_delete_current_with_expected(name, None)
}

/// Read one secret from the selected ADK's private store.
#[tauri::command]
fn secure_store_get(
    name: String,
    expected_store_path: Option<String>,
) -> Result<Option<String>, String> {
    secure_store_get_current_with_expected(&name, expected_store_path.as_deref())
}

/// Write one secret to the selected ADK's private store atomically.
#[tauri::command]
fn secure_store_set(
    name: String,
    value: String,
    expected_store_path: Option<String>,
) -> Result<(), String> {
    secure_store_set_current_with_expected(&name, &value, expected_store_path.as_deref())
}

/// Remove one secret from the selected ADK's private store.
#[tauri::command]
fn secure_store_delete(
    name: String,
    expected_store_path: Option<String>,
) -> Result<(), String> {
    secure_store_delete_current_with_expected(&name, expected_store_path.as_deref())
}

fn trim_secret_newline(value: &mut zeroize::Zeroizing<Vec<u8>>) {
    while matches!(value.last(), Some(b'\n' | b'\r')) {
        value.pop();
    }
}

#[cfg(any(not(target_os = "windows"), test))]
#[derive(Clone, Copy)]
enum AgentSecretLookupPlatform {
    #[cfg(any(target_os = "macos", test))]
    MacOs,
    #[cfg(any(not(any(target_os = "windows", target_os = "macos")), test))]
    Linux,
}

#[cfg(any(not(target_os = "windows"), test))]
fn classify_agent_secret_lookup(
    platform: AgentSecretLookupPlatform,
    success: bool,
    _exit_code: Option<i32>,
    _stderr: &[u8],
) -> Result<(), String> {
    if success {
        return Ok(());
    }
    let absent = match platform {
        #[cfg(any(target_os = "macos", test))]
        AgentSecretLookupPlatform::MacOs => _exit_code == Some(44),
        #[cfg(any(not(any(target_os = "windows", target_os = "macos")), test))]
        AgentSecretLookupPlatform::Linux => _exit_code == Some(1) && _stderr.is_empty(),
    };
    if absent {
        Err("token_not_found".to_string())
    } else {
        Err("keychain_unavailable".to_string())
    }
}

#[cfg(any(target_os = "windows", test))]
fn classify_agent_secret_file_presence(presence: std::io::Result<bool>) -> Result<bool, String> {
    presence.map_err(|_| "keychain_unavailable".to_string())
}

fn read_agent_secret(adk_path: &str, env_key: &str) -> Result<zeroize::Zeroizing<Vec<u8>>, String> {
    #[cfg(not(target_os = "windows"))]
    let _ = adk_path;
    #[cfg(target_os = "windows")]
    {
        let file = std::path::PathBuf::from(adk_path)
            .join("naia-settings")
            .join(".keys")
            .join(format!("{env_key}.dpapi"));
        if !classify_agent_secret_file_presence(file.try_exists())? {
            return Err("token_not_found".to_string());
        }
        let path = file
            .to_string_lossy()
            .replace('\'', "''")
            .replace('\\', "\\\\");
        let script = format!(
            "Add-Type -AssemblyName System.Security; $e=[IO.File]::ReadAllBytes('{path}'); \
             $b=[Security.Cryptography.ProtectedData]::Unprotect($e,$null,\
             [Security.Cryptography.DataProtectionScope]::CurrentUser); \
             [Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))"
        );
        let mut command = std::process::Command::new("powershell");
        command.args(["-NonInteractive", "-Command", &script]);
        platform::hide_console(&mut command);
        let output = command
            .output()
            .map_err(|_| "keychain_unavailable".to_string())?;
        if !output.status.success() {
            return Err("keychain_unavailable".to_string());
        }
        std::str::from_utf8(&output.stdout).map_err(|_| "keychain_value_invalid".to_string())?;
        return Ok(zeroize::Zeroizing::new(output.stdout));
    }
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("security")
            .args([
                "find-generic-password",
                "-a",
                env_key,
                "-s",
                "naia-agent",
                "-w",
            ])
            .output()
            .map_err(|_| "keychain_unavailable".to_string())?;
        classify_agent_secret_lookup(
            AgentSecretLookupPlatform::MacOs,
            output.status.success(),
            output.status.code(),
            &output.stderr,
        )?;
        let mut value = zeroize::Zeroizing::new(output.stdout);
        trim_secret_newline(&mut value);
        return Ok(value);
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let output = std::process::Command::new("secret-tool")
            .args(["lookup", "service", "naia-agent", "account", env_key])
            .output()
            .map_err(|_| "keychain_unavailable".to_string())?;
        classify_agent_secret_lookup(
            AgentSecretLookupPlatform::Linux,
            output.status.success(),
            output.status.code(),
            &output.stderr,
        )?;
        let mut value = zeroize::Zeroizing::new(output.stdout);
        trim_secret_newline(&mut value);
        Ok(value)
    }
}

/// Parse only the Discord bot-token field from an E2E-only dotenv fixture.
/// This intentionally does not implement a general dotenv loader: the fixture is
/// a narrowly-scoped bridge for live acceptance runs and never becomes runtime
/// configuration for a released Shell.
fn parse_e2e_discord_bot_token(
    contents: &[u8],
) -> Result<Option<zeroize::Zeroizing<Vec<u8>>>, String> {
    let contents =
        std::str::from_utf8(contents).map_err(|_| "e2e_discord_token_file_invalid".to_string())?;
    for raw_line in contents.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((key, raw_value)) = line.split_once('=') else {
            continue;
        };
        if key.trim() != "DISCORD_BOT_TOKEN" {
            continue;
        }
        let value = raw_value.trim();
        let value = if value.len() >= 2
            && ((value.starts_with('\"') && value.ends_with('\"'))
                || (value.starts_with('\'') && value.ends_with('\'')))
        {
            &value[1..value.len() - 1]
        } else {
            value
        };
        return Ok(Some(zeroize::Zeroizing::new(value.as_bytes().to_vec())));
    }
    Ok(None)
}

/// A live Discord credential may be supplied to the *owned* native E2E runtime
/// as a file path. It is deliberately unavailable in production and is never
/// copied into WebView storage, a config file, or the DPAPI key store.
fn read_e2e_discord_bot_token() -> Result<Option<zeroize::Zeroizing<Vec<u8>>>, String> {
    if !debug_e2e_enabled() {
        return Ok(None);
    }
    let Some(path) = std::env::var_os("NAIA_E2E_DISCORD_TOKEN_FILE") else {
        return Ok(None);
    };
    let metadata =
        std::fs::metadata(&path).map_err(|_| "e2e_discord_token_file_unavailable".to_string())?;
    if !metadata.is_file() || metadata.len() > 8 * 1024 {
        return Err("e2e_discord_token_file_invalid".to_string());
    }
    let contents =
        std::fs::read(path).map_err(|_| "e2e_discord_token_file_unavailable".to_string())?;
    parse_e2e_discord_bot_token(&contents)
}

fn read_discord_bot_token() -> Result<zeroize::Zeroizing<Vec<u8>>, String> {
    if let Some(token) = read_e2e_discord_bot_token()? {
        return Ok(token);
    }
    read_agent_secret(&current_adk_path()?, DISCORD_TOKEN_KEY)
}

fn validate_discord_token(token: &[u8]) -> Result<(), String> {
    if token.is_empty()
        || token.len() > 512
        || !token.iter().all(|byte| (b'!'..=b'~').contains(byte))
    {
        Err("token_invalid".to_string())
    } else {
        Ok(())
    }
}

#[tauri::command]
async fn discord_bot_token_available() -> Result<bool, String> {
    match read_discord_bot_token() {
        Ok(token) => {
            validate_discord_token(&token)?;
            Ok(true)
        }
        Err(error) if error == "token_not_found" => Ok(false),
        Err(error) => Err(error),
    }
}

#[derive(serde::Deserialize)]
struct DiscordRuntimeStatusFile {
    generation: String,
    state: String,
    code: Option<String>,
}

#[derive(serde::Deserialize)]
struct DiscordRuntimeAuthorityFile {
    generation: String,
}

fn discord_runtime_matches_generation(
    expected: &str,
    status: Option<&DiscordRuntimeStatusFile>,
    authority: Option<&DiscordRuntimeAuthorityFile>,
) -> bool {
    status.is_some_and(|value| value.generation == expected && value.state == "ready")
        && authority.is_some_and(|value| value.generation == expected)
}

fn discord_runtime_status_for_generation<'a>(
    expected: Option<&str>,
    status: Option<&'a DiscordRuntimeStatusFile>,
) -> Option<&'a DiscordRuntimeStatusFile> {
    status.filter(|status| expected.is_some_and(|value| status.generation == value))
}

fn discord_runtime_token_prerequisite(
    expected_generation: Option<u64>,
    token_readable: bool,
) -> Result<Option<u64>, String> {
    match (expected_generation, token_readable) {
        (Some(generation), true) => Ok(Some(generation)),
        (Some(_), false) => Err("discord_token_unavailable".to_string()),
        (None, _) => Ok(None),
    }
}

fn discord_runtime_is_authoritative(
    token_configured: bool,
    expected: Option<&str>,
    status: Option<&DiscordRuntimeStatusFile>,
    authority: Option<&DiscordRuntimeAuthorityFile>,
) -> bool {
    token_configured
        && expected
            .is_some_and(|value| discord_runtime_matches_generation(value, status, authority))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordConnectionStatus {
    token_configured: bool,
    generation: Option<u64>,
    state: String,
    code: Option<String>,
    authoritative: bool,
}

#[tauri::command]
async fn discord_connection_status() -> Result<DiscordConnectionStatus, String> {
    let token_configured = discord_bot_token_available().await?;
    let settings = std::path::PathBuf::from(current_adk_path()?).join("naia-settings");
    let manifest = read_discord_binding_manifest(&settings.join("discord-bindings.json"))?;
    let generation = manifest.as_ref().map(|value| value.generation);
    let runtime = settings.join("discord-runtime");
    let status =
        read_bounded_json::<DiscordRuntimeStatusFile>(&runtime.join("status.json"), 16 * 1024)?;
    let authority = read_bounded_json::<DiscordRuntimeAuthorityFile>(
        &runtime.join("authority.json"),
        16 * 1024,
    )?;
    let expected = generation.map(|value| value.to_string());
    let current_status =
        discord_runtime_status_for_generation(expected.as_deref(), status.as_ref());
    let authoritative = discord_runtime_is_authoritative(
        token_configured,
        expected.as_deref(),
        status.as_ref(),
        authority.as_ref(),
    );
    let state = if !token_configured {
        "disconnected".to_string()
    } else if authoritative {
        "ready".to_string()
    } else {
        current_status
            .map(|status| status.state.clone())
            .unwrap_or_else(|| "configured".to_string())
    };
    Ok(DiscordConnectionStatus {
        token_configured,
        generation,
        state,
        code: token_configured
            .then(|| current_status.and_then(|value| value.code.clone()))
            .flatten(),
        authoritative,
    })
}

fn capture_discord_token_native() -> Result<zeroize::Zeroizing<String>, String> {
    // Native WebDriver cannot dismiss a Windows password window. The owned E2E
    // runtime requests the same cancellation result before any OS prompt is
    // opened; production builds never honour this environment variable.
    if debug_e2e_enabled()
        && matches!(
            std::env::var("NAIA_E2E_DISCORD_CAPTURE").ok().as_deref(),
            Some("cancel")
        )
    {
        return Err("capture_cancelled".to_string());
    }
    #[cfg(target_os = "linux")]
    let candidates: &[(&str, &[&str])] = &[
        ("kdialog", &["--password", "Discord bot token"]),
        ("zenity", &["--password", "--title=Discord bot token"]),
    ];
    #[cfg(target_os = "linux")]
    {
        for (program, args) in candidates {
            if let Ok(output) = std::process::Command::new(program).args(*args).output() {
                if output.status.success() {
                    let mut bytes = zeroize::Zeroizing::new(output.stdout);
                    trim_secret_newline(&mut bytes);
                    validate_discord_token(&bytes)?;
                    let value = String::from_utf8(std::mem::take(&mut *bytes))
                        .map_err(|_| "token_invalid".to_string())?;
                    return Ok(zeroize::Zeroizing::new(value));
                }
                return Err("capture_cancelled".to_string());
            }
        }
        return Err("native_prompt_unavailable".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("osascript")
            .args([
                "-e",
                "display dialog \"Discord bot token\" default answer \"\" with hidden answer buttons {\"Cancel\", \"Save\"} default button \"Save\"",
                "-e",
                "text returned of result",
            ])
            .output()
            .map_err(|_| "native_prompt_unavailable".to_string())?;
        if !output.status.success() {
            return Err("capture_cancelled".to_string());
        }
        let mut bytes = zeroize::Zeroizing::new(output.stdout);
        trim_secret_newline(&mut bytes);
        validate_discord_token(&bytes)?;
        return String::from_utf8(std::mem::take(&mut *bytes))
            .map(zeroize::Zeroizing::new)
            .map_err(|_| "token_invalid".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let script = "Add-Type -AssemblyName PresentationFramework; \
          $w=New-Object Windows.Window; $w.Title='Discord bot token'; \
          $w.Width=520; $w.Height=170; $w.WindowStartupLocation='CenterScreen'; \
          $g=New-Object Windows.Controls.Grid; $g.Margin='16'; \
          $g.RowDefinitions.Add((New-Object Windows.Controls.RowDefinition)); \
          $g.RowDefinitions.Add((New-Object Windows.Controls.RowDefinition)); \
          $p=New-Object Windows.Controls.PasswordBox; $p.Margin='0,0,0,12'; \
          [Windows.Controls.Grid]::SetRow($p,0); $g.Children.Add($p) | Out-Null; \
          $b=New-Object Windows.Controls.Button; $b.Content='Save'; $b.Width=90; \
          $b.HorizontalAlignment='Right'; [Windows.Controls.Grid]::SetRow($b,1); \
          $b.Add_Click({$w.DialogResult=$true; $w.Close()}); $g.Children.Add($b) | Out-Null; \
          $w.Content=$g; $ok=$w.ShowDialog(); \
          if($ok -ne $true){exit 2}; [Console]::Out.Write($p.Password)";
        let mut command = std::process::Command::new("powershell");
        command.args(["-NoProfile", "-Command", script]);
        platform::hide_console(&mut command);
        let output = command
            .output()
            .map_err(|_| "native_prompt_unavailable".to_string())?;
        if !output.status.success() {
            return Err("capture_cancelled".to_string());
        }
        validate_discord_token(&output.stdout)?;
        return String::from_utf8(output.stdout)
            .map(zeroize::Zeroizing::new)
            .map_err(|_| "token_invalid".to_string());
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordCredentialStatus {
    configured: bool,
    code: &'static str,
}

#[derive(Debug)]
enum DiscordRollbackFailure {
    Restore,
    Recovery,
}

fn discord_token_preimage() -> Result<Option<zeroize::Zeroizing<String>>, String> {
    match read_discord_bot_token() {
        Ok(value) => String::from_utf8(value.to_vec())
            .map(zeroize::Zeroizing::new)
            .map(Some)
            .map_err(|_| "discord_credential_snapshot_failed".to_string()),
        Err(error) if error == "token_not_found" => Ok(None),
        Err(_) => Err("discord_credential_snapshot_failed".to_string()),
    }
}

async fn rollback_discord_credential<W, WF, D, DF, R>(
    previous: Option<zeroize::Zeroizing<String>>,
    restore_previous: W,
    remove_current: D,
    recover_runtime: R,
) -> Result<(), DiscordRollbackFailure>
where
    W: FnOnce(String) -> WF,
    WF: std::future::Future<Output = Result<(), String>>,
    D: FnOnce() -> DF,
    DF: std::future::Future<Output = Result<(), String>>,
    R: FnOnce() -> Result<(), String>,
{
    match previous {
        Some(previous) => restore_previous(previous.to_string())
            .await
            .map_err(|_| DiscordRollbackFailure::Restore)?,
        None => remove_current()
            .await
            .map_err(|_| DiscordRollbackFailure::Restore)?,
    }
    recover_runtime().map_err(|_| DiscordRollbackFailure::Recovery)
}

fn quarantine_discord_runtime(state: &AppState) -> Result<(), String> {
    with_discord_lifecycle(&state.discord_lifecycle, || {
        quarantine_discord_runtime_locked(state)
    })
}

fn quarantine_discord_runtime_locked(state: &AppState) -> Result<(), String> {
    state
        .discord_quarantined
        .store(true, std::sync::atomic::Ordering::Release);
    let marker_result =
        discord_runtime_dir().and_then(|runtime| write_discord_quarantine_marker(&runtime));
    let initial_revoke_result = revoke_discord_runtime_authority();
    let mut process = {
        let mut guard = lock_or_recover(&state.agent, "state.agent(quarantine_discord_runtime)");
        guard.take()
    };
    let process_result = if let Some(process) = process.as_mut() {
        graceful_shutdown_and_reap_agent(process).and_then(|_| {
            let outcome = process.finish_owned_cleanup(true);
            require_owned_cleanup_complete(&outcome, true, "discord_agent_owned_cleanup_incomplete")
        })
    } else {
        Ok(())
    };
    if process_result.is_err() {
        let mut guard = lock_or_recover(&state.agent, "state.agent(quarantine_discord_runtime)");
        *guard = process;
    }
    let final_revoke_result = revoke_discord_runtime_authority();
    marker_result
        .and(initial_revoke_result)
        .and(process_result)
        .and(final_revoke_result)
}

fn discord_credential_rollback_error(
    failure: DiscordRollbackFailure,
    quarantine_result: Result<(), String>,
) -> String {
    if quarantine_result.is_err() {
        return "discord_credential_restart_failed_rollback_uncertain".to_string();
    }
    match failure {
        DiscordRollbackFailure::Restore => {
            "discord_credential_restart_failed_rollback_failed".to_string()
        }
        DiscordRollbackFailure::Recovery => {
            "discord_credential_restart_failed_recovery_failed".to_string()
        }
    }
}

#[tauri::command]
async fn discord_capture_bot_token(
    state: tauri::State<'_, AppState>,
    app_handle: AppHandle,
    audit_state: tauri::State<'_, AuditState>,
) -> Result<DiscordCredentialStatus, String> {
    let _operation = state.discord_config_operation.lock().await;
    let adk_path = current_adk_path()?;
    let previous = discord_token_preimage()?;
    let expected_generation =
        read_discord_binding_manifest(&discord_settings_dir()?.join("discord-bindings.json"))?
            .map(|manifest| manifest.generation);
    let token = capture_discord_token_native()?;
    let mutation = write_agent_key(
        adk_path.clone(),
        DISCORD_TOKEN_KEY.to_string(),
        token.to_string(),
    )
    .await;
    let activation = mutation.and_then(|()| {
        restart_agent_for_discord_config(
            &state,
            &app_handle,
            &audit_state.db,
            expected_generation,
            DiscordAuthorityRevokeMode::BeforeShutdown,
        )
    });
    if let Err(error) = activation {
        let restore_path = adk_path.clone();
        let remove_path = adk_path.clone();
        let rollback = rollback_discord_credential(
            previous,
            move |previous| write_agent_key(restore_path, DISCORD_TOKEN_KEY.to_string(), previous),
            move || async move { remove_agent_key(&remove_path, DISCORD_TOKEN_KEY).await },
            || {
                let expected_generation = read_discord_binding_manifest(
                    &discord_settings_dir()?.join("discord-bindings.json"),
                )?
                .map(|manifest| manifest.generation);
                restart_agent_for_discord_config(
                    &state,
                    &app_handle,
                    &audit_state.db,
                    expected_generation,
                    DiscordAuthorityRevokeMode::BeforeShutdown,
                )
            },
        )
        .await;
        if let Err(failure) = rollback {
            return Err(discord_credential_rollback_error(
                failure,
                quarantine_discord_runtime(&state),
            ));
        }
        return Err(error);
    }
    Ok(DiscordCredentialStatus {
        configured: true,
        code: "stored",
    })
}

#[tauri::command]
async fn discord_remove_bot_token(
    state: tauri::State<'_, AppState>,
    app_handle: AppHandle,
    audit_state: tauri::State<'_, AuditState>,
) -> Result<(), String> {
    let _operation = state.discord_config_operation.lock().await;
    let adk_path = current_adk_path()?;
    let previous = discord_token_preimage()?.ok_or_else(|| "token_not_found".to_string())?;
    let expected_generation =
        read_discord_binding_manifest(&discord_settings_dir()?.join("discord-bindings.json"))?
            .map(|manifest| manifest.generation);
    let activation = remove_agent_key(&adk_path, DISCORD_TOKEN_KEY)
        .await
        .and_then(|()| {
            restart_agent_for_discord_config(
                &state,
                &app_handle,
                &audit_state.db,
                None,
                DiscordAuthorityRevokeMode::BeforeShutdown,
            )
        });
    if let Err(error) = activation {
        let restore_path = adk_path.clone();
        let remove_path = adk_path.clone();
        let rollback = rollback_discord_credential(
            Some(previous),
            move |previous| write_agent_key(restore_path, DISCORD_TOKEN_KEY.to_string(), previous),
            move || async move { remove_agent_key(&remove_path, DISCORD_TOKEN_KEY).await },
            || {
                restart_agent_for_discord_config(
                    &state,
                    &app_handle,
                    &audit_state.db,
                    expected_generation,
                    DiscordAuthorityRevokeMode::BeforeShutdown,
                )
            },
        )
        .await;
        if let Err(failure) = rollback {
            return Err(discord_credential_rollback_error(
                failure,
                quarantine_discord_runtime(&state),
            ));
        }
        return Err(error);
    }
    Ok(())
}

const DISCORD_VIEW_CHANNEL: u64 = 1 << 10;
const DISCORD_SEND_MESSAGES: u64 = 1 << 11;
const DISCORD_READ_MESSAGE_HISTORY: u64 = 1 << 16;
const DISCORD_ADMINISTRATOR: u64 = 1 << 3;
const DISCORD_REQUIRED_PERMISSIONS: u64 =
    DISCORD_VIEW_CHANNEL | DISCORD_SEND_MESSAGES | DISCORD_READ_MESSAGE_HISTORY;

#[derive(serde::Deserialize)]
struct DiscordApiUser {
    id: String,
    username: String,
}

#[derive(serde::Deserialize)]
struct DiscordApiApplication {
    #[serde(default)]
    flags: u64,
}

#[derive(serde::Deserialize)]
struct DiscordApiGuild {
    id: String,
    name: String,
    permissions: String,
}

#[derive(serde::Deserialize)]
struct DiscordApiMember {
    roles: Vec<String>,
}

#[derive(serde::Deserialize)]
struct DiscordApiMessageAuthor {
    id: String,
}

#[derive(serde::Deserialize)]
struct DiscordApiMessage {
    id: String,
    content: String,
    author: DiscordApiMessageAuthor,
}

#[derive(serde::Deserialize)]
struct DiscordApiOverwrite {
    id: String,
    #[serde(rename = "type")]
    kind: u8,
    allow: String,
    deny: String,
}

#[derive(serde::Deserialize)]
struct DiscordApiChannel {
    id: String,
    name: String,
    #[serde(rename = "type")]
    kind: u8,
    position: Option<i64>,
    permission_overwrites: Option<Vec<DiscordApiOverwrite>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordPermissionSummary {
    view_channel: bool,
    send_messages: bool,
    read_message_history: bool,
    usable: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordDiscoveredChannel {
    id: String,
    name: String,
    kind: u8,
    position: i64,
    permissions: DiscordPermissionSummary,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordDiscoveredGuild {
    id: String,
    name: String,
    channels: Vec<DiscordDiscoveredChannel>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordDiscovery {
    bot_id: String,
    bot_username: String,
    message_content_intent: bool,
    intent_code: &'static str,
    guilds: Vec<DiscordDiscoveredGuild>,
    degraded_guild_ids: Vec<String>,
    discovery_truncated: bool,
}

const DISCORD_GATEWAY_MESSAGE_CONTENT: u64 = 1 << 18;
const DISCORD_GATEWAY_MESSAGE_CONTENT_LIMITED: u64 = 1 << 19;
const DISCORD_GUILD_DISCOVERY_PAGE_SIZE: usize = 100;
const DISCORD_GUILD_DISCOVERY_LIMIT: usize = 200;

fn parse_discord_permissions(value: &str) -> u64 {
    value.parse::<u64>().unwrap_or(0)
}

fn apply_discord_overwrites(
    guild_id: &str,
    bot_id: &str,
    role_ids: &[String],
    base: u64,
    overwrites: &[DiscordApiOverwrite],
) -> u64 {
    if base & DISCORD_ADMINISTRATOR != 0 {
        return u64::MAX;
    }
    let mut result = base;
    if let Some(everyone) = overwrites
        .iter()
        .find(|entry| entry.kind == 0 && entry.id == guild_id)
    {
        result &= !parse_discord_permissions(&everyone.deny);
        result |= parse_discord_permissions(&everyone.allow);
    }
    let mut role_allow = 0;
    let mut role_deny = 0;
    for overwrite in overwrites
        .iter()
        .filter(|entry| entry.kind == 0 && role_ids.contains(&entry.id))
    {
        role_allow |= parse_discord_permissions(&overwrite.allow);
        role_deny |= parse_discord_permissions(&overwrite.deny);
    }
    result &= !role_deny;
    result |= role_allow;
    if let Some(member) = overwrites
        .iter()
        .find(|entry| entry.kind == 1 && entry.id == bot_id)
    {
        result &= !parse_discord_permissions(&member.deny);
        result |= parse_discord_permissions(&member.allow);
    }
    result
}

fn discord_permission_summary(value: u64) -> DiscordPermissionSummary {
    let view_channel = value & DISCORD_VIEW_CHANNEL != 0;
    let send_messages = value & DISCORD_SEND_MESSAGES != 0;
    let read_message_history = value & DISCORD_READ_MESSAGE_HISTORY != 0;
    DiscordPermissionSummary {
        view_channel,
        send_messages,
        read_message_history,
        usable: value & DISCORD_REQUIRED_PERMISSIONS == DISCORD_REQUIRED_PERMISSIONS,
    }
}

fn discord_bot_member_endpoint(guild_id: &str, bot_id: &str) -> String {
    format!("/guilds/{guild_id}/members/{bot_id}")
}

fn discord_guilds_endpoint(after: Option<&str>) -> String {
    match after {
        Some(after) => {
            format!("/users/@me/guilds?limit={DISCORD_GUILD_DISCOVERY_PAGE_SIZE}&after={after}")
        }
        None => format!("/users/@me/guilds?limit={DISCORD_GUILD_DISCOVERY_PAGE_SIZE}"),
    }
}

fn discord_guild_discovery_truncated(total: usize, last_page_len: usize) -> bool {
    total >= DISCORD_GUILD_DISCOVERY_LIMIT && last_page_len == DISCORD_GUILD_DISCOVERY_PAGE_SIZE
}

fn discord_channel_history_endpoint(channel_id: &str) -> String {
    format!("/channels/{channel_id}/messages?limit=50")
}

fn discord_snowflake_timestamp_ms(value: &str) -> Option<u64> {
    let snowflake = value.parse::<u64>().ok()?;
    Some((snowflake >> 22).saturating_add(1_420_070_400_000))
}

fn discord_http_client(token: &[u8]) -> Result<reqwest::Client, String> {
    use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
    let mut authorization = zeroize::Zeroizing::new(Vec::with_capacity(token.len() + 4));
    authorization.extend_from_slice(b"Bot ");
    authorization.extend_from_slice(token);
    let mut value =
        HeaderValue::from_bytes(&authorization).map_err(|_| "token_invalid".to_string())?;
    value.set_sensitive(true);
    let mut headers = HeaderMap::new();
    headers.insert(AUTHORIZATION, value);
    reqwest::Client::builder()
        .default_headers(headers)
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|_| "discord_client_unavailable".to_string())
}

async fn discord_get_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    endpoint: &str,
) -> Result<T, String> {
    const MAX_BODY_BYTES: usize = 1024 * 1024;
    static DISCORD_REST_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> =
        std::sync::OnceLock::new();
    let _request = DISCORD_REST_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    for attempt in 0..3 {
        let response = client
            .get(format!("https://discord.com/api/v10{endpoint}"))
            .send()
            .await
            .map_err(|_| "discord_network_unavailable".to_string())?;
        let status = response.status().as_u16();
        if status == 429 {
            if attempt == 2 {
                return Err("discord_rate_limited".to_string());
            }
            let base_delay_ms = response
                .headers()
                .get("retry-after")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<f64>().ok())
                .map(|seconds| (seconds * 1000.0).ceil() as u64)
                .unwrap_or(1000)
                .clamp(100, 5000);
            let jitter_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| u64::from(duration.subsec_nanos()) % 251)
                .unwrap_or(0);
            let delay_ms = base_delay_ms.saturating_add(jitter_ms).min(5250);
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            continue;
        }
        match status {
            200..=299 => {
                let bytes = discord_read_bounded_body(response, MAX_BODY_BYTES).await?;
                return serde_json::from_slice::<T>(&bytes)
                    .map_err(|_| "discord_response_invalid".to_string());
            }
            401 => return Err("discord_auth_failed".to_string()),
            403 => return Err("discord_permission_denied".to_string()),
            _ => return Err("discord_api_unavailable".to_string()),
        }
    }
    Err("discord_rate_limited".to_string())
}

async fn discord_read_bounded_body(
    mut response: reqwest::Response,
    max_body_bytes: usize,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > max_body_bytes as u64)
    {
        return Err("discord_response_too_large".to_string());
    }
    let capped_len = max_body_bytes.saturating_add(1);
    let mut body = Vec::with_capacity(
        response
            .content_length()
            .and_then(|length| usize::try_from(length).ok())
            .unwrap_or(0)
            .min(capped_len),
    );
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "discord_response_invalid".to_string())?
    {
        let remaining = capped_len.saturating_sub(body.len());
        body.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        if body.len() > max_body_bytes {
            return Err("discord_response_too_large".to_string());
        }
    }
    Ok(body)
}

/// Discover only bounded public Discord metadata. The token remains in native
/// memory and is installed as a sensitive HTTP header; it never crosses IPC.
#[tauri::command]
async fn discord_discover_channels() -> Result<DiscordDiscovery, String> {
    let token = read_discord_bot_token()?;
    validate_discord_token(&token)?;
    let client = discord_http_client(&token)?;
    let bot = discord_get_json::<DiscordApiUser>(&client, "/users/@me").await?;
    let application =
        discord_get_json::<DiscordApiApplication>(&client, "/oauth2/applications/@me").await?;
    let message_content_intent = application.flags
        & (DISCORD_GATEWAY_MESSAGE_CONTENT | DISCORD_GATEWAY_MESSAGE_CONTENT_LIMITED)
        != 0;
    if !is_valid_discord_snowflake(&bot.id) {
        return Err("discord_response_invalid".to_string());
    }
    let mut guilds = Vec::with_capacity(DISCORD_GUILD_DISCOVERY_LIMIT);
    let mut after: Option<String> = None;
    let mut discovery_truncated = false;
    while guilds.len() < DISCORD_GUILD_DISCOVERY_LIMIT {
        let mut page = discord_get_json::<Vec<DiscordApiGuild>>(
            &client,
            &discord_guilds_endpoint(after.as_deref()),
        )
        .await?;
        if page.len() > DISCORD_GUILD_DISCOVERY_PAGE_SIZE {
            return Err("discord_response_invalid".to_string());
        }
        if page.is_empty() {
            break;
        }
        let page_len = page.len();
        let next_after = page
            .last()
            .map(|guild| guild.id.clone())
            .filter(|id| is_valid_discord_snowflake(id))
            .ok_or_else(|| "discord_response_invalid".to_string())?;
        let remaining = DISCORD_GUILD_DISCOVERY_LIMIT - guilds.len();
        guilds.extend(page.drain(..page.len().min(remaining)));
        discovery_truncated = discord_guild_discovery_truncated(guilds.len(), page_len);
        if page_len < DISCORD_GUILD_DISCOVERY_PAGE_SIZE
            || guilds.len() == DISCORD_GUILD_DISCOVERY_LIMIT
        {
            break;
        }
        after = Some(next_after);
    }
    let mut discovered = Vec::with_capacity(guilds.len());
    let mut degraded_guild_ids = Vec::new();
    for guild in guilds {
        if !is_valid_discord_snowflake(&guild.id) {
            return Err("discord_response_invalid".to_string());
        }
        let Ok(member) = discord_get_json::<DiscordApiMember>(
            &client,
            &discord_bot_member_endpoint(&guild.id, &bot.id),
        )
        .await
        else {
            degraded_guild_ids.push(guild.id);
            continue;
        };
        let Ok(mut channels) = discord_get_json::<Vec<DiscordApiChannel>>(
            &client,
            &format!("/guilds/{}/channels", guild.id),
        )
        .await
        else {
            degraded_guild_ids.push(guild.id);
            continue;
        };
        if channels.len() > 500 {
            channels.truncate(500);
        }
        let base = parse_discord_permissions(&guild.permissions);
        let mut channel_rows = channels
            .into_iter()
            .filter(|channel| {
                (channel.kind == 0 || channel.kind == 5) && is_valid_discord_snowflake(&channel.id)
            })
            .map(|channel| {
                let effective = apply_discord_overwrites(
                    &guild.id,
                    &bot.id,
                    &member.roles,
                    base,
                    channel.permission_overwrites.as_deref().unwrap_or_default(),
                );
                DiscordDiscoveredChannel {
                    id: channel.id,
                    name: channel.name.chars().take(100).collect(),
                    kind: channel.kind,
                    position: channel.position.unwrap_or(0),
                    permissions: discord_permission_summary(effective),
                }
            })
            .filter(|channel| channel.permissions.view_channel)
            .collect::<Vec<_>>();
        channel_rows.sort_by_key(|channel| channel.position);
        discovered.push(DiscordDiscoveredGuild {
            id: guild.id,
            name: guild.name.chars().take(100).collect(),
            channels: channel_rows,
        });
    }
    discovered.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(DiscordDiscovery {
        bot_id: bot.id,
        bot_username: bot.username.chars().take(100).collect(),
        message_content_intent,
        intent_code: if message_content_intent {
            "message_content_enabled"
        } else {
            "message_content_disabled"
        },
        guilds: discovered,
        degraded_guild_ids,
        discovery_truncated,
    })
}

async fn discord_usable_channel_keys(
) -> Result<std::collections::BTreeSet<(String, String)>, String> {
    let discovery = discord_discover_channels().await?;
    if !discovery.message_content_intent {
        return Err("discord_message_content_intent_missing".to_string());
    }
    if !discovery.degraded_guild_ids.is_empty() || discovery.discovery_truncated {
        return Err("discord_discovery_incomplete".to_string());
    }
    Ok(discovery
        .guilds
        .into_iter()
        .flat_map(|guild| {
            guild.channels.into_iter().filter_map(move |channel| {
                channel
                    .permissions
                    .usable
                    .then_some((guild.id.clone(), channel.id))
            })
        })
        .collect())
}

fn discord_binding_is_usable(
    binding: &DiscordBindingInput,
    usable: &std::collections::BTreeSet<(String, String)>,
) -> bool {
    usable.contains(&(binding.guild_id.clone(), binding.channel_id.clone()))
}

#[derive(Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DiscordBindingInput {
    binding_id: String,
    guild_id: String,
    guild_name: Option<String>,
    channel_id: String,
    channel_name: Option<String>,
    allowed_user_ids: Vec<String>,
    processing_profile_ref: String,
    participation: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DiscordBindingManifest {
    version: u8,
    generation: u64,
    bindings: Vec<DiscordBindingInput>,
    processing_profiles: std::collections::BTreeMap<String, String>,
}

fn discord_binding_update_revoke_mode(
    previous: Option<&DiscordBindingManifest>,
    next_bindings: &[DiscordBindingInput],
    next_profiles: &std::collections::BTreeMap<String, String>,
) -> DiscordAuthorityRevokeMode {
    let Some(previous) = previous else {
        return DiscordAuthorityRevokeMode::AfterDrain;
    };
    let next_by_id = next_bindings
        .iter()
        .map(|binding| (binding.binding_id.as_str(), binding))
        .collect::<std::collections::BTreeMap<_, _>>();
    let participation_rank = |value: &str| match value {
        "paused" => Some(0u8),
        "mentions" => Some(1u8),
        "all" => Some(2u8),
        _ => None,
    };
    let tightens = previous.bindings.iter().any(|old| {
        let Some(new) = next_by_id.get(old.binding_id.as_str()) else {
            return true;
        };
        if old.guild_id != new.guild_id
            || old.channel_id != new.channel_id
            || old.processing_profile_ref != new.processing_profile_ref
            // Empty allowlists are invalid in the current schema. Treat any
            // malformed/legacy occurrence as security-sensitive rather than
            // guessing whether it once meant wildcard or deny-all.
            || old.allowed_user_ids.is_empty()
            || new.allowed_user_ids.is_empty()
        {
            return true;
        }
        let new_users = new
            .allowed_user_ids
            .iter()
            .map(String::as_str)
            .collect::<std::collections::BTreeSet<_>>();
        if old
            .allowed_user_ids
            .iter()
            .any(|user| !new_users.contains(user.as_str()))
        {
            return true;
        }
        let participation_tightened = match (
            participation_rank(&old.participation),
            participation_rank(&new.participation),
        ) {
            (Some(old), Some(new)) => new < old,
            _ => true,
        };
        if participation_tightened {
            return true;
        }
        previous
            .processing_profiles
            .get(&old.processing_profile_ref)
            != next_profiles.get(&new.processing_profile_ref)
    });
    if tightens {
        DiscordAuthorityRevokeMode::BeforeShutdown
    } else {
        DiscordAuthorityRevokeMode::AfterDrain
    }
}

const DISCORD_MAX_SAFE_GENERATION: u64 = 9_007_199_254_740_991;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordBindingSnapshot {
    generation: Option<u64>,
    bindings: Vec<DiscordBindingInput>,
}

fn discord_binding_snapshot_from_manifest(
    manifest: Option<DiscordBindingManifest>,
) -> DiscordBindingSnapshot {
    match manifest {
        Some(value) => DiscordBindingSnapshot {
            generation: Some(value.generation),
            bindings: value.bindings,
        },
        None => DiscordBindingSnapshot {
            generation: None,
            bindings: Vec::new(),
        },
    }
}

fn discord_binding_generation_matches(
    current_generation: Option<u64>,
    expected_generation: Option<u64>,
) -> bool {
    current_generation == expected_generation
}

async fn discord_binding_save_if_generation_matches<T, F, Fut>(
    current_generation: Option<u64>,
    expected_generation: Option<u64>,
    operation: F,
) -> Result<T, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    if !discord_binding_generation_matches(current_generation, expected_generation) {
        return Err("discord_bindings_generation_conflict".to_string());
    }
    operation().await
}

fn discord_bindings_have_unique_identity(bindings: &[DiscordBindingInput]) -> bool {
    let mut binding_ids = std::collections::BTreeSet::new();
    let mut tuples = std::collections::BTreeSet::new();
    bindings.iter().all(|binding| {
        binding_ids.insert(binding.binding_id.as_str())
            && tuples.insert((binding.guild_id.as_str(), binding.channel_id.as_str()))
    })
}

fn read_discord_binding_manifest(
    path: &std::path::Path,
) -> Result<Option<DiscordBindingManifest>, String> {
    let manifest = read_bounded_json::<DiscordBindingManifest>(path, 512 * 1024)?;
    if manifest.as_ref().is_some_and(|value| value.version != 1) {
        return Err("discord_bindings_upgrade_required".to_string());
    }
    if manifest.as_ref().is_some_and(|value| {
        value.generation == 0 || value.generation > DISCORD_MAX_SAFE_GENERATION
    }) {
        return Err("discord_bindings_generation_invalid".to_string());
    }
    if manifest
        .as_ref()
        .is_some_and(|value| !discord_bindings_have_unique_identity(&value.bindings))
    {
        return Err("discord_bindings_invalid".to_string());
    }
    Ok(manifest)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordUiPreference {
    version: u8,
    last_binding_id: Option<String>,
}

fn discord_settings_dir() -> Result<std::path::PathBuf, String> {
    Ok(std::path::PathBuf::from(current_adk_path()?).join("naia-settings"))
}

#[tauri::command]
async fn discord_binding_snapshot() -> Result<DiscordBindingSnapshot, String> {
    let manifest =
        read_discord_binding_manifest(&discord_settings_dir()?.join("discord-bindings.json"))?;
    Ok(discord_binding_snapshot_from_manifest(manifest))
}

#[tauri::command]
async fn discord_get_last_binding() -> Result<Option<String>, String> {
    let settings = discord_settings_dir()?;
    let preference =
        read_bounded_json::<DiscordUiPreference>(&settings.join("discord-ui.json"), 16 * 1024)?;
    let Some(binding_id) = preference.and_then(|value| value.last_binding_id) else {
        return Ok(None);
    };
    let manifest = read_discord_binding_manifest(&settings.join("discord-bindings.json"))?;
    let usable = discord_usable_channel_keys().await?;
    Ok(manifest
        .is_some_and(|value| {
            value.bindings.iter().any(|binding| {
                binding.binding_id == binding_id && discord_binding_is_usable(binding, &usable)
            })
        })
        .then_some(binding_id))
}

#[tauri::command]
async fn discord_set_last_binding(
    binding_id: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _operation = state.discord_config_operation.lock().await;
    let settings = discord_settings_dir()?;
    if let Some(value) = binding_id.as_ref() {
        if value.is_empty() || value.len() > 128 {
            return Err("discord_binding_invalid".to_string());
        }
        let manifest = read_discord_binding_manifest(&settings.join("discord-bindings.json"))?
            .ok_or_else(|| "discord_bindings_unavailable".to_string())?;
        let binding = manifest
            .bindings
            .iter()
            .find(|binding| binding.binding_id == *value)
            .ok_or_else(|| "discord_binding_not_allowed".to_string())?;
        let usable = discord_usable_channel_keys().await?;
        if !discord_binding_is_usable(binding, &usable) {
            return Err("discord_binding_not_allowed".to_string());
        }
    }
    let preference = DiscordUiPreference {
        version: 1,
        last_binding_id: binding_id,
    };
    let bytes =
        serde_json::to_vec(&preference).map_err(|_| "discord_preference_invalid".to_string())?;
    write_owner_only_atomic(&settings.join("discord-ui.json"), &bytes)
}

fn write_owner_only_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "discord_config_path_invalid".to_string())?;
    write_owner_only_atomic_in(path, bytes, parent)
}

fn write_owner_only_atomic_in(
    path: &std::path::Path,
    bytes: &[u8],
    temp_dir: &std::path::Path,
) -> Result<(), String> {
    use std::io::Write;
    let parent = path
        .parent()
        .ok_or_else(|| "discord_config_path_invalid".to_string())?;
    std::fs::create_dir_all(parent).map_err(|_| "discord_config_write_failed".to_string())?;
    std::fs::create_dir_all(temp_dir).map_err(|_| "discord_config_write_failed".to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(temp_dir)
        .map_err(|_| "discord_config_write_failed".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(|_| "discord_config_write_failed".to_string())?;
    }
    file.write_all(bytes)
        .map_err(|_| "discord_config_write_failed".to_string())?;
    file.as_file()
        .sync_all()
        .map_err(|_| "discord_config_write_failed".to_string())?;
    file.persist(path)
        .map_err(|_| "discord_config_write_failed".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|_| "discord_config_write_failed".to_string())?;
    }
    #[cfg(unix)]
    sync_parent_directory_with(
        || std::fs::File::open(parent),
        |directory| directory.sync_all(),
    )
    .map_err(|_| "discord_config_write_failed".to_string())?;
    #[cfg(not(unix))]
    if let Ok(directory) = std::fs::File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}

fn write_secure_store_atomic(
    path: &std::path::Path,
    bytes: &[u8],
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "secure_store_write_failed".to_string())?;
    let temp_dir = parent.join(SECURE_STORE_TEMP_DIR);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(&temp_dir)
            .map_err(|_| "secure_store_write_failed".to_string())?;
        std::fs::set_permissions(&temp_dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|_| "secure_store_write_failed".to_string())?;
    }
    #[cfg(not(unix))]
    std::fs::create_dir_all(&temp_dir)
        .map_err(|_| "secure_store_write_failed".to_string())?;
    write_owner_only_atomic_in(path, bytes, &temp_dir)
        .map_err(|_| "secure_store_write_failed".to_string())
}

fn activate_discord_binding_update<V, W, R>(
    revoke_mode: DiscordAuthorityRevokeMode,
    revoke_authority: V,
    write_manifest: W,
    restart_agent: R,
) -> Result<(), String>
where
    V: FnOnce() -> Result<(), String>,
    W: FnOnce() -> Result<(), String>,
    R: FnOnce(DiscordAuthorityRevokeMode) -> Result<(), String>,
{
    // For a narrowing update the tombstone is the commit boundary: old
    // authority is gone before the new manifest can become visible. If the
    // write fails, callers restore the preimage and recover the old runtime;
    // until that recovery completes the tombstone keeps the system fail-closed.
    if matches!(revoke_mode, DiscordAuthorityRevokeMode::BeforeShutdown) {
        revoke_authority()?;
    }
    write_manifest()?;
    restart_agent(revoke_mode)
}

#[cfg(any(unix, test))]
fn sync_parent_directory_with<T, O, S>(open_directory: O, sync_directory: S) -> std::io::Result<()>
where
    O: FnOnce() -> std::io::Result<T>,
    S: FnOnce(&T) -> std::io::Result<()>,
{
    let directory = open_directory()?;
    sync_directory(&directory)
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum DiscordFilePreimage {
    Absent,
    Present(Vec<u8>),
}

fn read_discord_file_preimage(path: &std::path::Path) -> Result<DiscordFilePreimage, String> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(DiscordFilePreimage::Present(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(DiscordFilePreimage::Absent)
        }
        Err(_) => Err("discord_bindings_snapshot_failed".to_string()),
    }
}

fn rollback_discord_binding_file<W, D, R>(
    preimage: DiscordFilePreimage,
    restore_present: W,
    restore_absent: D,
    recover_runtime: R,
) -> Result<(), DiscordRollbackFailure>
where
    W: FnOnce(Vec<u8>) -> Result<(), String>,
    D: FnOnce() -> Result<(), String>,
    R: FnOnce() -> Result<(), String>,
{
    match preimage {
        DiscordFilePreimage::Present(bytes) => {
            restore_present(bytes).map_err(|_| DiscordRollbackFailure::Restore)?
        }
        DiscordFilePreimage::Absent => {
            restore_absent().map_err(|_| DiscordRollbackFailure::Restore)?
        }
    }
    recover_runtime().map_err(|_| DiscordRollbackFailure::Recovery)
}

fn remove_discord_binding_manifest(path: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("discord_bindings_restore_failed".to_string()),
    }
}

fn discord_binding_rollback_error(
    failure: DiscordRollbackFailure,
    quarantine_result: Result<(), String>,
) -> String {
    if quarantine_result.is_err() {
        return "discord_bindings_restart_failed_rollback_uncertain".to_string();
    }
    match failure {
        DiscordRollbackFailure::Restore => {
            "discord_bindings_restart_failed_rollback_failed".to_string()
        }
        DiscordRollbackFailure::Recovery => {
            "discord_bindings_restart_failed_recovery_failed".to_string()
        }
    }
}

fn finish_discord_clear_activation<Q>(
    activation: Result<(), String>,
    quarantine_runtime: Q,
) -> Result<(), String>
where
    Q: FnOnce() -> Result<(), String>,
{
    match activation {
        Ok(()) => Ok(()),
        Err(_) => match quarantine_runtime() {
            Ok(()) => Err("discord_bindings_clear_failed".to_string()),
            Err(_) => Err("discord_bindings_clear_quarantine_uncertain".to_string()),
        },
    }
}

#[tauri::command]
async fn discord_save_bindings(
    bindings: Vec<DiscordBindingInput>,
    expected_generation: Option<u64>,
    state: tauri::State<'_, AppState>,
    app_handle: AppHandle,
    audit_state: tauri::State<'_, AuditState>,
) -> Result<u64, String> {
    let app_state = state.inner();
    let _operation = state.discord_config_operation.lock().await;
    if bindings.len() > 256 {
        return Err("discord_bindings_invalid".to_string());
    }
    if !discord_bindings_have_unique_identity(&bindings) {
        return Err("discord_bindings_invalid".to_string());
    }
    for binding in &bindings {
        if binding.binding_id.is_empty()
            || binding.binding_id.len() > 128
            || !is_valid_discord_snowflake(&binding.guild_id)
            || !is_valid_discord_snowflake(&binding.channel_id)
            || binding
                .guild_name
                .as_ref()
                .is_some_and(|name| name.is_empty() || name.chars().count() > 100)
            || binding
                .channel_name
                .as_ref()
                .is_some_and(|name| name.is_empty() || name.chars().count() > 100)
            || binding.allowed_user_ids.is_empty()
            || binding.allowed_user_ids.len() > 256
            || !binding
                .allowed_user_ids
                .iter()
                .all(|id| is_valid_discord_snowflake(id))
            || binding.processing_profile_ref != "default"
            || !matches!(
                binding.participation.as_str(),
                "mentions" | "all" | "paused"
            )
        {
            return Err("discord_bindings_invalid".to_string());
        }
    }
    let path = discord_settings_dir()?.join("discord-bindings.json");
    let previous_manifest = read_discord_binding_manifest(&path)?;
    let previous_generation = previous_manifest
        .as_ref()
        .map(|manifest| manifest.generation);
    discord_binding_save_if_generation_matches(
        previous_generation,
        expected_generation,
        || async move {
            if !bindings.is_empty() {
                let discovery = discord_discover_channels().await?;
                if !discovery.message_content_intent {
                    return Err("discord_message_content_intent_missing".to_string());
                }
                let usable = discovery
                    .guilds
                    .iter()
                    .flat_map(|guild| {
                        guild
                            .channels
                            .iter()
                            .filter(|channel| channel.permissions.usable)
                            .map(|channel| (guild.id.as_str(), channel.id.as_str()))
                    })
                    .collect::<std::collections::BTreeSet<_>>();
                let preserved_stale = previous_manifest
                    .as_ref()
                    .map(|manifest| manifest.bindings.iter().collect::<Vec<_>>());
                if bindings.iter().any(|binding| {
                    !usable.contains(&(binding.guild_id.as_str(), binding.channel_id.as_str()))
                        && !preserved_stale
                            .as_ref()
                            .is_some_and(|existing| existing.iter().any(|value| *value == binding))
                }) {
                    return Err("discord_binding_permission_denied".to_string());
                }
            }
            let generation = next_discord_generation(previous_generation)?;
            let clearing_all_bindings = bindings.is_empty();
            let processing_profiles = std::collections::BTreeMap::from([(
                "default".to_string(),
                "local_only".to_string(),
            )]);
            let revoke_mode = discord_binding_update_revoke_mode(
                previous_manifest.as_ref(),
                &bindings,
                &processing_profiles,
            );
            let manifest = DiscordBindingManifest {
                version: 1,
                generation,
                bindings,
                processing_profiles,
            };
            let bytes = serde_json::to_vec_pretty(&manifest)
                .map_err(|_| "discord_bindings_invalid".to_string())?;
            if bytes.len() > 512 * 1024 {
                return Err("discord_bindings_too_large".to_string());
            }
            let previous = read_discord_file_preimage(&path)?;
            let activation = activate_discord_binding_update(
                revoke_mode,
                revoke_discord_runtime_authority,
                || write_owner_only_atomic(&path, &bytes),
                |mode| {
                    restart_agent_for_discord_config(
                        app_state,
                        &app_handle,
                        &audit_state.db,
                        (!clearing_all_bindings).then_some(generation),
                        mode,
                    )
                },
            );
            if clearing_all_bindings {
                finish_discord_clear_activation(activation, || {
                    quarantine_discord_runtime(app_state)
                })?;
                return Ok(generation);
            }
            if let Err(error) = activation {
                let restore_path = path.clone();
                let remove_path = path.clone();
                let rollback = rollback_discord_binding_file(
                    previous,
                    move |bytes| write_owner_only_atomic(&restore_path, &bytes),
                    move || remove_discord_binding_manifest(&remove_path),
                    || {
                        restart_agent_for_discord_config(
                            app_state,
                            &app_handle,
                            &audit_state.db,
                            previous_generation,
                            DiscordAuthorityRevokeMode::BeforeShutdown,
                        )
                    },
                );
                if let Err(failure) = rollback {
                    return Err(discord_binding_rollback_error(
                        failure,
                        quarantine_discord_runtime(app_state),
                    ));
                }
                return Err(error);
            }
            Ok(generation)
        },
    )
    .await
}

fn next_discord_generation(previous: Option<u64>) -> Result<u64, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "clock_unavailable".to_string())?
        .as_millis() as u64;
    let generation = match previous {
        Some(value) => value
            .checked_add(1)
            .map(|minimum| now.max(minimum))
            .ok_or_else(|| "discord_bindings_generation_invalid".to_string())?,
        None => now,
    };
    if generation > DISCORD_MAX_SAFE_GENERATION {
        return Err("discord_bindings_generation_invalid".to_string());
    }
    Ok(generation)
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordInboxRecordNative {
    record_id: String,
    direction: String,
    binding_id: String,
    guild_id: String,
    channel_id: String,
    source_message_id: String,
    author_id: Option<String>,
    content: String,
    created_at: u64,
}

#[derive(serde::Deserialize)]
struct DiscordInboxDocumentNative {
    version: u8,
    generation: String,
    channels: std::collections::BTreeMap<String, Vec<DiscordInboxRecordNative>>,
}

#[derive(serde::Deserialize, serde::Serialize, Default)]
struct DiscordInboxCursors {
    version: u8,
    #[serde(default)]
    generation: String,
    cursors: std::collections::BTreeMap<String, u64>,
}

fn update_discord_inbox_cursor(
    mut cursors: DiscordInboxCursors,
    generation: &str,
    active_keys: &std::collections::BTreeSet<String>,
    cursor_key: String,
    created_at: u64,
) -> Result<DiscordInboxCursors, String> {
    if cursors.version != 1 || cursors.generation != generation {
        cursors = DiscordInboxCursors {
            version: 1,
            generation: generation.to_string(),
            cursors: std::collections::BTreeMap::new(),
        };
    }
    cursors.version = 1;
    cursors.generation = generation.to_string();
    cursors.cursors.retain(|key, _| active_keys.contains(key));
    let current = cursors.cursors.entry(cursor_key).or_insert(0);
    *current = (*current).max(created_at);
    if cursors.cursors.len() > 256 {
        return Err("discord_cursor_invalid".to_string());
    }
    Ok(cursors)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscordInboxChannelSnapshot {
    binding_id: String,
    guild_id: String,
    guild_name: String,
    channel_id: String,
    channel_name: String,
    participation: String,
    records: Vec<DiscordInboxRecordNative>,
    unread: usize,
    last_activity: Option<u64>,
}

fn read_bounded_json<T: serde::de::DeserializeOwned>(
    path: &std::path::Path,
    max_bytes: u64,
) -> Result<Option<T>, String> {
    let metadata = match std::fs::metadata(path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("discord_cache_read_failed".to_string()),
    };
    if !metadata.is_file() || metadata.len() > max_bytes {
        return Err("discord_cache_invalid".to_string());
    }
    let bytes = std::fs::read(path).map_err(|_| "discord_cache_read_failed".to_string())?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "discord_cache_invalid".to_string())
}

fn discord_runtime_dir() -> Result<std::path::PathBuf, String> {
    Ok(std::path::PathBuf::from(current_adk_path()?)
        .join("naia-settings")
        .join("discord-runtime"))
}

fn discord_binding_cache_key(binding: &DiscordBindingInput) -> String {
    format!(
        "{}:{}:{}",
        binding.binding_id, binding.guild_id, binding.channel_id
    )
}

fn read_discord_inbox_snapshot(
    settings: &std::path::Path,
    manifest: DiscordBindingManifest,
    allowed_binding_ids: &std::collections::BTreeSet<String>,
) -> Result<Vec<DiscordInboxChannelSnapshot>, String> {
    let runtime = settings.join("discord-runtime");
    let inbox = read_bounded_json::<DiscordInboxDocumentNative>(
        &runtime.join("inbox.json"),
        16 * 1024 * 1024,
    )?
    .unwrap_or(DiscordInboxDocumentNative {
        version: 1,
        generation: manifest.generation.to_string(),
        channels: std::collections::BTreeMap::new(),
    });
    if inbox.version != 1 || inbox.generation != manifest.generation.to_string() {
        return Err("discord_cache_generation_mismatch".to_string());
    }
    let mut cursors =
        read_bounded_json::<DiscordInboxCursors>(&runtime.join("inbox-cursors.json"), 512 * 1024)?
            .unwrap_or_default();
    let generation = manifest.generation.to_string();
    if cursors.version != 1 || cursors.generation != generation {
        cursors = DiscordInboxCursors {
            version: 1,
            generation,
            cursors: std::collections::BTreeMap::new(),
        };
    }
    let mut result = Vec::with_capacity(manifest.bindings.len());
    for binding in manifest
        .bindings
        .into_iter()
        .filter(|binding| allowed_binding_ids.contains(&binding.binding_id))
    {
        let key = discord_binding_cache_key(&binding);
        let mut records = inbox.channels.get(&key).cloned().unwrap_or_default();
        records.sort_by_key(|record| record.created_at);
        let cursor = cursors.cursors.get(&key).copied().unwrap_or(0);
        let unread = records
            .iter()
            .filter(|record| record.direction == "incoming" && record.created_at > cursor)
            .count();
        result.push(DiscordInboxChannelSnapshot {
            binding_id: binding.binding_id,
            guild_id: binding.guild_id.clone(),
            guild_name: binding.guild_name.unwrap_or(binding.guild_id),
            channel_id: binding.channel_id.clone(),
            channel_name: binding.channel_name.unwrap_or(binding.channel_id),
            participation: binding.participation,
            last_activity: records.last().map(|record| record.created_at),
            records,
            unread,
        });
    }
    result.sort_by(|a, b| b.last_activity.cmp(&a.last_activity));
    Ok(result)
}

#[tauri::command]
async fn discord_inbox_snapshot(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<DiscordInboxChannelSnapshot>, String> {
    let settings = std::path::PathBuf::from(current_adk_path()?).join("naia-settings");
    let manifest = read_discord_binding_manifest(&settings.join("discord-bindings.json"))?
        .ok_or_else(|| "discord_bindings_unavailable".to_string())?;
    let usable = discord_usable_channel_keys().await?;
    let allowed_binding_ids: std::collections::BTreeSet<String> = manifest
        .bindings
        .iter()
        .filter(|binding| discord_binding_is_usable(binding, &usable))
        .map(|binding| binding.binding_id.clone())
        .collect();
    *state.discord_inbox_authorized_bindings.lock().await =
        Some((manifest.generation, allowed_binding_ids.clone()));
    read_discord_inbox_snapshot(&settings, manifest, &allowed_binding_ids)
}

/// Reads only local runtime files for bindings already authorized by the most
/// recent live snapshot. File watcher events must never trigger Discord REST
/// discovery, especially during an outage or an atomic cursor/status write.
#[tauri::command]
async fn discord_inbox_snapshot_cached(
    binding_ids: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<DiscordInboxChannelSnapshot>, String> {
    if binding_ids.len() > 256
        || binding_ids
            .iter()
            .any(|binding_id| binding_id.is_empty() || binding_id.len() > 128)
    {
        return Err("discord_binding_invalid".to_string());
    }
    let settings = std::path::PathBuf::from(current_adk_path()?).join("naia-settings");
    let manifest = read_discord_binding_manifest(&settings.join("discord-bindings.json"))?
        .ok_or_else(|| "discord_bindings_unavailable".to_string())?;
    let requested_binding_ids = binding_ids
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>();
    let authorized = state.discord_inbox_authorized_bindings.lock().await;
    let allowed_binding_ids = authorized
        .as_ref()
        .filter(|(generation, _)| *generation == manifest.generation)
        .map(|(_, binding_ids)| {
            binding_ids
                .intersection(&requested_binding_ids)
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    drop(authorized);
    read_discord_inbox_snapshot(&settings, manifest, &allowed_binding_ids)
}

#[tauri::command]
async fn discord_fetch_channel_history(
    binding_id: String,
) -> Result<Vec<DiscordInboxRecordNative>, String> {
    if binding_id.is_empty() || binding_id.len() > 128 {
        return Err("discord_binding_invalid".to_string());
    }
    let settings = discord_settings_dir()?;
    let manifest = read_discord_binding_manifest(&settings.join("discord-bindings.json"))?
        .ok_or_else(|| "discord_bindings_unavailable".to_string())?;
    let binding = manifest
        .bindings
        .iter()
        .find(|binding| binding.binding_id == binding_id)
        .ok_or_else(|| "discord_binding_not_allowed".to_string())?;
    let usable = discord_usable_channel_keys().await?;
    if !discord_binding_is_usable(binding, &usable) {
        return Err("discord_binding_not_allowed".to_string());
    }

    let token = read_discord_bot_token()?;
    validate_discord_token(&token)?;
    let client = discord_http_client(&token)?;
    let bot = discord_get_json::<DiscordApiUser>(&client, "/users/@me").await?;
    let mut messages = discord_get_json::<Vec<DiscordApiMessage>>(
        &client,
        &discord_channel_history_endpoint(&binding.channel_id),
    )
    .await?;
    if messages.len() > 50 {
        messages.truncate(50);
    }
    let mut records = messages
        .into_iter()
        .filter_map(|message| {
            if !is_valid_discord_snowflake(&message.id)
                || !is_valid_discord_snowflake(&message.author.id)
            {
                return None;
            }
            let created_at = discord_snowflake_timestamp_ms(&message.id)?;
            Some(DiscordInboxRecordNative {
                record_id: format!("history_{}", message.id),
                direction: if message.author.id == bot.id {
                    "outgoing".to_string()
                } else {
                    "incoming".to_string()
                },
                binding_id: binding.binding_id.clone(),
                guild_id: binding.guild_id.clone(),
                channel_id: binding.channel_id.clone(),
                source_message_id: message.id,
                author_id: Some(message.author.id),
                content: message.content.chars().take(4_000).collect(),
                created_at,
            })
        })
        .collect::<Vec<_>>();
    records.sort_by_key(|record| record.created_at);
    Ok(records)
}

#[tauri::command]
async fn discord_mark_inbox_read(
    binding_id: String,
    created_at: u64,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _operation = state.discord_config_operation.lock().await;
    if binding_id.is_empty() || binding_id.len() > 128 || created_at == 0 {
        return Err("discord_cursor_invalid".to_string());
    }
    let settings = std::path::PathBuf::from(current_adk_path()?).join("naia-settings");
    let manifest = read_discord_binding_manifest(&settings.join("discord-bindings.json"))?
        .ok_or_else(|| "discord_bindings_unavailable".to_string())?;
    let binding = manifest
        .bindings
        .iter()
        .find(|binding| binding.binding_id == binding_id)
        .ok_or_else(|| "discord_cursor_invalid".to_string())?;
    let usable = discord_usable_channel_keys().await?;
    if !discord_binding_is_usable(binding, &usable) {
        return Err("discord_cursor_invalid".to_string());
    }
    let cursor_key = discord_binding_cache_key(binding);
    let active_keys = manifest
        .bindings
        .iter()
        .map(discord_binding_cache_key)
        .collect::<std::collections::BTreeSet<_>>();
    let generation = manifest.generation.to_string();
    let runtime = discord_runtime_dir()?;
    let path = runtime.join("inbox-cursors.json");
    let cursors = read_bounded_json::<DiscordInboxCursors>(&path, 512 * 1024)?.unwrap_or(
        DiscordInboxCursors {
            version: 1,
            generation: generation.clone(),
            cursors: std::collections::BTreeMap::new(),
        },
    );
    let cursors =
        update_discord_inbox_cursor(cursors, &generation, &active_keys, cursor_key, created_at)?;
    let bytes = serde_json::to_vec(&cursors).map_err(|_| "discord_cursor_invalid".to_string())?;
    write_owner_only_atomic(&path, &bytes)
}

fn start_discord_inbox_watcher(app: AppHandle) {
    use notify::Watcher as _;
    let Ok(runtime) = discord_runtime_dir() else {
        return;
    };
    if std::fs::create_dir_all(&runtime).is_err() {
        return;
    }
    std::thread::spawn(move || {
        let (sender, receiver) = std::sync::mpsc::channel();
        let Ok(mut watcher) = notify::recommended_watcher(move |event| {
            let _ = sender.send(event);
        }) else {
            return;
        };
        if watcher
            .watch(&runtime, notify::RecursiveMode::NonRecursive)
            .is_err()
        {
            return;
        }
        for event in receiver.into_iter().flatten() {
            if event.paths.iter().any(|path| {
                matches!(
                    path.file_name().and_then(|name| name.to_str()),
                    Some("inbox.json" | "inbox-cursors.json")
                )
            }) {
                let _ = app.emit("discord_inbox_changed", ());
            }
            if event.paths.iter().any(|path| {
                matches!(
                    path.file_name().and_then(|name| name.to_str()),
                    Some("status.json")
                )
            }) {
                let _ = app.emit("discord_status_changed", ());
            }
        }
    });
}

#[derive(serde::Deserialize)]
struct DiscordOpenDmResponse {
    id: String,
}

/// Legacy account-link compatibility surface. It can only open a DM for one
/// validated Discord user id; the WebView cannot choose routes, methods, or bodies.
#[tauri::command]
async fn discord_open_dm_channel(recipient_user_id: String) -> Result<String, String> {
    if !is_valid_discord_snowflake(&recipient_user_id) {
        return Err("discord_recipient_invalid".to_string());
    }
    let token = read_discord_bot_token()?;
    validate_discord_token(&token)?;
    let client = discord_http_client(&token)?;
    for attempt in 0..3 {
        let response = client
            .post("https://discord.com/api/v10/users/@me/channels")
            .json(&serde_json::json!({ "recipient_id": recipient_user_id }))
            .send()
            .await
            .map_err(|_| "discord_network_unavailable".to_string())?;
        let status = response.status().as_u16();
        if status == 429 {
            if attempt == 2 {
                return Err("discord_rate_limited".to_string());
            }
            let delay_ms = response
                .headers()
                .get("retry-after")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<f64>().ok())
                .map(|seconds| (seconds * 1000.0).ceil() as u64)
                .unwrap_or(1000)
                .clamp(100, 5000);
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            continue;
        }
        match status {
            200..=299 => {
                let bytes = discord_read_bounded_body(response, 64 * 1024).await?;
                let value = serde_json::from_slice::<DiscordOpenDmResponse>(&bytes)
                    .map_err(|_| "discord_response_invalid".to_string())?;
                if !is_valid_discord_snowflake(&value.id) {
                    return Err("discord_response_invalid".to_string());
                }
                return Ok(value.id);
            }
            401 => return Err("discord_auth_failed".to_string()),
            403 => return Err("discord_permission_denied".to_string()),
            _ => return Err("discord_api_unavailable".to_string()),
        }
    }
    Err("discord_rate_limited".to_string())
}

#[tauri::command]
async fn write_temp_text(filename: String, content: String) -> Result<String, String> {
    let path = std::env::temp_dir().join(&filename);
    std::fs::write(&path, content).map_err(|e| format!("write failed: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
async fn read_local_binary(path: String, allowed_base: Option<String>) -> Result<String, String> {
    let file_path = std::path::PathBuf::from(&path);
    if !file_path.is_absolute() {
        return Err("Path must be absolute".to_string());
    }

    // Canonicalize to resolve symlinks and prevent traversal (CWE-22).
    let canonical = dunce::canonicalize(&file_path)
        .map_err(|e| format!("Cannot resolve path {}: {}", path, e))?;

    // Restrict to user home directory and common safe locations.
    let home = data_home::user_home();
    let mut allowed_roots: Vec<std::path::PathBuf> = vec![std::path::PathBuf::from(&home)];
    #[cfg(unix)]
    {
        allowed_roots.push(std::path::PathBuf::from("/tmp"));
        allowed_roots.push(std::path::PathBuf::from("/usr/share"));
    }
    #[cfg(windows)]
    {
        if let Ok(temp) = std::env::var("TEMP") {
            allowed_roots.push(std::path::PathBuf::from(temp));
        }
    }
    // If the caller provides an explicit allowed base (e.g. the naia-adk path chosen by
    // the user via the OS dialog), canonicalize it and add it as a trusted root.
    if let Some(base) = allowed_base {
        if !base.is_empty() {
            if let Ok(canonical_base) = dunce::canonicalize(&base) {
                allowed_roots.push(canonical_base);
            }
        }
    }
    if !allowed_roots.iter().any(|root| canonical.starts_with(root)) {
        return Err(format!(
            "Access denied: {} is outside allowed directories",
            path
        ));
    }

    // Block sensitive files even within home directory
    let sensitive_dirs: Vec<std::path::PathBuf> = vec![
        std::path::PathBuf::from(&home).join(".ssh"),
        std::path::PathBuf::from(&home).join(".gnupg"),
        std::path::PathBuf::from(&home).join(".config/naia-os/secrets"),
    ];
    if sensitive_dirs.iter().any(|dir| canonical.starts_with(dir)) {
        return Err(format!(
            "Access denied: {} is in a sensitive directory",
            path
        ));
    }

    let metadata = std::fs::metadata(&file_path)
        .map_err(|e| format!("Failed to read metadata for {}: {}", path, e))?;
    if !metadata.is_file() {
        return Err(format!("Not a file: {}", path));
    }

    // Prevent accidental huge payloads over IPC.
    const MAX_BYTES: u64 = 100 * 1024 * 1024;
    if metadata.len() > MAX_BYTES {
        return Err(format!(
            "File too large: {} bytes (max {} bytes)",
            metadata.len(),
            MAX_BYTES
        ));
    }

    let bytes = std::fs::read(&file_path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
    // Return base64 to avoid JSON number-array serialization (14 MB VRM ??~200 MB JS heap).
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

/// Fetch linked messaging channels for the current user from naia.nextain.io BFF.
/// Returns JSON string: { "channels": [{ "type": "discord", "userId": "..." }] }
#[tauri::command]
async fn fetch_linked_channels(naia_key: String, user_id: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let res = client
        .get("https://naia.nextain.io/api/gateway/linked-channels")
        .header("X-Desktop-Key", &naia_key)
        .header("X-User-Id", &user_id)
        .send()
        .await
        .map_err(|e| format!("linked-channels request failed: {}", e))?;

    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        return Err(format!("linked-channels API error {}: {}", status, body));
    }

    res.text()
        .await
        .map_err(|e| format!("Failed to read response: {}", e))
}

// ?? Gemini Live WebSocket proxy commands ??
// WebKitGTK cannot directly connect to wss://generativelanguage.googleapis.com
// (silent hang). These commands proxy the WebSocket through Rust.






// ?? naia-settings asset commands ?????????????????????????????????????????????

/// List filenames inside `{adk_path}/naia-settings/{subdir}/`.
/// Only whitelisted subdirs are allowed.
#[tauri::command]
async fn list_naia_assets(adk_path: String, subdir: String) -> Result<Vec<String>, String> {
    const ALLOWED: &[&str] = &["vrm-files", "background", "bgm-musics", "nva-files"];
    if !ALLOWED.contains(&subdir.as_str()) {
        return Err(format!("Invalid subdir: {subdir}"));
    }
    let dir = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join(&subdir);
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    // nva-files: list directories (.nva bundles); others: list files.
    let want_dir = subdir == "nva-files";
    let mut entries = vec![];
    if let Ok(dir_entries) = std::fs::read_dir(&dir) {
        for entry in dir_entries.flatten() {
            if entry.path().is_dir() == want_dir {
                if let Some(name) = entry.file_name().to_str() {
                    entries.push(name.to_string());
                }
            }
        }
    }
    entries.sort();
    Ok(entries)
}

/// Resolve a unique destination path inside `dir`. If `name.ext` exists,
/// appends `_1`, `_2`, etc.
fn unique_dest(dir: &std::path::Path, name: &str, ext: &str) -> std::path::PathBuf {
    // `name` already includes the extension for files (e.g. "foo.vrm");
    // ext is only used for building the counter-suffixed fallback name.
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = if ext.is_empty() {
        name.to_string()
    } else {
        name.trim_end_matches(format!(".{ext}").as_str())
            .to_string()
    };
    let mut i = 1;
    loop {
        let c = if ext.is_empty() {
            dir.join(format!("{stem}_{i}"))
        } else {
            dir.join(format!("{stem}_{i}.{ext}"))
        };
        if !c.exists() {
            return c;
        }
        i += 1;
    }
}

/// Extract a .nva ZIP archive to `dest` directory.
///
/// `C:/...` style drive prefixes. `enclosed_name()` only rejects Unix
/// `RootDir`/`ParentDir` components, so on non-Windows targets a drive prefix
/// parses as ordinary components and must be refused explicitly.
fn has_drive_prefix(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Security: every entry name must pass `entry.enclosed_name()` (same pattern
/// as the ADK zip fetch and bundle import paths). Absolute paths (`/...`),
/// drive prefixes (`C:/...`), and parent escapes (`..`) reject the whole
/// archive BEFORE anything is created, so a malicious entry can neither
/// escape `dest` nor leave a partially extracted tree behind.
fn extract_nva_archive<R: std::io::Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    dest: &std::path::Path,
) -> Result<(), String> {
    let mut safe_names: Vec<std::path::PathBuf> = Vec::with_capacity(archive.len());
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if has_drive_prefix(entry.name()) {
            return Err(format!(
                "Refusing unsafe .nva entry: {}",
                entry.name()
            ));
        }
        match entry.enclosed_name() {
            Some(relative) => safe_names.push(relative.to_path_buf()),
            None => {
                return Err(format!(
                    "Refusing unsafe .nva entry: {}",
                    entry.name()
                ));
            }
        }
    }
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let out_path = dest.join(&safe_names[i]);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out_file = std::fs::File::create(&out_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out_file).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn extract_nva_zip(src: &std::path::Path, dest: &std::path::Path) -> Result<String, String> {
    let file = std::fs::File::open(src).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    extract_nva_archive(&mut archive, dest)?;
    Ok(dest
        .to_str()
        .ok_or_else(|| "Invalid destination path".to_string())?
        .to_string())
}

/// Recursively collect `(forward-slash relative name, absolute path)` for every file
/// under `root`, relative to `base`. Separators are normalized to `/` so the produced
/// ZIP is portable: the cascade server (Linux python `zipfile`) reconstructs the
/// `clips/` folder correctly. Backslash entries (PowerShell `Compress-Archive`) flatten
/// on Linux and drop `clips/*` ??a silent 0-byte idle. Matches the nva editor
/// `buildNvaZip()` / cascade `/upload_nva` contract.
fn collect_bundle_files(
    root: &std::path::Path,
    base: &std::path::Path,
    out: &mut Vec<(String, std::path::PathBuf)>,
) -> Result<(), String> {
    for entry in std::fs::read_dir(root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.is_dir() {
            collect_bundle_files(&path, base, out)?;
        } else if path.is_file() {
            let rel = path
                .strip_prefix(base)
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            out.push((rel, path));
        }
    }
    Ok(())
}

/// Zip a local NVA bundle directory in memory (forward-slash entries) and POST it to the
/// remote cascade `POST /upload_nva` (`Content-Type: application/zip`). Mirrors the nva
/// editor `casUpload()` so the shell auto-registers a locally-selected character on a
/// remote server that doesn't have it ??e.g. after a server reboot wipes the `/tmp`
/// extract, the shell re-uploads on the next select. Returns the server-assigned
/// `bundle_id`.
#[tauri::command]
async fn upload_nva_bundle(runtime_url: String, bundle_dir: String) -> Result<String, String> {
    use std::io::Write as _;

    let dir = std::path::PathBuf::from(&bundle_dir);
    if !dir.is_dir() {
        return Err(format!("Bundle dir not found: {bundle_dir}"));
    }
    // Guard: only zip real NVA bundles (must live under naia-settings/nva-files/).
    if !bundle_dir
        .replace('\\', "/")
        .contains("naia-settings/nva-files/")
    {
        return Err("Refusing to zip: not an nva-files bundle path".to_string());
    }

    // Collect files with forward-slash relative names.
    let mut files: Vec<(String, std::path::PathBuf)> = vec![];
    collect_bundle_files(&dir, &dir, &mut files)?;
    if files.is_empty() {
        return Err("Bundle dir is empty".to_string());
    }
    if !files.iter().any(|(n, _)| n == "manifest.json") {
        return Err("Bundle missing manifest.json".to_string());
    }

    // Build the ZIP in memory. Stored (no deflate): webm/png are already compressed, so
    // deflate barely helps, and Stored avoids any compression feature-gate risk.
    let mut cursor = std::io::Cursor::new(Vec::<u8>::new());
    {
        let mut zw = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, path) in &files {
            let bytes = std::fs::read(path).map_err(|e| format!("read {name}: {e}"))?;
            zw.start_file(name.as_str(), opts)
                .map_err(|e| e.to_string())?;
            zw.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        zw.finish().map_err(|e| e.to_string())?;
    }
    let zip_bytes = cursor.into_inner();

    // POST to {runtime_url}/upload_nva. Tailnet (.ts.net) certs are real Let's Encrypt,
    // so rustls trusts them without any danger-accept override.
    let base = runtime_url.trim_end_matches('/');
    let url = format!("{base}/upload_nva");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let res = client
        .post(&url)
        .header("Content-Type", "application/zip")
        .body(zip_bytes)
        .send()
        .await
        .map_err(|e| format!("upload_nva request failed: {e}"))?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("upload_nva HTTP {}: {text}", status.as_u16()));
    }
    // Parse { ok, bundle_id, detail? }.
    let json: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("upload_nva bad JSON: {e} ({text})"))?;
    if json.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        let detail = json
            .get("detail")
            .or_else(|| json.get("error"))
            .and_then(|v| v.as_str())
            .unwrap_or("unknown error");
        return Err(format!("upload_nva rejected: {detail}"));
    }
    Ok(json
        .get("bundle_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

/// Copy a file into `{adk_path}/naia-settings/{subdir}/`. Used by the avatar /
/// background file-import UI (#12). Only whitelisted subdirs + file extensions.
#[tauri::command]
async fn import_naia_asset(
    adk_path: String,
    subdir: String,
    source_path: String,
) -> Result<String, String> {
    const ALLOWED: &[&str] = &["vrm-files", "background", "bgm-musics", "nva-files"];
    if !ALLOWED.contains(&subdir.as_str()) {
        return Err(format!("Invalid subdir: {subdir}"));
    }
    let src = std::path::PathBuf::from(&source_path);

    // nva-files: .nva is a ZIP archive (manifest.json + clips/). Extract it.
    if subdir == "nva-files" {
        if !src.is_file() {
            return Err("Source must be a .nva file for nva-files".to_string());
        }
        let stem = src
            .file_stem()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "Invalid source filename".to_string())?
            .to_string();
        let dest_dir = std::path::PathBuf::from(&adk_path)
            .join("naia-settings")
            .join(&subdir);
        std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
        let dest = unique_dest(&dest_dir, &stem, "");
        extract_nva_zip(&src, &dest)?;
        return Ok(dest
            .to_str()
            .ok_or_else(|| "Invalid destination path".to_string())?
            .to_string());
    }

    let filename = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid source filename".to_string())?
        .to_string();

    // Extension whitelist (prevent arbitrary file drop).
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    let allowed_exts: &[&str] = match subdir.as_str() {
        "vrm-files" => &["vrm"],
        "background" => &["png", "jpg", "jpeg", "webp", "gif", "bmp"],
        "bgm-musics" => &["mp3", "wav", "ogg", "flac", "m4a"],
        _ => return Err(format!("Invalid subdir: {subdir}")),
    };
    if !allowed_exts.contains(&ext.as_str()) {
        return Err(format!("File type '.{ext}' not allowed for {subdir}"));
    }

    let dir = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join(&subdir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = unique_dest(&dir, &filename, &ext);

    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
    Ok(dest
        .to_str()
        .ok_or_else(|| "Invalid destination path".to_string())?
        .to_string())
}

/// Delete a file from `{adk_path}/naia-settings/{subdir}/{filename}` (#13).
/// Refuses path traversal (filename must not contain separators).
#[tauri::command]
async fn delete_naia_asset(
    adk_path: String,
    subdir: String,
    filename: String,
) -> Result<(), String> {
    const ALLOWED: &[&str] = &["vrm-files", "background", "bgm-musics", "nva-files"];
    if !ALLOWED.contains(&subdir.as_str()) {
        return Err(format!("Invalid subdir: {subdir}"));
    }
    if filename.contains('/') || filename.contains('\\') || filename.contains("..") {
        return Err("Invalid filename".to_string());
    }
    let path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join(&subdir)
        .join(&filename);
    if !path.exists() {
        return Err("File not found".to_string());
    }
    // nva-files: remove directory; others: remove file.
    if subdir == "nva-files" {
        std::fs::remove_dir_all(&path).map_err(|e| e.to_string())
    } else {
        std::fs::remove_file(&path).map_err(|e| e.to_string())
    }
}

fn read_naia_settings_file(path: &std::path::Path) -> Result<String, String> {
    match std::fs::read_to_string(path) {
        Ok(config) => Ok(config),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(error.to_string()),
    }
}

/// Read `{adk_path}/naia-settings/config.json`. Returns empty string if not found.
#[tauri::command]
async fn read_naia_config(adk_path: String) -> Result<String, String> {
    let path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join("config.json");
    read_naia_settings_file(&path)
}

fn write_naia_config_atomic(path: &std::path::Path, json: &str) -> Result<(), String> {
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|_| "naia_config_invalid_json".to_string())?;
    if !value.is_object() {
        return Err("naia_config_invalid_json".to_string());
    }
    if std::fs::read_to_string(path).ok()
        .and_then(|existing| serde_json::from_str::<serde_json::Value>(&existing).ok())
        .as_ref() == Some(&value) {
        return Ok(());
    }
    write_owner_only_atomic(path, json.as_bytes())
        .map_err(|_| "naia_config_write_failed".to_string())
}

/// Write `{adk_path}/naia-settings/config.json`.
#[tauri::command]
async fn write_naia_config(adk_path: String, json: String) -> Result<(), String> {
    let dir = std::path::PathBuf::from(&adk_path).join("naia-settings");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    write_naia_config_atomic(&dir.join("config.json"), &json)?;
    // The paired agent treats processing.json as a strict trust boundary for
    // live settings reload. A fresh standalone install has no policies yet,
    // so seed the valid empty policy rather than letting every model change
    // report `loaded=false` until a separate feature happens to create it.
    let processing = dir.join("processing.json");
    if !processing.exists() {
        std::fs::write(
            processing,
            "{\n  \"version\": 1,\n  \"profiles\": [],\n  \"consents\": []\n}\n",
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Read `{adk_path}/naia-settings/ui-config.json` (?뚰겕?ㅽ럹?댁뒪蹂?UI ?뺤껜????VRM/諛곌꼍/BGM).
/// agent 誘몄냼鍮?env ?ㅼ뿼 諛⑹?) ?????꾩슜. config.json(agent ?뚮퉬)怨?遺꾨━(FR-WS.2). ?놁쑝硫?鍮?臾몄옄??
#[tauri::command]
async fn read_naia_ui_config(adk_path: String) -> Result<String, String> {
    let path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join("ui-config.json");
    read_naia_settings_file(&path)
}

/// Write `{adk_path}/naia-settings/ui-config.json` (???꾩슜 ??agent 誘몄냼鍮?.
#[tauri::command]
async fn write_naia_ui_config(adk_path: String, json: String) -> Result<(), String> {
    let dir = std::path::PathBuf::from(&adk_path).join("naia-settings");
    write_naia_config_atomic(&dir.join("ui-config.json"), &json)
}

fn reset_naia_config_files_at(adk: &std::path::Path) -> Result<(), String> {
    if !adk.is_dir() {
        return Err(format!("adk_path is not a directory: {}", adk.display()));
    }
    let settings = adk.join("naia-settings");
    for name in ["config.json", "ui-config.json", "slots-manifest.json"] {
        let path = settings.join(name);
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!("failed to reset {}: {}", path.display(), error));
            }
        }
    }
    Ok(())
}

/// Reset Shell/Agent configuration while preserving user-owned workspace
/// assets, reference voices, and knowledge files.
#[tauri::command]
async fn reset_naia_config_files(adk_path: String) -> Result<(), String> {
    if adk_path.trim().is_empty() {
        return Err("adk_path is empty".to_string());
    }
    // #582 S6b: Reset 은 소유 런타임 정리 경로다. 감독자·Chromium 을 marker 로 회수한다.
    ego_host_bridge::stop_blocking("cleanup(reset)"); // #582 S6c
    ego_host::cleanup_ego_host(std::path::Path::new(&adk_path));
    reset_naia_config_files_at(std::path::Path::new(&adk_path))
}

/// Read `{adk_path}/naia-settings/knowledge.json` (吏???뚯뒪/?ㅼ퐫???ㅼ젙 ?????꾩슜, agent ?쎄린?꾩슜).
/// ?ㅼ젙 遺덇?移?FR-KB-OS.9): ?щ엺??UI 濡쒕쭔 蹂寃? agent ??config-write ?꾧뎄媛 ?놁뼱 紐?諛붽씔?? ?놁쑝硫?鍮?臾몄옄??
#[tauri::command]
async fn read_naia_knowledge_config(adk_path: String) -> Result<String, String> {
    let path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join("knowledge.json");
    if !path.exists() {
        return Ok(String::new());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Write `{adk_path}/naia-settings/knowledge.json` (???꾩슜 ???щ엺???ㅼ젙 UI 濡쒕쭔 蹂寃? FR-KB-OS.5/9).
#[tauri::command]
async fn write_naia_knowledge_config(adk_path: String, json: String) -> Result<(), String> {
    let dir = std::path::PathBuf::from(&adk_path).join("naia-settings");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("knowledge.json"), json).map_err(|e| e.to_string())
}

fn naia_knowledge_kb_path(adk_path: &str, scope: &str) -> std::path::PathBuf {
    use unicode_normalization::UnicodeNormalization;

    let normalized_scope = scope.nfc().collect::<String>();
    std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join("knowledge")
        .join(normalized_scope)
        .join("kb.json")
}

fn is_valid_knowledge_scope(scope: &str) -> bool {
    use unicode_normalization::UnicodeNormalization;

    let normalized = scope.nfc().collect::<String>();
    !normalized.is_empty()
        && normalized.chars().count() <= 128
        && !normalized.starts_with('.')
        && !normalized.contains("..")
        && !normalized.contains(['\0', '/', '\\', '<', '>', ':', '"', '|', '?', '*'])
        && !normalized.ends_with(['.', ' '])
}

/// Read compiled KB at `{adk_path}/naia-settings/knowledge/{scope}/kb.json` (FR-KB-OS.7).
/// scope ??path-traversal 李⑤떒(援щ텇?먃?..` 湲덉?). ?놁쑝硫?鍮?臾몄옄??= 誘몄뺨?뚯씪).
#[tauri::command]
async fn read_naia_knowledge_kb(adk_path: String, scope: String) -> Result<String, String> {
    if !is_valid_knowledge_scope(&scope) {
        return Err("invalid scope".to_string());
    }
    let path = naia_knowledge_kb_path(&adk_path, &scope);
    if !path.exists() {
        return Ok(String::new());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// UC-KNOWLEDGE-COMPILE(FR-KB-OS.8): ?ㅼ젙 吏????"吏湲?而댄뙆?? ??agent `CompileKnowledge` RPC.
/// spawn ??蹂닿???agent gRPC addr 濡?蹂꾨룄 unary ?대씪 connect ???먯씠?꾪듃媛 naia-settings/knowledge.json
/// ???깅줉 ?대뜑 ??kb-compiler compile ??naia-settings/knowledge/<scope>/kb.json. agent 誘멸???= Err(UI 媛 ?뺤쭅 ?쒓린).
#[tauri::command]
async fn compile_knowledge(
    adk_path: String,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    // gRPC addr 異붿텧 ??std Mutex 媛?쒕뒗 await ?〓떒 湲덉?(釉붾줉???댁젣 ??await).
    let addr = {
        let guard = state.agent.lock().map_err(|_| "agent lock".to_string())?;
        guard.as_ref().map(|a| a.grpc_addr.clone())
    };
    let addr = addr.ok_or_else(|| "agent unavailable".to_string())?;
    let mut client = agent_grpc::AgentGrpc::connect(format!("http://{}", addr))
        .await
        .map_err(|e| format!("agent connect ?ㅽ뙣: {}", e))?;
    let r = client
        .compile_knowledge(adk_path)
        .await
        .map_err(|e| format!("compile ?ㅽ뙣: {}", e))?;
    Ok(serde_json::json!({
        "ok": r.ok,
        "scope": r.scope,
        "sourceCount": r.source_count,
        "cardCount": r.card_count,
        "entityCount": r.entity_count,
        "relationCount": r.relation_count,
        "error": r.error,
    }))
}

/// Reload the running Agent from the just-written settings and return an
/// honest memory reload result. During onboarding there may be no Agent yet;
/// the next SetWorkspace call will load the persisted files.
fn ensure_memory_reload_succeeded(memory_error: &str, memory_retained: bool) -> Result<(), String> {
    if memory_error.is_empty() {
        return Ok(());
    }
    Err(format!(
        "agent memory settings reload failed (previous memory retained={}): {}",
        memory_retained, memory_error
    ))
}

#[tauri::command]
async fn reload_agent_settings(
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let addr = {
        let guard = state.agent.lock().map_err(|_| "agent lock".to_string())?;
        guard.as_ref().map(|agent| agent.grpc_addr.clone())
    };
    let Some(addr) = addr else {
        return Ok(serde_json::json!({
            "available": false,
            "memoryReloaded": false,
            "memoryRetained": false,
            "memoryStatus": "next_start",
        }));
    };
    let mut client = agent_grpc::AgentGrpc::connect(format!("http://{}", addr))
        .await
        .map_err(|error| format!("agent settings reload connect failed: {}", error))?;
    let result = client
        .reload_settings()
        .await
        .map_err(|error| format!("agent settings reload failed: {}", error))?;
    ensure_memory_reload_succeeded(&result.memory_error, result.memory_retained)?;
    Ok(serde_json::json!({
        "available": true,
        "loaded": result.loaded,
        "provider": result.provider,
        "model": result.model,
        "memoryReloaded": result.memory_reloaded,
        "memoryRetained": result.memory_retained,
        "memoryStatus": result.memory_status,
    }))
}

/// Activate a freshly persisted Naia login in the live Agent and return only
/// after the expected main LLM is ready. The credential is never logged or
/// written to the plain-text settings file.
#[tauri::command]
async fn activate_naia_llm(
    state: tauri::State<'_, AppState>,
    naia_key: String,
    expected_provider: String,
    expected_model: String,
) -> Result<serde_json::Value, String> {
    if naia_key.trim().is_empty()
        || expected_provider.trim().is_empty()
        || expected_model.trim().is_empty()
    {
        return Err("Naia LLM activation requires a credential, provider, and model".to_string());
    }

    let addr = {
        let guard = state.agent.lock().map_err(|_| "agent lock".to_string())?;
        guard.as_ref().map(|agent| agent.grpc_addr.clone())
    }
    .ok_or_else(|| "Naia LLM activation failed: Agent is not running".to_string())?;

    let endpoint = format!("http://{}", addr);
    let mut last_connect_error = None;
    let mut connected = None;
    for _ in 0..20 {
        match agent_grpc::AgentGrpc::connect(endpoint.clone()).await {
            Ok(client) => {
                connected = Some(client);
                break;
            }
            Err(error) => {
                last_connect_error = Some(error.to_string());
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            }
        }
    }
    let mut client = connected.ok_or_else(|| {
        format!(
            "Naia LLM activation could not connect to Agent: {}",
            last_connect_error.unwrap_or_else(|| "unknown connection error".to_string())
        )
    })?;

    client
        .update_creds(expected_provider.clone(), None, Some(naia_key.clone()))
        .await
        .map_err(|error| format!("Naia credential activation failed: {}", error))?;
    let result = client
        .reload_settings()
        .await
        .map_err(|error| format!("Naia LLM settings reload failed: {}", error))?;
    ensure_memory_reload_succeeded(&result.memory_error, result.memory_retained)?;

    if !result.loaded || result.provider != expected_provider || result.model != expected_model {
        return Err(format!(
            "Naia LLM is not ready: loaded={} provider={}/{} model={}/{}",
            result.loaded, result.provider, expected_provider, result.model, expected_model
        ));
    }

    // ReloadSettings may replace the adapter; replay the credential into that
    // acknowledged snapshot before allowing onboarding/login to finish.
    client
        .update_creds(expected_provider, None, Some(naia_key))
        .await
        .map_err(|error| format!("Naia credential replay after reload failed: {}", error))?;

    Ok(serde_json::json!({
        "available": true,
        "loaded": true,
        "provider": result.provider,
        "model": result.model,
        "llm": "naia",
    }))
}

const JEONJU_COURSE_ALLOWED_FILES: [&str; 2] = ["index.html", "hero.svg"];
const JEONJU_COURSE_TARGET_FILE: &str = "jeonju-discord-course.json";

fn jeonju_course_target_json(workspace_path: &str) -> serde_json::Value {
    serde_json::json!({
        "version": 1,
        "workspacePath": workspace_path,
        "allowedFiles": JEONJU_COURSE_ALLOWED_FILES,
    })
}

fn parse_jeonju_course_target_json(raw: &str) -> Result<serde_json::Value, String> {
    let target: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| "course_target_invalid".to_string())?;
    let object = target
        .as_object()
        .ok_or_else(|| "course_target_invalid".to_string())?;
    let expected_files: Vec<serde_json::Value> = JEONJU_COURSE_ALLOWED_FILES
        .iter()
        .map(|file| serde_json::Value::String((*file).to_string()))
        .collect();
    if object.len() != 3
        || object.get("version") != Some(&serde_json::json!(1))
        || object
            .get("workspacePath")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .is_none()
        || object
            .get("allowedFiles")
            .and_then(serde_json::Value::as_array)
            != Some(&expected_files)
    {
        return Err("course_target_invalid".to_string());
    }
    Ok(target)
}

/// Re-check the explicit Shell-owned target at the native start boundary. The
/// WebView gate is useful guidance, but must not be the only authority for a
/// selected-workspace job.
fn verify_jeonju_course_target_matches_workspace(
    adk_path: &str,
    workspace_path: &str,
) -> Result<(), String> {
    let control_root =
        std::fs::canonicalize(adk_path).map_err(|_| "course_target_not_ready".to_string())?;
    let target_path = control_root
        .join("naia-settings")
        .join(JEONJU_COURSE_TARGET_FILE);
    let raw =
        std::fs::read_to_string(target_path).map_err(|_| "course_target_not_ready".to_string())?;
    let target = parse_jeonju_course_target_json(&raw)?;
    let saved_workspace_path = target
        .get("workspacePath")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "course_target_invalid".to_string())?;
    let saved_root = std::fs::canonicalize(saved_workspace_path)
        .map_err(|_| "course_target_not_ready".to_string())?;
    let requested_root =
        std::fs::canonicalize(workspace_path).map_err(|_| "course_target_not_ready".to_string())?;

    if !saved_root.starts_with(&control_root) || saved_root != requested_root {
        return Err("course_target_not_ready".to_string());
    }
    Ok(())
}

/// Load the host-owned Discord course target. The Agent parses this file again
/// at process start; Shell validates its shape here so the UI never presents a
/// broadened or hand-edited target as ready.
#[tauri::command]
async fn read_jeonju_course_target(adk_path: String) -> Result<String, String> {
    let path = std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join(JEONJU_COURSE_TARGET_FILE);
    if !path.exists() {
        return Ok(String::new());
    }
    let raw = std::fs::read_to_string(path).map_err(|_| "course_target_invalid".to_string())?;
    let target = parse_jeonju_course_target_json(&raw)?;
    serde_json::to_string(&target).map_err(|_| "course_target_invalid".to_string())
}

/// Persist one explicit course Git root under the ADK control root. No chat or
/// Discord payload can choose this path: the fixed two-file boundary is written
/// by Shell only after the target passes the same readiness guard as a job.
#[tauri::command]
async fn write_jeonju_course_target(
    adk_path: String,
    workspace_path: String,
) -> Result<String, String> {
    let control_root =
        std::fs::canonicalize(&adk_path).map_err(|_| "course_target_not_ready".to_string())?;
    let workspace_root = std::fs::canonicalize(&workspace_path)
        .map_err(|_| "course_target_not_ready".to_string())?;
    if !workspace_root.starts_with(&control_root) {
        return Err("course_target_not_ready".to_string());
    }
    verify_jeonju_course_workspace(&workspace_path)
        .map_err(|_| "course_target_not_ready".to_string())?;
    // `canonicalize` returns a Windows extended-length (`\\?\\`) path. Keep
    // that representation for the containment check only; the persisted target
    // is a normal user-selected path that Node/Git and the UI can consume.
    let target = jeonju_course_target_json(workspace_path.trim());
    let json =
        serde_json::to_string_pretty(&target).map_err(|_| "course_target_invalid".to_string())?;
    let settings_dir = control_root.join("naia-settings");
    std::fs::create_dir_all(&settings_dir).map_err(|_| "course_target_not_ready".to_string())?;
    std::fs::write(settings_dir.join(JEONJU_COURSE_TARGET_FILE), json)
        .map_err(|_| "course_target_not_ready".to_string())?;
    serde_json::to_string(&target).map_err(|_| "course_target_invalid".to_string())
}

fn coding_job_to_shell_value(job: agent_grpc::pb::CodingJob) -> Result<serde_json::Value, String> {
    use agent_grpc::pb::{CodingJobExecutionMode, CodingJobState};

    let state = match CodingJobState::try_from(job.state).ok() {
        Some(CodingJobState::Queued) => "queued",
        Some(CodingJobState::Running) => "running",
        Some(CodingJobState::Cancelling) => "cancelling",
        Some(CodingJobState::Cancelled) => "cancelled",
        Some(CodingJobState::Completed) => "completed",
        Some(CodingJobState::Failed) => "failed",
        _ => return Err("coding worker returned an invalid state".to_string()),
    };
    let execution_mode = match CodingJobExecutionMode::try_from(job.execution_mode).ok() {
        Some(CodingJobExecutionMode::IsolatedWorktree) => "isolated_worktree",
        Some(CodingJobExecutionMode::SelectedWorkspace) => "selected_workspace",
        _ => return Err("coding worker returned an invalid execution mode".to_string()),
    };
    let expected_course_files: Vec<String> = JEONJU_COURSE_ALLOWED_FILES
        .iter()
        .map(|file| (*file).to_string())
        .collect();
    if (execution_mode == "isolated_worktree" && !job.allowed_files.is_empty())
        || (execution_mode == "selected_workspace" && job.allowed_files != expected_course_files)
    {
        return Err("coding worker returned an invalid course boundary".to_string());
    }
    Ok(serde_json::json!({
        "id": job.job_id,
        "provider": "codex",
        "worktree": job.worktree_path,
        "task": job.task,
        "state": state,
        "updatedAt": job.updated_at,
        "resumable": job.resumable,
        "executionMode": execution_mode,
        "allowedFiles": job.allowed_files,
        "verificationSummary": job.verification_summary,
    }))
}

fn course_git_output(workspace_path: &str, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    command.arg("-C").arg(workspace_path).args(args);
    platform::hide_console(&mut command);
    let output = command
        .output()
        .map_err(|_| "course_workspace_not_ready".to_string())?;
    if !output.status.success() {
        return Err("course_workspace_not_ready".to_string());
    }
    String::from_utf8(output.stdout)
        .map(|text| text.trim().to_string())
        .map_err(|_| "course_workspace_not_ready".to_string())
}

/// Course mode is a deliberate exception to isolated workers. The Agent repeats
/// this guard, but Shell rejects an unready folder before opening an RPC session.
fn verify_jeonju_course_workspace(workspace_path: &str) -> Result<(), String> {
    let selected = std::fs::canonicalize(workspace_path)
        .map_err(|_| "course_workspace_not_ready".to_string())?;
    let git_root = course_git_output(workspace_path, &["rev-parse", "--show-toplevel"])?;
    let root =
        std::fs::canonicalize(git_root).map_err(|_| "course_workspace_not_ready".to_string())?;
    if selected != root
        || !course_git_output(workspace_path, &["status", "--porcelain"])?.is_empty()
        || course_git_output(workspace_path, &["config", "--get", "remote.origin.url"])?.is_empty()
    {
        return Err("course_workspace_not_ready".to_string());
    }
    Ok(())
}

fn coding_job_grpc_addr(state: &AppState) -> Result<String, String> {
    let guard = state.agent.lock().map_err(|_| "agent lock".to_string())?;
    guard
        .as_ref()
        .map(|agent| agent.grpc_addr.clone())
        .ok_or_else(|| "coding worker service is not connected".to_string())
}

/// Creates an Agent-owned isolated worker, or the reviewed Jeonju course worker.
/// The only selected-workspace boundary is this fixed two-file preset.
#[tauri::command]
async fn start_coding_job(
    workspace_path: String,
    task: String,
    course_preset: bool,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let (execution_mode, allowed_files) = if course_preset {
        verify_jeonju_course_target_matches_workspace(&current_adk_path()?, &workspace_path)?;
        verify_jeonju_course_workspace(&workspace_path)?;
        (
            agent_grpc::pb::CodingJobExecutionMode::SelectedWorkspace as i32,
            JEONJU_COURSE_ALLOWED_FILES
                .iter()
                .map(|file| (*file).to_string())
                .collect(),
        )
    } else {
        (
            agent_grpc::pb::CodingJobExecutionMode::IsolatedWorktree as i32,
            Vec::new(),
        )
    };
    let addr = coding_job_grpc_addr(&state)?;
    let mut client = agent_grpc::AgentGrpc::connect(format!("http://{}", addr))
        .await
        .map_err(|_| "coding worker service is not connected".to_string())?;
    let job = client
        .start_coding_job(workspace_path, task, execution_mode, allowed_files)
        .await
        .map_err(|_| "coding worker request could not be completed".to_string())?;
    coding_job_to_shell_value(job)
}

#[tauri::command]
async fn list_coding_jobs(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let addr = coding_job_grpc_addr(&state)?;
    let mut client = agent_grpc::AgentGrpc::connect(format!("http://{}", addr))
        .await
        .map_err(|_| "coding worker service is not connected".to_string())?;
    client
        .list_coding_jobs()
        .await
        .map_err(|_| "coding worker request could not be completed".to_string())?
        .into_iter()
        .map(coding_job_to_shell_value)
        .collect()
}

#[tauri::command]
async fn cancel_coding_job(
    job_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let addr = coding_job_grpc_addr(&state)?;
    let mut client = agent_grpc::AgentGrpc::connect(format!("http://{}", addr))
        .await
        .map_err(|_| "coding worker service is not connected".to_string())?;
    coding_job_to_shell_value(
        client
            .cancel_coding_job(job_id)
            .await
            .map_err(|_| "coding worker request could not be completed".to_string())?,
    )
}

#[tauri::command]
async fn resume_coding_job(
    job_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let addr = coding_job_grpc_addr(&state)?;
    let mut client = agent_grpc::AgentGrpc::connect(format!("http://{}", addr))
        .await
        .map_err(|_| "coding worker service is not connected".to_string())?;
    coding_job_to_shell_value(
        client
            .resume_coding_job(job_id)
            .await
            .map_err(|_| "coding worker request could not be completed".to_string())?,
    )
}

// ?? ???transcript read(FR-CONV.3) ?????????????????????????????????????????????
// `{adk_path}/conversations/` = agent(?꾨몢??媛 append ?섎뒗 verbatim ??붾줉(?고????곗씠??. **content ?⑥씪 writer = agent**;
// shell ? read + delete(?몄뀡 lifecycle 愿由? UI ??젣踰꾪듉)留???content append/?섏젙 ???? agent 遺??二쎌쓬?먮룄 ?뚯씪 吏곸젒
// read(E1, brain-body-environment). 二쎌? 寃뚯씠?몄썾??directToolCall ?泥? (delete-以?active-append race = ?몄뀡 ?ъ깮??wart,
// Phase1 ?덉슜: 理쒖븙????젣 ?몄뀡??洹??대쭔 媛뽮퀬 ?щ벑?? ?먯긽 ?꾨떂.)

fn conversations_dir(adk_path: &str) -> std::path::PathBuf {
    std::path::PathBuf::from(adk_path).join("conversations")
}

/// sessionId ???덉쟾 ?뚯씪紐?踰좎씠??traversal쨌寃쎈줈 ?몄젥??李⑤떒; agent conversation-log sessionFileName 怨??숉삎).
/// ?곸닽??`_`/`-` ??移섑솚, ?좏뻾 `_`/`.` ?쒓굅, 128 cap. 鍮?鍮꾩젙??= "default".
/// ?좑툘 ?쒓퀎: ?꾨? 鍮?ASCII(?쒖닔 ?쒓? ?? sessionId ??移섑솚 ??鍮???"default" ?⑸쪟. ??client localSessionId ??
///    ASCII(`chat-<ts>-<rand>`, stores/chat.ts)??誘몃컻?? 鍮?ASCII ?ㅼ쨷 client ?꾩엯 ??hash ?대갚 ?꾩슂(Phase2).
fn safe_session_base(session_id: &str) -> String {
    let mapped: String = session_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let base: String = mapped
        .trim_start_matches(|c| c == '_' || c == '.')
        .chars()
        .take(128)
        .collect();
    if base.is_empty() {
        "default".to_string()
    } else {
        base
    }
}

/// ?몄뀡 transcript ?뚯씪 ?ш린 ?곹븳(蹂묐━???뚯씪??list/read ??IPC쨌硫붾え由щ? ??＜?쒗궎??寃?李⑤떒; ?곷???由щ럭 MED).
/// text ??붾줉 ?꾩떎 ?곹븳(?섏쿇 ??????MB) ?⑥뵮 ?? writer=?좊ː agent ???꾪삊? ??쑝??諛⑹뼱?ъ링(read_local_binary ? ?숉삎).
const MAX_CONV_BYTES: u64 = 16 * 1024 * 1024;

/// List conversation sessions in `{adk_path}/conversations/`.
/// Returns JSON `{"sessions":[{key,label,messageCount,createdAt,updatedAt}]}` (updatedAt desc). Read-only(FR-CONV.3).
#[tauri::command]
async fn list_conversations(adk_path: String) -> Result<String, String> {
    let dir = conversations_dir(&adk_path);
    if !dir.is_dir() {
        return Ok("{\"sessions\":[]}".to_string());
    }
    let mut sessions: Vec<serde_json::Value> = vec![];
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let stem = match path.file_stem().and_then(|s| s.to_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            // 蹂묐━???ш린 ?뚯씪 = ?꾩껜 ?뚯떛 skip(硫붾え由???＜ 李⑤떒, ?곷???由щ럭 MED). mtime degraded ?뷀듃由щ줈 ?몄텧(?④린吏 ?딆쓬).
            if entry
                .metadata()
                .map(|m| m.len() > MAX_CONV_BYTES)
                .unwrap_or(false)
            {
                let updated = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                sessions.push(serde_json::json!({
                    "key": stem, "label": "", "messageCount": 0, "createdAt": updated, "updatedAt": updated,
                }));
                continue;
            }
            let content = match std::fs::read_to_string(&path) {
                Ok(c) => c,
                Err(_) => continue,
            };
            let lines: Vec<&str> = content.lines().filter(|l| !l.trim().is_empty()).collect();
            if lines.is_empty() {
                continue;
            }
            let parse_ts = |line: &str| -> u64 {
                serde_json::from_str::<serde_json::Value>(line)
                    .ok()
                    .and_then(|v| v.get("timestamp").and_then(serde_json::Value::as_u64))
                    .unwrap_or(0)
            };
            let created = parse_ts(lines[0]);
            let updated = parse_ts(lines[lines.len() - 1]).max(created);
            let label = lines
                .iter()
                .find_map(|l| {
                    let v = serde_json::from_str::<serde_json::Value>(l).ok()?;
                    if v.get("role").and_then(|r| r.as_str()) == Some("user") {
                        Some(
                            v.get("content")
                                .and_then(|c| c.as_str())
                                .unwrap_or("")
                                .chars()
                                .take(40)
                                .collect::<String>(),
                        )
                    } else {
                        None
                    }
                })
                .unwrap_or_default();
            sessions.push(serde_json::json!({
                "key": stem,
                "label": label,
                "messageCount": lines.len(),
                "createdAt": created,
                "updatedAt": updated,
            }));
        }
    }
    sessions.sort_by(|a, b| {
        b.get("updatedAt")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0)
            .cmp(
                &a.get("updatedAt")
                    .and_then(serde_json::Value::as_u64)
                    .unwrap_or(0),
            )
    });
    Ok(serde_json::json!({ "sessions": sessions }).to_string())
}

/// Read a conversation's raw JSONL (`{adk_path}/conversations/{session}.jsonl`). Empty string if absent. Read-only(FR-CONV.3).
#[tauri::command]
async fn read_conversation(adk_path: String, session_id: String) -> Result<String, String> {
    let file =
        conversations_dir(&adk_path).join(format!("{}.jsonl", safe_session_base(&session_id)));
    if !file.exists() {
        return Ok(String::new());
    }
    // 蹂묐━???ш린 IPC payload 李⑤떒(?곷???由щ럭 MED) ??read_local_binary ??MAX_BYTES 媛?쒖? ?숉삎.
    if let Ok(meta) = std::fs::metadata(&file) {
        if meta.len() > MAX_CONV_BYTES {
            return Err(format!(
                "transcript too large: {} bytes (max {})",
                meta.len(),
                MAX_CONV_BYTES
            ));
        }
    }
    std::fs::read_to_string(&file).map_err(|e| e.to_string())
}

/// Delete a conversation session file. session_id sanitized(traversal 李⑤떒).
#[tauri::command]
async fn delete_conversation(adk_path: String, session_id: String) -> Result<(), String> {
    let file =
        conversations_dir(&adk_path).join(format!("{}.jsonl", safe_session_base(&session_id)));
    if file.exists() {
        std::fs::remove_file(&file).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod conversation_path_tests {
    use super::safe_session_base;
    // 蹂댁븞 寃쎄퀎(traversal/delete) Rust ?⑥쐞 而ㅻ쾭 ??agent sessionFileName contract ? cross-port ?숈튂(?곷???由щ럭 MED).
    #[test]
    fn traversal_neutralized() {
        assert_eq!(safe_session_base("../../etc/passwd"), "etc_passwd");
        assert_eq!(safe_session_base("..\\..\\windows"), "windows");
        assert_eq!(safe_session_base("/etc/passwd"), "etc_passwd");
        assert_eq!(safe_session_base("a/b\\c"), "a_b_c");
    }
    #[test]
    fn empty_and_abnormal_to_default() {
        assert_eq!(safe_session_base(""), "default");
        assert_eq!(safe_session_base("___"), "default");
        assert_eq!(safe_session_base(".."), "default");
    }
    #[test]
    fn normal_preserved_and_capped() {
        assert_eq!(safe_session_base("chat-123_abc"), "chat-123_abc");
        assert_eq!(safe_session_base(&"x".repeat(500)).chars().count(), 128);
    }
}

#[cfg(test)]
mod conversation_io_tests {
    // ???뚯씪?쒖뒪???듯빀 ??list/read/delete_conversation ??agent-format jsonl ?ㅽ뙆?쇱뿉 ????ㅽ뻾(FR-CONV.3/4).
    use super::{delete_conversation, list_conversations, read_conversation};
    use std::fs;
    use std::path::PathBuf;

    fn temp_adk(tag: &str) -> PathBuf {
        let mut d = std::env::temp_dir();
        d.push(format!("naia-conv-it-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("conversations")).unwrap();
        d
    }
    fn write_jsonl(adk: &PathBuf, name: &str, lines: &[&str]) {
        fs::write(
            adk.join("conversations").join(name),
            format!("{}\n", lines.join("\n")),
        )
        .unwrap();
    }

    #[tokio::test]
    async fn list_read_delete_roundtrip() {
        let adk = temp_adk("rd");
        // agent conversation-log-store ? ?숈씪 ?щ㎎(user/assistant + timestamp)
        write_jsonl(
            &adk,
            "chat-1.jsonl",
            &[
                r#"{"role":"user","content":"?덈뀞","timestamp":1000}"#,
                r#"{"role":"assistant","content":"諛섍??뚯슂","timestamp":1001}"#,
            ],
        );
        write_jsonl(
            &adk,
            "chat-2.jsonl",
            &[
                r#"{"role":"user","content":"?좎뵪","timestamp":2000}"#,
                r#"{"role":"assistant","content":"留묒쓬","timestamp":2001}"#,
            ],
        );
        let adk_s = adk.to_str().unwrap().to_string();

        // list: 2 ?몄뀡, updatedAt desc(chat-2 癒쇱?), label=泥?user content, messageCount=2
        let v: serde_json::Value =
            serde_json::from_str(&list_conversations(adk_s.clone()).await.unwrap()).unwrap();
        let sessions = v["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0]["key"], "chat-2");
        assert_eq!(sessions[0]["label"], "?좎뵪");
        assert_eq!(sessions[0]["messageCount"], 2);

        // read: raw jsonl 洹몃?濡?
        let raw = read_conversation(adk_s.clone(), "chat-1".into())
            .await
            .unwrap();
        assert!(raw.contains("?덈뀞") && raw.contains("諛섍??뚯슂"));

        // read traversal: sanitize ??conversations 諛??묎렐 遺덇?(遺??= 鍮덈Ц?먯뿴)
        assert_eq!(
            read_conversation(adk_s.clone(), "../../naia-settings/config".into())
                .await
                .unwrap(),
            ""
        );

        // delete: chat-1 ??list 1媛?
        delete_conversation(adk_s.clone(), "chat-1".into())
            .await
            .unwrap();
        assert!(!adk.join("conversations").join("chat-1.jsonl").exists());
        let after: serde_json::Value =
            serde_json::from_str(&list_conversations(adk_s.clone()).await.unwrap()).unwrap();
        assert_eq!(after["sessions"].as_array().unwrap().len(), 1);

        // delete traversal: conversations 諛??뚯씪???덈? ??吏?(蹂댁븞 ?듭떖)
        fs::write(adk.join("outside.txt"), "secret").unwrap();
        let _ = delete_conversation(adk_s.clone(), "../outside".into()).await;
        assert!(
            adk.join("outside.txt").exists(),
            "traversal delete must not remove files outside conversations"
        );

        let _ = fs::remove_dir_all(&adk);
    }

    #[tokio::test]
    async fn empty_and_missing() {
        let adk = temp_adk("empty");
        let adk_s = adk.to_str().unwrap().to_string();
        assert_eq!(
            list_conversations(adk_s.clone()).await.unwrap(),
            "{\"sessions\":[]}"
        );
        assert_eq!(
            read_conversation(adk_s.clone(), "nope".into())
                .await
                .unwrap(),
            ""
        );
        assert!(delete_conversation(adk_s.clone(), "nope".into())
            .await
            .is_ok());
        let _ = fs::remove_dir_all(&adk);
    }
}

/// Write an API key to naia-agent's OS keychain storage.
///
/// Mirrors naia-agent's `keychainSet()` so the standalone agent can read back
/// credentials that naia-os saved ??without requiring a separate `naia-agent login` run.
///
/// Storage layout (same as naia-agent):
///   Windows : `{adk_path}/naia-settings/.keys/{env_key}.dpapi`  (DPAPI-encrypted)
///   macOS   : OS Keychain via `security` CLI
///   Linux   : Secret Service via `secret-tool`
/// Also updates the credentials manifest at `{adk_path}/naia-settings/credentials`.
#[tauri::command]
async fn write_agent_key(adk_path: String, env_key: String, value: String) -> Result<(), String> {
    if !distribution::detect_current_channel().allows_keychain_cli_spawn() {
        log_verbose("[Naia] MAS App Sandbox: skipping write_agent_key external keychain CLI spawn");
        return Ok(());
    }
    let value = zeroize::Zeroizing::new(value);
    #[cfg(not(target_os = "macos"))]
    use std::io::Write as _;
    use std::path::PathBuf;

    if adk_path.is_empty() || env_key.is_empty() {
        return Err("adk_path and env_key must not be empty".to_string());
    }
    // Basic safety: env_key must be alphanumeric + underscore only.
    if !env_key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(format!("invalid env_key: {env_key}"));
    }

    let settings_dir = PathBuf::from(&adk_path).join("naia-settings");
    let keys_dir = settings_dir.join(".keys");
    std::fs::create_dir_all(&keys_dir).map_err(|e| e.to_string())?;

    // ?? Platform keychain write ??????????????????????????????????????????????
    #[cfg(target_os = "windows")]
    {
        // DPAPI (CurrentUser scope) via PowerShell ??same script as naia-agent keychainSet.
        let out_file = keys_dir.join(format!("{env_key}.dpapi"));
        // Escape for PowerShell single-quoted string: ' ??'' and \ ??\\
        let out_path = out_file
            .to_string_lossy()
            .replace('\'', "''")
            .replace('\\', "\\\\");
        let script = format!(
            "Add-Type -AssemblyName System.Security; \
             $v = [Console]::In.ReadLine(); \
             $b = [System.Text.Encoding]::UTF8.GetBytes($v); \
             $e = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, \
               [System.Security.Cryptography.DataProtectionScope]::CurrentUser); \
             [System.IO.File]::WriteAllBytes('{out_path}', $e)"
        );
        let mut ps_cmd = std::process::Command::new("powershell");
        ps_cmd
            .args(["-NonInteractive", "-Command", &script])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        platform::hide_console(&mut ps_cmd);
        let mut child = ps_cmd
            .spawn()
            .map_err(|e| format!("powershell spawn failed: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(value.as_bytes())
                .map_err(|e| e.to_string())?;
            drop(stdin);
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("DPAPI encrypt failed (exit {status})"));
        }
    }

    #[cfg(target_os = "macos")]
    {
        // macOS Keychain ??same service name as naia-agent ("naia-agent").
        let mut child = std::process::Command::new("security")
            .args([
                "add-generic-password",
                "-a",
                &env_key,
                "-s",
                "naia-agent",
                "-U", // update if exists
                "-w", // final flag prompts on stdin; never expose the token in argv
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("security CLI failed: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(value.as_bytes())
                .and_then(|_| stdin.write_all(b"\n"))
                .map_err(|e| format!("security stdin failed: {e}"))?;
        }
        let status = child
            .wait()
            .map_err(|e| format!("security CLI wait failed: {e}"))?;
        if !status.success() {
            return Err(format!("macOS Keychain write failed (exit {status})"));
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        // Linux Secret Service via secret-tool.
        let status = std::process::Command::new("secret-tool")
            .args([
                "store",
                "--label",
                &format!("naia-agent:{env_key}"),
                "service",
                "naia-agent",
                "account",
                &env_key,
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .and_then(|mut c| {
                if let Some(mut s) = c.stdin.take() {
                    let _ = s.write_all(value.as_bytes());
                }
                c.wait()
            })
            .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "secret_tool_missing: 비밀 저장소 도구가 없어 저장하지 못했어요. libsecret-tools를 설치하고 다시 시도해 주세요.".to_string() } else { "secret_store_failed: 비밀 저장소에 저장하지 못했어요. 시스템 비밀 저장소 잠금을 풀고 다시 시도해 주세요.".to_string() })?;
        if !status.success() {
            return Err("secret_store_failed: 비밀 저장소에 저장하지 못했어요. 시스템 비밀 저장소 잠금을 풀고 다시 시도해 주세요.".to_string());
        }
    }

    // ?? Update credentials manifest ?????????????????????????????????????????
    // Same format as naia-agent: { "keys": ["ENV_KEY_1", ...] }
    let creds_path = settings_dir.join("credentials");
    let existing: Vec<String> = std::fs::read_to_string(&creds_path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("keys").and_then(|k| k.as_array()).cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_owned()))
                .collect()
        })
        .unwrap_or_default();

    if !existing.contains(&env_key) {
        let mut keys = existing;
        keys.push(env_key.clone());
        let manifest = serde_json::json!({ "keys": keys });
        std::fs::write(
            &creds_path,
            serde_json::to_string_pretty(&manifest).unwrap() + "\n",
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

async fn remove_agent_key(adk_path: &str, env_key: &str) -> Result<(), String> {
    if !distribution::detect_current_channel().allows_keychain_cli_spawn() {
        log_verbose("[Naia] MAS App Sandbox: skipping remove_agent_key external keychain CLI spawn");
        return Ok(());
    }
    let settings_dir = std::path::PathBuf::from(adk_path).join("naia-settings");
    #[cfg(target_os = "windows")]
    {
        let path = settings_dir.join(".keys").join(format!("{env_key}.dpapi"));
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("DPAPI delete failed: {error}")),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("security")
            .args(["delete-generic-password", "-a", env_key, "-s", "naia-agent"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|error| format!("security CLI failed: {error}"))?;
        if !status.success() {
            return Err("macOS Keychain delete failed".to_string());
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let status = std::process::Command::new("secret-tool")
            .args(["clear", "service", "naia-agent", "account", env_key])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|error| format!("secret-tool failed: {error}"))?;
        if !status.success() {
            return Err("Linux Secret Service delete failed".to_string());
        }
    }
    let credentials = settings_dir.join("credentials");
    let keys = std::fs::read_to_string(&credentials)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.get("keys").and_then(|keys| keys.as_array()).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|value| value.as_str().map(str::to_string))
        .filter(|key| key != env_key)
        .collect::<Vec<_>>();
    write_owner_only_atomic(
        &credentials,
        &(serde_json::to_vec_pretty(&serde_json::json!({ "keys": keys }))
            .map_err(|_| "credentials_manifest_invalid".to_string())?),
    )
}

/// ??λ맂 ??*議댁옱 ?щ?*留?蹂닿퀬?쒕떎(媛믪? ?덈? 諛섑솚 ??????鍮꾨???webview 濡??섏씫吏 ?딅뒗?? 蹂댁븞).
/// 洹쇨굅 = write_agent_key 媛 ?좎??섎뒗 鍮꾨?-?꾨땶 留ㅻ땲?섏뒪??`{adk}/naia-settings/credentials` = {keys:[env_key??}.
/// ??Settings 媛 ???낅젰???`*****`(??λ맖)濡?留덉뒪???쒓린?섎뒗 ???ъ슜.
#[tauri::command]
fn agent_key_exists(adk_path: String, env_key: String) -> Result<bool, String> {
    if adk_path.is_empty() || env_key.is_empty() {
        return Ok(false);
    }
    let creds_path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join("credentials");
    let keys: Vec<String> = std::fs::read_to_string(&creds_path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("keys").and_then(|k| k.as_array()).cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_owned()))
                .collect()
        })
        .unwrap_or_default();
    Ok(keys.contains(&env_key))
}

/// Check whether `{adk_path}/naia-settings/` already exists.
#[tauri::command]
async fn check_naia_settings(adk_path: String) -> bool {
    std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .is_dir()
}

/// Inspect the ADK directory and report its state so the UI can branch
/// correctly (avoid the "Directory is not empty" raw error path).
///
/// Returns one of:
/// - `"missing"`         ??path empty / does not exist / not a directory
/// - `"has_settings"`    ??`naia-settings/` subdir present (full ADK)
/// - `"has_other_files"` ??non-empty directory but no `naia-settings/`
/// - `"empty"`           ??directory exists and is empty (clone target)
#[tauri::command]
async fn inspect_adk_dir(adk_path: String) -> String {
    if adk_path.is_empty() {
        return "missing".to_string();
    }
    let dir = std::path::PathBuf::from(&adk_path);
    if !dir.exists() || !dir.is_dir() {
        return "missing".to_string();
    }
    if dir.join("naia-settings").is_dir() {
        return "has_settings".to_string();
    }
    let non_empty = dir
        .read_dir()
        .map(|mut d| d.next().is_some())
        .unwrap_or(false);
    if non_empty {
        "has_other_files".to_string()
    } else {
        "empty".to_string()
    }
}

/// Create `{adk_path}/naia-settings/` and standard subdirectories.
#[tauri::command]
async fn init_naia_settings(adk_path: String) -> Result<(), String> {
    if adk_path.is_empty() {
        return Err("adk_path is empty".to_string());
    }
    let base = std::path::PathBuf::from(&adk_path).join("naia-settings");
    // Visible asset dirs
    for subdir in &["vrm-files", "background", "bgm-musics"] {
        std::fs::create_dir_all(base.join(subdir))
            .map_err(|e| format!("Failed to create {subdir}: {e}"))?;
    }
    // Hidden user-data dirs (dot-prefix keeps them out of file browsers)
    for subdir in &[".sessions", ".memory", ".identity", ".models"] {
        std::fs::create_dir_all(base.join(subdir))
            .map_err(|e| format!("Failed to create {subdir}: {e}"))?;
    }
    Ok(())
}

/// Write `~/.naia/adk-path` so naia-agent can discover the naia-settings
/// directory. When the path changes, restart the already-running agent so a
/// clean first install does not remain bound to the empty pre-setup workspace.
/// Called by setAdkPath() in adk-store.ts whenever the user sets or changes
/// their workspace path.
fn naia_path_cache_target(
    home: std::path::PathBuf,
    native_e2e: bool,
) -> Option<std::path::PathBuf> {
    (!native_e2e).then(|| data_home::child_of(&home, DataHomeChild::AdkPath))
}

/// Read only the selected data home's pointer. Missing means setup, never fallback.
#[tauri::command]
fn read_naia_path_cache() -> Result<Option<String>, String> {
    if debug_e2e_enabled() { return Ok(spawn_adk_path_snapshot()); }
    let home = data_home::user_home_path().ok_or("Cannot determine home directory")?;
    let path = data_home::child_of(&home, DataHomeChild::AdkPath);
    match std::fs::read_to_string(path) {
        Ok(value) => Ok(Some(value.trim().to_string()).filter(|v| !v.is_empty())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn naia_path_cache_changed(cache_path: &std::path::Path, adk_path: &str) -> bool {
    std::fs::read_to_string(cache_path)
        .map(|cached| cached.trim_end_matches(['\r', '\n']) != adk_path)
        .unwrap_or(true)
}

#[tauri::command]
async fn write_naia_path_cache(
    adk_path: String,
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    audit_state: tauri::State<'_, AuditState>,
) -> Result<(), String> {
    with_discord_lifecycle(&state.discord_lifecycle, || {
        ensure_agent_relaunch_not_pending(&state)?;
        if adk_path.is_empty() {
            return Err("adk_path is empty".to_string());
        }
        let home = data_home::user_home_path()
            .ok_or_else(|| "Cannot determine home directory".to_string())?;
        // Native E2E owns its workspace through NAIA_E2E_ADK_PATH. Never let
        // a disposable test run overwrite the real user's next-start cache.
        let Some(cache_path) = naia_path_cache_target(home, debug_e2e_enabled()) else {
            // The file write is skipped, but the in-memory startup scope must
            // still bind: without it every scoped startup IPC (creds_update,
            // …) is rejected as "not bound to an ADK" for the whole E2E run.
            state.startup_messages.lock().unwrap().set_scope(&adk_path)?;
            return Ok(());
        };
        let changed = naia_path_cache_changed(&cache_path, &adk_path);
        let embedded_agent_allowed =
            distribution::detect_current_channel().allows_embedded_agent_and_bgm();
        if changed && embedded_agent_allowed {
            // Reserve before mutating either native or in-memory scope. A
            // debounce rejection must leave the old path/process/cache
            // coherent rather than exposing B while A is still running.
            reserve_agent_restart(&state)?;
        }
        let previous_native_path = std::fs::read_to_string(&cache_path).ok();
        let previous_startup_cache = state.startup_messages.lock().unwrap().clone();
        let naia_dir = cache_path
            .parent()
            .ok_or_else(|| "Cannot determine Naia cache directory".to_string())?;
        std::fs::create_dir_all(naia_dir).map_err(|e| e.to_string())?;
        if changed { std::fs::write(&cache_path, &adk_path).map_err(|e| e.to_string())?; }

        // Bind the in-memory replay cache before any replacement agent can be
        // published. The same lifecycle lock covers the native cache write,
        // scope transition, and the restart below.
        {
            let mut startup_guard = state.startup_messages.lock().unwrap();
            startup_guard.set_scope(&adk_path)?;
        }

        if let Err(err) = mas_adk_ipc::persist_mas_adk_bookmark(&app_handle, &adk_path) {
            log_verbose(&format!(
                "[Naia] MAS security-scoped bookmark save skipped/failed: {err}"
            ));
        }

        if !embedded_agent_allowed {
            log_verbose("[Naia] MAS App Sandbox: skipping agent-core restart in write_naia_path_cache");
            return Ok(());
        }

        // `changed` is based on the native path file. The in-memory cache
        // starts unbound during the first setAdkPath call, so scope
        // initialization alone must not cause an unnecessary restart on every
        // app boot. When the native path changes, keep scope transition,
        // process publication, replay, and the workspace marker in this same
        // lifecycle critical section.
        if changed {
            log_both("[Naia] Restarting agent-core for ADK workspace...");
            if let Err(error) = restart_agent_process_unlocked(&state, &app_handle, &audit_state.db)
            {
                *state.startup_messages.lock().unwrap() = previous_startup_cache;
                let restore_result = match previous_native_path {
                    Some(previous) => {
                        std::fs::write(&cache_path, previous)
                    }
                    None => {
                        match std::fs::remove_file(&cache_path) {
                            Ok(()) => Ok(()),
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                            Err(error) => Err(error),
                        }
                    }
                };
                if let Err(restore_error) = restore_result {
                    return Err(format!(
                        "{error}; failed to restore previous ADK path cache: {restore_error}"
                    ));
                }
                return Err(error);
            }
            send_to_agent_without_restart(&state, r#"{"type":"set_workspace"}"#)?;
        }
        Ok(())
    })
}

fn clear_naia_path_cache_file(cache_path: Option<std::path::PathBuf>) -> Result<(), String> {
    let Some(cache_path) = cache_path else {
        return Ok(());
    };
    match std::fs::remove_file(cache_path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

/// Forget the selected workspace without deleting the workspace itself.
/// The UI relaunches immediately afterward and returns to ADK setup.
#[tauri::command]
async fn clear_naia_path_cache(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let home =
        data_home::user_home_path().ok_or_else(|| "Cannot determine home directory".to_string())?;
    with_discord_lifecycle(&state.discord_lifecycle, || {
        let result = clear_naia_path_cache_file(naia_path_cache_target(home, debug_e2e_enabled()));
        if result.is_ok() {
            state.startup_messages.lock().unwrap().clear_scope();
        }
        result
    })
}

fn naia_ref_audio_path(adk_path: &str) -> Result<std::path::PathBuf, String> {
    if adk_path.trim().is_empty() {
        return Err("adk_path is empty".to_string());
    }
    Ok(std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join("voice")
        .join("ref-audio.wav"))
}

/// Persist the user's local reference voice inside the selected ADK workspace.
#[tauri::command]
async fn write_naia_ref_audio(adk_path: String, bytes: Vec<u8>) -> Result<(), String> {
    let path = naia_ref_audio_path(&adk_path)?;
    let parent = path
        .parent()
        .ok_or_else(|| "Cannot determine reference audio directory".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

/// Read the selected workspace's local reference voice, if present.
#[tauri::command]
async fn read_naia_ref_audio(adk_path: String) -> Result<Option<Vec<u8>>, String> {
    let path = naia_ref_audio_path(&adk_path)?;
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// Remove only the selected workspace's local reference voice.
#[tauri::command]
async fn delete_naia_ref_audio(adk_path: String) -> Result<(), String> {
    let path = naia_ref_audio_path(&adk_path)?;
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

/// Copy bundled default assets (vrm-files, background, bgm-musics) from the app's
/// resource directory into `{adk_path}/naia-settings/`. Skips files that already exist.
#[tauri::command]
async fn copy_bundled_assets(app_handle: tauri::AppHandle, adk_path: String) -> Result<(), String> {
    // Extend asset:// protocol scope to include this ADK path (#277).
    // Static tauri.conf.json scope (`$HOME/**`, `/var/home/*/naia-adk/**`, ??
    // covers default placements only. Users who put their ADK on
    // `/mnt/external/...`, `/opt/...`, `D:\...`, `/Volumes/...` would
    // otherwise fail to load VRM / BGM / background via asset:// URLs.
    // This is the single chokepoint ??every ADK setup path (new /
    // use-existing / recreate / load) calls copy_bundled_assets after the
    // user picks the path. Idempotent: re-adding an already-allowed path
    // is a no-op inside Tauri's scope set.
    // Non-fatal on failure: scope extension may fail under unusual
    // permission conditions, but the asset:// request itself will error
    // visibly to the user instead of silently denying.
    if let Err(e) = app_handle
        .asset_protocol_scope()
        .allow_directory(&adk_path, true)
    {
        log_verbose(&format!(
            "[copy_bundled_assets] asset scope extend failed for {adk_path}: {e}"
        ));
    }
    // The broad ADK grant is needed for user and installed-app assets. Keep the
    // credential file itself outside asset:// without blocking app runtime files
    // under the same data-private directory.
    let secure_store_path = std::path::Path::new(&adk_path)
        .join(SECURE_STORE_DIR)
        .join(SECURE_STORE_FILE);
    if let Err(e) = app_handle
        .asset_protocol_scope()
        .forbid_file(&secure_store_path)
    {
        log_verbose(&format!(
            "[copy_bundled_assets] secure store asset scope forbid failed for {}: {e}",
            secure_store_path.display()
        ));
    }
    let secure_store_temp_path = std::path::Path::new(&adk_path)
        .join(SECURE_STORE_DIR)
        .join(SECURE_STORE_TEMP_DIR);
    if let Err(e) = app_handle
        .asset_protocol_scope()
        .forbid_directory(&secure_store_temp_path, true)
    {
        log_verbose(&format!(
            "[copy_bundled_assets] secure store temp scope forbid failed for {}: {e}",
            secure_store_temp_path.display()
        ));
    }
    Ok(())
}

/// Allow asset:// URLs for installed apps in the selected ADK.
///
/// The static scope contains the default home placement, but a selected ADK
/// can live elsewhere and its hidden `.naia/apps` directory is not covered by
/// a broad ADK directory rule when literal leading-dot matching is enabled.
/// Keep this grant limited to the canonical installed-app root; callers invoke
/// it when the root is first listed or an app is installed.
pub(crate) fn allow_installed_app_asset_scope(
    app_handle: &tauri::AppHandle,
    apps_root: &std::path::Path,
) {
    let scope_root = dunce::canonicalize(apps_root).unwrap_or_else(|_| apps_root.to_path_buf());
    if let Err(error) = app_handle
        .asset_protocol_scope()
        .allow_directory(&scope_root, true)
    {
        log_verbose(&format!(
            "[apps] installed app asset scope extend failed for {}: {error}",
            scope_root.display()
        ));
    }
}

/// Write binary data to `{adk_path}/naia-settings/{subdir}/{filename}`.
/// Only whitelisted subdirs are allowed.
#[tauri::command]
async fn write_naia_asset(
    adk_path: String,
    subdir: String,
    filename: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    const ALLOWED: &[&str] = &["vrm-files", "background", "bgm-musics"];
    if !ALLOWED.contains(&subdir.as_str()) {
        return Err(format!("Invalid subdir: {subdir}"));
    }
    if filename.contains('/') || filename.contains('\\') || filename.contains("..") {
        return Err("Invalid filename".to_string());
    }
    let path = std::path::PathBuf::from(&adk_path)
        .join("naia-settings")
        .join(&subdir)
        .join(&filename);
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())
}

// ── P0-SHELL-ZIP: `.naia` theme asset import (Tauri) ──────────────────────
// `write_naia_asset` / `write_naia_ref_audio` above are preserved untouched
// and never called from here. Theme assets are isolated from the user's own
// recordings (`naia-settings/voice/ref-audio.wav`): theme voice refs live
// under `naia-settings/voice-ref/`, backgrounds under `naia-settings/background/`,
// and avatar bundles under `naia-settings/nva-files/`.

/// Theme background extensions: still images plus motion video (P0-7.2).
const THEME_BACKGROUND_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "mp4", "webm", "mov", "m4v",
];

/// Theme voice-ref extensions (mirrors `SAFE_VOICE_REF_FILE_RE`).
const THEME_VOICE_REF_EXTS: &[&str] = &["wav", "mp3", "ogg", "flac", "m4a"];

/// First-line guard, same as `write_naia_asset`: reject `/`, `\\`, `..`,
/// control characters, and empty names before any other check.
fn reject_unsafe_theme_filename(filename: &str) -> Result<(), String> {
    if filename.is_empty() {
        return Err("Invalid filename".to_string());
    }
    if filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || filename.chars().any(|c| c.is_control())
    {
        return Err("Invalid filename".to_string());
    }
    Ok(())
}

fn is_bare_asset_name(name: &str, max_len: usize) -> bool {
    if name.is_empty() || name.len() > max_len {
        return false;
    }
    let mut chars = name.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

/// Sanitize an avatar model stem to `SAFE_NVA_MODEL_RE`
/// (`^[a-zA-Z0-9_-]{1,96}$`); falls back to `"avatar"`.
fn sanitize_nva_model_stem(raw: &str) -> String {
    let mut stem: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if stem.len() > 96 {
        stem.truncate(96);
    }
    while stem.ends_with('_') && stem.len() > 1 {
        stem.pop();
    }
    if stem.is_empty() {
        stem.push_str("avatar");
    }
    stem
}

/// Sanitize a bare filename stem so the reassembled name passes
/// `SAFE_BARE_ASSET_RE`; falls back to `fallback`.
fn sanitize_bare_stem(raw: &str, max_total: usize, ext: &str, fallback: &str) -> String {
    let budget = max_total.saturating_sub(ext.len() + 1).max(1);
    let mut stem: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    while stem.starts_with('.') || stem.starts_with('_') || stem.starts_with('-') {
        stem.remove(0);
    }
    if stem.len() > budget {
        stem.truncate(budget);
    }
    while stem.ends_with('.') {
        stem.pop();
    }
    if stem.is_empty() {
        stem.push_str(fallback);
    }
    stem
}

fn theme_actual_leaf(path: &std::path::Path) -> Result<String, String> {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "Invalid destination path".to_string())
}

fn import_naia_theme_nva(
    adk_path: &str,
    filename: &str,
    bytes: &[u8],
) -> Result<String, String> {
    reject_unsafe_theme_filename(filename)?;
    let lower = filename.to_lowercase();
    let stem_raw = lower
        .strip_suffix(".nva")
        .ok_or_else(|| "nva filename must end with .nva".to_string())?;
    let stem = sanitize_nva_model_stem(stem_raw);
    let dir = std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join("nva-files");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = unique_dest(&dir, &stem, "");
    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
    extract_nva_archive(&mut archive, &dest)?;
    theme_actual_leaf(&dest)
}

fn import_naia_theme_background(
    adk_path: &str,
    filename: &str,
    bytes: &[u8],
) -> Result<String, String> {
    reject_unsafe_theme_filename(filename)?;
    let lower = filename.to_lowercase();
    let (stem_raw, ext) = lower
        .rsplit_once('.')
        .ok_or_else(|| "background filename must have an extension".to_string())?;
    if !THEME_BACKGROUND_EXTS.contains(&ext) {
        return Err(format!("File type '.{ext}' not allowed for theme background"));
    }
    let stem = sanitize_bare_stem(stem_raw, 200, ext, "bg");
    let name = format!("{stem}.{ext}");
    if !is_bare_asset_name(&name, 200) {
        return Err("Invalid filename".to_string());
    }
    let dir = std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join("background");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = unique_dest(&dir, &name, ext);
    std::fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    theme_actual_leaf(&dest)
}

fn import_naia_theme_voice_ref(
    adk_path: &str,
    filename: &str,
    bytes: &[u8],
) -> Result<String, String> {
    reject_unsafe_theme_filename(filename)?;
    validate_theme_voice_ref_filename(filename)?;
    let lower = filename.to_lowercase();
    let (stem_raw, ext) = lower
        .rsplit_once('.')
        .ok_or_else(|| "Invalid filename".to_string())?;
    let stem = sanitize_bare_stem(stem_raw, 124, ext, "voice-ref");
    let name = format!("{stem}.{ext}");
    validate_theme_voice_ref_filename(&name)?;
    let dir = std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join("voice-ref");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = unique_dest(&dir, &name, ext);
    std::fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    theme_actual_leaf(&dest)
}

/// Mirror of the TS `SAFE_VOICE_REF_FILE_RE` gate: no separators (already
/// rejected), no whitespace, audio extension, bare-name shape.
fn validate_theme_voice_ref_filename(filename: &str) -> Result<(), String> {
    reject_unsafe_theme_filename(filename)?;
    if filename.chars().any(|c| c.is_whitespace()) {
        return Err("Invalid filename".to_string());
    }
    let lower = filename.to_lowercase();
    let ext = lower
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .unwrap_or("");
    if !THEME_VOICE_REF_EXTS.contains(&ext) {
        return Err(format!("File type '.{ext}' not allowed for theme voice-ref"));
    }
    if !is_bare_asset_name(filename, 124) {
        return Err("Invalid filename".to_string());
    }
    Ok(())
}

fn read_naia_theme_voice_ref_bytes(
    adk_path: &str,
    filename: &str,
) -> Result<Vec<u8>, String> {
    validate_theme_voice_ref_filename(filename)?;
    if adk_path.trim().is_empty() {
        return Err("adk_path is empty".to_string());
    }
    let path = std::path::PathBuf::from(adk_path)
        .join("naia-settings")
        .join("voice-ref")
        .join(filename);
    std::fs::read(&path).map_err(|e| e.to_string())
}

/// Import one `.naia` theme asset's bytes and return the ACTUAL stored
/// filename (after `unique_dest` dedup). `kind` is one of
/// `"nva" | "background" | "voice-ref"`.
#[tauri::command]
async fn import_naia_theme_asset(
    adk_path: String,
    kind: String,
    filename: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    reject_unsafe_theme_filename(&filename)?;
    if adk_path.trim().is_empty() {
        return Err("adk_path is empty".to_string());
    }
    if bytes.is_empty() {
        return Err("empty bytes".to_string());
    }
    match kind.as_str() {
        "nva" => import_naia_theme_nva(&adk_path, &filename, &bytes),
        "background" => import_naia_theme_background(&adk_path, &filename, &bytes),
        "voice-ref" => import_naia_theme_voice_ref(&adk_path, &filename, &bytes),
        _ => Err(format!("Invalid kind: {kind}")),
    }
}

/// Read a theme voice-ref (`naia-settings/voice-ref/<filename>`) for the
/// active theme preview. Never touches `voice/ref-audio.wav`.
#[tauri::command]
async fn read_naia_theme_voice_ref(
    adk_path: String,
    filename: String,
) -> Result<Vec<u8>, String> {
    read_naia_theme_voice_ref_bytes(&adk_path, &filename)
}

/// Delete `{adk_path}/naia-settings/` entirely (user data reset).
/// Safety: only removes the `naia-settings` subdirectory, never the adk_path root.
#[tauri::command]
async fn delete_naia_settings(adk_path: String) -> Result<(), String> {
    if adk_path.is_empty() {
        return Err("adk_path is empty".to_string());
    }
    let adk = std::path::PathBuf::from(&adk_path);
    // Guard: must be an existing directory
    if !adk.is_dir() {
        return Err(format!("adk_path is not a directory: {adk_path}"));
    }
    let naia_settings = adk.join("naia-settings");
    if !naia_settings.exists() {
        return Ok(()); // nothing to delete
    }
    std::fs::remove_dir_all(&naia_settings)
        .map_err(|e| format!("Failed to delete naia-settings: {e}"))
}

/// Delete the entire adk_path directory (full workspace wipe for "delete and reinstall").
///
/// `state` ?몄옄 異붽? (cherry-pick 0e7a5960 ??body 媛 state.agent / state.gateway
/// lock ?몄텧 ??agent/gateway 媛 adk_path ??file handle ?↔퀬 ?덉뼱 Windows ?먯꽌
/// remove_dir_all ?ㅽ뙣 諛⑹?). Tauri 媛 ?먮룞 inject ?섎?濡?frontend ?몄텧? 洹몃?濡?
#[tauri::command]
async fn delete_naia_adk(
    state: tauri::State<'_, AppState>,
    adk_path: String,
) -> Result<(), String> {
    if adk_path.is_empty() {
        return Err("adk_path is empty".to_string());
    }
    let adk = std::path::PathBuf::from(&adk_path);
    if !adk.exists() {
        return Ok(());
    }
    if !adk.is_dir() {
        return Err(format!("Not a directory: {adk_path}"));
    }

    // E2E mock ??bypass agent kill + filesystem delete; e2e specs use
    // disposable temp paths so a best-effort cleanup is enough.
    if std::env::var("NAIA_E2E_MOCK_CLONE")
        .map(|v| v == "1")
        .unwrap_or(false)
    {
        log_verbose("[delete_naia_adk] NAIA_E2E_MOCK_CLONE=1 ??best-effort cleanup");
        let _ = std::fs::remove_dir_all(&adk);
        return Ok(());
    }

    // Kill agent first (it holds file handles inside adk_path on Windows)
    if let Ok(mut guard) = state.agent.lock() {
        if let Some(mut process) = guard.take() {
            log_verbose("[Naia] Terminating agent-core before adk delete...");
            graceful_shutdown_and_reap_agent(&mut process)?;
            let outcome = process.finish_owned_cleanup(true);
            require_owned_cleanup_complete(&outcome, true, "agent_owned_cleanup_incomplete")?;
        }
    }
    // Kill gateway + node host
    if let Ok(mut guard) = state.gateway.lock() {
        if let Some(mut process) = guard.take() {
            if let Some(ref mut nh) = process.node_host {
                log_verbose("[Naia] Terminating Node Host before adk delete...");
                let _ = nh.kill();
            }
            if process.we_spawned {
                log_verbose("[Naia] Terminating Gateway before adk delete...");
                let _ = process.child.kill();
            }
        }
    }
    // Brief wait for the OS to release file handles before deletion
    tokio::time::sleep(tokio::time::Duration::from_millis(800)).await;

    std::fs::remove_dir_all(&adk).map_err(|e| format!("Failed to delete {adk_path}: {e}"))
}

fn naia_adk_git_clone(repo_url: &str, adk_path: &str) -> Result<(), String> {
    let mut cmd = std::process::Command::new("git");
    cmd.args(["clone", "--depth", "1", repo_url, adk_path]);
    platform::hide_console(&mut cmd);
    match cmd.output() {
        Ok(output) if output.status.success() => Ok(()),
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            Err(format!("git clone failed ({stderr})"))
        }
        Err(e) => Err(format!("git not found ({e})")),
    }
}

/// Clone nextain/naia-adk (the ADK canonical, #739) shallow into adk_path.
/// #454 had switched this to a separate template repository on the belief
/// that naia-adk was archived and lacked the official characters; neither
/// holds — naia-adk is active and ships the default VRMs and background videos.
/// Falls back to zip download if git is not installed.
/// Fails if the directory already exists and is non-empty.
///
/// Emits `adk_setup_progress` events so the UI can show what is happening:
///   { phase: "zip_fallback" }                                  ??git failed
///   { phase: "zip_progress", downloaded, total }               ??bytes received
#[tauri::command]
async fn clone_naia_adk(adk_path: String, app_handle: AppHandle) -> Result<(), String> {
    if adk_path.is_empty() {
        return Err("adk_path is empty".to_string());
    }
    let path = std::path::PathBuf::from(&adk_path);
    if path.is_dir() {
        let non_empty = path
            .read_dir()
            .map(|mut d| d.next().is_some())
            .unwrap_or(false);
        if non_empty {
            return Err(format!("Directory is not empty: {adk_path}"));
        }
    }

    // E2E mock ??bypass network/git/zip and lay down a minimal scaffold.
    // Activated by NAIA_E2E_MOCK_CLONE=1 (set by wdio.conf.ts). This lets
    // the setup UI proceed through clone ??init ??copy-assets ??onboarding
    // in O(ms) instead of O(seconds-to-minutes) and removes network/CI
    // flakiness from #328 e2e.
    if std::env::var("NAIA_E2E_MOCK_CLONE")
        .map(|v| v == "1")
        .unwrap_or(false)
    {
        log_verbose("[clone_naia_adk] NAIA_E2E_MOCK_CLONE=1 ??writing mock scaffold");
        std::fs::create_dir_all(&path).map_err(|e| format!("mock create_dir_all: {e}"))?;
        std::fs::write(path.join("README.md"), "# E2E mock naia-adk\n")
            .map_err(|e| format!("mock write README: {e}"))?;
        return Ok(());
    }

    // Try git clone first.
    match naia_adk_git_clone(NAIA_ADK_REPO_URL, &adk_path) {
        Ok(()) => return Ok(()),
        Err(e) => {
            log::warn!("[clone_naia_adk] {e}, falling back to zip");
        }
    }

    // Fallback: download zip from GitHub and extract ??emit progress so UI is not silent.
    let _ = app_handle.emit(
        "adk_setup_progress",
        serde_json::json!({
            "phase": "zip_fallback"
        }),
    );
    naia_adk_download_zip(&adk_path, &app_handle).await
}

/// ADK 정본 저장소. 설치 때 새 워크스페이스로 받는다 (#739).
const NAIA_ADK_REPO_URL: &str = "https://github.com/nextain/naia-adk";
/// git 이 없을 때 받는 같은 저장소의 main 브랜치 zip.
const NAIA_ADK_ZIP_URL: &str = "https://github.com/nextain/naia-adk/archive/refs/heads/main.zip";

#[cfg(test)]
mod naia_adk_source_tests {
    use super::{NAIA_ADK_REPO_URL, NAIA_ADK_ZIP_URL};

    #[test]
    fn clone_source_is_naia_adk() {
        // 세 번째 시험이 주소 리터럴 개수를 세므로 여기서는 쪼개 쓴다.
        assert_eq!(
            NAIA_ADK_REPO_URL,
            concat!("https://github.com/nextain/", "naia-adk")
        );
    }

    #[test]
    fn zip_source_is_naia_adk_main_branch() {
        assert_eq!(
            NAIA_ADK_ZIP_URL,
            format!("{NAIA_ADK_REPO_URL}/archive/refs/heads/main.zip")
        );
    }

    #[test]
    fn no_other_adk_source_remains_in_lib() {
        // 상수만 바꾸고 다른 자리에 옛 주소나 주소 리터럴이 남는 실수를 막는다.
        // 검색어를 쪼개 써서 이 시험 자신과 겹치지 않게 한다.
        let src = include_str!("lib.rs");
        let old = concat!("naia-template", "-project");
        assert!(
            !src.contains(old),
            "lib.rs still references the old ADK source"
        );
        let repo_literal = concat!("\"https://github.com/nextain/", "naia-adk\"");
        assert_eq!(
            src.matches(repo_literal).count(),
            1,
            "repo URL literal must appear only in NAIA_ADK_REPO_URL"
        );
    }
}

#[cfg(test)]
mod naia_adk_source_network_tests {
    use super::{naia_adk_fetch_zip, naia_adk_git_clone, NAIA_ADK_REPO_URL, NAIA_ADK_ZIP_URL};
    use std::path::{Path, PathBuf};

    const DEFAULT_ASSET_PATHS: [&str; 14] = [
        "naia-settings/vrm-files/01-OL_Woman.vrm",
        "naia-settings/vrm-files/02-Hood_Boy.vrm",
        "naia-settings/nva-files/naia/manifest.json",
        "naia-settings/nva-files/jina/manifest.json",
        "naia-settings/nva-files/minho/manifest.json",
        "naia-settings/background/naia-sunrise-river.webp",
        "naia-settings/background/naia-sky-garden.webp",
        "naia-settings/background/naia-dawn-city-uhd.webp",
        "naia-settings/background/naia-autumn-office-live.mp4",
        "naia-settings/background/naia-starlight-lake-live.mp4",
        "naia-settings/background/naia-rainy-studio-live.mp4",
        "naia-settings/bgm-musics/Afternoon Whispers.mp3",
        "naia-settings/bgm-musics/naia-radio-its-okay-to-turn-off-the-light-en.mp3",
        "naia-settings/bgm-musics/naia-radio-its-okay-to-turn-off-the-light-ko.mp3",
    ];

    fn resolve_fetch_dir() -> PathBuf {
        let dir_str = std::env::var("NAIA_WO05_FETCH_DIR")
            .expect("NAIA_WO05_FETCH_DIR environment variable is not set");
        PathBuf::from(dir_str)
    }

    fn check_default_assets(base: &Path) {
        let mut missing_or_invalid = Vec::new();
        let mut valid_assets = Vec::new();

        for rel_path in DEFAULT_ASSET_PATHS {
            let full_path = base.join(rel_path);
            match std::fs::metadata(&full_path) {
                Ok(meta) if meta.is_file() && meta.len() > 0 => {
                    valid_assets.push((full_path, meta.len()));
                }
                Ok(meta) => {
                    missing_or_invalid.push(format!(
                        "{} (exists but is_file={}, len={})",
                        full_path.display(),
                        meta.is_file(),
                        meta.len()
                    ));
                }
                Err(e) => {
                    missing_or_invalid.push(format!("{} (error: {e})", full_path.display()));
                }
            }
        }

        if !missing_or_invalid.is_empty() {
            panic!(
                "Missing or invalid default assets in {}:\n{}",
                base.display(),
                missing_or_invalid.join("\n")
            );
        }

        for (path, size) in valid_assets {
            println!("Asset confirmed: {} ({} bytes)", path.display(), size);
        }
    }

    #[test]
    #[ignore = "network: nextain/naia-adk 실제 받기, 수동 실행"]
    fn real_git_clone_has_default_assets() {
        let fetch_dir = resolve_fetch_dir();
        let git_dir = fetch_dir.join("git");
        if git_dir.exists() {
            panic!("git target directory already exists: {}", git_dir.display());
        }
        naia_adk_git_clone(
            NAIA_ADK_REPO_URL,
            git_dir.to_str().expect("valid utf-8 git_dir"),
        )
        .expect("naia_adk_git_clone failed");
        check_default_assets(&git_dir);
    }

    #[tokio::test]
    #[ignore = "network: nextain/naia-adk 실제 받기, 수동 실행"]
    async fn real_zip_fetch_has_default_assets() {
        let fetch_dir = resolve_fetch_dir();
        let zip_dir = fetch_dir.join("zip");
        if zip_dir.exists() {
            panic!("zip target directory already exists: {}", zip_dir.display());
        }
        let mut progress_called = false;
        naia_adk_fetch_zip(
            NAIA_ADK_ZIP_URL,
            zip_dir.to_str().expect("valid utf-8 zip_dir"),
            |_downloaded, _total| {
                progress_called = true;
            },
        )
        .await
        .expect("naia_adk_fetch_zip failed");
        assert!(
            progress_called,
            "progress callback was not called during zip fetch"
        );
        check_default_assets(&zip_dir);
    }
}

async fn naia_adk_fetch_zip(
    zip_url: &str,
    adk_path: &str,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<(), String> {
    // Stream the download so we can emit byte progress (~200ms throttle).
    let mut response = reqwest::get(zip_url)
        .await
        .map_err(|e| format!("zip download failed: {e}"))?;
    let total = response.content_length();

    let mut buf: Vec<u8> = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut downloaded: u64 = 0;
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("zip read failed: {e}"))?
    {
        downloaded += chunk.len() as u64;
        buf.extend_from_slice(&chunk);
        if last_emit.elapsed() >= std::time::Duration::from_millis(200) {
            on_progress(downloaded, total);
            last_emit = std::time::Instant::now();
        }
    }
    // Final progress emit so UI shows 100% before extraction starts.
    on_progress(downloaded, total);

    // Extract ??GitHub zips contain a single top-level "naia-adk-main/" folder.
    let cursor = std::io::Cursor::new(buf);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| format!("zip open failed: {e}"))?;

    let dst = std::path::PathBuf::from(adk_path);
    std::fs::create_dir_all(&dst).map_err(|e| e.to_string())?;

    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let raw = match file.enclosed_name() {
            Some(p) => p,
            None => continue,
        };
        // Strip the top-level "naia-adk-main/" prefix.
        let stripped = raw.components().skip(1).collect::<std::path::PathBuf>();
        if stripped.as_os_str().is_empty() {
            continue;
        }
        let out = dst.join(&stripped);
        if file.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut outfile = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut file, &mut outfile).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

async fn naia_adk_download_zip(adk_path: &str, app_handle: &AppHandle) -> Result<(), String> {
    naia_adk_fetch_zip(NAIA_ADK_ZIP_URL, adk_path, |downloaded, total| {
        let _ = app_handle.emit(
            "adk_setup_progress",
            serde_json::json!({ "phase": "zip_progress", "downloaded": downloaded, "total": total }),
        );
    })
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Initialize env_logger so `log` crate macros (info!, debug!, warn!) produce output.
    // Control verbosity with RUST_LOG env var, e.g. RUST_LOG=tauri_plugin_stt=debug
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .format_timestamp_millis()
        .init();

    // Open debug log file ??frontend logs are written here with flush so crashes are captured.
    let log_path = std::env::temp_dir().join("naia-debug.log");
    match std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&log_path)
    {
        Ok(f) => {
            DEBUG_LOG_FILE.get_or_init(|| Mutex::new(f));
            log::info!("[naia] debug log file: {}", log_path.display());
        }
        Err(e) => log::warn!("[naia] could not open debug log file: {}", e),
    }

    let is_flatpak = std::env::var("FLATPAK").map(|v| v == "1").unwrap_or(false);

    let mut builder = tauri::Builder::default()
        .register_uri_scheme_protocol("naia-bridge", |_ctx, request| {
            browser_webview::handle_bridge_request(request)
        })
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // When a second instance is launched (e.g. via deep link),
            // focus the existing window instead.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
            let oauth_state = app
                .try_state::<AppState>()
                .map(|state| state.oauth_state.clone());
            for arg in &args {
                if arg.starts_with("naia://") {
                    process_deep_link_url(&arg, app, oauth_state.as_ref(), "single-instance");
                }
            }
            if let Some(path) = resolve_cli_file(&args, std::path::Path::new(&_cwd)) {
                let _ = workspace::grant_open_file(&path);
                let _ = app.emit(WORKSPACE_OPEN_FILE_EVENT, path);
            } else if let Some(candidate) = find_cli_file_candidate(&args, std::path::Path::new(&_cwd)) {
                let _ = app.emit("workspace-file-not-found", candidate);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_stt::init());

    #[cfg(feature = "webdriver-e2e")]
    let mut context = tauri::generate_context!("tauri.e2e.conf.json");
    #[cfg(feature = "webdriver-e2e")]
    if debug_e2e_enabled() {
        if let Ok(run_id) = std::env::var("NAIA_E2E_RUN_ID") {
            if valid_e2e_run_id(&run_id) {
                let base_identifier = context.config().identifier.clone();
                context.config_mut().identifier = format!("{base_identifier}.run-{run_id}");
            } else {
                log_verbose("[Naia] ignoring invalid NAIA_E2E_RUN_ID for E2E identifier");
            }
        }
        if let Ok(raw) = std::env::var("NAIA_E2E_DEV_URL") {
            if let Some(dev_url) = valid_e2e_dev_url(&raw) {
                context.config_mut().build.dev_url = Some(dev_url);
            }
        }
    }
    #[cfg(not(feature = "webdriver-e2e"))]
    let context = tauri::generate_context!();

    // Flatpak and store channels (MAS/MS Store/Steam/Play Store) manage their own updates.
    // Enforce 3-layer guard (compile-time Cargo feature + NAIA_BUILD_CHANNEL + config/runtime check).
    #[cfg(feature = "builtin-updater")]
    {
        let build_channel = option_env!("NAIA_BUILD_CHANNEL").unwrap_or("direct");
        let is_store_channel = matches!(
            build_channel,
            "mas" | "msix" | "msstore" | "steam" | "playstore" | "flatpak"
        );
        let updater_configured = context.config().plugins.0.contains_key("updater");
        if updater_configured
            && !is_store_channel
            && !is_flatpak
            && !debug_e2e_enabled()
            && !development_instance_enabled()
        {
            builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
        }
    }
    #[cfg(feature = "webdriver-e2e")]
    {
        builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    }

    builder.manage(AppState {
            agent: Mutex::new(None),
            discord_lifecycle: Mutex::new(()),
            agent_relaunch_pending: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            discord_quarantined: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            discord_pending_reapers: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            discord_config_operation: tokio::sync::Mutex::new(()),
            discord_inbox_authorized_bindings:
                tokio::sync::Mutex::new(None),
            bgm_server: Mutex::new(None),
            bgm_start: tokio::sync::Mutex::new(()),
            cascade: Mutex::new(None),
            cascade_start: tokio::sync::Mutex::new(()),
            voxcpm2: Mutex::new(None),
            voxcpm2_start: tokio::sync::Mutex::new(()),
            gateway: Mutex::new(None),
            health_monitor_shutdown: Mutex::new(None),
            oauth_state: Arc::new(Mutex::new(None)),
            last_agent_restart: Mutex::new(None),
            startup_messages: Mutex::new(StartupMessageCache::default()),
            runtime_shutdown_started: std::sync::atomic::AtomicBool::new(false),
        })
        .manage(ollama_runtime::RuntimeManager::default())
        .manage(workspace::new_shared_watcher())
        .manage(pty::new_registry())
        .manage(project_agent_pty::new_project_agent_registry())
        .manage(project_catalog_runtime::ProjectCatalogAuthority::default())
        .invoke_handler(tauri::generate_handler![
            // #582 S7: 웹뷰에는 효과가 고정된 작업 명령만 낸다. 등급은 명령 이름이 정한다.
            ego_host_bridge::ego_host_ensure, ego_host_bridge::ego_host_stop,
            ego_host_bridge::ego_host_op_open, ego_host_bridge::ego_host_op_navigate,
            ego_host_bridge::ego_host_op_snapshot, ego_host_bridge::ego_host_op_click,
            ego_host_bridge::ego_host_op_fill, ego_host_bridge::ego_host_op_evaluate,
            ego_host_bridge::ego_host_op_screenshot, ego_host_bridge::ego_host_op_close,
            ego_host_bridge::ego_host_op_create_workspace,
            ego_host_bridge::ego_host_op_list_workspaces,
            ego_host_bridge::ego_host_op_close_workspace,
            ego_host_bridge::ego_host_op_script, ego_host_bridge::ego_host_op_rpc,
            ego_host_bridge::ego_host_op_cdp, ego_host_bridge::ego_host_op_end,
            ego_host_bridge::ego_host_op_cancel, ego_host_bridge::ego_host_op_complete,
            ego_host_bridge::ego_host_reconcile_lease, ego_host_bridge::ego_host_ensure_dirs,
            ego_host_bridge::ego_host_write_env_files, ego_host_bridge::ego_host_wait_pid_exit,
            ext_bridge::ext_bridge_open_file,
            ext_bridge::ext_bridge_prepare_save_copy,
            ext_bridge::ext_bridge_commit_save_copy,
            ext_bridge::ext_bridge_abort_save_copy,
            ext_bridge::ext_bridge_draft_probe,
            ext_bridge::ext_bridge_draft_get,
            ext_bridge::ext_bridge_draft_list,
            ext_bridge::ext_bridge_draft_put,
            ext_bridge::ext_bridge_draft_discard,
            ext_bridge::ext_bridge_draft_purge_app,
            ext_bridge::ext_bridge_draft_purge_account,
            list_skills,
            project_catalog::projects_scan_adk,
            frontend_log,
            list_stt_models,
            download_stt_model,
            delete_stt_model,
            prepare_app_relaunch,
            cancel_app_relaunch,
            store_startup_message,
            send_to_agent_command,
            cancel_stream,
            reset_window_state,
            gateway_health,
            cli_detect::cli_detect_refresh,
            cli_detect::cli_detect_one,
            cli_detect::cli_open_login,
            get_gateway_log_path,
            get_log_dir,
            open_log_in_editor,
            get_audit_log,
            get_audit_stats,
            memory_get_all_facts,
            memory_pending_count,
            memory_delete_fact,
            memory_export_backup,
            memory_import_backup,
            fetch_naia_balance,
            get_distribution_channel,
            naia_builtin_updater_allowed,
            naia_bridge_sidecar::naia_bridge_sidecar_status,
            naia_bridge_sidecar::naia_bridge_sidecar_start,
            naia_bridge_sidecar::naia_bridge_sidecar_stop,
            mas_adk_ipc::memory_save_fact,
            mas_adk_ipc::memory_search_facts,
            mas_adk_ipc::write_naia_knowledge_kb,
            mas_adk_ipc::knowledge_store_markdown,
            mas_adk_ipc::adk_list_dir,
            mas_adk_ipc::adk_read_file,
            mas_adk_ipc::adk_write_file,
            mas_adk_ipc::adk_read_file_base64,
            mas_adk_ipc::adk_write_file_base64,
            mas_adk_ipc::adk_remove_file,
            mas_adk_ipc::adk_remove_dir,
            mas_adk_ipc::knowledge_read_sources,
            mas_adk_ipc::append_conversation_messages,
            mas_adk_ipc::naia_bridge_get_config,
            mas_adk_ipc::naia_bridge_set_config,
            mas_adk_ipc::save_mas_adk_bookmark,
            list_audio_output_devices,
            detect_gpu_vram,
            generate_oauth_state,
            read_local_binary,
            write_temp_text,
            get_startup_open_file,
            discord_bot_token_available,
            discord_connection_status,
            discord_capture_bot_token,
            discord_remove_bot_token,
            discord_discover_channels,
            discord_binding_snapshot,
            discord_save_bindings,
            discord_get_last_binding,
            discord_set_last_binding,
            discord_inbox_snapshot,
            discord_inbox_snapshot_cached,
            discord_fetch_channel_history,
            discord_mark_inbox_read,
            discord_open_dm_channel,
            fetch_linked_channels,
            // naia-settings asset commands
            list_naia_assets,
            studio_nva_apply::studio_nva_apply_pending,
            studio_nva_apply::studio_nva_apply_ack,
            studio_nva_apply::studio_nva_apply_preview,
            studio_nva_apply::studio_nva_apply_download,
            studio_nva_apply::studio_nva_apply_cleanup,
            upload_nva_bundle,
            import_naia_asset,
            delete_naia_asset,
            read_naia_config,
            write_naia_config,
            write_slots_manifest,
            voxcpm2_installation_status,
            install_voxcpm2_runtime,
            start_voxcpm2,
            voice_host_profile,
            stop_voxcpm2,
            voxcpm2_status,
			voxcpm2_runtime_status,
            ollama_runtime::ollama_runtime_status,
            ollama_runtime::ollama_runtime_start,
            ollama_runtime::ollama_runtime_stop,
            ollama_runtime::ollama_runtime_remove,
            ollama_runtime::ollama_model_catalog_list,
            ollama_runtime::ollama_model_pull_status,
            ollama_runtime::ollama_model_pull_start,
            ollama_runtime::ollama_model_pull_cancel,
            ollama_runtime::ollama_model_pull_retry,
            start_cascade,
            stop_cascade,
            cascade_status,
			cascade_runtime_status,
            read_naia_ui_config,
            write_naia_ui_config,
            reset_naia_config_files,
            read_naia_knowledge_config,
            write_naia_knowledge_config,
            read_naia_knowledge_kb,
            compile_knowledge,
            reload_agent_settings,
            activate_naia_llm,
            read_jeonju_course_target,
            write_jeonju_course_target,
            start_coding_job,
            list_coding_jobs,
            cancel_coding_job,
            resume_coding_job,
            write_agent_key,
            agent_key_exists,
            secure_store_get,
            secure_store_set,
            secure_store_delete,
            check_naia_settings,
            inspect_adk_dir,
            init_naia_settings,
            write_naia_path_cache,
            read_naia_path_cache,
            clear_naia_path_cache,
            write_naia_ref_audio,
            read_naia_ref_audio,
            delete_naia_ref_audio,
            delete_naia_settings,
            delete_naia_adk,
            clone_naia_adk,
            write_naia_asset,
            import_naia_theme_asset,
            read_naia_theme_voice_ref,
            copy_bundled_assets,
			ensure_bgm_server,
            // ???transcript read-only(FR-CONV.3) ??agent write / shell read(E1 agent ?낅┰)
            list_conversations,
            read_conversation,
            delete_conversation,
            // Login Chrome (standalone auth window, not embedded)
            browser::browser_open_login,
            browser::browser_chrome_testing_ready,
            // Multi-webview browser app (replaces Chrome embedding)
            browser_webview::browser_wv_check,
            browser_webview::browser_wv_create,
            project_webview::project_webview_open,
            browser_webview::browser_wv_resize,
            browser_webview::browser_wv_navigate,
            browser_webview::browser_wv_page_info,
            browser_webview::browser_wv_back,
            browser_webview::browser_wv_forward,
            browser_webview::browser_wv_reload,
            browser_webview::browser_wv_show,
            browser_webview::browser_wv_hide,
            browser_webview::browser_wv_snapshot,
            browser_webview::browser_wv_click,
            browser_webview::browser_wv_fill,
            browser_webview::browser_wv_get_text,
            browser_webview::browser_wv_scroll,
            browser_webview::browser_wv_press,
            browser_webview::browser_wv_screenshot,
            browser_webview::browser_wv_eval,
            // Common tab skills
            capture::capture_screen_region,
            app::app_list_installed,
            app::app_verify_installed_store_app,
            app::app_remove_installed,
            app::app_read_file,
            app::app_run_shell,
            app::app_install,
            app_sandbox::app_sandbox_root,
            slides_files::slides_open_pdf,
            slides_files::slides_open_document,
            slides_files::slides_cancel_open,
            app_sandbox::app_sandbox_write_file,
            app_sandbox::app_sandbox_read_file,
            app_sandbox::app_sandbox_open_in_workspace,
            app_sandbox::slides_recording_start,
            app_sandbox::slides_recording_stop,
            broadcast::broadcast_start,
            broadcast::broadcast_stop,
            broadcast::broadcast_status,
            broadcast::broadcast_push_audio,
            app::app_store_has_entitlement,
            app::app_store_last_entitlement_grant,
            app::focus_or_create_app_store_window,
            app::app_install_store,
            workspace::workspace_list_dirs,
            workspace::workspace_list_files_recursive,
            workspace::fs_exists,
            workspace::workspace_register_open_file,
            workspace::workspace_read_file,
            workspace::workspace_read_file_bytes,
            workspace::workspace_file_size,
            workspace::workspace_write_file,
            workspace::workspace_agent_read_open_file,
            workspace::workspace_agent_write_open_file,
            workspace::workspace_get_git_info,
            workspace::workspace_get_sessions,
            workspace::workspace_get_progress,
            workspace::workspace_start_watch,
            workspace::workspace_stop_watch,
            workspace::workspace_classify_dirs,
            workspace::workspace_set_root,
            herdr::location::workspace_resolve_file_location,
            workspace::workspace_detect_adk_root,
            workspace::workspace_load_project_index,
            workspace::workspace_discover_skills,
            workspace::workspace_read_skill_content,
            workspace::workspace_check_adk_server,
            workspace::workspace_discover_adk_server,
            workspace::workspace_get_pty_agents,
            herdr::pty::herdr_pty_create,
            herdr::api::herdr_snapshot,
            herdr::api::herdr_set_theme,
            herdr::api::herdr_focus_workspace,
            herdr::api::herdr_focus_agent,
            herdr::api::herdr_create_workspace,
            herdr::api::herdr_prompt_agent,
            herdr::api::herdr_run_pane,
            herdr::api::herdr_send_keys,
            pty::pty_create,
            pty::pty_attach,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_execute_sync,
            project_agent_pty::commands::project_agent_availability,
            project_agent_pty::commands::project_agent_pty_start,
            project_agent_pty::commands::project_agent_pty_attach,
            project_agent_pty::commands::project_agent_pty_write,
            project_agent_pty::commands::project_agent_pty_resize,
            project_agent_pty::commands::project_agent_pty_stop,
            project_catalog_runtime::docs::project_docs_list,
            project_catalog_runtime::docs::project_docs_read,
            project_catalog_runtime::class_reset::project_class_reset,
            enable_webview2_ime,
            device_pairing::device_list,
            device_pairing::device_list_requests,
            device_pairing::device_describe,
            device_pairing::device_rename,
            device_pairing::device_token_rotate,
            device_pairing::device_token_revoke,
            device_pairing::device_authenticate,
            device_pairing::device_pair_request,
            device_pairing::device_pair_verify,
            device_pairing::device_pair_approve,
            device_pairing::device_pair_reject,
            #[cfg(feature = "webdriver-e2e")]
            e2e_emit_bgm_event,
            #[cfg(feature = "webdriver-e2e")]
            e2e_seed_secure_naia_key,
        ])
        .setup(|app| {
            let app_handle = app.handle().clone();
            // Resolve the bundled Herdr binary (resource_dir/herdr) with a PATH
            // fallback, once, before any Workspace spawn/API call.
            herdr::init_herdr_bin(&app_handle);
            let state: tauri::State<'_, AppState> = app.state();

            // Initialize audit DB
            let audit_db_path = app_handle
                .path()
                .app_config_dir()
                .map(|d| d.join("audit.db"))
                .map_err(|e| format!("Failed to get config dir: {}", e))?;
            if let Some(parent) = audit_db_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let audit_db = audit::init_db(&audit_db_path)
                .map_err(|e| -> Box<dyn std::error::Error> { format!("Failed to init audit DB: {}", e).into() })?;
            app.manage(AuditState { db: audit_db.clone() });
            log_verbose(&format!("[Naia] Audit DB initialized at: {}", audit_db_path.display()));

            // Restore macOS App Sandbox security-scoped bookmarks for persisted ADK folders [R6-C6].
            let restored_bookmarks = mas_adk_ipc::restore_mas_adk_bookmarks(&app_handle);
            if restored_bookmarks > 0 {
                log_both(&format!(
                    "[Naia] Restored {restored_bookmarks} macOS security-scoped ADK bookmark(s)"
                ));
            }

            // Memory: Agent MemorySystem owns <ADK>/naia-settings/memory/store.json.
            // Shell reads that store via memory::get_all_agent_facts(); no separate SQLite DB is needed.

            // Migrate legacy vosk-models ??stt-models
            stt_models::migrate_legacy_vosk_models(&app_handle);

            // OAuth callback HTTP server (#341 ?듭뀡 B ??Linux dev:tauri ??
            // `naia://` 誘몃벑濡??고쉶). ?숈씪 query parameter shape ??
            // process_deep_link_url 洹몃?濡??쒖슜. Best-effort: bind ?ㅽ뙣 ??
            // (port 異⑸룎 ?? 寃쎄퀬留?+ deep-link path 濡쒕쭔 ?숈옉.
            if distribution::detect_current_channel().allows_oauth_loopback_server() {
                let oauth_state_clone = state.oauth_state.clone();
                if let Err(e) =
                    spawn_oauth_callback_server(app_handle.clone(), oauth_state_clone)
                {
                    log_both(&format!("[Naia] {}", e));
                }
            } else {
                log_both("[Naia] MAS App Sandbox: skipping OAuth loopback callback server (using naia:// deep-link)");
            }

            // Register deep-link handler for naia:// URI scheme.
            // macOS schemes are declared in the app bundle Info.plist; runtime
            // registration is unsupported by tauri-plugin-deep-link.
            #[cfg(all(desktop, not(any(target_os = "macos", target_os = "ios"))))]
            app.deep_link().register_all().unwrap_or_else(|e| {
                log_both(&format!("[Naia] Deep link registration failed: {}", e));
            });
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            log_verbose("[Naia] Deep link dynamic registration skipped on Apple platforms");

            let deep_link_handle = app_handle.clone();
            let deep_link_state: tauri::State<'_, AppState> = app.state();
            let oauth_state_ref = deep_link_state.oauth_state.clone();
            let current_oauth_state_ref = oauth_state_ref.clone();
            app.deep_link().on_open_url(move |event| {
                let urls = event.urls();
                for url in urls {
                    process_deep_link_url(
                        url.as_str(),
                        &deep_link_handle,
                        Some(&oauth_state_ref),
                        "plugin",
                    );
                }
            });
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    process_deep_link_url(
                        url.as_str(),
                        &app_handle,
                        Some(&current_oauth_state_ref),
                        "current",
                    );
                }
            }

            platform::start_deep_link_file_watcher(app_handle.clone());
            start_discord_inbox_watcher(app_handle.clone());

            // Set window icon explicitly (prevents default yellow WRY icon on Linux)
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "linux")]
                app_sandbox::cache_linux_recording_window(window.clone());
                let icon_bytes = include_bytes!("../icons/icon.png");
                if let Ok(icon) = tauri::image::Image::from_bytes(icon_bytes) {
                    let _ = window.set_icon(icon);
                }
            }

            // Restore saved window state, otherwise leave the tauri.conf.json
            // default size (1366x768) and center on the current monitor.
            //
            // Migration: the legacy side-app layout saved widths around 380px.
            // Treat any saved width below LEGACY_APP_WIDTH_CAP as stale and
            // discard it so the new desktop-window default takes effect.
            const LEGACY_APP_WIDTH_CAP: u32 = 600;
            if let Some(window) = app.get_webview_window("main") {
                let loaded_state = load_window_state(&app_handle);
                let restored = loaded_state.filter(|s| s.width >= LEGACY_APP_WIDTH_CAP);

                if let Some(saved) = restored {
                    let fitted = monitor_for_window_state(&app_handle, &window, &saved)
                        .map(|monitor| clamp_window_state_to_bounds(saved, monitor_bounds(&monitor)))
                        .unwrap_or(saved);
                    let _ = window.set_size(PhysicalSize::new(fitted.width, fitted.height));
                    let _ = window.set_position(PhysicalPosition::new(fitted.x, fitted.y));
                    if fitted != saved {
                        save_window_state(&app_handle, &fitted);
                        log_verbose(&format!(
                            "[Naia] Window restored and fitted to screen: {}x{} at ({},{}) -> {}x{} at ({},{})",
                            saved.width,
                            saved.height,
                            saved.x,
                            saved.y,
                            fitted.width,
                            fitted.height,
                            fitted.x,
                            fitted.y
                        ));
                    }
                    log_verbose(&format!(
                        "[Naia] Window restored: {}x{} at ({},{})",
                        fitted.width, fitted.height, fitted.x, fitted.y
                    ));
                } else {
                    // Discard any legacy side-app state so the desktop default
                    // is not overwritten on next start.
                    if loaded_state.is_some() {
                        if let Some(path) = window_state_path(&app_handle) {
                            let _ = std::fs::remove_file(&path);
                            log_verbose("[Naia] Discarded legacy side-app window state");
                        }
                    }
                    if let Some(monitor) = window
                        .current_monitor()
                        .ok()
                        .flatten()
                        .or_else(|| window.primary_monitor().ok().flatten())
                    {
                        let fitted = configured_window_state(
                            &app_handle,
                            window.label(),
                            monitor.scale_factor(),
                            monitor_bounds(&monitor),
                        );
                        let _ = window.set_size(PhysicalSize::new(fitted.width, fitted.height));
                        let _ = window.set_position(PhysicalPosition::new(fitted.x, fitted.y));
                        log_verbose(&format!(
                            "[Naia] Window centered: {}x{} at ({},{})",
                            fitted.width, fitted.height, fitted.x, fitted.y
                        ));
                    }
                }
                let _ = window.show();
            }

            // Windows: enable Korean/CJK IME for the WebView2 child windows.
            // Must run after the window is visible and WebView2 is initialized.
            #[cfg(windows)]
            {
                let app_handle_ime = app_handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    let wm = crate::platform::window_manager();
                    if let Ok(handle) = wm.find_window_by_name("Naia", 5000) {
                        if let crate::platform::PlatformHandle::Win32(hwnd_isize) = handle {
                            crate::platform::enable_ime_for_window(hwnd_isize);
                            log_verbose("[Naia] IME enabled for WebView2 (startup)");
                        }
                    }
                    drop(app_handle_ime);
                });
            }

            // WebKit GPU/permission settings for Linux
            #[cfg(target_os = "linux")]
            if let Some(webview_window) = app.get_webview_window("main") {
                let _ = webview_window.with_webview(|webview| {
                    use webkit2gtk::WebViewExt;

                    // EGL crash workaround: WEBKIT_DISABLE_DMABUF_RENDERER=1 (set in main.rs)
                    // keeps HW accel enabled for WebGL (VRM/Three.js) while avoiding
                    // EGL_BAD_PARAMETER on Intel iGPU + XWayland.

                    // Allow only microphone/media permissions (deny all others)
                    webview.inner().connect_permission_request(|_, request| {
                        if request.is::<webkit2gtk::UserMediaPermissionRequest>() {
                            request.allow();
                        } else {
                            request.deny();
                        }
                        true
                    });
                });
            }

            // Windows: auto-allow microphone permission in unattended E2E mode only (#545)
            #[cfg(all(windows, feature = "webdriver-e2e"))]
            if debug_e2e_enabled() {
                if let Some(webview_window) = app.get_webview_window("main") {
                    let res = webview_window.with_webview(|webview| {
                        use webview2_com::Microsoft::Web::WebView2::Win32::{
                            COREWEBVIEW2_PERMISSION_KIND,
                            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                            COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                            ICoreWebView2PermissionRequestedEventArgs,
                            ICoreWebView2PermissionRequestedEventArgs3,
                        };
                        use windows::core::Interface;

                        let controller = webview.controller();
                        let core = match unsafe { controller.CoreWebView2() } {
                            Ok(core) => core,
                            Err(err) => {
                                log_both(&format!(
                                    "[Naia] E2E: failed to get CoreWebView2: {err}"
                                ));
                                return;
                            }
                        };

                        let handler = webview2_com::PermissionRequestedEventHandler::create(Box::new(
                            move |_sender, args: Option<ICoreWebView2PermissionRequestedEventArgs>| -> windows::core::Result<()> {
                                if let Some(args) = args {
                                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                                    match unsafe { args.PermissionKind(&mut kind) } {
                                        Ok(()) => {
                                            let is_microphone = kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE;
                                            if e2e_should_auto_allow_permission(debug_e2e_enabled(), is_microphone) {
                                                match args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                                                    Ok(args3) => {
                                                        if let Err(err) = unsafe {
                                                            args3.SetSavesInProfile(false)
                                                        } {
                                                            log_both(&format!(
                                                                "[Naia] E2E: failed to set SetSavesInProfile(false): {err}"
                                                            ));
                                                        } else if let Err(err) = unsafe {
                                                            args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)
                                                        } {
                                                            log_both(&format!(
                                                                "[Naia] E2E: failed to set microphone permission allow: {err}"
                                                            ));
                                                        }
                                                    }
                                                    Err(err) => {
                                                        log_both(&format!(
                                                            "[Naia] E2E: failed to cast permission args to v3 (SetSavesInProfile): {err}"
                                                        ));
                                                    }
                                                }
                                            }
                                        }
                                        Err(err) => {
                                            log_both(&format!(
                                                "[Naia] E2E: failed to read permission kind: {err}"
                                            ));
                                            return Ok(());
                                        }
                                    }
                                }
                                Ok(())
                            },
                        ));

                        let mut token = Default::default();
                        match unsafe { core.add_PermissionRequested(&handler, &mut token) } {
                            Ok(()) => {
                                log_both(
                                    "[Naia] E2E: WebView2 microphone permission auto-allow installed",
                                );
                            }
                            Err(err) => {
                                log_both(&format!(
                                    "[Naia] E2E: failed to register PermissionRequested handler: {err}"
                                ));
                            }
                        }
                    });
                    if let Err(err) = res {
                        log_both(&format!("[Naia] E2E: with_webview failed: {err}"));
                    }
                } else {
                    log_both("[Naia] E2E: main webview window not found for permission setup");
                }
            }

            // Log session start
            log_both("[Naia] === Session started ===");
            log_verbose(&format!("[Naia] Log files at: {}", log_dir().display()));

            // Minimal startup mode: skip all background process spawning so we
            // can isolate whether keyboard input works with just the bare
            // Tauri + WebView2 shell. Set NAIA_MINIMAL=1 to activate.
            if std::env::var("NAIA_MINIMAL").is_ok() {
                log_both("[Naia] *** MINIMAL MODE ??skipping gateway/agent/orphan cleanup ***");
                let _ = app_handle.emit(
                    "gateway_status",
                    serde_json::json!({ "running": false, "managed": false }),
                );
                return Ok(());
            }

            // Clean up orphan processes from previous sessions
            if !debug_e2e_enabled() {
                platform::cleanup_orphan_processes();
                platform::kill_stale_gateway();
            }
            // ?꿤ascade 怨좎븘(uvicorn facade ?먯옄, PID 誘몄텛?? ?뺣━ ??8910 EADDRINUSE 諛⑹?(R2.2b).
            // dev 諛섎났 湲곕룞 ???댁쟾 ?몄뀡??cascade 媛 ??二쎄퀬 ?⑥븘 ?ㅼ쓬 start_cascade 瑜?留됰뒗??
            // FR-SHELL-ISO (#425): a healthy cascade may be serving the OTHER
            // Naia instance (shared single-GPU runtime) — only a bound-but-
            // unhealthy leftover is an orphan worth cleaning at boot.
            if !debug_e2e_enabled() && !local_cascade_is_healthy() {
                platform::kill_stale_cascade();
            }
            if !debug_e2e_enabled() && !local_voxcpm2_is_healthy() {
                platform::kill_stale_voxcpm2();
            }

            const DESKTOP_WEB_CORE: bool = match option_env!("VITE_NAIA_DESKTOP_WEB_CORE") {
                Some(v) => matches!(v.as_bytes(), b"1" | b"true"),
                None => false,
            };

            if DESKTOP_WEB_CORE {
                log_both("[Naia] Desktop Web+Bridge core active (skipping legacy agent-core and BGM sidecar)");
                if distribution::detect_current_channel().supports_embedded_naia_bridge() {
                    let boot_handle = app_handle.clone();
                    std::thread::spawn(move || {
                        crate::naia_bridge_sidecar::auto_start_sidecar_on_boot(&boot_handle);
                    });
                }
            } else {
                // Spawn Gateway first (Agent connects to it via WebSocket)
                let (gateway_running, gateway_managed) = match spawn_gateway() {
                    Ok(process) => {
                        let managed = process.we_spawned;
                        let has_node_host = process.node_host.is_some();
                        // Write PID files for managed processes
                        if managed {
                            write_pid_file("gateway", process.child.id());
                        }
                        if let Some(ref nh) = process.node_host {
                            write_pid_file("node-host", nh.id());
                        }
                        let mut guard = lock_or_recover(&state.gateway, "state.gateway(setup)");
                        *guard = Some(process);
                        log_both(&format!(
                            "[Naia] Gateway ready (managed={}, node_host={})",
                            managed, has_node_host
                        ));
                        (true, managed)
                    }
                    Err(e) => {
                        log_both(&format!("[Naia] Gateway not available: {}", e));
                        log_both("[Naia] Running without WebSocket gateway (naia-agent handles tools directly)");
                        (false, false)
                    }
                };

                // Emit gateway status to frontend
                let _ = app_handle.emit(
                    "gateway_status",
                    serde_json::json!({ "running": gateway_running, "managed": gateway_managed }),
                );

                // Start periodic health monitoring
                if gateway_running {
                    let shutdown = start_gateway_health_monitor(app_handle.clone());
                    if let Ok(mut guard) = state.health_monitor_shutdown.lock() {
                        *guard = Some(shutdown);
                    }
                }

                if distribution::detect_current_channel().allows_embedded_agent_and_bgm() {
                    // #582 S6b: 시작 조정 — 크래시가 남긴 감독자·Chromium 을 marker 로 회수한다 (계약 4.8).
                    crate::ego_host::reap_current_adk();
                    // Then spawn Agent (naia-agent replaces OpenClaw gateway ??handles all tools directly)
                    let agent_spawn = with_discord_lifecycle(&state.discord_lifecycle, || {
                        ensure_agent_relaunch_not_pending(&state)?;
                        let process = spawn_agent_core(
                            &app_handle,
                            &audit_db,
                            &state.discord_quarantined,
                            &state.discord_pending_reapers,
                            false,
                        )?;
                        let mut guard = lock_or_recover(&state.agent, "state.agent(setup)");
                        *guard = Some(process);
                        Ok::<(), String>(())
                    });
                    match agent_spawn {
                        Ok(()) => {
                            log_both("[Naia] agent-core started");
                            // Emit running:true ??naia-agent is the tool backend after #201
                            let _ = app_handle.emit(
                                "gateway_status",
                                serde_json::json!({ "running": true, "managed": true }),
                            );
                        }
                        Err(e) => {
                            log_both(&format!("[Naia] agent-core not available: {}", e));
                            log_both("[Naia] Running without agent (chat will be unavailable)");
                        }
                    }

                    // Spawn YouTube BGM HTTP server (port 18791) ??#335.
                    // Standalone sidecar because the preferred standalone naia-agent
                    // submodule (lib.rs:912-928) lacks startYoutubeServer(), so the
                    // shell BGM player would otherwise get connection-refused on 18791.
                    // Prefer a free port over silently running without BGM (#637).
                    match spawn_youtube_bgm_server(&app_handle) {
                        Ok(process) => {
                            let port = process.port;
                            let mut guard =
                                lock_or_recover(&state.bgm_server, "state.bgm_server(setup)");
                            *guard = Some(process);
                            let _ = app_handle.emit(
                                "bgm_server_status",
                                serde_json::json!({ "ready": true, "port": port }),
                            );
                        }
                        Err(e) => {
                            log_both(&format!("[Naia] BGM server not available: {}", e));
                            let _ = app_handle.emit(
                                "bgm_server_status",
                                serde_json::json!({ "ready": false, "error": e }),
                            );
                        }
                    }
                } else {
                    log_both("[Naia] MAS App Sandbox: skipping embedded agent-core and BGM sidecar spawn");
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::Destroyed if window.label() == "app-store" => {
                    let _ = window.app_handle().emit("app-store-closed", ());
                }
                tauri::WindowEvent::Moved(pos) if window.label() == "main" => {
                    if let Ok(size) = window.outer_size() {
                        save_window_state(&window.app_handle(), &WindowState {
                            x: pos.x,
                            y: pos.y,
                            width: size.width,
                            height: size.height,
                        });
                    }
                }
                tauri::WindowEvent::Resized(size) if window.label() == "main" => {
                    if let Ok(pos) = window.outer_position() {
                        save_window_state(&window.app_handle(), &WindowState {
                            x: pos.x,
                            y: pos.y,
                            width: size.width,
                            height: size.height,
                        });
                    }
                }
                tauri::WindowEvent::CloseRequested { .. } => {
                    // plugin:window|close hits this before Destroyed. Clean ego-host
                    // lease here so e2e "정상 종료 뒤 lease 가 정리된다" is not racing
                    // a driver that never delivers Destroyed.
                    if should_teardown_for_window(window.label()) {
                        let project_agents: tauri::State<'_, project_agent_pty::ProjectAgentRegistry> =
                            window.state();
                        project_agent_pty::shutdown_project_agent_sessions(&project_agents);
                        crate::ego_host_bridge::stop_blocking("cleanup(close-requested)");
                        crate::ego_host::cleanup_current_adk("cleanup(close-requested)");
                    }
                }
                tauri::WindowEvent::Destroyed => {
					if !should_teardown_for_window(window.label()) {
						log_verbose(&format!(
							"[Naia] Window destroyed without runtime teardown: {}",
							window.label()
						));
						return;
					}
                    shutdown_owned_runtimes(window.app_handle(), "window_destroyed");
                }
                _ => {}
            }
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                log_verbose("[project_agent_pty::shutdown] branch=application_exit");
                let project_agents: tauri::State<'_, project_agent_pty::ProjectAgentRegistry> =
                    app_handle.state();
                project_agent_pty::shutdown_project_agent_sessions(&project_agents);
                naia_bridge_sidecar::stop_global_sidecar();
                shutdown_owned_runtimes(app_handle, "application_exit");
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                if let Some(main_win) = app_handle.get_webview_window("main") {
                    let _ = main_win.unminimize();
                    let _ = main_win.show();
                    let _ = main_win.set_focus();
                }
            }
            _ => {}
        });
}

fn claim_runtime_shutdown_once(flag: &std::sync::atomic::AtomicBool) -> bool {
    !flag.swap(true, std::sync::atomic::Ordering::AcqRel)
}

fn shutdown_owned_runtimes(app_handle: &tauri::AppHandle, reason: &'static str) {
    let state: tauri::State<'_, AppState> = app_handle.state();
    if !claim_runtime_shutdown_once(&state.runtime_shutdown_started) {
        log_verbose(&format!(
            "[Naia] Skipping duplicate owned-runtime teardown (reason={reason})"
        ));
        return;
    }
    log_verbose(&format!(
        "[Naia] Starting owned-runtime teardown (reason={reason})"
    ));

    // Kill Chrome on app exit (not on React component unmount)
    crate::browser::browser_embed_kill();
    // #582 S6b: 정상 종료도 소유 런타임 정리 경로다 (계약 4.8).
    crate::naia_bridge_sidecar::stop_global_sidecar();
    crate::ego_host_bridge::stop_blocking("cleanup(shutdown)"); // #582 S6c
    crate::ego_host::cleanup_current_adk("cleanup(shutdown)");

    // Ollama is a Shell-owned user runtime. Its supervisor
    // closes the process tree before Tauri releases managed state.
    let ollama_runtime: tauri::State<'_, ollama_runtime::RuntimeManager> = app_handle.state();
    ollama_runtime.shutdown();

    // Stop health monitor thread
    if let Ok(guard) = state.health_monitor_shutdown.lock() {
        if let Some(ref flag) = *guard {
            flag.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }

    // Kill agent first (it depends on gateway)
    let agent_lock = state.agent.lock();
    if let Ok(mut guard) = agent_lock {
        if let Some(mut process) = guard.take() {
            log_verbose("[Naia] Terminating agent-core...");
            let _ = graceful_shutdown_and_reap_agent(&mut process);
        }
    }

    // Kill BGM server sidecar (#335) — independent of agent
    let bgm_lock = state.bgm_server.lock();
    if let Ok(mut guard) = bgm_lock {
        if let Some(mut process) = guard.take() {
            log_verbose("[Naia] Terminating BGM server...");
            let _ = process.child.kill();
            let _ = process.child.wait();
        } else {
            // FR-BGM.15 (#517): a spawn still inside its readiness
            // probe has written the PID file but not yet stored the
            // child in state.
            terminate_untracked_bgm_record();
        }
    }
    remove_pid_file("bgm-server");

    // Kill the owned local cascade tree (R2.2b).
    if let Ok(mut guard) = state.cascade.lock() {
        if let Some(mut process) = guard.take() {
            log_verbose("[Naia] Terminating local cascade...");
            process.terminate();
        }
    }
    remove_pid_file("cascade");

    if let Ok(mut guard) = state.voxcpm2.lock() {
        if let Some(mut process) = guard.take() {
            log_verbose("[Naia] Terminating local Naia Host TensorRT service...");
            process.terminate_and_reap();
        }
    }
    remove_pid_file("voxcpm2");

    // Kill Node Host + Gateway (only if we spawned)
    let gateway_lock = state.gateway.lock();
    if let Ok(mut guard) = gateway_lock {
        if let Some(mut process) = guard.take() {
            if let Some(ref mut nh) = process.node_host {
                log_verbose("[Naia] Terminating Node Host...");
                let _ = nh.kill();
                let _ = nh.wait();
            }
            remove_pid_file("node-host");
            if process.we_spawned {
                log_verbose("[Naia] Terminating Gateway (we spawned it)...");
                let _ = process.child.kill();
                let _ = process.child.wait();
                remove_pid_file("gateway");
            } else {
                log_verbose("[Naia] Gateway not managed by us — leaving it running");
            }
        }
    }
    log_both(&format!("[Naia] === Session ended ({reason}) ==="));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_e2e_should_auto_allow_permission() {
        assert_eq!(e2e_should_auto_allow_permission(true, true), true);
        assert_eq!(e2e_should_auto_allow_permission(true, false), false);
        assert_eq!(e2e_should_auto_allow_permission(false, true), false);
        assert_eq!(e2e_should_auto_allow_permission(false, false), false);
    }

    #[test]
    fn runtime_shutdown_guard_claims_exactly_once_across_window_destroy_and_cmd_q_exit() {
        let flag = std::sync::atomic::AtomicBool::new(false);
        assert!(claim_runtime_shutdown_once(&flag));
        assert!(!claim_runtime_shutdown_once(&flag));
        assert!(!claim_runtime_shutdown_once(&flag));
    }

    #[test]
    fn released_voice_profiles_pass_undecided_amount_to_kind_only_reservation() {
        let registry = embedded_voxcpm2_profile_registry();
        for profile in registry
            .entries
            .iter()
            .filter(|entry| entry.status == VOXCPM2_STATUS_RELEASED)
        {
            assert_eq!(
                approved_voxcpm2_reservation_bytes(&profile.id),
                None,
                "{} must remain unestimated until its reservation amount is approved",
                profile.id
            );
            let request = voxcpm2_reservation_request(
                "vulkan:uuid:fixture".to_string(),
                &profile.id,
            );
            assert_eq!(request.device_id, "vulkan:uuid:fixture");
            assert_eq!(request.kind, vram_reservation::LocalModelKind::Voice);
            assert_eq!(request.workload_id, profile.id);
            assert_eq!(request.reservation_bytes, None);
        }
    }

    #[test]
    fn debug_scripts_pin_is_the_live_voxcpm2_archive_size() {
        let path = voxcpm2_scripts_download_manifest_path();
        assert!(
            path.is_file(),
            "canonical download-manifest missing: {}",
            path.display()
        );
        let raw = std::fs::read_to_string(&path).unwrap();
        let manifest: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(manifest["archive"]["bytes"].as_u64(), Some(2496064260));
        assert_ne!(manifest["archive"]["bytes"].as_u64(), Some(2494187310));
    }

    #[test]
    fn registry_rejects_unknown_status() {
        let json_template = |status: &str| {
            format!(
                r#"{{
                    "schemaVersion": 1,
                    "generatedFrom": {{
                        "repository": "nextain/voxcpm2-tensorrt",
                        "path": "src/voxcpm2_tensorrt/profiles.py",
                        "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                    }},
                    "entries": [
                        {{
                            "id": "test_profile",
                            "os": "windows",
                            "accelerator": "cuda",
                            "backend": "tensorrt_locdit",
                            "minVramGiB": 6,
                            "status": "{status}",
                            "notes": "test"
                        }}
                    ]
                }}"#
            )
        };
        for bad_status in &["unknown", "deprecated", "beta", "experimental", ""] {
            let raw = json_template(bad_status);
            let res = parse_voxcpm2_profile_registry(&raw);
            assert!(res.is_err(), "status '{bad_status}' must be rejected");
        }
    }

    #[test]
    fn registry_accepts_each_known_status() {
        let statuses = ["released", "preview", "planned"];
        for status in statuses {
            let raw = format!(
                r#"{{
                    "schemaVersion": 1,
                    "generatedFrom": {{
                        "repository": "nextain/voxcpm2-tensorrt",
                        "path": "src/voxcpm2_tensorrt/profiles.py",
                        "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                    }},
                    "entries": [
                        {{
                            "id": "profile_for_{status}",
                            "os": "linux",
                            "accelerator": "cuda",
                            "backend": "tensorrt_locdit",
                            "minVramGiB": 6,
                            "status": "{status}",
                            "notes": "test"
                        }}
                    ]
                }}"#
            );
            let parsed = parse_voxcpm2_profile_registry(&raw).expect("known status must be accepted");
            assert_eq!(parsed.entries.len(), 1);
            assert_eq!(parsed.entries[0].status, status);
        }
    }

    #[test]
    fn registry_rejects_each_missing_required_field() {
        let base: serde_json::Value = serde_json::json!({
            "schemaVersion": 1,
            "generatedFrom": {
                "repository": "nextain/voxcpm2-tensorrt",
                "path": "src/voxcpm2_tensorrt/profiles.py",
                "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
            },
            "entries": [
                {
                    "id": "windows_trt_6g",
                    "os": "windows",
                    "accelerator": "cuda",
                    "backend": "tensorrt_locdit",
                    "minVramGiB": 6,
                    "status": "released",
                    "notes": "test"
                }
            ]
        });

        // 1) schemaVersion
        let mut val = base.clone();
        val.as_object_mut().unwrap().remove("schemaVersion");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing schemaVersion must be rejected");

        // 2) generatedFrom
        let mut val = base.clone();
        val.as_object_mut().unwrap().remove("generatedFrom");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing generatedFrom must be rejected");

        // 3) generatedFrom.repository
        let mut val = base.clone();
        val["generatedFrom"].as_object_mut().unwrap().remove("repository");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing generatedFrom.repository must be rejected");

        // 4) generatedFrom.path
        let mut val = base.clone();
        val["generatedFrom"].as_object_mut().unwrap().remove("path");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing generatedFrom.path must be rejected");

        // 5) generatedFrom.sourceSha256
        let mut val = base.clone();
        val["generatedFrom"].as_object_mut().unwrap().remove("sourceSha256");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing generatedFrom.sourceSha256 must be rejected");

        // 6) entries
        let mut val = base.clone();
        val.as_object_mut().unwrap().remove("entries");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entries must be rejected");

        // 7) entry.id
        let mut val = base.clone();
        val["entries"][0].as_object_mut().unwrap().remove("id");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entry.id must be rejected");

        // 8) entry.os
        let mut val = base.clone();
        val["entries"][0].as_object_mut().unwrap().remove("os");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entry.os must be rejected");

        // 9) entry.accelerator
        let mut val = base.clone();
        val["entries"][0].as_object_mut().unwrap().remove("accelerator");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entry.accelerator must be rejected");

        // 10) entry.backend
        let mut val = base.clone();
        val["entries"][0].as_object_mut().unwrap().remove("backend");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entry.backend must be rejected");

        // 11) entry.status
        let mut val = base.clone();
        val["entries"][0].as_object_mut().unwrap().remove("status");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entry.status must be rejected");

        // 12) entry.notes
        let mut val = base.clone();
        val["entries"][0].as_object_mut().unwrap().remove("notes");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entry.notes must be rejected");

        // 13) entry.minVramGiB
        let mut val = base.clone();
        val["entries"][0].as_object_mut().unwrap().remove("minVramGiB");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "missing entry.minVramGiB must be rejected");
    }

    #[test]
    fn registry_rejects_wrong_field_type() {
        let base: serde_json::Value = serde_json::json!({
            "schemaVersion": 1,
            "generatedFrom": {
                "repository": "nextain/voxcpm2-tensorrt",
                "path": "src/voxcpm2_tensorrt/profiles.py",
                "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
            },
            "entries": [
                {
                    "id": "windows_trt_6g",
                    "os": "windows",
                    "accelerator": "cuda",
                    "backend": "tensorrt_locdit",
                    "minVramGiB": 6,
                    "status": "released",
                    "notes": "test"
                }
            ]
        });

        // 1) schemaVersion not integer (string)
        let mut val = base.clone();
        val["schemaVersion"] = serde_json::json!("1");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "schemaVersion as string must be rejected");

        // 2) generatedFrom not object (string)
        let mut val = base.clone();
        val["generatedFrom"] = serde_json::json!("invalid");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "generatedFrom as string must be rejected");

        // 3) generatedFrom.repository not string (number)
        let mut val = base.clone();
        val["generatedFrom"]["repository"] = serde_json::json!(123);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "generatedFrom.repository as number must be rejected");

        // 4) generatedFrom.path not string (boolean)
        let mut val = base.clone();
        val["generatedFrom"]["path"] = serde_json::json!(true);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "generatedFrom.path as boolean must be rejected");

        // 5) generatedFrom.sourceSha256 not string (array)
        let mut val = base.clone();
        val["generatedFrom"]["sourceSha256"] = serde_json::json!([]);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "generatedFrom.sourceSha256 as array must be rejected");

        // 6) entries not array (object)
        let mut val = base.clone();
        val["entries"] = serde_json::json!({});
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entries as object must be rejected");

        // 7) entry.id not string (number)
        let mut val = base.clone();
        val["entries"][0]["id"] = serde_json::json!(123);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entry.id as number must be rejected");

        // 8) entry.os not string (number)
        let mut val = base.clone();
        val["entries"][0]["os"] = serde_json::json!(123);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entry.os as number must be rejected");

        // 9) entry.accelerator not string (boolean)
        let mut val = base.clone();
        val["entries"][0]["accelerator"] = serde_json::json!(false);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entry.accelerator as boolean must be rejected");

        // 10) entry.backend not string (null)
        let mut val = base.clone();
        val["entries"][0]["backend"] = serde_json::Value::Null;
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entry.backend as null must be rejected");

        // 11) entry.status not string (number)
        let mut val = base.clone();
        val["entries"][0]["status"] = serde_json::json!(1);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entry.status as number must be rejected");

        // 12) entry.notes not string (array)
        let mut val = base.clone();
        val["entries"][0]["notes"] = serde_json::json!(["note"]);
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entry.notes as array must be rejected");

        // 13) entry.minVramGiB not integer (string)
        let mut val = base.clone();
        val["entries"][0]["minVramGiB"] = serde_json::json!("6");
        assert!(parse_voxcpm2_profile_registry(&val.to_string()).is_err(), "entry.minVramGiB as string must be rejected");
    }

    #[test]
    fn registry_rejects_unsupported_schema_version() {
        let template = |v: i32| {
            format!(
                r#"{{
                    "schemaVersion": {v},
                    "generatedFrom": {{
                        "repository": "nextain/voxcpm2-tensorrt",
                        "path": "src/voxcpm2_tensorrt/profiles.py",
                        "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                    }},
                    "entries": []
                }}"#
            )
        };
        for unsupported in [0, 2, 3, 99] {
            let raw = template(unsupported);
            assert!(parse_voxcpm2_profile_registry(&raw).is_err(), "schemaVersion {unsupported} must be rejected");
        }
    }

    #[test]
    fn registry_rejects_duplicate_profile_id() {
        let raw = r#"{
            "schemaVersion": 1,
            "generatedFrom": {
                "repository": "nextain/voxcpm2-tensorrt",
                "path": "src/voxcpm2_tensorrt/profiles.py",
                "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
            },
            "entries": [
                {
                    "id": "windows_trt_6g",
                    "os": "windows",
                    "accelerator": "cuda",
                    "backend": "tensorrt_locdit",
                    "minVramGiB": 6,
                    "status": "released",
                    "notes": "first"
                },
                {
                    "id": "windows_trt_6g",
                    "os": "windows",
                    "accelerator": "cuda",
                    "backend": "tensorrt_locdit",
                    "minVramGiB": 6,
                    "status": "released",
                    "notes": "duplicate"
                }
            ]
        }"#;
        assert!(parse_voxcpm2_profile_registry(raw).is_err(), "duplicate profile ID must be rejected");
    }

    #[test]
    fn manifest_rejects_unregistered_profile_id() {
        let registry = VoxCpm2ProfileRegistry {
            schema_version: 1,
            generated_from: VoxCpm2RegistryGeneratedFrom {
                repository: "nextain/voxcpm2-tensorrt".to_string(),
                path: "src/voxcpm2_tensorrt/profiles.py".to_string(),
                source_sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".to_string(),
            },
            entries: vec![
                VoxCpm2RegistryEntry {
                    id: "windows_trt_6g".to_string(),
                    os: "windows".to_string(),
                    accelerator: "cuda".to_string(),
                    backend: "tensorrt_locdit".to_string(),
                    min_vram_gi_b: 6,
                    status: "released".to_string(),
                    notes: "notes".to_string(),
                },
            ],
        };

        let valid_manifest = VoxCpm2DownloadManifest {
            schema_version: 1,
            profile: "windows_trt_6g".to_string(),
            artifact_manifest_sha256: "5dc02662267f79489896621d39f975af1d081bba49fecf5daac2a1a78e0a4ce5".to_string(),
            archive: VoxCpm2DownloadArchive {
                url: "https://stnaiapub83b29893.blob.core.windows.net/test.zip".to_string(),
                sha256: "0057dcd5d440ac2bd736bc407df7822cb66b628ad031024877dd425e8ed2db33".to_string(),
                bytes: 1000,
                unpacked_bytes: 2000,
                files: 10,
            },
        };

        assert!(validate_voxcpm2_download_manifest(&valid_manifest, Some(&registry)).is_ok());

        let mut unregistered_manifest = valid_manifest.clone();
        unregistered_manifest.profile = "unknown_profile_99g".to_string();
        assert!(validate_voxcpm2_download_manifest(&unregistered_manifest, Some(&registry)).is_err());

        let mut bad_sha = valid_manifest.clone();
        bad_sha.artifact_manifest_sha256 = "not_a_sha256".to_string();
        assert!(validate_voxcpm2_download_manifest(&bad_sha, Some(&registry)).is_err());

        let mut zero_bytes = valid_manifest.clone();
        zero_bytes.archive.bytes = 0;
        assert!(validate_voxcpm2_download_manifest(&zero_bytes, Some(&registry)).is_err());

        let mut zero_unpacked = valid_manifest.clone();
        zero_unpacked.archive.unpacked_bytes = 0;
        assert!(validate_voxcpm2_download_manifest(&zero_unpacked, Some(&registry)).is_err());

        let mut too_large = valid_manifest.clone();
        too_large.archive.unpacked_bytes = 17 * 1024 * 1024 * 1024;
        assert!(validate_voxcpm2_download_manifest(&too_large, Some(&registry)).is_err());

        let mut zero_files = valid_manifest.clone();
        zero_files.archive.files = 0;
        assert!(validate_voxcpm2_download_manifest(&zero_files, Some(&registry)).is_err());

        let mut too_many_files = valid_manifest.clone();
        too_many_files.archive.files = 100_001;
        assert!(validate_voxcpm2_download_manifest(&too_many_files, Some(&registry)).is_err());

        let mut bad_url = valid_manifest.clone();
        bad_url.archive.url = "http://insecure.example.com/test.zip".to_string();
        assert!(validate_voxcpm2_download_manifest(&bad_url, Some(&registry)).is_err());
    }

    #[test]
    fn artifact_validation_is_released_only() {
        let registry = VoxCpm2ProfileRegistry {
            schema_version: 1,
            generated_from: VoxCpm2RegistryGeneratedFrom {
                repository: "nextain/voxcpm2-tensorrt".to_string(),
                path: "src/voxcpm2_tensorrt/profiles.py".to_string(),
                source_sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".to_string(),
            },
            entries: vec![
                VoxCpm2RegistryEntry {
                    id: "windows_trt_6g".to_string(),
                    os: "windows".to_string(),
                    accelerator: "cuda".to_string(),
                    backend: "tensorrt_locdit".to_string(),
                    min_vram_gi_b: 6,
                    status: "released".to_string(),
                    notes: "notes".to_string(),
                },
                VoxCpm2RegistryEntry {
                    id: "linux_vulkan_8g".to_string(),
                    os: "linux".to_string(),
                    accelerator: "vulkan".to_string(),
                    backend: "vulkan_cpp".to_string(),
                    min_vram_gi_b: 8,
                    status: "preview".to_string(),
                    notes: "notes".to_string(),
                },
                VoxCpm2RegistryEntry {
                    id: "linux_rocm_8g".to_string(),
                    os: "linux".to_string(),
                    accelerator: "rocm".to_string(),
                    backend: "torch".to_string(),
                    min_vram_gi_b: 8,
                    status: "planned".to_string(),
                    notes: "notes".to_string(),
                },
            ],
        };

        let cases = [
            ("windows_trt_6g", "released", true),
            ("linux_vulkan_8g", "preview", false),
            ("linux_rocm_8g", "planned", false),
        ];

        for (id, status, should_pass) in cases {
            let res = validate_voxcpm2_artifact_profile(id, &registry);
            if should_pass {
                assert!(
                    res.is_ok(),
                    "profile with status '{status}' should pass artifact validation, got: {:?}",
                    res
                );
            } else {
                assert!(
                    res.is_err(),
                    "profile with status '{status}' must be rejected in artifact validation"
                );
            }
        }
    }

    #[test]
    fn registry_path_source_precedence() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        let env_file = root.join("env-profile-registry.json");
        let debug_pin_file = root.join("debug-pin-profile-registry.json");
        let resource_dir = root.join("resources");
        let resource_file = resource_dir.join("voxcpm2-runtime").join("profile-registry.json");

        std::fs::write(&env_file, "env").unwrap();
        std::fs::write(&debug_pin_file, "debug_pin").unwrap();
        std::fs::create_dir_all(resource_file.parent().unwrap()).unwrap();
        std::fs::write(&resource_file, "resource").unwrap();

        let cases = [
            (Some(&env_file), Some(&debug_pin_file), Some(&resource_dir), true, Some(&env_file)),
            (Some(&env_file), None, Some(&resource_dir), false, Some(&env_file)),
            (None, Some(&debug_pin_file), Some(&resource_dir), true, Some(&debug_pin_file)),
            (None, Some(&debug_pin_file), Some(&resource_dir), false, Some(&resource_file)),
            (None, None, Some(&resource_dir), true, Some(&resource_file)),
            (None, None, Some(&resource_dir), false, Some(&resource_file)),
            (None, None, None, true, None),
            (None, None, None, false, None),
        ];

        for (env, pin, res, is_debug, expected) in cases {
            let actual = resolve_voxcpm2_profile_registry_path_from(
                env.map(|p| p.as_path()),
                pin.map(|p| p.as_path()),
                res.map(|p| p.as_path()),
                is_debug,
            );
            assert_eq!(
                actual.as_deref(),
                expected.map(|p| p.as_path()),
                "precedence mismatch for env={:?}, pin={:?}, res={:?}, is_debug={}",
                env, pin, res, is_debug
            );
        }
    }

    #[test]
    fn manifest_reader_rejects_preview_and_planned_accepts_released() {
        let tmp = tempfile::tempdir().unwrap();
        let manifest_path = tmp.path().join("download-manifest.json");
        let registry_path = tmp.path().join("profile-registry.json");

        let registry_content = r#"{
            "schemaVersion": 1,
            "generatedFrom": {
                "repository": "nextain/voxcpm2-tensorrt",
                "path": "src/voxcpm2_tensorrt/profiles.py",
                "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
            },
            "entries": [
                {
                    "id": "windows_trt_6g",
                    "os": "windows",
                    "accelerator": "cuda",
                    "backend": "tensorrt_locdit",
                    "minVramGiB": 6,
                    "status": "released",
                    "notes": "released note"
                },
                {
                    "id": "linux_vulkan_8g",
                    "os": "linux",
                    "accelerator": "vulkan",
                    "backend": "vulkan_cpp",
                    "minVramGiB": 8,
                    "status": "preview",
                    "notes": "preview note"
                },
                {
                    "id": "linux_rocm_8g",
                    "os": "linux",
                    "accelerator": "rocm",
                    "backend": "torch",
                    "minVramGiB": 8,
                    "status": "planned",
                    "notes": "planned note"
                }
            ]
        }"#;
        std::fs::write(&registry_path, registry_content).unwrap();

        let base_manifest = VoxCpm2DownloadManifest {
            schema_version: 1,
            profile: "windows_trt_6g".to_string(),
            artifact_manifest_sha256: "5dc02662267f79489896621d39f975af1d081bba49fecf5daac2a1a78e0a4ce5".to_string(),
            archive: VoxCpm2DownloadArchive {
                url: "https://stnaiapub83b29893.blob.core.windows.net/test.zip".to_string(),
                sha256: "0057dcd5d440ac2bd736bc407df7822cb66b628ad031024877dd425e8ed2db33".to_string(),
                bytes: 1000,
                unpacked_bytes: 2000,
                files: 10,
            },
        };

        // 1) released profile: windows_trt_6g -> must pass
        let mut manifest = base_manifest.clone();
        manifest.profile = "windows_trt_6g".to_string();
        std::fs::write(&manifest_path, serde_json::to_string(&manifest).unwrap()).unwrap();
        let res = read_voxcpm2_download_manifest(&manifest_path);
        assert!(res.is_ok(), "released profile must be accepted: {:?}", res);
        assert_eq!(res.unwrap().profile, "windows_trt_6g");

        // 2) preview profile: linux_vulkan_8g -> must be rejected
        manifest.profile = "linux_vulkan_8g".to_string();
        std::fs::write(&manifest_path, serde_json::to_string(&manifest).unwrap()).unwrap();
        let res = read_voxcpm2_download_manifest(&manifest_path);
        assert!(res.is_err(), "preview profile must be rejected");
        let err = res.err().unwrap();
        assert!(
            err.contains("preview") && err.contains("only 'released' is allowed"),
            "expected preview rejection message, got: {err}"
        );

        // 3) planned profile: linux_rocm_8g -> must be rejected
        manifest.profile = "linux_rocm_8g".to_string();
        std::fs::write(&manifest_path, serde_json::to_string(&manifest).unwrap()).unwrap();
        let res = read_voxcpm2_download_manifest(&manifest_path);
        assert!(res.is_err(), "planned profile must be rejected");
        let err = res.err().unwrap();
        assert!(
            err.contains("planned") && err.contains("only 'released' is allowed"),
            "expected planned rejection message, got: {err}"
        );
    }

    #[test]
    fn manifest_reader_registry_fallback_and_error_handling() {
        let tmp = tempfile::tempdir().unwrap();
        let manifest_path = tmp.path().join("download-manifest.json");
        let registry_path = tmp.path().join("profile-registry.json");

        let valid_manifest = VoxCpm2DownloadManifest {
            schema_version: 1,
            profile: "windows_trt_6g".to_string(),
            artifact_manifest_sha256: "5dc02662267f79489896621d39f975af1d081bba49fecf5daac2a1a78e0a4ce5".to_string(),
            archive: VoxCpm2DownloadArchive {
                url: "https://stnaiapub83b29893.blob.core.windows.net/test.zip".to_string(),
                sha256: "0057dcd5d440ac2bd736bc407df7822cb66b628ad031024877dd425e8ed2db33".to_string(),
                bytes: 1000,
                unpacked_bytes: 2000,
                files: 10,
            },
        };
        std::fs::write(&manifest_path, serde_json::to_string(&valid_manifest).unwrap()).unwrap();

        // Case 1: 파일 없음 (registry file absent) -> passes via embedded registry fallback
        assert!(!registry_path.exists());
        let res_missing = read_voxcpm2_download_manifest(&manifest_path);
        assert!(
            res_missing.is_ok(),
            "when profile-registry.json is missing, embedded registry fallback must pass: {:?}",
            res_missing
        );
        assert_eq!(res_missing.unwrap().profile, "windows_trt_6g");

        // Case 2: 깨진 JSON (corrupted JSON) -> must reject with error
        std::fs::write(&registry_path, "{ broken json content").unwrap();
        let res_corrupted = read_voxcpm2_download_manifest(&manifest_path);
        assert!(
            res_corrupted.is_err(),
            "corrupted registry JSON must be rejected, got: {:?}",
            res_corrupted
        );
        let err = res_corrupted.err().unwrap();
        assert!(
            err.contains("JSON is invalid") || err.contains("Could not read"),
            "expected JSON invalid error, got: {err}"
        );

        // Case 3: 스키마 틀림 (invalid schema version or missing required field) -> must reject with error
        let bad_schema = r#"{
            "schemaVersion": 999,
            "generatedFrom": {
                "repository": "nextain/voxcpm2-tensorrt",
                "path": "src/voxcpm2_tensorrt/profiles.py",
                "sourceSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
            },
            "entries": []
        }"#;
        std::fs::write(&registry_path, bad_schema).unwrap();
        let res_bad_schema = read_voxcpm2_download_manifest(&manifest_path);
        assert!(
            res_bad_schema.is_err(),
            "unsupported schema version must be rejected, got: {:?}",
            res_bad_schema
        );
        let err = res_bad_schema.err().unwrap();
        assert!(
            err.contains("unsupported schema version"),
            "expected unsupported schema version error, got: {err}"
        );
    }

    #[test]
    fn manifest_validation_without_registry_file_uses_released_registry_rows() {
        let tmp = tempfile::tempdir().unwrap();
        let manifest_path = tmp.path().join("download-manifest.json");
        let registry_path = tmp.path().join("profile-registry.json");
        assert!(!registry_path.exists());

        let base_manifest = VoxCpm2DownloadManifest {
            schema_version: 1,
            profile: String::new(),
            artifact_manifest_sha256: "5dc02662267f79489896621d39f975af1d081bba49fecf5daac2a1a78e0a4ce5".to_string(),
            archive: VoxCpm2DownloadArchive {
                url: "https://stnaiapub83b29893.blob.core.windows.net/test.zip".to_string(),
                sha256: "0057dcd5d440ac2bd736bc407df7822cb66b628ad031024877dd425e8ed2db33".to_string(),
                bytes: 1000,
                unpacked_bytes: 2000,
                files: 10,
            },
        };

        let registry = embedded_voxcpm2_profile_registry();
        assert_eq!(registry.entries.len(), 5);

        for profile in &registry.entries {
            let mut manifest = base_manifest.clone();
            manifest.profile = profile.id.clone();

            let direct_res = validate_voxcpm2_download_manifest(&manifest, None);

            std::fs::write(&manifest_path, serde_json::to_string(&manifest).unwrap()).unwrap();
            let reader_res = read_voxcpm2_download_manifest(&manifest_path);

            if profile.status == VOXCPM2_STATUS_RELEASED {
                assert!(direct_res.is_ok(), "{} must be accepted as released: {direct_res:?}", profile.id);
                assert!(reader_res.is_ok(), "{} must be accepted via reader fallback: {reader_res:?}", profile.id);
            } else {
                assert!(direct_res.is_err(), "{} must not be accepted for artifacts", profile.id);
                assert!(reader_res.is_err(), "{} must not be accepted via reader fallback", profile.id);
                assert!(
                    direct_res.unwrap_err().contains("only 'released' is allowed"),
                    "{} must be rejected because it is not released",
                    profile.id
                );
            }
        }
    }

    #[test]
    fn embedded_registry_matches_fixed_json_file() {
        let scripts_pin_path = voxcpm2_scripts_profile_registry_path();
        assert!(scripts_pin_path.is_file(), "fixed JSON registry file must exist at {}", scripts_pin_path.display());
        let fixed_file_content = std::fs::read_to_string(&scripts_pin_path)
            .expect("should read fixed profile registry JSON file");

        assert_eq!(
            EMBEDDED_VOXCPM2_PROFILE_REGISTRY_JSON,
            fixed_file_content,
            "embedded JSON string must match fixed file content exactly"
        );

        let parsed_from_file = parse_voxcpm2_profile_registry(&fixed_file_content)
            .expect("fixed profile registry JSON must be valid");
        let embedded_reg = embedded_voxcpm2_profile_registry();
        assert_eq!(
            embedded_reg,
            &parsed_from_file,
            "embedded registry struct must match parsed fixed file struct"
        );

        assert_eq!(embedded_reg.schema_version, 1);
        assert_eq!(embedded_reg.entries.len(), 5);

        let entries_map: std::collections::HashMap<_, _> = embedded_reg
            .entries
            .iter()
            .map(|e| (e.id.as_str(), e.status.as_str()))
            .collect();

        assert_eq!(entries_map.get("windows_trt_6g"), Some(&"released"), "windows_trt_6g must be released");
        assert_eq!(entries_map.get("linux_trt_6g"), Some(&"released"), "linux_trt_6g must be released");
        assert_eq!(entries_map.get("linux_vulkan_8g"), Some(&"preview"), "linux_vulkan_8g must be preview");
        assert_eq!(entries_map.get("linux_rocm_8g"), Some(&"planned"), "linux_rocm_8g must be planned");
        assert_eq!(entries_map.get("windows_vulkan_8g"), Some(&"planned"), "windows_vulkan_8g must be planned");
    }

    #[test]
    fn relaunch_guard_rejects_overlap_and_can_be_released() {
        let pending = std::sync::atomic::AtomicBool::new(false);

        assert!(claim_agent_relaunch(&pending).is_ok());
        assert!(claim_agent_relaunch(&pending).is_err());

        pending.store(false, std::sync::atomic::Ordering::Release);
        assert!(claim_agent_relaunch(&pending).is_ok());
    }

    #[test]
    fn startup_message_cache_clears_and_rejects_stale_adk_sources() {
        let adk_a = "/tmp/naia-adk-a";
        let adk_b = "/tmp/naia-adk-b";
        let auth_a = r#"{"type":"auth_update","naiaKey":"a"}"#;
        let auth_b = r#"{"type":"auth_update","naiaKey":"b"}"#;
        let mut cache = StartupMessageCache::default();

        assert!(cache.set_scope(adk_a).unwrap());
        cache
            .store(auth_a.to_string(), "auth_update", Some(adk_a))
            .unwrap();
        assert_eq!(cache.replay(), vec![auth_a.to_string()]);

        assert!(cache.set_scope(adk_b).unwrap());
        assert!(cache.replay().is_empty());
        assert!(cache
            .store(auth_a.to_string(), "auth_update", Some(adk_a))
            .is_err());
        cache
            .store(auth_b.to_string(), "auth_update", Some(adk_b))
            .unwrap();
        assert_eq!(cache.replay(), vec![auth_b.to_string()]);

        assert!(cache.set_scope(adk_a).unwrap());
        assert!(cache.replay().is_empty());
    }

    #[test]
    fn startup_message_cache_requires_a_bound_source() {
        let mut cache = StartupMessageCache::default();
        let auth = r#"{"type":"auth_update","naiaKey":"a"}"#;

        assert!(cache.store(auth.to_string(), "auth_update", None).is_err());
        assert!(cache.validate_source(None).is_err());
        assert!(cache.set_scope("  ").is_err());
    }

    #[test]
    fn app_store_origin_accepts_azure_and_canonical_naia_hosts() {
        assert!(is_trusted_app_store_origin("https://dev.naia.land"));
        assert!(is_trusted_app_store_origin("https://www.naia.land"));
        assert!(is_trusted_app_store_origin("https://naia.land"));
        assert!(is_trusted_app_store_origin("https://naia.nextain.io"));
    }

    #[test]
    fn app_store_origin_rejects_suffix_and_transport_spoofing() {
        assert!(!is_trusted_app_store_origin("https://dev.naia.land.evil.test"));
        assert!(!is_trusted_app_store_origin("http://dev.naia.land"));
        assert!(!is_trusted_app_store_origin("https://evil.test"));
    }

    fn write_test_file(path: &std::path::Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"fixture").unwrap();
    }

    #[test]
    fn secure_store_round_trip_preserves_entries_in_selected_adk_private_file() {
        let adk = tempfile::tempdir().unwrap();
        let path = secure_store_path_for_adk(adk.path().to_str().unwrap()).unwrap();

        secure_store_set_at_path(&path, "naiaKey", "naia-test-key").unwrap();
        secure_store_set_at_path(&path, "app:slides:token", "app-secret").unwrap();

        assert_eq!(
            secure_store_get_at_path(&path, "naiaKey").unwrap().as_deref(),
            Some("naia-test-key")
        );
        assert_eq!(
            secure_store_get_at_path(&path, "app:slides:token")
                .unwrap()
                .as_deref(),
            Some("app-secret")
        );
        assert_eq!(secure_store_get_at_path(&path, "missing").unwrap(), None);
        assert_eq!(path, adk.path().join("data-private").join("secure-keys.dat"));

        secure_store_delete_at_path(&path, "naiaKey").unwrap();
        assert_eq!(secure_store_get_at_path(&path, "naiaKey").unwrap(), None);
        assert_eq!(
            secure_store_get_at_path(&path, "app:slides:token")
                .unwrap()
                .as_deref(),
            Some("app-secret")
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn secure_store_rejects_unapproved_keys_and_relative_adk_paths() {
        assert!(!secure_store_key_allowed("password"));
        assert!(!secure_store_key_allowed("app:"));
        assert!(!secure_store_key_allowed("app:slides/escape"));
        assert!(secure_store_key_allowed("app:slides:token"));
        assert!(secure_store_key_allowed("naiaKey"));
        assert_eq!(
            secure_store_path_for_adk("relative-adk").unwrap_err(),
            "adk_path_must_be_absolute"
        );
    }

    #[test]
    fn secure_store_rejects_a_stale_selected_adk_path() {
        let adk = tempfile::tempdir().unwrap();
        let current = secure_store_path_for_adk(adk.path().to_str().unwrap()).unwrap();
        let other = tempfile::tempdir().unwrap();
        let other_path = secure_store_path_for_adk(other.path().to_str().unwrap()).unwrap();

        assert!(secure_store_expected_path_matches(None, &current).is_ok());
        assert!(secure_store_expected_path_matches(
            Some(current.to_str().unwrap()),
            &current
        )
        .is_ok());
        assert_eq!(
            secure_store_expected_path_matches(Some(other_path.to_str().unwrap()), &current)
                .unwrap_err(),
            "secure_store_adk_changed"
        );
    }

    #[test]
    fn secure_store_rejects_malformed_or_non_object_files() {
        let adk = tempfile::tempdir().unwrap();
        let path = secure_store_path_for_adk(adk.path().to_str().unwrap()).unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();

        std::fs::write(&path, b"not-json").unwrap();
        assert_eq!(
            secure_store_get_at_path(&path, "naiaKey").unwrap_err(),
            "secure_store_invalid_json"
        );

        std::fs::write(&path, b"[]").unwrap();
        assert_eq!(
            secure_store_get_at_path(&path, "naiaKey").unwrap_err(),
            "secure_store_invalid_object"
        );
    }

    #[test]
    fn cli_file_resolves_relative_to_invocation_cwd() {
        let cwd = tempfile::tempdir().unwrap();
        let file = cwd.path().join("notes").join("hello.md");
        write_test_file(&file);
        let args = vec!["naia-shell".to_string(), "notes/hello.md".to_string()];

        assert_eq!(
            resolve_cli_file(&args, cwd.path()),
            Some(
                dunce::canonicalize(file)
                    .unwrap()
                    .to_string_lossy()
                    .to_string()
            )
        );
    }

    #[test]
    fn cli_file_skips_flags_deep_links_missing_paths_and_directories() {
        let cwd = tempfile::tempdir().unwrap();
        let file = cwd.path().join("actual file.txt");
        write_test_file(&file);
        let args = vec![
            "naia-shell".to_string(),
            "--verbose".to_string(),
            "naia://auth/callback".to_string(),
            "missing.txt".to_string(),
            ".".to_string(),
            "actual file.txt".to_string(),
        ];

        assert_eq!(
            resolve_cli_file(&args, cwd.path()),
            Some(
                dunce::canonicalize(file)
                    .unwrap()
                    .to_string_lossy()
                    .to_string()
            )
        );
    }

    #[test]
    fn cli_file_returns_none_when_no_regular_file_exists() {
        let cwd = tempfile::tempdir().unwrap();
        let args = vec![
            "naia-shell".to_string(),
            cwd.path().to_string_lossy().to_string(),
            "not-there.md".to_string(),
        ];

        assert_eq!(resolve_cli_file(&args, cwd.path()), None);
    }

    /// 계약이 요구하는 그대로 가짜 payload 트리를 짓는다.
    ///
    /// 예전에는 Windows 파일명을 손으로 적어 두어, 운영체제가 바뀌면 계약과
    /// 어긋났다. 계약에서 파생하면 두 운영체제에서 같은 테스트가 돈다.
    fn build_payload_from_contract(root: &std::path::Path) {
        let contract = read_voxcpm2_activation_contract().unwrap();
        let artifact = root.join("artifact");
        for path in &contract.artifact.required_files {
            write_test_file(&artifact.join(path));
        }
        for path in &contract.artifact.required_directories {
            std::fs::create_dir_all(artifact.join(path)).unwrap();
        }
        for compiled in &contract.artifact.compiled_modules {
            write_test_file(&artifact.join(&compiled.directory).join(format!(
                "{}.abi3.{}",
                compiled.module, compiled.extension
            )));
        }
        for path in &contract.payload.required_files {
            write_test_file(&root.join(path));
        }
        for path in &contract.payload.required_directories {
            std::fs::create_dir_all(root.join(path)).unwrap();
        }
    }

    #[test]
    fn voxcpm2_payload_validation_reports_every_activation_contract_failure() {
        let runtime = tempfile::tempdir().unwrap();
        let root = runtime.path();
        let artifact = root.join("artifact");
        build_payload_from_contract(root);

        assert!(
            voxcpm2_payload_validation_failures(root, None).is_empty(),
            "{:?}",
            voxcpm2_payload_validation_failures(root, None)
        );

        // 지우는 자리도 계약에서 가져온다 — 운영체제가 바뀌면 이름이 바뀐다.
        let contract = read_voxcpm2_activation_contract().unwrap();
        let compiled = &contract.artifact.compiled_modules[0];
        std::fs::remove_dir(artifact.join("voices")).unwrap();
        std::fs::remove_file(artifact.join("sbom.spdx.json")).unwrap();
        std::fs::remove_file(artifact.join(&compiled.directory).join(format!(
            "{}.abi3.{}",
            compiled.module, compiled.extension
        )))
        .unwrap();
        let failures = voxcpm2_payload_validation_failures(root, None);
        assert_eq!(failures.len(), 3, "{failures:?}");
        assert!(failures
            .iter()
            .any(|failure| failure == "missing artifact file: sbom.spdx.json"));
        assert!(failures
            .iter()
            .any(|failure| failure == "missing payload directory: artifact/voices"));
        assert!(
            failures.iter().any(|failure| failure.contains(&format!(
                "missing compiled module: {}/{}.*.{}",
                compiled.directory, compiled.module, compiled.extension
            ))),
            "{failures:?}"
        );
    }

    #[test]
    fn voxcpm2_payload_structure_materializes_runtime_owned_directories() {
        let runtime = tempfile::tempdir().unwrap();
        let root = runtime.path();
        assert!(!root.join("artifact/voices").exists());

        prepare_voxcpm2_payload_structure(root).unwrap();

        assert!(root.join("artifact/voices").is_dir());
    }

    #[test]
    fn voxcpm2_upgrade_rejects_default_only_payload_control_files() {
        let runtime = tempfile::tempdir().unwrap();
        let root = runtime.path();
        let artifact = root.join("artifact");
        build_payload_from_contract(root);

        // 준비 스크립트의 이름도 운영체제가 정한다 (#537).
        let prepare_script = voice_runtime::layout(voice_runtime::host_os().unwrap())
            .prepare_script;
        let installed_script = root.join(prepare_script);
        let installed_contract = root.join("voxcpm2-activation-contract.json");
        std::fs::write(&installed_script, "install default voice only").unwrap();
        std::fs::write(
            &installed_contract,
            r#"{"runtime":{"referenceVoices":[{"id":"default.wav"}]}}"#,
        )
        .unwrap();

        assert!(voxcpm2_payload_is_valid(root, None));
        assert!(!voxcpm2_installed_payload_is_reusable(
            root,
            None
        ));

        voice_cache::write_control_files(root, voxcpm2_cache_os()).unwrap();
        assert!(voxcpm2_installed_payload_is_reusable(
            root,
            None
        ));

        // FR-V017.38 (#518): identical control files must NOT be enough when the
        // bundled runtime pin says the artifact moved on. A runtime-only release
        // (same contract, new archive) has to force a restage.
        let payload_artifact_sha =
            sha256_file_hex(&artifact.join("artifact-manifest.json")).unwrap();
        assert!(voxcpm2_installed_payload_is_reusable(
            root,
            Some(&payload_artifact_sha)
        ));
        let moved_on_pin = "0000000000000000000000000000000000000000000000000000000000000000";
        assert!(!voxcpm2_installed_payload_is_reusable(
            root,
            Some(moved_on_pin)
        ));
    }

    #[test]
    fn powershell_paths_drop_windows_verbatim_prefixes() {
        assert_eq!(
            powershell_compatible_path(std::path::Path::new(r"\\?\C:\Program Files\Naia")),
            std::path::PathBuf::from(r"C:\Program Files\Naia")
        );
        assert_eq!(
            powershell_compatible_path(std::path::Path::new(r"\\?\UNC\server\share\Naia")),
            std::path::PathBuf::from(r"\\server\share\Naia")
        );
        assert_eq!(
            powershell_compatible_path(std::path::Path::new(r"C:\Users\Public\naia-omni")),
            std::path::PathBuf::from(r"C:\Users\Public\naia-omni")
        );
    }

    #[test]
    fn only_main_window_destruction_tears_down_owned_runtime() {
        assert!(should_teardown_for_window("main"));
        assert!(!should_teardown_for_window("browser"));
        assert!(!should_teardown_for_window("oauth"));
    }

    #[test]
    fn r12_manifest_build_timestamp_alone_does_not_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("slots-manifest.json");
        let original = r#"{"version":1,"slots":{"main":{"model":"A"}},"builtAt":"old"}"#;
        std::fs::write(&path, original).unwrap();
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1000);
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
        write_slots_manifest_atomic(&path, r#"{"builtAt":"new","slots":{"main":{"model":"A"}},"version":1}"#).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), old);
        write_slots_manifest_atomic(&path, r#"{"version":1,"slots":{"main":{"model":"B"}},"builtAt":"new"}"#).unwrap();
        assert!(std::fs::read_to_string(path).unwrap().contains("new"));
    }

    #[test]
    fn r12_equal_settings_preserve_bytes_and_mtime() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["config.json", "ui-config.json", "slots-manifest.json"] {
            let path = dir.path().join(name);
            let original = "{ \"b\": 2, \"a\": 1 }\n";
            std::fs::write(&path, original).unwrap();
            let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1000);
            std::fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
            write_naia_config_atomic(&path, r#"{"a":1,"b":2}"#).unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
            assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), old);
            write_naia_config_atomic(&path, r#"{"a":3}"#).unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"a":3}"#);
        }
    }

    #[test]
    fn naia_config_atomic_write_replaces_existing_utf8_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(&path, r#"{"agentName":"old"}"#).unwrap();
        let next = r#"{"agentName":"나이아","persona":"한국어 설정"}"#;

        write_naia_config_atomic(&path, next).unwrap();

        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), next);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(next).unwrap(),
            serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(path).unwrap())
                .unwrap()
        );
    }

    #[test]
    fn naia_config_atomic_write_rejects_invalid_input_without_clobbering() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let original = r#"{"provider":"nextain","model":"grok-4.3"}"#;
        std::fs::write(&path, original).unwrap();

        assert_eq!(
            write_naia_config_atomic(&path, "{broken").unwrap_err(),
            "naia_config_invalid_json"
        );
        assert_eq!(
            write_naia_config_atomic(&path, "null").unwrap_err(),
            "naia_config_invalid_json"
        );
        assert_eq!(std::fs::read_to_string(path).unwrap(), original);
    }

    #[test]
    fn config_reset_removes_only_regenerable_settings_files() {
        let adk = tempfile::tempdir().unwrap();
        let settings = adk.path().join("naia-settings");
        let voices = settings.join("ref-voices");
        std::fs::create_dir_all(&voices).unwrap();
        for name in ["config.json", "ui-config.json", "slots-manifest.json"] {
            std::fs::write(settings.join(name), "{}").unwrap();
        }
        std::fs::write(settings.join("knowledge.json"), "{}").unwrap();
        std::fs::write(voices.join("voice.wav"), b"voice").unwrap();

        reset_naia_config_files_at(adk.path()).unwrap();

        for name in ["config.json", "ui-config.json", "slots-manifest.json"] {
            assert!(!settings.join(name).exists(), "{name} should be reset");
        }
        assert!(settings.join("knowledge.json").exists());
        assert!(voices.join("voice.wav").exists());
    }

    #[test]
    fn compiled_knowledge_is_read_only_from_agent_owned_settings_boundary() {
        let adk = tempfile::tempdir().unwrap();
        assert_eq!(
            naia_knowledge_kb_path(adk.path().to_str().unwrap(), "default"),
            adk.path()
                .join("naia-settings")
                .join("knowledge")
                .join("default")
                .join("kb.json")
        );
        assert!(is_valid_knowledge_scope("default"));
        assert!(is_valid_knowledge_scope("고객1"));
        assert_eq!(
            naia_knowledge_kb_path(adk.path().to_str().unwrap(), "고객1"),
            naia_knowledge_kb_path(adk.path().to_str().unwrap(), "고객1")
        );
        for invalid in [
            "",
            ".hidden",
            "a..b",
            "../escape",
            "a/b",
            "a\\b",
            "C:drive",
            "scope?",
            "scope*",
            "scope.",
            "scope ",
        ] {
            assert!(
                !is_valid_knowledge_scope(invalid),
                "accepted invalid scope: {invalid}"
            );
        }
    }

    #[test]
    fn agent_reload_propagates_memory_failure_and_retention_state() {
        assert!(ensure_memory_reload_succeeded("", false).is_ok());
        let error = ensure_memory_reload_succeeded("invalid memory role", true).unwrap_err();
        assert!(error.contains("previous memory retained=true"));
        assert!(error.contains("invalid memory role"));
    }

    #[test]
    fn windows_runtime_child_processes_apply_the_hidden_console_policy() {
        fn function_source<'a>(source: &'a str, marker: &str) -> &'a str {
            let start = source
                .find(marker)
                .unwrap_or_else(|| panic!("missing {marker}"));
            let relative_body = source[start..]
                .find('{')
                .unwrap_or_else(|| panic!("missing body for {marker}"));
            let body_start = start + relative_body;
            let mut depth = 0_i32;
            for (offset, ch) in source[body_start..].char_indices() {
                match ch {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            return &source[start..body_start + offset + 1];
                        }
                    }
                    _ => {}
                }
            }
            panic!("unterminated body for {marker}");
        }

        let lib_source = include_str!("lib.rs");
        for marker in [
            "fn runtime_git_output(",
            "fn voxcpm2_python_runtime_is_ready(",
            "fn course_git_output(",
        ] {
            assert!(
                function_source(lib_source, marker).contains("platform::hide_console"),
                "{marker} must hide child consoles on Windows"
            );
        }
        assert!(
            function_source(include_str!("accelerator.rs"), "fn query_nvidia_smi(")
                .contains("crate::platform::hide_console"),
            "the shared NVIDIA helper must hide child consoles on Windows"
        );
        assert!(
            function_source(include_str!("app.rs"), "pub fn app_install(")
                .contains("crate::platform::hide_console"),
            "app_install must hide the git console on Windows"
        );
        assert!(
            function_source(include_str!("pty.rs"), "fn pty_execute_sync_blocking(")
                .contains("crate::platform::hide_console"),
            "pty_execute_sync must hide cmd.exe on Windows"
        );
    }

    #[test]
    fn jeonju_course_target_must_match_the_requested_workspace() {
        let control = tempfile::tempdir().unwrap();
        let saved = control.path().join("projects").join("course-site");
        let other = control.path().join("projects").join("other-site");
        std::fs::create_dir_all(control.path().join("naia-settings")).unwrap();
        std::fs::create_dir_all(&saved).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(
            control
                .path()
                .join("naia-settings")
                .join(JEONJU_COURSE_TARGET_FILE),
            serde_json::to_string(&jeonju_course_target_json(saved.to_str().unwrap())).unwrap(),
        )
        .unwrap();

        assert!(verify_jeonju_course_target_matches_workspace(
            control.path().to_str().unwrap(),
            saved.to_str().unwrap(),
        )
        .is_ok());
        assert_eq!(
            verify_jeonju_course_target_matches_workspace(
                control.path().to_str().unwrap(),
                other.to_str().unwrap(),
            )
            .unwrap_err(),
            "course_target_not_ready"
        );
    }

    fn unknown_length_response(body: Vec<u8>) -> (String, std::thread::JoinHandle<()>) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let address = server.server_addr().to_ip().unwrap();
        let handle = std::thread::spawn(move || {
            let request = server.recv().unwrap();
            let response = tiny_http::Response::new(
                tiny_http::StatusCode(200),
                Vec::new(),
                std::io::Cursor::new(body),
                None,
                None,
            );
            let _ = request.respond(response);
        });
        (format!("http://{address}"), handle)
    }

    #[tokio::test]
    async fn discord_bounded_body_rejects_unknown_length_oversize() {
        let (url, server) = unknown_length_response(vec![b'x'; 65]);
        let response = reqwest::Client::new().get(url).send().await.unwrap();

        let result = discord_read_bounded_body(response, 64).await;

        assert_eq!(result.unwrap_err(), "discord_response_too_large");
        server.join().unwrap();
    }

    #[tokio::test]
    async fn discord_bounded_body_accepts_unknown_length_at_limit() {
        let expected = vec![b'x'; 64];
        let (url, server) = unknown_length_response(expected.clone());
        let response = reqwest::Client::new().get(url).send().await.unwrap();

        let result = discord_read_bounded_body(response, 64).await.unwrap();

        assert_eq!(result, expected);
        server.join().unwrap();
    }

    #[test]
    fn agent_chunk_deserializes() {
        let json = r#"{"type":"text","requestId":"req-1","text":"Hello"}"#;
        let chunk: AgentChunk = serde_json::from_str(json).unwrap();
        assert_eq!(chunk.chunk_type, "text");
    }

    #[test]
    fn agent_chunk_usage_deserializes() {
        let json = r#"{"type":"usage","requestId":"req-1","inputTokens":100,"outputTokens":50,"cost":0.001,"model":"gemini-2.5-flash"}"#;
        let chunk: AgentChunk = serde_json::from_str(json).unwrap();
        assert_eq!(chunk.chunk_type, "usage");
    }

    #[test]
    fn window_state_serializes() {
        let state = WindowState {
            x: 100,
            y: 200,
            width: 380,
            height: 900,
        };
        let json = serde_json::to_string(&state).unwrap();
        let parsed: WindowState = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.x, 100);
        assert_eq!(parsed.width, 380);
    }

    #[test]
    fn adk_window_state_path_uses_workspace_settings_dir() {
        let adk = tempfile::tempdir().unwrap();

        assert_eq!(
            adk_window_state_path(adk.path().to_str().unwrap()),
            Some(
                adk.path()
                    .join("naia-settings")
                    .join("window-state.json")
            )
        );
        assert_eq!(adk_window_state_path("  "), None);
    }

    #[test]
    fn e2e_window_state_legacy_path_is_isolated_from_app_config() {
        let root = tempfile::tempdir().unwrap();
        let app_config = root.path().join("app-config");
        let runtime = root.path().join("e2e-runtime");

        assert_eq!(
            legacy_window_state_path_for(Some(&app_config), Some(&runtime), true),
            Some(runtime.join(WINDOW_STATE_FILE_NAME))
        );
        assert_eq!(
            legacy_window_state_path_for(Some(&app_config), None, true),
            None
        );
        assert_eq!(
            legacy_window_state_path_for(Some(&app_config), Some(&runtime), false),
            Some(app_config.join(WINDOW_STATE_FILE_NAME))
        );
    }

    #[test]
    fn window_state_migrates_legacy_file_after_adk_write() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy/window-state.json");
        let canonical = root
            .path()
            .join("workspace/naia-settings/window-state.json");
        let state = WindowState {
            x: -800,
            y: 40,
            width: 1366,
            height: 768,
        };

        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, serde_json::to_vec(&state).unwrap()).unwrap();

        assert_eq!(
            load_or_migrate_window_state(&canonical, Some(&legacy)),
            Some(state)
        );
        assert_eq!(read_window_state_file(&canonical), Some(state));
        assert!(!legacy.exists());
    }

    #[test]
    fn existing_adk_window_state_wins_over_legacy_file() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy/window-state.json");
        let canonical = root
            .path()
            .join("workspace/naia-settings/window-state.json");
        let adk_state = WindowState {
            x: 100,
            y: 200,
            width: 1366,
            height: 768,
        };
        let legacy_state = WindowState {
            x: 10,
            y: 20,
            width: 800,
            height: 600,
        };

        assert!(write_window_state_file(&canonical, &adk_state));
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, serde_json::to_vec(&legacy_state).unwrap()).unwrap();

        assert_eq!(
            load_or_migrate_window_state(&canonical, Some(&legacy)),
            Some(adk_state)
        );
        assert_eq!(read_window_state_file(&canonical), Some(adk_state));
        assert!(legacy.exists());
    }

    #[test]
    fn settings_reads_treat_only_missing_files_as_empty() {
        let root = tempfile::tempdir().unwrap();
        let missing = root.path().join("missing.json");
        assert_eq!(read_naia_settings_file(&missing).unwrap(), "");

        let directory = root.path().join("settings.json");
        std::fs::create_dir(&directory).unwrap();
        assert!(read_naia_settings_file(&directory).is_err());
    }

    #[test]
    fn window_state_clamps_oversized_window_to_bounds() {
        let state = WindowState {
            x: 120,
            y: 80,
            width: 2560,
            height: 1440,
        };
        let bounds = WindowBounds {
            x: 0,
            y: 0,
            width: 1366,
            height: 768,
        };

        let fitted = clamp_window_state_to_bounds(state, bounds);

        assert_eq!(
            fitted,
            WindowState {
                x: 0,
                y: 0,
                width: 1366,
                height: 768,
            }
        );
    }

    #[test]
    fn window_state_clamps_offscreen_position_to_work_area() {
        let state = WindowState {
            x: -300,
            y: 900,
            width: 1000,
            height: 900,
        };
        let bounds = WindowBounds {
            x: 0,
            y: 25,
            width: 1280,
            height: 695,
        };

        let fitted = clamp_window_state_to_bounds(state, bounds);

        assert_eq!(
            fitted,
            WindowState {
                x: 0,
                y: 25,
                width: 1000,
                height: 695,
            }
        );
    }

    #[test]
    fn centered_window_state_shrinks_default_size_to_bounds() {
        let fitted = centered_window_state(
            PhysicalSize::new(1366, 768),
            WindowBounds {
                x: 10,
                y: 20,
                width: 1280,
                height: 720,
            },
        );

        assert_eq!(
            fitted,
            WindowState {
                x: 10,
                y: 20,
                width: 1280,
                height: 720,
            }
        );
    }

    #[test]
    fn logical_window_size_scales_config_default_for_monitor() {
        assert_eq!(
            logical_window_size_to_physical(1366.0, 768.0, 1.0),
            PhysicalSize::new(1366, 768)
        );
        assert_eq!(
            logical_window_size_to_physical(1366.0, 768.0, 1.25),
            PhysicalSize::new(1708, 960)
        );
    }

    #[test]
    fn logical_window_size_rejects_invalid_dimensions_and_scale() {
        assert_eq!(
            logical_window_size_to_physical(0.0, f64::NAN, 0.0),
            PhysicalSize::new(1, 1)
        );
        assert_eq!(
            logical_window_size_to_physical(1366.0, 768.0, f64::NAN),
            PhysicalSize::new(1366, 768)
        );
    }

    #[test]
    fn centered_config_size_scales_and_fits_negative_monitor_origin() {
        let fitted = centered_window_state_from_config(
            1366.0,
            768.0,
            1.25,
            WindowBounds {
                x: -1920,
                y: -200,
                width: 1600,
                height: 1000,
            },
        );

        assert_eq!(
            fitted,
            WindowState {
                x: -1920,
                y: -180,
                width: 1600,
                height: 960,
            }
        );
    }

    #[test]
    fn cancel_request_formats_correctly() {
        let request_id = "req-123";
        let cancel = serde_json::json!({
            "type": "cancel_stream",
            "requestId": request_id
        });
        let s = cancel.to_string();
        assert!(s.contains("cancel_stream"));
        assert!(s.contains("req-123"));
    }

    #[test]
    fn find_node_binary_returns_result() {
        // Should find node on dev machine (CI may differ)
        let result = find_node_binary();
        // Either Ok (node found) or Err (not found) ??both are valid
        match result {
            Ok(path) => assert!(
                path.is_absolute(),
                "successful Node resolution must be observable as an absolute path: {}",
                path.display()
            ),
            Err(e) => assert!(e.contains("Node.js")),
        }
    }

    #[test]
    fn select_node_binary_prefers_environment_override() {
        let selected = select_node_binary(
            Some(std::ffi::OsString::from("C:\\custom\\node.exe")),
            || panic!("bundled lookup must not run after an explicit override"),
            || panic!("system lookup must not run after an explicit override"),
        );
        assert_eq!(selected, std::path::PathBuf::from("C:\\custom\\node.exe"));
    }

    #[test]
    fn select_node_binary_prefers_bundle_over_system() {
        let bundled = std::path::PathBuf::from("/installed/resources/node");
        let selected = select_node_binary(
            None,
            || Some(bundled.clone()),
            || panic!("system lookup must not run when bundled Node exists"),
        );
        assert_eq!(selected, bundled);
    }

    #[test]
    fn select_node_binary_preserves_system_fallback() {
        let system = std::path::PathBuf::from("/usr/local/bin/node");
        let selected = select_node_binary(None, || None, || Ok(system.clone()));
        assert_eq!(selected, system);
    }

    #[test]
    fn check_gateway_health_sync_returns_bool() {
        // Should return a bool without panicking, regardless of gateway state
        let _healthy = check_gateway_health_sync();
        // Result is environment-dependent: true if gateway running, false if not
    }

    #[test]
    fn infer_repos_adk_root_finds_workspace_from_nested_naia_adk() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = dir.path().join("alpha-adk");
        let user_adk = workspace.join("projects").join("naia-adk");
        let loader = workspace
            .join("projects")
            .join("naia-omni-windows-manager")
            .join("loader");
        std::fs::create_dir_all(&user_adk).unwrap();
        std::fs::create_dir_all(&loader).unwrap();

        let resolved = infer_repos_adk_root(user_adk.to_str().unwrap()).unwrap();

        assert_eq!(
            std::path::PathBuf::from(resolved),
            dunce::canonicalize(&workspace).unwrap()
        );
    }

    #[test]
    fn infer_repos_adk_root_accepts_workspace_root_directly() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = dir.path().join("alpha-adk");
        let loader = workspace
            .join("projects")
            .join("naia-omni-windows-manager")
            .join("loader");
        std::fs::create_dir_all(&loader).unwrap();

        let resolved = infer_repos_adk_root(workspace.to_str().unwrap()).unwrap();

        assert_eq!(
            std::path::PathBuf::from(resolved),
            dunce::canonicalize(&workspace).unwrap()
        );
    }

    #[test]
    fn infer_repos_adk_root_returns_none_without_workspace_checkout() {
        let dir = tempfile::tempdir().unwrap();
        let user_adk = dir.path().join("naia-adk");
        std::fs::create_dir_all(&user_adk).unwrap();

        assert_eq!(infer_repos_adk_root(user_adk.to_str().unwrap()), None);
    }

    /// 활성화 계약은 운영체제마다 다른 배치를 담되, 무관한 것은 한 벌만 둔다.
    #[test]
    fn 활성화_계약이_두_운영체제를_담는다() {
        let raw: serde_json::Value =
            serde_json::from_str(include_str!("../voxcpm2-activation-contract.json")).unwrap();
        let platforms = raw["platforms"].as_object().unwrap();
        assert!(platforms.contains_key("windows"));
        assert!(platforms.contains_key("linux"));

        // 컴파일된 모듈의 확장자는 운영체제를 따른다.
        assert_eq!(
            platforms["windows"]["artifact"]["compiledModules"][0]["extension"],
            "pyd"
        );
        assert_eq!(
            platforms["linux"]["artifact"]["compiledModules"][0]["extension"],
            "so"
        );
        // 파이썬 실행기의 자리도 마찬가지다.
        let linux_files = platforms["linux"]["artifact"]["requiredFiles"]
            .as_array()
            .unwrap();
        assert!(linux_files
            .iter()
            .any(|v| v == "python/bin/python3"));
    }

    #[test]
    fn 참조_음성은_한_벌만_있다() {
        let raw: serde_json::Value =
            serde_json::from_str(include_str!("../voxcpm2-activation-contract.json")).unwrap();
        // 사본을 만들면 한쪽만 고쳐지는 날이 온다.
        assert!(raw["runtime"]["referenceVoices"].as_array().unwrap().len() >= 1);
        for (_, platform) in raw["platforms"].as_object().unwrap() {
            assert!(
                platform.get("runtime").is_none(),
                "운영체제 몫에 공통 자료가 섞였다"
            );
        }
    }

    #[test]
    fn 계약이_이_기계의_배치를_돌려준다() {
        let contract = read_voxcpm2_activation_contract().unwrap();
        // 이 빌드가 도는 운영체제의 확장자여야 한다.
        let expected = if cfg!(windows) { "pyd" } else { "so" };
        assert_eq!(contract.compiled_module_extension, expected);
        assert_eq!(
            contract.artifact.compiled_modules[0].extension,
            expected,
            "계약 파일과 운영체제 축이 어긋난다"
        );
        // 공통 자료는 어느 운영체제에서 읽든 함께 온다.
        assert!(!contract.runtime.reference_voices.is_empty());
    }

    #[test]
    fn read_cascade_loader_profile_returns_current_id_after_manifest_validation() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("slots-manifest.json");
        std::fs::write(&manifest, r#"{"gpu":{"loaderProfile":" laptop_4060_8g "}}"#).unwrap();

        // 저장된 값이 무엇이든 답은 이 기계의 프로파일이다. 같은 설정 파일을
        // 다른 기계에 옮겨도 그 기계의 것으로 읽힌다.
        assert_eq!(
            read_cascade_loader_profile(&manifest, Some("linux_trt_6g")).as_deref(),
            Some("linux_trt_6g")
        );
    }

    #[test]
    fn read_cascade_loader_profile_reads_manifest_gpu_profile() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("slots-manifest.json");
        std::fs::write(&manifest, r#"{"gpu":{"loaderProfile":"laptop_4060_8g"}}"#).unwrap();

        let inventory = accelerator::list_accelerators();
        let gpu = voxcpm2_effective_gpu(&inventory, None);
        let current_profile = select_voxcpm2_profile(&inventory, gpu, None);
        let current_profile_id = current_profile.as_ref().map(|profile| profile.id());

        assert_eq!(
            read_cascade_loader_profile(&manifest, current_profile_id).as_deref(),
            current_profile_id
        );
    }

    #[test]
    fn cascade_member_credential_requires_a_gateway_key_from_the_native_store() {
        assert!(stored_naia_credential_is_valid(Some(serde_json::json!(
            "gw-member-session_123"
        ))));
        assert!(!stored_naia_credential_is_valid(Some(serde_json::json!(
            "e2e-member-flag-only"
        ))));
        assert!(!stored_naia_credential_is_valid(Some(serde_json::json!(
            ""
        ))));
        assert!(!stored_naia_credential_is_valid(None));
    }

    #[test]
    fn voice_installation_requires_only_voice_artifacts() {
        let status = classify_voxcpm2_installation_for_profile(
            VoxCpm2InstallationProbe {
                runtime_entrypoint: true,
                installer_available: true,
                python_runtime: true,
                trt_service_bundle: true,
                voxcpm2_model: true,
                reference_voice: true,
                facade_healthy: false,
            },
            Some("windows_trt_6g"),
        );
        assert!(status.can_start);
    }

    // Note: voxcpm2 reference voice / palette verification checks now live in
    // voice_cache::gather_file_facts (palette) and are covered by
    // voice_cache::tests::test_gather_file_facts.

    #[test]
    fn voxcpm2_port_in_use_message_is_consistent() {
        assert_eq!(
            VOXCPM2_PORT_IN_USE_MESSAGE,
            "Another local voice runtime already owns port 8910 — most likely the other Naia instance. Stop its local voice first."
        );
    }

    #[test]
    fn voxcpm2_installation_cannot_start_without_the_default_reference_voice() {
        let status = classify_voxcpm2_installation(VoxCpm2InstallationProbe {
            runtime_entrypoint: true,
            installer_available: true,
            python_runtime: true,
            trt_service_bundle: true,
            voxcpm2_model: true,
            reference_voice: false,
            facade_healthy: false,
        });

        assert_eq!(status.phase, "blocked");
        assert!(!status.can_start);
        let voice_step = status
            .steps
            .iter()
            .find(|step| step.id == "reference-voice")
            .unwrap();
        assert_eq!(
            voice_step.failure.as_ref().unwrap().code,
            "VOXCPM2_REFERENCE_VOICE_MISSING"
        );
    }

    #[test]
    fn read_cascade_loader_profile_rejects_invalid_profile() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("slots-manifest.json");
        std::fs::write(&manifest, r#"{"gpu":{"loaderProfile":"laptop;rm"}}"#).unwrap();

        assert_eq!(read_cascade_loader_profile(&manifest, Some("linux_trt_6g")), None);
    }

    #[test]
    fn voxcpm2_installation_exposes_retryable_install_when_payload_is_packaged() {
        let status = classify_voxcpm2_installation(VoxCpm2InstallationProbe {
            runtime_entrypoint: true,
            installer_available: true,
            python_runtime: true,
            trt_service_bundle: false,
            voxcpm2_model: false,
            reference_voice: false,
            facade_healthy: false,
        });

        assert_eq!(status.phase, "blocked");
        assert!(!status.can_start);
        assert!(!status.ready);
        assert!(status
            .steps
            .iter()
            .filter(|step| step.state == "blocked")
            .all(|step| step.action_available && step.retryable));
        assert_eq!(
            status
                .steps
                .iter()
                .find(|step| step.id == "trt-voice-service")
                .unwrap()
                .failure
                .as_ref()
                .unwrap()
                .code,
            "VOXCPM2_TRT_SERVICE_MISSING"
        );
        assert!(status
            .steps
            .iter()
            .all(|step| !step.label.to_ascii_lowercase().contains("cascade")));
    }

    #[test]
    fn voxcpm2_engine_revision_is_authority_for_preexisting_trt_installations() {
        let runtime = tempfile::tempdir().unwrap();
        let bundle = tempfile::tempdir().unwrap();
        let revision = "revision-1";
        std::fs::write(
            bundle.path().join("manifest.json"),
            format!(r#"{{"model":{{"revision":"{revision}"}}}}"#),
        )
        .unwrap();
        let engine_dir = runtime.path().join("checkpoints").join("voxcpm2_trt");
        std::fs::create_dir_all(&engine_dir).unwrap();
        std::fs::write(
            engine_dir.join("manifest.json"),
            format!(r#"{{"model_revision":"{revision}"}}"#),
        )
        .unwrap();

        assert!(voxcpm2_runtime_matches_bundle(
            runtime.path(),
            Some(bundle.path())
        ));
    }

    #[test]
    fn standalone_voxcpm2_runtime_requires_the_installed_artifact_digest() {
        let runtime = tempfile::tempdir().unwrap();
        let bundle = tempfile::tempdir().unwrap();
        let artifact = bundle.path().join("artifact");
        let revision = "revision-1";
        std::fs::create_dir_all(&artifact).unwrap();
        std::fs::write(
            artifact.join("runtime-manifest.json"),
            format!(r#"{{"model":{{"revision":"{revision}"}}}}"#),
        )
        .unwrap();
        std::fs::write(artifact.join("artifact-manifest.json"), "{}\n").unwrap();
        let artifact_sha256 = sha256_file_hex(&artifact.join("artifact-manifest.json")).unwrap();
        let engine_dir = runtime.path().join("checkpoints").join("voxcpm2_trt");
        std::fs::create_dir_all(&engine_dir).unwrap();
        std::fs::write(
            engine_dir.join("manifest.json"),
            format!(r#"{{"model_revision":"{revision}"}}"#),
        )
        .unwrap();
        std::fs::write(
            runtime.path().join("voxcpm2-runtime-ready.json"),
            format!(
                r#"{{"artifactManifestSha256":"{artifact_sha256}","model":{{"revision":"{revision}"}}}}"#
            ),
        )
        .unwrap();

        assert!(voxcpm2_runtime_matches_bundle(
            runtime.path(),
            Some(bundle.path())
        ));

        std::fs::write(
            runtime.path().join("voxcpm2-runtime-ready.json"),
            format!(r#"{{"artifactManifestSha256":"wrong","model":{{"revision":"{revision}"}}}}"#),
        )
        .unwrap();
        assert!(!voxcpm2_runtime_matches_bundle(
            runtime.path(),
            Some(bundle.path())
        ));
    }

    #[test]
    fn voxcpm2_installation_requires_a_live_facade_before_reporting_ready() {
        let prerequisites = VoxCpm2InstallationProbe {
            runtime_entrypoint: true,
            installer_available: true,
            python_runtime: true,
            trt_service_bundle: true,
            voxcpm2_model: true,
            reference_voice: true,
            facade_healthy: false,
        };
        let not_started = classify_voxcpm2_installation(prerequisites.clone());
        assert_eq!(not_started.phase, "ready-to-start");
        assert!(not_started.can_start);
        assert!(!not_started.ready);

        let running = classify_voxcpm2_installation(VoxCpm2InstallationProbe {
            facade_healthy: true,
            ..prerequisites
        });
        assert_eq!(running.phase, "ready");
        assert!(running.can_start);
        assert!(running.ready);
    }

    #[test]
    fn voxcpm2_cache_probe_accepts_the_huggingface_home_hub_layout() {
        let dir = tempfile::tempdir().unwrap();
        let missing_hub = dir.path().join("missing").join("hub");
        let installed_hub = dir.path().join(".cache").join("huggingface").join("hub");
        assert!(!voxcpm2_model_is_cached_in_hubs(&[
            missing_hub.clone(),
            installed_hub.clone(),
        ]));

        std::fs::create_dir_all(installed_hub.join("models--openbmb--VoxCPM2")).unwrap();
        assert!(voxcpm2_model_is_cached_in_hubs(&[
            missing_hub,
            installed_hub,
        ]));
    }

    #[test]
    fn voxcpm2_cache_probe_accepts_a_materialized_windows_model_directory() {
        let runtime = tempfile::tempdir().unwrap();
        let model = runtime.path().join("models").join("VoxCPM2");
        std::fs::create_dir_all(&model).unwrap();
        std::fs::write(model.join("config.json"), "{}").unwrap();
        assert!(!voxcpm2_model_is_cached(runtime.path()));

        std::fs::write(model.join("model.safetensors"), b"pinned-model").unwrap();
        std::fs::write(model.join("voxcpm2-model-receipt.json"), "{}").unwrap();
        assert!(voxcpm2_model_is_cached(runtime.path()));
    }

    #[test]
    fn naia_balance_endpoint_accepts_trusted_https_and_loopback_only() {
        assert_eq!(
            naia_balance_endpoint("https://api.nextain.io")
                .unwrap()
                .as_str(),
            "https://api.nextain.io/v1/profile/balance"
        );
        assert_eq!(
            naia_balance_endpoint("https://api-dev.naia.land")
                .unwrap()
                .as_str(),
            "https://api-dev.naia.land/v1/profile/balance"
        );
        assert_eq!(
            naia_balance_endpoint("https://api.naia.land")
                .unwrap()
                .as_str(),
            "https://api.naia.land/v1/profile/balance"
        );
        assert_eq!(
            naia_balance_endpoint("http://127.0.0.1:8080/base")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:8080/v1/profile/balance"
        );
        assert!(naia_balance_endpoint("http://api.nextain.io").is_err());
        assert!(naia_balance_endpoint("http://api.naia.land").is_err());
        assert!(naia_balance_endpoint("https://example.test").is_err());
        assert!(naia_balance_endpoint("https://www.naia.land").is_err());
        // Suffix-match must not be spoofable by a look-alike parent domain.
        assert!(naia_balance_endpoint("https://naia.land.evil.test").is_err());
        assert!(naia_balance_endpoint("https://api-dev.naia.land.evil.test").is_err());
    }

    #[test]
    fn cascade_facade_url_accepts_only_a_valid_public_readiness_port() {
        assert_eq!(
            cascade_facade_url_from_ready(r#"{"facade_port":8910}"#).as_deref(),
            Some("http://127.0.0.1:8910/health")
        );
        assert_eq!(cascade_facade_url_from_ready(r#"{"facade_port":0}"#), None);
        assert_eq!(
            cascade_facade_url_from_ready(r#"{"facade_port":65536}"#),
            None
        );
        assert_eq!(cascade_facade_url_from_ready(r#"{"services":[]}"#), None);
        assert_eq!(cascade_facade_url_from_ready("not-json"), None);
    }

    #[tokio::test]
    async fn cascade_facade_health_requires_the_public_facade_endpoint() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let responder = std::thread::spawn(move || {
            let request = server.recv().unwrap();
            assert_eq!(request.url(), "/health");
            let response = tiny_http::Response::from_string(r#"{"ok":true}"#)
                .with_status_code(tiny_http::StatusCode(200));
            request.respond(response).unwrap();
        });

        assert!(cascade_facade_is_healthy(&format!(r#"{{"facade_port":{port}}}"#)).await);
        responder.join().unwrap();

        let incomplete_server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let incomplete_port = incomplete_server.server_addr().to_ip().unwrap().port();
        let incomplete_responder = std::thread::spawn(move || {
            let request = incomplete_server.recv().unwrap();
            let response = tiny_http::Response::from_string(r#"{"tts":"ready"}"#)
                .with_status_code(tiny_http::StatusCode(200));
            request.respond(response).unwrap();
        });
        assert!(
            !cascade_facade_is_healthy(&format!(r#"{{"facade_port":{incomplete_port}}}"#)).await
        );
        incomplete_responder.join().unwrap();
        assert!(!cascade_facade_is_healthy(r#"{"facade_port":0}"#).await);
    }

    #[test]
    fn bgm_health_requires_current_launch_nonce() {
        let current = serde_json::json!({ "ok": true, "nonce": "current" });
        let stale = serde_json::json!({ "ok": true, "nonce": "stale" });
        let legacy = serde_json::json!({ "ok": true });
        assert!(bgm_health_matches(&current, "current"));
        assert!(!bgm_health_matches(&stale, "current"));
        assert!(!bgm_health_matches(&legacy, "current"));
    }

    #[test]
    fn bgm_startup_budget_covers_windows_cold_install_scanning() {
        assert_eq!(BGM_STARTUP_TIMEOUT, std::time::Duration::from_secs(30));
    }

    #[test]
    fn bgm_sidecar_cmdline_matches_only_sidecar_lineage() {
        assert!(bgm_sidecar_cmdline(
            r#""C:\Users\u\AppData\Local\Naia\node.exe" C:\Users\u\AppData\Local\Naia\bgm-sidecar\dist\bgm-server-bin.js"#
        ));
        assert!(bgm_sidecar_cmdline(
            "/usr/bin/node /home/u/naia-shell/packages/bgm-sidecar/dist/bgm-server-bin.js"
        ));
        assert!(!bgm_sidecar_cmdline("node some-other-server.js"));
        assert!(!bgm_sidecar_cmdline(""));
    }

    #[test]
    fn allocate_bgm_port_keeps_a_free_preferred_port() {
        let preferred = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        assert_eq!(allocate_bgm_port(preferred).unwrap(), preferred);
    }

    #[test]
    fn allocate_bgm_port_picks_another_port_when_preferred_is_occupied() {
        let holder = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let occupied = holder.local_addr().unwrap().port();
        let got = allocate_bgm_port(occupied).unwrap();
        assert_ne!(got, occupied);
        assert!(!bgm_port_accepts_connection(got));
    }

    #[test]
    fn bgm_port_reclaim_kills_only_proven_sidecar_holder() {
        use std::cell::Cell;
        let killed = Cell::new(0u32);

        // Free port: no kill.
        assert_eq!(
            reclaim_bgm_port_with(
                || None,
                |_| unreachable!(),
                |_| {
                    killed.set(killed.get() + 1);
                    true
                },
            ),
            BgmPortReclaim::Free
        );
        assert_eq!(killed.get(), 0);

        // Sidecar-lineage holder: killed exactly once.
        assert_eq!(
            reclaim_bgm_port_with(
                || Some(4242),
                |_| Some("node bgm-sidecar/dist/bgm-server-bin.js".to_string()),
                |pid| {
                    assert_eq!(pid, 4242);
                    killed.set(killed.get() + 1);
                    true
                }
            ),
            BgmPortReclaim::Reclaimed(4242)
        );
        assert_eq!(killed.get(), 1);

        // Foreign holder: never killed.
        assert_eq!(
            reclaim_bgm_port_with(
                || Some(77),
                |_| Some("python -m http.server 18791".to_string()),
                |_| {
                    killed.set(killed.get() + 100);
                    true
                }
            ),
            BgmPortReclaim::ForeignHolder(77)
        );
        assert_eq!(killed.get(), 1);

        // Holder without a readable command line: fail closed, never killed.
        assert_eq!(
            reclaim_bgm_port_with(
                || Some(88),
                |_| None,
                |_| {
                    killed.set(killed.get() + 100);
                    true
                },
            ),
            BgmPortReclaim::UnknownHolder(88)
        );
        assert_eq!(killed.get(), 1);

        // A sidecar lineage is still protected when the ownership proof says
        // it belongs to another live Shell (or cannot be proven reclaimable).
        assert_eq!(
            reclaim_bgm_port_with(
                || Some(99),
                |_| Some("node bgm-sidecar/dist/bgm-server-bin.js".to_string()),
                |_| false,
            ),
            BgmPortReclaim::ProtectedSidecar(99)
        );
    }

    /// FR-BGM.13 (#517) end-to-end on the real OS: a node process whose command
    /// line names bgm-server-bin.js is still protected when it has no durable
    /// ownership record.  Command-line lineage alone cannot prove that the
    /// listener belongs to this Shell; a non-sidecar name is protected too.
    #[cfg(windows)]
    #[test]
    fn bgm_port_reclaim_leaves_unrecorded_sidecar_listener() {
        let node = which_node_for_test();
        let Some(node) = node else {
            eprintln!("node not found on PATH — skipping real reclaim test");
            return;
        };

        let dir = std::env::temp_dir().join("naia-bgm-reclaim-test");
        std::fs::create_dir_all(&dir).unwrap();
        let listener_js = "require('http').createServer(()=>{}).listen(Number(process.argv[2]));setInterval(()=>{},1000);";

        // Case 1: sidecar lineage without an ownership record → protected.
        let sidecar_script = dir.join("bgm-server-bin.js");
        std::fs::write(&sidecar_script, listener_js).unwrap();
        let port = free_local_port();
        let mut child = Command::new(&node)
            .arg(&sidecar_script)
            .arg(port.to_string())
            .spawn()
            .expect("spawn fake sidecar");
        assert!(
            wait_for_port(port, true),
            "fake sidecar never started listening"
        );
        reclaim_bgm_port(port);
        assert!(
            bgm_port_accepts_connection(port),
            "reclaim killed an unrecorded sidecar port holder"
        );
        let _ = child.kill();
        let _ = child.wait();

        // Case 2: foreign script name → untouched.
        let foreign_script = dir.join("not-a-sidecar.js");
        std::fs::write(&foreign_script, listener_js).unwrap();
        let port = free_local_port();
        let mut child = Command::new(&node)
            .arg(&foreign_script)
            .arg(port.to_string())
            .spawn()
            .expect("spawn foreign listener");
        assert!(
            wait_for_port(port, true),
            "foreign listener never started listening"
        );
        reclaim_bgm_port(port);
        assert!(
            bgm_port_accepts_connection(port),
            "reclaim killed a foreign (non-sidecar) port holder"
        );
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    fn which_node_for_test() -> Option<String> {
        let output = Command::new("where").arg("node").output().ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .map(|line| line.trim().to_string())
    }

    #[cfg(windows)]
    fn free_local_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    #[cfg(windows)]
    fn wait_for_port(port: u16, expect_listening: bool) -> bool {
        for _ in 0..50 {
            if bgm_port_accepts_connection(port) == expect_listening {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        false
    }

    #[test]
    fn gateway_process_we_spawned_flag() {
        let spawn_success = || {
            #[cfg(windows)]
            let mut command = {
                let mut command = Command::new("cmd");
                command.args(["/C", "exit", "0"]);
                command
            };
            #[cfg(not(windows))]
            let mut command = Command::new("true");
            command.spawn().unwrap()
        };

        // Verify the struct has the expected fields
        let child = spawn_success();
        let process = GatewayProcess {
            child,
            node_host: None,
            we_spawned: false,
        };
        assert!(!process.we_spawned);
        assert!(process.node_host.is_none());

        let child2 = spawn_success();
        let nh = spawn_success();
        let process2 = GatewayProcess {
            child: child2,
            node_host: Some(nh),
            we_spawned: true,
        };
        assert!(process2.we_spawned);
        assert!(process2.node_host.is_some());
    }

    #[test]
    fn log_dir_creates_directory() {
        let dir = log_dir();
        assert!(dir.exists());
        // 기대값도 이름표에서 받는다 — 깔때기 밖에 `.naia` 라는 이름은 없다.
        assert!(dir.ends_with(data_home::direct_child_of(
            std::path::Path::new(""),
            DataHomeChild::Logs
        )));
    }

    // W1.review P0 (#341 ?듭뀡 B) ??path guard 媛 HTTP callback ?뺤떇??諛쏆븘????
    // ??guard ??host_str=="auth" 留??몄젙??HTTP `http://127.0.0.1:18792/auth/callback`
    // ??silently reject. ?섏젙 = `is_deep_link_auth || is_http_callback` ?뺤떇.
    #[test]
    fn path_guard_accepts_http_callback() {
        let url =
            url::Url::parse("http://127.0.0.1:18792/auth/callback?key=gw-abc&state=xyz").unwrap();
        let is_deep_link_auth = url.host_str() == Some("auth");
        let is_http_callback = url.path().starts_with("/auth");
        assert!(
            !is_deep_link_auth && is_http_callback,
            "HTTP callback URL must pass via is_http_callback branch"
        );
    }

    #[test]
    fn path_guard_accepts_deep_link() {
        let url = url::Url::parse("naia://auth?key=gw-abc&state=xyz").unwrap();
        let is_deep_link_auth = url.host_str() == Some("auth");
        assert!(
            is_deep_link_auth,
            "Deep link naia://auth must pass via is_deep_link_auth branch"
        );
    }

    #[test]
    fn path_guard_rejects_arbitrary_url() {
        let url = url::Url::parse("http://attacker.example.com/foo?evil=1").unwrap();
        let is_deep_link_auth = url.host_str() == Some("auth");
        let is_http_callback = url.path().starts_with("/auth");
        assert!(
            !is_deep_link_auth && !is_http_callback,
            "Arbitrary URLs must be rejected by both branches"
        );
    }

    #[test]
    fn path_guard_rejects_non_auth_path_on_localhost() {
        let url = url::Url::parse("http://127.0.0.1:18792/some/other/path").unwrap();
        let is_deep_link_auth = url.host_str() == Some("auth");
        let is_http_callback = url.path().starts_with("/auth");
        assert!(
            !is_deep_link_auth && !is_http_callback,
            "Localhost paths outside /auth must be rejected (defense-in-depth)"
        );
    }

    #[test]
    fn discord_token_validation_is_bounded_and_printable() {
        assert!(validate_discord_token(b"abc.DEF-123").is_ok());
        assert_eq!(
            validate_discord_token(b""),
            Err("token_invalid".to_string())
        );
        assert_eq!(
            validate_discord_token(b"contains space"),
            Err("token_invalid".to_string())
        );
        assert_eq!(
            validate_discord_token(&vec![b'x'; 513]),
            Err("token_invalid".to_string())
        );
    }

    #[test]
    fn e2e_discord_dotenv_parser_reads_only_the_bot_token_field() {
        let token = parse_e2e_discord_bot_token(
            b"DISCORD_APP_ID=123\nexport DISCORD_BOT_TOKEN=fixture.token-value\nDISCORD_GUILD_ID=456\n",
        )
        .unwrap()
        .unwrap();
        assert_eq!(token.as_slice(), b"fixture.token-value");
        assert_eq!(
            parse_e2e_discord_bot_token(b"DISCORD_APP_ID=123\n").unwrap(),
            None
        );
        assert_eq!(
            parse_e2e_discord_bot_token(b"DISCORD_BOT_TOKEN=\xff"),
            Err("e2e_discord_token_file_invalid".to_string())
        );
    }

    #[test]
    fn agent_secret_lookup_classifies_absence_without_hiding_backend_errors() {
        assert_eq!(classify_agent_secret_file_presence(Ok(false)), Ok(false));
        assert_eq!(classify_agent_secret_file_presence(Ok(true)), Ok(true));
        assert_eq!(
            classify_agent_secret_file_presence(Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "metadata denied",
            ))),
            Err("keychain_unavailable".to_string())
        );
        assert_eq!(
            classify_agent_secret_lookup(
                AgentSecretLookupPlatform::MacOs,
                false,
                Some(44),
                b"item not found",
            ),
            Err("token_not_found".to_string())
        );
        assert_eq!(
            classify_agent_secret_lookup(
                AgentSecretLookupPlatform::MacOs,
                false,
                Some(36),
                b"interaction not allowed",
            ),
            Err("keychain_unavailable".to_string())
        );
        assert_eq!(
            classify_agent_secret_lookup(AgentSecretLookupPlatform::Linux, false, Some(1), b"",),
            Err("token_not_found".to_string())
        );
        assert_eq!(
            classify_agent_secret_lookup(AgentSecretLookupPlatform::Linux, false, None, b"",),
            Err("keychain_unavailable".to_string())
        );
        assert_eq!(
            classify_agent_secret_lookup(AgentSecretLookupPlatform::Linux, false, Some(2), b"",),
            Err("keychain_unavailable".to_string())
        );
        assert_eq!(
            classify_agent_secret_lookup(
                AgentSecretLookupPlatform::Linux,
                false,
                Some(1),
                b"secret service unavailable",
            ),
            Err("keychain_unavailable".to_string())
        );
        assert_eq!(
            classify_agent_secret_lookup(AgentSecretLookupPlatform::Linux, true, Some(0), b"",),
            Ok(())
        );
    }

    struct DeferredDiscordChild {
        terminate_calls: usize,
        exit_checks: usize,
        exit_after_checks: Option<usize>,
    }

    impl DiscordChildLifecycle for DeferredDiscordChild {
        fn request_termination(&mut self) -> std::io::Result<()> {
            self.terminate_calls += 1;
            Ok(())
        }

        fn has_exited(&mut self) -> std::io::Result<bool> {
            self.exit_checks += 1;
            Ok(self
                .exit_after_checks
                .is_some_and(|required| self.exit_checks >= required))
        }
    }

    #[test]
    fn agent_restart_requests_graceful_shutdown_before_cleanup() {
        let clock = std::cell::Cell::new(std::time::Duration::ZERO);
        let graceful_calls = std::cell::Cell::new(0);
        let mut child = DeferredDiscordChild {
            terminate_calls: 0,
            exit_checks: 0,
            exit_after_checks: Some(4),
        };

        let result = graceful_then_force_reap_with(
            &mut child,
            || {
                graceful_calls.set(graceful_calls.get() + 1);
                Ok(())
            },
            std::time::Duration::from_millis(100),
            std::time::Duration::from_millis(100),
            || clock.get(),
            |duration| clock.set(clock.get() + duration),
        );

        assert_eq!(result, Ok(()));
        assert_eq!(graceful_calls.get(), 1);
        assert_eq!(child.terminate_calls, 0);
        assert_eq!(child.exit_checks, 4);
    }

    #[test]
    fn agent_restart_forces_and_reaps_when_graceful_rpc_is_unavailable() {
        let clock = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut child = DeferredDiscordChild {
            terminate_calls: 0,
            exit_checks: 0,
            exit_after_checks: Some(3),
        };

        let result = graceful_then_force_reap_with(
            &mut child,
            || Err("rpc unavailable".to_string()),
            std::time::Duration::from_millis(100),
            std::time::Duration::from_millis(100),
            || clock.get(),
            |duration| clock.set(clock.get() + duration),
        );

        assert_eq!(result, Ok(()));
        assert_eq!(child.terminate_calls, 1);
        assert_eq!(child.exit_checks, 3);
    }

    #[test]
    fn agent_restart_escalates_once_when_graceful_shutdown_hangs() {
        let clock = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut child = DeferredDiscordChild {
            terminate_calls: 0,
            exit_checks: 0,
            exit_after_checks: Some(8),
        };

        let result = graceful_then_force_reap_with(
            &mut child,
            || Ok(()),
            std::time::Duration::from_millis(25),
            std::time::Duration::from_millis(100),
            || clock.get(),
            |duration| clock.set(clock.get() + duration),
        );

        assert_eq!(result, Ok(()));
        assert_eq!(child.terminate_calls, 1);
        assert_eq!(child.exit_checks, 8);
    }

    #[test]
    fn agent_restart_treats_lost_ack_as_uncertain_acceptance() {
        assert_eq!(
            classify_agent_shutdown_ack(Err(std::sync::mpsc::RecvTimeoutError::Timeout)),
            Ok(())
        );
        assert_eq!(
            classify_agent_shutdown_ack(Err(std::sync::mpsc::RecvTimeoutError::Disconnected)),
            Err("agent_graceful_shutdown_dispatch_failed".to_string())
        );
        assert_eq!(
            classify_agent_shutdown_ack(Ok(AgentShutdownOutcome::Ambiguous)),
            Ok(())
        );
        assert_eq!(
            classify_agent_shutdown_ack(Ok(AgentShutdownOutcome::Rejected)),
            Err("agent_graceful_shutdown_rejected".to_string())
        );
        assert_eq!(
            classify_agent_shutdown_rpc_result(Err(Some(tonic::Code::Unavailable))),
            AgentShutdownOutcome::Ambiguous
        );
        assert_eq!(
            classify_agent_shutdown_rpc_result(Err(Some(tonic::Code::Cancelled))),
            AgentShutdownOutcome::Ambiguous
        );
        assert_eq!(
            classify_agent_shutdown_rpc_result(Err(Some(tonic::Code::Unauthenticated))),
            AgentShutdownOutcome::Rejected
        );
    }

    #[test]
    fn discord_restart_waits_until_deferred_child_is_reaped() {
        let clock = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut child = DeferredDiscordChild {
            terminate_calls: 0,
            exit_checks: 0,
            exit_after_checks: Some(4),
        };

        let result = terminate_and_reap_discord_child_with(
            &mut child,
            std::time::Duration::from_millis(100),
            || clock.get(),
            |duration| clock.set(clock.get() + duration),
        );

        assert_eq!(result, Ok(()));
        assert_eq!(child.terminate_calls, 1);
        assert_eq!(child.exit_checks, 4);
        assert!(
            clock.get() >= std::time::Duration::from_millis(20),
            "restart must not continue before the deferred child reports exit"
        );
    }

    #[test]
    fn discord_restart_reaps_already_exited_child_without_terminating_again() {
        let clock = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut child = DeferredDiscordChild {
            terminate_calls: 0,
            exit_checks: 0,
            exit_after_checks: Some(1),
        };

        let result = terminate_and_reap_discord_child_with(
            &mut child,
            std::time::Duration::from_millis(100),
            || clock.get(),
            |duration| clock.set(clock.get() + duration),
        );

        assert_eq!(result, Ok(()));
        assert_eq!(child.terminate_calls, 0);
        assert_eq!(child.exit_checks, 1);
        assert_eq!(clock.get(), std::time::Duration::ZERO);
    }

    #[test]
    fn discord_restart_fails_closed_when_child_cannot_be_reaped() {
        let clock = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut child = DeferredDiscordChild {
            terminate_calls: 0,
            exit_checks: 0,
            exit_after_checks: None,
        };

        let result = terminate_and_reap_discord_child_with(
            &mut child,
            std::time::Duration::from_millis(25),
            || clock.get(),
            |duration| clock.set(clock.get() + duration),
        );

        assert_eq!(result, Err("discord_agent_reap_timeout".to_string()));
        assert_eq!(child.terminate_calls, 1);
        assert!(child.exit_checks >= 3);
    }

    #[test]
    fn discord_restart_revokes_authority_and_stale_status_before_spawn() {
        let dir = tempfile::tempdir().unwrap();
        let authority = dir.path().join("authority.json");
        let status = dir.path().join("status.json");
        std::fs::write(&authority, r#"{"version":1,"generation":"42"}"#).unwrap();
        std::fs::write(
            &status,
            r#"{"version":1,"generation":"42","state":"ready"}"#,
        )
        .unwrap();

        revoke_discord_runtime_files(dir.path()).unwrap();

        let revoked: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&authority).unwrap()).unwrap();
        assert_eq!(revoked["version"], 1);
        assert_eq!(revoked["generation"], "revoked");
        assert!(!status.exists(), "stale ready status must be removed");
    }

    fn test_discord_binding(
        id: &str,
        channel: &str,
        users: &[&str],
        participation: &str,
    ) -> DiscordBindingInput {
        DiscordBindingInput {
            binding_id: id.to_string(),
            guild_id: "100".to_string(),
            guild_name: Some("Guild".to_string()),
            channel_id: channel.to_string(),
            channel_name: Some("channel".to_string()),
            allowed_user_ids: users.iter().map(|value| (*value).to_string()).collect(),
            processing_profile_ref: "default".to_string(),
            participation: participation.to_string(),
        }
    }

    fn test_discord_manifest(bindings: Vec<DiscordBindingInput>) -> DiscordBindingManifest {
        DiscordBindingManifest {
            version: 1,
            generation: 42,
            bindings,
            processing_profiles: std::collections::BTreeMap::from([(
                "default".to_string(),
                "local_only".to_string(),
            )]),
        }
    }

    fn test_discord_profiles() -> std::collections::BTreeMap<String, String> {
        std::collections::BTreeMap::from([("default".to_string(), "local_only".to_string())])
    }

    #[test]
    fn discord_binding_partial_removal_revokes_before_shutdown() {
        let previous = test_discord_manifest(vec![
            test_discord_binding("one", "200", &["300"], "mentions"),
            test_discord_binding("two", "201", &["301"], "mentions"),
        ]);
        let next = vec![test_discord_binding("two", "201", &["301"], "mentions")];
        assert_eq!(
            discord_binding_update_revoke_mode(Some(&previous), &next, &test_discord_profiles()),
            DiscordAuthorityRevokeMode::BeforeShutdown,
        );
    }

    #[test]
    fn discord_binding_user_removal_revokes_before_shutdown() {
        let previous = test_discord_manifest(vec![test_discord_binding(
            "one",
            "200",
            &["300", "301"],
            "mentions",
        )]);
        let next = vec![test_discord_binding("one", "200", &["301"], "mentions")];
        assert_eq!(
            discord_binding_update_revoke_mode(Some(&previous), &next, &test_discord_profiles()),
            DiscordAuthorityRevokeMode::BeforeShutdown,
        );
    }

    #[test]
    fn discord_binding_pause_revokes_before_shutdown() {
        let previous = test_discord_manifest(vec![test_discord_binding(
            "one",
            "200",
            &["300"],
            "mentions",
        )]);
        let next = vec![test_discord_binding("one", "200", &["300"], "paused")];
        assert_eq!(
            discord_binding_update_revoke_mode(Some(&previous), &next, &test_discord_profiles()),
            DiscordAuthorityRevokeMode::BeforeShutdown,
        );
    }

    #[test]
    fn discord_binding_additive_update_drains_before_revoke() {
        let previous = test_discord_manifest(vec![test_discord_binding(
            "one",
            "200",
            &["300"],
            "mentions",
        )]);
        let next = vec![
            test_discord_binding("one", "200", &["300", "301"], "all"),
            test_discord_binding("two", "201", &["302"], "mentions"),
        ];
        assert_eq!(
            discord_binding_update_revoke_mode(Some(&previous), &next, &test_discord_profiles()),
            DiscordAuthorityRevokeMode::AfterDrain,
        );
    }

    #[test]
    fn discord_binding_profile_change_revokes_before_shutdown() {
        let mut previous = test_discord_manifest(vec![test_discord_binding(
            "one",
            "200",
            &["300"],
            "mentions",
        )]);
        previous
            .processing_profiles
            .insert("default".to_string(), "legacy_profile".to_string());
        let next = vec![test_discord_binding("one", "200", &["300"], "mentions")];
        assert_eq!(
            discord_binding_update_revoke_mode(Some(&previous), &next, &test_discord_profiles()),
            DiscordAuthorityRevokeMode::BeforeShutdown,
        );
    }

    #[test]
    fn discord_binding_invalid_empty_user_scopes_revoke_conservatively() {
        let previous_empty =
            test_discord_manifest(vec![test_discord_binding("one", "200", &[], "mentions")]);
        let next_nonempty = vec![test_discord_binding("one", "200", &["300"], "mentions")];
        assert_eq!(
            discord_binding_update_revoke_mode(
                Some(&previous_empty),
                &next_nonempty,
                &test_discord_profiles(),
            ),
            DiscordAuthorityRevokeMode::BeforeShutdown,
        );

        let previous_nonempty = test_discord_manifest(vec![test_discord_binding(
            "one",
            "200",
            &["300"],
            "mentions",
        )]);
        let next_empty = vec![test_discord_binding("one", "200", &[], "mentions")];
        assert_eq!(
            discord_binding_update_revoke_mode(
                Some(&previous_nonempty),
                &next_empty,
                &test_discord_profiles(),
            ),
            DiscordAuthorityRevokeMode::BeforeShutdown,
        );
    }

    #[test]
    fn discord_binding_tightening_revokes_before_manifest_write_and_restart() {
        let events = std::cell::RefCell::new(Vec::new());
        let result = activate_discord_binding_update(
            DiscordAuthorityRevokeMode::BeforeShutdown,
            || {
                events.borrow_mut().push("revoke");
                Ok(())
            },
            || {
                events.borrow_mut().push("write");
                Ok(())
            },
            |mode| {
                assert_eq!(mode, DiscordAuthorityRevokeMode::BeforeShutdown);
                events.borrow_mut().push("restart");
                Ok(())
            },
        );
        assert_eq!(result, Ok(()));
        assert_eq!(*events.borrow(), ["revoke", "write", "restart"]);
    }

    #[test]
    fn discord_binding_write_failure_stays_revoked_until_rollback_recovery() {
        let events = std::cell::RefCell::new(Vec::new());
        let activation = activate_discord_binding_update(
            DiscordAuthorityRevokeMode::BeforeShutdown,
            || {
                events.borrow_mut().push("revoke");
                Ok(())
            },
            || {
                events.borrow_mut().push("write");
                Err("write failed".to_string())
            },
            |_| panic!("restart must not run after a failed manifest write"),
        );
        assert_eq!(activation, Err("write failed".to_string()));

        let rollback = rollback_discord_binding_file(
            DiscordFilePreimage::Present(b"before".to_vec()),
            |_| {
                events.borrow_mut().push("restore");
                Ok(())
            },
            || panic!("present preimage must not remove"),
            || {
                events.borrow_mut().push("recover");
                Ok(())
            },
        );
        assert!(rollback.is_ok());
        assert_eq!(*events.borrow(), ["revoke", "write", "restore", "recover"]);
    }

    #[test]
    fn discord_runtime_requires_matching_ready_status_and_authority() {
        let ready = DiscordRuntimeStatusFile {
            generation: "42".to_string(),
            state: "ready".to_string(),
            code: None,
        };
        let starting = DiscordRuntimeStatusFile {
            generation: "42".to_string(),
            state: "starting".to_string(),
            code: None,
        };
        let authority = DiscordRuntimeAuthorityFile {
            generation: "42".to_string(),
        };
        let stale_authority = DiscordRuntimeAuthorityFile {
            generation: "41".to_string(),
        };
        assert!(discord_runtime_matches_generation(
            "42",
            Some(&ready),
            Some(&authority),
        ));
        assert!(!discord_runtime_matches_generation(
            "42",
            Some(&starting),
            Some(&authority),
        ));
        assert!(discord_runtime_is_authoritative(
            true,
            Some("42"),
            Some(&ready),
            Some(&authority),
        ));
        assert!(
            !discord_runtime_is_authoritative(false, Some("42"), Some(&ready), Some(&authority),),
            "a matching stale tuple cannot be authoritative without a token"
        );
        assert!(!discord_runtime_matches_generation(
            "42",
            Some(&ready),
            Some(&stale_authority),
        ));
        assert!(!discord_runtime_matches_generation(
            "42",
            None,
            Some(&authority),
        ));
        let stale = DiscordRuntimeStatusFile {
            generation: "41".to_string(),
            state: "failed".to_string(),
            code: Some("stale_failure".to_string()),
        };
        assert!(
            discord_runtime_status_for_generation(Some("42"), Some(&stale)).is_none(),
            "a stale runtime generation must not surface its state or diagnostic code"
        );
        assert_eq!(
            discord_runtime_status_for_generation(Some("42"), Some(&ready))
                .map(|status| status.state.as_str()),
            Some("ready")
        );
    }

    #[test]
    fn discord_expected_generation_fails_when_token_cannot_be_read() {
        assert_eq!(
            discord_runtime_token_prerequisite(Some(42), false),
            Err("discord_token_unavailable".to_string())
        );
        assert_eq!(
            discord_runtime_token_prerequisite(Some(42), true),
            Ok(Some(42))
        );
        assert_eq!(discord_runtime_token_prerequisite(None, false), Ok(None));
    }

    #[test]
    fn discord_generation_is_strictly_monotonic_even_with_same_clock_tick() {
        let first = next_discord_generation(None).unwrap();
        let second = next_discord_generation(Some(first)).unwrap();
        assert!(second > first);

        let future = first.saturating_add(10_000);
        let after_future = next_discord_generation(Some(future)).unwrap();
        assert_eq!(after_future, future + 1);
        assert_eq!(
            next_discord_generation(Some(DISCORD_MAX_SAFE_GENERATION)),
            Err("discord_bindings_generation_invalid".to_string())
        );
    }

    #[test]
    fn discord_binding_snapshot_serializes_generation_with_its_bindings() {
        let snapshot = discord_binding_snapshot_from_manifest(Some(DiscordBindingManifest {
            version: 1,
            generation: 42,
            bindings: vec![DiscordBindingInput {
                binding_id: "binding_1".to_string(),
                guild_id: "100".to_string(),
                guild_name: Some("Guild".to_string()),
                channel_id: "200".to_string(),
                channel_name: Some("general".to_string()),
                allowed_user_ids: vec!["300".to_string()],
                processing_profile_ref: "default".to_string(),
                participation: "mentions".to_string(),
            }],
            processing_profiles: std::collections::BTreeMap::from([(
                "default".to_string(),
                "local_only".to_string(),
            )]),
        }));
        let value = serde_json::to_value(snapshot).unwrap();
        assert_eq!(value["generation"], 42);
        assert_eq!(value["bindings"][0]["bindingId"], "binding_1");

        let empty = serde_json::to_value(discord_binding_snapshot_from_manifest(None)).unwrap();
        assert!(empty["generation"].is_null());
        assert_eq!(empty["bindings"], serde_json::json!([]));
    }

    #[test]
    fn discord_binding_generation_distinguishes_present_empty_from_absent() {
        assert!(discord_binding_generation_matches(Some(42), Some(42)));
        assert!(!discord_binding_generation_matches(Some(42), None));
        assert!(discord_binding_generation_matches(None, None));
        assert!(!discord_binding_generation_matches(None, Some(42)));
    }

    #[tokio::test]
    async fn discord_binding_generation_conflict_runs_no_save_side_effects() {
        async fn assert_conflict_is_side_effect_free(
            path: &std::path::Path,
            current_generation: Option<u64>,
            expected_generation: Option<u64>,
        ) {
            let discovery_calls = std::cell::Cell::new(0);
            let write_calls = std::cell::Cell::new(0);
            let restart_calls = std::cell::Cell::new(0);
            let before = std::fs::read(path).ok();

            let result = discord_binding_save_if_generation_matches(
                current_generation,
                expected_generation,
                || async {
                    discovery_calls.set(discovery_calls.get() + 1);
                    write_calls.set(write_calls.get() + 1);
                    std::fs::write(path, b"mutated").unwrap();
                    restart_calls.set(restart_calls.get() + 1);
                    Ok(())
                },
            )
            .await;

            assert_eq!(
                result,
                Err("discord_bindings_generation_conflict".to_string())
            );
            assert_eq!(discovery_calls.get(), 0);
            assert_eq!(write_calls.get(), 0);
            assert_eq!(restart_calls.get(), 0);
            assert_eq!(std::fs::read(path).ok(), before);
        }

        let present = tempfile::tempdir().unwrap();
        let present_path = present.path().join("discord-bindings.json");
        std::fs::write(
            &present_path,
            r#"{"version":1,"generation":42,"bindings":[],"processingProfiles":{"default":"local_only"}}"#,
        )
        .unwrap();
        assert_conflict_is_side_effect_free(&present_path, Some(42), Some(41)).await;

        let absent = tempfile::tempdir().unwrap();
        let absent_path = absent.path().join("discord-bindings.json");
        assert_conflict_is_side_effect_free(&absent_path, None, Some(42)).await;
        assert!(!absent_path.exists());
    }

    #[test]
    fn discord_binding_preimage_distinguishes_absence_from_read_failure() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing.json");
        assert_eq!(
            read_discord_file_preimage(&missing),
            Ok(DiscordFilePreimage::Absent)
        );

        let present = dir.path().join("present.json");
        std::fs::write(&present, b"before").unwrap();
        assert_eq!(
            read_discord_file_preimage(&present),
            Ok(DiscordFilePreimage::Present(b"before".to_vec()))
        );

        assert_eq!(
            read_discord_file_preimage(dir.path()),
            Err("discord_bindings_snapshot_failed".to_string())
        );
    }

    #[test]
    fn discord_binding_rollback_reports_restore_and_recovery_failures() {
        let restore_calls = std::cell::Cell::new(0);
        let recovery_calls = std::cell::Cell::new(0);
        let restore_failed = rollback_discord_binding_file(
            DiscordFilePreimage::Present(b"before".to_vec()),
            |_| {
                restore_calls.set(restore_calls.get() + 1);
                Err("restore failed".to_string())
            },
            || panic!("present preimage must not remove"),
            || {
                recovery_calls.set(recovery_calls.get() + 1);
                Ok(())
            },
        );
        assert!(matches!(
            restore_failed,
            Err(DiscordRollbackFailure::Restore)
        ));
        assert_eq!(restore_calls.get(), 1);
        assert_eq!(recovery_calls.get(), 0);

        let removed = std::cell::Cell::new(0);
        let recovery_failed = rollback_discord_binding_file(
            DiscordFilePreimage::Absent,
            |_| panic!("absent preimage must not write"),
            || {
                removed.set(removed.get() + 1);
                Ok(())
            },
            || Err("restart failed".to_string()),
        );
        assert!(matches!(
            recovery_failed,
            Err(DiscordRollbackFailure::Recovery)
        ));
        assert_eq!(removed.get(), 1);
    }

    #[tokio::test]
    async fn discord_credential_rollback_covers_present_absent_and_recovery_failure() {
        let restore_calls = std::cell::Cell::new(0);
        let recovery_calls = std::cell::Cell::new(0);
        let restore_failed = rollback_discord_credential(
            Some(zeroize::Zeroizing::new("previous".to_string())),
            |_| {
                restore_calls.set(restore_calls.get() + 1);
                async { Err("keyring restore failed".to_string()) }
            },
            || async { panic!("present credential must not remove") },
            || {
                recovery_calls.set(recovery_calls.get() + 1);
                Ok(())
            },
        )
        .await;
        assert!(matches!(
            restore_failed,
            Err(DiscordRollbackFailure::Restore)
        ));
        assert_eq!(restore_calls.get(), 1);
        assert_eq!(recovery_calls.get(), 0);

        let remove_calls = std::cell::Cell::new(0);
        let absent_failed = rollback_discord_credential(
            None,
            |_| async { panic!("absent credential must not restore") },
            || {
                remove_calls.set(remove_calls.get() + 1);
                async { Err("keyring remove failed".to_string()) }
            },
            || Ok(()),
        )
        .await;
        assert!(matches!(
            absent_failed,
            Err(DiscordRollbackFailure::Restore)
        ));
        assert_eq!(remove_calls.get(), 1);

        let restored_value = std::cell::RefCell::new(String::new());
        let recovery_failed = rollback_discord_credential(
            Some(zeroize::Zeroizing::new("previous".to_string())),
            |value| {
                *restored_value.borrow_mut() = value;
                async { Ok(()) }
            },
            || async { Ok(()) },
            || Err("recovery restart failed".to_string()),
        )
        .await;
        assert!(matches!(
            recovery_failed,
            Err(DiscordRollbackFailure::Recovery)
        ));
        assert_eq!(restored_value.borrow().as_str(), "previous");
    }

    #[test]
    fn discord_rollback_errors_are_stable_and_expose_quarantine_uncertainty() {
        assert_eq!(
            discord_binding_rollback_error(DiscordRollbackFailure::Restore, Ok(())),
            "discord_bindings_restart_failed_rollback_failed"
        );
        assert_eq!(
            discord_binding_rollback_error(DiscordRollbackFailure::Recovery, Ok(())),
            "discord_bindings_restart_failed_recovery_failed"
        );
        assert_eq!(
            discord_binding_rollback_error(
                DiscordRollbackFailure::Restore,
                Err("revoke failed".to_string())
            ),
            "discord_bindings_restart_failed_rollback_uncertain"
        );
        assert_eq!(
            discord_credential_rollback_error(DiscordRollbackFailure::Restore, Ok(())),
            "discord_credential_restart_failed_rollback_failed"
        );
        assert_eq!(
            discord_credential_rollback_error(DiscordRollbackFailure::Recovery, Ok(())),
            "discord_credential_restart_failed_recovery_failed"
        );
        assert_eq!(
            discord_credential_rollback_error(
                DiscordRollbackFailure::Recovery,
                Err("reap failed".to_string())
            ),
            "discord_credential_restart_failed_rollback_uncertain"
        );
    }

    #[test]
    fn discord_clear_activation_failure_always_quarantines_and_classifies_uncertainty() {
        let successful_quarantine_calls = std::cell::Cell::new(0);
        assert_eq!(
            finish_discord_clear_activation(
                Err("initial authority revoke failed".to_string()),
                || {
                    successful_quarantine_calls.set(successful_quarantine_calls.get() + 1);
                    Ok(())
                },
            ),
            Err("discord_bindings_clear_failed".to_string())
        );
        assert_eq!(successful_quarantine_calls.get(), 1);

        let uncertain_quarantine_calls = std::cell::Cell::new(0);
        assert_eq!(
            finish_discord_clear_activation(Err("restart failed".to_string()), || {
                uncertain_quarantine_calls.set(uncertain_quarantine_calls.get() + 1);
                Err("reap failed".to_string())
            },),
            Err("discord_bindings_clear_quarantine_uncertain".to_string())
        );
        assert_eq!(uncertain_quarantine_calls.get(), 1);

        let success_quarantine_calls = std::cell::Cell::new(0);
        assert_eq!(
            finish_discord_clear_activation(Ok(()), || {
                success_quarantine_calls.set(success_quarantine_calls.get() + 1);
                Ok(())
            }),
            Ok(())
        );
        assert_eq!(success_quarantine_calls.get(), 0);
    }

    #[test]
    fn discord_quarantine_marker_blocks_later_spawn_until_explicit_repair() {
        let dir = tempfile::tempdir().unwrap();
        let quarantined = std::sync::atomic::AtomicBool::new(false);
        assert!(discord_runtime_activation_allowed(
            &quarantined,
            dir.path(),
            false,
        ));

        write_discord_quarantine_marker(dir.path()).unwrap();
        assert!(!discord_runtime_activation_allowed(
            &quarantined,
            dir.path(),
            false,
        ));
        assert!(quarantined.load(std::sync::atomic::Ordering::Acquire));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(discord_quarantine_marker_path(dir.path()))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }

        clear_discord_quarantine_marker(dir.path()).unwrap();
        assert!(!discord_runtime_activation_allowed(
            &quarantined,
            dir.path(),
            false,
        ));
        assert!(discord_runtime_activation_allowed(
            &quarantined,
            dir.path(),
            true,
        ));
    }

    #[test]
    fn discord_authority_partial_write_failure_latches_and_cleans_stale_status() {
        let quarantined = std::sync::atomic::AtomicBool::new(false);
        let authority_persisted = std::cell::Cell::new(false);
        let stale_status_present = std::cell::Cell::new(true);
        assert_eq!(
            issue_discord_runtime_authority(
                &quarantined,
                || {
                    authority_persisted.set(true);
                    Err("parent fsync failed".to_string())
                },
                || {
                    assert!(authority_persisted.get());
                    stale_status_present.set(false);
                    Ok(())
                },
            ),
            Err("discord_authority_write_failed".to_string())
        );
        assert!(quarantined.load(std::sync::atomic::Ordering::Acquire));
        assert!(!stale_status_present.get());

        assert_eq!(
            issue_discord_runtime_authority(
                &quarantined,
                || Err("write failed".to_string()),
                || Err("tombstone durability failed".to_string()),
            ),
            Err("discord_authority_write_quarantine_uncertain".to_string())
        );
    }

    #[test]
    fn discord_authority_revoke_removes_status_even_when_tombstone_write_fails() {
        let runtime = tempfile::tempdir().unwrap();
        std::fs::create_dir(runtime.path().join("authority.json")).unwrap();
        std::fs::write(runtime.path().join("status.json"), b"stale ready").unwrap();
        assert!(revoke_discord_runtime_files(runtime.path()).is_err());
        assert!(!runtime.path().join("status.json").exists());
    }

    #[test]
    fn discord_startup_failures_explicitly_quarantine_before_and_after_spawn() {
        let quarantined = std::sync::atomic::AtomicBool::new(false);
        let pre_spawn_cleanup_calls = std::cell::Cell::new(0);
        let pre_spawn: Result<(), String> = fail_discord_agent_startup(
            "command spawn failed".to_string(),
            true,
            &quarantined,
            || Ok(()),
            || {
                pre_spawn_cleanup_calls.set(pre_spawn_cleanup_calls.get() + 1);
                Ok(())
            },
        );
        assert_eq!(pre_spawn, Err("command spawn failed".to_string()));
        assert_eq!(pre_spawn_cleanup_calls.get(), 1);
        assert!(quarantined.load(std::sync::atomic::Ordering::Acquire));

        let terminate_calls = std::cell::Cell::new(0);
        let post_spawn_cleanup_calls = std::cell::Cell::new(0);
        let post_spawn: Result<(), String> = fail_discord_agent_startup(
            "gRPC handshake failed".to_string(),
            true,
            &quarantined,
            || {
                terminate_calls.set(terminate_calls.get() + 1);
                Err("reap failed".to_string())
            },
            || {
                post_spawn_cleanup_calls.set(post_spawn_cleanup_calls.get() + 1);
                Err("status cleanup failed".to_string())
            },
        );
        assert_eq!(
            post_spawn,
            Err("discord_startup_quarantine_uncertain".to_string())
        );
        assert_eq!(terminate_calls.get(), 1);
        assert_eq!(post_spawn_cleanup_calls.get(), 1);
    }

    #[test]
    fn r13_spawn_policy_preserves_first_run_and_isolation() {
        for home in [None, Some(""), Some("   ")] {
            assert!(!defer_agent_without_workspace(None, home), "ordinary first run must start Agent");
        }
        assert!(defer_agent_without_workspace(None, Some("/isolated")));
        for home in [None, Some("/isolated")] {
            assert!(!defer_agent_without_workspace(Some("/selected-adk"), home));
        }
    }

    #[test]
    fn spawn_adk_path_snapshot_is_reused_across_cache_interleaving() {
        let cache = std::cell::RefCell::new(Some(" /workspace/a ".to_string()));
        let snapshot = spawn_adk_path_snapshot_with(|| cache.borrow().clone()).unwrap();
        *cache.borrow_mut() = Some("/workspace/b".to_string());

        let settings_path = std::path::PathBuf::from(&snapshot).join("naia-settings");
        let discord_runtime = settings_path.join("discord-runtime");
        let dispatcher_path = snapshot.clone();

        assert_eq!(snapshot, "/workspace/a");
        assert_eq!(
            discord_runtime,
            std::path::PathBuf::from("/workspace/a/naia-settings/discord-runtime")
        );
        assert_eq!(dispatcher_path, "/workspace/a");
        assert_eq!(cache.borrow().as_deref(), Some("/workspace/b"));
    }

    #[test]
    fn agent_spawn_env_uses_adk_path_not_leftover_home_clone() {
        let leftover = r"C:\Users\Default\naia-adk";
        let selected = r"D:\naia-workspace";
        let env = agent_adk_spawn_env(Some(selected));
        assert_eq!(env.naia_adk_path.as_deref(), Some(selected));
        assert_ne!(env.naia_adk_path.as_deref(), Some(leftover));
        assert_eq!(
            env.naia_settings_dir,
            Some(std::path::PathBuf::from(selected).join("naia-settings"))
        );
        assert!(!env.remove_inherited_adk_env);
        let selected_path = env.naia_adk_path.expect("selected adk-path");
        assert!(
            !selected_path.contains(r"Users\Default\naia-adk"),
            "second clone path must not be used when adk-path is set: {selected_path}"
        );
    }

    #[test]
    fn agent_spawn_env_strips_inherited_leftover_when_adk_path_missing() {
        let env = agent_adk_spawn_env(Some("   "));
        assert_eq!(env.naia_adk_path, None);
        assert_eq!(env.naia_settings_dir, None);
        assert!(env.remove_inherited_adk_env);
        assert_eq!(agent_adk_spawn_env(None).remove_inherited_adk_env, true);
    }

    #[test]
    fn native_e2e_overrides_require_an_explicit_mode_sentinel() {
        assert!(!debug_e2e_flags_enabled(Some("1"), None));
        assert!(!debug_e2e_flags_enabled(None, Some("1")));
        assert!(debug_e2e_flags_enabled(Some("1"), Some("1")));
        assert!(debug_e2e_flags_enabled(Some("true"), Some("1")));
    }

    #[cfg(feature = "webdriver-e2e")]
    #[test]
    fn e2e_dev_url_accepts_only_http_loopback_urls() {
        for raw in [
            "http://127.0.0.1:1420",
            "http://localhost:5173/app",
            "http://[::1]:4173/",
        ] {
            assert!(valid_e2e_dev_url(raw).is_some(), "expected loopback URL: {raw}");
        }
        for raw in [
            "https://127.0.0.1:1420",
            "http://0.0.0.0:1420",
            "http://127.0.0.1.evil.test:1420",
            "http://attacker.example.test:1420",
            "not a URL",
        ] {
            assert!(valid_e2e_dev_url(raw).is_none(), "accepted invalid URL: {raw}");
        }
    }

    #[cfg(feature = "webdriver-e2e")]
    #[test]
    fn e2e_run_id_accepts_only_bounded_safe_identifier_suffixes() {
        for raw in ["run-a", "a_b-2", "0123456789"] {
            assert!(valid_e2e_run_id(raw), "expected valid E2E run ID: {raw}");
        }
        for raw in ["", "a.b", "a/b", "a b", "a\n"] {
            assert!(!valid_e2e_run_id(raw), "accepted invalid E2E run ID: {raw:?}");
        }
        assert!(valid_e2e_run_id(&"a".repeat(64)));
        assert!(!valid_e2e_run_id(&"a".repeat(65)));
    }

    #[test]
    fn voxcpm2_cors_adds_only_the_fixed_loopback_vite_origin_in_e2e() {
        assert_eq!(
            voxcpm2_allowed_origins(false),
            if cfg!(debug_assertions) {
                "http://tauri.localhost,tauri://localhost,http://localhost:1420,http://127.0.0.1:1420"
            } else {
                "http://tauri.localhost,tauri://localhost"
            }
        );
        assert_eq!(
            voxcpm2_allowed_origins(true),
            "http://tauri.localhost,tauri://localhost,http://127.0.0.1:1422,http://localhost:1422"
        );
    }

    #[test]
    fn voxcpm2_ready_requires_the_exact_per_launch_bearer() {
        let token = new_voxcpm2_local_access_token().unwrap();
        assert_eq!(token.len(), 64);
        assert!(token.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let ready = serde_json::json!({
            "service": "voxcpm2-tensorrt",
            "capabilities": ["tts"],
            "port": 8910,
            "local_access_token": token.as_str(),
        })
        .to_string();
        assert!(validate_voxcpm2_ready(&ready, token.as_str()).is_ok());
        assert!(validate_voxcpm2_ready(&ready, "wrong").is_err());
    }

    #[test]
    fn voxcpm2_startup_parses_bounded_activation_errors_before_exit() {
        assert_eq!(
            parse_voxcpm2_startup_line(r#"VOXCPM2_ERROR {"code":"entitlement_rejected"}"#),
            Some(VoxCpm2StartupEvent::Error(
                "entitlement_rejected".to_string()
            ))
        );
        assert_eq!(
            map_voxcpm2_startup_error("entitlement_rejected"),
            "voxcpm2_entitlement_rejected"
        );
        assert_eq!(
            map_voxcpm2_startup_error("entitlement_unavailable"),
            "voxcpm2_entitlement_unavailable"
        );
    }

    #[test]
    fn voxcpm2_startup_rejects_unknown_error_codes() {
        assert_eq!(
            parse_voxcpm2_startup_line(r#"VOXCPM2_ERROR {"code":"account-123"}"#),
            None
        );
        assert_eq!(
            map_voxcpm2_startup_error("unexpected"),
            "voxcpm2_activation_error_invalid"
        );
    }

    #[test]
    fn voxcpm2_runtime_exit_never_shows_debug_none_as_the_only_status() {
        let log = std::path::Path::new("C:/naia-test-home/.naia-dev/logs/voxcpm2-stderr.log");
        let message = format_voxcpm2_runtime_exit(None, log, "");
        assert!(
            !message.contains("(None)"),
            "debug Option::None leaked into the user error: {message}"
        );
        assert!(
            message.contains("still running") || message.contains("could not be read"),
            "{message}"
        );
        assert!(message.contains("voxcpm2-stderr.log"), "{message}");
    }

    #[test]
    fn voxcpm2_runtime_exit_includes_wdac_stderr_tail() {
        let log = std::path::Path::new("C:/naia-test-home/logs/voxcpm2-stderr.log");
        let tail = "[WinError 4551] Code Integrity policy\nCould not load voxcpm2_tensorrt.activation DLL";
        let message = format_voxcpm2_runtime_exit(None, log, tail);
        assert!(!message.contains("(None)"), "{message}");
        assert!(message.contains("WDAC"), "{message}");
        assert!(message.contains("4551"), "{message}");
        assert!(message.contains("voxcpm2_tensorrt.activation"), "{message}");
    }

    #[test]
    fn voxcpm2_log_tail_returns_last_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stderr.log");
        std::fs::write(&path, "a\nb\nc\nd\ne\n").unwrap();
        assert_eq!(read_log_file_tail(&path, 3), "c\nd\ne");
        assert_eq!(read_log_file_tail(&path.join("missing"), 3), "");
    }

    // NAIA_HOME 우선순위 테스트는 자리를 만드는 모듈이 갖는다
    // (data_home::tests::override_applies_only_to_the_respecting_half).

    #[test]
    fn adopted_cascade_ready_matches_the_spawn_contract_shape() {
        // FR-SHELL-ISO (#425): the adopted payload must parse exactly like a
        // fresh CASCADE_READY (facade_port + a tts service entry) — the JS
        // side pins the same literal in local-runtime.test.ts.
        let v: serde_json::Value = serde_json::from_str(ADOPTED_CASCADE_READY).unwrap();
        assert_eq!(v["facade_port"], 8910);
        assert_eq!(v["services"][0]["kind"], "tts");
        assert_eq!(v["adopted"], true);
    }

    #[test]
    fn native_e2e_never_targets_the_users_adk_path_cache() {
        // Neutral fixture home — a Users/<name> literal trips the OSS
        // personal-path scanner even for synthetic test data.
        let home = std::path::PathBuf::from("C:/naia-test-home");
        assert_eq!(naia_path_cache_target(home.clone(), true), None);
        assert_eq!(
            naia_path_cache_target(home, false),
            Some(data_home::direct_child_of(
                std::path::Path::new("C:/naia-test-home"),
                DataHomeChild::AdkPath
            ))
        );
    }

    #[test]
    fn adk_path_cache_restarts_only_when_the_workspace_changes() {
        let temp = tempfile::tempdir().unwrap();
        let cache = temp.path().join("adk-path");
        assert!(naia_path_cache_changed(&cache, "D:/naia-workspace"));
        std::fs::write(&cache, "D:/naia-workspace\n").unwrap();
        assert!(!naia_path_cache_changed(&cache, "D:/naia-workspace"));
        assert!(naia_path_cache_changed(&cache, "D:/naia-adk"));
    }

    #[test]
    fn shutdown_capability_is_distinct_from_persisted_process_marker() {
        let lease = new_agent_child_lease(None).unwrap();
        let shutdown_nonce = new_agent_nonce().unwrap();
        assert_eq!(lease.nonce.len(), 32);
        assert_eq!(shutdown_nonce.len(), 32);
        assert_ne!(shutdown_nonce, lease.nonce);
        assert!(lease.marker.contains(&lease.nonce));
        assert!(!lease.marker.contains(&shutdown_nonce));
    }

    #[test]
    fn typescript_agent_requires_direct_node_runner_before_preintent() {
        let lease_writes = std::cell::Cell::new(0);
        let result = direct_agent_command("node", "/agent/entry.ts", None).and_then(|value| {
            lease_writes.set(lease_writes.get() + 1);
            Ok(value)
        });
        assert!(matches!(
            result,
            Err(error) if error == "agent_direct_tsx_runner_required"
        ));
        assert_eq!(lease_writes.get(), 0);
    }

    #[test]
    fn typescript_agent_command_owns_direct_child_marker_without_wrapper() {
        let marker = "--naia-agent-child=test-nonce";
        let (_runner, mut command) = direct_agent_command(
            "/runtime/node",
            "/agent/entry.ts",
            Some((
                "/runtime/node".to_string(),
                "/agent/tsx/cli.mjs".to_string(),
            )),
        )
        .unwrap();
        command.arg(marker);

        assert_eq!(command.get_program(), std::ffi::OsStr::new("/runtime/node"));
        assert_eq!(
            command
                .get_args()
                .map(|value| value.to_string_lossy().to_string())
                .collect::<Vec<_>>(),
            vec!["/agent/tsx/cli.mjs", "/agent/entry.ts", "--stdio", marker]
        );
        assert!(command
            .get_args()
            .all(|value| value != "npx" && value != "npx.cmd"));
    }

    #[test]
    fn compiled_agent_command_runs_directly_with_configured_node() {
        let (_runner, command) =
            direct_agent_command("/runtime/node", "/agent/entry.js", None).unwrap();
        assert_eq!(command.get_program(), std::ffi::OsStr::new("/runtime/node"));
        assert_eq!(
            command
                .get_args()
                .map(|value| value.to_string_lossy().to_string())
                .collect::<Vec<_>>(),
            vec!["/agent/entry.js", "--stdio"]
        );
    }

    #[test]
    fn path_cache_mutation_waits_for_spawn_lifecycle() {
        let lifecycle = std::sync::Arc::new(std::sync::Mutex::new(()));
        let cache = std::sync::Arc::new(std::sync::Mutex::new("workspace-a".to_string()));
        let (spawn_entered_tx, spawn_entered_rx) = std::sync::mpsc::channel();
        let (release_spawn_tx, release_spawn_rx) = std::sync::mpsc::channel();
        let spawn_lifecycle = lifecycle.clone();
        let spawn = std::thread::spawn(move || {
            with_discord_lifecycle(&spawn_lifecycle, || {
                spawn_entered_tx.send(()).unwrap();
                release_spawn_rx.recv().unwrap();
            });
        });
        spawn_entered_rx.recv().unwrap();

        let (write_done_tx, write_done_rx) = std::sync::mpsc::channel();
        let write_lifecycle = lifecycle.clone();
        let write_cache = cache.clone();
        let writer = std::thread::spawn(move || {
            with_discord_lifecycle(&write_lifecycle, || {
                *write_cache.lock().unwrap() = "workspace-b".to_string();
            });
            write_done_tx.send(()).unwrap();
        });
        assert!(
            write_done_rx
                .recv_timeout(std::time::Duration::from_millis(20))
                .is_err(),
            "path cache mutation must not interleave with a spawn"
        );
        assert_eq!(cache.lock().unwrap().as_str(), "workspace-a");

        release_spawn_tx.send(()).unwrap();
        spawn.join().unwrap();
        write_done_rx.recv().unwrap();
        writer.join().unwrap();
        assert_eq!(cache.lock().unwrap().as_str(), "workspace-b");
    }

    #[test]
    fn discord_cleanup_timeout_transfers_ownership_without_double_cleanup() {
        let quarantined = std::sync::atomic::AtomicBool::new(false);
        let finish_calls = std::cell::Cell::new(0);
        let handed_off = std::cell::Cell::new(None);
        let result: Result<(), String> = finalize_discord_startup_failure(
            "gRPC handshake failed".to_string(),
            true,
            &quarantined,
            false,
            true,
            |child_reaped, runtime_quarantined| {
                finish_calls.set(finish_calls.get() + 1);
                handed_off.set(Some((child_reaped, runtime_quarantined)));
            },
        );

        assert_eq!(
            result,
            Err("discord_startup_quarantine_uncertain".to_string())
        );
        assert_eq!(finish_calls.get(), 1);
        assert_eq!(handed_off.get(), Some((false, true)));
        assert!(quarantined.load(std::sync::atomic::Ordering::Acquire));
    }

    #[test]
    fn discord_cleanup_success_disarms_drop_ownership_exactly_once() {
        let quarantined = std::sync::atomic::AtomicBool::new(false);
        let finish_calls = std::cell::Cell::new(0);
        let result: Result<(), String> = finalize_discord_startup_failure(
            "token pipe failed".to_string(),
            true,
            &quarantined,
            true,
            true,
            |child_reaped, runtime_quarantined| {
                finish_calls.set(finish_calls.get() + 1);
                assert!(child_reaped);
                assert!(runtime_quarantined);
            },
        );

        assert_eq!(result, Err("token pipe failed".to_string()));
        assert_eq!(finish_calls.get(), 1);
    }

    #[test]
    fn completed_spawn_cleanup_disarms_lease_before_drop_can_restore() {
        let mut lease = Some(test_agent_child_lease(42));
        let outcome = OwnedAgentCleanupOutcome {
            runtime_confirmed: true,
            lease_removed: true,
            ..OwnedAgentCleanupOutcome::default()
        };
        disarm_completed_spawned_lease(&mut lease, &outcome, true);

        let restore_calls = std::cell::Cell::new(0);
        if lease.take().is_some() {
            restore_calls.set(restore_calls.get() + 1);
        }
        assert_eq!(restore_calls.get(), 0);
    }

    #[test]
    fn pending_reaper_blocks_spawn_until_reap_and_cleanup_finish() {
        let pending = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let phases = std::cell::RefCell::new(Vec::new());
        let ownership = PendingDiscordReaper::begin(pending.clone());

        assert_eq!(
            ensure_no_pending_discord_reaper(&pending, false),
            Err("discord_agent_reap_pending".to_string())
        );
        assert_eq!(
            ensure_no_pending_discord_reaper(&pending, true),
            Err("discord_agent_reap_pending".to_string()),
            "explicit repair must not bypass an owned old child"
        );
        run_pending_discord_reaper(
            ownership,
            || {
                assert_eq!(pending.load(std::sync::atomic::Ordering::Acquire), 1);
                phases.borrow_mut().push("reap");
            },
            || {
                assert_eq!(pending.load(std::sync::atomic::Ordering::Acquire), 1);
                phases.borrow_mut().push("cleanup");
            },
        );

        assert_eq!(phases.into_inner(), vec!["reap", "cleanup"]);
        assert_eq!(pending.load(std::sync::atomic::Ordering::Acquire), 0);
        assert_eq!(ensure_no_pending_discord_reaper(&pending, false), Ok(()));
        assert_eq!(ensure_no_pending_discord_reaper(&pending, true), Ok(()));
    }

    fn exited_reaper_test_child() -> Child {
        #[cfg(windows)]
        let mut child = Command::new("cmd")
            .args(["/C", "exit", "0"])
            .spawn()
            .unwrap();
        #[cfg(not(windows))]
        let mut child = Command::new("true").spawn().unwrap();
        child.wait().unwrap();
        child
    }

    fn test_agent_child_lease(pid: u32) -> AgentChildLease {
        AgentChildLease {
            version: 1,
            pid: Some(pid),
            nonce: "test-nonce".to_string(),
            marker: "--naia-agent-child=test-nonce".to_string(),
            started_at_ms: 1,
            runtime: None,
        }
    }

    #[test]
    fn restart_reconcile_blocks_alive_matching_agent() {
        let lease = test_agent_child_lease(42);
        let cleaned = std::cell::Cell::new(0);
        let removed = std::cell::Cell::new(0);
        assert_eq!(
            reconcile_agent_child_lease_with(
                &lease,
                |pid| {
                    assert_eq!(pid, 42);
                    Ok(Some(true))
                },
                || panic!("pid lease must not enumerate"),
                || {
                    cleaned.set(cleaned.get() + 1);
                    Ok(())
                },
                || {
                    removed.set(removed.get() + 1);
                    Ok(())
                },
            ),
            Err("agent_lease_live_blocked".to_string())
        );
        assert_eq!((cleaned.get(), removed.get()), (0, 0));
    }

    #[test]
    fn dead_or_pid_reuse_mismatch_is_cleaned_before_remove() {
        let lease = test_agent_child_lease(42);
        let phases = std::cell::RefCell::new(Vec::new());
        let removed = std::cell::Cell::new(0);
        assert_eq!(
            reconcile_agent_child_lease_with(
                &lease,
                |_| Ok(Some(false)),
                || Ok(false),
                || {
                    phases.borrow_mut().push("cleanup");
                    Ok(())
                },
                || {
                    phases.borrow_mut().push("remove");
                    removed.set(removed.get() + 1);
                    Ok(())
                },
            ),
            Ok(())
        );
        assert_eq!(phases.into_inner(), vec!["cleanup", "remove"]);
        assert_eq!(removed.get(), 1);
    }

    #[test]
    fn wrapper_pid_gone_but_marker_descendant_alive_blocks_reconcile() {
        let lease = test_agent_child_lease(42);
        let cleaned = std::cell::Cell::new(0);
        let removed = std::cell::Cell::new(0);
        assert_eq!(
            reconcile_agent_child_lease_with(
                &lease,
                |_| Ok(None),
                || Ok(true),
                || {
                    cleaned.set(cleaned.get() + 1);
                    Ok(())
                },
                || {
                    removed.set(removed.get() + 1);
                    Ok(())
                },
            ),
            Err("agent_lease_live_blocked".to_string())
        );
        assert_eq!((cleaned.get(), removed.get()), (0, 0));
    }

    #[test]
    fn preintent_crash_window_enumerates_marker_and_blocks_or_cleans() {
        let mut lease = test_agent_child_lease(42);
        lease.pid = None;
        assert_eq!(
            reconcile_agent_child_lease_with(
                &lease,
                |_| panic!("preintent must not query a pid"),
                || Ok(true),
                || panic!("live preintent must not clean runtime"),
                || panic!("live preintent must not remove lease"),
            ),
            Err("agent_lease_live_blocked".to_string())
        );

        let phases = std::cell::RefCell::new(Vec::new());
        assert_eq!(
            reconcile_agent_child_lease_with(
                &lease,
                |_| panic!("preintent must not query a pid"),
                || Ok(false),
                || {
                    phases.borrow_mut().push("cleanup");
                    Ok(())
                },
                || {
                    phases.borrow_mut().push("remove");
                    Ok(())
                },
            ),
            Ok(())
        );
        assert_eq!(phases.into_inner(), vec!["cleanup", "remove"]);
    }

    #[test]
    fn durable_intent_and_runtime_update_always_precede_authority() {
        let mut lease = test_agent_child_lease(42);
        lease.pid = None;
        let phases = std::cell::RefCell::new(Vec::new());
        persist_agent_child_lease_before(
            &lease,
            |value| {
                assert!(value.pid.is_none());
                phases.borrow_mut().push("intent");
                Ok(())
            },
            || {
                phases.borrow_mut().push("continue");
                Ok(())
            },
        )
        .unwrap();
        lease.runtime = Some(std::path::PathBuf::from("/exact/runtime"));
        persist_agent_child_lease_before(
            &lease,
            |value| {
                assert_eq!(
                    value.runtime.as_deref(),
                    Some(std::path::Path::new("/exact/runtime"))
                );
                phases.borrow_mut().push("runtime-intent");
                Ok(())
            },
            || {
                phases.borrow_mut().push("authority");
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(
            phases.into_inner(),
            vec!["intent", "continue", "runtime-intent", "authority"]
        );
    }

    #[test]
    fn intent_write_crash_point_never_reaches_authority() {
        let lease = test_agent_child_lease(42);
        let authority_calls = std::cell::Cell::new(0);
        let result: Result<(), String> = persist_agent_child_lease_before(
            &lease,
            |_| Err("injected intent write failure".to_string()),
            || {
                authority_calls.set(authority_calls.get() + 1);
                Ok(())
            },
        );
        assert_eq!(result, Err("injected intent write failure".to_string()));
        assert_eq!(authority_calls.get(), 0);
    }

    #[test]
    fn lease_cas_prevents_old_cleanup_removing_new_nonce() {
        let old = test_agent_child_lease(42);
        let mut new = old.clone();
        new.nonce = "new-nonce".to_string();
        new.marker = "--naia-agent-child=new-nonce".to_string();
        let removed = std::cell::Cell::new(0);
        assert_eq!(
            remove_matching_agent_child_lease_with(
                &old,
                || Ok(Some(new)),
                || {
                    removed.set(removed.get() + 1);
                    Ok(())
                },
            ),
            Ok(false)
        );
        assert_eq!(removed.get(), 0);
    }

    #[test]
    fn delayed_old_cleanup_never_touches_replacement_runtime_or_lease() {
        let old = test_agent_child_lease(42);
        let mut replacement = old.clone();
        replacement.nonce = "replacement-nonce".to_string();
        replacement.marker = "--naia-agent-child=replacement-nonce".to_string();
        let runtime_calls = std::cell::Cell::new(0);
        let remove_calls = std::cell::Cell::new(0);
        let outcome = cleanup_owned_agent_child_with(
            &old,
            true,
            true,
            OwnedAgentCleanupMode::Normal,
            || Ok(Some(replacement)),
            |_| panic!("superseded lease must not be restored"),
            || panic!("superseded lease must not enumerate"),
            || {
                runtime_calls.set(runtime_calls.get() + 1);
                Ok(())
            },
            || {
                runtime_calls.set(runtime_calls.get() + 1);
                Ok(())
            },
            || {
                remove_calls.set(remove_calls.get() + 1);
                Ok(true)
            },
        );
        assert!(outcome.superseded);
        assert!(outcome.complete(true));
        assert_eq!(runtime_calls.get(), 0);
        assert_eq!(remove_calls.get(), 0);
    }

    #[test]
    fn uncertain_termination_quarantines_owned_runtime_but_retains_lease() {
        let lease = test_agent_child_lease(42);
        let runtime_calls = std::cell::Cell::new(0);
        let remove_calls = std::cell::Cell::new(0);
        let outcome = cleanup_owned_agent_child_with(
            &lease,
            false,
            true,
            OwnedAgentCleanupMode::Normal,
            || Ok(Some(lease.clone())),
            |_| panic!("present lease must not be restored"),
            || panic!("unreaped child must not enumerate"),
            || panic!("uncertain termination must not cleanly revoke"),
            || {
                runtime_calls.set(runtime_calls.get() + 1);
                Ok(())
            },
            || {
                remove_calls.set(remove_calls.get() + 1);
                Ok(true)
            },
        );
        assert!(!outcome.complete(false));
        assert!(outcome.runtime_confirmed);
        assert!(!outcome.lease_removed);
        assert_eq!(runtime_calls.get(), 1);
        assert_eq!(remove_calls.get(), 0);
    }

    #[test]
    fn wrapper_reaped_but_marker_descendant_alive_quarantines_and_retains_lease() {
        let lease = test_agent_child_lease(42);
        let runtime_calls = std::cell::Cell::new(0);
        let remove_calls = std::cell::Cell::new(0);
        let outcome = cleanup_owned_agent_child_with(
            &lease,
            true,
            true,
            OwnedAgentCleanupMode::Normal,
            || Ok(Some(lease.clone())),
            |_| panic!("present lease must not be restored"),
            || Ok(true),
            || panic!("live descendant must not cleanly revoke"),
            || {
                runtime_calls.set(runtime_calls.get() + 1);
                Ok(())
            },
            || {
                remove_calls.set(remove_calls.get() + 1);
                Ok(true)
            },
        );
        assert!(!outcome.complete(true));
        assert!(outcome.runtime_confirmed);
        assert!(!outcome.lease_removed);
        assert_eq!(runtime_calls.get(), 1);
        assert_eq!(remove_calls.get(), 0);
    }

    #[test]
    fn missing_owned_lease_is_restored_before_quarantine_and_remove() {
        let lease = test_agent_child_lease(42);
        let phases = std::cell::RefCell::new(Vec::new());
        let outcome = cleanup_owned_agent_child_with(
            &lease,
            true,
            true,
            OwnedAgentCleanupMode::Quarantine,
            || Ok(None),
            |restored| {
                assert_eq!(restored.nonce, lease.nonce);
                phases.borrow_mut().push("restore");
                Ok(())
            },
            || {
                phases.borrow_mut().push("enumerate");
                Ok(false)
            },
            || panic!("quarantine mode must not cleanly revoke"),
            || {
                phases.borrow_mut().push("quarantine");
                Ok(())
            },
            || {
                phases.borrow_mut().push("remove");
                Ok(true)
            },
        );
        assert!(!outcome.superseded);
        assert!(outcome.complete(true));
        assert_eq!(
            phases.into_inner(),
            vec!["restore", "enumerate", "quarantine", "remove"]
        );
    }

    #[test]
    fn normal_shutdown_revokes_runtime_without_quarantine_before_lease_remove() {
        let lease = test_agent_child_lease(42);
        let phases = std::cell::RefCell::new(Vec::new());
        let outcome = cleanup_owned_agent_child_with(
            &lease,
            true,
            true,
            OwnedAgentCleanupMode::Normal,
            || Ok(Some(lease.clone())),
            |_| panic!("present lease must not be restored"),
            || {
                phases.borrow_mut().push("enumerate");
                Ok(false)
            },
            || {
                phases.borrow_mut().push("revoke");
                Ok(())
            },
            || panic!("confirmed normal shutdown must not quarantine"),
            || {
                phases.borrow_mut().push("remove");
                Ok(true)
            },
        );
        assert!(outcome.complete(true));
        assert_eq!(phases.into_inner(), vec!["enumerate", "revoke", "remove"]);
    }

    #[test]
    fn discord_ready_timeout_retains_ownership_across_transient_lease_remove_failure() {
        let ready_result: Result<(), String> = Err("discord_runtime_ready_timeout".to_string());
        assert!(ready_result.is_err());
        let lease = test_agent_child_lease(42);
        let mut retained_owner = Some(lease.clone());
        let first = cleanup_owned_agent_child_with(
            &lease,
            true,
            false,
            OwnedAgentCleanupMode::Normal,
            || Ok(Some(lease.clone())),
            |_| panic!("present lease must not be restored"),
            || Ok(false),
            || panic!("runtime cleanup is not required"),
            || panic!("runtime cleanup is not required"),
            || Ok(false),
        );
        let first_gate =
            require_owned_cleanup_complete(&first, true, "discord_agent_owned_cleanup_incomplete");
        if first_gate.is_ok() {
            retained_owner = None;
        }
        assert_eq!(
            first_gate,
            Err("discord_agent_owned_cleanup_incomplete".to_string())
        );
        assert!(retained_owner.is_some());

        let retry = cleanup_owned_agent_child_with(
            &lease,
            true,
            false,
            OwnedAgentCleanupMode::Normal,
            || Ok(Some(lease.clone())),
            |_| panic!("present lease must not be restored"),
            || Ok(false),
            || panic!("runtime cleanup is not required"),
            || panic!("runtime cleanup is not required"),
            || Ok(true),
        );
        let retry_gate =
            require_owned_cleanup_complete(&retry, true, "discord_agent_owned_cleanup_incomplete");
        if retry_gate.is_ok() {
            retained_owner = None;
        }
        assert_eq!(retry_gate, Ok(()));
        assert!(retained_owner.is_none());
    }

    #[test]
    fn failed_generic_replacement_cannot_leave_stale_discord_status() {
        let runtime = tempfile::tempdir().unwrap();
        std::fs::write(runtime.path().join("authority.json"), b"authority").unwrap();
        std::fs::write(runtime.path().join("status.json"), b"status").unwrap();
        let lease = test_agent_child_lease(42);
        let outcome = cleanup_owned_agent_child_with(
            &lease,
            true,
            true,
            OwnedAgentCleanupMode::Normal,
            || Ok(Some(lease.clone())),
            |_| panic!("present lease must not be restored"),
            || Ok(false),
            || revoke_discord_runtime_files(runtime.path()),
            || panic!("confirmed normal restart must not quarantine"),
            || Ok(true),
        );
        assert!(outcome.complete(true));

        let replacement: Result<(), String> = Err("replacement failed".to_string());
        assert!(replacement.is_err());
        let authority: serde_json::Value =
            serde_json::from_slice(&std::fs::read(runtime.path().join("authority.json")).unwrap())
                .unwrap();
        assert_eq!(authority["generation"], "revoked");
        assert!(!runtime.path().join("status.json").exists());
        assert!(!runtime.path().join("quarantine.json").exists());
    }

    #[test]
    fn missing_owned_lease_restore_failure_is_incomplete_and_touches_no_runtime() {
        let lease = test_agent_child_lease(42);
        let runtime_calls = std::cell::Cell::new(0);
        let outcome = cleanup_owned_agent_child_with(
            &lease,
            true,
            true,
            OwnedAgentCleanupMode::Normal,
            || Ok(None),
            |_| Err("restore failed".to_string()),
            || panic!("failed restore must not enumerate"),
            || panic!("failed restore must not revoke"),
            || {
                runtime_calls.set(runtime_calls.get() + 1);
                Ok(())
            },
            || panic!("failed restore must not remove"),
        );
        assert!(!outcome.superseded);
        assert!(!outcome.complete(true));
        assert_eq!(runtime_calls.get(), 0);
    }

    #[test]
    fn lease_write_failure_is_fail_closed() {
        let lease = test_agent_child_lease(42);
        assert_eq!(
            persist_agent_child_lease_with(&lease, |_path, _bytes| {
                Err("injected write failure".to_string())
            }),
            Err("agent_lease_write_failed".to_string())
        );
    }

    #[test]
    fn lease_file_lock_excludes_a_second_file_handle() {
        use fs2::FileExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("lease.lock");
        let first = acquire_agent_child_lease_lock_at(&path).unwrap();
        let second = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .unwrap();
        assert!(second.try_lock_exclusive().is_err());
        drop(first);
        second.try_lock_exclusive().unwrap();
        second.unlock().unwrap();
    }

    #[test]
    fn lease_file_lock_acquisition_failure_is_stable() {
        let dir = tempfile::tempdir().unwrap();
        let not_a_directory = dir.path().join("not-a-directory");
        std::fs::write(&not_a_directory, b"file").unwrap();
        assert!(matches!(
            acquire_agent_child_lease_lock_at(&not_a_directory.join("lease.lock")),
            Err(error) if error == "agent_lease_lock_failed"
        ));
    }

    #[test]
    fn lease_file_lock_child_probe() {
        let Ok(path) = std::env::var("NAIA_TEST_LEASE_LOCK_PATH") else {
            return;
        };
        let ready = std::env::var("NAIA_TEST_LEASE_LOCK_READY").unwrap();
        let _lock = acquire_agent_child_lease_lock_at(std::path::Path::new(&path)).unwrap();
        std::fs::write(ready, b"locked").unwrap();
    }

    #[test]
    fn lease_file_lock_excludes_another_process_until_release() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("lease.lock");
        let ready = dir.path().join("child-ready");
        let lock = acquire_agent_child_lease_lock_at(&path).unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "tests::lease_file_lock_child_probe"])
            .env("NAIA_TEST_LEASE_LOCK_PATH", &path)
            .env("NAIA_TEST_LEASE_LOCK_READY", &ready)
            .spawn()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!ready.exists());
        assert!(child.try_wait().unwrap().is_none());
        drop(lock);
        assert!(child.wait().unwrap().success());
        assert!(ready.is_file());
    }

    #[test]
    fn reaper_thread_spawn_failure_retains_unconfirmed_owner_and_pending_barrier() {
        let pending = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let container = Arc::new(Mutex::new(Some(DiscordReaperOwnership {
            child: Some(exited_reaper_test_child()),
            cleanup: None,
            lease: test_agent_child_lease(u32::MAX),
            _pending: Some(PendingDiscordReaper::begin(pending.clone())),
        })));

        let spawn_result = spawn_discord_reaper_task_with(&container, |_task| {
            Err("injected_thread_spawn_failure".to_string())
        });
        assert_eq!(
            spawn_result,
            Err("injected_thread_spawn_failure".to_string())
        );
        recover_failed_discord_reaper_handoff_and_cleanup_with(
            container,
            |_child| Err("injected_reap_unconfirmed".to_string()),
            |_ownership, child_reaped| child_reaped,
        );

        assert_eq!(pending.load(std::sync::atomic::Ordering::Acquire), 1);
        assert_eq!(
            ensure_no_pending_discord_reaper(&pending, true),
            Err("discord_agent_reap_pending".to_string())
        );
    }

    #[test]
    fn reaper_thread_spawn_failure_releases_confirmed_fallback() {
        let pending = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let container = Arc::new(Mutex::new(Some(DiscordReaperOwnership {
            child: Some(exited_reaper_test_child()),
            cleanup: None,
            lease: test_agent_child_lease(u32::MAX),
            _pending: Some(PendingDiscordReaper::begin(pending.clone())),
        })));

        assert!(spawn_discord_reaper_task_with(&container, |_task| {
            Err("injected_thread_spawn_failure".to_string())
        })
        .is_err());
        recover_failed_discord_reaper_handoff_and_cleanup_with(
            container,
            |_child| Ok(()),
            |_ownership, child_reaped| child_reaped,
        );

        assert_eq!(pending.load(std::sync::atomic::Ordering::Acquire), 0);
        assert_eq!(ensure_no_pending_discord_reaper(&pending, true), Ok(()));
    }

    #[test]
    fn permanent_background_wait_error_retains_owner_and_pending() {
        let wait_calls = std::cell::Cell::new(0);
        let confirmed = confirm_background_reap_with(|| {
            let call = wait_calls.get();
            wait_calls.set(call + 1);
            if call == 0 {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "injected interrupt",
                ))
            } else {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "injected permanent wait failure",
                ))
            }
        });
        assert!(!confirmed);
        assert_eq!(wait_calls.get(), 2);

        let pending = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        finish_owned_discord_reaper(
            PendingDiscordReaper::begin(pending.clone()),
            confirmed,
            "injected_permanent_wait_failure_pending",
        );
        assert_eq!(pending.load(std::sync::atomic::Ordering::Acquire), 1);
    }

    #[test]
    fn successful_quarantine_strips_late_runtime_cleanup() {
        let runtime = std::path::PathBuf::from("/exact/runtime");
        let quarantined = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let cleanup = DiscordSpawnCleanup {
            runtime: runtime.clone(),
            quarantined,
        };

        assert!(discord_cleanup_retry(Some(cleanup), true).is_none());

        let retry = discord_cleanup_retry(
            Some(DiscordSpawnCleanup {
                runtime: runtime.clone(),
                quarantined: Arc::new(std::sync::atomic::AtomicBool::new(true)),
            }),
            false,
        )
        .expect("failed quarantine must retain exact cleanup");
        assert_eq!(retry.runtime, runtime);
    }

    #[test]
    fn discord_repair_activation_restores_marker_on_failure_and_uncertainty() {
        let restore_calls = std::cell::Cell::new(0);
        let quarantined = std::sync::atomic::AtomicBool::new(false);
        assert_eq!(
            run_discord_repair_activation(
                &quarantined,
                || Ok(()),
                || Err("activation failed".to_string()),
                || {
                    restore_calls.set(restore_calls.get() + 1);
                    Ok(())
                },
            ),
            Err("activation failed".to_string())
        );
        assert_eq!(restore_calls.get(), 1);
        assert!(quarantined.load(std::sync::atomic::Ordering::Acquire));

        let uncertain_restore_calls = std::cell::Cell::new(0);
        assert_eq!(
            run_discord_repair_activation(
                &quarantined,
                || Ok(()),
                || Err("activation failed".to_string()),
                || {
                    uncertain_restore_calls.set(uncertain_restore_calls.get() + 1);
                    Err("marker write failed".to_string())
                },
            ),
            Err("discord_activation_quarantine_uncertain".to_string())
        );
        assert_eq!(uncertain_restore_calls.get(), 1);

        let success_restore_calls = std::cell::Cell::new(0);
        assert_eq!(
            run_discord_repair_activation(
                &quarantined,
                || Ok(()),
                || Ok(()),
                || {
                    success_restore_calls.set(success_restore_calls.get() + 1);
                    Ok(())
                },
            ),
            Ok(())
        );
        assert_eq!(success_restore_calls.get(), 0);
        assert!(!quarantined.load(std::sync::atomic::Ordering::Acquire));
    }

    #[test]
    fn discord_lifecycle_lock_blocks_normal_spawn_during_repair_or_quarantine() {
        let lifecycle = std::sync::Arc::new(std::sync::Mutex::new(()));
        let quarantined = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let runtime = tempfile::tempdir().unwrap().path().to_path_buf();
        let (locked_tx, locked_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();

        let quarantine_lifecycle = lifecycle.clone();
        let quarantine_latch = quarantined.clone();
        let quarantine = std::thread::spawn(move || {
            with_discord_lifecycle(&quarantine_lifecycle, || {
                quarantine_latch.store(true, std::sync::atomic::Ordering::Release);
                locked_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            });
        });

        locked_rx.recv().unwrap();
        assert!(
            lifecycle.try_lock().is_err(),
            "normal spawn must not enter while quarantine owns the lifecycle"
        );
        release_tx.send(()).unwrap();
        quarantine.join().unwrap();

        let (repair_locked_tx, repair_locked_rx) = std::sync::mpsc::channel();
        let (repair_release_tx, repair_release_rx) = std::sync::mpsc::channel();
        let repair_lifecycle = lifecycle.clone();
        let repair = std::thread::spawn(move || {
            with_discord_lifecycle(&repair_lifecycle, || {
                repair_locked_tx.send(()).unwrap();
                repair_release_rx.recv().unwrap();
            });
        });
        repair_locked_rx.recv().unwrap();
        assert!(
            lifecycle.try_lock().is_err(),
            "normal spawn must not enter while explicit repair owns the lifecycle"
        );
        repair_release_tx.send(()).unwrap();
        repair.join().unwrap();

        with_discord_lifecycle(&lifecycle, || {
            assert!(
                !discord_runtime_activation_allowed(&quarantined, &runtime, false),
                "normal spawn after quarantine may start Agent but must not arm Discord"
            );
            assert!(
                discord_runtime_activation_allowed(&quarantined, &runtime, true),
                "only explicit repair may bypass the fail-closed latch"
            );
        });
    }

    #[test]
    fn parent_directory_persistence_errors_are_propagated() {
        assert!(sync_parent_directory_with(
            || Err::<(), _>(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "open"
            )),
            |_| Ok(()),
        )
        .is_err());
        assert!(sync_parent_directory_with(
            || Ok(()),
            |_| Err(std::io::Error::new(std::io::ErrorKind::Other, "sync")),
        )
        .is_err());
    }

    #[test]
    fn discord_binding_manifest_rejects_generation_outside_agent_range() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("discord-bindings.json");
        std::fs::write(
            &path,
            r#"{"version":1,"generation":0,"bindings":[],"processingProfiles":{"default":"local_only"}}"#,
        )
        .unwrap();
        assert!(matches!(
            read_discord_binding_manifest(&path),
            Err(code) if code == "discord_bindings_generation_invalid"
        ));

        std::fs::write(
            &path,
            format!(
                r#"{{"version":1,"generation":{},"bindings":[],"processingProfiles":{{"default":"local_only"}}}}"#,
                DISCORD_MAX_SAFE_GENERATION + 1
            ),
        )
        .unwrap();
        assert!(matches!(
            read_discord_binding_manifest(&path),
            Err(code) if code == "discord_bindings_generation_invalid"
        ));
    }

    #[test]
    fn discord_binding_manifest_rejects_unsupported_schema_versions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("discord-bindings.json");
        std::fs::write(
            &path,
            r#"{"version":2,"generation":1,"bindings":[],"processingProfiles":{"default":"local_only"}}"#,
        )
        .unwrap();

        assert!(matches!(
            read_discord_binding_manifest(&path),
            Err(code) if code == "discord_bindings_upgrade_required"
        ));
    }

    #[test]
    fn discord_binding_manifest_rejects_unknown_fields_and_duplicate_ids() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("discord-bindings.json");
        std::fs::write(
            &path,
            r#"{"version":1,"generation":1,"bindings":[],"processingProfiles":{"default":"local_only"},"unexpected":true}"#,
        )
        .unwrap();
        assert!(matches!(
            read_discord_binding_manifest(&path),
            Err(code) if code == "discord_cache_invalid"
        ));

        std::fs::write(
            &path,
            r#"{"version":1,"generation":1,"bindings":[{"bindingId":"same","guildId":"100","channelId":"200","allowedUserIds":["300"],"processingProfileRef":"default","participation":"mentions"},{"bindingId":"same","guildId":"101","channelId":"201","allowedUserIds":["301"],"processingProfileRef":"default","participation":"all"}],"processingProfiles":{"default":"local_only"}}"#,
        )
        .unwrap();
        assert!(matches!(
            read_discord_binding_manifest(&path),
            Err(code) if code == "discord_bindings_invalid"
        ));

        std::fs::write(
            &path,
            r#"{"version":1,"generation":1,"bindings":[{"bindingId":"one","guildId":"100","channelId":"200","allowedUserIds":["300"],"processingProfileRef":"default","participation":"mentions","unexpected":true}],"processingProfiles":{"default":"local_only"}}"#,
        )
        .unwrap();
        assert!(matches!(
            read_discord_binding_manifest(&path),
            Err(code) if code == "discord_cache_invalid"
        ));
    }

    #[test]
    fn discord_cursor_updates_preserve_other_channels_and_monotonic_max() {
        let active_keys = std::collections::BTreeSet::from(["one".to_string(), "two".to_string()]);
        let cursors = DiscordInboxCursors {
            version: 1,
            generation: "42".to_string(),
            cursors: std::collections::BTreeMap::from([("two".to_string(), 7)]),
        };
        let cursors =
            update_discord_inbox_cursor(cursors, "42", &active_keys, "one".to_string(), 10)
                .unwrap();
        let cursors =
            update_discord_inbox_cursor(cursors, "42", &active_keys, "one".to_string(), 5).unwrap();
        assert_eq!(cursors.cursors.get("one"), Some(&10));
        assert_eq!(cursors.cursors.get("two"), Some(&7));
    }

    #[test]
    fn discord_stale_binding_is_not_usable_for_preference_or_inbox() {
        let binding = DiscordBindingInput {
            binding_id: "binding_1".to_string(),
            guild_id: "100".to_string(),
            guild_name: Some("Guild".to_string()),
            channel_id: "200".to_string(),
            channel_name: Some("channel".to_string()),
            allowed_user_ids: vec!["300".to_string()],
            processing_profile_ref: "default".to_string(),
            participation: "mentions".to_string(),
        };
        let mut usable = std::collections::BTreeSet::new();
        assert!(!discord_binding_is_usable(&binding, &usable));
        usable.insert(("100".to_string(), "200".to_string()));
        assert!(discord_binding_is_usable(&binding, &usable));
    }

    #[test]
    fn discord_bot_member_and_bounded_history_use_bot_endpoints() {
        assert_eq!(
            discord_bot_member_endpoint("100", "200"),
            "/guilds/100/members/200"
        );
        assert_eq!(
            discord_channel_history_endpoint("300"),
            "/channels/300/messages?limit=50"
        );
        assert!(!discord_bot_member_endpoint("100", "200").contains("/users/@me/"));
        assert_eq!(discord_guilds_endpoint(None), "/users/@me/guilds?limit=100");
        assert_eq!(
            discord_guilds_endpoint(Some("999")),
            "/users/@me/guilds?limit=100&after=999"
        );
        assert_eq!(DISCORD_GUILD_DISCOVERY_LIMIT, 200);
        assert!(discord_guild_discovery_truncated(200, 100));
        assert!(!discord_guild_discovery_truncated(199, 100));
        assert!(!discord_guild_discovery_truncated(200, 99));
    }

    #[test]
    fn discord_snowflake_timestamp_is_bounded_and_deterministic() {
        assert_eq!(discord_snowflake_timestamp_ms("0"), Some(1_420_070_400_000));
        assert!(discord_snowflake_timestamp_ms("not-a-snowflake").is_none());
    }

    #[test]
    fn discord_channel_overwrites_follow_discord_precedence() {
        let base = DISCORD_VIEW_CHANNEL | DISCORD_READ_MESSAGE_HISTORY;
        let overwrites = vec![
            DiscordApiOverwrite {
                id: "100".to_string(),
                kind: 0,
                allow: "0".to_string(),
                deny: DISCORD_READ_MESSAGE_HISTORY.to_string(),
            },
            DiscordApiOverwrite {
                id: "200".to_string(),
                kind: 0,
                allow: (DISCORD_SEND_MESSAGES | DISCORD_READ_MESSAGE_HISTORY).to_string(),
                deny: "0".to_string(),
            },
            DiscordApiOverwrite {
                id: "300".to_string(),
                kind: 1,
                allow: "0".to_string(),
                deny: DISCORD_SEND_MESSAGES.to_string(),
            },
        ];
        let effective =
            apply_discord_overwrites("100", "300", &["200".to_string()], base, &overwrites);
        let summary = discord_permission_summary(effective);
        assert!(summary.view_channel);
        assert!(summary.read_message_history);
        assert!(!summary.send_messages);
        assert!(!summary.usable);
    }

    #[test]
    fn discord_administrator_bypasses_channel_overwrites() {
        let effective = apply_discord_overwrites(
            "100",
            "300",
            &[],
            DISCORD_ADMINISTRATOR,
            &[DiscordApiOverwrite {
                id: "100".to_string(),
                kind: 0,
                allow: "0".to_string(),
                deny: u64::MAX.to_string(),
            }],
        );
        assert!(discord_permission_summary(effective).usable);
    }
}

#[cfg(test)]
mod shutdown_lifecycle_tests;

#[cfg(test)]
mod voxcpm2_installer_precheck_tests {
    use super::*;

    #[test]
    fn precheck_rejects_missing_bundle_folder() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("voxcpm2-runtime");
        let installer = root.join("prepare-host.ps1");
        let err = voxcpm2_installer_precheck(&root, &installer).unwrap_err();
        assert!(err.contains("package folder is missing"), "actual: {err}");
        assert!(err.contains(&root.display().to_string()), "actual: {err}");
        assert!(err.contains("stage-voxcpm2-runtime.mjs"), "actual: {err}");
    }

    #[test]
    fn precheck_rejects_missing_installer_script() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("voxcpm2-runtime");
        std::fs::create_dir_all(&root).unwrap();
        let installer = root.join("prepare-host.ps1");
        let err = voxcpm2_installer_precheck(&root, &installer).unwrap_err();
        assert!(err.contains("installer script is missing"), "actual: {err}");
        assert!(err.contains(&installer.display().to_string()), "actual: {err}");
        assert!(err.contains(VOXCPM2_STAGE_HINT), "actual: {err}");
    }

    #[test]
    fn precheck_rejects_missing_activation_contract() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("voxcpm2-runtime");
        std::fs::create_dir_all(&root).unwrap();
        let installer = root.join("prepare-host.ps1");
        std::fs::write(&installer, "#!/bin/sh\n").unwrap();
        let err = voxcpm2_installer_precheck(&root, &installer).unwrap_err();
        assert!(err.contains("activation contract is missing"), "actual: {err}");
        assert!(err.contains(VOXCPM2_STAGE_HINT), "actual: {err}");
    }

    #[test]
    fn precheck_accepts_complete_bundle() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("voxcpm2-runtime");
        std::fs::create_dir_all(&root).unwrap();
        let installer = root.join(host_prepare_script());
        std::fs::write(&installer, "#!/bin/sh\n").unwrap();
        let contract = root.join("voxcpm2-activation-contract.json");
        std::fs::write(&contract, "{}\n").unwrap();
        assert!(voxcpm2_installer_precheck(&root, &installer).is_ok());
    }

    #[test]
    fn download_precheck_requires_script_and_contract() {
        let err_none = voxcpm2_download_precheck(None).unwrap_err();
        assert!(err_none.contains("location is unknown"), "actual: {err_none}");
        assert!(err_none.contains(VOXCPM2_STAGE_HINT), "actual: {err_none}");

        let temp = tempfile::tempdir().unwrap();
        let installer = temp.path().join("prepare-host.ps1");
        let err_script = voxcpm2_download_precheck(Some(&installer)).unwrap_err();
        assert!(err_script.contains("installer script is missing"), "actual: {err_script}");
        assert!(err_script.contains(VOXCPM2_STAGE_HINT), "actual: {err_script}");

        std::fs::write(&installer, "#!/bin/sh\n").unwrap();
        let err_contract = voxcpm2_download_precheck(Some(&installer)).unwrap_err();
        assert!(err_contract.contains("activation contract is missing"), "actual: {err_contract}");
        assert!(err_contract.contains(VOXCPM2_STAGE_HINT), "actual: {err_contract}");

        let contract = installer.with_file_name("voxcpm2-activation-contract.json");
        std::fs::write(&contract, "{}\n").unwrap();
        let ok_path = voxcpm2_download_precheck(Some(&installer)).unwrap();
        assert_eq!(ok_path, installer);
    }

    #[test]
    fn explicit_bundle_error_names_missing_folder_and_failures() {
        let temp = tempfile::tempdir().unwrap();
        let missing_dir = temp.path().join("nonexistent");
        let err_missing = voxcpm2_explicit_bundle_error(&missing_dir);
        assert!(err_missing.contains("package folder is missing"), "actual: {err_missing}");
        assert!(err_missing.contains(VOXCPM2_STAGE_HINT), "actual: {err_missing}");

        let empty_dir = temp.path().join("empty");
        std::fs::create_dir_all(&empty_dir).unwrap();
        let err_empty = voxcpm2_explicit_bundle_error(&empty_dir);
        assert!(err_empty.contains("is incomplete"), "actual: {err_empty}");
        assert!(err_empty.contains("missing artifact file: artifact-manifest.json"), "actual: {err_empty}");
        assert!(err_empty.contains(VOXCPM2_STAGE_HINT), "actual: {err_empty}");
        assert!(err_empty.contains("(+") && err_empty.contains("more)"), "actual: {err_empty}");
    }

    #[test]
    fn installer_precheck_runs_before_spawn() {
        let src = include_str!("lib.rs");
        let fn_start = src
            .find("async fn install_voxcpm2_runtime(")
            .expect("install_voxcpm2_runtime definition");
        let rest = &src[fn_start..];
        let fn_end = rest
            .find("#[tauri::command]")
            .expect("next tauri command after install_voxcpm2_runtime");
        let body = &rest[..fn_end];

        let precheck_idx = body
            .find("voxcpm2_installer_precheck(&bundle_root, &installer)")
            .expect("voxcpm2_installer_precheck in install_voxcpm2_runtime");
        let command_idx = body
            .find("voxcpm2_installer_command(")
            .expect("voxcpm2_installer_command in install_voxcpm2_runtime");
        assert!(
            precheck_idx < command_idx,
            "precheck should run before installer command spawn"
        );

        let dl_precheck_idx = body
            .find("voxcpm2_download_precheck(")
            .expect("voxcpm2_download_precheck in install_voxcpm2_runtime");
        let dl_payload_idx = body
            .find("install_voxcpm2_payload(&app_for_download")
            .expect("install_voxcpm2_payload(&app_for_download in install_voxcpm2_runtime");
        assert!(
            dl_precheck_idx < dl_payload_idx,
            "download precheck should run before downloading payload"
        );
    }

    #[test]
    fn voxcpm2_installer_command_passes_asset_engine_state_roots() {
        let installer = std::path::Path::new("install.ps1");
        let bundle = std::path::Path::new("bundle");
        let asset = std::path::Path::new("asset");
        let engine = std::path::Path::new("engine");
        let state = std::path::Path::new("state");

        let cmd = voxcpm2_installer_command(installer, bundle, asset, engine, state);
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();

        if cfg!(windows) {
            let bundle_pos = args.iter().position(|a| a == "-BundleRoot").unwrap();
            let asset_pos = args.iter().position(|a| a == "-AssetRoot").unwrap();
            let engine_pos = args.iter().position(|a| a == "-EngineDir").unwrap();
            let state_pos = args.iter().position(|a| a == "-StateRoot").unwrap();
            assert!(bundle_pos < asset_pos);
            assert!(asset_pos < engine_pos);
            assert!(engine_pos < state_pos);
            assert_eq!(args[bundle_pos + 1], powershell_compatible_path(bundle).to_string_lossy());
            assert_eq!(args[asset_pos + 1], powershell_compatible_path(asset).to_string_lossy());
            assert_eq!(args[engine_pos + 1], powershell_compatible_path(engine).to_string_lossy());
            assert_eq!(args[state_pos + 1], powershell_compatible_path(state).to_string_lossy());
        } else {
            let bundle_pos = args.iter().position(|a| a == "--bundle-root").unwrap();
            let asset_pos = args.iter().position(|a| a == "--asset-root").unwrap();
            let engine_pos = args.iter().position(|a| a == "--engine-dir").unwrap();
            let state_pos = args.iter().position(|a| a == "--state-root").unwrap();
            assert!(bundle_pos < asset_pos);
            assert!(asset_pos < engine_pos);
            assert!(engine_pos < state_pos);
            assert_eq!(args[bundle_pos + 1], powershell_compatible_path(bundle).to_string_lossy());
            assert_eq!(args[asset_pos + 1], powershell_compatible_path(asset).to_string_lossy());
            assert_eq!(args[engine_pos + 1], powershell_compatible_path(engine).to_string_lossy());
            assert_eq!(args[state_pos + 1], powershell_compatible_path(state).to_string_lossy());
        }
    }

    #[test]
    fn voxcpm2_runtime_root_ignores_override_in_release_semantics() {
        let fallback = std::path::PathBuf::from("expected-fallback");
        let result = voxcpm2_runtime_root_with(
            false,
            Some(std::ffi::OsString::from("custom-override")),
            Some(fallback.clone()),
        );
        assert_eq!(result, fallback);
    }

    #[test]
    fn voxcpm2_effective_gpu_prefers_explicit_choice() {
        let inventory = accelerator::AcceleratorInventory {
            status: accelerator::DetectionStatus::Detected,
            devices: vec![accelerator::AcceleratorDevice {
                accelerator: accelerator::AcceleratorApi::Vulkan,
                vendor: accelerator::HardwareVendor::Nvidia,
                name: Some("fixture".to_string()),
                provider_id: accelerator::ProviderScopedDeviceId {
                    provider: accelerator::AcceleratorApi::Vulkan,
                    kind: accelerator::DeviceIdKind::VulkanUuid,
                    value: "vulkan:uuid:fixture".to_string(),
                },
                total_vram_bytes: Some(8 * 1024 * 1024 * 1024),
                available_vram_bytes: Some(7 * 1024 * 1024 * 1024),
                info_source: accelerator::InformationSource::Vulkan,
                total_vram_source: Some(accelerator::InformationSource::Vulkan),
                available_vram_source: Some(accelerator::InformationSource::VulkanMemoryBudget),
                nvidia: Some(accelerator::NvidiaMetadata {
                    compatibility_index: Some(3),
                    name: Some("fixture".to_string()),
                    compute_capability: None,
                    driver_version: None,
                }),
                nvidia_info_source: Some(accelerator::InformationSource::NvidiaSmi),
            }],
            error_code: None,
        };
        assert_eq!(voxcpm2_effective_gpu(&inventory, Some(3)), Some(3));
    }
}

#[cfg(test)]
mod naia_theme_asset_tests {
    use super::*;

    fn test_adk(tag: &str) -> (tempfile::TempDir, String) {
        let tmp = tempfile::tempdir().expect("tempdir");
        let adk = tmp.path().join(tag);
        std::fs::create_dir_all(&adk).unwrap();
        let adk_string = adk.to_str().unwrap().to_string();
        (tmp, adk_string)
    }

    fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
        use std::io::Write as _;
        let mut cursor = std::io::Cursor::new(Vec::<u8>::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options = zip::write::SimpleFileOptions::default();
            for (name, data) in entries {
                writer.start_file(*name, options).unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    fn unique_tag(prefix: &str) -> String {
        format!(
            "{}-{}-{}",
            prefix,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        )
    }

    #[test]
    fn valid_nva_extracts_and_returns_stem() {
        let (_tmp, adk) = test_adk("nva-ok");
        let bytes = zip_bytes(&[
            ("manifest.json", br#"{"name": "malfoy"}"#),
            ("clips/idle.webm", b"fake-webm"),
        ]);
        let actual = import_naia_theme_nva(&adk, "avatar.nva", &bytes)
            .expect("valid nva imports");
        assert_eq!(actual, "avatar");
        assert!(std::path::PathBuf::from(&adk)
            .join("naia-settings")
            .join("nva-files")
            .join("avatar")
            .join("manifest.json")
            .exists());
    }

    #[test]
    fn absolute_and_parent_entries_rejected_with_empty_dest() {
        for (tag, entry_name) in [
            ("nva-abs", "/tmp/naia-evil-escape.txt"),
            ("nva-drive", "C:/Windows/evil-escape.txt"),
            ("nva-dotdot", "../evil-escape.txt"),
        ] {
            let (_tmp, adk) = test_adk(tag);
            let bytes = zip_bytes(&[
                ("manifest.json", br#"{"name": "x"}"#),
                (entry_name, b"evil"),
            ]);
            let result = import_naia_theme_nva(&adk, "avatar.nva", &bytes);
            assert!(
                result.is_err(),
                "unsafe entry {entry_name:?} must be rejected"
            );
            let dest = std::path::PathBuf::from(&adk)
                .join("naia-settings")
                .join("nva-files");
            let count = std::fs::read_dir(&dest).map(|r| r.count()).unwrap_or(0);
            assert_eq!(count, 0, "dest must stay empty for {entry_name:?}");
        }
        let outside = std::env::temp_dir().join(unique_tag("naia-evil-outside"));
        assert!(
            !outside.exists(),
            "nothing may be written outside the destination"
        );
    }

    #[test]
    fn traversal_filenames_rejected_for_all_kinds() {
        let (_tmp, adk) = test_adk("names");
        let good_nva = zip_bytes(&[("manifest.json", br#"{"name": "x"}"#)]);
        for bad in [
            "../evil.nva",
            "a/b.nva",
            "a\\b.nva",
            "",
            "x\u{0}y.nva",
            "/abs.nva",
        ] {
            assert!(
                import_naia_theme_nva(&adk, bad, &good_nva).is_err(),
                "nva filename {bad:?} must be rejected"
            );
            assert!(
                import_naia_theme_background(&adk, bad, b"data").is_err(),
                "background filename {bad:?} must be rejected"
            );
            assert!(
                import_naia_theme_voice_ref(&adk, bad, b"data").is_err(),
                "voice-ref filename {bad:?} must be rejected"
            );
            assert!(
                read_naia_theme_voice_ref_bytes(&adk, bad).is_err(),
                "voice-ref read {bad:?} must be rejected"
            );
        }
        assert!(import_naia_theme_nva(&adk, "avatar.mp4", &good_nva).is_err());
        assert!(import_naia_theme_background(&adk, "bg.txt", b"data").is_err());
        assert!(import_naia_theme_voice_ref(&adk, "ref.txt", b"data").is_err());
    }

    #[test]
    fn same_name_background_keeps_existing_bytes_and_returns_suffixed_name() {
        let (_tmp, adk) = test_adk("bg-dedupe");
        let first =
            import_naia_theme_background(&adk, "bg.mp4", b"original-bytes")
                .expect("first background imports");
        assert_eq!(first, "bg.mp4");
        let second = import_naia_theme_background(&adk, "bg.mp4", b"new-bytes")
            .expect("second background imports");
        assert_eq!(second, "bg_1.mp4");
        let dir = std::path::PathBuf::from(&adk)
            .join("naia-settings")
            .join("background");
        assert_eq!(
            std::fs::read(dir.join("bg.mp4")).unwrap(),
            b"original-bytes"
        );
        assert_eq!(
            std::fs::read(dir.join("bg_1.mp4")).unwrap(),
            b"new-bytes"
        );
    }

    #[test]
    fn voice_ref_never_touches_user_recording_and_reads_back() {
        let (_tmp, adk) = test_adk("voice-isolation");
        let user_ref = std::path::PathBuf::from(&adk)
            .join("naia-settings")
            .join("voice")
            .join("ref-audio.wav");
        std::fs::create_dir_all(user_ref.parent().unwrap()).unwrap();
        std::fs::write(&user_ref, b"user-recording-sentinel").unwrap();

        let actual =
            import_naia_theme_voice_ref(&adk, "theme-voice.wav", b"theme-bytes")
                .expect("voice-ref imports");
        assert_eq!(actual, "theme-voice.wav");
        assert_eq!(
            std::fs::read(&user_ref).unwrap(),
            b"user-recording-sentinel",
            "user recording must be byte-identical after theme import"
        );
        let back = read_naia_theme_voice_ref_bytes(&adk, &actual)
            .expect("voice-ref reads back");
        assert_eq!(back, b"theme-bytes");
        assert!(read_naia_theme_voice_ref_bytes(&adk, "../escape.wav").is_err());
        assert!(read_naia_theme_voice_ref_bytes(&adk, "missing.wav").is_err());
    }
}
