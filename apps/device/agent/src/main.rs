mod beacon;
mod debug;
mod files;
mod http_util;
mod logging;
mod miniapp;
mod ota;
mod paths;
mod proc;
mod screen;
mod services;
mod ssh;
mod ssh_keys;
mod supervisor;
mod system;
mod usb;

use http_util::{
    binary_response, error_response, is_from_web_page, json_response, parse_json_body,
    parse_json_or_query, parse_query_map,
};
use paths::{
    APPLOG_DIR, DEFAULT_AGENT_PORT, DEFAULT_LISTEN_ADDR, LOGS_DIR, RUNTIME_DIR, SSH_CONFIG_DIR,
    USERDISK_ROOT,
};
use std::env;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

const HTTP_WORKER_THREADS: usize = 4;

/// Serializes management, file, and subprocess routes so existing state-reconciliation invariants
/// stay identical to a single-threaded loop, while allowing `/debug/screen/stream` and
/// `/debug/screen/input` to run with zero head-of-line blocking.
static ADMIN_ROUTE_LOCK: Mutex<()> = Mutex::new(());

fn handle_request(mut req: Request, started_at: Instant) {
    let method = req.method().clone();
    let raw_url = req.url().to_string();
    let path = raw_url.split('?').next().unwrap_or("/");

    if is_from_web_page(req.headers()) {
        let _ = req.respond(error_response(403, "拒绝来自网页的请求"));
        return;
    }

    // Fast lane 1: Persistent binary frame push stream (hands socket off to dedicated stream thread
    // immediately so none of the HTTP worker threads are tied up).
    if method == Method::Get && path == "/debug/screen/stream" {
        let adaptive = raw_url.ends_with("?quality=adaptive");
        let writer = req.into_writer();
        thread::spawn(move || {
            screen::serve_live_screen_stream(writer, adaptive);
        });
        return;
    }

    // Fast lane 2: Low-latency touch & physical button injection (never blocked behind getSnapshot
    // subprocesses like `update_engine --misc=display` or `/apps` directory scans).
    if method == Method::Post && path == "/debug/screen/input" {
        let response = match parse_json_body::<screen::ScreenInputRequest>(&mut req) {
            Ok(body) => match screen::handle_screen_input(body) {
                Ok(res) => json_response(200, &res),
                Err(msg) => error_response(400, msg),
            },
            Err(msg) => error_response(400, msg),
        };
        let _ = req.respond(response);
        return;
    }

    // Fast lane 3: Lightweight `/health` probe.
    if method == Method::Get && path == "/health" {
        let _ = req.respond(json_response(200, &system::get_health_status(started_at)));
        return;
    }

    // 查询官方更新最长约 40 秒，使用自己的互斥锁并在独立线程执行，不阻塞管理路由。
    if method == Method::Post && path == "/ota/check" {
        thread::spawn(move || {
            let response = match ota::check_update() {
                Ok(res) => json_response(200, &res),
                Err(msg) => error_response(400, msg),
            };
            let _ = req.respond(response);
        });
        return;
    }

    let _admin_guard = ADMIN_ROUTE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let response = match (&method, path) {
        (&Method::Get, "/health") => json_response(200, &system::get_health_status(started_at)),
        (&Method::Get, "/system/status") => json_response(200, &system::get_system_status()),
        (&Method::Get, "/services") => json_response(200, &services::list()),
        (_, p) if p.starts_with("/services/") => {
            handle_service_route(&mut req, &raw_url, &p["/services/".len()..])
        }
        (&Method::Post, "/service-manager/resume") => match services::custom::resume() {
            Ok(()) => json_response(200, &services::list()),
            Err((status, msg)) => error_response(status, msg),
        },
        (&Method::Get, "/auth") => json_response(
            200,
            &serde_json::json!({
                "ssh": ssh::get_ssh_access(),
                "adb": { "authorizedKeysCount": usb::list_adb_keys().keys.len() },
            }),
        ),
        (&Method::Get, "/auth/ssh/keys") => {
            json_response(200, &ssh_keys::list_authorized_keys_in(Path::new(SSH_CONFIG_DIR)))
        }
        (&Method::Post, "/auth/ssh/keys") => {
            match parse_json_body::<ssh_keys::SshKeysActionRequest>(&mut req) {
                Ok(body) => {
                    let _ = ssh::ensure_ssh_config_files();
                    match ssh_keys::handle_ssh_keys_action_in(Path::new(SSH_CONFIG_DIR), body) {
                        Ok(res) => json_response(200, &res),
                        Err(msg) => error_response(400, msg),
                    }
                }
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Get, "/auth/adb/keys") => json_response(200, &usb::list_adb_keys()),
        (&Method::Post, "/auth/adb/keys") => {
            match parse_json_body::<usb::AdbKeysActionRequest>(&mut req) {
                Ok(body) => match usb::handle_adb_keys_action(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Get, "/apps") => json_response(200, &miniapp::list_installed_miniapps()),
        (&Method::Post, "/apps/install") => {
            let q = parse_query_map(&raw_url);
            let should_launch = q
                .get("launch")
                .map(|v| matches!(v.as_str(), "1" | "true"))
                .unwrap_or(true);
            let fallback_app_id = q.get("appId").map(String::as_str);
            match miniapp::install_miniapp_amr(req.as_reader(), should_launch, fallback_app_id) {
                Ok(list) => json_response(200, &list),
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/apps/launch") => {
            let q = parse_query_map(&raw_url);
            let app_id = q.get("appId").map(String::as_str).unwrap_or("");
            match miniapp::launch_miniapp_by_id(app_id) {
                Ok(()) => json_response(200, &serde_json::json!({ "ok": true })),
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/apps/uninstall") => {
            let q = parse_query_map(&raw_url);
            let app_id = q.get("appId").map(String::as_str).unwrap_or("");
            match miniapp::uninstall_miniapp_by_id(app_id) {
                Ok(list) => json_response(200, &list),
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/system/slot") => {
            match parse_json_or_query(&mut req, &raw_url, system::SlotActionRequest::from_query) {
                Ok(body) => match system::handle_slot_action(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/system/reboot") => {
            system::schedule_device_reboot();
            json_response(200, &serde_json::json!({ "ok": true }))
        }
        (&Method::Post, "/debug/screenshot") => {
            match debug::capture_screen_png(Path::new(RUNTIME_DIR)) {
                Ok(png_bytes) => binary_response(200, &b"image/png"[..], png_bytes),
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Get, "/debug/logs") => {
            let q = parse_query_map(&raw_url);
            let source = q.get("source").map(String::as_str).unwrap_or("agent");
            let requested_file = q.get("file").map(String::as_str);
            let max_bytes = q.get("maxBytes").and_then(|v| v.parse::<usize>().ok());
            match debug::read_device_log_with_roots(
                source,
                requested_file,
                max_bytes,
                Path::new(LOGS_DIR),
                Path::new(RUNTIME_DIR),
                Path::new(APPLOG_DIR),
            ) {
                Ok(res) => json_response(200, &res),
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/debug/logs/clear") => {
            match parse_json_or_query(&mut req, &raw_url, debug::LogClearRequest::from_query) {
                Ok(body) => match debug::clear_device_log_with_roots(
                    &body.source,
                    Path::new(LOGS_DIR),
                    Path::new(RUNTIME_DIR),
                    Path::new(APPLOG_DIR),
                ) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Get, "/files/list") => {
            let q = parse_query_map(&raw_url);
            let target_path = q.get("path").map(String::as_str).unwrap_or(USERDISK_ROOT);
            let full_fs = q
                .get("fullFs")
                .map(|v| matches!(v.as_str(), "1" | "true"))
                .unwrap_or(false);
            match files::list_directory(target_path, full_fs) {
                Ok(res) => json_response(200, &res),
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Get, "/files/download") => {
            let q = parse_query_map(&raw_url);
            let target_path = q.get("path").map(String::as_str).unwrap_or("");
            let full_fs = q
                .get("fullFs")
                .map(|v| matches!(v.as_str(), "1" | "true"))
                .unwrap_or(false);
            match files::open_file_for_download(target_path, full_fs) {
                Ok(files::DownloadPayload::Stream(file)) => {
                    let header = Header::from_bytes(
                        &b"Content-Type"[..],
                        &b"application/octet-stream"[..],
                    )
                    .expect("valid octet-stream header");
                    let _ = req.respond(
                        Response::from_file(file)
                            .with_status_code(StatusCode(200))
                            .with_header(header),
                    );
                    return;
                }
                Ok(files::DownloadPayload::Bytes(bytes)) => {
                    binary_response(200, &b"application/octet-stream"[..], bytes)
                }
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/files/upload") => {
            let q = parse_query_map(&raw_url);
            let target_path = q.get("path").cloned().unwrap_or_default();
            let full_fs = q
                .get("fullFs")
                .map(|v| matches!(v.as_str(), "1" | "true"))
                .unwrap_or(false);
            let mut reader = req.as_reader();
            match files::stream_upload_to_path(&target_path, full_fs, &mut reader) {
                Ok(res) => json_response(200, &res),
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/files/mkdir") => {
            match parse_json_body::<files::PathMutationRequest>(&mut req) {
                Ok(body) => match files::create_directory(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/files/rename") => {
            match parse_json_body::<files::RenamePathRequest>(&mut req) {
                Ok(body) => match files::rename_entry(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/files/delete") => {
            match parse_json_body::<files::PathMutationRequest>(&mut req) {
                Ok(body) => match files::delete_entry(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/files/chmod") => {
            match parse_json_body::<files::ChmodPathRequest>(&mut req) {
                Ok(body) => match files::chmod_entry(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/files/compress") => {
            match parse_json_body::<files::CompressPathsRequest>(&mut req) {
                Ok(body) => match files::compress_entries(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (&Method::Post, "/files/extract") => {
            match parse_json_body::<files::ExtractArchiveRequest>(&mut req) {
                Ok(body) => match files::extract_archive(body) {
                    Ok(res) => json_response(200, &res),
                    Err(msg) => error_response(400, msg),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        _ => error_response(404, format!("Not found: {} {}", method, path)),
    };

    let _ = req.respond(response);
}

/// `rest` is everything after `/services/`: `<id>` or `<id>/action`.
fn handle_service_route(
    req: &mut Request,
    raw_url: &str,
    rest: &str,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let (id, sub) = rest.split_once('/').unwrap_or((rest, ""));
    let not_found = || error_response(404, format!("没有名为 {id} 的服务"));
    match (req.method(), sub) {
        (&Method::Get, "") => match services::get(id) {
            Some(status) => json_response(200, &status),
            None => not_found(),
        },
        (&Method::Put, "") => match parse_json_body::<services::custom::SaveRequest>(req) {
            Ok(body) => match services::custom::save(id, body) {
                Ok(status) => json_response(200, &status),
                Err((status, msg)) => error_response(status, msg),
            },
            Err(msg) => error_response(400, msg),
        },
        (&Method::Delete, "") => match services::custom::delete(id) {
            Ok(()) => json_response(200, &services::list()),
            Err((status, msg)) => error_response(status, msg),
        },
        (&Method::Post, "action") => {
            match parse_json_or_query(req, raw_url, services::ServiceActionRequest::from_query) {
                Ok(body) => match services::act(id, body.action) {
                    Some(Ok(status)) => json_response(200, &status),
                    Some(Err((status, msg))) => error_response(status, msg),
                    None => not_found(),
                },
                Err(msg) => error_response(400, msg),
            }
        }
        (method, _) => error_response(404, format!("Not found: {method} /services/{rest}")),
    }
}

fn parse_listen_addr() -> Result<SocketAddr, String> {
    let mut args = env::args().skip(1);
    let mut addr_str = String::from(DEFAULT_LISTEN_ADDR);
    while let Some(arg) = args.next() {
        if arg == "--listen" {
            addr_str = args
                .next()
                .ok_or_else(|| String::from("--listen 需要参数"))?;
        } else if arg == "--version" || arg == "-V" {
            println!("ydopen-agent {}", env!("CARGO_PKG_VERSION"));
            std::process::exit(0);
        } else {
            return Err(format!("未知参数：{arg}"));
        }
    }
    let addr: SocketAddr = addr_str
        .parse()
        .map_err(|e| format!("无效监听地址 {addr_str}：{e}"))?;
    if !addr.ip().is_loopback() {
        return Err(format!(
            "安全约束：ydopen-agent 仅允许绑定回环地址（127.0.0.1），拒绝 {addr}"
        ));
    }
    Ok(addr)
}

fn main() {
    let listen_addr = match parse_listen_addr() {
        Ok(addr) => addr,
        Err(msg) => {
            logging::error("cli", &msg);
            std::process::exit(2);
        }
    };

    if listen_addr.port() == DEFAULT_AGENT_PORT {
        debug::rotate_default_managed_logs();
    }

    let start_banner = format!(
        "ydopen-agent v{} 守护启动（pid={}, listen={}, from={}）",
        env!("CARGO_PKG_VERSION"),
        std::process::id(),
        listen_addr,
        system::detect_running_from()
    );
    supervisor::run(&start_banner, &|first_start| {
        run_worker(listen_addr, first_start)
    });
}

/// Serves requests until the listener fails; the supervisor then starts a fresh worker.
fn run_worker(listen_addr: SocketAddr, first_start: bool) -> i32 {
    let listen_port = listen_addr.port();
    services::init(listen_port);
    if listen_port == DEFAULT_AGENT_PORT {
        ota::recover_interrupted_check();
    }

    // Boot/initial reconciliation before binding `19461` so rescue SSH + USB ADB come up first.
    if first_start {
        logging::info(
            "worker",
            &format!(
                "首次启动（pid={}），开始对账 USB 与 OpenSSH 系统服务",
                std::process::id()
            ),
        );
        let _guard = services::lock_reconcile();
        services::reconcile_all(true);
        logging::info("worker", &format!("服务对账完成：{}", services::summary()));
    }

    let server = match Server::http(listen_addr) {
        Ok(srv) => {
            logging::info(
                "worker",
                &format!(
                    "HTTP 服务就绪，监听 {listen_addr}（pid={}）",
                    std::process::id()
                ),
            );
            srv
        }
        Err(err) => {
            logging::error("worker", &format!("无法绑定 {listen_addr}：{err}"));
            return 1;
        }
    };

    // Last on purpose: user services may only start once every way into the device is up.
    services::custom::start(listen_port);

    // Continuous desired-state supervision loop: keeps real OS daemons (`sshd`, `adbd`,
    // `/tmp/.usb_config`, and shell-unlock markers) reconciled toward the authoritative
    // `services` configuration (e.g., reviving `sshd` within 2s if stock `sshd_service` runs
    // `killall sshd`, while staying stopped whenever the user ran `service stop`).
    let manage_default_logs = listen_port == DEFAULT_AGENT_PORT;
    thread::spawn(move || {
        let mut ticks: u32 = 0;
        loop {
            thread::sleep(Duration::from_secs(2));
            ticks = ticks.wrapping_add(1);
            if manage_default_logs && ticks % 30 == 0 {
                debug::rotate_default_managed_logs();
            }
            screen::reap_stale_virtual_touch();
            let _guard = services::lock_reconcile();
            services::reconcile_all(false);
            drop(_guard);
            if manage_default_logs && (ticks == 1 || ticks % 7 == 0) {
                beacon::maybe_broadcast_ssh_beacon();
            }
        }
    });

    let started_at = Instant::now();
    let shared_server = Arc::new(server);
    for _ in 1..HTTP_WORKER_THREADS {
        let srv = Arc::clone(&shared_server);
        thread::spawn(move || {
            while let Ok(request) = srv.recv() {
                handle_request(request, started_at);
            }
        });
    }

    loop {
        match shared_server.recv() {
            Ok(request) => handle_request(request, started_at),
            // tiny_http stops accepting for good after a single accept() error.
            Err(err) => {
                logging::error("worker", &format!("监听中断：{err}"));
                return 1;
            }
        }
    }
}
