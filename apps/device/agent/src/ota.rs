//! 在线取包的笔端查版本：临时拉起原厂 `ota_mgr`，只发送 `init` 与 `chk_ver`。
//!
//! 原厂 `start_dl` 会自动刷写闲置槽（见 `docs/ota-upgrade.md` 第 1.2 节），因此本模块绝不发送它，
//! 并在 `ota_mgr` 运行期间占住安装器必经的两个路径，防止其他原厂进程触发安装。

use crate::logging;
use crate::proc::{CommandDaemonExt, CommandTimeoutExt, QUERY_TIMEOUT};
use crate::system;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind};
#[cfg(target_os = "linux")]
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

const CONTROL_EVENT: &str = "yd_ota_mgr.control";
const STATUS_EVENT: &str = "yd_ota_mgr.status";
/// `ota_mgr` 启动后才会订阅事件，`init` 需重发直到收到回执。
const INIT_RETRY_INTERVAL: Duration = Duration::from_secs(1);
/// 还原现场前等待 `ota_mgr` 完全退出的时间。
const STOP_GRACE: Duration = Duration::from_secs(2);

static CHECK_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OtaOffer {
    pub target_version: String,
    pub release_notes: Option<String>,
    pub url: String,
    pub size_bytes: u64,
    pub md5: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OtaCheckResult {
    /// 仅表示当前网络解析到的官方节点是否提供更新，`None` 不等于已是最新。
    pub offer: Option<OtaOffer>,
}

/// 写在内存目录里的现场记录，供 Agent 中途重启后还原。
#[derive(Serialize, Deserialize, Default)]
struct Journal {
    /// 为 false 时表示查询前状态文件不存在。
    had_state_file: bool,
    created_files: Vec<PathBuf>,
}

struct OtaEnv {
    ota_mgr: PathBuf,
    ubus: PathBuf,
    state_file: PathBuf,
    install_img: PathBuf,
    install_dir: PathBuf,
    /// 分段下载文件所在目录与文件名前缀。
    segment_dir: PathBuf,
    /// 原厂 `runOtaMgr` 启动前复制的证书与日志配置（来源，目标）。
    support_files: Vec<(PathBuf, PathBuf)>,
    /// 判断原厂 OTA 是否在运行的进程名。
    stock_processes: Vec<String>,
    work_dir: PathBuf,
    init_timeout: Duration,
    check_timeout: Duration,
}

impl OtaEnv {
    fn device() -> Self {
        Self {
            ota_mgr: "/usr/bin/ota_mgr".into(),
            ubus: "/usr/bin/ubus".into(),
            state_file: "/userdata/cfg/ota_shm_data".into(),
            install_img: "/tmp/install.img".into(),
            install_dir: "/tmp/install_ota".into(),
            segment_dir: crate::paths::USERDISK_ROOT.into(),
            support_files: vec![
                ("/etc/certLog.conf".into(), "/var/certLog.conf".into()),
                ("/etc/iotapi.cer".into(), "/var/iotapi.cer".into()),
                ("/etc/iotdown.cer".into(), "/var/iotdown.cer".into()),
                ("/etc/client.crt".into(), "/tmp/client.crt".into()),
            ],
            stock_processes: vec!["ota_mgr".into(), "ota_download".into()],
            work_dir: crate::paths::OTA_CHECK_DIR.into(),
            init_timeout: Duration::from_secs(10),
            check_timeout: Duration::from_secs(30),
        }
    }

    fn journal_path(&self) -> PathBuf {
        self.work_dir.join("journal.json")
    }

    fn state_backup_path(&self) -> PathBuf {
        self.work_dir.join("ota_shm_data.bak")
    }

    fn segment_files(&self) -> Vec<PathBuf> {
        let Ok(entries) = fs::read_dir(&self.segment_dir) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("update_ota.img"))
            .map(|e| e.path())
            .collect()
    }
}

