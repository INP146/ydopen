//! Starts the real binary on a free port. The agent touches `/userdisk` and `/tmp`, so these
//! tests belong in the Linux build container, not on a host.
#![allow(dead_code)]

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub const BIN: &str = env!("CARGO_BIN_EXE_ydopen-agent");

pub struct Agent {
    pub child: Child,
    pub addr: SocketAddr,
    log: PathBuf,
}

impl Agent {
    pub fn start_on(addr: SocketAddr) -> Self {
        let log = std::env::temp_dir().join(format!("ydopen-agent-test-{}.log", addr.port()));
        let mut command = Command::new(BIN);
        command
            .args(["--listen", &addr.to_string()])
            .stdout(Stdio::null())
            .stderr(fs::File::create(&log).unwrap());
        // What a hot update over USB hands down.
        unsafe {
            command.pre_exec(|| {
                libc::umask(0);
                Ok(())
            });
        }
        let child = command.spawn().unwrap();
        Self { child, addr, log }
    }

    pub fn start() -> Self {
        Self::start_on(free_addr())
    }

    pub fn supervisor_pid(&self) -> i32 {
        self.child.id() as i32
    }

    /// Raw HTTP response, or None while the API is down.
    pub fn request(&self, method: &str, path: &str, extra_headers: &str) -> Option<String> {
        self.send_request(method, path, extra_headers, "")
    }

    /// Status code and JSON body. Panics while the API is down.
    pub fn call(&self, method: &str, path: &str, body: &str) -> (u16, serde_json::Value) {
        let response = self
            .send_request(method, path, "", body)
            .unwrap_or_else(|| panic!("no response: {method} {path}"));
        let status = response.split(' ').nth(1).unwrap().parse().unwrap();
        (status, parse_body(&response))
    }

    fn send_request(
        &self,
        method: &str,
        path: &str,
        extra_headers: &str,
        body: &str,
    ) -> Option<String> {
        let mut stream = TcpStream::connect(self.addr).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let head = format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nContent-Length: {}\r\n\
             Connection: close\r\n{extra_headers}\r\n{body}",
            body.len()
        );
        stream.write_all(head.as_bytes()).ok()?;
        let mut text = String::new();
        stream.read_to_string(&mut text).ok()?;
        Some(text)
    }

    pub fn health_body(&self) -> Option<String> {
        self.request("GET", "/health", "")
    }

    /// Worker pid as reported by `/health`, or None while the API is down.
    pub fn health_pid(&self) -> Option<i32> {
        let text = self.health_body()?;
        let rest = text.split("\"pid\":").nth(1)?;
        rest.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
    }

    pub fn wait_healthy(&self) -> i32 {
        wait_for("agent healthy", || self.health_pid())
    }

    pub fn log(&self) -> String {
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

pub fn parse_body(response: &str) -> serde_json::Value {
    let body = response.split("\r\n\r\n").nth(1).expect("response body");
    serde_json::from_str(body).unwrap_or_else(|e| panic!("{e}: {response}"))
}

pub fn free_addr() -> SocketAddr {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap()
}

pub fn wait_for<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if let Some(value) = check() {
            return value;
        }
        thread::sleep(Duration::from_millis(50));
    }
    panic!("timed out waiting for: {what}");
}

pub fn send(pid: i32, signal: i32) {
    assert_eq!(unsafe { libc::kill(pid, signal) }, 0);
}

/// Gone or a zombie: an orphan is reaped by the container's init, which may never do so.
pub fn is_dead(pid: i32) -> bool {
    match fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => stat.rsplit(')').next().unwrap().trim_start().starts_with('Z'),
        Err(_) => true,
    }
}
