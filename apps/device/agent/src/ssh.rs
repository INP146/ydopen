use crate::logging;
use crate::paths::{
    LOGS_DIR, RUNTIME_DIR, SSH_CONFIG_DIR, SSH_LEGACY_RO_FALLBACK_CONFIG_PATH,
    SSH_RUNTIME_FALLBACK_CONFIG_PATH,
};
use crate::proc::{CommandDaemonExt, CommandTimeoutExt, ACTION_TIMEOUT, QUERY_TIMEOUT};
use crate::services::{self, ServiceUnitId, ServiceUnitOp};
use crate::ssh_keys;
use crate::system::read_wifi_ips;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

const EMBEDDED_SSHD_FALLBACK_CONFIG: &str = "\
Port 22
AddressFamily inet
ListenAddress 0.0.0.0
HostKey /run/ydopen/ssh_host_ed25519_key
PidFile /run/ydopen/sshd.pid
PermitRootLogin yes
AllowUsers root
PasswordAuthentication yes
PermitEmptyPasswords no
PubkeyAuthentication yes
AuthorizedKeysFile /userdisk/ydopen/config/ssh/authorized_keys
ChallengeResponseAuthentication no
UseDNS no
IPQoS none
PrintMotd no
AllowTcpForwarding local
Subsystem sftp internal-sftp
";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshServiceStatus {
    pub enabled: bool,
    pub active: bool,
    pub autostart: bool,
    pub running: bool,
    pub reconciling: bool,
    pub pid: Option<u32>,
    pub port: u16,
    pub host_key_fingerprint: Option<String>,
    pub host_key_public: Option<String>,
    pub authorized_keys_count: usize,
    pub wifi_ips: Vec<String>,
    pub last_error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshActionRequest {
    pub action: String,
    pub enabled: Option<bool>,
    pub autostart: Option<bool>,
}

impl SshActionRequest {
    pub fn from_query(q: &HashMap<String, String>) -> Result<Self, String> {
        let action = q
            .get("action")
            .cloned()
            .ok_or_else(|| String::from("缺少 action 参数"))?;
        let enabled = q
            .get("enabled")
            .or_else(|| q.get("autostart"))
            .map(|v| matches!(v.as_str(), "1" | "true" | "yes"));
        Ok(Self {
            action,
            enabled,
            autostart: enabled,
        })
    }
}

fn ssh_config_path() -> PathBuf {
    Path::new(SSH_CONFIG_DIR).join("sshd_config")
}

fn ssh_pid_path() -> PathBuf {
    Path::new(RUNTIME_DIR).join("sshd.pid")
}

fn ssh_host_key_path() -> PathBuf {
    Path::new(SSH_CONFIG_DIR).join("ssh_host_ed25519_key")
}

fn ssh_runtime_host_key_path() -> PathBuf {
    Path::new(RUNTIME_DIR).join("ssh_host_ed25519_key")
}

fn is_valid_private_host_key(path: &Path) -> bool {
    if !path.exists() {
        return false;
    }
    Command::new("/usr/bin/ssh-keygen")
        .args(["-y", "-f", &path.to_string_lossy()])
        .output_timeout(QUERY_TIMEOUT)
        .map(|out| out.status.success())
        .unwrap_or(false)
}

fn generate_ed25519_host_key(target: &Path) -> Result<(), String> {
    let _ = fs::remove_file(target);
    let _ = fs::remove_file(format!("{}.pub", target.display()));
    let out = Command::new("/usr/bin/ssh-keygen")
        .args([
            "-q",
            "-t",
            "ed25519",
            "-N",
            "",
            "-f",
            &target.to_string_lossy(),
        ])
        .output_timeout(ACTION_TIMEOUT)
        .map_err(|e| format!("调用 ssh-keygen 失败：{e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            String::new()
        } else {
            format!("（{stderr}）")
        };
        return Err(format!("生成 OpenSSH 主机密钥失败{detail}"));
    }
    let _ = fs::set_permissions(target, fs::Permissions::from_mode(0o600));
    Ok(())
}

