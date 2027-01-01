use crate::logging;
use crate::paths::{APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH, MINIAPP_PKG_ROOT, RUNTIME_DIR};
use crate::proc::{CommandTimeoutExt, ACTION_TIMEOUT, INSTALL_TIMEOUT, QUERY_TIMEOUT};
use crate::services::{self, ServiceUnitId, ServiceUnitOp};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

const MAX_AMR_UPLOAD_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledMiniappInfo {
    pub app_id: String,
    pub app_name: String,
    pub version: String,
    pub support_uninstall: bool,
    pub is_system_app: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppsListResponse {
    pub apps: Vec<InstalledMiniappInfo>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MiniappGuardStatus {
    /// Authoritative persistent system-service config (`enabled` on cold boot + supervised).
    pub enabled: bool,
    /// Authoritative live service switch (`service start/stop` desired state).
    pub active: bool,
    /// Observed `/userdata/.disable_app_whitelist_clean` presence on disk.
    pub flag_present: bool,
    pub last_error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniappGuardActionRequest {
    pub action: String,
}

impl MiniappGuardActionRequest {
    pub fn from_query(q: &HashMap<String, String>) -> Result<Self, String> {
        let action = q
            .get("action")
            .cloned()
            .ok_or_else(|| String::from("缺少 action 参数"))?;
        Ok(Self { action })
    }
}

/// Reconciles `flag_path` (`/userdata/.disable_app_whitelist_clean`) toward `desired_active`.
/// Returns `Ok(true)` if the on-disk flag file was created or removed during this call.
/// If the parent directory (`/userdata`) does not exist (e.g. inside a host Linux test container),
/// skips mutation without creating `/userdata` or reporting an error.
pub fn reconcile_miniapp_guard_at(flag_path: &Path, desired_active: bool) -> Result<bool, String> {
    let Some(parent) = flag_path.parent() else {
        return Err(format!("无效的白名单防清退标记路径：{}", flag_path.display()));
    };
    if !parent.is_dir() {
        return Ok(false);
    }

    if desired_active {
        if flag_path.is_file() {
            return Ok(false);
        }
        if flag_path.is_dir() {
            fs::remove_dir_all(flag_path).map_err(|e| {
                format!("清理异常目录 {} 失败：{e}", flag_path.display())
            })?;
        }
        fs::write(flag_path, b"1\n")
            .map_err(|e| format!("写入 {} 失败：{e}", flag_path.display()))?;
        let _ = fs::set_permissions(flag_path, fs::Permissions::from_mode(0o644));
        Ok(true)
    } else {
        if !flag_path.exists() {
            return Ok(false);
        }
        if flag_path.is_dir() {
            fs::remove_dir_all(flag_path)
                .map_err(|e| format!("移除 {} 失败：{e}", flag_path.display()))?;
        } else {
            fs::remove_file(flag_path)
                .map_err(|e| format!("移除 {} 失败：{e}", flag_path.display()))?;
        }
        Ok(true)
    }
}

pub fn reconcile_miniapp_guard() {
    let snap = services::get_unit_snapshot(ServiceUnitId::AppWhitelistGuard);
    let flag_path = Path::new(APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH);
    match reconcile_miniapp_guard_at(flag_path, snap.active) {
        Ok(changed) => {
            let _ = services::set_last_miniapp_guard_error(None);
            if changed {
                logging::info(
                    "app-guard",
                    if snap.active {
                        "已写入 /userdata/.disable_app_whitelist_clean（拦截原厂桌面云端白名单清退）"
                    } else {
                        "已移除 /userdata/.disable_app_whitelist_clean（恢复原厂桌面云端白名单策略）"
                    },
                );
            }
        }
        Err(err) => {
            if services::set_last_miniapp_guard_error(Some(err.clone())) {
                logging::warn("app-guard", &err);
            }
        }
    }
}

pub fn get_miniapp_guard_status() -> MiniappGuardStatus {
    let snap = services::get_unit_snapshot(ServiceUnitId::AppWhitelistGuard);
    MiniappGuardStatus {
        enabled: snap.enabled,
        active: snap.active,
        flag_present: Path::new(APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH).is_file(),
        last_error: services::get_last_miniapp_guard_error(),
    }
}

pub fn handle_miniapp_guard_action(
    req: MiniappGuardActionRequest,
) -> Result<MiniappGuardStatus, String> {
    let op = match req.action.as_str() {
        "start" => ServiceUnitOp::Start,
        "stop" => ServiceUnitOp::Stop,
        "enable" => ServiceUnitOp::EnableService,
        "disable" => ServiceUnitOp::DisableService,
        other => {
            return Err(format!(
                "不支持的防清退服务操作：{other}（可选 start / stop / enable / disable）"
            ));
        }
    };

    let _guard = services::lock_reconcile();
    services::mutate_unit(ServiceUnitId::AppWhitelistGuard, op)?;
    reconcile_miniapp_guard();
    if let Some(err) = services::get_last_miniapp_guard_error() {
        return Err(err);
    }
    Ok(get_miniapp_guard_status())
}

pub fn validate_miniapp_cli_output(stdout: &str, stderr: &str) -> Result<Option<String>, String> {
    let combined = format!("{stdout}\n{stderr}");
    let mut found_ret = false;
    let mut app_id: Option<String> = None;
    for line in combined.lines() {
        let trimmed = line.trim();
        if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
            if start < end {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&trimmed[start..=end]) {
                    if let Some(ret) = val.get("ret").and_then(|v| v.as_i64()) {
                        found_ret = true;
                        if ret != 0 {
                            let msg = val.get("msg").and_then(|v| v.as_str()).unwrap_or("");
                            return Err(format!("miniapp_cli 返回失败 (ret={ret}) {msg}"));
                        }
                        if let Some(id) = val.get("appid").and_then(|v| v.as_str()) {
                            app_id = Some(id.to_string());
                        }
                    }
                }
            }
        }
    }
    if !found_ret {
        return Err(format!("miniapp_cli 未返回有效 JSON 状态：{}", combined.trim()));
    }
    Ok(app_id)
}

fn is_valid_app_id(app_id: &str) -> bool {
    !app_id.is_empty()
        && app_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn launch_miniapp_by_id(app_id: &str) -> Result<(), String> {
    if !is_valid_app_id(app_id) {
        return Err(String::from("无效的 appId"));
    }
    let _ = Command::new("/usr/bin/hal-screen")
        .arg("on")
        .output_timeout(QUERY_TIMEOUT);
    let out = Command::new("/usr/bin/miniapp_cli")
        .args(["start", app_id, "index"])
        .output_timeout(ACTION_TIMEOUT)
        .map_err(|e| format!("调用 miniapp_cli start 失败：{e}"))?;
    validate_miniapp_cli_output(
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
    )?;
    Ok(())
}

pub fn install_miniapp_amr<R: Read>(
    body: R,
    should_launch: bool,
    fallback_app_id: Option<&str>,
) -> Result<AppsListResponse, String> {
    let mut amr_bytes = Vec::new();
    body.take(MAX_AMR_UPLOAD_BYTES)
        .read_to_end(&mut amr_bytes)
        .map_err(|e| format!("读取 AMR 请求体失败：{e}"))?;
    if amr_bytes.len() < 4 || &amr_bytes[0..4] != b"PK\x03\x04" {
        return Err(String::from("上传内容不是有效的 AMR (ZIP) 包"));
    }

    {
        let _guard = services::lock_reconcile();
        reconcile_miniapp_guard();
    }

    fs::create_dir_all(RUNTIME_DIR).map_err(|e| format!("创建运行目录失败：{e}"))?;
    let tmp_amr = Path::new(RUNTIME_DIR).join("install-upload.amr");
    fs::write(&tmp_amr, &amr_bytes).map_err(|e| format!("写入临时 AMR 失败：{e}"))?;

    let install_res = Command::new("/usr/bin/miniapp_cli")
        .args(["install", &tmp_amr.to_string_lossy()])
        .output_timeout(INSTALL_TIMEOUT);
    let _ = fs::remove_file(&tmp_amr);

    let out = install_res.map_err(|e| format!("调用 miniapp_cli install 失败：{e}"))?;
    let installed_id = validate_miniapp_cli_output(
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
    )?;

    if should_launch {
        if let Some(id) = installed_id.or_else(|| fallback_app_id.map(str::to_string)) {
            let _ = launch_miniapp_by_id(&id);
        }
    }
    Ok(list_installed_miniapps())
}

pub fn uninstall_miniapp_by_id(app_id: &str) -> Result<AppsListResponse, String> {
    if !is_valid_app_id(app_id) {
        return Err(String::from("无效的 appId"));
    }
    let out = Command::new("/usr/bin/miniapp_cli")
        .args(["uninstall", app_id])
        .output_timeout(ACTION_TIMEOUT)
        .map_err(|e| format!("调用 miniapp_cli uninstall 失败：{e}"))?;
    validate_miniapp_cli_output(
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
    )?;
    Ok(list_installed_miniapps())
}

pub fn list_installed_miniapps() -> AppsListResponse {
    let mut apps = Vec::new();
    if let Ok(entries) = fs::read_dir(MINIAPP_PKG_ROOT) {
        for entry in entries.flatten() {
            let base = entry.path();
            let Some(manifest_path) = ["a", "b"]
                .into_iter()
                .map(|slot| base.join(slot).join("manifest.json"))
                .find(|p| p.exists())
            else {
                continue;
            };
            let Ok(raw) = fs::read_to_string(&manifest_path) else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                continue;
            };
            let app_id = val
                .get("appid")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| entry.file_name().to_string_lossy().into_owned());
            let app_name = val
                .get("appName")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown")
                .to_string();
            let version = val
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("0.0.0")
                .to_string();
            let support_uninstall = val
                .get("props")
                .and_then(|p| p.get("supportUnInstall"))
                .and_then(|v| v.as_bool())
                .unwrap_or_else(|| app_id.starts_with("8009"));
            apps.push(InstalledMiniappInfo {
                app_id,
                app_name,
                version,
                support_uninstall,
                is_system_app: !support_uninstall,
            });
        }
    }
    apps.sort_by(|a, b| a.app_id.cmp(&b.app_id));
    AppsListResponse { apps }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_miniapp_cli_json_status_lines() {
        let ok_id = validate_miniapp_cli_output(
            "[info] installing...\n{\"ret\":0,\"appid\":\"80090001\",\"msg\":\"ok\"}\n",
            "",
        )
        .unwrap();
        assert_eq!(ok_id.as_deref(), Some("80090001"));

        let err = validate_miniapp_cli_output("", "{\"ret\":-2,\"msg\":\"signature error\"}")
            .unwrap_err();
        assert!(err.contains("ret=-2"));

        let missing = validate_miniapp_cli_output("plain output without json", "").unwrap_err();
        assert!(missing.contains("未返回有效 JSON"));
    }

    #[test]
    fn reconciles_whitelist_clean_disable_flag_file() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "ydopen-miniapp-guard-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let userdata = tmp_dir.join("userdata");
        let flag = userdata.join(".disable_app_whitelist_clean");

        // Missing `/userdata` parent is safely skipped without creating `/userdata`.
        assert!(!reconcile_miniapp_guard_at(&flag, true).unwrap());
        assert!(!userdata.exists());

        fs::create_dir_all(&userdata).unwrap();
        // Activate creates the flag file with world-readable permissions for `/usr/bin/miniapp`.
        assert!(reconcile_miniapp_guard_at(&flag, true).unwrap());
        assert!(flag.is_file());
        assert_eq!(
            fs::metadata(&flag).unwrap().permissions().mode() & 0o777,
            0o644
        );
        // Second reconcile is idempotent.
        assert!(!reconcile_miniapp_guard_at(&flag, true).unwrap());

        // Deactivate removes the flag file.
        assert!(reconcile_miniapp_guard_at(&flag, false).unwrap());
        assert!(!flag.exists());
        assert!(!reconcile_miniapp_guard_at(&flag, false).unwrap());

        let _ = fs::remove_dir_all(tmp_dir);
    }
}
