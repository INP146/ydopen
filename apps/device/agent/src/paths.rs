//! Single source of truth for Ydopen device-side paths and listening defaults.
//!
//! Layout contract (must stay aligned with `docs/architecture.md` §4.1):
//! - Read-only rootfs (`/`): minimal boot trampoline (`S98ydopen-agent`), fallback
//!   `/usr/bin/ydopen-agent`, and `/etc/ydopen-release`.
//! - Persistent writable state (`/userdisk/ydopen/`): hot-updated binary, service configs,
//!   SSH host keys & `authorized_keys`, USB auth profile, and logs.
//! - Ephemeral runtime state (`/run/ydopen/`): runtime desired-state JSON, fallback `sshd_config`,
//!   PID files, temporary `.amr` uploads, screenshot buffers, and read-only slot probe mountpoint.

pub const DEFAULT_LISTEN_ADDR: &str = "127.0.0.1:19461";
pub const DEFAULT_AGENT_PORT: u16 = 19461;

pub const RUNTIME_DIR: &str = "/run/ydopen";
pub const OTA_CHECK_DIR: &str = "/run/ydopen/ota-check";

pub const USERDISK_ROOT: &str = "/userdisk";
pub const YDOPEN_DIR: &str = "/userdisk/ydopen";
pub const YDOPEN_BIN_DIR: &str = "/userdisk/ydopen/bin";
pub const USERDISK_AGENT_BIN: &str = "/userdisk/ydopen/bin/ydopen-agent";
pub const USERDISK_ADBD_BIN: &str = "/userdisk/ydopen/bin/ydopen-adbd";

pub const ROOTFS_FALLBACK_AGENT_BIN: &str = "/usr/bin/ydopen-agent";
pub const ROOTFS_FALLBACK_ADBD_BIN: &str = "/usr/bin/ydopen-adbd";
pub const YDOPEN_RELEASE_PATH: &str = "/etc/ydopen-release";
pub const YDOPEN_INIT_SCRIPT_PATH: &str = "/etc/init.d/S98ydopen-agent";

pub const PERSISTENT_SERVICES_FILE: &str = "/userdisk/ydopen/config/services.json";

pub const SSH_CONFIG_DIR: &str = "/userdisk/ydopen/config/ssh";
pub const LEGACY_SSH_AUTOSTART_FILE: &str = "/userdisk/ydopen/config/ssh/autostart";
pub const SSH_RUNTIME_FALLBACK_CONFIG_PATH: &str = "/run/ydopen/sshd_config.fallback";
pub const SSH_LEGACY_RO_FALLBACK_CONFIG_PATH: &str = "/etc/ydopen/sshd_config.fallback";

pub const ADB_CONFIG_DIR: &str = "/userdisk/ydopen/config/adb";
pub const ADB_AUTHORIZED_KEYS_FILE: &str = "/userdisk/ydopen/config/adb/adb_keys";
pub const ROOTFS_FALLBACK_ADB_KEYS_FILE: &str = "/etc/ydopen/adb_keys";

pub const USB_CONFIG_DIR: &str = "/userdisk/ydopen/config/usb";
pub const LEGACY_ADB_AUTOSTART_FILE: &str = "/userdisk/ydopen/config/usb/adb_autostart";

pub const LOGS_DIR: &str = "/userdisk/ydopen/logs";
pub const APPLOG_DIR: &str = "/userdata/applog";
pub const MINIAPP_PKG_ROOT: &str = "/userdisk/secondary/miniapp/data/mini_app/pkg";
pub const APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH: &str =
    "/userdata/.disable_app_whitelist_clean";