pub fn check_update() -> Result<OtaCheckResult, String> {
    let _guard = CHECK_LOCK
        .try_lock()
        .map_err(|_| String::from("正在查询更新，请稍候"))?;
    let result = check_update_in(&OtaEnv::device());
    match &result {
        Ok(res) => logging::info(
            "ota",
            &match &res.offer {
                Some(offer) => format!("查询到官方更新 {}", offer.target_version),
                None => String::from("当前官方节点未提供更新"),
            },
        ),
        Err(msg) => logging::warn("ota", &format!("查询更新失败：{msg}")),
    }
    result
}

/// Agent 启动时还原上次被中断的查询现场（`ota_mgr` 已随旧进程由 `PR_SET_PDEATHSIG` 结束）。
pub fn recover_interrupted_check() {
    let env = OtaEnv::device();
    if env.work_dir.exists() {
        match restore_device_state(&env) {
            Ok(()) => logging::info("ota", "已还原上次中断的更新查询现场"),
            Err(msg) => logging::warn("ota", &msg),
        }
    }
}

fn check_update_in(env: &OtaEnv) -> Result<OtaCheckResult, String> {
    for bin in [&env.ota_mgr, &env.ubus] {
        if !bin.is_file() {
            return Err(format!("设备缺少 {}，请改用手动导入更新包", bin.display()));
        }
    }
    if env.work_dir.exists() {
        restore_device_state(env)?;
    }
    if stock_ota_running(env) {
        return Err(String::from("原厂 OTA 服务正在运行，为避免触发刷写已取消查询"));
    }
    if env.install_img.symlink_metadata().is_ok() || env.install_dir.symlink_metadata().is_ok() {
        return Err(String::from("检测到原厂安装器残留文件，为避免触发刷写已取消查询"));
    }

    let segments_before = env.segment_files();
    let outcome = prepare_device_state(env).and_then(|()| query_ota_mgr(env));
    for path in env.segment_files() {
        if !segments_before.contains(&path) {
            let _ = fs::remove_file(path);
        }
    }
    let restored = restore_device_state(env);
    let result = outcome?;
    restored?;
    Ok(result)
}

fn prepare_device_state(env: &OtaEnv) -> Result<(), String> {
    let fail = |what: &str, e: std::io::Error| format!("准备更新查询失败（{what}）：{e}");
    fs::create_dir_all(&env.work_dir).map_err(|e| fail("工作目录", e))?;

    let had_state_file = match fs::copy(&env.state_file, env.state_backup_path()) {
        Ok(_) => true,
        Err(e) if e.kind() == ErrorKind::NotFound => false,
        Err(e) => return Err(fail("备份状态文件", e)),
    };
    let pending: Vec<_> = env
        .support_files
        .iter()
        .filter(|(src, dest)| src.exists() && dest.symlink_metadata().is_err())
        .collect();
    // 先记账再动手，任何一步中断都能按记录还原。
    let journal = Journal {
        had_state_file,
        created_files: pending.iter().map(|(_, dest)| dest.clone()).collect(),
    };
    let tmp = env.work_dir.join("journal.tmp");
    fs::write(&tmp, serde_json::to_vec(&journal).unwrap_or_default())
        .and_then(|()| fs::rename(&tmp, env.journal_path()))
        .map_err(|e| fail("现场记录", e))?;

    fs::create_dir(&env.install_img).map_err(|e| fail("占用安装包路径", e))?;
    fs::File::create_new(&env.install_dir).map_err(|e| fail("占用安装目录", e))?;
    for (src, dest) in pending {
        fs::copy(src, dest).map_err(|e| fail("复制证书配置", e))?;
    }
    Ok(())
}

fn stock_ota_running(env: &OtaEnv) -> bool {
    env.stock_processes
        .iter()
        .any(|name| system::is_process_running_by_name(name))
}

