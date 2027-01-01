//! Desired state of every service, kept apart from service definitions and observed processes.
//!
//! - `enabled` (`/userdisk/ydopen/config/services.json`): start the service on every cold boot.
//! - `active` (`/run/ydopen/services-runtime.json`): the service should be running right now.
//!   It survives agent restarts and falls back to `enabled` on a cold boot.
//!
//! External disruptions (stock `killall sshd`, unplugged cables) never change either bit.

use super::is_builtin;
use crate::paths::{DEFAULT_AGENT_PORT, PERSISTENT_SERVICES_FILE, RUNTIME_DIR};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
struct EnabledFile {
    schema: u32,
    enabled: BTreeMap<String, bool>,
}

#[derive(Serialize, Deserialize)]
struct ActiveFile {
    schema: u32,
    active: BTreeMap<String, bool>,
}

pub struct StorePaths {
    pub enabled_file: PathBuf,
    pub active_file: PathBuf,
}

impl StorePaths {
    pub fn for_listen_port(port: u16) -> Self {
        Self {
            enabled_file: PathBuf::from(PERSISTENT_SERVICES_FILE),
            active_file: if port == DEFAULT_AGENT_PORT {
                Path::new(RUNTIME_DIR).join("services-runtime.json")
            } else {
                std::env::temp_dir().join(format!("ydopen-services-runtime-{port}.json"))
            },
        }
    }
}

pub struct ServiceStore {
    paths: StorePaths,
    enabled: BTreeMap<String, bool>,
    active: BTreeMap<String, bool>,
}

impl ServiceStore {
    /// Missing or unreadable files mean defaults. They are never rewritten here, so a damaged
    /// file stays available for inspection until the user changes a setting.
    pub fn load(paths: StorePaths) -> Self {
        let enabled: BTreeMap<String, bool> = read_json::<EnabledFile>(&paths.enabled_file)
            .map(|f| f.enabled)
            .unwrap_or_default();
        let mut store = Self {
            active: BTreeMap::new(),
            enabled,
            paths,
        };
        match read_json::<ActiveFile>(&store.paths.active_file) {
            Some(file) => store.active = file.active,
            None => {
                // Freeze the boot state, so a later `disable` cannot stop a running service.
                let ids = super::BUILTIN_IDS.iter().map(|id| id.to_string());
                let ids: Vec<String> = ids.chain(store.enabled.keys().cloned()).collect();
                store.active = ids
                    .into_iter()
                    .map(|id| (id.clone(), store.is_enabled(&id)))
                    .collect();
                let _ = store.save_active();
            }
        }
        store
    }

    /// Built-in services default to on, which keeps SSH and USB ADB as rescue channels when
    /// `/userdisk` is damaged. Anything else defaults to off.
    pub fn is_enabled(&self, id: &str) -> bool {
        self.enabled.get(id).copied().unwrap_or_else(|| is_builtin(id))
    }

    pub fn is_active(&self, id: &str) -> bool {
        self.active
            .get(id)
            .copied()
            .unwrap_or_else(|| self.is_enabled(id))
    }

    pub fn set_enabled(&mut self, id: &str, value: bool) -> Result<(), String> {
        let previous = self.enabled.insert(id.to_string(), value);
        if previous == Some(value) {
            return Ok(());
        }
        let result = self.save_enabled();
        if result.is_err() {
            match previous {
                Some(old) => self.enabled.insert(id.to_string(), old),
                None => self.enabled.remove(id),
            };
        }
        result
    }

    /// `/run` is best effort: losing it only means falling back to `enabled`.
    pub fn set_active(&mut self, id: &str, value: bool) {
        if self.active.insert(id.to_string(), value) != Some(value) {
            let _ = self.save_active();
        }
    }

    /// Drops everything known about a deleted service.
    pub fn forget(&mut self, id: &str) -> Result<(), String> {
        if self.active.remove(id).is_some() {
            let _ = self.save_active();
        }
        match self.enabled.remove(id) {
            Some(_) => self.save_enabled(),
            None => Ok(()),
        }
    }

