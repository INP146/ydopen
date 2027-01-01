//! Single source of truth for Ydopen system service configurations (`ssh`, `usbAdb`,
//! `appWhitelistGuard`) and systemd-style desired-state transitions.
//!
//! Each managed service unit has two authoritative configuration bits:
//! - `enabled` (persisted in `/userdisk/ydopen/config/services.json`): whether the unit is
//!   enabled as a persistent system service (auto-started and supervised on every cold boot).
//! - `active` (stored in `/run/ydopen/services-runtime.json` across agent hot-restarts, reset
//!   to `enabled` on cold boot): whether the unit should be running right now.
//!
//! Both UI switches and actual OS processes/configfs state reconcile toward these values:
//! external disruptions (such as stock `sshd_service` running `killall sshd`, or USB cable
//! plug/unplug events) never mutate `enabled` or `active`.

use crate::paths::{
    DEFAULT_AGENT_PORT, LEGACY_ADB_AUTOSTART_FILE, LEGACY_SSH_AUTOSTART_FILE,
    PERSISTENT_SERVICES_FILE, RUNTIME_DIR,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceUnitId {
    Ssh,
    UsbAdb,
    AppWhitelistGuard,
}

/// Systemd-style service unit operations:
/// - `Start` (`service start`): sets `active = true` without changing `enabled`.
/// - `Stop` (`service stop`): sets `active = false` (pausing supervision and stopping the live
///   service) while keeping `enabled` intact so a subsequent cold boot still auto-starts it.
/// - `EnableService` (`systemctl enable --now`): sets `enabled = true` and `active = true`.
/// - `DisableService` (`systemctl disable`): sets `enabled = false` while leaving `active` as-is
///   so turning off boot autostart never abruptly drops an active SSH/ADB session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceUnitOp {
    Start,
    Stop,
    EnableService,
    DisableService,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnitPersistentConfig {
    pub enabled: bool,
}

fn default_enabled_unit() -> UnitPersistentConfig {
    UnitPersistentConfig { enabled: true }
}

fn default_active_unit() -> UnitRuntimeDesired {
    UnitRuntimeDesired { active: true }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistentServicesConfig {
    pub schema: u32,
    pub ssh: UnitPersistentConfig,
    pub usb_adb: UnitPersistentConfig,
    #[serde(default = "default_enabled_unit")]
    pub app_whitelist_guard: UnitPersistentConfig,
}

impl Default for PersistentServicesConfig {
    fn default() -> Self {
        // Rescue-safe defaults: if `/userdisk` fails to mount or is corrupted, keep both
        // OpenSSH and USB ADB enabled so the device never locks the user out, and protect
        // user-installed miniapps from stock launcher cloud-whitelist auto-removal.
        Self {
            schema: 1,
            ssh: UnitPersistentConfig { enabled: true },
            usb_adb: UnitPersistentConfig { enabled: true },
            app_whitelist_guard: UnitPersistentConfig { enabled: true },
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnitRuntimeDesired {
    pub active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeServicesState {
    pub schema: u32,
    pub ssh: UnitRuntimeDesired,
    pub usb_adb: UnitRuntimeDesired,
    #[serde(default = "default_active_unit")]
    pub app_whitelist_guard: UnitRuntimeDesired,
}

impl RuntimeServicesState {
    pub fn from_persistent_boot_defaults(cfg: &PersistentServicesConfig) -> Self {
        Self {
            schema: 1,
            ssh: UnitRuntimeDesired {
                active: cfg.ssh.enabled,
            },
            usb_adb: UnitRuntimeDesired {
                active: cfg.usb_adb.enabled,
            },
            app_whitelist_guard: UnitRuntimeDesired {
                active: cfg.app_whitelist_guard.enabled,
            },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UnitSnapshot {
    pub enabled: bool,
    pub active: bool,
}

#[derive(Clone, Debug)]
pub struct ServicesStorePaths {
    pub persistent_file: PathBuf,
    pub legacy_ssh_autostart: PathBuf,
    pub legacy_adb_autostart: PathBuf,
    pub runtime_file: PathBuf,
}

impl ServicesStorePaths {
    pub fn for_listen_port(port: u16) -> Self {
        let runtime_file = if port == DEFAULT_AGENT_PORT {
            Path::new(RUNTIME_DIR).join("services-runtime.json")
        } else {
            std::env::temp_dir().join(format!("ydopen-services-runtime-{port}.json"))
        };
        Self {
            persistent_file: PathBuf::from(PERSISTENT_SERVICES_FILE),
            legacy_ssh_autostart: PathBuf::from(LEGACY_SSH_AUTOSTART_FILE),
            legacy_adb_autostart: PathBuf::from(LEGACY_ADB_AUTOSTART_FILE),
            runtime_file,
        }
    }
}

struct ServicesManagerState {
    paths: ServicesStorePaths,
    persistent: PersistentServicesConfig,
    runtime: RuntimeServicesState,
    last_ssh_error: Option<String>,
    last_usb_error: Option<String>,
    last_miniapp_guard_error: Option<String>,
}

static SERVICES_STATE: OnceLock<Mutex<ServicesManagerState>> = OnceLock::new();
/// Serializes actual daemon/configfs mutations across HTTP handlers and the background watchdog.
static RECONCILE_MUTEX: Mutex<()> = Mutex::new(());

pub fn lock_reconcile() -> std::sync::MutexGuard<'static, ()> {
    RECONCILE_MUTEX
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn apply_unit_transition(
    mut enabled: bool,
    mut active: bool,
    op: ServiceUnitOp,
) -> (bool, bool) {
    match op {
        ServiceUnitOp::Start => {
            active = true;
        }
        ServiceUnitOp::Stop => {
            active = false;
        }
        ServiceUnitOp::EnableService => {
            enabled = true;
            active = true;
        }
        ServiceUnitOp::DisableService => {
            enabled = false;
        }
    }
    (enabled, active)
}

fn read_legacy_flag(path: &Path, default_val: bool) -> Option<bool> {
    let raw = fs::read_to_string(path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if default_val {
        Some(trimmed != "0")
    } else {
        Some(trimmed == "1")
    }
}

fn write_file_atomic(path: &Path, bytes: &[u8], mode: u32) -> Result<(), String> {
    let Some(parent) = path.parent() else {
        return Err(format!("无效的目标路径：{}", path.display()));
    };
    fs::create_dir_all(parent).map_err(|e| format!("创建目录 {} 失败：{e}", parent.display()))?;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| String::from("state.json"));
    let tmp_path = parent.join(format!(".{file_name}.tmp-{}", std::process::id()));
    fs::write(&tmp_path, bytes).map_err(|e| format!("写入临时文件 {} 失败：{e}", tmp_path.display()))?;
    let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(mode));
    fs::rename(&tmp_path, path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("原子替换 {} 失败：{e}", path.display())
    })
}

pub fn load_or_migrate_persistent_config(paths: &ServicesStorePaths) -> PersistentServicesConfig {
    if let Ok(raw) = fs::read_to_string(&paths.persistent_file) {
        if let Ok(parsed) = serde_json::from_str::<PersistentServicesConfig>(&raw) {
            return parsed;
        }
    }

    let defaults = PersistentServicesConfig::default();
    let migrated = PersistentServicesConfig {
        schema: 1,
        ssh: UnitPersistentConfig {
            enabled: read_legacy_flag(&paths.legacy_ssh_autostart, defaults.ssh.enabled)
                .unwrap_or(defaults.ssh.enabled),
        },
        usb_adb: UnitPersistentConfig {
            enabled: read_legacy_flag(&paths.legacy_adb_autostart, defaults.usb_adb.enabled)
                .unwrap_or(defaults.usb_adb.enabled),
        },
        app_whitelist_guard: defaults.app_whitelist_guard,
    };

    // Best-effort migration write: must not fail boot when `/userdisk` is read-only or absent.
    let _ = persist_config_to_disk(paths, &migrated);
    migrated
}

pub fn persist_config_to_disk(
    paths: &ServicesStorePaths,
    cfg: &PersistentServicesConfig,
) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(cfg)
        .map_err(|e| format!("序列化系统服务配置失败：{e}"))?;
    write_file_atomic(&paths.persistent_file, &json, 0o600)?;

    // Keep legacy 1-byte flags mirrored so the read-only `/usr/bin/ydopen-agent` fallback
    // binary observes the exact same `enabled` settings if `/userdisk` agent ever rolls back.
    let _ = write_file_atomic(
        &paths.legacy_ssh_autostart,
        if cfg.ssh.enabled { b"1\n" } else { b"0\n" },
        0o600,
    );
    let _ = write_file_atomic(
        &paths.legacy_adb_autostart,
        if cfg.usb_adb.enabled { b"1\n" } else { b"0\n" },
        0o600,
    );
    Ok(())
}

pub fn load_or_init_runtime_state(
    paths: &ServicesStorePaths,
    persistent: &PersistentServicesConfig,
) -> RuntimeServicesState {
    if let Ok(raw) = fs::read_to_string(&paths.runtime_file) {
        if let Ok(parsed) = serde_json::from_str::<RuntimeServicesState>(&raw) {
            return parsed;
        }
    }
    let initial = RuntimeServicesState::from_persistent_boot_defaults(persistent);
    let _ = persist_runtime_to_disk(paths, &initial);
    initial
}

pub fn persist_runtime_to_disk(
    paths: &ServicesStorePaths,
    runtime: &RuntimeServicesState,
) -> Result<(), String> {
    let json =
        serde_json::to_vec_pretty(runtime).map_err(|e| format!("序列化运行期服务状态失败：{e}"))?;
    write_file_atomic(&paths.runtime_file, &json, 0o600)
}

fn state_mutex(port: u16) -> &'static Mutex<ServicesManagerState> {
    SERVICES_STATE.get_or_init(|| {
        let paths = ServicesStorePaths::for_listen_port(port);
        let persistent = load_or_migrate_persistent_config(&paths);
        let runtime = load_or_init_runtime_state(&paths, &persistent);
        Mutex::new(ServicesManagerState {
            paths,
            persistent,
            runtime,
            last_ssh_error: None,
            last_usb_error: None,
            last_miniapp_guard_error: None,
        })
    })
}

fn with_state<R>(f: impl FnOnce(&mut ServicesManagerState) -> R) -> R {
    let mutex = state_mutex(DEFAULT_AGENT_PORT);
    let mut guard = mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

/// Initializes the store for `listen_port`. Must be called at worker start before serving.
pub fn init_store_for_port(listen_port: u16) {
    let _ = state_mutex(listen_port);
}

pub fn get_unit_snapshot(unit: ServiceUnitId) -> UnitSnapshot {
    with_state(|st| match unit {
        ServiceUnitId::Ssh => UnitSnapshot {
            enabled: st.persistent.ssh.enabled,
            active: st.runtime.ssh.active,
        },
        ServiceUnitId::UsbAdb => UnitSnapshot {
            enabled: st.persistent.usb_adb.enabled,
            active: st.runtime.usb_adb.active,
        },
        ServiceUnitId::AppWhitelistGuard => UnitSnapshot {
            enabled: st.persistent.app_whitelist_guard.enabled,
            active: st.runtime.app_whitelist_guard.active,
        },
    })
}

pub fn mutate_unit(unit: ServiceUnitId, op: ServiceUnitOp) -> Result<UnitSnapshot, String> {
    with_state(|st| {
        let (cur_enabled, cur_active) = match unit {
            ServiceUnitId::Ssh => (st.persistent.ssh.enabled, st.runtime.ssh.active),
            ServiceUnitId::UsbAdb => (st.persistent.usb_adb.enabled, st.runtime.usb_adb.active),
            ServiceUnitId::AppWhitelistGuard => (
                st.persistent.app_whitelist_guard.enabled,
                st.runtime.app_whitelist_guard.active,
            ),
        };
        let (next_enabled, next_active) = apply_unit_transition(cur_enabled, cur_active, op);

        let mut next_persistent = st.persistent.clone();
        let mut next_runtime = st.runtime.clone();
        match unit {
            ServiceUnitId::Ssh => {
                next_persistent.ssh.enabled = next_enabled;
                next_runtime.ssh.active = next_active;
            }
            ServiceUnitId::UsbAdb => {
                next_persistent.usb_adb.enabled = next_enabled;
                next_runtime.usb_adb.active = next_active;
            }
            ServiceUnitId::AppWhitelistGuard => {
                next_persistent.app_whitelist_guard.enabled = next_enabled;
                next_runtime.app_whitelist_guard.active = next_active;
            }
        }

        if next_enabled != cur_enabled {
            persist_config_to_disk(&st.paths, &next_persistent)?;
        }
        let _ = persist_runtime_to_disk(&st.paths, &next_runtime);

        st.persistent = next_persistent;
        st.runtime = next_runtime;
        Ok(UnitSnapshot {
            enabled: next_enabled,
            active: next_active,
        })
    })
}

/// Updates `last_ssh_error` and returns `true` iff the error value changed (for log deduplication).
pub fn set_last_ssh_error(err: Option<String>) -> bool {
    with_state(|st| {
        let changed = st.last_ssh_error != err;
        st.last_ssh_error = err;
        changed
    })
}

pub fn get_last_ssh_error() -> Option<String> {
    with_state(|st| st.last_ssh_error.clone())
}

/// Updates `last_usb_error` and returns `true` iff the error value changed (for log deduplication).
pub fn set_last_usb_error(err: Option<String>) -> bool {
    with_state(|st| {
        let changed = st.last_usb_error != err;
        st.last_usb_error = err;
        changed
    })
}

pub fn get_last_usb_error() -> Option<String> {
    with_state(|st| st.last_usb_error.clone())
}

/// Updates `last_miniapp_guard_error` and returns `true` iff the error value changed.
pub fn set_last_miniapp_guard_error(err: Option<String>) -> bool {
    with_state(|st| {
        let changed = st.last_miniapp_guard_error != err;
        st.last_miniapp_guard_error = err;
        changed
    })
}

pub fn get_last_miniapp_guard_error() -> Option<String> {
    with_state(|st| st.last_miniapp_guard_error.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store_paths(tag: &str) -> (PathBuf, ServicesStorePaths) {
        let dir = std::env::temp_dir().join(format!(
            "ydopen-services-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let paths = ServicesStorePaths {
            persistent_file: dir.join("config/services.json"),
            legacy_ssh_autostart: dir.join("config/ssh/autostart"),
            legacy_adb_autostart: dir.join("config/usb/adb_autostart"),
            runtime_file: dir.join("run/services-runtime.json"),
        };
        (dir, paths)
    }

    #[test]
    fn systemd_style_transitions_preserve_boot_enablement_on_service_stop() {
        // When system service is enabled:
        // - `Stop` pauses supervision/service (`active = false`) but keeps `enabled = true` for next boot.
        // - `Start` resumes supervision/service (`active = true`).
        let (en, act) = apply_unit_transition(true, true, ServiceUnitOp::Stop);
        assert_eq!((en, act), (true, false));
        let (en, act) = apply_unit_transition(en, act, ServiceUnitOp::Start);
        assert_eq!((en, act), (true, true));

        // Disabling system service turns off boot autostart without killing an active session.
        let (en, act) = apply_unit_transition(true, true, ServiceUnitOp::DisableService);
        assert_eq!((en, act), (false, true));

        // While system service is disabled, Start/Stop solely control live `active` state.
        let (en, act) = apply_unit_transition(en, act, ServiceUnitOp::Stop);
        assert_eq!((en, act), (false, false));
        let (en, act) = apply_unit_transition(en, act, ServiceUnitOp::Start);
        assert_eq!((en, act), (false, true));

        // Enabling system service activates both persistent boot autostart and live supervision.
        let (en, act) = apply_unit_transition(false, false, ServiceUnitOp::EnableService);
        assert_eq!((en, act), (true, true));
    }

    #[test]
    fn migrates_legacy_autostart_flags_and_preserves_runtime_across_hot_restart() {
        let (dir, paths) = temp_store_paths("migrate");
        fs::create_dir_all(paths.legacy_ssh_autostart.parent().unwrap()).unwrap();
        fs::create_dir_all(paths.legacy_adb_autostart.parent().unwrap()).unwrap();
        fs::write(&paths.legacy_ssh_autostart, b"0\n").unwrap();
        fs::write(&paths.legacy_adb_autostart, b"1\n").unwrap();

        let cfg = load_or_migrate_persistent_config(&paths);
        assert!(!cfg.ssh.enabled);
        assert!(cfg.usb_adb.enabled);
        assert!(paths.persistent_file.exists());

        // Cold boot initializes `active = enabled`.
        let boot_rt = load_or_init_runtime_state(&paths, &cfg);
        assert!(!boot_rt.ssh.active);
        assert!(boot_rt.usb_adb.active);

        // User temporarily stops `usb_adb` (`service stop`) while keeping `enabled = true`.
        let mut paused_rt = boot_rt.clone();
        paused_rt.usb_adb.active = false;
        persist_runtime_to_disk(&paths, &paused_rt).unwrap();

        // Hot-restarting the agent reuses `/run/ydopen/services-runtime.json`.
        let hot_restart_rt = load_or_init_runtime_state(&paths, &cfg);
        assert!(!hot_restart_rt.usb_adb.active);

        // Cold reboot clears `/run/ydopen/`, so `usb_adb.active` returns to `enabled` (`true`).
        fs::remove_file(&paths.runtime_file).unwrap();
        let cold_reboot_rt = load_or_init_runtime_state(&paths, &cfg);
        assert!(cold_reboot_rt.usb_adb.active);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rescue_defaults_keep_ssh_and_usb_adb_enabled_when_storage_is_empty() {
        let (dir, paths) = temp_store_paths("rescue");
        let cfg = load_or_migrate_persistent_config(&paths);
        assert!(cfg.ssh.enabled);
        assert!(cfg.usb_adb.enabled);
        assert!(cfg.app_whitelist_guard.enabled);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn deserializing_config_without_app_whitelist_guard_defaults_to_enabled() {
        let (dir, paths) = temp_store_paths("default-guard");
        fs::create_dir_all(paths.persistent_file.parent().unwrap()).unwrap();
        fs::write(
            &paths.persistent_file,
            br#"{"schema":1,"ssh":{"enabled":true},"usbAdb":{"enabled":true}}"#,
        )
        .unwrap();
        let cfg = load_or_migrate_persistent_config(&paths);
        assert!(cfg.app_whitelist_guard.enabled);
        let rt = load_or_init_runtime_state(&paths, &cfg);
        assert!(rt.app_whitelist_guard.active);
        let _ = fs::remove_dir_all(dir);
    }
}
