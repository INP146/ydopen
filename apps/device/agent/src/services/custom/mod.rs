//! Supervises user-defined services.
//!
//! Runs on its own thread, apart from the loop that keeps SSH and USB ADB alive, and never
//! waits for a process while holding its lock. Services outlive the agent: a new agent takes
//! over the processes recorded by the previous one.

mod boot_guard;
mod definition;
mod process;

use super::{is_builtin, store, ServiceAction, ServiceState, ServiceStatus};
use crate::paths::{
    DEFAULT_AGENT_PORT, LOGS_DIR, RUNTIME_DIR, SERVICES_BOOT_FILE, SERVICE_DEFINITIONS_DIR,
};
use crate::supervisor::Backoff;
use crate::{debug, logging, proc, system};
use boot_guard::BootGuard;
use definition::{Launch, RestartPolicy};
pub use definition::{is_valid_id, Definition};
use process::{Exit, Process};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const TAG: &str = "services";
const IDLE_TICK: Duration = Duration::from_secs(1);
const BUSY_TICK: Duration = Duration::from_millis(200);
const STABLE_UPTIME: Duration = Duration::from_secs(60);
const MAX_UNSTABLE_EXITS: u32 = 8;

/// HTTP status and message.
pub type ApiError = (u16, String);

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PauseReason {
    /// Too many boots in a row did not become stable with user services running.
    BootGuard,
    /// Running from the read-only copy, which means the writable area already had a problem.
    FallbackAgent,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LastExit {
    pub reason: String,
    /// Unix time in seconds.
    pub at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    pub definition: Definition,
    /// Fail instead of replacing an existing service.
    #[serde(default)]
    pub create_only: bool,
    #[serde(default)]
    pub make_executable: bool,
}

/// What a later agent needs to carry on. Lives in `/run`, so a reboot starts from scratch.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    schema: u32,
    process: Option<ProcessRecord>,
    restarts: u32,
    failure: Option<String>,
    last_exit: Option<LastExit>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProcessRecord {
    pid: i32,
    start_ticks: u64,
    launch: Launch,
}

enum Phase {
    Idle,
    Running(Process),
    /// Waiting for the whole process group to end.
    Draining {
        process: Process,
        /// Set once the main process is gone.
        exit: Option<Exit>,
        uptime: Duration,
        deadline: Instant,
        killed: bool,
        /// Asked for by the user, so the restart policy does not apply.
        requested: bool,
    },
    Backoff { until: Instant },
}

/// Exits in a row without a stable run in between.
struct Streak {
    exits: u32,
    backoff: Backoff,
}

impl Streak {
    fn new() -> Self {
        Self {
            exits: 0,
            backoff: Backoff::new(),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Next {
    /// Done. `true` means it counts as failed.
    Finish { failed: bool },
    Retry(Duration),
    GiveUp,
}

fn after_exit(policy: RestartPolicy, exit: &Exit, uptime: Duration, streak: &mut Streak) -> Next {
    let restart = match policy {
        RestartPolicy::Never => false,
        RestartPolicy::OnFailure => !exit.is_success(),
        RestartPolicy::Always => true,
    };
    if !restart {
        return Next::Finish {
            failed: !exit.is_success() && *exit != Exit::Unknown,
        };
    }
    if uptime >= STABLE_UPTIME {
        streak.exits = 0;
    }
    streak.exits += 1;
    if streak.exits >= MAX_UNSTABLE_EXITS {
        return Next::GiveUp;
    }
    Next::Retry(streak.backoff.delay_after(uptime))
}

struct Entry {
    /// Err: the definition file cannot be used.
    definition: Result<Definition, String>,
    phase: Phase,
    streak: Streak,
    restarts: u32,
    /// Why it is in backoff or has failed.
    failure: Option<String>,
    last_exit: Option<LastExit>,
}

struct Paths {
    definitions: PathBuf,
    records: PathBuf,
    logs: PathBuf,
}

impl Paths {
    fn for_listen_port(port: u16) -> Self {
        Self {
            definitions: PathBuf::from(SERVICE_DEFINITIONS_DIR),
            records: if port == DEFAULT_AGENT_PORT {
                Path::new(RUNTIME_DIR).join("services")
            } else {
                std::env::temp_dir().join(format!("ydopen-services-{port}"))
            },
            logs: PathBuf::from(LOGS_DIR),
        }
    }

    fn record(&self, id: &str) -> PathBuf {
        self.records.join(format!("{id}.json"))
    }

    fn log(&self, id: &str) -> PathBuf {
        self.logs.join(log_file_name(id))
    }
}

/// Relative to the log directory.
pub fn log_file_name(id: &str) -> String {
    format!("services/{id}.log")
}

struct Manager {
    port: u16,
    paths: Paths,
    guard: BootGuard,
    fallback_agent: bool,
    entries: BTreeMap<String, Entry>,
}

static MANAGER: OnceLock<Mutex<Manager>> = OnceLock::new();
static WAKE: Condvar = Condvar::new();

/// Lock order: this one first, then the desired-state lock in the parent module.
fn lock() -> Option<MutexGuard<'static, Manager>> {
    let manager = MANAGER.get()?;
    Some(manager.lock().unwrap_or_else(|poisoned| poisoned.into_inner()))
}

fn lock_ready() -> Result<MutexGuard<'static, Manager>, ApiError> {
    lock().ok_or_else(|| (503, String::from("服务管理器尚未就绪")))
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Call once the API is bound and the built-in services are up.
pub fn start(port: u16) {
    let boot_id = fs::read_to_string("/proc/sys/kernel/random/boot_id").unwrap_or_default();
    let mut manager = Manager {
        port,
        paths: Paths::for_listen_port(port),
        guard: BootGuard::load(PathBuf::from(SERVICES_BOOT_FILE), boot_id.trim().to_string()),
        fallback_agent: system::detect_running_from() == "rootfs-fallback",
        entries: BTreeMap::new(),
    };
    manager.load();
    if MANAGER.set(Mutex::new(manager)).is_err() {
        return;
    }
    thread::spawn(|| {
        while let Some(mut manager) = lock() {
            manager.tick();
            let wait = manager.next_tick();
            drop(WAKE.wait_timeout(manager, wait));
        }
    });
}

pub fn list() -> (Vec<ServiceStatus>, Option<PauseReason>) {
    match lock() {
        Some(manager) => (
            manager
                .entries
                .iter()
                .map(|(id, entry)| manager.status(id, entry, false))
                .collect(),
            manager
                .pause_reason()
                .filter(|_| !manager.entries.is_empty()),
        ),
        None => (Vec::new(), None),
    }
}

pub fn get(id: &str) -> Option<ServiceStatus> {
    lock()?.describe(id)
}

/// `None` means there is no such service.
pub fn act(id: &str, action: ServiceAction) -> Option<Result<ServiceStatus, ApiError>> {
    let mut manager = lock()?;
    if !manager.entries.contains_key(id) {
        return None;
    }
    let result = manager.apply(id, action);
    WAKE.notify_all();
    Some(result.map(|()| manager.describe(id).expect("checked above")))
}

pub fn save(id: &str, request: SaveRequest) -> Result<ServiceStatus, ApiError> {
    if !is_valid_id(id) {
        return Err((400, String::from("服务标识只能用小写字母、数字和连字符，最长 48 个字符")));
    }
    if is_builtin(id) {
        return Err((409, format!("{id} 是内置服务，不能修改")));
    }
    let mut definition = request.definition;
    definition.name = definition.name.trim().to_string();
    definition.validate().map_err(|e| (400, e))?;

    let mut manager = lock_ready()?;
    if request.create_only && manager.entries.contains_key(id) {
        return Err((409, format!("已经有标识为 {id} 的服务")));
    }
    if request.make_executable {
        definition::make_executable(&definition.exec[0]).map_err(|e| (400, e))?;
    }
    definition::save(&manager.paths.definitions, id, &definition).map_err(|e| (500, e))?;
    logging::info(TAG, &format!("{id}：已保存定义"));
    match manager.entries.get_mut(id) {
        Some(entry) => entry.definition = Ok(definition),
        None => {
            manager.entries.insert(id.to_string(), Entry::new(Ok(definition)));
        }
    }
    Ok(manager.describe(id).expect("just saved"))
}

pub fn delete(id: &str) -> Result<(), ApiError> {
    if is_builtin(id) {
        return Err((409, format!("{id} 是内置服务，不能删除")));
    }
    let mut manager = lock_ready()?;
    let Some(entry) = manager.entries.get(id) else {
        return Err((404, format!("没有名为 {id} 的服务")));
    };
    let will_start = super::is_active(id) && manager.can_start(entry);
    if !matches!(entry.phase, Phase::Idle) || will_start {
        return Err((409, String::from("请先停止服务，再删除")));
    }
    match fs::remove_file(definition::file_of(&manager.paths.definitions, id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err((500, format!("删除定义文件失败：{e}")));
        }
        _ => {}
    }
    manager.entries.remove(id);
    super::forget(id);
    let log = manager.paths.log(id);
    let _ = fs::remove_file(log.with_extension("log.1"));
    let _ = fs::remove_file(log);
    let _ = fs::remove_file(manager.paths.record(id));
    logging::info(TAG, &format!("{id}：已删除"));
    Ok(())
}

/// Lifts the boot guard and then does what the boot would have done: start what is set to start
/// on boot. So a service disabled while paused stays off.
pub fn resume() -> Result<(), ApiError> {
    let mut manager = lock_ready()?;
    if manager.fallback_agent {
        return Err((409, String::from("当前运行的是只读保底版 Agent，不能启动自定义服务")));
    }
    manager.guard.resume().map_err(|e| (500, e))?;
    logging::info(TAG, "已解除开机保护");
    for (id, entry) in &manager.entries {
        if matches!(entry.phase, Phase::Idle) {
            super::set_active(id, super::is_enabled(id));
        }
    }
    manager.tick();
    WAKE.notify_all();
    Ok(())
}

/// A requested reboot must not count as an unstable boot.
pub fn before_reboot() {
    if let Some(mut manager) = lock() {
        manager.guard.mark_stable();
    }
}

impl Entry {
    fn new(definition: Result<Definition, String>) -> Self {
        Self {
            definition,
            phase: Phase::Idle,
            streak: Streak::new(),
            restarts: 0,
            failure: None,
            last_exit: None,
        }
    }

    fn stop_timeout(&self) -> Duration {
        self.definition
            .as_ref()
            .map_or(Duration::from_secs(10), Definition::stop_timeout)
    }

    /// Ends the running process, if any, on behalf of the user.
    fn request_stop(&mut self) {
        let timeout = self.stop_timeout();
        self.phase = match std::mem::replace(&mut self.phase, Phase::Idle) {
            Phase::Idle | Phase::Backoff { .. } => Phase::Idle,
            Phase::Running(process) => drain(process, None, timeout, true),
            Phase::Draining {
                process,
                exit,
                uptime,
                deadline,
                killed,
                ..
            } => Phase::Draining {
                process,
                exit,
                uptime,
                deadline,
                killed,
                requested: true,
            },
        };
    }

    fn save_record(&self, path: &Path) {
        let process = match &self.phase {
            Phase::Running(process) | Phase::Draining { process, .. } => Some(ProcessRecord {
                pid: process.pid,
                start_ticks: process.start_ticks,
                launch: process.launch.clone(),
            }),
            _ => None,
        };
        let record = Record {
            schema: 1,
            process,
            restarts: self.restarts,
            failure: self.failure.clone(),
            last_exit: self.last_exit.clone(),
        };
        if let Err(err) = store::write_json(path, &record) {
            logging::warn(TAG, &format!("保存服务运行记录失败：{err}"));
        }
    }
}

fn drain(process: Process, exit: Option<Exit>, timeout: Duration, requested: bool) -> Phase {
    process.signal_group(libc::SIGTERM);
    Phase::Draining {
        uptime: process.started.elapsed(),
        process,
        exit,
        deadline: Instant::now() + timeout,
        killed: false,
        requested,
    }
}

impl Manager {
    fn pause_reason(&self) -> Option<PauseReason> {
        if self.fallback_agent {
            Some(PauseReason::FallbackAgent)
        } else if self.guard.is_paused() {
            Some(PauseReason::BootGuard)
        } else {
            None
        }
    }

    fn can_start(&self, entry: &Entry) -> bool {
        entry.definition.is_ok() && self.pause_reason().is_none()
    }

    fn load(&mut self) {
        for (id, definition) in definition::load_all(&self.paths.definitions) {
            if let Err(reason) = &definition {
                logging::warn(TAG, &format!("{id}：{reason}"));
            }
            let mut entry = Entry::new(definition);
            if let Some(record) = store::read_json::<Record>(&self.paths.record(&id)) {
                entry.restarts = record.restarts;
                entry.failure = record.failure;
                entry.last_exit = record.last_exit;
                let adopted = record
                    .process
                    .and_then(|p| Process::adopt(p.pid, p.start_ticks, p.launch));
                if let Some(process) = adopted {
                    logging::info(TAG, &format!("{id}：接管运行中的进程 {}", process.pid));
                    entry.phase = Phase::Running(process);
                }
            }
            // Only when a second copy is about to start: a service that already finished may
            // have left something running on purpose.
            if matches!(entry.phase, Phase::Idle) && super::is_active(&id) {
                let count = process::kill_strays(&id, self.port);
                if count > 0 {
                    logging::warn(TAG, &format!("{id}：已终止 {count} 个没有记录的残留进程"));
                }
            }
            self.entries.insert(id, entry);
        }
        if !self.entries.is_empty() && self.pause_reason().is_some() {
            logging::warn(TAG, "自定义服务已暂停，本次不启动");
        }
    }

    fn tick(&mut self) {
        let ids: Vec<String> = self.entries.keys().cloned().collect();
        for id in ids {
            self.step(&id);
            if matches!(self.entries[&id].phase, Phase::Running(_)) {
                let log = self.paths.log(&id);
                let limit = debug::MAX_MANAGED_LOG_FILE_BYTES;
                let _ = debug::rotate_log_file_if_oversized(&log, limit);
            }
        }
        self.guard.tick();
    }

    fn next_tick(&self) -> Duration {
        let now = Instant::now();
        self.entries
            .values()
            .map(|entry| match entry.phase {
                Phase::Draining { .. } => BUSY_TICK,
                Phase::Backoff { until } => until.saturating_duration_since(now).min(IDLE_TICK),
                _ => IDLE_TICK,
            })
            .min()
            .unwrap_or(IDLE_TICK)
    }

    /// Moves one service forward as far as possible without waiting.
    fn step(&mut self, id: &str) {
        let paused = self.pause_reason().is_some();
        let record = self.paths.record(id);
        let Some(entry) = self.entries.get_mut(id) else {
            return;
        };
        loop {
            let active = super::is_active(id);
            match &mut entry.phase {
                Phase::Running(process) => match process.poll_exit() {
                    Some(exit) => {
                        let timeout = entry.stop_timeout();
                        let Phase::Running(process) =
                            std::mem::replace(&mut entry.phase, Phase::Idle)
                        else {
                            return;
                        };
                        entry.phase = drain(process, Some(exit), timeout, false);
                    }
                    None if !active => entry.request_stop(),
                    None => return,
                },
                Phase::Draining {
                    process,
                    exit,
                    uptime,
                    deadline,
                    killed,
                    requested,
                } => {
                    if exit.is_none() {
                        *exit = process.poll_exit();
                    }
                    if exit.is_none() || !process.group_is_empty() {
                        if !*killed && Instant::now() >= *deadline {
                            logging::warn(TAG, &format!("{id}：停止超时，强制终止"));
                            process.signal_group(libc::SIGKILL);
                            *killed = true;
                        }
                        return;
                    }
                    let exit = exit.take().unwrap_or(Exit::Unknown);
                    let (uptime, requested) = (*uptime, *requested || !active);
                    entry.phase = Phase::Idle;
                    Self::finish(id, entry, exit, uptime, requested);
                }
                Phase::Backoff { until } => {
                    if active && Instant::now() < *until {
                        return;
                    }
                    entry.phase = Phase::Idle;
                    if active {
                        entry.restarts = entry.restarts.saturating_add(1);
                    } else {
                        entry.failure = None;
                    }
                }
                Phase::Idle => {
                    let launch = match &entry.definition {
                        Ok(definition) if active && !paused => definition.launch(),
                        _ => return,
                    };
                    let started = self
                        .guard
                        .arm()
                        .and_then(|()| Process::spawn(id, self.port, &launch, &self.paths.log(id)));
                    match started {
                        Ok(process) => {
                            logging::info(TAG, &format!("{id}：已启动（pid={}）", process.pid));
                            entry.failure = None;
                            entry.phase = Phase::Running(process);
                            entry.save_record(&record);
                            return;
                        }
                        Err(reason) => {
                            let exit = Exit::NotStarted(reason);
                            Self::finish(id, entry, exit, Duration::ZERO, false);
                        }
                    }
                }
            }
            entry.save_record(&record);
        }
    }

    /// Decides what happens after the process and its group are gone.
    fn finish(id: &str, entry: &mut Entry, exit: Exit, uptime: Duration, requested: bool) {
        let reason = exit.describe();
        entry.last_exit = Some(LastExit {
            reason: reason.clone(),
            at: unix_now(),
        });
        if requested {
            logging::info(TAG, &format!("{id}：已停止（{reason}）"));
            entry.failure = None;
            return;
        }
        let policy = entry.definition.as_ref().map_or(RestartPolicy::Never, |d| d.restart);
        match after_exit(policy, &exit, uptime, &mut entry.streak) {
            Next::Finish { failed } => {
                logging::info(TAG, &format!("{id}：{reason}，按重启策略不再启动"));
                entry.failure = failed.then_some(reason);
                super::set_active(id, false);
            }
            Next::Retry(delay) => {
                let seconds = delay.as_secs();
                logging::warn(TAG, &format!("{id}：{reason}，{seconds} 秒后重启"));
                entry.failure = Some(reason);
                entry.phase = Phase::Backoff {
                    until: Instant::now() + delay,
                };
            }
            Next::GiveUp => {
                let message = format!("连续 {MAX_UNSTABLE_EXITS} 次未能稳定运行，最后一次{reason}");
                logging::error(TAG, &format!("{id}：{message}"));
                entry.failure = Some(message);
                super::set_active(id, false);
            }
        }
    }

    fn apply(&mut self, id: &str, action: ServiceAction) -> Result<(), ApiError> {
        logging::info(TAG, &format!("{id}：收到操作 {action:?}"));
        let paused = self.pause_reason();
        let Some(entry) = self.entries.get_mut(id) else {
            return Ok(());
        };
        match action {
            ServiceAction::Enable => return super::set_enabled(id, true).map_err(|e| (500, e)),
            ServiceAction::Disable => return super::set_enabled(id, false).map_err(|e| (500, e)),
            ServiceAction::Start | ServiceAction::Restart => {
                if let Err(reason) = &entry.definition {
                    return Err((409, reason.clone()));
                }
                match paused {
                    Some(PauseReason::BootGuard) => {
                        return Err((409, String::from("自定义服务已被开机保护暂停，请先恢复")));
                    }
                    Some(PauseReason::FallbackAgent) => {
                        let text = "当前运行的是只读保底版 Agent，不能启动自定义服务";
                        return Err((409, String::from(text)));
                    }
                    None => {}
                }
                entry.streak = Streak::new();
                entry.failure = None;
                super::set_active(id, true);
                let is_running = matches!(entry.phase, Phase::Running(_));
                if action == ServiceAction::Restart || !is_running {
                    entry.request_stop();
                }
            }
            ServiceAction::Stop => {
                entry.failure = None;
                super::set_active(id, false);
                entry.request_stop();
            }
        }
        entry.save_record(&self.paths.record(id));
        self.step(id);
        Ok(())
    }

    fn describe(&self, id: &str) -> Option<ServiceStatus> {
        self.entries.get(id).map(|entry| self.status(id, entry, true))
    }

    fn status(&self, id: &str, entry: &Entry, with_definition: bool) -> ServiceStatus {
        // While paused nothing will start, whatever the saved state says.
        let active = super::is_active(id)
            && (self.can_start(entry) || !matches!(entry.phase, Phase::Idle));
        let definition = entry.definition.as_ref();
        let (state, process) = match &entry.phase {
            Phase::Running(process) => (ServiceState::Running, Some(process)),
            Phase::Draining { process, .. } => (ServiceState::Stopping, Some(process)),
            Phase::Backoff { .. } => (ServiceState::Backoff, None),
            Phase::Idle if active => (ServiceState::Starting, None),
            Phase::Idle if definition.is_err() || entry.failure.is_some() => {
                (ServiceState::Failed, None)
            }
            Phase::Idle => (ServiceState::Stopped, None),
        };
        let pid = process.map(|p| p.pid as u32);
        ServiceStatus {
            id: id.to_string(),
            kind: "custom",
            name: definition.map_or_else(|_| id.to_string(), |d| d.name.clone()),
            description: definition.map_or_else(|_| String::new(), |d| d.description.clone()),
            enabled: super::is_enabled(id),
            active,
            state,
            pid,
            uptime_sec: pid.and_then(proc::process_uptime_sec),
            detail: None,
            last_error: definition.err().or(entry.failure.as_ref()).cloned(),
            restarts: entry.restarts,
            last_exit: entry.last_exit.clone(),
            needs_restart: match (&entry.phase, definition) {
                (Phase::Running(process), Ok(definition)) => process.launch != definition.launch(),
                _ => false,
            },
            definition: definition.ok().filter(|_| with_definition).cloned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_the_restart_policy() {
        use RestartPolicy::*;
        let done = Next::Finish { failed: false };
        let failed = Next::Finish { failed: true };
        let retry = Next::Retry(Duration::from_secs(1));
        let cases = [
            (Never, Exit::Code(0), &done),
            (Never, Exit::Code(1), &failed),
            (Never, Exit::Unknown, &done),
            (OnFailure, Exit::Code(0), &done),
            (OnFailure, Exit::Signal(9), &retry),
            (OnFailure, Exit::Unknown, &retry),
            (OnFailure, Exit::NotStarted("x".into()), &retry),
            (Always, Exit::Code(0), &retry),
        ];
        for (policy, exit, expected) in cases {
            let next = after_exit(policy, &exit, Duration::ZERO, &mut Streak::new());
            assert_eq!(&next, expected, "{policy:?} {exit:?}");
        }
    }

    #[test]
    fn gives_up_only_without_a_stable_run_in_between() {
        let fail = |streak: &mut Streak, uptime| {
            after_exit(RestartPolicy::Always, &Exit::Code(1), uptime, streak)
        };
        let mut streak = Streak::new();
        for _ in 1..MAX_UNSTABLE_EXITS {
            assert!(matches!(fail(&mut streak, Duration::ZERO), Next::Retry(_)));
        }
        let mut stable = Streak::new();
        for _ in 0..MAX_UNSTABLE_EXITS * 2 {
            let next = fail(&mut stable, STABLE_UPTIME);
            assert_eq!(next, Next::Retry(Duration::from_secs(1)));
        }
        assert_eq!(fail(&mut streak, Duration::ZERO), Next::GiveUp);
    }
}