fn ensure_runtime_fallback_ssh_env() -> Result<(PathBuf, PathBuf), String> {
    fs::create_dir_all(RUNTIME_DIR).map_err(|e| format!("无法创建运行目录：{e}"))?;
    let _ = fs::set_permissions(RUNTIME_DIR, fs::Permissions::from_mode(0o755));
    fs::create_dir_all("/var/empty").map_err(|e| format!("无法创建 /var/empty：{e}"))?;
    let _ = fs::set_permissions("/var/empty", fs::Permissions::from_mode(0o755));

    let persistent_key = ssh_host_key_path();
    let runtime_key = ssh_runtime_host_key_path();
    if is_valid_private_host_key(&persistent_key) {
        let _ = fs::copy(&persistent_key, &runtime_key);
        let _ = fs::set_permissions(&runtime_key, fs::Permissions::from_mode(0o600));
        let persistent_pub = Path::new(SSH_CONFIG_DIR).join("ssh_host_ed25519_key.pub");
        if persistent_pub.exists() {
            let _ = fs::copy(
                &persistent_pub,
                Path::new(RUNTIME_DIR).join("ssh_host_ed25519_key.pub"),
            );
        }
    } else if !is_valid_private_host_key(&runtime_key) {
        generate_ed25519_host_key(&runtime_key)?;
    }

    let fallback_cfg = PathBuf::from(SSH_RUNTIME_FALLBACK_CONFIG_PATH);
    fs::write(&fallback_cfg, EMBEDDED_SSHD_FALLBACK_CONFIG.as_bytes())
        .map_err(|e| format!("写入内存保底 sshd_config 失败：{e}"))?;
    let _ = fs::set_permissions(&fallback_cfg, fs::Permissions::from_mode(0o600));

    let log_file = if fs::create_dir_all(LOGS_DIR).is_ok() {
        Path::new(LOGS_DIR).join("sshd.log")
    } else {
        Path::new(RUNTIME_DIR).join("sshd.log")
    };
    Ok((fallback_cfg, log_file))
}

