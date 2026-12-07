//! 배포 경로 판정 (#727).
//!
//! Steam 은 앱 안에서 외부 결제 페이지로 보내는 것을 허용하지 않으므로, Steam 판
//! 셸은 크레딧 충전 버튼과 naia.land 결제 링크를 숨겨야 한다. Steam 데포는 NSIS
//! 설치본과 같은 실행 파일이라, 두 가지 신호로 구분한다.
//!
//! 1. 표시 파일: `prepare-steam-depot.mjs` 가 설치 폴더 최상위(실행 파일 옆)에
//!    [`MARKER_FILE`] 을 쓴다. 내용은 [`MARKER_CONTENT`]. 데포 해시 목록에 포함된다.
//! 2. 보조: Steam 이 실행할 때 넣는 환경 변수 `SteamAppId` 가 [`STEAM_APP_ID`] 와 같다.
//!
//! 판정 논리는 파일·환경 입력을 받는 순수 함수로 두어 단독으로 시험한다.

use std::path::Path;

pub const MARKER_FILE: &str = "naia-distribution.txt";
pub const MARKER_CONTENT: &str = "steam";
pub const MARKER_CONTENT_MSIX: &str = "msix";
pub const MARKER_CONTENT_MAS: &str = "mas";
pub const STEAM_APP_ID: &str = "5354630";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Standard,
    Steam,
    Msix,
    MacAppStore,
    Unknown,
}

impl Channel {
    pub fn as_str(self) -> &'static str {
        match self {
            Channel::Standard => "standard",
            Channel::Steam => "steam",
            Channel::Msix => "msix",
            Channel::MacAppStore => "mas",
            Channel::Unknown => "unknown",
        }
    }

    /// Whether this distribution channel may spawn the embedded `naia-bridge`
    /// sidecar process [H6, PRD §9.2].
    ///
    /// macOS App Store (MAS) enforces App Sandbox restrictions against spawning
    /// unsigned external CLIs, so MAS connects to a user-launched `naia-bridge`
    /// over loopback instead. `Unknown` defaults to `false` (fail-closed).
    pub fn supports_embedded_naia_bridge(self) -> bool {
        matches!(self, Channel::Standard | Channel::Steam | Channel::Msix)
    }

    /// Whether this distribution channel uses the built-in Tauri updater [H6].
    ///
    /// Store channels (MSIX, Steam, MAS) rely on store-managed updates.
    pub fn supports_builtin_updater(self) -> bool {
        matches!(self, Channel::Standard)
    }

    /// Whether this distribution channel may bind the local OAuth loopback callback server
    /// (`127.0.0.1:18792`) [R20-H1].
    ///
    /// Mac App Store App Sandbox omits `com.apple.security.network.server`, so binding a
    /// loopback HTTP listener fails with `EPERM`; MAS relies on `naia://` deep-links instead.
    pub fn allows_oauth_loopback_server(self) -> bool {
        !matches!(self, Channel::MacAppStore)
    }

    /// Whether this distribution channel may spawn embedded native sidecars
    /// (`naia-agent` core, YouTube BGM sidecar, `ego-host` reaper) [R5-C1, R10-C1].
    ///
    /// MAS uses the in-WebView Web+Bridge agent core and excludes bundled Node/sidecar binaries.
    pub fn allows_embedded_agent_and_bgm(self) -> bool {
        !matches!(self, Channel::MacAppStore)
    }

    /// Whether this distribution channel may spawn external OS keychain CLIs
    /// (`/usr/bin/security`, `secret-tool`, PowerShell) for `write_agent_key` / `remove_agent_key` [R16-H3].
    ///
    /// MAS App Sandbox forbids spawning `/usr/bin/security`; credentials use `secure_store_set` + `creds_update`.
    pub fn allows_keychain_cli_spawn(self) -> bool {
        !matches!(self, Channel::MacAppStore)
    }
}

