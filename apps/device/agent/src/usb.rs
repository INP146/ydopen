use crate::logging;
use crate::paths::{
    ADB_AUTHORIZED_KEYS_FILE, ADB_CONFIG_DIR, ROOTFS_FALLBACK_ADBD_BIN,
    ROOTFS_FALLBACK_ADB_KEYS_FILE, USB_CONFIG_DIR, USERDISK_ADBD_BIN,
};
use crate::proc::{CommandDaemonExt, CommandTimeoutExt, ACTION_TIMEOUT, QUERY_TIMEOUT};
use crate::services::{self, ServiceUnitId, ServiceUnitOp};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

const TMP_USB_CONFIG: &str = "/tmp/.usb_config";
const LEGACY_STOCK_ADBD_PATH: &str = "/usr/bin/adbd";
const STOCK_MTP_SERVER_PATH: &str = "/usr/bin/mtp-server";

const CONFIGFS_GADGET_DIR: &str = "/sys/kernel/config/usb_gadget/youdao";
const CONFIGFS_CONFIG_DIR: &str = "/sys/kernel/config/usb_gadget/youdao/configs/b.1";
const CONFIGFS_FUNCTIONS_DIR: &str = "/sys/kernel/config/usb_gadget/youdao/functions";
const UDC_SYSFS_DIR: &str = "/sys/class/udc";
const USB_FFS_ADB_DIR: &str = "/dev/usb-ffs/adb";
const WATCHDOG_REBIND_COOLDOWN: Duration = Duration::from_secs(10);