pub fn ensure_ssh_config_files() -> Result<(), String> {
    let cfg_dir = Path::new(SSH_CONFIG_DIR);
    fs::create_dir_all(cfg_dir).map_err(|e| format!("无法创建 SSH 配置目录：{e}"))?;
    let _ = fs::set_permissions(cfg_dir, fs::Permissions::from_mode(0o700));
    fs::create_dir_all(RUNTIME_DIR).map_err(|e| format!("无法创建运行目录：{e}"))?;
    fs::create_dir_all(LOGS_DIR).map_err(|e| format!("无法创建日志目录：{e}"))?;
    fs::create_dir_all("/var/empty").map_err(|e| format!("无法创建 /var/empty：{e}"))?;
    let _ = fs::set_permissions("/var/empty", fs::Permissions::from_mode(0o755));

    let auth_keys = cfg_dir.join("authorized_keys");
    if !auth_keys.exists() {
        fs::write(&auth_keys, b"").map_err(|e| format!("无法创建 authorized_keys：{e}"))?;
    }
    let _ = fs::set_permissions(&auth_keys, fs::Permissions::from_mode(0o600));

    let host_key = ssh_host_key_path();
    if !is_valid_private_host_key(&host_key) {
        generate_ed25519_host_key(&host_key)?;
    }
    let _ = fs::set_permissions(&host_key, fs::Permissions::from_mode(0o600));

    let cfg_file = ssh_config_path();
    let needs_default_cfg = match fs::metadata(&cfg_file) {
        Ok(meta) => meta.len() == 0,
        Err(_) => true,
    };
    if needs_default_cfg {
        let default_cfg = format!(
            "Port 22\n\
             AddressFamily inet\n\
             ListenAddress 0.0.0.0\n\
             HostKey {host_key}\n\
             PidFile {pid_file}\n\
             PermitRootLogin yes\n\
             AllowUsers root\n\
             PasswordAuthentication yes\n\
             PermitEmptyPasswords no\n\
             PubkeyAuthentication yes\n\
             AuthorizedKeysFile {auth_keys}\n\
             ChallengeResponseAuthentication no\n\
             UseDNS no\n\
             IPQoS none\n\
             PrintMotd no\n\
             AllowTcpForwarding local\n\
             Subsystem sftp internal-sftp\n",
            host_key = host_key.display(),
            pid_file = ssh_pid_path().display(),
            auth_keys = auth_keys.display(),
        );
        fs::write(&cfg_file, default_cfg.as_bytes())
            .map_err(|e| format!("写入 sshd_config 失败：{e}"))?;
        let _ = fs::set_permissions(&cfg_file, fs::Permissions::from_mode(0o600));
    }

    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OwnedSshdConfig {
    Primary,
    RuntimeFallback,
    LegacyReadonlyFallback,
}

/// Distinguishes per-connection OpenSSH session children (`sshd: root@pts/0`, `sshd: root [priv]`)
/// from the master listening daemon (`/usr/sbin/sshd -f ...` as well as OpenSSH 8.5+ `setproctitle`
/// form `sshd: /usr/sbin/sshd -f ... [listener] 0 of 10-100 startups`).
fn is_sshd_session_child_cmdline(cmdline_bytes: &[u8]) -> bool {
    let normalized: Vec<u8> = cmdline_bytes
        .iter()
        .map(|&b| if b == 0 { b' ' } else { b })
        .collect();
    let text = String::from_utf8_lossy(&normalized);
    let trimmed = text.trim();
    if trimmed.contains("[listener]") {
        return false;
    }
    if let Some(rest) = trimmed.strip_prefix("sshd:") {
        let after = rest.trim_start();
        return !after.starts_with('/') && !after.starts_with("sshd ");
    }
    false
}

fn sshd_cmdline_matches_owned_config(
    cmdline_str: &str,
    primary_cfg: &str,
) -> Option<OwnedSshdConfig> {
    if cmdline_str.contains(primary_cfg) {
        Some(OwnedSshdConfig::Primary)
    } else if cmdline_str.contains(SSH_RUNTIME_FALLBACK_CONFIG_PATH) {
        Some(OwnedSshdConfig::RuntimeFallback)
    } else if cmdline_str.contains(SSH_LEGACY_RO_FALLBACK_CONFIG_PATH) {
        Some(OwnedSshdConfig::LegacyReadonlyFallback)
    } else {
        None
    }
}

fn is_pid_zombie(pid: u32) -> bool {
    fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|s| s.rsplit(')').next().map(|t| t.trim_start().starts_with('Z')))
        .unwrap_or(false)
}

fn inspect_single_sshd_listener_pid(
    pid: u32,
    expected_cfg: &str,
) -> Option<Result<OwnedSshdConfig, ()>> {
    if pid <= 1 || is_pid_zombie(pid) {
        return None;
    }
    let exe = fs::read_link(format!("/proc/{pid}/exe")).ok()?;
    if exe != Path::new("/usr/sbin/sshd") {
        return None;
    }
    let cmdline = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    if cmdline.is_empty() || is_sshd_session_child_cmdline(&cmdline) {
        return None;
    }
    let cmdline_str = String::from_utf8_lossy(&cmdline);
    match sshd_cmdline_matches_owned_config(&cmdline_str, expected_cfg) {
        Some(kind) => Some(Ok(kind)),
        None => Some(Err(())),
    }
}

/// Scans `/proc` for all live `/usr/sbin/sshd` master listeners, splitting them into
/// `(owned_listeners, foreign_conflicting_listeners)`.
fn scan_sshd_listeners() -> (Vec<(u32, OwnedSshdConfig)>, Vec<u32>) {
    let mut owned = Vec::new();
    let mut foreign = Vec::new();
    let Ok(entries) = fs::read_dir("/proc") else {
        return (owned, foreign);
    };
    let expected_cfg = ssh_config_path().to_string_lossy().into_owned();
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
        match inspect_single_sshd_listener_pid(pid, &expected_cfg) {
            Some(Ok(kind)) => owned.push((pid, kind)),
            Some(Err(())) => foreign.push(pid),
            None => {}
        }
    }
    owned.sort_by_key(|(pid, _)| *pid);
    foreign.sort();
    (owned, foreign)
}

