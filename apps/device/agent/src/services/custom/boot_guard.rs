//! Stops user services from locking the device into a boot loop.
//!
//! A boot that starts user services is recorded first and cleared once it proved stable. After
//! several boots in a row that were never cleared, user services stay off until the user resumes.

use super::super::store;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const MAX_UNSTABLE_BOOTS: u32 = 3;
const STABLE_AFTER: Duration = Duration::from_secs(120);

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BootFile {
    schema: u32,
    boot_id: String,
    /// Boots in a row, including `boot_id`, that started user services and were never cleared.
    unstable_boots: u32,
    paused: bool,
}

pub struct BootGuard {
    path: PathBuf,
    boot_id: String,
    file: Option<BootFile>,
    /// This boot was already found stable, so later starts need no new record.
    cleared: bool,
    since: Instant,
}

impl BootGuard {
    pub fn load(path: PathBuf, boot_id: String) -> Self {
        let mut guard = Self {
            file: store::read_json(&path),
            path,
            boot_id,
            cleared: false,
            since: Instant::now(),
        };
        if let Some(file) = &mut guard.file {
            let is_new_boot = file.boot_id != guard.boot_id;
            if !file.paused && is_new_boot && file.unstable_boots >= MAX_UNSTABLE_BOOTS {
                file.paused = true;
                // If this write fails, the next boot reaches the same conclusion.
                let _ = store::write_json(&guard.path, file);
            }
        }
        guard
    }

    pub fn is_paused(&self) -> bool {
        self.file.as_ref().is_some_and(|file| file.paused)
    }

    /// Must succeed before any user service is started.
    pub fn arm(&mut self) -> Result<(), String> {
        let previous = self.file.as_ref();
        if self.cleared || previous.is_some_and(|file| file.boot_id == self.boot_id) {
            return Ok(());
        }
        let file = BootFile {
            schema: 1,
            boot_id: self.boot_id.clone(),
            unstable_boots: previous.map_or(0, |file| file.unstable_boots) + 1,
            paused: false,
        };
        store::write_json(&self.path, &file)
            .map_err(|e| format!("无法写入开机保护记录，{e}"))?;
        self.file = Some(file);
        self.since = Instant::now();
        Ok(())
    }

    pub fn tick(&mut self) {
        if !self.is_paused() && self.file.is_some() && self.since.elapsed() >= STABLE_AFTER {
            self.clear();
        }
    }

    /// The boot is known to be fine: it ran long enough, or is ending in a requested reboot.
    pub fn mark_stable(&mut self) {
        if !self.is_paused() {
            self.clear();
        }
    }

    pub fn resume(&mut self) -> Result<(), String> {
        match fs::remove_file(&self.path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("清除开机保护记录失败：{e}"));
            }
            _ => {}
        }
        self.file = None;
        Ok(())
    }

    fn clear(&mut self) {
        // Keep the record if it cannot be removed, so the next tick retries.
        if self.resume().is_ok() {
            self.cleared = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);

    impl Temp {
        fn new(tag: &str) -> Self {
            let name = format!("ydopen-boot-guard-{tag}-{}.json", std::process::id());
            let path = std::env::temp_dir().join(name);
            let _ = fs::remove_file(&path);
            Self(path)
        }

        fn boot(&self, id: &str) -> BootGuard {
            BootGuard::load(self.0.clone(), id.into())
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    #[test]
    fn pauses_after_three_boots_that_never_became_stable() {
        let temp = Temp::new("pause");
        for id in ["a", "b", "c"] {
            let mut guard = temp.boot(id);
            assert!(!guard.is_paused(), "{id}");
            guard.arm().unwrap();
            // An agent restart within the same boot does not count again.
            let mut again = temp.boot(id);
            again.arm().unwrap();
            assert!(!again.is_paused(), "{id}");
        }
        assert!(temp.boot("d").is_paused());
        let mut guard = temp.boot("e");
        assert!(guard.is_paused(), "stays paused until resumed");
        guard.mark_stable();
        assert!(guard.is_paused());
        guard.resume().unwrap();
        assert!(!guard.is_paused() && !temp.boot("e").is_paused());
        guard.arm().unwrap();
        assert!(temp.0.exists(), "a resumed boot is guarded again");
    }

    #[test]
    fn a_stable_boot_resets_the_count() {
        let temp = Temp::new("stable");
        temp.boot("a").arm().unwrap();
        temp.boot("b").arm().unwrap();
        let mut guard = temp.boot("c");
        guard.arm().unwrap();
        guard.mark_stable();
        guard.arm().unwrap();
        assert!(!temp.0.exists(), "a stable boot is not recorded again");
        temp.boot("d").arm().unwrap();
        assert!(!temp.boot("e").is_paused());
    }

    #[test]
    fn refuses_to_arm_without_a_writable_record() {
        let temp = Temp::new("readonly");
        fs::write(&temp.0, "x").unwrap();
        let mut guard = BootGuard::load(temp.0.join("boot.json"), "a".into());
        assert!(guard.arm().is_err());
    }
}
