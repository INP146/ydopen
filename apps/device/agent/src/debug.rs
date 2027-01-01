use crate::paths::{LOGS_DIR, RUNTIME_DIR};
use crate::proc::{CommandTimeoutExt, ACTION_TIMEOUT, QUERY_TIMEOUT};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, SystemTime};

const DEFAULT_LOG_MAX_BYTES: usize = 64 * 1024;
const MIN_LOG_MAX_BYTES: usize = 1024;
const MAX_LOG_MAX_BYTES: usize = 256 * 1024;
/// Copy-truncate rotation threshold per managed Ydopen log file (`ydopen-agent.log`, `sshd.log`).
pub const MAX_MANAGED_LOG_FILE_BYTES: u64 = 512 * 1024;
const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogClearRequest {
    pub source: String,
}

impl LogClearRequest {
    pub fn from_query(q: &HashMap<String, String>) -> Result<Self, String> {
        let source = q
            .get("source")
            .cloned()
            .ok_or_else(|| String::from("缺少 source 参数"))?;
        Ok(Self { source })
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LogReadResponse {
    pub source: String,
    pub path: Option<String>,
    pub selected_file: Option<String>,
    pub available_files: Vec<String>,
    pub exists: bool,
    pub total_bytes: u64,
    pub truncated: bool,
    pub content: String,
}

pub fn clamp_log_max_bytes(requested: Option<usize>) -> usize {
    requested
        .unwrap_or(DEFAULT_LOG_MAX_BYTES)
        .clamp(MIN_LOG_MAX_BYTES, MAX_LOG_MAX_BYTES)
}

pub fn is_safe_log_filename(name: &str) -> bool {
    !name.is_empty()
        && name.ends_with(".log")
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

pub fn read_file_tail_utf8(path: &Path, max_bytes: usize) -> Result<(u64, bool, String), String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取日志元数据失败：{e}"))?;
    let total_bytes = meta.len();
    if total_bytes == 0 {
        return Ok((0, false, String::new()));
    }

    let mut file = File::open(path).map_err(|e| format!("打开日志文件失败：{e}"))?;
    let limit = max_bytes.clamp(MIN_LOG_MAX_BYTES, MAX_LOG_MAX_BYTES) as u64;
    let truncated = total_bytes > limit;
    if truncated {
        file.seek(SeekFrom::End(-(limit as i64)))
            .map_err(|e| format!("定位日志尾部失败：{e}"))?;
    }

    let mut buf = Vec::with_capacity(limit.min(total_bytes) as usize);
    file.read_to_end(&mut buf)
        .map_err(|e| format!("读取日志内容失败：{e}"))?;

    let slice = if truncated {
        match buf.iter().position(|&b| b == b'\n') {
            Some(pos) if pos + 1 < buf.len() => &buf[pos + 1..],
            _ => &buf[..],
        }
    } else {
        &buf[..]
    };

    Ok((total_bytes, truncated, String::from_utf8_lossy(slice).into_owned()))
}

fn list_applog_files_sorted(applog_dir: &Path) -> Vec<(String, SystemTime)> {
    let Ok(entries) = fs::read_dir(applog_dir) else {
        return Vec::new();
    };
    let mut files: Vec<(String, SystemTime)> = entries
        .flatten()
        .filter_map(|entry| {
            let file_name = entry.file_name().into_string().ok()?;
            if !is_safe_log_filename(&file_name) || !file_name.starts_with("DictPen_") {
                return None;
            }
            let meta = entry.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            Some((file_name, mtime))
        })
        .collect();

    files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    files
}

pub fn read_device_log_with_roots(
    source: &str,
    requested_file: Option<&str>,
    max_bytes: Option<usize>,
    ydopen_logs_dir: &Path,
    runtime_dir: &Path,
    applog_dir: &Path,
) -> Result<LogReadResponse, String> {
    let limit = clamp_log_max_bytes(max_bytes);
    match source {
        "agent" => {
            let primary = ydopen_logs_dir.join("ydopen-agent.log");
            let fallback = runtime_dir.join("ydopen-agent.log");
            let target = if primary.exists() || !fallback.exists() {
                primary
            } else {
                fallback
            };
            let selected = Some(String::from("ydopen-agent.log"));
            if !target.exists() {
                return Ok(LogReadResponse {
                    source: String::from("agent"),
                    path: Some(target.to_string_lossy().into_owned()),
                    selected_file: selected,
                    available_files: vec![String::from("ydopen-agent.log")],
                    exists: false,
                    total_bytes: 0,
                    truncated: false,
                    content: String::new(),
                });
            }
            let (total_bytes, truncated, content) = read_file_tail_utf8(&target, limit)?;
            Ok(LogReadResponse {
                source: String::from("agent"),
                path: Some(target.to_string_lossy().into_owned()),
                selected_file: selected,
                available_files: vec![String::from("ydopen-agent.log")],
                exists: true,
                total_bytes,
                truncated,
                content,
            })
        }
        "sshd" => {
            let primary = ydopen_logs_dir.join("sshd.log");
            let fallback = runtime_dir.join("sshd.log");
            let target = if primary.exists() || !fallback.exists() {
                primary
            } else {
                fallback
            };
            let selected = Some(String::from("sshd.log"));
            if !target.exists() {
                return Ok(LogReadResponse {
                    source: String::from("sshd"),
                    path: Some(target.to_string_lossy().into_owned()),
                    selected_file: selected,
                    available_files: vec![String::from("sshd.log")],
                    exists: false,
                    total_bytes: 0,
                    truncated: false,
                    content: String::new(),
                });
            }
            let (total_bytes, truncated, content) = read_file_tail_utf8(&target, limit)?;
            Ok(LogReadResponse {
                source: String::from("sshd"),
                path: Some(target.to_string_lossy().into_owned()),
                selected_file: selected,
                available_files: vec![String::from("sshd.log")],
                exists: true,
                total_bytes,
                truncated,
                content,
            })
        }
        "miniapp" => {
            let sorted = list_applog_files_sorted(applog_dir);
            let available_files: Vec<String> = sorted.into_iter().map(|(name, _)| name).collect();
            let chosen_name: Option<String> = match requested_file.filter(|s| !s.is_empty()) {
                Some(req_name) => {
                    if !is_safe_log_filename(req_name) {
                        return Err(format!("无效的日志文件名：{req_name}"));
                    }
                    Some(req_name.to_string())
                }
                None => available_files.first().cloned(),
            };

            let Some(file_name) = chosen_name else {
                return Ok(LogReadResponse {
                    source: String::from("miniapp"),
                    path: None,
                    selected_file: None,
                    available_files,
                    exists: false,
                    total_bytes: 0,
                    truncated: false,
                    content: String::new(),
                });
            };

            let target: PathBuf = applog_dir.join(&file_name);
            if !target.exists() {
                return Ok(LogReadResponse {
                    source: String::from("miniapp"),
                    path: Some(target.to_string_lossy().into_owned()),
                    selected_file: Some(file_name),
                    available_files,
                    exists: false,
                    total_bytes: 0,
                    truncated: false,
                    content: String::new(),
                });
            }
            let (total_bytes, truncated, content) = read_file_tail_utf8(&target, limit)?;
            Ok(LogReadResponse {
                source: String::from("miniapp"),
                path: Some(target.to_string_lossy().into_owned()),
                selected_file: Some(file_name),
                available_files,
                exists: true,
                total_bytes,
                truncated,
                content,
            })
        }
        "ota" => {
            let target = applog_dir.join("ota.log");
            let selected = Some(String::from("ota.log"));
            if !target.exists() {
                return Ok(LogReadResponse {
                    source: String::from("ota"),
                    path: Some(target.to_string_lossy().into_owned()),
                    selected_file: selected,
                    available_files: vec![String::from("ota.log")],
                    exists: false,
                    total_bytes: 0,
                    truncated: false,
                    content: String::new(),
                });
            }
            let (total_bytes, truncated, content) = read_file_tail_utf8(&target, limit)?;
            Ok(LogReadResponse {
                source: String::from("ota"),
                path: Some(target.to_string_lossy().into_owned()),
                selected_file: selected,
                available_files: vec![String::from("ota.log")],
                exists: true,
                total_bytes,
                truncated,
                content,
            })
        }
        other => Err(format!("不支持的日志源：{other}（可选 agent / sshd / miniapp / ota）")),
    }
}

/// Truncates an existing log file in-place (`set_len(0)`) without unlinking its inode, so live
/// `O_APPEND` descriptors (`ydopen-agent` stderr and `sshd -E`) keep writing from offset 0.
fn truncate_log_in_place(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(path)
        .map_err(|e| format!("清空日志文件 {} 失败：{e}", path.display()))?;
    let _ = file.set_len(0);
    Ok(())
}

/// Copy-truncate rotation: archives `path` to `<path>.1` and truncates `path` in-place once
/// its size exceeds `max_bytes`, preserving open `O_APPEND` file descriptors.
pub fn rotate_log_file_if_oversized(path: &Path, max_bytes: u64) -> Result<bool, String> {
    let Ok(meta) = fs::metadata(path) else {
        return Ok(false);
    };
    if !meta.is_file() || meta.len() <= max_bytes {
        return Ok(false);
    }
    let archive = PathBuf::from(format!("{}.1", path.display()));
    let _ = fs::copy(path, &archive);
    truncate_log_in_place(path)?;
    Ok(true)
}

pub fn rotate_managed_logs_with_roots(ydopen_logs_dir: &Path, runtime_dir: &Path) {
    for dir in [ydopen_logs_dir, runtime_dir] {
        for name in ["ydopen-agent.log", "sshd.log"] {
            let _ = rotate_log_file_if_oversized(&dir.join(name), MAX_MANAGED_LOG_FILE_BYTES);
        }
    }
}

pub fn rotate_default_managed_logs() {
    rotate_managed_logs_with_roots(Path::new(LOGS_DIR), Path::new(RUNTIME_DIR));
}

/// Clears a Ydopen-managed log file (`agent` or `sshd`) in-place and removes its `.1` rotated
/// archive, while refusing to touch stock Youdao `applog` files (`miniapp` / `ota`).
pub fn clear_device_log_with_roots(
    source: &str,
    ydopen_logs_dir: &Path,
    runtime_dir: &Path,
    applog_dir: &Path,
) -> Result<LogReadResponse, String> {
    let file_name = match source {
        "agent" => "ydopen-agent.log",
        "sshd" => "sshd.log",
        "miniapp" | "ota" => {
            return Err(format!(
                "安全限制：不允许清空原厂系统日志（{source}），仅支持清空 agent 或 sshd 日志"
            ));
        }
        other => {
            return Err(format!("不支持的日志源：{other}（仅允许清空 agent 或 sshd）"));
        }
    };

    for dir in [ydopen_logs_dir, runtime_dir] {
        let target = dir.join(file_name);
        truncate_log_in_place(&target)?;
        let rotated = dir.join(format!("{file_name}.1"));
        if rotated.exists() {
            let _ = fs::remove_file(rotated);
        }
    }

    read_device_log_with_roots(source, None, None, ydopen_logs_dir, runtime_dir, applog_dir)
}

pub fn capture_screen_png(runtime_dir: &Path) -> Result<Vec<u8>, String> {
    fs::create_dir_all(runtime_dir).map_err(|e| format!("创建截图暂存目录失败：{e}"))?;
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_png = runtime_dir.join(format!("capture-{}-{stamp}.png", std::process::id()));

    let _ = Command::new("/usr/bin/hal-screen")
        .arg("on")
        .output_timeout(QUERY_TIMEOUT);
    thread::sleep(Duration::from_millis(250));

    let capture_res = Command::new("/usr/bin/miniapp_cli")
        .args(["capture", &tmp_png.to_string_lossy()])
        .output_timeout(ACTION_TIMEOUT);

    let result = (|| -> Result<Vec<u8>, String> {
        let out = capture_res.map_err(|e| format!("调用 miniapp_cli capture 失败：{e}"))?;
        crate::miniapp::validate_miniapp_cli_output(
            &String::from_utf8_lossy(&out.stdout),
            &String::from_utf8_lossy(&out.stderr),
        )?;
        let bytes = fs::read(&tmp_png).map_err(|e| format!("读取截图 PNG 失败：{e}"))?;
        if bytes.len() < 24 || &bytes[..8] != PNG_SIGNATURE {
            return Err(String::from("设备生成的截图不是有效的 PNG 文件"));
        }
        Ok(bytes)
    })();

    let _ = fs::remove_file(&tmp_png);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_safe_log_filenames() {
        assert!(is_safe_log_filename("DictPen_20261228.log"));
        assert!(is_safe_log_filename("ydopen-agent.log"));
        assert!(!is_safe_log_filename("../etc/shadow.log"));
        assert!(!is_safe_log_filename("sub/DictPen_1.log"));
        assert!(!is_safe_log_filename("DictPen_1.txt"));
    }

    #[test]
    fn reads_tail_aligned_to_line_boundary() {
        let temp = std::env::temp_dir().join(format!(
            "ydopen-log-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&temp).unwrap();
        let applog = temp.join("applog");
        fs::create_dir_all(&applog).unwrap();

        let mut big = String::new();
        for idx in 0..120 {
            big.push_str(&format!("line-{idx:04}-payload-0123456789abcdef\n"));
        }
        fs::write(applog.join("DictPen_20261228_01.log"), big.as_bytes()).unwrap();

        let res = read_device_log_with_roots(
            "miniapp",
            None,
            Some(1024),
            &temp.join("logs"),
            &temp.join("run"),
            &applog,
        )
        .unwrap();
        assert!(res.exists);
        assert!(res.truncated);
        assert_eq!(res.selected_file.as_deref(), Some("DictPen_20261228_01.log"));
        assert!(res.content.starts_with("line-"));
        assert!(res.content.ends_with("line-0119-payload-0123456789abcdef\n"));

        // Non-existent agent log returns exists=false cleanly
        let missing = read_device_log_with_roots(
            "agent",
            None,
            None,
            &temp.join("logs"),
            &temp.join("run"),
            &applog,
        )
        .unwrap();
        assert!(!missing.exists);
        assert_eq!(missing.content, "");

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn rotates_and_clears_managed_logs_in_place_without_touching_stock_applog() {
        use std::os::unix::fs::MetadataExt;

        let temp = std::env::temp_dir().join(format!(
            "ydopen-log-rotate-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let logs_dir = temp.join("logs");
        let run_dir = temp.join("run");
        let applog_dir = temp.join("applog");
        fs::create_dir_all(&logs_dir).unwrap();
        fs::create_dir_all(&run_dir).unwrap();
        fs::create_dir_all(&applog_dir).unwrap();

        let agent_log = logs_dir.join("ydopen-agent.log");
        fs::write(&agent_log, vec![b'x'; 2048]).unwrap();
        let original_inode = fs::metadata(&agent_log).unwrap().ino();

        // Copy-truncate rotation archives `.1` and preserves the active inode
        let rotated = rotate_log_file_if_oversized(&agent_log, 1024).unwrap();
        assert!(rotated);
        assert_eq!(fs::metadata(&agent_log).unwrap().len(), 0);
        assert_eq!(fs::metadata(&agent_log).unwrap().ino(), original_inode);
        assert_eq!(fs::metadata(logs_dir.join("ydopen-agent.log.1")).unwrap().len(), 2048);

        // Append new text and clear via API helper: truncates active file AND removes `.1`
        fs::write(&agent_log, b"2026-12-28 06:00:00 INFO  [worker] ready\n").unwrap();
        let cleared =
            clear_device_log_with_roots("agent", &logs_dir, &run_dir, &applog_dir).unwrap();
        assert!(cleared.exists);
        assert_eq!(cleared.total_bytes, 0);
        assert_eq!(cleared.content, "");
        assert_eq!(fs::metadata(&agent_log).unwrap().ino(), original_inode);
        assert!(!logs_dir.join("ydopen-agent.log.1").exists());

        // Refuses to clear stock `miniapp` or `ota` logs
        fs::write(applog_dir.join("ota.log"), b"stock-ota").unwrap();
        assert!(clear_device_log_with_roots("ota", &logs_dir, &run_dir, &applog_dir).is_err());
        assert!(clear_device_log_with_roots("miniapp", &logs_dir, &run_dir, &applog_dir).is_err());
        assert_eq!(fs::read(applog_dir.join("ota.log")).unwrap(), b"stock-ota");

        let _ = fs::remove_dir_all(&temp);
    }
}