/// Returns `(pid, config_kind)` when our managed `sshd` master listener is alive,
/// self-healing `/run/ydopen/sshd.pid` from `/proc` if the PID file went missing or stale.
fn inspect_owned_sshd_process() -> Option<(u32, OwnedSshdConfig)> {
    let expected_cfg = ssh_config_path().to_string_lossy().into_owned();
    if let Ok(pid_text) = fs::read_to_string(ssh_pid_path()) {
        if let Ok(pid) = pid_text.trim().parse::<u32>() {
            if let Some(Ok(kind)) = inspect_single_sshd_listener_pid(pid, &expected_cfg) {
                return Some((pid, kind));
            }
        }
    }

    let (owned, _) = scan_sshd_listeners();
    if let Some(&(pid, kind)) = owned.first() {
        let _ = fs::create_dir_all(RUNTIME_DIR);
        let _ = fs::write(ssh_pid_path(), format!("{pid}\n").as_bytes());
        return Some((pid, kind));
    }
    None
}

fn verify_owned_sshd_pid() -> Option<u32> {
    inspect_owned_sshd_process().map(|(pid, _)| pid)
}

fn terminate_sshd_listener_pids(pids: &[u32]) {
    if pids.is_empty() {
        return;
    }
    for &pid in pids {
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGTERM);
        }
    }
    let term_deadline = Instant::now() + Duration::from_millis(1200);
    while Instant::now() < term_deadline {
        let any_alive = pids
            .iter()
            .any(|&pid| Path::new(&format!("/proc/{pid}")).exists() && !is_pid_zombie(pid));
        if !any_alive {
            return;
        }
        thread::sleep(Duration::from_millis(40));
    }
    for &pid in pids {
        if Path::new(&format!("/proc/{pid}")).exists() && !is_pid_zombie(pid) {
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGKILL);
            }
        }
    }
    let kill_deadline = Instant::now() + Duration::from_millis(400);
    while Instant::now() < kill_deadline {
        let any_alive = pids
            .iter()
            .any(|&pid| Path::new(&format!("/proc/{pid}")).exists() && !is_pid_zombie(pid));
        if !any_alive {
            break;
        }
        thread::sleep(Duration::from_millis(40));
    }
}

fn parse_port_from_sshd_config(cfg: &str) -> Option<u16> {
    for line in cfg.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            continue;
        }
        let mut tokens = trimmed.split_whitespace();
        if tokens.next().map(|k| k.eq_ignore_ascii_case("Port")) == Some(true) {
            if let Some(port_str) = tokens.next() {
                if let Ok(p) = port_str.parse::<u16>() {
                    return Some(p);
                }
            }
        }
    }
    None
}

fn read_ssh_port(cfg_kind: Option<OwnedSshdConfig>) -> u16 {
    let cfg_path = match cfg_kind.unwrap_or(OwnedSshdConfig::Primary) {
        OwnedSshdConfig::Primary => ssh_config_path(),
        OwnedSshdConfig::RuntimeFallback => PathBuf::from(SSH_RUNTIME_FALLBACK_CONFIG_PATH),
        OwnedSshdConfig::LegacyReadonlyFallback => {
            PathBuf::from(SSH_LEGACY_RO_FALLBACK_CONFIG_PATH)
        }
    };
    fs::read_to_string(cfg_path)
        .ok()
        .and_then(|cfg| parse_port_from_sshd_config(&cfg))
        .unwrap_or(22)
}

fn resolve_ssh_host_key_pub_path() -> Option<PathBuf> {
    let primary_pub = Path::new(SSH_CONFIG_DIR).join("ssh_host_ed25519_key.pub");
    let runtime_pub = Path::new(RUNTIME_DIR).join("ssh_host_ed25519_key.pub");
    if primary_pub.exists() {
        Some(primary_pub)
    } else if runtime_pub.exists() {
        Some(runtime_pub)
    } else {
        None
    }
}

fn read_ssh_fingerprint() -> Option<String> {
    let pub_key = resolve_ssh_host_key_pub_path()?;
    let out = Command::new("/usr/bin/ssh-keygen")
        .args(["-lf", &pub_key.to_string_lossy()])
        .output_timeout(QUERY_TIMEOUT)
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if line.is_empty() {
        None
    } else {
        Some(line)
    }
}

