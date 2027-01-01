use crate::paths::{
    ROOTFS_FALLBACK_AGENT_BIN, RUNTIME_DIR, USERDISK_AGENT_BIN, YDOPEN_INIT_SCRIPT_PATH,
    YDOPEN_RELEASE_PATH,
};
use crate::proc::{CommandTimeoutExt, ACTION_TIMEOUT, QUERY_TIMEOUT};
use crate::services;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::env;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

pub const PROTOCOL_EPOCH: u32 = 3;

const EROFS_SUPER_OFFSET: u64 = 1024;
const EROFS_SUPER_MAGIC_V1: u32 = 0xe0f5e1e2;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub ok: bool,
    pub service: &'static str,
    pub version: &'static str,
    pub protocol_epoch: u32,
    pub running_from: &'static str,
    pub recipe_id: Option<String>,
    pub recipe_rev: Option<u32>,
    pub pid: u32,
    pub uptime_sec: u64,
}

#[derive(Default, Debug, PartialEq, Eq)]
struct ReleaseMetadata {
    recipe_id: Option<String>,
    recipe_rev: Option<u32>,
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SlotMiscEntry {
    pub priority: u32,
    pub successful_boot: u32,
    pub tries_remaining: u32,
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AbMiscState {
    pub slot_a: SlotMiscEntry,
    pub slot_b: SlotMiscEntry,
    pub last_boot: Option<u32>,
    pub crc_valid: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStatus {
    pub total_kb: u64,
    pub available_kb: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskStatus {
    pub total_bytes: u64,
    pub free_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuStatus {
    pub usage_percent: Option<f32>,
    pub cores: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadAvgStatus {
    pub one: f32,
    pub five: f32,
    pub fifteen: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatusResponse {
    pub hardware_model: String,
    pub os_version: String,
    pub build_time: Option<String>,
    pub active_slot: String,
    pub active_root_dev: String,
    pub inactive_slot: String,
    pub inactive_root_dev: String,
    pub active_slot_hardened: bool,
    pub inactive_slot_hardened: Option<bool>,
    pub inactive_slot_recipe_id: Option<String>,
    pub inactive_slot_recipe_rev: Option<u32>,
    pub erofs_block_size: Option<u32>,
    pub erofs_blocks: Option<u32>,
    pub erofs_image_bytes: Option<u64>,
    pub ab_state: AbMiscState,
    pub memory: MemoryStatus,
    pub userdisk: DiskStatus,
    pub cpu: CpuStatus,
    pub load_avg: Option<LoadAvgStatus>,
    pub wifi_ips: Vec<String>,
    pub ota_disabled: bool,
}

#[derive(Clone, Copy, Debug)]
struct CpuStatSample {
    total: u64,
    idle: u64,
}

static LAST_CPU_SAMPLE: Mutex<Option<CpuStatSample>> = Mutex::new(None);

#[derive(Clone, Debug)]
struct InactiveSlotProbeInfo {
    hardened: Option<bool>,
    recipe_id: Option<String>,
    recipe_rev: Option<u32>,
}

struct InactiveSlotCacheEntry {
    device_path: String,
    superblock_64: [u8; 64],
    info: InactiveSlotProbeInfo,
}

static INACTIVE_SLOT_CACHE: Mutex<Option<InactiveSlotCacheEntry>> = Mutex::new(None);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotActionRequest {
    pub action: String,
}

impl SlotActionRequest {
    pub fn from_query(q: &HashMap<String, String>) -> Result<Self, String> {
        let action = q
            .get("action")
            .cloned()
            .ok_or_else(|| String::from("缺少 action 参数"))?;
        Ok(Self { action })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotActionResponse {
    pub ok: bool,
    pub action: String,
    pub ab_state: AbMiscState,
}

fn read_trimmed(path: &str) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim_matches(|c: char| c == '\0' || c.is_whitespace()).to_string())
}

fn classify_running_from_path(raw_exe: &str) -> &'static str {
    let cleaned = raw_exe.strip_suffix(" (deleted)").unwrap_or(raw_exe);
    if cleaned == USERDISK_AGENT_BIN {
        "userdisk"
    } else if cleaned == ROOTFS_FALLBACK_AGENT_BIN {
        "rootfs-fallback"
    } else {
        "custom"
    }
}

pub fn detect_running_from() -> &'static str {
    let exe = fs::read_link("/proc/self/exe")
        .or_else(|_| env::current_exe())
        .ok();
    match exe {
        Some(p) => classify_running_from_path(&p.to_string_lossy()),
        None => "custom",
    }
}

fn parse_ydopen_release(text: &str) -> ReleaseMetadata {
    let mut meta = ReleaseMetadata::default();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let val = val.trim();
        match key {
            "recipe_id" if !val.is_empty() => meta.recipe_id = Some(val.to_string()),
            "recipe_rev" => meta.recipe_rev = val.parse::<u32>().ok(),
            _ => {}
        }
    }
    meta
}

fn read_ydopen_release() -> ReleaseMetadata {
    fs::read_to_string(YDOPEN_RELEASE_PATH)
        .map(|text| parse_ydopen_release(&text))
        .unwrap_or_default()
}

pub fn get_health_status(started_at: Instant) -> HealthResponse {
    let release = read_ydopen_release();
    HealthResponse {
        ok: true,
        service: "ydopen-agent",
        version: env!("CARGO_PKG_VERSION"),
        protocol_epoch: PROTOCOL_EPOCH,
        running_from: detect_running_from(),
        recipe_id: release.recipe_id,
        recipe_rev: release.recipe_rev,
        pid: std::process::id(),
        uptime_sec: started_at.elapsed().as_secs(),
    }
}

fn parse_cmdline() -> (String, String) {
    let cmdline = fs::read_to_string("/proc/cmdline").unwrap_or_default();
    let mut slot = String::from("unknown");
    let mut root_dev = String::from("unknown");
    for token in cmdline.split_whitespace() {
        if let Some(val) = token.strip_prefix("slot_suffix=") {
            slot = val.to_string();
        } else if let Some(val) = token.strip_prefix("root=") {
            root_dev = val.to_string();
        }
    }
    (slot, root_dev)
}

/// 当前运行槽后缀（`_a` / `_b`），与原厂 `SLOT` 环境变量一致。
pub fn active_slot_suffix() -> String {
    parse_cmdline().0
}

fn parse_version_text(text: &str) -> (String, Option<String>) {
    let mut os_version = String::from("unknown");
    let mut build_time: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Version:") {
            let ver = rest.trim();
            if !ver.is_empty() {
                os_version = ver.to_string();
            }
        } else if let Some(rest) = trimmed.strip_prefix("Build_Time:") {
            let bt = rest.trim();
            if !bt.is_empty() {
                build_time = Some(bt.to_string());
            }
        }
    }
    (os_version, build_time)
}

fn parse_version_file() -> (String, Option<String>) {
    let text = fs::read_to_string("/Version").unwrap_or_default();
    parse_version_text(&text)
}

fn parse_erofs_superblock_bytes(sb: &[u8; 64]) -> Option<(u32, u32, u64)> {
    let magic = u32::from_le_bytes([sb[0], sb[1], sb[2], sb[3]]);
    if magic != EROFS_SUPER_MAGIC_V1 {
        return None;
    }
    let blkszbits = sb[0x0c];
    if !(9..=16).contains(&blkszbits) {
        return None;
    }
    let block_size = 1u32 << blkszbits;
    let blocks = u32::from_le_bytes([sb[0x24], sb[0x25], sb[0x26], sb[0x27]]);
    if blocks == 0 {
        return None;
    }
    Some((block_size, blocks, u64::from(blocks) * u64::from(block_size)))
}

fn read_erofs_image_stats(dev_path: &str) -> Option<(u32, u32, u64)> {
    if !dev_path.starts_with("/dev/") {
        return None;
    }
    let mut f = fs::File::open(dev_path).ok()?;
    f.seek(SeekFrom::Start(EROFS_SUPER_OFFSET)).ok()?;
    let mut sb = [0u8; 64];
    f.read_exact(&mut sb).ok()?;
    parse_erofs_superblock_bytes(&sb)
}

fn parse_update_engine_display(output: &str) -> AbMiscState {
    let mut state = AbMiscState::default();
    let mut calc_crc: Option<String> = None;
    let mut local_crc: Option<String> = None;

    for raw in output.lines() {
        let line = raw.trim().trim_end_matches('.');
        if let Some(v) = line.strip_prefix("slot.[0]->priority =") {
            state.slot_a.priority = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("slot.[0]->successful_boot =") {
            state.slot_a.successful_boot = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("slot.[0]->tries_remaining =") {
            state.slot_a.tries_remaining = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("slot.[1]->priority =") {
            state.slot_b.priority = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("slot.[1]->successful_boot =") {
            state.slot_b.successful_boot = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("slot.[1]->tries_remaining =") {
            state.slot_b.tries_remaining = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("last_boot :") {
            state.last_boot = v.trim().parse().ok();
        } else if let Some(v) = line.strip_prefix("calculate crc32:") {
            calc_crc = Some(v.trim().to_ascii_lowercase());
        } else if let Some(v) = line.strip_prefix("local crc32:") {
            local_crc = Some(v.trim().to_ascii_lowercase());
        }
    }

    state.crc_valid = match (calc_crc, local_crc) {
        (Some(a), Some(b)) if !a.is_empty() => a == b,
        _ => false,
    };
    state
}

fn read_ab_misc_state() -> AbMiscState {
    let out = Command::new("/usr/bin/update_engine")
        .arg("--misc=display")
        .output_timeout(QUERY_TIMEOUT);
    match out {
        Ok(res) => {
            let mut combined = String::from_utf8_lossy(&res.stdout).into_owned();
            combined.push('\n');
            combined.push_str(&String::from_utf8_lossy(&res.stderr));
            parse_update_engine_display(&combined)
        }
        Err(_) => AbMiscState::default(),
    }
}

fn read_memory_status() -> MemoryStatus {
    let text = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let mut total_kb = 0;
    let mut available_kb = 0;
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        match (parts.next(), parts.next()) {
            (Some("MemTotal:"), Some(val)) => total_kb = val.parse().unwrap_or(0),
            (Some("MemAvailable:"), Some(val)) => available_kb = val.parse().unwrap_or(0),
            _ => {}
        }
    }
    MemoryStatus {
        total_kb,
        available_kb,
    }
}

fn parse_proc_stat(text: &str) -> (Option<CpuStatSample>, u32) {
    let mut sample: Option<CpuStatSample> = None;
    let mut cores: u32 = 0;

    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let Some(label) = parts.next() else {
            continue;
        };
        if label == "cpu" {
            let nums: Vec<u64> = parts.filter_map(|s| s.parse::<u64>().ok()).collect();
            if nums.len() >= 4 {
                let idle = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
                let total: u64 = nums.iter().copied().sum();
                sample = Some(CpuStatSample { total, idle });
            }
        } else if label.starts_with("cpu")
            && label.len() > 3
            && label[3..].bytes().all(|b| b.is_ascii_digit())
        {
            cores += 1;
        }
    }

    (sample, cores.max(1))
}

fn compute_cpu_usage_percent(prev: CpuStatSample, curr: CpuStatSample) -> Option<f32> {
    let total_delta = curr.total.saturating_sub(prev.total);
    if total_delta == 0 {
        return None;
    }
    let idle_delta = curr.idle.saturating_sub(prev.idle);
    let busy_delta = total_delta.saturating_sub(idle_delta);
    let pct = (busy_delta as f64 / total_delta as f64) * 100.0;
    let clamped = pct.clamp(0.0, 100.0);
    Some((clamped * 10.0).round() as f32 / 10.0)
}

fn read_cpu_status() -> CpuStatus {
    let text = fs::read_to_string("/proc/stat").unwrap_or_default();
    let (mut curr_opt, cores) = parse_proc_stat(&text);
    let Some(curr) = curr_opt else {
        return CpuStatus {
            usage_percent: None,
            cores,
        };
    };

    let prev = LAST_CPU_SAMPLE.lock().ok().and_then(|guard| *guard);
    let usage_percent = match prev {
        Some(prev_sample) => compute_cpu_usage_percent(prev_sample, curr),
        None => {
            // 首次请求尚无历史样本时短暂采样一次 80ms 差值，避免仪表盘初始为空白
            thread::sleep(Duration::from_millis(80));
            let text2 = fs::read_to_string("/proc/stat").unwrap_or_default();
            let (curr2_opt, _) = parse_proc_stat(&text2);
            if let Some(curr2) = curr2_opt {
                curr_opt = Some(curr2);
                compute_cpu_usage_percent(curr, curr2)
            } else {
                None
            }
        }
    };

    if let Ok(mut guard) = LAST_CPU_SAMPLE.lock() {
        *guard = curr_opt;
    }

    CpuStatus {
        usage_percent,
        cores,
    }
}

fn parse_loadavg(text: &str) -> Option<LoadAvgStatus> {
    let mut parts = text.split_whitespace();
    let one = parts.next()?.parse::<f32>().ok()?;
    let five = parts.next()?.parse::<f32>().ok()?;
    let fifteen = parts.next()?.parse::<f32>().ok()?;
    Some(LoadAvgStatus { one, five, fifteen })
}

fn read_loadavg_status() -> Option<LoadAvgStatus> {
    let text = fs::read_to_string("/proc/loadavg").ok()?;
    parse_loadavg(&text)
}

fn read_userdisk_status() -> DiskStatus {
    let out = Command::new("/bin/df")
        .args(["-k", "/userdisk"])
        .output_timeout(QUERY_TIMEOUT);
    if let Ok(res) = out {
        let text = String::from_utf8_lossy(&res.stdout);
        if let Some(second_line) = text.lines().nth(1) {
            let cols: Vec<&str> = second_line.split_whitespace().collect();
            if cols.len() >= 4 {
                let total_kb: u64 = cols[1].parse().unwrap_or(0);
                let avail_kb: u64 = cols[3].parse().unwrap_or(0);
                return DiskStatus {
                    total_bytes: total_kb * 1024,
                    free_bytes: avail_kb * 1024,
                };
            }
        }
    }
    DiskStatus {
        total_bytes: 0,
        free_bytes: 0,
    }
}

pub(crate) fn read_wifi_ips() -> Vec<String> {
    let out = Command::new("/sbin/ip")
        .args(["-4", "-o", "addr", "show", "scope", "global"])
        .output_timeout(QUERY_TIMEOUT);
    let mut ips = Vec::new();
    if let Ok(res) = out {
        let text = String::from_utf8_lossy(&res.stdout);
        for line in text.lines() {
            let tokens: Vec<&str> = line.split_whitespace().collect();
            for (idx, token) in tokens.iter().enumerate() {
                if *token == "inet" {
                    if let Some(cidr) = tokens.get(idx + 1) {
                        if let Some(ip) = cidr.split('/').next() {
                            if !ip.starts_with("127.") {
                                ips.push(ip.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    ips
}

pub fn is_process_running_by_name(target_name: &str) -> bool {
    let Ok(entries) = fs::read_dir("/proc") else {
        return false;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid_str) = name.to_str() else {
            continue;
        };
        if !pid_str.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let comm_path = entry.path().join("comm");
        if let Ok(comm) = fs::read_to_string(comm_path) {
            if comm.trim() == target_name {
                return true;
            }
        }
    }
    false
}

fn check_ota_disabled() -> bool {
    let run_ota = Path::new("/usr/bin/runOtaMgr");
    let run_ota_orig = Path::new("/usr/bin/runOtaMgr.orig");
    !run_ota.exists() && run_ota_orig.exists() && !is_process_running_by_name("ota_mgr")
}

fn check_active_slot_hardened() -> bool {
    Path::new(YDOPEN_RELEASE_PATH).exists() || Path::new(YDOPEN_INIT_SCRIPT_PATH).exists()
}

fn check_mounted_file_exists(path: &Path) -> Option<bool> {
    match fs::metadata(path) {
        Ok(_) => Some(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Some(false),
        Err(_) => None,
    }
}

/// 校验已只读挂载的对侧槽根文件系统目录。
/// 当分区正被覆写（半写态）或发生 EROFS 读取错误（如 `EIO` / `EFSCORRUPTED`）时返回 `None`，
/// 调用方绝不能将 `None` 写入缓存，避免把临时 IO 错误永久毒化为「原厂系统」。
fn probe_mounted_slot_dir(mnt_dir: &Path) -> Option<InactiveSlotProbeInfo> {
    // `/Version` 在原厂与魔改镜像中均必然存在且非空，先验证可读性以排除半写态镜像
    let version_text = fs::read_to_string(mnt_dir.join("Version")).ok()?;
    if version_text.trim().is_empty() {
        return None;
    }

    let release_path = mnt_dir.join("etc/ydopen-release");
    let init_path = mnt_dir.join("etc/init.d/S98ydopen-agent");
    let release_exists = check_mounted_file_exists(&release_path)?;
    let init_exists = check_mounted_file_exists(&init_path)?;
    let hardened = release_exists || init_exists;
    let meta = if release_exists {
        let text = fs::read_to_string(&release_path).ok()?;
        parse_ydopen_release(&text)
    } else {
        ReleaseMetadata::default()
    };

    Some(InactiveSlotProbeInfo {
        hardened: Some(hardened),
        recipe_id: meta.recipe_id,
        recipe_rev: meta.recipe_rev,
    })
}

fn probe_inactive_slot_readonly(inactive_root_dev: &str) -> InactiveSlotProbeInfo {
    if !matches!(inactive_root_dev, "/dev/mmcblk0p12" | "/dev/mmcblk0p13") {
        return InactiveSlotProbeInfo {
            hardened: None,
            recipe_id: None,
            recipe_rev: None,
        };
    }

    let mut sb = [0u8; 64];
    let sb_read_ok = (|| -> Option<()> {
        let mut f = File::open(inactive_root_dev).ok()?;
        f.seek(SeekFrom::Start(EROFS_SUPER_OFFSET)).ok()?;
        f.read_exact(&mut sb).ok()?;
        Some(())
    })();

    if sb_read_ok.is_none() {
        return InactiveSlotProbeInfo {
            hardened: None,
            recipe_id: None,
            recipe_rev: None,
        };
    }

    let magic = u32::from_le_bytes([sb[0], sb[1], sb[2], sb[3]]);
    if magic != EROFS_SUPER_MAGIC_V1 {
        return InactiveSlotProbeInfo {
            hardened: Some(false),
            recipe_id: None,
            recipe_rev: None,
        };
    }

    if let Ok(guard) = INACTIVE_SLOT_CACHE.lock() {
        if let Some(ref cached) = *guard {
            if cached.device_path == inactive_root_dev && cached.superblock_64 == sb {
                return cached.info.clone();
            }
        }
    }

    let mnt_dir = Path::new(RUNTIME_DIR).join("inactive-slot-probe");
    if fs::create_dir_all(&mnt_dir).is_err() {
        return InactiveSlotProbeInfo {
            hardened: None,
            recipe_id: None,
            recipe_rev: None,
        };
    }

    let mnt_str = mnt_dir.to_string_lossy().into_owned();
    let mount_ok = Command::new("/bin/mount")
        .args(["-t", "erofs", "-o", "ro", inactive_root_dev, &mnt_str])
        .output_timeout(QUERY_TIMEOUT)
        .map(|o| o.status.success())
        .unwrap_or(false);

    if !mount_ok {
        return InactiveSlotProbeInfo {
            hardened: None,
            recipe_id: None,
            recipe_rev: None,
        };
    }

    let probed = probe_mounted_slot_dir(&mnt_dir);

    let unmounted = Command::new("/bin/umount")
        .arg(&mnt_str)
        .output_timeout(QUERY_TIMEOUT)
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !unmounted {
        let _ = Command::new("/bin/umount")
            .args(["-l", &mnt_str])
            .output_timeout(QUERY_TIMEOUT);
    }

    let Some(info) = probed else {
        return InactiveSlotProbeInfo {
            hardened: None,
            recipe_id: None,
            recipe_rev: None,
        };
    };

    if let Ok(mut guard) = INACTIVE_SLOT_CACHE.lock() {
        *guard = Some(InactiveSlotCacheEntry {
            device_path: inactive_root_dev.to_string(),
            superblock_64: sb,
            info: info.clone(),
        });
    }
    info
}

pub fn get_system_status() -> SystemStatusResponse {
    let hardware_model =
        read_trimmed("/proc/device-tree/model").unwrap_or_else(|| String::from("Unknown"));
    let (os_version, build_time) = parse_version_file();
    let (active_slot, active_root_dev) = parse_cmdline();
    let (inactive_slot, inactive_root_dev) = match active_slot.as_str() {
        "_a" => (String::from("_b"), String::from("/dev/mmcblk0p13")),
        "_b" => (String::from("_a"), String::from("/dev/mmcblk0p12")),
        _ => (String::from("unknown"), String::from("unknown")),
    };
    let inactive_probe = probe_inactive_slot_readonly(&inactive_root_dev);
    let erofs_stats = read_erofs_image_stats(&active_root_dev);
    SystemStatusResponse {
        hardware_model,
        os_version,
        build_time,
        active_slot,
        active_root_dev,
        inactive_slot,
        inactive_root_dev,
        active_slot_hardened: check_active_slot_hardened(),
        inactive_slot_hardened: inactive_probe.hardened,
        inactive_slot_recipe_id: inactive_probe.recipe_id,
        inactive_slot_recipe_rev: inactive_probe.recipe_rev,
        erofs_block_size: erofs_stats.map(|s| s.0),
        erofs_blocks: erofs_stats.map(|s| s.1),
        erofs_image_bytes: erofs_stats.map(|s| s.2),
        ab_state: read_ab_misc_state(),
        memory: read_memory_status(),
        userdisk: read_userdisk_status(),
        cpu: read_cpu_status(),
        load_avg: read_loadavg_status(),
        wifi_ips: read_wifi_ips(),
        ota_disabled: check_ota_disabled(),
    }
}

pub fn handle_slot_action(req: SlotActionRequest) -> Result<SlotActionResponse, String> {
    let flag = match req.action.as_str() {
        "confirm" => "--misc=now",
        "rollback" => "--misc=clear",
        // Never allow --misc=check or recovery_other_system!
        other => return Err(format!("不支持的槽位操作：{other}（仅允许 confirm 或 rollback）")),
    };
    let out = Command::new("/usr/bin/update_engine")
        .arg(flag)
        .output_timeout(ACTION_TIMEOUT)
        .map_err(|e| format!("调用 update_engine 失败：{e}"))?;
    if !out.status.success() {
        return Err(format!(
            "update_engine {flag} 执行失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(SlotActionResponse {
        ok: true,
        action: req.action,
        ab_state: read_ab_misc_state(),
    })
}

pub fn schedule_device_reboot() {
    services::custom::before_reboot();
    thread::spawn(|| {
        thread::sleep(Duration::from_millis(350));
        let _ = Command::new("/bin/sync").output_timeout(QUERY_TIMEOUT);
        let ok = Command::new("/sbin/reboot")
            .output_timeout(QUERY_TIMEOUT)
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !ok {
            let _ = Command::new("/sbin/reboot")
                .arg("-f")
                .output_timeout(QUERY_TIMEOUT);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_update_engine_display_output() {
        let sample = "\
slot.[0]->priority = 14.
slot.[0]->successful_boot = 0.
slot.[0]->tries_remaining = 3.
slot.[1]->priority = 15.
slot.[1]->successful_boot = 1.
slot.[1]->tries_remaining = 3.
last_boot : 1.
calculate crc32: 4a4f6b86.
local crc32: 4a4f6b86.
";
        let state = parse_update_engine_display(sample);
        assert_eq!(state.slot_a.priority, 14);
        assert_eq!(state.slot_b.priority, 15);
        assert_eq!(state.slot_b.successful_boot, 1);
        assert_eq!(state.last_boot, Some(1));
        assert!(state.crc_valid);
    }

    #[test]
    fn classifies_running_from_binary_path() {
        assert_eq!(
            classify_running_from_path("/userdisk/ydopen/bin/ydopen-agent"),
            "userdisk"
        );
        assert_eq!(
            classify_running_from_path("/userdisk/ydopen/bin/ydopen-agent (deleted)"),
            "userdisk"
        );
        assert_eq!(
            classify_running_from_path("/usr/bin/ydopen-agent"),
            "rootfs-fallback"
        );
        assert_eq!(
            classify_running_from_path("/usr/bin/ydopen-agent (deleted)"),
            "rootfs-fallback"
        );
        assert_eq!(
            classify_running_from_path("/tmp/ydopen-agent-dev"),
            "custom"
        );
    }

    #[test]
    fn parses_ydopen_release_tolerating_legacy_and_unknown_fields() {
        let modern = "\
# Ydopen read-only trampoline metadata
schema=2
recipe_id=cv1813-x8-gen1
recipe_rev=1
os_version=4.61.0
unknown_future_key=hello
";
        assert_eq!(
            parse_ydopen_release(modern),
            ReleaseMetadata {
                recipe_id: Some(String::from("cv1813-x8-gen1")),
                recipe_rev: Some(1),
            }
        );

        let legacy = "schema=1\nsource_slot=_b\ntarget_slot=_a\nos_version=4.61.0\n";
        assert_eq!(
            parse_ydopen_release(legacy),
            ReleaseMetadata {
                recipe_id: None,
                recipe_rev: None,
            }
        );
    }

    #[test]
    fn parses_proc_stat_and_computes_cpu_usage() {
        let s1 = "\
cpu  100 10 40 800 50 0 0 0 0 0
cpu0 50 5 20 400 25 0 0 0 0 0
cpu1 50 5 20 400 25 0 0 0 0 0
intr 12345
";
        let s2 = "\
cpu  140 10 60 840 50 0 0 0 0 0
cpu0 70 5 30 420 25 0 0 0 0 0
cpu1 70 5 30 420 25 0 0 0 0 0
";
        let (p1, cores1) = parse_proc_stat(s1);
        let (p2, cores2) = parse_proc_stat(s2);
        assert_eq!(cores1, 2);
        assert_eq!(cores2, 2);
        // total delta = 100, idle delta = 40 -> busy = 60%
        let pct = compute_cpu_usage_percent(p1.unwrap(), p2.unwrap());
        assert_eq!(pct, Some(60.0));
    }

    #[test]
    fn parses_proc_loadavg() {
        let parsed = parse_loadavg("0.42 0.38 0.31 1/98 1234\n").unwrap();
        assert!((parsed.one - 0.42).abs() < 1e-4);
        assert!((parsed.five - 0.38).abs() < 1e-4);
        assert!((parsed.fifteen - 0.31).abs() < 1e-4);
        assert!(parse_loadavg("invalid").is_none());
    }

    #[test]
    fn probes_mounted_slot_dir_and_rejects_incomplete_tree() {
        let base = std::env::temp_dir().join(format!(
            "ydopen-slot-probe-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("etc")).unwrap();

        // 缺少 /Version（模拟半写态/损坏挂载）必须返回 None，拒绝落缓存
        assert!(probe_mounted_slot_dir(&base).is_none());

        // 空 /Version 同样视为不稳定
        fs::write(base.join("Version"), "   \n").unwrap();
        assert!(probe_mounted_slot_dir(&base).is_none());

        // 原厂目录：有 /Version，无 ydopen-release 与 S98ydopen-agent
        fs::write(base.join("Version"), "Version: 4.61.2\n").unwrap();
        let stock = probe_mounted_slot_dir(&base).unwrap();
        assert_eq!(stock.hardened, Some(false));
        assert_eq!(stock.recipe_id, None);
        assert_eq!(stock.recipe_rev, None);

        // 硬化目录：有 /Version 和 /etc/ydopen-release
        fs::write(
            base.join("etc/ydopen-release"),
            "schema=2\nrecipe_id=cv1813-x8-gen1\nrecipe_rev=1\n",
        )
        .unwrap();
        let hardened = probe_mounted_slot_dir(&base).unwrap();
        assert_eq!(hardened.hardened, Some(true));
        assert_eq!(hardened.recipe_id.as_deref(), Some("cv1813-x8-gen1"));
        assert_eq!(hardened.recipe_rev, Some(1));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn parses_version_build_time_and_erofs_superblock_size() {
        let (ver, bt) = parse_version_text("Version: 4.61.2\nBuild_Time: 2026-01-01 12:00:00\n");
        assert_eq!(ver, "4.61.2");
        assert_eq!(bt.as_deref(), Some("2026-01-01 12:00:00"));

        let mut sb = [0u8; 64];
        sb[0..4].copy_from_slice(&EROFS_SUPER_MAGIC_V1.to_le_bytes());
        sb[0x0c] = 12; // 4096
        sb[0x24..0x28].copy_from_slice(&1024u32.to_le_bytes());
        assert_eq!(parse_erofs_superblock_bytes(&sb), Some((4096, 1024, 4_194_304)));

        sb[0..4].copy_from_slice(&0u32.to_le_bytes());
        assert_eq!(parse_erofs_superblock_bytes(&sb), None);
    }
}