static LAST_GADGET_REBIND_AT: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbServiceStatus {
    /// Authoritative persistent system-service config (`enabled` on cold boot + supervised).
    pub adb_enabled: bool,
    /// Authoritative live service switch (`service start/stop` desired state).
    pub adb_active: bool,
    /// Legacy alias of `adb_enabled`.
    pub adb_autostart: bool,
    /// Observed `ydopen-adbd` process state.
    pub adb_running: bool,
    /// Observed `/tmp/.usb_config` state.
    pub adb_enabled_in_config: bool,
    /// Observed physical USB VBUS / UDC attachment state.
    pub usb_attached: bool,
    /// True when observed USB ADB state has not yet converged to `adb_active`.
    pub adb_reconciling: bool,
    /// Number of currently authorized RSA-2048 ADB public keys (writable + read-only fallback).
    pub adb_keys_count: usize,
    pub last_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbAuthorizedKeyEntry {
    pub key: String,
    pub comment: String,
    pub source: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbAuthorizedKeysResponse {
    pub keys: Vec<AdbAuthorizedKeyEntry>,
    pub writable_path: String,
    pub fallback_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbKeysActionRequest {
    pub action: String,
    pub key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbActionRequest {
    pub action: String,
    pub enabled: Option<bool>,
}

impl UsbActionRequest {
    pub fn from_query(q: &HashMap<String, String>) -> Result<Self, String> {
        let action = q
            .get("action")
            .cloned()
            .ok_or_else(|| String::from("缺少 action 参数"))?;
        let enabled = q
            .get("enabled")
            .map(|v| matches!(v.as_str(), "1" | "true" | "yes"));
        Ok(Self { action, enabled })
    }
}

fn ensure_usb_dir() -> Result<(), String> {
    let dir = Path::new(USB_CONFIG_DIR);
    fs::create_dir_all(dir).map_err(|e| format!("创建 USB 配置目录失败：{e}"))?;
    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    Ok(())
}

fn is_executable_file(path: &Path) -> bool {
    fs::metadata(path)
        .map(|m| m.is_file() && (m.permissions().mode() & 0o111 != 0))
        .unwrap_or(false)
}

fn resolve_ydopen_adbd_with_paths(userdisk_bin: &Path, rootfs_bin: &Path) -> Option<PathBuf> {
    if is_executable_file(userdisk_bin) {
        return Some(userdisk_bin.to_path_buf());
    }
    if is_executable_file(rootfs_bin) {
        return Some(rootfs_bin.to_path_buf());
    }
    None
}

fn resolve_ydopen_adbd() -> Result<PathBuf, String> {
    resolve_ydopen_adbd_with_paths(
        Path::new(USERDISK_ADBD_BIN),
        Path::new(ROOTFS_FALLBACK_ADBD_BIN),
    )
    .ok_or_else(|| {
        format!("未找到可执行的 ydopen-adbd（检查 {USERDISK_ADBD_BIN} 或 {ROOTFS_FALLBACK_ADBD_BIN}）")
    })
}

fn normalize_adb_public_key_line(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err(String::from("ADB 公钥必须为非空单行文本"));
    }
    let mut parts = trimmed.split_whitespace();
    let b64 = parts
        .next()
        .ok_or_else(|| String::from("ADB 公钥缺少 Base64 主体"))?;
    // AOSP RSAPublicKey (524 bytes) encodes to ~700 base64 characters.
    if b64.len() < 128
        || !b64
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return Err(String::from(
            "无效的 ADB 公钥格式（需为标准 adbkey.pub Base64 内容）",
        ));
    }
    Ok(trimmed.to_string())
}

fn parse_adb_keys_from_file(path: &Path, source: &str) -> Vec<AdbAuthorizedKeyEntry> {
    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let key_body = parts.next().unwrap_or("");
        if key_body.len() < 128 {
            continue;
        }
        let comment = parts.next().unwrap_or("").trim().to_string();
        entries.push(AdbAuthorizedKeyEntry {
            key: trimmed.to_string(),
            comment,
            source: source.to_string(),
        });
    }
    entries
}

pub fn list_adb_keys_with_paths(writable: &Path, fallback: &Path) -> AdbAuthorizedKeysResponse {
    let mut keys = parse_adb_keys_from_file(writable, "userdisk");
    for entry in parse_adb_keys_from_file(fallback, "rootfs-fallback") {
        let body = entry.key.split_whitespace().next().unwrap_or("");
        if !keys
            .iter()
            .any(|existing| existing.key.split_whitespace().next() == Some(body))
        {
            keys.push(entry);
        }
    }
    AdbAuthorizedKeysResponse {
        keys,
        writable_path: writable.to_string_lossy().to_string(),
        fallback_path: fallback.to_string_lossy().to_string(),
    }
}

pub fn list_adb_keys() -> AdbAuthorizedKeysResponse {
    list_adb_keys_with_paths(
        Path::new(ADB_AUTHORIZED_KEYS_FILE),
        Path::new(ROOTFS_FALLBACK_ADB_KEYS_FILE),
    )
}

pub fn handle_adb_keys_action_with_paths(
    writable: &Path,
    fallback: &Path,
    req: AdbKeysActionRequest,
) -> Result<AdbAuthorizedKeysResponse, String> {
    if let Some(parent) = writable.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建 ADB 公钥目录失败：{e}"))?;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }

    let mut current_lines: Vec<String> = parse_adb_keys_from_file(writable, "userdisk")
        .into_iter()
        .map(|entry| entry.key)
        .collect();

    match req.action.as_str() {
        "add" => {
            let raw = req
                .key
                .as_deref()
                .ok_or_else(|| String::from("缺少 key 参数"))?;
            let normalized = normalize_adb_public_key_line(raw)?;
            let new_body = normalized.split_whitespace().next().unwrap_or("");
            if !current_lines
                .iter()
                .any(|line| line.split_whitespace().next() == Some(new_body))
            {
                current_lines.push(normalized);
            }
        }
        "remove" => {
            let raw = req
                .key
                .as_deref()
                .ok_or_else(|| String::from("缺少 key 参数"))?;
            let target_body = raw.trim().split_whitespace().next().unwrap_or("");
            current_lines.retain(|line| {
                line.trim() != raw.trim() && line.split_whitespace().next() != Some(target_body)
            });
        }
        other => return Err(format!("不支持的 ADB 公钥操作：{other}")),
    }

    let tmp_path = writable.with_extension(format!("tmp-{}", std::process::id()));
    let mut payload = current_lines.join("\n");
    if !payload.is_empty() {
        payload.push('\n');
    }
    fs::write(&tmp_path, payload.as_bytes())
        .map_err(|e| format!("写入临时 ADB 公钥文件失败：{e}"))?;
    let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    fs::rename(&tmp_path, writable).map_err(|e| format!("更新 ADB 公钥文件失败：{e}"))?;

    Ok(list_adb_keys_with_paths(writable, fallback))
}

pub fn handle_adb_keys_action(
    req: AdbKeysActionRequest,
) -> Result<AdbAuthorizedKeysResponse, String> {
    let _ = fs::create_dir_all(ADB_CONFIG_DIR);
    handle_adb_keys_action_with_paths(
        Path::new(ADB_AUTHORIZED_KEYS_FILE),
        Path::new(ROOTFS_FALLBACK_ADB_KEYS_FILE),
        req,
    )
}

fn has_device_usb_stack() -> bool {
    resolve_ydopen_adbd().is_ok()
        && (Path::new(CONFIGFS_GADGET_DIR).exists() || Path::new("/usr/bin/S98usbdevice").exists())
}

fn find_pids_by_exe_or_comm(target_exe: &str, target_comm: &str) -> Vec<u32> {
    let Ok(entries) = fs::read_dir("/proc") else {
        return Vec::new();
    };
    let self_pid = std::process::id();
    let target_exe_path = Path::new(target_exe);
    let mut pids = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid_str) = name.to_str() else {
            continue;
        };
        if !pid_str.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        if pid <= 1 || pid == self_pid {
            continue;
        }
        if let Ok(stat) = fs::read_to_string(entry.path().join("stat")) {
            if let Some(after) = stat.rsplit(')').next() {
                if after.trim_start().starts_with('Z') {
                    continue;
                }
            }
        }
        let exe_match = fs::read_link(entry.path().join("exe"))
            .map(|p| p == target_exe_path)
            .unwrap_or(false);
        let comm_match = fs::read_to_string(entry.path().join("comm"))
            .map(|c| c.trim() == target_comm)
            .unwrap_or(false);
        if exe_match || comm_match {
            pids.push(pid);
        }
    }
    pids
}