fn read_ssh_host_key_public() -> Option<String> {
    let pub_key = resolve_ssh_host_key_pub_path()?;
    let raw = fs::read_to_string(pub_key).ok()?;
    let mut parts = raw.trim().split_whitespace();
    let key_type = parts.next()?;
    let blob = parts.next()?;
    if key_type.is_empty() || blob.is_empty() {
        return None;
    }
    Some(format!("{key_type} {blob}"))
}

/// Lightweight, fork-free SSH listener check for the periodic LAN UDP discovery beacon.
pub(crate) fn read_beacon_ssh_info() -> Option<(u16, String)> {
    let (_, cfg_kind) = inspect_owned_sshd_process()?;
    let host_key_public = read_ssh_host_key_public()?;
    let port = read_ssh_port(Some(cfg_kind));
    Some((port, host_key_public))
}

pub fn get_ssh_status() -> SshServiceStatus {
    let unit = services::get_unit_snapshot(ServiceUnitId::Ssh);
    let proc_info = inspect_owned_sshd_process();
    let pid = proc_info.map(|(p, _)| p);
    let cfg_kind = proc_info.map(|(_, kind)| kind);
    let running = pid.is_some();
    let reconciling = Path::new("/usr/sbin/sshd").exists() && (running != unit.active);
    SshServiceStatus {
        enabled: unit.enabled,
        active: unit.active,
        autostart: unit.enabled,
        running,
        reconciling,
        pid,
        port: read_ssh_port(cfg_kind),
        host_key_fingerprint: read_ssh_fingerprint(),
        host_key_public: read_ssh_host_key_public(),
        authorized_keys_count: ssh_keys::count_authorized_keys_in(Path::new(SSH_CONFIG_DIR)),
        wifi_ips: read_wifi_ips(),
        last_error: services::get_last_ssh_error(),
    }
}

fn read_last_sshd_log_line(log_file: &Path) -> Option<String> {
    let text = fs::read_to_string(log_file).ok()?;
    text.lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(str::to_string)
}

fn launch_sshd_with_config(cfg: &str, log_file: &Path) -> Result<(), String> {
    let status = Command::new("/usr/sbin/sshd")
        .args(["-f", cfg, "-E", &log_file.to_string_lossy()])
        .isolate_daemon_fds()
        .status_timeout(ACTION_TIMEOUT)
        .map_err(|e| format!("启动 sshd 失败：{e}"))?;
    if !status.success() {
        let detail = read_last_sshd_log_line(log_file)
            .map(|l| format!("（{l}）"))
            .unwrap_or_default();
        return Err(format!("sshd 进程返回非零退出码{detail}"));
    }

    for _ in 0..20 {
        if verify_owned_sshd_pid().is_some() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100));
    }
    let detail = read_last_sshd_log_line(log_file)
        .map(|l| format!("（{l}）"))
        .unwrap_or_default();
    Err(format!("sshd 启动超时，未检测到存活监听进程{detail}"))
}

