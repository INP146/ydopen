//! Runs real processes as user-defined services. Linux only, see `tests/common`.
#![cfg(target_os = "linux")]

mod common;

use common::{free_addr, is_dead, send, wait_for, Agent};
use serde_json::{json, Value};
use std::fs;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

const CONFIG: &str = "/userdisk/ydopen/config";
const LOGS: &str = "/userdisk/ydopen/logs/services";
const BOOT_FILE: &str = "/userdisk/ydopen/config/services-boot.json";

/// Every agent uses the same files below `/userdisk`.
static USERDISK: Mutex<()> = Mutex::new(());

struct Setup {
    addr: SocketAddr,
    _guard: MutexGuard<'static, ()>,
}

fn setup() -> Setup {
    let guard = USERDISK.lock().unwrap_or_else(|e| e.into_inner());
    let _ = fs::remove_dir_all(format!("{CONFIG}/services.d"));
    let _ = fs::remove_dir_all(LOGS);
    for file in ["services.json", "services-boot.json"] {
        let _ = fs::remove_file(format!("{CONFIG}/{file}"));
    }
    fs::create_dir_all(format!("{CONFIG}/services.d")).unwrap();
    Setup {
        addr: free_addr(),
        _guard: guard,
    }
}

/// Leaves nothing behind for the other test binaries.
impl Drop for Setup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(format!("{CONFIG}/services.d"));
        let _ = fs::remove_file(format!("{CONFIG}/services.json"));
        let _ = fs::remove_file(BOOT_FILE);
    }
}

impl Setup {
    fn agent(&self) -> Agent {
        let agent = Agent::start_on(self.addr);
        agent.wait_healthy();
        agent
    }

    fn record(&self, id: &str) -> PathBuf {
        std::env::temp_dir().join(format!("ydopen-services-{}/{id}.json", self.addr.port()))
    }
}

fn shell(script: &str) -> Value {
    json!({ "schema": 1, "name": "测试", "exec": ["/bin/sh", "-c", script] })
}

fn put(agent: &Agent, id: &str, definition: &Value) -> Value {
    let body = json!({ "definition": definition }).to_string();
    let (status, body) = agent.call("PUT", &format!("/services/{id}"), &body);
    assert_eq!(status, 200, "{body}");
    body
}

fn act(agent: &Agent, id: &str, action: &str) -> Value {
    let path = format!("/services/{id}/action?action={action}");
    let (status, body) = agent.call("POST", &path, "");
    assert_eq!(status, 200, "{body}");
    body
}

fn get(agent: &Agent, id: &str) -> Value {
    agent.call("GET", &format!("/services/{id}"), "").1
}

fn wait_state(agent: &Agent, id: &str, state: &str) -> Value {
    wait_for(&format!("{id} is {state}"), || {
        Some(get(agent, id)).filter(|s| s["state"] == state)
    })
}

fn pid(status: &Value) -> i32 {
    status["pid"].as_i64().unwrap_or_else(|| panic!("no pid: {status}")) as i32
}

fn log_lines(id: &str) -> Vec<String> {
    let text = fs::read_to_string(format!("{LOGS}/{id}.log")).unwrap_or_default();
    text.lines().map(String::from).collect()
}

/// Graceful, like a hot update.
fn stop_agent(mut agent: Agent) {
    send(agent.supervisor_pid(), libc::SIGTERM);
    agent.child.wait().unwrap();
}

#[test]
fn ignores_the_umask_it_was_started_with() {
    let setup = setup();
    fs::remove_dir(format!("{CONFIG}/services.d")).unwrap();
    let agent = setup.agent();
    put(&agent, "demo", &shell("umask; exec sleep 300"));
    act(&agent, "demo", "start");
    assert_eq!(wait_for("output", || log_lines("demo").pop()), "0022");
    for path in [
        format!("{CONFIG}/services.d"),
        format!("{CONFIG}/services.d/demo.json"),
        LOGS.to_string(),
    ] {
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o022, 0, "{path}: {mode:o}");
    }
    act(&agent, "demo", "stop");
    wait_state(&agent, "demo", "stopped");
}