/// `install_dir` 아래 표시 파일이 있거나 `steam_app_id_env` 가 Steam App ID 면 해당 채널 판정.
pub fn detect_channel(install_dir: Option<&Path>, steam_app_id_env: Option<&str>) -> Channel {
    if steam_app_id_env.map(str::trim) == Some(STEAM_APP_ID) {
        return Channel::Steam;
    }

    let dir = match install_dir {
        Some(d) => d,
        None => return Channel::Unknown,
    };

    match std::fs::metadata(dir) {
        Ok(meta) if meta.is_dir() => {}
        _ => return Channel::Unknown,
    }

    let marker = dir.join(MARKER_FILE);
    match std::fs::symlink_metadata(&marker) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Channel::Standard,
        Ok(_) => match std::fs::read_to_string(&marker) {
            Ok(text) => {
                let value = text.trim();
                if value.eq_ignore_ascii_case(MARKER_CONTENT) {
                    Channel::Steam
                } else if value.eq_ignore_ascii_case(MARKER_CONTENT_MSIX) {
                    Channel::Msix
                } else if value.eq_ignore_ascii_case(MARKER_CONTENT_MAS) {
                    Channel::MacAppStore
                } else {
                    Channel::Unknown
                }
            }
            Err(_) => Channel::Unknown,
        },
        Err(_) => Channel::Unknown,
    }
}

#[cfg(test)]
#[derive(Clone, Debug)]
pub struct TestDistributionInputs {
    pub exe_path: Option<std::path::PathBuf>,
    pub steam_app_id: Option<String>,
}