fn start_sshd() -> Result<(), String> {
    if !Path::new("/usr/sbin/sshd").exists() {
        return Ok(());
    }
    if verify_owned_sshd_pid().is_some() {
        return Ok(());
    }

    // Reclaim port 22 if an unmanaged/orphan `/usr/sbin/sshd` master listener is occupying it.
    let (_, foreign_listeners) = scan_sshd_listeners();
    if !foreign_listeners.is_empty() {
        terminate_sshd_listener_pids(&foreign_listeners);
    }
    let _ = fs::remove_file(ssh_pid_path());

    let primary_err: Option<String> = match ensure_ssh_config_files() {
        Ok(()) => {
            let cfg = ssh_config_path().to_string_lossy().into_owned();
            match Command::new("/usr/sbin/sshd")
                .args(["-t", "-f", &cfg])
                .output_timeout(QUERY_TIMEOUT)
            {
                Ok(check) if check.status.success() => {
                    let log_file = Path::new(LOGS_DIR).join("sshd.log");
                    return launch_sshd_with_config(&cfg, &log_file);
                }
                Ok(check) => Some(format!(
                    "sshd_config 语法错误：{}",
                    String::from_utf8_lossy(&check.stderr).trim()
                )),
                Err(e) => Some(format!("校验 sshd_config 失败：{e}")),
            }
        }
        Err(e) => Some(e),
    };

    if let Some(ref reason) = primary_err {
        logging::warn(
            "sshd",
            &format!(
                "主配置不可用（{reason}），回退到内存保底配置 {SSH_RUNTIME_FALLBACK_CONFIG_PATH}"
            ),
        );
    }
    let (fallback_cfg, log_file) = ensure_runtime_fallback_ssh_env()?;
    let fallback_cfg_str = fallback_cfg.to_string_lossy().into_owned();
    let check = Command::new("/usr/sbin/sshd")
        .args(["-t", "-f", &fallback_cfg_str])
        .output_timeout(QUERY_TIMEOUT)
        .map_err(|e| format!("校验内存保底 sshd_config 失败：{e}"))?;
    if !check.status.success() {
        return Err(format!(
            "内存保底 sshd_config 校验失败：{}",
            String::from_utf8_lossy(&check.stderr).trim()
        ));
    }
    launch_sshd_with_config(&fallback_cfg_str, &log_file)
}

fn stop_sshd() -> Result<(), String> {
    let (owned, foreign) = scan_sshd_listeners();
    let mut pids: Vec<u32> = owned.into_iter().map(|(pid, _)| pid).collect();
    for pid in foreign {
        if !pids.contains(&pid) {
            pids.push(pid);
        }
    }
    if let Ok(pid_text) = fs::read_to_string(ssh_pid_path()) {
        if let Ok(pid) = pid_text.trim().parse::<u32>() {
            let expected_cfg = ssh_config_path().to_string_lossy().into_owned();
            if inspect_single_sshd_listener_pid(pid, &expected_cfg).is_some()
                && !pids.contains(&pid)
            {
                pids.push(pid);
            }
        }
    }
    terminate_sshd_listener_pids(&pids);
    let _ = fs::remove_file(ssh_pid_path());
    if verify_owned_sshd_pid().is_some() {
        return Err(String::from("sshd 停止失败，监听进程仍存活"));
    }
    Ok(())
}

/// Reconciles live `sshd` listener state toward the authoritative `services` configuration.
/// Caller must hold `services::lock_reconcile()`.
pub fn reconcile_ssh_unit() {
    if !Path::new("/usr/sbin/sshd").exists() {
        return;
    }
    let unit = services::get_unit_snapshot(ServiceUnitId::Ssh);
    if unit.active {
        if verify_owned_sshd_pid().is_none() {
            match start_sshd() {
                Ok(()) => {
                    if services::set_last_ssh_error(None) {
                        logging::info("sshd", "守护对账已恢复正常");
                    }
                }
                Err(err) => {
                    if services::set_last_ssh_error(Some(err.clone())) {
                        logging::error("sshd", &format!("守护拉起失败：{err}"));
                    }
                }
            }
        } else {
            let _ = services::set_last_ssh_error(None);
        }
    } else if verify_owned_sshd_pid().is_some() {
        match stop_sshd() {
            Ok(()) => {
                let _ = services::set_last_ssh_error(None);
            }
            Err(err) => {
                if services::set_last_ssh_error(Some(err.clone())) {
                    logging::error("sshd", &format!("守护停止失败：{err}"));
                }
            }
        }
    }
}