/// 幂等还原：状态文件、占位路径与复制的证书配置。全部成功后才删除现场记录。
fn restore_device_state(env: &OtaEnv) -> Result<(), String> {
    let fail = |what: &str, e: std::io::Error| format!("还原更新查询现场失败（{what}）：{e}");
    let ignore_missing = |res: std::io::Result<()>| match res {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    };

    // 原厂服务仍在运行时不能撤掉占位，否则可能放行安装器；留待下次查询或启动再还原。
    let deadline = Instant::now() + STOP_GRACE;
    while stock_ota_running(env) {
        if Instant::now() >= deadline {
            return Err(String::from("原厂 OTA 服务仍在运行，已保留安装拦截，请重启词典笔后重试"));
        }
        thread::sleep(Duration::from_millis(50));
    }

    // 没有记录说明中断发生在改动设备之前，只需清掉工作目录。
    if let Ok(raw) = fs::read(env.journal_path()) {
        let journal: Journal =
            serde_json::from_slice(&raw).map_err(|e| format!("更新查询现场记录损坏：{e}"))?;
        if journal.had_state_file {
            let original =
                fs::read(env.state_backup_path()).map_err(|e| fail("读取状态备份", e))?;
            // 原地覆写以保留属主与权限。
            fs::write(&env.state_file, original).map_err(|e| fail("状态文件", e))?;
        } else {
            ignore_missing(fs::remove_file(&env.state_file)).map_err(|e| fail("状态文件", e))?;
        }
        for path in &journal.created_files {
            ignore_missing(fs::remove_file(path)).map_err(|e| fail("证书配置", e))?;
        }
        // 只移除自己的占位：空目录与空文件。
        if env.install_img.is_dir() {
            fs::remove_dir(&env.install_img).map_err(|e| fail("安装包占位", e))?;
        }
        if fs::symlink_metadata(&env.install_dir).is_ok_and(|m| m.is_file() && m.len() == 0) {
            fs::remove_file(&env.install_dir).map_err(|e| fail("安装目录占位", e))?;
        }
    }
    fs::remove_dir_all(&env.work_dir).map_err(|e| fail("工作目录", e))
}

/// 子进程随当前线程一起结束，避免 Agent 崩溃后留下运行中的 `ota_mgr`。
fn die_with_parent(cmd: &mut Command) -> &mut Command {
    #[cfg(target_os = "linux")]
    unsafe {
        cmd.pre_exec(|| {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    cmd
}

struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn query_ota_mgr(env: &OtaEnv) -> Result<OtaCheckResult, String> {
    let mut listener = Command::new(&env.ubus);
    listener
        .args(["listen", STATUS_EVENT])
        .isolate_daemon_fds()
        .stdout(Stdio::piped());
    let mut listener = ChildGuard(
        die_with_parent(&mut listener)
            .spawn()
            .map_err(|e| format!("无法监听原厂 OTA 状态：{e}"))?,
    );
    let stdout = listener.0.stdout.take().ok_or("无法读取原厂 OTA 状态")?;
    let (tx, events) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(event) = parse_status_event(&line) {
                if tx.send(event).is_err() {
                    break;
                }
            }
        }
    });

    // `ota_mgr` 日志含产品密钥，标准输出一律丢弃。
    let mut manager = Command::new(&env.ota_mgr);
    manager.env("SLOT", system::active_slot_suffix()).isolate_daemon_fds();
    let _manager = ChildGuard(
        die_with_parent(&mut manager)
            .spawn()
            .map_err(|e| format!("无法启动原厂 OTA 服务：{e}"))?,
    );

    let deadline = Instant::now() + env.init_timeout;
    loop {
        send_action(env, "init")?;
        if let Some(event) = wait_for_action(&events, "init", INIT_RETRY_INTERVAL)? {
            if event_field(&event, "status") != "0" {
                return Err(String::from("原厂 OTA 服务初始化失败"));
            }
            break;
        }
        if Instant::now() >= deadline {
            return Err(String::from("原厂 OTA 服务没有响应，请改用手动导入更新包"));
        }
    }

    send_action(env, "chk_ver")?;
    let event = wait_for_action(&events, "chk_ver", env.check_timeout)?
        .ok_or("查询更新超时，请检查词典笔网络")?;
    match event_field(&event, "status") {
        "0" => Ok(OtaCheckResult { offer: None }),
        "2" => {
            let state =
                fs::read(&env.state_file).map_err(|e| format!("读取更新信息失败：{e}"))?;
            parse_offer(&state, &event).map(|offer| OtaCheckResult { offer: Some(offer) })
        }
        "-1" | "-3" => Err(String::from("官方更新服务查询失败，请检查词典笔网络后重试")),
        other => Err(format!("原厂 OTA 服务返回了未知状态 {other}，请改用手动导入更新包")),
    }
}

