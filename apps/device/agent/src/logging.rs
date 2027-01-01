//! Unified single-syscall structured logger for `ydopen-agent` (`supervisor` + `worker`).
//!
//! `S98ydopen-agent` opens `ydopen-agent.log` with `>>` (`O_APPEND`) on stderr. Formatting each
//! complete record into a single buffer and writing it with one `write_all` guarantees atomic,
//! non-interleaved lines across the supervisor parent, HTTP thread, and background watchdog.

use std::io::{self, Write};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LogLevel {
    Info,
    Warn,
    Error,
}

impl LogLevel {
    pub fn as_padded_str(self) -> &'static str {
        match self {
            Self::Info => "INFO ",
            Self::Warn => "WARN ",
            Self::Error => "ERROR",
        }
    }
}

pub fn format_local_timestamp(epoch_secs: i64) -> String {
    #[allow(deprecated)]
    let secs = epoch_secs as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let ok = unsafe { !libc::localtime_r(&secs, &mut tm).is_null() };
    if ok {
        format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
            tm.tm_year + 1900,
            tm.tm_mon + 1,
            tm.tm_mday,
            tm.tm_hour,
            tm.tm_min,
            tm.tm_sec
        )
    } else {
        format!("{epoch_secs}")
    }
}

pub fn format_log_line(ts: &str, level: LogLevel, tag: &str, message: &str) -> String {
    let single_line = message
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" | ");
    format!("{ts} {} [{tag}] {single_line}\n", level.as_padded_str())
}

pub fn emit(level: LogLevel, tag: &str, message: &str) {
    let epoch_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let ts = format_local_timestamp(epoch_secs);
    let line = format_log_line(&ts, level, tag, message);
    let _ = io::stderr().write_all(line.as_bytes());
}

pub fn info(tag: &str, message: &str) {
    emit(LogLevel::Info, tag, message);
}

pub fn warn(tag: &str, message: &str) {
    emit(LogLevel::Warn, tag, message);
}

pub fn error(tag: &str, message: &str) {
    emit(LogLevel::Error, tag, message);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_aligned_single_line_structured_records() {
        let line = format_log_line(
            "2026-12-28 06:05:12",
            LogLevel::Info,
            "worker",
            "首次启动\n第二行补充\n",
        );
        assert_eq!(
            line,
            "2026-12-28 06:05:12 INFO  [worker] 首次启动 | 第二行补充\n"
        );

        let ts = format_local_timestamp(1_798_409_112);
        assert_eq!(ts.len(), 19);
        assert_eq!(&ts[4..5], "-");
        assert_eq!(&ts[10..11], " ");
    }
}
