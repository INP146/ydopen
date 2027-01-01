//! What a user-defined service runs. One file per service, so a damaged one affects only itself.

use super::super::{is_builtin, store};
use crate::paths::USERDISK_ROOT;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

const SCHEMA: u32 = 1;
const MAX_ID_LEN: usize = 48;
const MAX_NAME_CHARS: usize = 40;
const MAX_DESCRIPTION_CHARS: usize = 200;
const MAX_STOP_TIMEOUT_SEC: u32 = 60;
/// Set by the agent for every service, see `process.rs`.
pub const RESERVED_ENV_PREFIX: &str = "YDOPEN_";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum RestartPolicy {
    Never,
    #[default]
    OnFailure,
    Always,
}

/// The part that only takes effect when the process is started again.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    pub exec: Vec<String>,
    #[serde(default)]
    pub working_directory: Option<String>,
    #[serde(default)]
    pub environment: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Definition {
    pub schema: u32,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub exec: Vec<String>,
    #[serde(default)]
    pub working_directory: Option<String>,
    #[serde(default)]
    pub environment: BTreeMap<String, String>,
    #[serde(default)]
    pub restart: RestartPolicy,
    #[serde(default = "default_stop_timeout")]
    pub stop_timeout_sec: u32,
}

fn default_stop_timeout() -> u32 {
    10
}

pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

impl Definition {
    pub fn launch(&self) -> Launch {
        Launch {
            exec: self.exec.clone(),
            working_directory: self.working_directory.clone(),
            environment: self.environment.clone(),
        }
    }

    pub fn stop_timeout(&self) -> Duration {
        Duration::from_secs(u64::from(self.stop_timeout_sec))
    }

    pub fn validate(&self) -> Result<(), String> {
        let single_line = |s: &str| !s.chars().any(char::is_control);
        if self.schema != SCHEMA {
            return Err(format!("不支持的定义版本 {}", self.schema));
        }
        if self.name.trim().is_empty()
            || self.name.chars().count() > MAX_NAME_CHARS
            || !single_line(&self.name)
        {
            return Err(format!("名称不能为空，且不超过 {MAX_NAME_CHARS} 个字符"));
        }
        if self.description.chars().count() > MAX_DESCRIPTION_CHARS
            || !single_line(&self.description)
        {
            return Err(format!("说明不能换行，且不超过 {MAX_DESCRIPTION_CHARS} 个字符"));
        }
        if !self.exec.first().is_some_and(|p| p.starts_with('/')) {
            return Err(String::from("要运行的程序必须写绝对路径"));
        }
        if self.exec.iter().any(|arg| arg.contains('\0')) {
            return Err(String::from("程序参数包含无效字符"));
        }
        if let Some(dir) = &self.working_directory {
            if !dir.starts_with('/') || dir.contains('\0') {
                return Err(String::from("工作目录必须是绝对路径"));
            }
        }
        for (key, value) in &self.environment {
            if key.is_empty() || key.contains(['=', '\0']) || value.contains('\0') {
                return Err(format!("环境变量 {key:?} 无效"));
            }
            if key.starts_with(RESERVED_ENV_PREFIX) {
                return Err(format!("环境变量 {key} 使用了保留前缀 {RESERVED_ENV_PREFIX}"));
            }
        }
        if !(1..=MAX_STOP_TIMEOUT_SEC).contains(&self.stop_timeout_sec) {
            return Err(format!("停止等待时间须为 1 到 {MAX_STOP_TIMEOUT_SEC} 秒"));
        }
        Ok(())
    }
}

