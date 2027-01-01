//! Drives the service API of the real binary. Linux only, see `tests/common`.
#![cfg(target_os = "linux")]

mod common;

use common::{send, wait_for, Agent};
use std::fs;
use std::path::Path;

const GUARD_FLAG: &str = "/userdata/.disable_app_whitelist_clean";
const SERVICES_FILE: &str = "/userdisk/ydopen/config/services.json";

fn json(response: &str) -> serde_json::Value {
    let body = response.split("\r\n\r\n").nth(1).expect("response body");
    serde_json::from_str(body).unwrap_or_else(|e| panic!("{e}: {response}"))
}

fn guard(agent: &Agent) -> serde_json::Value {
    json(&agent.request("GET", "/services/app-guard", "").unwrap())
}

fn act(agent: &Agent, action: &str) -> serde_json::Value {
    let path = format!("/services/app-guard/action?action={action}");
    let response = agent.request("POST", &path, "").unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    json(&response)
}

// One test: every agent instance shares `services.json` and the guard flag.
#[test]
fn controls_services_and_keeps_their_state_across_worker_restarts() {
    fs::create_dir_all("/userdata").unwrap();
    let _ = fs::remove_file(SERVICES_FILE);
    let agent = Agent::start();
    let worker = agent.wait_healthy();

    let list = json(&agent.request("GET", "/services", "").unwrap());
    let ids: Vec<&str> = list["services"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["usb-adb", "ssh", "app-guard"]);

    let initial = guard(&agent);
    assert_eq!(initial["state"], "running");
    assert_eq!(initial["enabled"], true);
    assert!(Path::new(GUARD_FLAG).is_file());

    let stopped = act(&agent, "stop");
    assert_eq!(stopped["state"], "stopped");
    assert_eq!(stopped["enabled"], true);
    assert!(!Path::new(GUARD_FLAG).exists());

    // A replacement worker must not bring a stopped service back.
    send(worker, libc::SIGKILL);
    wait_for("worker replaced", || {
        agent.health_pid().filter(|pid| *pid != worker)
    });
    assert_eq!(guard(&agent)["active"], false);

    // Autostart and the running state are independent.
    let disabled = act(&agent, "disable");
    assert_eq!(disabled["enabled"], false);
    let started = act(&agent, "start");
    assert_eq!(started["state"], "running");
    assert_eq!(started["enabled"], false);
    let saved = fs::read_to_string(SERVICES_FILE).unwrap();
    assert!(saved.contains("\"app-guard\": false"), "{saved}");
    assert_eq!(act(&agent, "enable")["enabled"], true);

    // The loop repairs outside interference.
    fs::remove_file(GUARD_FLAG).unwrap();
    wait_for("flag restored", || Path::new(GUARD_FLAG).is_file().then_some(()));

    for (method, path, headers, status) in [
        ("GET", "/services/nope", "", "404"),
        ("POST", "/services/nope/action?action=stop", "", "404"),
        ("POST", "/services/app-guard/action?action=explode", "", "400"),
        ("GET", "/services/app-guard/other", "", "404"),
        ("GET", "/auth", "", "200"),
        ("GET", "/services", "Origin: https://evil.example\r\n", "403"),
        (
            "POST",
            "/services/app-guard/action?action=stop",
            "Origin: null\r\n",
            "403",
        ),
    ] {
        let response = agent.request(method, path, headers).unwrap();
        assert!(
            response.starts_with(&format!("HTTP/1.1 {status}")),
            "{method} {path}: {response}"
        );
    }
    assert_eq!(guard(&agent)["state"], "running");
}
