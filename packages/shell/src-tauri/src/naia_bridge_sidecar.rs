//! `naia-bridge` embedded sidecar launcher and lifecycle manager [M8, H6].

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::distribution::Channel;

pub const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SidecarReadyPayload {
    pub r#type: String,
    pub host: String,
    pub port: u16,
    #[serde(rename = "pairingCode")]
    pub pairing_code: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SidecarStateSnapshot {
    pub running: bool,
    pub mode: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub pairing_code: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug)]
pub struct SidecarLaunchConfig {
    pub channel: Channel,
    pub node_bin: String,
    pub entry_script: String,
    pub state_dir: String,
    pub ready_timeout: Duration,
}

pub fn parse_ready_json(_line: &str) -> Result<SidecarReadyPayload, String> {
    Err("not implemented".to_string())
}

#[derive(Default)]
pub struct NaiaBridgeSidecarManager;

impl NaiaBridgeSidecarManager {
    pub fn new() -> Self {
        Self
    }

    pub fn start(&mut self, _cfg: SidecarLaunchConfig) -> Result<SidecarStateSnapshot, String> {
        Err("not implemented".to_string())
    }

    pub fn stop(&mut self) -> Result<(), String> {
        Ok(())
    }

    pub fn status(&mut self, _channel: Channel) -> SidecarStateSnapshot {
        SidecarStateSnapshot {
            running: false,
            mode: "stopped".to_string(),
            host: None,
            port: None,
            pairing_code: None,
            error: None,
        }
    }

    pub fn active_pid(&self) -> Option<u32> {
        None
    }
}

impl Drop for NaiaBridgeSidecarManager {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

pub fn stop_global_sidecar() {}

#[tauri::command]
pub fn naia_bridge_sidecar_status() -> SidecarStateSnapshot {
    SidecarStateSnapshot {
        running: false,
        mode: "stopped".to_string(),
        host: None,
        port: None,
        pairing_code: None,
        error: None,
    }
}

#[tauri::command]
pub fn naia_bridge_sidecar_start(
    _node_bin: Option<String>,
    _entry_script: Option<String>,
    _state_dir: Option<String>,
) -> Result<SidecarStateSnapshot, String> {
    Err("not implemented".to_string())
}

#[tauri::command]
pub fn naia_bridge_sidecar_stop() -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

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

        // Second start() must be idempotent (no duplicate spawn, same port and PID).
        let second = mgr.start(cfg).expect("idempotent start must succeed");
        assert!(second.running);
        assert_eq!(second.port, Some(port));
        assert_eq!(mgr.active_pid(), Some(first_pid));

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
}
