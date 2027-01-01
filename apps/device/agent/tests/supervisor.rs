//! Runs the real binary and checks crash recovery and shutdown.
//! Linux only: the worker's parent-death signal and `/proc` are Linux features. The agent
//! touches `/userdisk` and `/tmp`, so run this in the build container, not on a host.
#![cfg(target_os = "linux")]

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_ydopen-agent");

struct Agent {
    child: Child,
    addr: SocketAddr,
    log: PathBuf,
}

impl Agent {
    fn start_on(addr: SocketAddr) -> Self {
        let log = std::env::temp_dir().join(format!("ydopen-agent-test-{}.log", addr.port()));
        let child = Command::new(BIN)
            .args(["--listen", &addr.to_string()])
            .stdout(Stdio::null())
            .stderr(fs::File::create(&log).unwrap())
            .spawn()
            .unwrap();
        Self { child, addr, log }
    }

    fn start() -> Self {
        Self::start_on(free_addr())
    }

    fn supervisor_pid(&self) -> i32 {
        self.child.id() as i32
    }

    /// Raw `/health` HTTP response body, or None while the API is down.
    fn health_body(&self) -> Option<String> {
        let mut stream = TcpStream::connect(self.addr).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
        stream
            .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .ok()?;
        let mut text = String::new();
        stream.read_to_string(&mut text).ok()?;
        Some(text)
    }

    /// Worker pid as reported by `/health`, or None while the API is down.
    fn health_pid(&self) -> Option<i32> {
        let text = self.health_body()?;
        let rest = text.split("\"pid\":").nth(1)?;
        rest.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
    }

    fn wait_healthy(&self) -> i32 {
        wait_for("agent healthy", || self.health_pid())
    }

    fn log(&self) -> String {
        fs::read_to_string(&self.log).unwrap()
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_file(&self.log);
    }
}

fn free_addr() -> SocketAddr {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap()
}

fn wait_for<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if let Some(value) = check() {
            return value;
        }
        thread::sleep(Duration::from_millis(50));
    }
    panic!("timed out waiting for: {what}");
}

fn send(pid: i32, signal: i32) {
    assert_eq!(unsafe { libc::kill(pid, signal) }, 0);
}

/// Gone or a zombie: an orphan is reaped by the container's init, which may never do so.
fn is_dead(pid: i32) -> bool {
    match fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => stat.rsplit(')').next().unwrap().trim_start().starts_with('Z'),
        Err(_) => true,
    }
}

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