pub fn handle_ssh_action(req: SshActionRequest) -> Result<SshServiceStatus, String> {
    let op = match req.action.as_str() {
        "start" => ServiceUnitOp::Start,
        "stop" => ServiceUnitOp::Stop,
        "enable" => ServiceUnitOp::EnableService,
        "disable" => ServiceUnitOp::DisableService,
        "autostart" => {
            let flag = req.enabled.or(req.autostart).unwrap_or(true);
            if flag {
                ServiceUnitOp::EnableService
            } else {
                ServiceUnitOp::DisableService
            }
        }
        other => return Err(format!("不支持的 SSH 操作：{other}")),
    };

    let _ = ensure_ssh_config_files();
    let _guard = services::lock_reconcile();
    let next = services::mutate_unit(ServiceUnitId::Ssh, op)?;

    let reconcile_res = if next.active {
        start_sshd()
    } else {
        stop_sshd()
    };
    match reconcile_res {
        Ok(()) => {
            let _ = services::set_last_ssh_error(None);
        }
        Err(err) => {
            let _ = services::set_last_ssh_error(Some(err.clone()));
            return Err(err);
        }
    }
    Ok(get_ssh_status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_primary_runtime_and_legacy_fallback_sshd_configs() {
        let primary = "/userdisk/ydopen/config/ssh/sshd_config";
        assert_eq!(
            sshd_cmdline_matches_owned_config(
                "/usr/sbin/sshd\0-f\0/userdisk/ydopen/config/ssh/sshd_config\0",
                primary
            ),
            Some(OwnedSshdConfig::Primary)
        );
        assert_eq!(
            sshd_cmdline_matches_owned_config(
                "/usr/sbin/sshd\0-f\0/run/ydopen/sshd_config.fallback\0",
                primary
            ),
            Some(OwnedSshdConfig::RuntimeFallback)
        );
        assert_eq!(
            sshd_cmdline_matches_owned_config(
                "/usr/sbin/sshd\0-f\0/etc/ydopen/sshd_config.fallback\0",
                primary
            ),
            Some(OwnedSshdConfig::LegacyReadonlyFallback)
        );
        assert_eq!(
            sshd_cmdline_matches_owned_config(
                "/usr/sbin/sshd\0-f\0/etc/ssh/sshd_config\0",
                primary
            ),
            None
        );
    }

    #[test]
    fn parses_port_from_sshd_config_ignoring_comments() {
        let cfg = "# Port 2222\n  port 2200\n";
        assert_eq!(parse_port_from_sshd_config(cfg), Some(2200));
        assert_eq!(parse_port_from_sshd_config("# Port 2222\n"), None);
        assert_eq!(
            parse_port_from_sshd_config(EMBEDDED_SSHD_FALLBACK_CONFIG),
            Some(22)
        );
        assert!(EMBEDDED_SSHD_FALLBACK_CONFIG.contains(RUNTIME_DIR));
        assert!(EMBEDDED_SSHD_FALLBACK_CONFIG.contains(SSH_CONFIG_DIR));
    }

    #[test]
    fn distinguishes_sshd_master_listener_from_session_children() {
        // Pre-setproctitle argv layout
        assert!(!is_sshd_session_child_cmdline(
            b"/usr/sbin/sshd\0-f\0/userdisk/ydopen/config/ssh/sshd_config\0"
        ));
        assert!(!is_sshd_session_child_cmdline(b"/usr/sbin/sshd\0"));

        // OpenSSH 8.5+ post-daemonize setproctitle master listener layout on Buildroot Linux
        let proctitle_listener = b"sshd: /usr/sbin/sshd -f /userdisk/ydopen/config/ssh/sshd_config -E /userdisk/ydopen/logs/sshd.log [listener] 0 of 10-100 startups\0\0";
        assert!(!is_sshd_session_child_cmdline(proctitle_listener));
        assert_eq!(
            sshd_cmdline_matches_owned_config(
                &String::from_utf8_lossy(proctitle_listener),
                "/userdisk/ydopen/config/ssh/sshd_config"
            ),
            Some(OwnedSshdConfig::Primary)
        );
        assert!(!is_sshd_session_child_cmdline(
            b"sshd: /usr/sbin/sshd [listener] 0 of 10-100 startups\0"
        ));

        // Per-connection session children that must not be treated as listeners
        assert!(is_sshd_session_child_cmdline(b"sshd: root@pts/0\0"));
        assert!(is_sshd_session_child_cmdline(b"sshd: root@notty\0"));
        assert!(is_sshd_session_child_cmdline(b"sshd: root [priv]\0"));
        assert!(is_sshd_session_child_cmdline(b"sshd: unknown [net]\0"));
        assert!(is_sshd_session_child_cmdline(b"sshd: [accepted]\0"));
    }
}