#[test]
fn runs_edits_and_deletes_a_service() {
    let setup = setup();
    let agent = setup.agent();
    // The helper must be stopped along with the main process.
    let mut definition = shell("sleep 300 & echo helper=$! id=$YDOPEN_SERVICE_ID $GREETING; wait");
    definition["environment"] = json!({ "GREETING": "hi" });
    let created = put(&agent, "demo", &definition);
    assert_eq!(created["state"], "stopped");
    assert_eq!((&created["enabled"], &created["kind"]), (&json!(false), &json!("custom")));
    assert_eq!(created["definition"]["restart"], "on-failure");

    let started = act(&agent, "demo", "start");
    assert_eq!(started["state"], "running");
    let main = pid(&started);
    let line = wait_for("output", || log_lines("demo").pop());
    assert!(line.ends_with("id=demo hi"), "{line}");
    let helper: i32 = line["helper=".len()..].split(' ').next().unwrap().parse().unwrap();
    let (_, log) = agent.call("GET", "/debug/logs?source=service:demo", "");
    assert_eq!(log["content"].as_str().unwrap().trim(), line);
    // No inherited descriptors besides stdio.
    let fds = fs::read_dir(format!("/proc/{helper}/fd")).unwrap().count();
    assert_eq!(fds, 3);

    definition["name"] = json!("新名字");
    assert_eq!(put(&agent, "demo", &definition)["needsRestart"], false);
    definition["environment"] = json!({});
    let edited = put(&agent, "demo", &definition);
    assert_eq!((pid(&edited), &edited["needsRestart"]), (main, &json!(true)));

    act(&agent, "demo", "restart");
    let restarted = wait_for("restarted", || {
        Some(get(&agent, "demo")).filter(|s| s["state"] == "running" && pid(s) != main)
    });
    assert_eq!(restarted["needsRestart"], false);
    assert!(is_dead(main) && is_dead(helper));

    assert_eq!(agent.call("DELETE", "/services/demo", "").0, 409);
    act(&agent, "demo", "enable");
    act(&agent, "demo", "stop");
    wait_state(&agent, "demo", "stopped");
    assert!(is_dead(pid(&restarted)));
    let (status, list) = agent.call("DELETE", "/services/demo", "");
    assert_eq!((status, list["services"].as_array().unwrap().len()), (200, 3));
    assert_eq!(agent.call("GET", "/services/demo", "").0, 404);
    assert!(!Path::new(&format!("{LOGS}/demo.log")).exists());
    let saved = fs::read_to_string(format!("{CONFIG}/services.json")).unwrap();
    assert!(!saved.contains("demo"), "{saved}");
}

#[test]
fn services_survive_agent_restarts() {
    let setup = setup();
    let agent = setup.agent();
    put(&agent, "demo", &shell("echo started; exec sleep 300"));
    let original = pid(&act(&agent, "demo", "start"));

    // A crashed worker, then a hot update.
    let worker = agent.wait_healthy();
    send(worker, libc::SIGKILL);
    wait_for("worker replaced", || agent.health_pid().filter(|p| *p != worker));
    assert_eq!(pid(&get(&agent, "demo")), original);
    stop_agent(agent);
    assert!(!is_dead(original));
    let agent = setup.agent();
    assert_eq!(pid(&get(&agent, "demo")), original);
    assert_eq!(log_lines("demo"), ["started"]);

    // An adopted service is still supervised.
    send(original, libc::SIGKILL);
    let replaced = wait_for("restarted", || {
        Some(get(&agent, "demo")).filter(|s| s["state"] == "running" && pid(s) != original)
    });
    assert_eq!(replaced["restarts"], 1);

    // Started but never recorded: the leftover must not run next to the new copy.
    stop_agent(agent);
    fs::remove_file(setup.record("demo")).unwrap();
    let agent = setup.agent();
    let fresh = wait_state(&agent, "demo", "running");
    assert_ne!(pid(&fresh), pid(&replaced));
    wait_for("leftover killed", || is_dead(pid(&replaced)).then_some(()));

    // A recorded pid that now belongs to something else must be left alone.
    act(&agent, "demo", "stop");
    wait_state(&agent, "demo", "stopped");
    let record_path = setup.record("demo");
    act(&agent, "demo", "start");
    stop_agent(agent);
    let mut record: Value = serde_json::from_slice(&fs::read(&record_path).unwrap()).unwrap();
    // Start times have a resolution of 10 ms; a real reused pid can never share one.
    thread::sleep(Duration::from_millis(50));
    let mut bystander = Command::new("/bin/sleep")
        .arg("300")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    record["process"]["pid"] = json!(bystander.id());
    fs::write(&record_path, record.to_string()).unwrap();
    let agent = setup.agent();
    let current = wait_state(&agent, "demo", "running");
    assert_ne!(pid(&current), bystander.id() as i32);
    act(&agent, "demo", "stop");
    wait_state(&agent, "demo", "stopped");
    assert!(bystander.try_wait().unwrap().is_none(), "bystander was killed");
    let _ = bystander.kill();
    let _ = bystander.wait();
}