fn find_ydopen_adbd_pids() -> Vec<u32> {
    let mut pids = find_pids_by_exe_or_comm(USERDISK_ADBD_BIN, "ydopen-adbd");
    for extra in find_pids_by_exe_or_comm(ROOTFS_FALLBACK_ADBD_BIN, "ydopen-adbd") {
        if !pids.contains(&extra) {
            pids.push(extra);
        }
    }
    pids
}

fn is_adbd_running() -> bool {
    !find_ydopen_adbd_pids().is_empty()
}

fn terminate_all_adbd_processes() {
    terminate_processes(USERDISK_ADBD_BIN, "ydopen-adbd");
    terminate_processes(ROOTFS_FALLBACK_ADBD_BIN, "ydopen-adbd");
    // Also clean up any stray stock `adbd` holding `/dev/usb-ffs/adb` during boot or transition.
    terminate_processes(LEGACY_STOCK_ADBD_PATH, "adbd");
}

fn is_mtp_server_running() -> bool {
    !find_pids_by_exe_or_comm(STOCK_MTP_SERVER_PATH, "mtp-server").is_empty()
}

fn is_stock_usb_script_running() -> bool {
    let Ok(entries) = fs::read_dir("/proc") else {
        return false;
    };
    let self_pid = std::process::id();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid_str) = name.to_str() else {
            continue;
        };
        if !pid_str.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        if pid <= 1 || pid == self_pid {
            continue;
        }
        if let Ok(cmdline) = fs::read(entry.path().join("cmdline")) {
            let text = String::from_utf8_lossy(&cmdline);
            if text.contains("S98usbdevice") || text.contains("usbdevice_action.sh") {
                return true;
            }
        }
    }
    false
}