fn send_action(env: &OtaEnv, action: &'static str) -> Result<(), String> {
    debug_assert!(matches!(action, "init" | "chk_ver"));
    let out = Command::new(&env.ubus)
        .args(["send", CONTROL_EVENT, &format!("{{\"action\":\"{action}\"}}")])
        .output_timeout(QUERY_TIMEOUT)
        .map_err(|e| format!("发送 OTA 请求失败：{e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from("发送 OTA 请求失败"))
    }
}

fn parse_status_event(line: &str) -> Option<Value> {
    let mut root: Value = serde_json::from_str(line.trim()).ok()?;
    root.get_mut(STATUS_EVENT).map(Value::take)
}

fn event_field<'a>(event: &'a Value, key: &str) -> &'a str {
    event.get(key).and_then(Value::as_str).unwrap_or("")
}

fn wait_for_action(
    events: &Receiver<Value>,
    action: &str,
    timeout: Duration,
) -> Result<Option<Value>, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(event) if event_field(&event, "action") == action => return Ok(Some(event)),
            Ok(_) => continue,
            Err(RecvTimeoutError::Timeout) => return Ok(None),
            Err(RecvTimeoutError::Disconnected) => {
                return Err(String::from("原厂 OTA 状态监听意外中断"))
            }
        }
    }
}

/// `ota_shm_data` 是带指针的内存映像，只取其中完整的服务端 JSON，再与本次回执逐项核对，
/// 防止误用上一次查询留下的地址。
fn parse_offer(state: &[u8], event: &Value) -> Result<OtaOffer, String> {
    let response = state
        .iter()
        .enumerate()
        .filter(|(_, b)| **b == b'{')
        .find_map(|(i, _)| {
            serde_json::Deserializer::from_slice(&state[i..])
                .into_iter::<Value>()
                .next()?
                .ok()
                .filter(|v| v.pointer("/data/version/deltaUrl").is_some())
        })
        .ok_or("无法识别原厂更新信息，请改用手动导入更新包")?;
    let text = |pointer: &str| response.pointer(pointer).and_then(Value::as_str);
    let (Some(url), Some(md5), Some(target_version), Some(size_bytes)) = (
        text("/data/version/deltaUrl"),
        text("/data/version/md5sum"),
        text("/data/version/versionName"),
        response.pointer("/data/version/fileSize").and_then(Value::as_u64),
    ) else {
        return Err(String::from("原厂更新信息不完整，请改用手动导入更新包"));
    };
    if event_field(event, "version_name") != target_version
        || event_field(event, "md5") != md5
        || event_field(event, "file_size") != size_bytes.to_string()
    {
        return Err(String::from("原厂更新信息与本次查询结果不一致，请重试"));
    }
    Ok(OtaOffer {
        target_version: target_version.to_string(),
        release_notes: text("/data/releaseNotes/content").and_then(parse_release_notes),
        url: url.to_string(),
        size_bytes,
        md5: md5.to_string(),
    })
}

