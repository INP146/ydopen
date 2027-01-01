//! Bounded execution of external commands. Requests are served one at a time, so a single
//! hung helper (`miniapp_cli`, `update_engine`, ...) would otherwise block the whole API.

use std::io::{self, Read};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Quick queries (`df`, `ip`, `update_engine --misc=display`, `kill`, ...).
pub const QUERY_TIMEOUT: Duration = Duration::from_secs(5);
/// Operations that change device state.
pub const ACTION_TIMEOUT: Duration = Duration::from_secs(20);
/// Package installation; generous because killing it midway can leave a partial install.
pub const INSTALL_TIMEOUT: Duration = Duration::from_secs(60);

const POLL_INTERVAL: Duration = Duration::from_millis(20);
/// How long to wait for pipe EOF after exit: a daemonized grandchild may keep the pipe open.
const DRAIN_GRACE: Duration = Duration::from_millis(500);

pub trait CommandTimeoutExt {
    /// Like `Command::output`, but kills the command and returns `TimedOut` after `timeout`.
    fn output_timeout(&mut self, timeout: Duration) -> io::Result<Output>;
    /// Like `Command::status` (inherits stdio), with the same timeout behaviour.
    fn status_timeout(&mut self, timeout: Duration) -> io::Result<ExitStatus>;
}

pub trait CommandDaemonExt {
    /// Detaches stdio to `/dev/null` and forces `FD_CLOEXEC` on all inherited descriptors >= 3
    /// so long-lived daemons (`sshd`, `adbd`) never hold the agent's listening socket or log FDs.
    fn isolate_daemon_fds(&mut self) -> &mut Self;
    /// Makes the process lead a new session and process group, away from the agent's.
    fn start_new_session(&mut self) -> &mut Self;
}

#[cfg(unix)]
fn set_cloexec_on_extra_fds() {
    let raw_max = unsafe { libc::sysconf(libc::_SC_OPEN_MAX) };
    let max_fd = if raw_max > 3 {
        (raw_max as libc::c_int).min(4096)
    } else {
        1024
    };
    for fd in 3..max_fd {
        unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFD);
            if flags >= 0 && (flags & libc::FD_CLOEXEC) == 0 {
                libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
            }
        }
    }
}

#[cfg(unix)]
fn apply_cloexec_pre_exec(cmd: &mut Command) {
    unsafe {
        cmd.pre_exec(|| {
            set_cloexec_on_extra_fds();
            Ok(())
        });
    }
}

#[cfg(not(unix))]
fn apply_cloexec_pre_exec(_cmd: &mut Command) {}

impl CommandDaemonExt for Command {
    fn isolate_daemon_fds(&mut self) -> &mut Self {
        self.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        apply_cloexec_pre_exec(self);
        self
    }

    fn start_new_session(&mut self) -> &mut Self {
        unsafe {
            self.pre_exec(|| match libc::setsid() {
                -1 => Err(io::Error::last_os_error()),
                _ => Ok(()),
            });
        }
        self
    }
}

impl CommandTimeoutExt for Command {
    fn output_timeout(&mut self, timeout: Duration) -> io::Result<Output> {
        apply_cloexec_pre_exec(self);
        let mut child = self
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let stdout = PipeReader::spawn(child.stdout.take());
        let stderr = PipeReader::spawn(child.stderr.take());
        let status = wait_timeout(&mut child, timeout)?;
        let drain_deadline = Instant::now() + DRAIN_GRACE;
        Ok(Output {
            status,
            stdout: stdout.finish(drain_deadline),
            stderr: stderr.finish(drain_deadline),
        })
    }

    fn status_timeout(&mut self, timeout: Duration) -> io::Result<ExitStatus> {
        apply_cloexec_pre_exec(self);
        let mut child = self.spawn()?;
        wait_timeout(&mut child, timeout)
    }
}

/// Only the direct child is killed: init scripts may already have started daemons (`adbd`)
/// that must survive.
fn wait_timeout(child: &mut Child, timeout: Duration) -> io::Result<ExitStatus> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            // Reap off-thread: a process stuck in uninterruptible sleep ignores SIGKILL.
            let pid = child.id() as libc::pid_t;
            thread::spawn(move || unsafe {
                libc::waitpid(pid, std::ptr::null_mut(), 0);
            });
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("执行超过 {} 秒，已终止", timeout.as_secs_f32()),
            ));
        }
        thread::sleep(POLL_INTERVAL);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct ProcessStat {
    state: char,
    pub pgrp: i32,
    /// Clock ticks since boot. Together with the pid this identifies a process.
    pub start_ticks: u64,
}

