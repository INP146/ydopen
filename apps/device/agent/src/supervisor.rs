//! Keeps the HTTP worker alive.
//!
//! The process started by `S98ydopen-agent` stays as a tiny single-threaded supervisor and
//! forks the worker. It forks without exec so both processes keep the same `comm` and
//! `/proc/<pid>/exe`: the init script's pidfile check and `killall ydopen-agent` keep working,
//! and a respawn still works if the binary on disk has been replaced.

use crate::logging;
use std::io;
use std::process;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::thread;
use std::time::{Duration, Instant};

const INITIAL_BACKOFF: Duration = Duration::from_secs(1);
const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// A worker that lived this long is considered healthy, so the backoff starts over.
const STABLE_UPTIME: Duration = Duration::from_secs(60);

static STOPPING: AtomicBool = AtomicBool::new(false);
static WORKER_PID: AtomicI32 = AtomicI32::new(0);

pub struct Backoff {
    next: Duration,
}

impl Backoff {
    pub fn new() -> Self {
        Self {
            next: INITIAL_BACKOFF,
        }
    }

    pub fn delay_after(&mut self, uptime: Duration) -> Duration {
        if uptime >= STABLE_UPTIME {
            self.next = INITIAL_BACKOFF;
        }
        let delay = self.next;
        self.next = (delay * 2).min(MAX_BACKOFF);
        delay
    }
}

/// Async-signal-safe: only touches atomics and calls `kill`.
extern "C" fn on_stop_signal(_sig: libc::c_int) {
    STOPPING.store(true, Ordering::SeqCst);
    let pid = WORKER_PID.load(Ordering::SeqCst);
    if pid > 0 {
        unsafe {
            libc::kill(pid, libc::SIGTERM);
        }
    }
}

fn stop_signal_set() -> libc::sigset_t {
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGTERM);
        libc::sigaddset(&mut set, libc::SIGINT);
        set
    }
}

fn set_stop_handler(handler: libc::sighandler_t) {
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = handler;
        libc::sigemptyset(&mut action.sa_mask);
        libc::sigaction(libc::SIGTERM, &action, ptr::null_mut());
        libc::sigaction(libc::SIGINT, &action, ptr::null_mut());
    }
}

fn mask_stop_signals(how: libc::c_int) {
    unsafe {
        libc::sigprocmask(how, &stop_signal_set(), ptr::null_mut());
    }
}

/// Dies with the supervisor even if that one is SIGKILLed, so no orphan keeps the port.
#[cfg(target_os = "linux")]
fn die_with_parent(supervisor: libc::pid_t) {
    unsafe {
        libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL as libc::c_ulong, 0, 0, 0);
        // The supervisor may have died before prctl took effect.
        if libc::getppid() != supervisor {
            libc::_exit(1);
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn die_with_parent(_supervisor: libc::pid_t) {}

/// Stop signals are blocked across the fork so the handler never misses the new worker pid.
fn spawn_worker(worker: &dyn Fn(bool) -> i32, first_start: bool) -> io::Result<libc::pid_t> {
    mask_stop_signals(libc::SIG_BLOCK);
    let supervisor = unsafe { libc::getpid() };
    // SAFETY: the supervisor is single-threaded, so the child may run arbitrary code.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        set_stop_handler(libc::SIG_DFL);
        die_with_parent(supervisor);
        mask_stop_signals(libc::SIG_UNBLOCK);
        process::exit(worker(first_start));
    }
    let result = if pid < 0 {
        Err(io::Error::last_os_error())
    } else {
        WORKER_PID.store(pid, Ordering::SeqCst);
        Ok(pid)
    };
    mask_stop_signals(libc::SIG_UNBLOCK);
    result
}

fn wait_worker(pid: libc::pid_t) -> String {
    let mut status = 0;
    // Wait without reaping, so the pid cannot be recycled while the handler may still use it.
    loop {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let flags = libc::WEXITED | libc::WNOWAIT;
        if unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, flags) } == 0 {
            break;
        }
        if io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            break;
        }
    }
    WORKER_PID.store(0, Ordering::SeqCst);
    while unsafe { libc::waitpid(pid, &mut status, 0) } < 0 {
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::Interrupted {
            return format!("waitpid 失败：{err}");
        }
    }
    if libc::WIFSIGNALED(status) {
        format!("信号 {}", libc::WTERMSIG(status))
    } else {
        format!("退出码 {}", libc::WEXITSTATUS(status))
    }
}

/// Returns early once a stop was requested.
fn backoff_sleep(delay: Duration) {
    let deadline = Instant::now() + delay;
    while !STOPPING.load(Ordering::SeqCst) {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        thread::sleep(left.min(Duration::from_millis(100)));
    }
}

/// Runs `worker` in a child process and restarts it on any exit, until SIGTERM/SIGINT.
/// `worker` gets `true` only on the first start. Must be called before any thread is spawned.
pub fn run(start_banner: &str, worker: &dyn Fn(bool) -> i32) {
    let handler: extern "C" fn(libc::c_int) = on_stop_signal;
    set_stop_handler(handler as libc::sighandler_t);
    mask_stop_signals(libc::SIG_UNBLOCK);

    // A hot update through `ydopen-adbd` hands down its umask of 0, which would leave service
    // definitions, run as root, writable by every process on the device.
    unsafe { libc::umask(0o022) };

    logging::info("supervisor", start_banner);

    let mut backoff = Backoff::new();
    let mut first_start = true;
    while !STOPPING.load(Ordering::SeqCst) {
        let started = Instant::now();
        let reason = match spawn_worker(worker, first_start) {
            Ok(pid) => {
                first_start = false;
                wait_worker(pid)
            }
            Err(err) => format!("fork 失败：{err}"),
        };
        if STOPPING.load(Ordering::SeqCst) {
            break;
        }
        let delay = backoff.delay_after(started.elapsed());
        logging::warn(
            "supervisor",
            &format!(
                "服务进程已退出（{reason}），{} 秒后重启",
                delay.as_secs()
            ),
        );
        backoff_sleep(delay);
    }

    logging::info("supervisor", "收到停止信号，守护进程已退出");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_doubles_up_to_the_cap_and_resets_after_a_stable_run() {
        let mut backoff = Backoff::new();
        let delays: Vec<u64> = (0..8)
            .map(|_| backoff.delay_after(Duration::ZERO).as_secs())
            .collect();
        assert_eq!(delays, [1, 2, 4, 8, 16, 32, 60, 60]);
        assert_eq!(backoff.delay_after(STABLE_UPTIME).as_secs(), 1);
        assert_eq!(backoff.delay_after(Duration::ZERO).as_secs(), 2);
    }
}