fn terminate_processes(target_exe: &str, target_comm: &str) {
    let initial = find_pids_by_exe_or_comm(target_exe, target_comm);
    if initial.is_empty() {
        return;
    }
    for &pid in &initial {
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGTERM);
        }
    }
    let term_deadline = Instant::now() + Duration::from_millis(250);
    while Instant::now() < term_deadline {
        if find_pids_by_exe_or_comm(target_exe, target_comm).is_empty() {
            return;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let remaining = find_pids_by_exe_or_comm(target_exe, target_comm);
    for &pid in &remaining {
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }
    }
    let kill_deadline = Instant::now() + Duration::from_millis(250);
    while Instant::now() < kill_deadline {
        if find_pids_by_exe_or_comm(target_exe, target_comm).is_empty() {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
}

fn first_udc_controller_name() -> Option<String> {
    let entries = fs::read_dir(UDC_SYSFS_DIR).ok()?;
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|s| !s.is_empty())
        .collect();
    names.sort();
    names.into_iter().next()
}

pub fn is_usb_cable_attached() -> bool {
    for path in [
        "/sys/class/power_supply/usb/online",
        "/sys/class/power_supply/usb/present",
    ] {
        if let Ok(val) = fs::read_to_string(path) {
            if val.trim() == "1" {
                return true;
            }
        }
    }
    if let Some(udc) = first_udc_controller_name() {
        let state_path = Path::new(UDC_SYSFS_DIR).join(udc).join("state");
        if let Ok(state) = fs::read_to_string(state_path) {
            let trimmed = state.trim();
            if !trimmed.is_empty() && trimmed != "not attached" {
                return true;
            }
        }
    }
    false
}

fn parse_tmp_usb_config_flags(raw: &str) -> (bool, bool) {
    let mut mtp = false;
    let mut adb = false;
    for line in raw.lines() {
        match line.trim() {
            "usb_mtp_en" => mtp = true,
            "usb_adb_en" => adb = true,
            _ => {}
        }
    }
    (mtp, adb)
}

fn is_adb_in_tmp_usb_config() -> bool {
    fs::read_to_string(TMP_USB_CONFIG)
        .map(|s| parse_tmp_usb_config_flags(&s).1)
        .unwrap_or(false)
}

fn ensure_tmp_usb_config(enable_adb: bool) -> Result<(), String> {
    let expected = if enable_adb {
        "usb_mtp_en\nusb_adb_en\n"
    } else {
        "usb_mtp_en\n"
    };
    if let Ok(existing) = fs::read_to_string(TMP_USB_CONFIG) {
        if existing == expected {
            return Ok(());
        }
    }
    fs::write(TMP_USB_CONFIG, expected.as_bytes())
        .map_err(|e| format!("写入 {TMP_USB_CONFIG} 失败：{e}"))
}

fn inspect_bound_gadget_functions() -> (bool, bool) {
    let Ok(entries) = fs::read_dir(CONFIGFS_CONFIG_DIR) else {
        return (false, false);
    };
    let mut mtp_bound = false;
    let mut adb_bound = false;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(target) = fs::read_link(&path) else {
            continue;
        };
        let Some(func_name) = target.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        match func_name {
            "mtp.gs0" => mtp_bound = true,
            "ffs.adb" => adb_bound = true,
            _ => {}
        }
    }
    (mtp_bound, adb_bound)
}