impl ProcessStat {
    /// `comm` may contain spaces and `)`.
    fn parse(stat: &str) -> Option<Self> {
        let mut fields = stat[stat.rfind(')')? + 1..].split_whitespace();
        Some(Self {
            state: fields.next()?.chars().next()?,
            pgrp: fields.nth(1)?.parse().ok()?,
            start_ticks: fields.nth(16)?.parse().ok()?,
        })
    }

    pub fn is_zombie(&self) -> bool {
        matches!(self.state, 'Z' | 'X')
    }
}

pub fn process_stat(pid: i32) -> Option<ProcessStat> {
    ProcessStat::parse(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)
}

pub fn all_pids() -> impl Iterator<Item = i32> {
    std::fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
}

/// How long a process has been running, or None if it is gone.
pub fn process_uptime_sec(pid: u32) -> Option<u64> {
    let stat = process_stat(pid as i32)?;
    let uptime = std::fs::read_to_string("/proc/uptime").ok()?;
    let boot_sec: f64 = uptime.split_whitespace().next()?.parse().ok()?;
    let ticks_per_sec = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    if ticks_per_sec <= 0 {
        return None;
    }
    let started_sec = stat.start_ticks as f64 / ticks_per_sec as f64;
    Some((boot_sec - started_sec).max(0.0) as u64)
}

struct PipeReader {
    buf: Arc<Mutex<Vec<u8>>>,
    handle: Option<JoinHandle<()>>,
}

impl PipeReader {
    fn spawn<R: Read + Send + 'static>(pipe: Option<R>) -> Self {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let handle = pipe.map(|mut pipe| {
            let buf = Arc::clone(&buf);
            thread::spawn(move || {
                let mut chunk = [0u8; 4096];
                loop {
                    match pipe.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => buf.lock().unwrap().extend_from_slice(&chunk[..n]),
                        Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
            })
        });
        Self { buf, handle }
    }

    fn finish(self, deadline: Instant) -> Vec<u8> {
        if let Some(handle) = &self.handle {
            while !handle.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(5));
            }
        }
        std::mem::take(&mut *self.buf.lock().unwrap())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &str) -> Command {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", script]);
        cmd
    }

    #[test]
    fn captures_output_and_exit_code() {
        let out = sh("echo out; echo err >&2; exit 3")
            .output_timeout(QUERY_TIMEOUT)
            .unwrap();
        assert_eq!(out.status.code(), Some(3));
        assert_eq!(out.stdout, b"out\n");
        assert_eq!(out.stderr, b"err\n");
    }

    #[test]
    fn does_not_deadlock_on_output_larger_than_the_pipe_buffer() {
        let out = sh("head -c 300000 /dev/zero")
            .output_timeout(QUERY_TIMEOUT)
            .unwrap();
        assert_eq!(out.stdout.len(), 300_000);
    }

    #[test]
    fn kills_hung_commands() {
        let started = Instant::now();
        let limit = Duration::from_millis(200);
        let err = sh("exec sleep 30").output_timeout(limit).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        let err = sh("exec sleep 30").status_timeout(limit).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn returns_when_a_background_grandchild_keeps_the_pipe_open() {
        let started = Instant::now();
        let out = sh("sleep 8 & echo ready")
            .output_timeout(QUERY_TIMEOUT)
            .unwrap();
        assert_eq!(out.stdout, b"ready\n");
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[cfg(unix)]
    #[test]
    fn daemon_child_does_not_inherit_non_cloexec_listener_fd() {
        use std::net::TcpListener;
        use std::os::unix::io::AsRawFd;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let raw_fd = listener.as_raw_fd();
        unsafe {
            let flags = libc::fcntl(raw_fd, libc::F_GETFD);
            assert!(flags >= 0);
            assert_eq!(
                libc::fcntl(raw_fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC),
                0
            );
        }

        let status = sh("sleep 2 >/dev/null 2>&1 </dev/null &")
            .isolate_daemon_fds()
            .status_timeout(QUERY_TIMEOUT)
            .unwrap();
        assert!(status.success());

        drop(listener);
        // 并行用例的子进程在 fork 到 exec 之间会短暂持有该 FD；真正泄漏则会占用满 2 秒。
        let deadline = Instant::now() + Duration::from_secs(1);
        while let Err(err) = TcpListener::bind(addr) {
            assert!(
                Instant::now() < deadline,
                "port must not remain held by background daemon grandchild: {err}"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn reads_process_stat_after_a_hostile_process_name() {
        let stat = "42 (a) b (c) S 1 42 42 0 -1 4194560 1 2 3 4 5 6 7 8 20 0 1 0 98765 1000 2";
        let parsed = ProcessStat::parse(stat).unwrap();
        assert_eq!((parsed.pgrp, parsed.start_ticks), (42, 98765));
        assert!(!parsed.is_zombie());
        assert_eq!(ProcessStat::parse("42 (x) S 1"), None);
        assert_eq!(ProcessStat::parse(""), None);
    }
}