fn parse_release_notes(raw: &str) -> Option<String> {
    let notes: Vec<Value> = serde_json::from_str(raw).ok()?;
    notes
        .iter()
        .find(|n| event_field(n, "country") == "zh_CN")
        .or(notes.first())
        .map(|n| event_field(n, "content").trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::sync::atomic::{AtomicU32, Ordering};

    const MD5: &str = "0123456789abcdef0123456789abcdef";

    fn server_json(version: &str) -> String {
        serde_json::json!({
            "msg": "success",
            "data": {
                "releaseNotes": {"content": "[{\"country\":\"zh_CN\",\"content\":\"合成说明\"}]"},
                "version": {
                    "deltaUrl": "https://ota.example.test/synthetic.img",
                    "fileSize": 4096, "md5sum": MD5, "versionName": version
                }
            }
        })
        .to_string()
    }

    /// 仿照真机布局：二进制头 + NUL 分隔字符串 + 说明数组 + 完整 JSON。
    fn state_image(version: &str) -> Vec<u8> {
        let mut buf = vec![0x11, 0xe3, 0, 1, b'{', 0xff, 0];
        buf.extend_from_slice(b"[{\"country\":\"zh_CN\",\"content\":\"x\"}]\0");
        buf.extend_from_slice(server_json(version).as_bytes());
        buf.resize(8192, 0);
        buf
    }

    fn status_event(version: &str) -> Value {
        serde_json::json!({"action": "chk_ver", "status": "2", "md5": MD5,
            "file_size": "4096", "version_name": version})
    }

    struct Fixture {
        root: PathBuf,
        env: OtaEnv,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn script(path: &Path, body: &str) {
        fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// 假 `ubus` 用两个文件传递事件；假 `ota_mgr` 收到动作后执行 `on_check`。
    fn fixture(on_check: &str) -> Fixture {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir()
            .join(format!("ydopen-ota-test-{}-{seq}", std::process::id()));
        // Linux 以脚本文件名作为进程名，各用例需互不相同。
        let mgr_name = format!("fake_mgr_{seq}");
        fs::create_dir_all(root.join("disk")).unwrap();
        let r = root.display().to_string();
        for f in ["control", "status"] {
            fs::write(root.join(f), "").unwrap();
        }
        fs::write(root.join("state"), "original-state").unwrap();
        fs::write(root.join("cert.src"), "cert").unwrap();
        fs::write(root.join("new-state"), state_image("4.61.1")).unwrap();
        script(
            &root.join("ubus"),
            &format!(
                "if [ \"$1\" = listen ]; then exec tail -n +1 -f {r}/status; fi\n\
                 echo \"$3\" >> {r}/control"
            ),
        );
        script(
            &root.join(&mgr_name),
            &format!(
                "cd {r}\n\
                 [ -d install.img ] && [ -f install_ota ] && [ -f cert.dest ] && echo ok > guarded\n\
                 emit() {{ echo \"{{ \\\"yd_ota_mgr.status\\\": $1 }}\" >> status; }}\n\
                 while ! grep -q init control; do sleep 0.02; done\n\
                 emit '{{\"action\":\"init\",\"status\":\"0\"}}'\n\
                 while ! grep -q chk_ver control; do sleep 0.02; done\n\
                 emit '{{\"action\":\"get_pkg_status\",\"status\":\"0\"}}'\n\
                 {on_check}\n\
                 exec sleep 30"
            ),
        );
        let env = OtaEnv {
            ota_mgr: root.join(&mgr_name),
            ubus: root.join("ubus"),
            state_file: root.join("state"),
            install_img: root.join("install.img"),
            install_dir: root.join("install_ota"),
            segment_dir: root.join("disk"),
            support_files: vec![
                (root.join("cert.src"), root.join("cert.dest")),
                (root.join("missing.src"), root.join("missing.dest")),
            ],
            stock_processes: vec![mgr_name],
            work_dir: root.join("work"),
            init_timeout: Duration::from_secs(8),
            check_timeout: Duration::from_secs(8),
        };
        Fixture { root, env }
    }

    fn assert_restored(fx: &Fixture) {
        assert_eq!(fs::read(&fx.env.state_file).unwrap(), b"original-state");
        for name in ["install.img", "install_ota", "cert.dest", "work"] {
            assert!(!fx.root.join(name).exists(), "{name} 应被清理");
        }
    }

    #[test]
    fn returns_offer_and_restores_everything() {
        let fx = fixture(&format!(
            "cat new-state > state; echo seg > disk/update_ota.img_0\nemit '{}'",
            status_event("4.61.1")
        ));
        fs::write(fx.root.join("disk/update_ota.img.keep"), "user").unwrap();
        let offer = check_update_in(&fx.env).unwrap().offer.unwrap();
        assert_eq!(
            offer,
            OtaOffer {
                target_version: "4.61.1".into(),
                release_notes: Some("合成说明".into()),
                url: "https://ota.example.test/synthetic.img".into(),
                size_bytes: 4096,
                md5: MD5.into(),
            }
        );
        assert!(fx.root.join("guarded").exists(), "ota_mgr 启动前必须已占住安装路径");
        assert!(!fx.root.join("disk/update_ota.img_0").exists());
        assert!(fx.root.join("disk/update_ota.img.keep").exists());
        assert_restored(&fx);

        let sent = fs::read_to_string(fx.root.join("control")).unwrap();
        assert!(sent
            .lines()
            .all(|l| l == "{\"action\":\"init\"}" || l == "{\"action\":\"chk_ver\"}"));
    }

    #[test]
    fn reports_no_update_and_service_errors() {
        let fx = fixture("emit '{\"action\":\"chk_ver\",\"status\":\"0\",\"version_name\":\"4.61.0\"}'");
        assert_eq!(check_update_in(&fx.env).unwrap(), OtaCheckResult { offer: None });
        assert_restored(&fx);

        for status in ["-1", "-3", "7"] {
            let fx = fixture(&format!(
                "emit '{{\"action\":\"chk_ver\",\"status\":\"{status}\"}}'"
            ));
            assert!(check_update_in(&fx.env).is_err());
            assert_restored(&fx);
        }
    }

    #[test]
    fn restores_after_timeout() {
        let mut fx = fixture("");
        fx.env.check_timeout = Duration::from_millis(300);
        assert!(check_update_in(&fx.env).unwrap_err().contains("超时"));
        assert_restored(&fx);
    }

    #[test]
    fn refuses_to_run_when_installer_paths_exist() {
        let fx = fixture("");
        fs::write(&fx.env.install_img, "stock").unwrap();
        assert!(check_update_in(&fx.env).unwrap_err().contains("残留"));
        assert_eq!(fs::read(&fx.env.install_img).unwrap(), b"stock");
        assert!(fs::read_to_string(fx.root.join("control")).unwrap().is_empty());
    }

    #[test]
    fn recovers_interrupted_check_at_every_stage() {
        // 完整准备后中断。
        let fx = fixture("");
        prepare_device_state(&fx.env).unwrap();
        fs::write(&fx.env.state_file, "modified").unwrap();
        restore_device_state(&fx.env).unwrap();
        assert_restored(&fx);

        // 记账后、动手前中断。
        prepare_device_state(&fx.env).unwrap();
        fs::remove_dir(&fx.env.install_img).unwrap();
        fs::remove_file(&fx.env.install_dir).unwrap();
        fs::remove_file(fx.root.join("cert.dest")).unwrap();
        restore_device_state(&fx.env).unwrap();
        assert_restored(&fx);

        // 记账前中断。
        fs::create_dir(&fx.env.work_dir).unwrap();
        restore_device_state(&fx.env).unwrap();
        assert_restored(&fx);

        // 原本没有状态文件。
        fs::remove_file(&fx.env.state_file).unwrap();
        prepare_device_state(&fx.env).unwrap();
        fs::write(&fx.env.state_file, "created").unwrap();
        restore_device_state(&fx.env).unwrap();
        assert!(!fx.env.state_file.exists());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn keeps_install_guard_while_stock_service_runs() {
        let fx = fixture("");
        prepare_device_state(&fx.env).unwrap();
        let stock = ChildGuard(Command::new(&fx.env.ota_mgr).isolate_daemon_fds().spawn().unwrap());
        thread::sleep(Duration::from_millis(100));
        assert!(restore_device_state(&fx.env).unwrap_err().contains("仍在运行"));
        assert!(fx.env.install_img.is_dir() && fx.env.install_dir.is_file());
        drop(stock);
        restore_device_state(&fx.env).unwrap();
        assert_restored(&fx);

        let _stock = ChildGuard(Command::new(&fx.env.ota_mgr).isolate_daemon_fds().spawn().unwrap());
        thread::sleep(Duration::from_millis(100));
        assert!(check_update_in(&fx.env).unwrap_err().contains("正在运行"));
    }

    #[test]
    fn rejects_stale_or_unreadable_state() {
        let state = state_image("4.61.1");
        assert!(parse_offer(&state, &status_event("4.61.1")).is_ok());
        assert!(parse_offer(&state, &status_event("4.61.2"))
            .unwrap_err()
            .contains("不一致"));
        let truncated = &state[..state.iter().rposition(|b| *b == b'}').unwrap() - 2];
        assert!(parse_offer(truncated, &status_event("4.61.1")).is_err());
        assert!(parse_offer(&[0u8; 64], &status_event("4.61.1")).is_err());
    }
}
