//! Service manager: one interface for everything the agent keeps running.
//!
//! Design and API: `docs/system-services.md`.

pub mod custom;
mod store;

use crate::{logging, miniapp, proc, ssh, usb};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, MutexGuard, OnceLock};
use store::{ServiceStore, StorePaths};

pub const SSH: &str = "ssh";
pub const USB_ADB: &str = "usb-adb";
pub const APP_GUARD: &str = "app-guard";

const BUILTIN_IDS: [&str; 3] = [USB_ADB, SSH, APP_GUARD];
/// Reconciled in this order, so both rescue channels come first.
static BUILTINS: [&dyn Service; 3] = [
    &usb::UsbAdbService,
    &ssh::SshService,
    &miniapp::AppGuardService,
];

/// What a service must provide. The manager owns desired state, locking and error bookkeeping.
/// Every method except `observe` runs with the reconcile lock held.
pub trait Service: Sync {
    fn id(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn description(&self) -> &'static str;
    fn start(&self) -> Result<(), String>;
    fn stop(&self) -> Result<(), String>;
    fn restart(&self) -> Result<(), String> {
        self.stop()?;
        self.start()
    }
    /// Periodic convergence toward `is_active`. `first_boot` skips any cooldown.
    fn reconcile(&self, first_boot: bool);
    fn observe(&self, active: bool, has_error: bool) -> Observation;
}

pub struct Observation {
    pub state: ServiceState,
    pub pid: Option<u32>,
    /// Short service-specific note. Must not contain addresses or keys.
    pub detail: Option<String>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ServiceState {
    Stopped,
    Starting,
    Running,
    Stopping,
    /// Ready, but waiting for something external such as a USB host.
    Waiting,
    /// The last attempt failed; it will be retried.
    Backoff,
    /// Cannot run until something is changed.
    Failed,
}

impl ServiceState {
    pub fn converging(active: bool, running: bool, has_error: bool) -> Self {
        match (active, running) {
            (true, true) => Self::Running,
            (true, false) if has_error => Self::Backoff,
            (true, false) => Self::Starting,
            (false, true) => Self::Stopping,
            (false, false) => Self::Stopped,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    pub id: String,
    /// `builtin` or `custom`. The fields after `last_error` only carry data for `custom`.
    pub kind: &'static str,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub active: bool,
    pub state: ServiceState,
    pub pid: Option<u32>,
    pub uptime_sec: Option<u64>,
    pub detail: Option<String>,
    pub last_error: Option<String>,
    /// Automatic restarts since boot.
    pub restarts: u32,
    pub last_exit: Option<custom::LastExit>,
    /// The definition changed after the process was started.
    pub needs_restart: bool,
    /// Left out of the service list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition: Option<custom::Definition>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceList {
    pub services: Vec<ServiceStatus>,
    /// Why no custom service is being started, if that is the case.
    pub custom_paused: Option<custom::PauseReason>,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ServiceAction {
    Start,
    Stop,
    Restart,
    /// Start on boot. Does not start the service now.
    Enable,
    /// Do not start on boot. Does not stop the service now.
    Disable,
}

#[derive(Deserialize)]
pub struct ServiceActionRequest {
    pub action: ServiceAction,
}

impl ServiceActionRequest {
    pub fn from_query(q: &HashMap<String, String>) -> Result<Self, String> {
        let raw = q
            .get("action")
            .ok_or_else(|| String::from("缺少 action 参数"))?;
        serde_json::from_value(serde_json::json!({ "action": raw }))
            .map_err(|_| format!("不支持的服务操作：{raw}"))
    }
}

struct ManagerState {
    store: ServiceStore,
    last_errors: BTreeMap<&'static str, String>,
}

static STATE: OnceLock<Mutex<ManagerState>> = OnceLock::new();
/// Serializes daemon and configfs changes across HTTP handlers and the background loop.
static RECONCILE_MUTEX: Mutex<()> = Mutex::new(());

pub fn lock_reconcile() -> MutexGuard<'static, ()> {
    RECONCILE_MUTEX
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn is_builtin(id: &str) -> bool {
    BUILTIN_IDS.contains(&id)
}

fn with_state<R>(f: impl FnOnce(&mut ManagerState) -> R) -> R {
    let mutex = STATE
        .get()
        .expect("services::init runs before any service is used");
    let mut guard = mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

/// Loads desired state. Must be called at worker start, before reconciling or serving.
pub fn init(listen_port: u16) {
    STATE.get_or_init(|| {
        Mutex::new(ManagerState {
            store: ServiceStore::load(StorePaths::for_listen_port(listen_port)),
            last_errors: BTreeMap::new(),
        })
    });
}

pub fn is_active(id: &str) -> bool {
    with_state(|st| st.store.is_active(id))
}

fn is_enabled(id: &str) -> bool {
    with_state(|st| st.store.is_enabled(id))
}

fn set_enabled(id: &str, value: bool) -> Result<(), String> {
    with_state(|st| st.store.set_enabled(id, value))
}

fn set_active(id: &str, value: bool) {
    with_state(|st| st.store.set_active(id, value));
}

fn forget(id: &str) {
    if let Err(err) = with_state(|st| st.store.forget(id)) {
        logging::warn("services", &format!("{id}：清除开机自启记录失败：{err}"));
    }
}

/// Records the latest outcome. Returns true if it changed, so callers log each error once.
pub fn set_last_error(id: &'static str, error: Option<String>) -> bool {
    with_state(|st| {
        let previous = match error.clone() {
            Some(err) => st.last_errors.insert(id, err),
            None => st.last_errors.remove(id),
        };
        previous != error
    })
}

/// Caller must hold `lock_reconcile()`.
pub fn reconcile_all(first_boot: bool) {
    for service in BUILTINS {
        service.reconcile(first_boot);
    }
}

fn status_of(service: &dyn Service) -> ServiceStatus {
    let id = service.id();
    let (enabled, active, last_error) = with_state(|st| {
        (
            st.store.is_enabled(id),
            st.store.is_active(id),
            st.last_errors.get(id).cloned(),
        )
    });
    let observed = service.observe(active, last_error.is_some());
    ServiceStatus {
        id: id.to_string(),
        kind: "builtin",
        name: service.name().to_string(),
        description: service.description().to_string(),
        enabled,
        active,
        state: observed.state,
        pid: observed.pid,
        uptime_sec: observed.pid.and_then(proc::process_uptime_sec),
        detail: observed.detail,
        last_error,
        restarts: 0,
        last_exit: None,
        needs_restart: false,
        definition: None,
    }
}

pub fn list() -> ServiceList {
    let (custom, custom_paused) = custom::list();
    let builtins = BUILTINS.iter().map(|s| status_of(*s));
    ServiceList {
        services: builtins.chain(custom).collect(),
        custom_paused,
    }
}

fn find(id: &str) -> Option<&'static dyn Service> {
    BUILTINS.iter().copied().find(|s| s.id() == id)
}

/// `None` means there is no such service.
pub fn get(id: &str) -> Option<ServiceStatus> {
    find(id).map(status_of).or_else(|| custom::get(id))
}

/// `None` means there is no such service.
pub fn act(id: &str, action: ServiceAction) -> Option<Result<ServiceStatus, custom::ApiError>> {
    let Some(service) = find(id) else {
        return custom::act(id, action);
    };
    let _guard = lock_reconcile();
    Some(
        apply(service, action)
            .map(|()| status_of(service))
            .map_err(|msg| (400, msg)),
    )
}

fn apply(service: &dyn Service, action: ServiceAction) -> Result<(), String> {
    let id = service.id();
    logging::info("services", &format!("{id}：收到操作 {action:?}"));
    match action {
        ServiceAction::Enable => return set_enabled(id, true),
        ServiceAction::Disable => return set_enabled(id, false),
        _ => {}
    }
    // Desired state first: if the change below fails, the background loop keeps retrying it.
    set_active(id, action != ServiceAction::Stop);
    let result = match action {
        ServiceAction::Stop => service.stop(),
        ServiceAction::Restart => service.restart(),
        _ => service.start(),
    };
    set_last_error(id, result.clone().err());
    result
}

/// One line for the boot log, e.g. `usb-adb=waiting, ssh=running`.
pub fn summary() -> String {
    let parts: Vec<String> = BUILTINS
        .iter()
        .map(|s| {
            let status = status_of(*s);
            let state = serde_json::to_value(status.state).unwrap_or_default();
            format!("{}={}", status.id, state.as_str().unwrap_or("?"))
        })
        .collect();
    parts.join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_ids_match_the_registry() {
        let registered: Vec<&str> = BUILTINS.iter().map(|s| s.id()).collect();
        assert_eq!(registered, BUILTIN_IDS);
    }

    #[test]
    fn parses_actions_from_json_and_query() {
        let body: ServiceActionRequest = serde_json::from_str(r#"{"action":"restart"}"#).unwrap();
        assert_eq!(body.action, ServiceAction::Restart);
        let query = |v: &str| {
            ServiceActionRequest::from_query(&HashMap::from([("action".into(), v.into())]))
        };
        assert_eq!(query("disable").unwrap().action, ServiceAction::Disable);
        assert!(query("adb_start").is_err());
        assert!(ServiceActionRequest::from_query(&HashMap::new()).is_err());
    }

    #[test]
    fn derives_state_from_desired_and_observed() {
        use ServiceState::*;
        let cases = [
            ((true, true, true), Running),
            ((true, false, false), Starting),
            ((true, false, true), Backoff),
            ((false, true, false), Stopping),
            ((false, false, true), Stopped),
        ];
        for ((active, running, error), expected) in cases {
            assert_eq!(ServiceState::converging(active, running, error), expected);
        }
    }
}