    fn save_enabled(&self) -> Result<(), String> {
        write_json(
            &self.paths.enabled_file,
            &EnabledFile {
                schema: 1,
                enabled: self.enabled.clone(),
            },
        )
    }

    fn save_active(&self) -> Result<(), String> {
        write_json(
            &self.paths.active_file,
            &ActiveFile {
                schema: 1,
                active: self.active.clone(),
            },
        )
    }
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

pub fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes =
        serde_json::to_vec_pretty(value).map_err(|e| format!("序列化服务状态失败：{e}"))?;
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(format!("无效的目标路径：{}", path.display()));
    };
    fs::create_dir_all(parent).map_err(|e| format!("创建目录 {} 失败：{e}", parent.display()))?;
    let tmp = parent.join(format!(
        ".{}.tmp-{}",
        name.to_string_lossy(),
        std::process::id()
    ));
    fs::write(&tmp, bytes).map_err(|e| format!("写入临时文件 {} 失败：{e}", tmp.display()))?;
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("原子替换 {} 失败：{e}", path.display())
    })
}

#[cfg(test)]
mod tests {
    use super::super::{APP_GUARD, SSH, USB_ADB};
    use super::*;

    struct TempStore(PathBuf);

    impl TempStore {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "ydopen-service-store-{tag}-{}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn paths(&self) -> StorePaths {
            StorePaths {
                enabled_file: self.0.join("config/services.json"),
                active_file: self.0.join("run/services-runtime.json"),
            }
        }

        fn load(&self) -> ServiceStore {
            ServiceStore::load(self.paths())
        }

        fn cold_boot(&self) -> ServiceStore {
            let _ = fs::remove_file(self.paths().active_file);
            self.load()
        }
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn rescue_services_default_to_on_and_others_to_off() {
        let temp = TempStore::new("defaults");
        for damaged in [None, Some("{not json"), Some(r#"{"schema":1,"ssh":{"enabled":false}}"#)] {
            if let Some(text) = damaged {
                fs::create_dir_all(temp.0.join("config")).unwrap();
                fs::write(temp.paths().enabled_file, text).unwrap();
            }
            let store = temp.cold_boot();
            for id in [SSH, USB_ADB, APP_GUARD] {
                assert!(store.is_enabled(id) && store.is_active(id), "{id}");
            }
            assert!(!store.is_enabled("demo") && !store.is_active("demo"));
            // Loading must not overwrite the damaged file.
            assert_eq!(
                fs::read_to_string(temp.paths().enabled_file).ok().as_deref(),
                damaged
            );
        }
    }

    #[test]
    fn stopping_lasts_until_the_next_cold_boot() {
        let temp = TempStore::new("stop");
        temp.load().set_active(USB_ADB, false);
        let hot_restart = temp.load();
        assert!(hot_restart.is_enabled(USB_ADB) && !hot_restart.is_active(USB_ADB));
        assert!(temp.cold_boot().is_active(USB_ADB));
    }

    #[test]
    fn autostart_changes_do_not_touch_the_running_state() {
        let temp = TempStore::new("autostart");
        let mut store = temp.load();
        store.set_enabled(SSH, false).unwrap();
        assert!(store.is_active(SSH));
        assert!(temp.load().is_active(SSH), "agent restart");
        let mut store = temp.cold_boot();
        assert!(!store.is_active(SSH));
        store.set_enabled(SSH, true).unwrap();
        assert!(!store.is_active(SSH));
    }

    #[test]
    fn a_failed_write_keeps_the_previous_setting() {
        let temp = TempStore::new("readonly");
        // A file where the config directory should be makes every write fail.
        fs::write(temp.0.join("config"), b"").unwrap();
        let mut store = temp.load();
        assert!(store.set_enabled(SSH, false).is_err());
        assert!(store.is_enabled(SSH));
    }
}