fn read_bound_udc_value() -> String {
    fs::read_to_string(Path::new(CONFIGFS_GADGET_DIR).join("UDC"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn is_udc_bound() -> bool {
    let val = read_bound_udc_value();
    !val.is_empty() && val != "none"
}

fn is_mountpoint_present_in_proc_mounts(mounts_text: &str, target_mountpoint: &str) -> bool {
    for line in mounts_text.lines() {
        let mut cols = line.split_whitespace();
        let _dev = cols.next();
        if cols.next() == Some(target_mountpoint) {
            return true;
        }
    }
    false
}

fn is_usb_ffs_adb_mounted() -> bool {
    fs::read_to_string("/proc/mounts")
        .map(|text| is_mountpoint_present_in_proc_mounts(&text, USB_FFS_ADB_DIR))
        .unwrap_or(false)
}

fn is_usb_gadget_converged(desired_adb_active: bool) -> bool {
    let cfg_ok = fs::read_to_string(TMP_USB_CONFIG)
        .map(|raw| {
            let (mtp, adb) = parse_tmp_usb_config_flags(&raw);
            mtp && adb == desired_adb_active
        })
        .unwrap_or(false);
    if !cfg_ok {
        return false;
    }
    if !has_device_usb_stack() {
        return true;
    }
    if !is_usb_cable_attached() {
        return if desired_adb_active {
            true
        } else {
            !is_adbd_running()
        };
    }

    if !Path::new(CONFIGFS_CONFIG_DIR).exists() {
        return false;
    }
    let (mtp_bound, adb_bound) = inspect_bound_gadget_functions();
    let udc_bound = is_udc_bound();
    let adbd_running = is_adbd_running();

    mtp_bound && adb_bound == desired_adb_active && udc_bound && adbd_running == desired_adb_active
}

fn start_background_daemon(bin: &str, shell_redirect_log: Option<&str>) -> Result<(), String> {
    let redirect = match shell_redirect_log {
        Some(log_path) => format!(">{log_path} 2>&1 </dev/null"),
        None => String::from(">/dev/null 2>&1 </dev/null"),
    };
    let script = format!(
        "(if command -v setsid >/dev/null 2>&1; then exec setsid {bin}; else exec nohup {bin}; fi) {redirect} &"
    );
    let status = Command::new("/bin/sh")
        .args(["-c", &script])
        .isolate_daemon_fds()
        .status_timeout(QUERY_TIMEOUT)
        .map_err(|e| format!("拉起 {bin} 失败：{e}"))?;
    if !status.success() {
        return Err(format!("拉起 {bin} 返回非零状态"));
    }
    Ok(())
}

/// Idempotently reconfigures the Linux ConfigFS USB gadget (`mtp` vs `mtp_adb`) and launches
/// `ydopen-adbd` with mandatory RSA-2048 public-key authentication.
fn reconfigure_usb_gadget(enable_adb: bool) -> Result<(), String> {
    ensure_tmp_usb_config(enable_adb)?;
    if !has_device_usb_stack() {
        return Ok(());
    }

    if !is_usb_cable_attached() {
        if !enable_adb {
            terminate_all_adbd_processes();
        }
        return Ok(());
    }

    if let Ok(mut guard) = LAST_GADGET_REBIND_AT.lock() {
        *guard = Some(Instant::now());
    }

    if !Path::new(CONFIGFS_CONFIG_DIR).exists() && Path::new("/usr/bin/S98usbdevice").exists() {
        let _ = Command::new("/usr/bin/S98usbdevice")
            .arg("start")
            .isolate_daemon_fds()
            .status_timeout(ACTION_TIMEOUT);
        if is_usb_gadget_converged(enable_adb) {
            return Ok(());
        }
    }

    if !Path::new(CONFIGFS_CONFIG_DIR).exists() {
        return Err(format!("ConfigFS 目录 {CONFIGFS_CONFIG_DIR} 未就绪"));
    }

    let udc_file = Path::new(CONFIGFS_GADGET_DIR).join("UDC");
    let was_udc_bound = is_udc_bound();
    if was_udc_bound {
        let _ = fs::write(&udc_file, b"\n");
        let unbind_deadline = Instant::now() + Duration::from_millis(500);
        while Instant::now() < unbind_deadline && is_udc_bound() {
            thread::sleep(Duration::from_millis(25));
        }
    }

    terminate_all_adbd_processes();
    terminate_processes(STOCK_MTP_SERVER_PATH, "mtp-server");

    if was_udc_bound {
        thread::sleep(Duration::from_millis(550));
    }

    if let Ok(entries) = fs::read_dir(CONFIGFS_CONFIG_DIR) {
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(meta) = fs::symlink_metadata(&path) {
                if meta.file_type().is_symlink() {
                    fs::remove_file(&path).map_err(|e| {
                        format!("清理旧 ConfigFS 绑定 {} 失败：{e}", path.display())
                    })?;
                }
            }
        }
    }
    if is_usb_ffs_adb_mounted() {
        let _ = Command::new("/bin/umount")
            .arg(USB_FFS_ADB_DIR)
            .output_timeout(QUERY_TIMEOUT);
    }

    let mtp_compat = Path::new(CONFIGFS_FUNCTIONS_DIR)
        .join("mtp.gs0/os_desc/interface.MTP/compatible_id");
    if mtp_compat.exists() {
        let _ = fs::write(&mtp_compat, b"MTP\n");
    }
    let os_desc_use = Path::new(CONFIGFS_GADGET_DIR).join("os_desc/use");
    if os_desc_use.exists() {
        let _ = fs::write(&os_desc_use, b"1\n");
    }

    let id_product = if enable_adb { "0x0011\n" } else { "0x0001\n" };
    fs::write(
        Path::new(CONFIGFS_GADGET_DIR).join("idProduct"),
        id_product.as_bytes(),
    )
    .map_err(|e| format!("写入 USB idProduct 失败：{e}"))?;

    let cfg_str = if enable_adb { "mtp_adb\n" } else { "mtp\n" };
    let cfg_str_file = Path::new(CONFIGFS_CONFIG_DIR).join("strings/0x409/configuration");
    if cfg_str_file.exists() {
        let _ = fs::write(&cfg_str_file, cfg_str.as_bytes());
    }

    let mtp_fn = Path::new(CONFIGFS_FUNCTIONS_DIR).join("mtp.gs0");
    let f1_link = Path::new(CONFIGFS_CONFIG_DIR).join("f1");
    symlink(&mtp_fn, &f1_link).map_err(|e| format!("绑定 ConfigFS mtp.gs0 失败：{e}"))?;

    if enable_adb {
        let adb_fn = Path::new(CONFIGFS_FUNCTIONS_DIR).join("ffs.adb");
        let f2_link = Path::new(CONFIGFS_CONFIG_DIR).join("f2");
        symlink(&adb_fn, &f2_link).map_err(|e| format!("绑定 ConfigFS ffs.adb 失败：{e}"))?;

        fs::create_dir_all(USB_FFS_ADB_DIR)
            .map_err(|e| format!("创建 {USB_FFS_ADB_DIR} 失败：{e}"))?;
        let _ = fs::set_permissions(USB_FFS_ADB_DIR, fs::Permissions::from_mode(0o770));
        if !is_usb_ffs_adb_mounted() {
            let out = Command::new("/bin/mount")
                .args([
                    "-o",
                    "uid=2000,gid=2000",
                    "-t",
                    "functionfs",
                    "adb",
                    USB_FFS_ADB_DIR,
                ])
                .output_timeout(QUERY_TIMEOUT)
                .map_err(|e| format!("挂载 functionfs 失败：{e}"))?;
            if !out.status.success() && !is_usb_ffs_adb_mounted() {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let detail = if stderr.is_empty() {
                    String::new()
                } else {
                    format!("（{stderr}）")
                };
                return Err(format!("挂载 /dev/usb-ffs/adb (functionfs) 失败{detail}"));
            }
        }

        let adbd_bin = resolve_ydopen_adbd()?;
        start_background_daemon(&adbd_bin.to_string_lossy(), None)?;
        let ep1_path = Path::new(USB_FFS_ADB_DIR).join("ep1");
        let ep2_path = Path::new(USB_FFS_ADB_DIR).join("ep2");
        let ep_deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < ep_deadline {
            if ep1_path.exists() && ep2_path.exists() && is_adbd_running() {
                break;
            }
            thread::sleep(Duration::from_millis(40));
        }
        thread::sleep(Duration::from_millis(450));
    }

    if is_usb_cable_attached() {
        if let Some(udc_name) = first_udc_controller_name() {
            fs::write(&udc_file, format!("{udc_name}\n").as_bytes())
                .map_err(|e| format!("绑定 UDC {udc_name} 失败：{e}"))?;
        }
        thread::sleep(Duration::from_millis(350));
        if Path::new(STOCK_MTP_SERVER_PATH).exists() && !is_mtp_server_running() {
            let _ = start_background_daemon(STOCK_MTP_SERVER_PATH, Some("/tmp/mtp.log"));
        }
    }

    Ok(())
}

/// Reconciles `/tmp/.usb_config` + ConfigFS USB gadget toward the authoritative `usb_adb` config.
/// Caller must hold `services::lock_reconcile()`.
pub fn reconcile_usb_units(force_immediate: bool) {
    let _ = ensure_usb_dir();

    let adb_unit = services::get_unit_snapshot(ServiceUnitId::UsbAdb);
    let _ = ensure_tmp_usb_config(adb_unit.active);

    if is_usb_gadget_converged(adb_unit.active) {
        if has_device_usb_stack()
            && is_usb_cable_attached()
            && is_udc_bound()
            && Path::new(STOCK_MTP_SERVER_PATH).exists()
            && !is_mtp_server_running()
        {
            let _ = start_background_daemon(STOCK_MTP_SERVER_PATH, Some("/tmp/mtp.log"));
        }
        let _ = services::set_last_usb_error(None);
        return;
    }

    if !force_immediate {
        if is_stock_usb_script_running() {
            return;
        }
        if let Ok(guard) = LAST_GADGET_REBIND_AT.lock() {
            if let Some(prev) = *guard {
                if prev.elapsed() < WATCHDOG_REBIND_COOLDOWN {
                    return;
                }
            }
        }
    }

    match reconfigure_usb_gadget(adb_unit.active) {
        Ok(()) => {
            if services::set_last_usb_error(None) {
                logging::info("usb", "USB Gadget 对账已恢复正常");
            }
        }
        Err(err) => {
            if services::set_last_usb_error(Some(err.clone())) {
                logging::error("usb", &format!("对账重配 USB Gadget 失败：{err}"));
            }
        }
    }
}

fn schedule_async_usb_reconcile() {
    thread::spawn(|| {
        // Flush HTTP response over `adb forward` before UDC unbinds/rebinds.
        thread::sleep(Duration::from_millis(250));
        let _guard = services::lock_reconcile();
        reconcile_usb_units(true);
    });
}

pub fn get_usb_status() -> UsbServiceStatus {
    let _ = ensure_usb_dir();
    let adb_unit = services::get_unit_snapshot(ServiceUnitId::UsbAdb);

    let adb_running = is_adbd_running();
    let adb_enabled_in_config = is_adb_in_tmp_usb_config();
    let usb_attached = is_usb_cable_attached();
    let adb_reconciling = has_device_usb_stack() && !is_usb_gadget_converged(adb_unit.active);
    let adb_keys_count = list_adb_keys().keys.len();

    UsbServiceStatus {
        adb_enabled: adb_unit.enabled,
        adb_active: adb_unit.active,
        adb_autostart: adb_unit.enabled,
        adb_running,
        adb_enabled_in_config,
        usb_attached,
        adb_reconciling,
        adb_keys_count,
        last_error: services::get_last_usb_error(),
    }
}

pub fn handle_usb_action(req: UsbActionRequest) -> Result<UsbServiceStatus, String> {
    let _ = ensure_usb_dir();
    match req.action.as_str() {
        "adb_start" | "adb_enable" => {
            let next = services::mutate_unit(ServiceUnitId::UsbAdb, ServiceUnitOp::Start)?;
            ensure_tmp_usb_config(next.active)?;
            if !is_usb_gadget_converged(next.active) {
                schedule_async_usb_reconcile();
            }
        }
        "adb_stop" | "adb_disable" => {
            let next = services::mutate_unit(ServiceUnitId::UsbAdb, ServiceUnitOp::Stop)?;
            ensure_tmp_usb_config(next.active)?;
            if !is_usb_gadget_converged(next.active) {
                schedule_async_usb_reconcile();
            }
        }
        "adb_service_enable" => {
            let next = services::mutate_unit(ServiceUnitId::UsbAdb, ServiceUnitOp::EnableService)?;
            ensure_tmp_usb_config(next.active)?;
            if !is_usb_gadget_converged(next.active) {
                schedule_async_usb_reconcile();
            }
        }
        "adb_service_disable" => {
            let next =
                services::mutate_unit(ServiceUnitId::UsbAdb, ServiceUnitOp::DisableService)?;
            ensure_tmp_usb_config(next.active)?;
        }
        "adb_autostart" => {
            let op = if req.enabled.unwrap_or(true) {
                ServiceUnitOp::EnableService
            } else {
                ServiceUnitOp::DisableService
            };
            let next = services::mutate_unit(ServiceUnitId::UsbAdb, op)?;
            ensure_tmp_usb_config(next.active)?;
            if !is_usb_gadget_converged(next.active) {
                schedule_async_usb_reconcile();
            }
        }
        other => return Err(format!("不支持的 USB 操作：{other}")),
    }

    Ok(get_usb_status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tmp_usb_config_and_proc_mounts_cleanly() {
        assert_eq!(parse_tmp_usb_config_flags("usb_mtp_en\n"), (true, false));
        assert_eq!(
            parse_tmp_usb_config_flags("usb_mtp_en\nusb_adb_en\n"),
            (true, true)
        );
        let mounts = "tmpfs /tmp tmpfs rw 0 0\nadb /dev/usb-ffs/adb functionfs rw 0 0\n";
        assert!(is_mountpoint_present_in_proc_mounts(
            mounts,
            "/dev/usb-ffs/adb"
        ));
        assert!(!is_mountpoint_present_in_proc_mounts(
            mounts,
            "/dev/usb-ffs/other"
        ));
    }

    #[test]
    fn resolves_ydopen_adbd_with_userdisk_then_rootfs_fallback() {
        let base = std::env::temp_dir().join(format!(
            "ydopen-usb-adbd-resolve-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let userdisk = base.join("userdisk-ydopen-adbd");
        let rootfs = base.join("rootfs-ydopen-adbd");

        assert!(resolve_ydopen_adbd_with_paths(&userdisk, &rootfs).is_none());

        fs::write(&rootfs, b"stub").unwrap();
        fs::set_permissions(&rootfs, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(resolve_ydopen_adbd_with_paths(&userdisk, &rootfs).is_none());

        fs::set_permissions(&rootfs, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            resolve_ydopen_adbd_with_paths(&userdisk, &rootfs),
            Some(rootfs.clone())
        );

        fs::write(&userdisk, b"stub").unwrap();
        fs::set_permissions(&userdisk, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            resolve_ydopen_adbd_with_paths(&userdisk, &rootfs),
            Some(userdisk.clone())
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn manages_adb_authorized_keys_with_dedup_and_fallback_merge() {
        let base = std::env::temp_dir().join(format!(
            "ydopen-usb-adb-keys-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let writable = base.join("adb/adb_keys");
        let fallback = base.join("ro/adb_keys");
        fs::create_dir_all(fallback.parent().unwrap()).unwrap();

        let synth_key_1 = format!("{} user@host1", "A".repeat(160));
        let synth_key_2 = format!("{} user@host2", "B".repeat(160));
        fs::write(&fallback, format!("{synth_key_1}\n")).unwrap();

        let listed = list_adb_keys_with_paths(&writable, &fallback);
        assert_eq!(listed.keys.len(), 1);
        assert_eq!(listed.keys[0].source, "rootfs-fallback");

        let after_add = handle_adb_keys_action_with_paths(
            &writable,
            &fallback,
            AdbKeysActionRequest {
                action: String::from("add"),
                key: Some(synth_key_2.clone()),
            },
        )
        .unwrap();
        assert_eq!(after_add.keys.len(), 2);

        let after_dup = handle_adb_keys_action_with_paths(
            &writable,
            &fallback,
            AdbKeysActionRequest {
                action: String::from("add"),
                key: Some(synth_key_2.clone()),
            },
        )
        .unwrap();
        assert_eq!(after_dup.keys.len(), 2);

        assert!(handle_adb_keys_action_with_paths(
            &writable,
            &fallback,
            AdbKeysActionRequest {
                action: String::from("add"),
                key: Some(String::from("short-invalid")),
            },
        )
        .is_err());

        let after_rm = handle_adb_keys_action_with_paths(
            &writable,
            &fallback,
            AdbKeysActionRequest {
                action: String::from("remove"),
                key: Some(synth_key_2),
            },
        )
        .unwrap();
        assert_eq!(after_rm.keys.len(), 1);
        assert_eq!(after_rm.keys[0].source, "rootfs-fallback");

        let _ = fs::remove_dir_all(&base);
    }
}