pub fn file_of(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

fn parse(bytes: &[u8]) -> Result<Definition, String> {
    let definition: Definition =
        serde_json::from_slice(bytes).map_err(|e| format!("定义文件格式错误：{e}"))?;
    definition.validate()?;
    Ok(definition)
}

/// Unusable files are returned as errors, so the service stays visible and can be repaired.
/// Files whose name is not a valid id are skipped: they could not be addressed anyway.
pub fn load_all(dir: &Path) -> BTreeMap<String, Result<Definition, String>> {
    let mut found = BTreeMap::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let file_name = entry.file_name();
        let Some(id) = file_name.to_str().and_then(|n| n.strip_suffix(".json")) else {
            continue;
        };
        if !is_valid_id(id) || is_builtin(id) {
            continue;
        }
        let definition = fs::read(entry.path())
            .map_err(|e| format!("读取定义文件失败：{e}"))
            .and_then(|bytes| parse(&bytes));
        found.insert(id.to_string(), definition);
    }
    found
}

pub fn save(dir: &Path, id: &str, definition: &Definition) -> Result<(), String> {
    store::write_json(&file_of(dir, id), definition)
}

/// Uploaded files have no execute permission. Limited to regular files on the user partition.
pub fn make_executable(program: &str) -> Result<(), String> {
    let real = fs::canonicalize(program).map_err(|e| format!("找不到程序 {program}：{e}"))?;
    let meta = fs::metadata(&real).map_err(|e| format!("读取 {program} 失败：{e}"))?;
    if !meta.is_file() || !real.starts_with(USERDISK_ROOT) {
        return Err(format!("只能给 {USERDISK_ROOT} 内的文件添加可执行权限"));
    }
    let mode = meta.permissions().mode();
    fs::set_permissions(&real, fs::Permissions::from_mode(mode | 0o111))
        .map_err(|e| format!("给 {program} 添加可执行权限失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(patch: serde_json::Value) -> Result<Definition, String> {
        let mut value = serde_json::json!({
            "schema": 1, "name": "示例", "exec": ["/userdisk/apps/demo", "--port", "8080"]
        });
        for (key, field) in patch.as_object().unwrap() {
            value[key] = field.clone();
        }
        parse(value.to_string().as_bytes())
    }

    #[test]
    fn fills_in_defaults() {
        let definition = sample(serde_json::json!({})).unwrap();
        assert_eq!(definition.restart, RestartPolicy::OnFailure);
        assert_eq!(definition.stop_timeout_sec, 10);
    }

    #[test]
    fn rejects_unusable_definitions() {
        for patch in [
            serde_json::json!({ "schema": 2 }),
            serde_json::json!({ "name": "  " }),
            serde_json::json!({ "name": "a\nb" }),
            serde_json::json!({ "exec": [] }),
            serde_json::json!({ "exec": ["demo"] }),
            serde_json::json!({ "exec": ["/bin/demo", "a\0b"] }),
            serde_json::json!({ "workingDirectory": "apps" }),
            serde_json::json!({ "environment": { "A=B": "1" } }),
            serde_json::json!({ "environment": { "YDOPEN_SERVICE_ID": "x" } }),
            serde_json::json!({ "restart": "sometimes" }),
            serde_json::json!({ "stopTimeoutSec": 0 }),
            serde_json::json!({ "restrat": "always" }),
        ] {
            assert!(sample(patch.clone()).is_err(), "{patch}");
        }
    }

    #[test]
    fn accepts_only_safe_ids() {
        for id in ["demo", "my-app-2", "0"] {
            assert!(is_valid_id(id), "{id}");
        }
        let long = "a".repeat(MAX_ID_LEN + 1);
        for id in ["", "-a", "Demo", "a.b", "../a", "a/b", "a_b", &long] {
            assert!(!is_valid_id(id), "{id}");
        }
    }

    #[test]
    fn a_damaged_file_only_affects_its_own_service() {
        let dir = std::env::temp_dir().join(format!("ydopen-definitions-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        save(&dir, "good", &sample(serde_json::json!({})).unwrap()).unwrap();
        for (name, text) in [("bad.json", "{"), ("ssh.json", "{}"), ("No.json", "{}"), ("x", "")] {
            fs::write(dir.join(name), text).unwrap();
        }
        let all = load_all(&dir);
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(all.keys().collect::<Vec<_>>(), ["bad", "good"]);
        assert!(all["good"].is_ok() && all["bad"].is_err());
    }
}