#[test]
fn follows_the_restart_policy_and_enforces_stops() {
    let setup = setup();
    let agent = setup.agent();

    put(&agent, "crash", &shell("echo run; exit 3"));
    act(&agent, "crash", "start");
    let status = wait_for("second restart", || {
        Some(get(&agent, "crash")).filter(|s| s["restarts"].as_u64() >= Some(2))
    });
    assert_eq!(status["lastExit"]["reason"], "退出码 3");
    let waiting = wait_state(&agent, "crash", "backoff");
    assert_eq!(waiting["lastError"], "退出码 3");
    let stopped = act(&agent, "crash", "stop");
    assert_eq!((&stopped["state"], &stopped["lastError"]), (&json!("stopped"), &Value::Null));

    let mut once = shell("exit 0");
    once["restart"] = json!("never");
    put(&agent, "once", &once);
    act(&agent, "once", "start");
    let done = wait_state(&agent, "once", "stopped");
    assert_eq!((&done["active"], &done["restarts"]), (&json!(false), &json!(0)));

    let mut missing = json!({ "schema": 1, "name": "缺失", "exec": ["/nonexistent"] });
    missing["restart"] = json!("never");
    put(&agent, "missing", &missing);
    let failed = act(&agent, "missing", "start");
    assert_eq!(failed["state"], "failed", "{failed}");
    assert!(failed["lastError"].as_str().unwrap().contains("/nonexistent"));

    let mut stubborn = shell("trap '' TERM; echo ready; while :; do sleep 1; done");
    stubborn["stopTimeoutSec"] = json!(1);
    put(&agent, "stubborn", &stubborn);
    let main = pid(&act(&agent, "stubborn", "start"));
    wait_for("trap installed", || log_lines("stubborn").pop());
    // Stopping does not block the API.
    assert_eq!(act(&agent, "stubborn", "stop")["state"], "stopping");
    let killed = wait_state(&agent, "stubborn", "stopped");
    assert_eq!(killed["lastExit"]["reason"], "被信号 9 终止");
    assert!(is_dead(main));
}

#[test]
fn boot_guard_holds_services_until_resumed() {
    let setup = setup();
    let file = |id: &str| format!("{CONFIG}/services.d/{id}.json");
    fs::write(file("demo"), shell("exec sleep 300").to_string()).unwrap();
    fs::write(file("broken"), "{").unwrap();
    fs::write(file("culprit"), shell("exec sleep 300").to_string()).unwrap();
    let on = json!({ "demo": true, "broken": true, "culprit": true });
    let enabled = json!({ "schema": 1, "enabled": on });
    fs::write(format!("{CONFIG}/services.json"), enabled.to_string()).unwrap();
    let boots = json!({ "schema": 1, "bootId": "earlier", "unstableBoots": 3, "paused": false });
    fs::write(BOOT_FILE, boots.to_string()).unwrap();

    let agent = setup.agent();
    let (_, list) = agent.call("GET", "/services", "");
    assert_eq!(list["customPaused"], "bootGuard");
    let demo = get(&agent, "demo");
    assert_eq!((&demo["state"], &demo["enabled"]), (&json!("stopped"), &json!(true)));
    assert_eq!(agent.call("POST", "/services/demo/action?action=start", "").0, 409);

    // Turning a service off while paused keeps it off afterwards.
    act(&agent, "culprit", "disable");
    let (status, list) = agent.call("POST", "/service-manager/resume", "");
    assert_eq!((status, &list["customPaused"]), (200, &Value::Null));
    wait_state(&agent, "demo", "running");
    assert_eq!(get(&agent, "culprit")["state"], "stopped");
    assert!(Path::new(BOOT_FILE).exists(), "the resumed boot is guarded again");
    let broken = get(&agent, "broken");
    assert_eq!(broken["state"], "failed", "{broken}");
    act(&agent, "demo", "stop");
    wait_state(&agent, "demo", "stopped");
}

#[test]
fn rejects_invalid_requests() {
    let setup = setup();
    let agent = setup.agent();
    let program = "/userdisk/custom-service-test.sh";
    fs::write(program, "#!/bin/sh\nexec sleep 300\n").unwrap();
    fs::set_permissions(program, fs::Permissions::from_mode(0o644)).unwrap();
    let request = |program: &str, extra: Value| {
        let definition = json!({ "schema": 1, "name": "测试", "exec": [program] });
        let mut body = json!({ "definition": definition });
        for (key, value) in extra.as_object().unwrap() {
            body[key] = value.clone();
        }
        body.to_string()
    };
    let executable = json!({ "makeExecutable": true });
    for (path, body, expected) in [
        ("/services/ssh", request(program, json!({})), 409),
        ("/services/Bad", request(program, json!({})), 400),
        ("/services/demo", request("relative", json!({})), 400),
        ("/services/demo", request("/bin/sh", executable.clone()), 400),
        ("/services/demo", request("/userdisk", executable.clone()), 400),
        ("/services/demo", request(program, executable), 200),
        ("/services/demo", request(program, json!({ "createOnly": true })), 409),
    ] {
        let (status, response) = agent.call("PUT", path, &body);
        assert_eq!(status, expected, "{path} {body}: {response}");
    }
    assert_eq!(act(&agent, "demo", "start")["state"], "running");
    act(&agent, "demo", "stop");
    wait_state(&agent, "demo", "stopped");
    assert_eq!(agent.call("DELETE", "/services/ssh", "").0, 409);
    assert_eq!(agent.call("DELETE", "/services/nope", "").0, 404);
    let _ = fs::remove_file(program);
}