#[cfg(test)]
thread_local! {
    static TEST_INPUTS: std::cell::RefCell<Option<TestDistributionInputs>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub struct DistributionTestGuard {
    prev: Option<TestDistributionInputs>,
}

#[cfg(test)]
impl Drop for DistributionTestGuard {
    fn drop(&mut self) {
        TEST_INPUTS.with(|cell| {
            *cell.borrow_mut() = self.prev.take();
        });
    }
}

#[cfg(test)]
pub fn set_test_distribution_inputs(
    exe_path: Option<std::path::PathBuf>,
    steam_app_id: Option<String>,
) -> DistributionTestGuard {
    TEST_INPUTS.with(|cell| {
        let prev = cell.borrow_mut().replace(TestDistributionInputs {
            exe_path,
            steam_app_id,
        });
        DistributionTestGuard { prev }
    })
}

pub fn collect_distribution_inputs() -> (Option<std::path::PathBuf>, Option<String>) {
    #[cfg(test)]
    {
        if let Some(inputs) = TEST_INPUTS.with(|cell| cell.borrow().clone()) {
            return (inputs.exe_path, inputs.steam_app_id);
        }
    }
    (std::env::current_exe().ok(), std::env::var("SteamAppId").ok())
}

/// 컴파일 타임 빌드 채널(`NAIA_BUILD_CHANNEL`)과 런타임 신호(`SteamAppId`,
/// `naia-distribution.txt`)를 결합해 배포 채널을 판정한다 [R6-C1].
///
/// 스토어 전용 빌드(`mas`, `msstore`/`msix`, `steam`)는 `naia-distribution.txt`가
/// 누락되더라도 `Channel::Standard`로 폴백하지 않는다.
/// `direct`/`standard` 빌드는 Steam 데포 재패키징 시 런타임 표지(`naia-distribution.txt`
/// 또는 `SteamAppId`)로 `Channel::Steam` 승격을 허용한다.
pub fn detect_channel_from_inputs(
    install_dir: Option<&Path>,
    steam_app_id_env: Option<&str>,
    build_channel: Option<&str>,
) -> Channel {
    if let Some(raw) = build_channel.map(str::trim).filter(|s| !s.is_empty()) {
        if raw.eq_ignore_ascii_case("mas") {
            return Channel::MacAppStore;
        }
        if raw.eq_ignore_ascii_case("msstore") || raw.eq_ignore_ascii_case("msix") {
            return Channel::Msix;
        }
        if raw.eq_ignore_ascii_case("steam") {
            return Channel::Steam;
        }
        if !raw.eq_ignore_ascii_case("standard") && !raw.eq_ignore_ascii_case("direct") {
            return Channel::Unknown;
        }
    }
    detect_channel(install_dir, steam_app_id_env)
}

pub fn detect_current_channel() -> Channel {
    let (exe_path, env) = collect_distribution_inputs();
    let install_dir = exe_path.as_deref().and_then(Path::parent);
    detect_channel_from_inputs(
        install_dir,
        env.as_deref(),
        option_env!("NAIA_BUILD_CHANNEL"),
    )
}

pub fn current_channel_supports_builtin_updater() -> bool {
    detect_current_channel().supports_builtin_updater()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "naia-distribution-{}-{}-{}",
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

    #[test]
    fn marker_file_present_is_steam() {
        let dir = temp_dir("present");
        std::fs::write(dir.join(MARKER_FILE), "steam\n").unwrap();
        assert_eq!(detect_channel(Some(&dir), None), Channel::Steam);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn marker_file_absent_in_valid_dir_is_standard() {
        let dir = temp_dir("absent");
        assert_eq!(detect_channel(Some(&dir), None), Channel::Standard);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn marker_with_other_content_is_unknown() {
        let dir = temp_dir("other");
        std::fs::write(dir.join(MARKER_FILE), "nsis").unwrap();
        assert_eq!(detect_channel(Some(&dir), None), Channel::Unknown);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn marker_read_error_is_unknown() {
        let dir = temp_dir("read_err");
        std::fs::create_dir_all(dir.join(MARKER_FILE)).unwrap(); // directory causes read_to_string error
        assert_eq!(detect_channel(Some(&dir), None), Channel::Unknown);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn none_install_dir_is_unknown() {
        assert_eq!(detect_channel(None, None), Channel::Unknown);
    }

    #[test]
    fn nonexistent_install_dir_is_unknown() {
        let dir = temp_dir("nonexistent");
        let non_dir = dir.join("not_created");
        assert_eq!(detect_channel(Some(&non_dir), None), Channel::Unknown);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn steam_app_id_env_is_fallback() {
        let dir = temp_dir("env");
        assert_eq!(detect_channel(Some(&dir), Some("5354630")), Channel::Steam);
        assert_eq!(detect_channel(Some(&dir), Some(" 5354630 ")), Channel::Steam);
        assert_eq!(detect_channel(None, Some("5354630")), Channel::Steam);
        assert_eq!(detect_channel(Some(&dir), Some("480")), Channel::Standard);
        assert_eq!(detect_channel(Some(&dir), Some("")), Channel::Standard);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn broken_symlink_marker_is_unknown() {
        let dir = temp_dir("broken_symlink");
        let non_target = dir.join("nonexistent_target_file");
        let marker = dir.join(MARKER_FILE);
        std::os::unix::fs::symlink(&non_target, &marker).unwrap();
        assert_eq!(detect_channel(Some(&dir), None), Channel::Unknown);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn native_ipc_channel_strings_match_each_case() {
        let dir = temp_dir("ipc_cases");

        // Case 1: 표지 steam -> "steam"
        let steam_dir = dir.join("steam");
        std::fs::create_dir_all(&steam_dir).unwrap();
        std::fs::write(steam_dir.join(MARKER_FILE), "steam").unwrap();
        assert_eq!(detect_channel(Some(&steam_dir), None).as_str(), "steam");

        // Case 2: 정상 부재 -> "standard"
        let standard_dir = dir.join("standard");
        std::fs::create_dir_all(&standard_dir).unwrap();
        assert_eq!(detect_channel(Some(&standard_dir), None).as_str(), "standard");

        // Case 3: 손상 링크 (unix) -> "unknown"
        #[cfg(unix)]
        {
            let broken_dir = dir.join("broken");
            std::fs::create_dir_all(&broken_dir).unwrap();
            let non_target = broken_dir.join("missing_target");
            std::os::unix::fs::symlink(&non_target, broken_dir.join(MARKER_FILE)).unwrap();
            assert_eq!(detect_channel(Some(&broken_dir), None).as_str(), "unknown");
        }

        // Case 4: 읽기 오류 (디렉터리 표지) -> "unknown"
        let err_dir = dir.join("read_err");
        std::fs::create_dir_all(err_dir.join(MARKER_FILE)).unwrap();
        assert_eq!(detect_channel(Some(&err_dir), None).as_str(), "unknown");

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn marker_file_msix_and_mas_detected() {
        let msix_dir = temp_dir("msix");
        std::fs::write(msix_dir.join(MARKER_FILE), "msix\n").unwrap();
        assert_eq!(detect_channel(Some(&msix_dir), None), Channel::Msix);
        assert_eq!(Channel::Msix.as_str(), "msix");
        std::fs::remove_dir_all(&msix_dir).unwrap();

        let mas_dir = temp_dir("mas");
        std::fs::write(mas_dir.join(MARKER_FILE), "MAS\n").unwrap();
        assert_eq!(detect_channel(Some(&mas_dir), None), Channel::MacAppStore);
        assert_eq!(Channel::MacAppStore.as_str(), "mas");
        std::fs::remove_dir_all(&mas_dir).unwrap();
    }

    #[test]
    fn channel_embedded_naia_bridge_support_matrix() {
        assert!(Channel::Standard.supports_embedded_naia_bridge());
        assert!(Channel::Steam.supports_embedded_naia_bridge());
        assert!(Channel::Msix.supports_embedded_naia_bridge());
        assert!(!Channel::MacAppStore.supports_embedded_naia_bridge());
        assert!(!Channel::Unknown.supports_embedded_naia_bridge());
    }

    #[test]
    fn channel_builtin_updater_support_matrix() {
        assert!(Channel::Standard.supports_builtin_updater());
        assert!(!Channel::Steam.supports_builtin_updater());
        assert!(!Channel::Msix.supports_builtin_updater());
        assert!(!Channel::MacAppStore.supports_builtin_updater());
        assert!(!Channel::Unknown.supports_builtin_updater());
    }

    #[test]
    fn channel_mas_app_sandbox_restriction_matrix() {
        for allowed in [Channel::Standard, Channel::Steam, Channel::Msix, Channel::Unknown] {
            assert!(allowed.allows_oauth_loopback_server());
            assert!(allowed.allows_embedded_agent_and_bgm());
            assert!(allowed.allows_keychain_cli_spawn());
        }
        assert!(!Channel::MacAppStore.allows_oauth_loopback_server());
        assert!(!Channel::MacAppStore.allows_embedded_agent_and_bgm());
        assert!(!Channel::MacAppStore.allows_keychain_cli_spawn());
    }

    #[test]
    fn current_channel_supports_builtin_updater_by_channel() {
        let dir = temp_dir("builtin_updater");

        // standard (no marker) -> true
        {
            let sub = dir.join("standard");
            std::fs::create_dir_all(&sub).unwrap();
            let _guard = set_test_distribution_inputs(Some(sub.join("naia-shell")), None);
            assert!(current_channel_supports_builtin_updater());
        }

        // msix -> false
        {
            let sub = dir.join("msix");
            std::fs::create_dir_all(&sub).unwrap();
            std::fs::write(sub.join(MARKER_FILE), "msix\n").unwrap();
            let _guard = set_test_distribution_inputs(Some(sub.join("naia-shell")), None);
            assert!(!current_channel_supports_builtin_updater());
        }

        // steam -> false
        {
            let sub = dir.join("steam");
            std::fs::create_dir_all(&sub).unwrap();
            std::fs::write(sub.join(MARKER_FILE), "steam\n").unwrap();
            let _guard = set_test_distribution_inputs(Some(sub.join("naia-shell")), None);
            assert!(!current_channel_supports_builtin_updater());
        }

        // mas -> false
        {
            let sub = dir.join("mas");
            std::fs::create_dir_all(&sub).unwrap();
            std::fs::write(sub.join(MARKER_FILE), "mas\n").unwrap();
            let _guard = set_test_distribution_inputs(Some(sub.join("naia-shell")), None);
            assert!(!current_channel_supports_builtin_updater());
        }

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn detect_channel_from_inputs_honors_compile_time_build_channel() {
        let dir = temp_dir("build_channel");

        // Compile-time MAS must not fall back to Standard when marker file is absent
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, Some("mas")),
            Channel::MacAppStore
        );
        assert_eq!(
            detect_channel_from_inputs(None, None, Some(" MAS ")),
            Channel::MacAppStore
        );

        // Compile-time MSIX / msstore must not fall back to Standard when marker file is absent
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, Some("msix")),
            Channel::Msix
        );
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, Some("msstore")),
            Channel::Msix
        );
        assert_eq!(
            detect_channel_from_inputs(None, None, Some("MSIX")),
            Channel::Msix
        );

        // Compile-time Steam
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, Some("steam")),
            Channel::Steam
        );

        // Compile-time direct / standard falls through to runtime detection
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, Some("direct")),
            Channel::Standard
        );
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, Some("standard")),
            Channel::Standard
        );
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), Some(STEAM_APP_ID), Some("direct")),
            Channel::Steam
        );

        // None build_channel behaves identically to runtime detect_channel
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, None),
            Channel::Standard
        );
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), Some(STEAM_APP_ID), None),
            Channel::Steam
        );

        // Unknown non-empty build_channel fails closed
        assert_eq!(
            detect_channel_from_inputs(Some(&dir), None, Some("bogus")),
            Channel::Unknown
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
