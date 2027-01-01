//! One running service: a process that leads its own session and process group.

use super::definition::Launch;
use crate::proc::{self, CommandDaemonExt};
use std::fs::{self, OpenOptions};
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SERVICE_ID_ENV: &str = "YDOPEN_SERVICE_ID";
const AGENT_PORT_ENV: &str = "YDOPEN_AGENT_PORT";
const DEFAULT_PATH: &str = "/bin:/sbin:/usr/bin:/usr/sbin";
/// Under memory pressure the kernel should kill user services before the rescue channels.
const OOM_SCORE_ADJ: &str = "500";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Exit {
    Code(i32),
    Signal(i32),
    /// Taken over from a previous agent, so only its parent could have read the exit status.
    Unknown,
    NotStarted(String),
}

impl Exit {
    pub fn is_success(&self) -> bool {
        *self == Self::Code(0)
    }

    pub fn describe(&self) -> String {
        match self {
            Self::Code(code) => format!("退出码 {code}"),
            Self::Signal(signal) => format!("被信号 {signal} 终止"),
            Self::Unknown => String::from("已退出，原因未知"),
            Self::NotStarted(reason) => format!("启动失败：{reason}"),
        }
    }
}

pub struct Process {
    pub pid: i32,
    pub start_ticks: u64,
    pub launch: Launch,
    pub started: Instant,
    is_child: bool,
}

/// Identifies processes started by one agent for one service, even without a record of them.
fn markers(id: &str, agent_port: u16) -> [(&'static str, String); 2] {
    [
        (SERVICE_ID_ENV, id.to_string()),
        (AGENT_PORT_ENV, agent_port.to_string()),
    ]
}

impl Process {
    pub fn spawn(id: &str, agent_port: u16, launch: &Launch, log: &Path) -> Result<Self, String> {
        if let Some(parent) = log.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建日志目录失败：{e}"))?;
        }
        // The log is written directly, never through a pipe: the service must survive the agent.
        let output = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(log)
            .map_err(|e| format!("打开日志文件失败：{e}"))?;
        let errors = output
            .try_clone()
            .map_err(|e| format!("打开日志文件失败：{e}"))?;
        let (program, args) = launch
            .exec
            .split_first()
            .ok_or_else(|| String::from("没有指定要运行的程序"))?;

        let mut command = Command::new(program);
        command
            .args(args)
            .env_clear()
            .env("PATH", DEFAULT_PATH)
            .env("HOME", "/root")
            .env("USER", "root")
            .envs(&launch.environment)
            .envs(markers(id, agent_port))
            .current_dir(launch.working_directory.as_deref().unwrap_or("/"))
            .isolate_daemon_fds()
            .stdout(Stdio::from(output))
            .stderr(Stdio::from(errors))
            .start_new_session();
        let child = command.spawn().map_err(|e| {
            let dir_missing = launch
                .working_directory
                .as_deref()
                .is_some_and(|dir| !Path::new(dir).is_dir());
            match e.kind() {
                _ if dir_missing => String::from("工作目录不存在"),
                io::ErrorKind::NotFound => format!("找不到 {program}，或缺少它依赖的解释器"),
                io::ErrorKind::PermissionDenied => format!("{program} 没有可执行权限"),
                _ => format!("{program}：{e}"),
            }
        })?;
        let pid = child.id() as i32;
        let _ = fs::write(format!("/proc/{pid}/oom_score_adj"), OOM_SCORE_ADJ);
        Ok(Self {
            pid,
            start_ticks: proc::process_stat(pid).map_or(0, |stat| stat.start_ticks),
            launch: launch.clone(),
            started: Instant::now(),
            is_child: true,
        })
    }

    /// Takes over a process recorded by a previous agent. The start time rules out a reused pid.
    pub fn adopt(pid: i32, start_ticks: u64, launch: Launch) -> Option<Self> {
        if !is_alive(pid, start_ticks) {
            return None;
        }
        let age = Duration::from_secs(proc::process_uptime_sec(pid as u32).unwrap_or(0));
        let now = Instant::now();
        Some(Self {
            pid,
            start_ticks,
            launch,
            started: now.checked_sub(age).unwrap_or(now),
            is_child: false,
        })
    }

    /// Returns the outcome once the main process is gone, and reaps it. Call again only on None.
    pub fn poll_exit(&self) -> Option<Exit> {
        if !self.is_child {
            return (!is_alive(self.pid, self.start_ticks)).then_some(Exit::Unknown);
        }
        let mut status = 0;
        match unsafe { libc::waitpid(self.pid, &mut status, libc::WNOHANG) } {
            0 => None,
            pid if pid == self.pid && libc::WIFSIGNALED(status) => {
                Some(Exit::Signal(libc::WTERMSIG(status)))
            }
            pid if pid == self.pid => Some(Exit::Code(libc::WEXITSTATUS(status))),
            _ => Some(Exit::Unknown),
        }
    }

    pub fn signal_group(&self, signal: i32) {
        if self.pid > 1 {
            unsafe {
                libc::kill(-self.pid, signal);
            }
        }
    }

    /// The group outlives its leader while helpers are still shutting down. Its number cannot be
    /// reused until the last member is gone.
    pub fn group_is_empty(&self) -> bool {
        !proc::all_pids()
            .filter_map(proc::process_stat)
            .any(|stat| stat.pgrp == self.pid && !stat.is_zombie())
    }
}

fn is_alive(pid: i32, start_ticks: u64) -> bool {
    pid > 1
        && proc::process_stat(pid)
            .is_some_and(|stat| stat.start_ticks == start_ticks && !stat.is_zombie())
}

/// Kills what an agent started for this service but did not live long enough to record.
pub fn kill_strays(id: &str, agent_port: u16) -> usize {
    let wanted = markers(id, agent_port).map(|(key, value)| format!("{key}={value}").into_bytes());
    let strays: Vec<i32> = proc::all_pids()
        .filter(|pid| {
            let environ = fs::read(format!("/proc/{pid}/environ")).unwrap_or_default();
            let vars: Vec<&[u8]> = environ.split(|b| *b == 0).collect();
            wanted.iter().all(|entry| vars.contains(&entry.as_slice()))
        })
        .collect();
    for pid in &strays {
        unsafe {
            libc::kill(*pid, libc::SIGKILL);
        }
    }
    strays.len()
}
