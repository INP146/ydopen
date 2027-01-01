//! Runs the real binary and checks crash recovery and shutdown.
//! Linux only: the worker's parent-death signal and `/proc` are Linux features; see `tests/common`.
#![cfg(target_os = "linux")]

mod common;

use common::{is_dead, send, wait_for, Agent, BIN};
use std::fs;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[test]
fn restarts_a_killed_worker_without_repeating_boot_init() {
    let agent = Agent::start();
    let first = agent.wait_healthy();
    let health = agent.health_body().expect("health response");
    assert!(health.contains("\"protocolEpoch\":3"));
    assert!(health.contains("\"runningFrom\":\"custom\""));
    assert_ne!(first, agent.supervisor_pid());
    // The init script and `killall` identify the agent by these.
    for pid in [first, agent.supervisor_pid()] {
        assert_eq!(fs::read_link(format!("/proc/{pid}/exe")).unwrap(), PathBuf::from(BIN));
        assert_eq!(
            fs::read_to_string(format!("/proc/{pid}/comm")).unwrap().trim(),
            "ydopen-agent"
        );
    }

    send(first, libc::SIGKILL);
    let second = wait_for("worker replaced", || {
        agent.health_pid().filter(|pid| *pid != first)
    });
    assert_ne!(second, agent.supervisor_pid());
    assert_eq!(agent.log().matches("首次启动").count(), 1);
}

#[test]
fn recovers_once_a_busy_port_is_released() {
    let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
    let agent = Agent::start_on(blocker.local_addr().unwrap());
    wait_for("bind failure logged", || {
        agent.log().contains("无法绑定").then_some(())
    });
    drop(blocker);
    agent.wait_healthy();
}

#[test]
fn sigterm_stops_supervisor_and_worker() {
    let mut agent = Agent::start();
    let worker = agent.wait_healthy();
    send(agent.supervisor_pid(), libc::SIGTERM);
    let status = wait_for("supervisor exit", || agent.child.try_wait().unwrap());
    assert!(status.success());
    assert!(is_dead(worker));
    // The port must be free for an immediate restart.
    TcpListener::bind(agent.addr).unwrap();
}

#[test]
fn sigterm_during_backoff_exits_promptly() {
    let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut agent = Agent::start_on(blocker.local_addr().unwrap());
    // Third failure: the supervisor now sleeps for 4 seconds.
    wait_for("4s backoff", || agent.log().contains("4 秒后重启").then_some(()));
    let started = Instant::now();
    send(agent.supervisor_pid(), libc::SIGTERM);
    wait_for("supervisor exit", || agent.child.try_wait().unwrap());
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn worker_dies_with_a_sigkilled_supervisor() {
    let mut agent = Agent::start();
    let worker = agent.wait_healthy();
    send(agent.supervisor_pid(), libc::SIGKILL);
    agent.child.wait().unwrap();
    wait_for("worker death", || is_dead(worker).then_some(()));
}

#[test]
fn invalid_arguments_exit_instead_of_retrying() {
    for args in [&["--bogus"][..], &["--listen", "0.0.0.0:1"][..]] {
        let status = Command::new(BIN)
            .args(args)
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(2));
    }
}
