use crate::logging;
use crate::proc::{CommandTimeoutExt, QUERY_TIMEOUT};
use lz4_flex::block::{compress_into, get_maximum_output_size};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const LOGICAL_WIDTH: usize = 936;
pub const LOGICAL_HEIGHT: usize = 280;
pub const PHYS_WIDTH: usize = 280;
pub const PHYS_HEIGHT: usize = 936;
pub const BYTES_PER_PIXEL: usize = 4;
pub const LOGICAL_RGBA_BYTES: usize = LOGICAL_WIDTH * LOGICAL_HEIGHT * BYTES_PER_PIXEL;

/// Binary stream packet header (`20` bytes):
/// `[0..4]`   magic `b"YDS2"`
/// `[4..6]`   `dirty_x: u16` LE
/// `[6..8]`   `dirty_y: u16` LE
/// `[8..10]`  `dirty_w: u16` LE (`0` = status-only heartbeat)
/// `[10..12]` `dirty_h: u16` LE (`0` = status-only heartbeat)
/// `[12]`     `flags: u8` (`bit 0 = screen_awake`, `bit 1 = keyframe`, `bit 2 = 半尺寸物理 BGRA 预览`)
/// `[13]`     `brightness: u8`
/// `[14..16]` `encode_tenths_ms: u16` LE (`45` => `4.5 ms`)
/// `[16..20]` `payload_len: u32` LE (LZ4；普通帧为逻辑 RGBA，预览帧为 140×468 BGRA)
pub const STREAM_PACKET_MAGIC: &[u8; 4] = b"YDS2";
pub const STREAM_HEADER_BYTES: usize = 20;

const FB0_DEV_PATH: &str = "/dev/fb0";
const FB0_STRIDE_SYSFS: &str = "/sys/class/graphics/fb0/stride";
const BACKLIGHT_POWER_SYSFS: &str = "/sys/class/backlight/backlight/bl_power";
const BACKLIGHT_BRIGHTNESS_SYSFS: &str = "/sys/class/backlight/backlight/brightness";

const TOUCH_BY_PATH: &str = "/dev/input/by-path/sitronix_ts_spi";
const TOUCH_FALLBACK_PATH: &str = "/dev/input/event3";
const HOME_KEY_BY_PATH: &str = "/dev/input/by-path/gpio-keys";
const HOME_KEY_FALLBACK_PATH: &str = "/dev/input/event2";
const POWER_KEY_BY_PATH: &str = "/dev/input/by-path/axp2101-pek";
const POWER_KEY_FALLBACK_PATH: &str = "/dev/input/event1";

const FBIOGET_VSCREENINFO: libc::c_ulong = 0x4600;

const EV_SYN: u16 = 0x00;
const EV_KEY: u16 = 0x01;
const EV_ABS: u16 = 0x03;

const SYN_REPORT: u16 = 0x00;
const KEY_HOME: u16 = 102;
const KEY_POWER: u16 = 116;
const BTN_TOUCH: u16 = 330;

const ABS_MT_SLOT: u16 = 47;
const ABS_MT_TOUCH_MAJOR: u16 = 48;
const ABS_MT_POSITION_X: u16 = 53;
const ABS_MT_POSITION_Y: u16 = 54;
const ABS_MT_TRACKING_ID: u16 = 57;
const ABS_MT_PRESSURE: u16 = 58;

const DEFAULT_TOUCH_MAJOR: i32 = 16;
const DEFAULT_TOUCH_PRESSURE: i32 = 64;
const STALE_TOUCH_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DirtyLogicalRect {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}

#[derive(Deserialize, Debug, Clone, Copy)]
pub struct LogicalPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScreenInputRequest {
    pub action: String,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub to_x: Option<i32>,
    pub to_y: Option<i32>,
    pub points: Option<Vec<LogicalPoint>>,
    pub duration_ms: Option<u64>,
    pub steps: Option<usize>,
    pub key: Option<String>,
    pub mode: Option<String>,
    pub auto_wake: Option<bool>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScreenInputResponse {
    pub ok: bool,
    pub screen_awake: bool,
}

struct VirtualTouchState {
    active: bool,
    tracking_id: i32,
    last_phys: Option<(i32, i32)>,
    updated_at: Option<Instant>,
    cached_dev_path: Option<PathBuf>,
    cached_file: Option<File>,
}

impl VirtualTouchState {
    const fn new() -> Self {
        Self {
            active: false,
            tracking_id: 1,
            last_phys: None,
            updated_at: None,
            cached_dev_path: None,
            cached_file: None,
        }
    }

    fn next_tracking_id(&mut self) -> i32 {
        self.tracking_id = if self.tracking_id >= 2 { 1 } else { 2 };
        self.tracking_id
    }

    fn write_touch_bytes(&mut self, touch_dev: &Path, bytes: &[u8]) -> Result<(), String> {
        let needs_reopen = self
            .cached_dev_path
            .as_deref()
            .map(|p| p != touch_dev)
            .unwrap_or(true)
            || self.cached_file.is_none();

        if needs_reopen {
            let file = OpenOptions::new()
                .write(true)
                .open(touch_dev)
                .map_err(|e| format!("打开触控设备 {} 失败：{e}", touch_dev.display()))?;
            self.cached_dev_path = Some(touch_dev.to_path_buf());
            self.cached_file = Some(file);
        }

        if let Some(f) = self.cached_file.as_mut() {
            if f.write_all(bytes).is_ok() {
                return Ok(());
            }
        }
        // Reopen once if descriptor became stale
        let mut file = OpenOptions::new()
            .write(true)
            .open(touch_dev)
            .map_err(|e| format!("重新打开触控设备 {} 失败：{e}", touch_dev.display()))?;
        file.write_all(bytes)
            .map_err(|e| format!("写入触控事件到 {} 失败：{e}", touch_dev.display()))?;
        self.cached_dev_path = Some(touch_dev.to_path_buf());
        self.cached_file = Some(file);
        Ok(())
    }
}

static TOUCH_STATE: Mutex<VirtualTouchState> = Mutex::new(VirtualTouchState::new());

/// Monotonic generation ID ensuring at most one `/debug/screen/stream` push loop runs at a time.
static STREAM_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Wakes the active `/debug/screen/stream` loop immediately whenever touch/key input arrives.
struct StreamWakeSignal {
    seq: Mutex<u64>,
    cvar: Condvar,
}

static STREAM_WAKE: StreamWakeSignal = StreamWakeSignal {
    seq: Mutex::new(0),
    cvar: Condvar::new(),
};

fn notify_stream_input_activity() {
    let mut seq = STREAM_WAKE
        .seq
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *seq = seq.wrapping_add(1);
    STREAM_WAKE.cvar.notify_all();
}

// 按两次采集的起点计时；慢帧不补睡，也不累计欠下的帧。
fn stream_tick_delay(idle: Duration, spent: Duration) -> Duration {
    let period_ms = if idle < Duration::from_millis(1500) { 16 } else { 75 };
    Duration::from_millis(period_ms).saturating_sub(spent)
}

fn wait_for_next_stream_tick(observed_seq: u64, timeout: Duration) -> u64 {
    let guard = STREAM_WAKE
        .seq
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if timeout.is_zero() || *guard != observed_seq {
        return *guard;
    }
    let (guard_after, _) = STREAM_WAKE
        .cvar
        .wait_timeout(guard, timeout)
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard_after
}

pub fn read_backlight_state_from(bl_power_path: &Path, brightness_path: &Path) -> (bool, Option<u32>) {
    let awake = match fs::read_to_string(bl_power_path) {
        Ok(raw) => raw.trim().parse::<i32>().unwrap_or(0) == 0,
        Err(_) => true,
    };
    let brightness = fs::read_to_string(brightness_path)
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok());
    (awake, brightness)
}

pub fn is_screen_awake() -> bool {
    read_backlight_state_from(
        Path::new(BACKLIGHT_POWER_SYSFS),
        Path::new(BACKLIGHT_BRIGHTNESS_SYSFS),
    )
    .0
}

fn wake_screen_async() {
    thread::spawn(|| {
        let _ = Command::new("/usr/bin/hal-screen")
            .arg("on")
            .output_timeout(QUERY_TIMEOUT);
        notify_stream_input_activity();
    });
}

fn set_screen_power_explicit(turn_on: bool) {
    let arg = if turn_on { "on" } else { "off" };
    let _ = Command::new("/usr/bin/hal-screen")
        .arg(arg)
        .output_timeout(QUERY_TIMEOUT);
    notify_stream_input_activity();
}

fn query_fb0_active_yoffset(file: &File) -> usize {
    let mut vinfo = [0u32; 40];
    let rc = unsafe {
        libc::ioctl(
            file.as_raw_fd(),
            FBIOGET_VSCREENINFO as _,
            vinfo.as_mut_ptr(),
        )
    };
    if rc == 0 {
        let xres = vinfo[0] as usize;
        let yres = vinfo[1] as usize;
        let yres_virtual = vinfo[3] as usize;
        let yoffset = vinfo[5] as usize;
        let bpp = vinfo[6] as usize;
        if xres == PHYS_WIDTH
            && yres == PHYS_HEIGHT
            && bpp == 32
            && yoffset.saturating_add(yres) <= yres_virtual
        {
            return yoffset;
        }
    }
    0
}

fn read_fb0_stride(stride_sysfs: &Path) -> usize {
    let min_stride = PHYS_WIDTH * BYTES_PER_PIXEL;
    fs::read_to_string(stride_sysfs)
        .ok()
        .and_then(|s| s.trim().parse::<usize>().ok())
        .filter(|&v| v >= min_stride && v <= min_stride * 4)
        .unwrap_or(min_stride)
}

fn read_fb0_active_page_into(file: &mut File, stride: usize, dst: &mut [u8]) -> Result<(), String> {
    let yoffset = query_fb0_active_yoffset(file);
    let byte_offset = (yoffset * stride) as u64;
    let ok_at_offset = if yoffset > 0 {
        file.seek(SeekFrom::Start(byte_offset)).is_ok() && file.read_exact(dst).is_ok()
    } else {
        false
    };
    if !ok_at_offset {
        file.seek(SeekFrom::Start(0))
            .map_err(|e| format!("定位帧缓冲起始位置失败：{e}"))?;
        file.read_exact(dst)
            .map_err(|e| format!("读取帧缓冲像素失败：{e}"))?;
    }
    Ok(())
}

/// Finds the tight 2D bounding box `(x, y, w, h)` in logical `936 × 280` coordinates that changed
/// between `prev_phys` and `curr_phys` (`280 × 936` physical `BGRA8888`, `direction = 270`).
/// Returns `None` in `~0.4 ms` when the entire screen is identical.
pub fn diff_phys_buffers_to_logical_rect(
    prev_phys: &[u8],
    curr_phys: &[u8],
    stride: usize,
) -> Option<DirtyLogicalRect> {
    let row_bytes = PHYS_WIDTH * BYTES_PER_PIXEL;
    let mut min_py: usize = PHYS_HEIGHT;
    let mut max_py: usize = 0;
    let mut min_px: usize = PHYS_WIDTH;
    let mut max_px: usize = 0;

    for py in 0..PHYS_HEIGHT {
        let off = py * stride;
        let prev_row = &prev_phys[off..off + row_bytes];
        let curr_row = &curr_phys[off..off + row_bytes];
        if prev_row == curr_row {
            continue;
        }
        if py < min_py {
            min_py = py;
        }
        max_py = py;

        // Scan 4-byte pixels from left and right of this dirty physical row to tighten logical Y bounds
        let mut left_px = 0;
        while left_px < min_px && left_px < PHYS_WIDTH {
            let p_off = left_px * 4;
            if prev_row[p_off..p_off + 4] != curr_row[p_off..p_off + 4] {
                min_px = left_px;
                break;
            }
            left_px += 1;
        }

        let mut right_px = PHYS_WIDTH - 1;
        while right_px > max_px {
            let p_off = right_px * 4;
            if prev_row[p_off..p_off + 4] != curr_row[p_off..p_off + 4] {
                max_px = right_px;
                break;
            }
            if right_px == 0 {
                break;
            }
            right_px -= 1;
        }
    }

    if min_py >= PHYS_HEIGHT {
        return None;
    }
    if min_px > max_px {
        min_px = 0;
        max_px = PHYS_WIDTH - 1;
    }

    // Physical `py` in `[min_py..=max_py]` maps to logical `x = 935 - py` in `[935 - max_py ..= 935 - min_py]`.
    // Physical `px` in `[min_px..=max_px]` maps to logical `y = px` in `[min_px ..= max_px]`.
    let x0 = (PHYS_HEIGHT - 1) - max_py;
    let x1 = (PHYS_HEIGHT - 1) - min_py;
    let y0 = min_px;
    let y1 = max_px;

    Some(DirtyLogicalRect {
        x: x0,
        y: y0,
        w: x1 - x0 + 1,
        h: y1 - y0 + 1,
    })
}

/// 将物理 BGRA 矩形旋正为紧密排列的逻辑 RGBA，忽略帧缓冲中的透明度。
pub fn rotate_phys_bgra_rect_to_rgba_into(
    phys_bgra: &[u8],
    stride: usize,
    rect: DirtyLogicalRect,
    dst_rgba: &mut [u8],
) -> Result<(), String> {
    let min_stride = PHYS_WIDTH * BYTES_PER_PIXEL;
    if stride < min_stride {
        return Err(format!("无效的 fb0 stride：{stride}（至少需要 {min_stride}）"));
    }
    if rect.w == 0 || rect.h == 0
        || rect.x.saturating_add(rect.w) > LOGICAL_WIDTH
        || rect.y.saturating_add(rect.h) > LOGICAL_HEIGHT
    {
        return Err(String::from("无效的屏幕更新区域"));
    }
    let required_src = (PHYS_HEIGHT - 1) * stride + min_stride;
    if phys_bgra.len() < required_src {
        return Err(format!(
            "fb0 帧缓冲长度不足：实际 {} 字节，期望至少 {} 字节",
            phys_bgra.len(),
            required_src
        ));
    }
    let out_bytes = rect.w * rect.h * BYTES_PER_PIXEL;
    if dst_rgba.len() < out_bytes {
        return Err(format!(
            "目标 RGBA 缓冲区不足：实际 {} 字节，需要 {} 字节",
            dst_rgba.len(),
            out_bytes
        ));
    }

    // 物理行反序对应逻辑列。按 stride 取样，逆向连续写入目标行，末行可没有填充。
    let first_row = PHYS_HEIGHT - rect.x - rect.w;
    let src = &phys_bgra[first_row * stride..];
    let row_bytes = rect.w * BYTES_PER_PIXEL;
    for (dy, row) in dst_rgba[..out_bytes].chunks_exact_mut(row_bytes).enumerate() {
        let offset = (rect.y + dy) * BYTES_PER_PIXEL;
        let column = src[offset..].chunks(stride).take(rect.w);
        for (pixel, line) in row.chunks_exact_mut(4).rev().zip(column) {
            pixel.copy_from_slice(&[line[2], line[1], line[0], 255]);
        }
    }

    Ok(())
}

pub fn encode_yds2_packet_into(
    rect: Option<DirtyLogicalRect>,
    screen_awake: bool,
    brightness: Option<u32>,
    is_keyframe: bool,
    capture_started: Option<Instant>,
    rgba_patch: &[u8],
    packet_buf: &mut Vec<u8>,
) -> Result<usize, String> {
    let (dx, dy, dw, dh) = match rect {
        Some(r) => (r.x as u16, r.y as u16, r.w as u16, r.h as u16),
        None => (0u16, 0u16, 0u16, 0u16),
    };
    let max_comp = if rgba_patch.is_empty() {
        0
    } else {
        get_maximum_output_size(rgba_patch.len())
    };
    if packet_buf.len() < STREAM_HEADER_BYTES + max_comp {
        packet_buf.resize(STREAM_HEADER_BYTES + max_comp, 0);
    }

    let comp_len = if rgba_patch.is_empty() {
        0
    } else {
        compress_into(rgba_patch, &mut packet_buf[STREAM_HEADER_BYTES..])
            .map_err(|e| format!("LZ4 压缩屏幕帧失败：{e}"))?
    };

    let mut flags: u8 = 0;
    if screen_awake {
        flags |= 0x01;
    }
    if is_keyframe {
        flags |= 0x02;
    }
    let bright_u8 = brightness.unwrap_or(0).min(255) as u8;

    packet_buf[0..4].copy_from_slice(STREAM_PACKET_MAGIC);
    packet_buf[4..6].copy_from_slice(&dx.to_le_bytes());
    packet_buf[6..8].copy_from_slice(&dy.to_le_bytes());
    packet_buf[8..10].copy_from_slice(&dw.to_le_bytes());
    packet_buf[10..12].copy_from_slice(&dh.to_le_bytes());
    packet_buf[12] = flags;
    packet_buf[13] = bright_u8;
    // 在压缩完成后取样，统计采集至编码完成的耗时，不含套接字写入。
    let encode_tenths_ms = capture_started.map_or(0, |start| {
        ((start.elapsed().as_micros() + 50) / 100).min(u16::MAX as u128) as u16
    });
    packet_buf[14..16].copy_from_slice(&encode_tenths_ms.to_le_bytes());
    packet_buf[16..20].copy_from_slice(&(comp_len as u32).to_le_bytes());

    Ok(STREAM_HEADER_BYTES + comp_len)
}

const FULL_SCREEN: DirtyLogicalRect = DirtyLogicalRect {
    x: 0, y: 0, w: LOGICAL_WIDTH, h: LOGICAL_HEIGHT,
};

// 稀疏判断大范围运动。漏判时仍走精确差分，不会漏掉细线或单像素更新。
fn large_motion(prev: &[u8], curr: &[u8], stride: usize) -> bool {
    let mut changed = 0;
    for py in (0..PHYS_HEIGHT).step_by(16) {
        for px in (0..PHYS_WIDTH).step_by(16) {
            let off = py * stride + px * BYTES_PER_PIXEL;
            if prev[off..off + 4] != curr[off..off + 4] {
                changed += 1;
                if changed >= 100 {
                    return true;
                }
            }
        }
    }
    false
}

// 只取每个 2×2 块的左上像素，按物理行顺序传输，旋转及通道转换交给桌面端。
fn sample_preview(src: &[u8], stride: usize, dst: &mut [u8]) {
    for (row, out) in src.chunks_exact(stride * 2).zip(dst.chunks_exact_mut(PHYS_WIDTH * 2)) {
        for (pair, pixel) in row[..PHYS_WIDTH * 4].chunks_exact(8).zip(out.chunks_exact_mut(4)) {
            pixel.copy_from_slice(&pair[..4]);
        }
    }
}

fn select_patch(prev: &[u8], curr: &[u8], stride: usize, preview_age: Option<Duration>, adaptive: bool)
    -> Option<(DirtyLogicalRect, bool)>
{
    if adaptive && large_motion(prev, curr, stride) {
        return Some((FULL_SCREEN, true));
    }
    let dirty = diff_phys_buffers_to_logical_rect(prev, curr, stride);
    // 预览覆盖整张画布，必须先补完整清晰帧，不能直接在预览上贴局部差分。
    match preview_age {
        Some(age) if dirty.is_some() || age >= Duration::from_millis(80) => Some((FULL_SCREEN, false)),
        Some(_) => None,
        None => dirty.map(|rect| (rect, false)),
    }
}

/// Runs a persistent, zero-allocation push stream over `writer` (`GET /debug/screen/stream`).
/// Superseded automatically whenever a newer stream client increments `STREAM_GENERATION`,
/// and exits cleanly on socket write failure (`EPIPE` / client disconnect).
pub fn serve_live_screen_stream(mut writer: Box<dyn Write + Send + 'static>, adaptive: bool) {
    let my_gen = STREAM_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    // Wake any previous stream thread sleeping on STREAM_WAKE so it sees the generation bump immediately.
    notify_stream_input_activity();

    let stride = read_fb0_stride(Path::new(FB0_STRIDE_SYSFS));
    let page_bytes = PHYS_HEIGHT * stride;
    let mut fb_file = match File::open(FB0_DEV_PATH) {
        Ok(f) => f,
        Err(err) => {
            let body = format!("{{\"error\":\"打开 /dev/fb0 失败：{err}\"}}");
            let hdr = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = writer.write_all(hdr.as_bytes());
            let _ = writer.flush();
            return;
        }
    };

    let http_header = b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nX-Stream-Format: yds2-lz4-rgba8888\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
    if writer.write_all(http_header).is_err() || writer.flush().is_err() {
        return;
    }

    let mut curr_phys = vec![0u8; page_bytes];
    let mut prev_phys = vec![0u8; page_bytes];
    let mut rgba_patch = vec![0u8; LOGICAL_RGBA_BYTES];
    let mut packet_buf =
        vec![0u8; STREAM_HEADER_BYTES + get_maximum_output_size(LOGICAL_RGBA_BYTES)];

    let mut has_baseline = false;
    let mut preview_at: Option<Instant> = None;
    let mut last_screen_awake = true;
    let mut last_active_at = Instant::now();
    let mut last_heartbeat_at = Instant::now();
    let mut wake_seq = *STREAM_WAKE
        .seq
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    while STREAM_GENERATION.load(Ordering::Relaxed) == my_gen {
        let t0 = Instant::now();
        let (screen_awake, brightness) = read_backlight_state_from(
            Path::new(BACKLIGHT_POWER_SYSFS),
            Path::new(BACKLIGHT_BRIGHTNESS_SYSFS),
        );

        if read_fb0_active_page_into(&mut fb_file, stride, &mut curr_phys).is_err() {
            break;
        }

        let patch = if has_baseline {
            select_patch(&prev_phys, &curr_phys, stride, preview_at.map(|t| t.elapsed()), adaptive)
        } else {
            Some((FULL_SCREEN, false))
        };

        if let Some((rect, preview)) = patch {
            let patch_bytes = if preview {
                sample_preview(&curr_phys, stride, &mut rgba_patch[..LOGICAL_RGBA_BYTES / 4]);
                LOGICAL_RGBA_BYTES / 4
            } else {
                let size = rect.w * rect.h * BYTES_PER_PIXEL;
                if rotate_phys_bgra_rect_to_rgba_into(&curr_phys, stride, rect, &mut rgba_patch[..size]).is_err() {
                    break;
                }
                size
            };
            let Ok(pkt_len) = encode_yds2_packet_into(
                Some(rect),
                screen_awake,
                brightness,
                rect == FULL_SCREEN,
                Some(t0),
                &rgba_patch[..patch_bytes],
                &mut packet_buf,
            ) else {
                break;
            };

            if preview {
                packet_buf[12] |= 0x04;
            }
            if writer.write_all(&packet_buf[..pkt_len]).is_err() || writer.flush().is_err() {
                break;
            }

            std::mem::swap(&mut curr_phys, &mut prev_phys);
            preview_at = preview.then(Instant::now);
            has_baseline = true;
            last_screen_awake = screen_awake;
            last_active_at = Instant::now();
            last_heartbeat_at = Instant::now();
        } else if screen_awake != last_screen_awake
            || last_heartbeat_at.elapsed() >= Duration::from_millis(900)
        {
            let Ok(pkt_len) = encode_yds2_packet_into(
                None,
                screen_awake,
                brightness,
                false,
                None,
                &[],
                &mut packet_buf,
            ) else {
                break;
            };
            if writer.write_all(&packet_buf[..pkt_len]).is_err() || writer.flush().is_err() {
                break;
            }
            last_screen_awake = screen_awake;
            last_heartbeat_at = Instant::now();
        }

        if STREAM_GENERATION.load(Ordering::Relaxed) != my_gen {
            break;
        }

        let prev_seq = wake_seq;
        let wait_dur = stream_tick_delay(last_active_at.elapsed(), t0.elapsed());
        wake_seq = wait_for_next_stream_tick(prev_seq, wait_dur);
        if wake_seq != prev_seq {
            last_active_at = Instant::now();
        }
    }
}

pub fn logical_to_touch_phys(x: i32, y: i32) -> (i32, i32) {
    let lx = x.clamp(0, (LOGICAL_WIDTH as i32) - 1);
    let ly = y.clamp(0, (LOGICAL_HEIGHT as i32) - 1);
    let px = ly;
    let py = ((PHYS_HEIGHT as i32) - 1) - lx;
    (px, py)
}

/// Encodes `(type, code, value)` triples into the 32-bit ARM Linux kernel `struct input_event`
/// binary layout (`16` bytes per event).
pub fn encode_arm32_input_events(events: &[(u16, u16, i32)]) -> Vec<u8> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO);
    let sec = now.as_secs() as u32;
    let usec = now.subsec_micros();

    let mut buf = Vec::with_capacity(events.len() * 16);
    for &(ty, code, val) in events {
        buf.extend_from_slice(&sec.to_le_bytes());
        buf.extend_from_slice(&usec.to_le_bytes());
        buf.extend_from_slice(&ty.to_le_bytes());
        buf.extend_from_slice(&code.to_le_bytes());
        buf.extend_from_slice(&val.to_le_bytes());
    }
    buf
}

fn resolve_input_device<'a>(primary: &'a str, fallback: &'a str) -> &'a Path {
    let p = Path::new(primary);
    if p.exists() {
        p
    } else {
        Path::new(fallback)
    }
}

fn write_events_oneshot(dev_path: &Path, events: &[(u16, u16, i32)]) -> Result<(), String> {
    let bytes = encode_arm32_input_events(events);
    let mut file = OpenOptions::new()
        .write(true)
        .open(dev_path)
        .map_err(|e| format!("打开输入设备 {} 失败：{e}", dev_path.display()))?;
    file.write_all(&bytes)
        .map_err(|e| format!("写入输入事件到 {} 失败：{e}", dev_path.display()))
}

fn build_touch_down_events(
    px: i32,
    py: i32,
    tracking_id: i32,
    last_phys: Option<(i32, i32)>,
) -> Vec<(u16, u16, i32)> {
    let mut ev = Vec::with_capacity(10);
    ev.push((EV_ABS, ABS_MT_SLOT, 0));
    ev.push((EV_ABS, ABS_MT_TRACKING_ID, tracking_id));
    if let Some((prev_x, prev_y)) = last_phys {
        if prev_x == px {
            let alt_x = if px > 0 { px - 1 } else { px + 1 };
            ev.push((EV_ABS, ABS_MT_POSITION_X, alt_x));
        }
        if prev_y == py {
            let alt_y = if py > 0 { py - 1 } else { py + 1 };
            ev.push((EV_ABS, ABS_MT_POSITION_Y, alt_y));
        }
    }
    ev.push((EV_ABS, ABS_MT_POSITION_X, px));
    ev.push((EV_ABS, ABS_MT_POSITION_Y, py));
    ev.push((EV_ABS, ABS_MT_TOUCH_MAJOR, DEFAULT_TOUCH_MAJOR));
    ev.push((EV_ABS, ABS_MT_PRESSURE, DEFAULT_TOUCH_PRESSURE));
    ev.push((EV_KEY, BTN_TOUCH, 1));
    ev.push((EV_SYN, SYN_REPORT, 0));
    ev
}

fn build_touch_move_events(px: i32, py: i32) -> [(u16, u16, i32); 5] {
    [
        (EV_ABS, ABS_MT_SLOT, 0),
        (EV_ABS, ABS_MT_POSITION_X, px),
        (EV_ABS, ABS_MT_POSITION_Y, py),
        (EV_ABS, ABS_MT_PRESSURE, DEFAULT_TOUCH_PRESSURE),
        (EV_SYN, SYN_REPORT, 0),
    ]
}

fn build_touch_up_events() -> [(u16, u16, i32); 6] {
    [
        (EV_ABS, ABS_MT_SLOT, 0),
        (EV_ABS, ABS_MT_TOUCH_MAJOR, 0),
        (EV_ABS, ABS_MT_PRESSURE, 0),
        (EV_ABS, ABS_MT_TRACKING_ID, -1),
        (EV_KEY, BTN_TOUCH, 0),
        (EV_SYN, SYN_REPORT, 0),
    ]
}

fn emit_touch_down_on(touch_dev: &Path, x: i32, y: i32) -> Result<(), String> {
    let (px, py) = logical_to_touch_phys(x, y);
    let mut state = TOUCH_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.active {
        let up_bytes = encode_arm32_input_events(&build_touch_up_events());
        let _ = state.write_touch_bytes(touch_dev, &up_bytes);
        state.active = false;
    }
    let tracking_id = state.next_tracking_id();
    let down_bytes = encode_arm32_input_events(&build_touch_down_events(
        px,
        py,
        tracking_id,
        state.last_phys,
    ));
    state.write_touch_bytes(touch_dev, &down_bytes)?;
    state.active = true;
    state.last_phys = Some((px, py));
    state.updated_at = Some(Instant::now());
    drop(state);
    notify_stream_input_activity();
    Ok(())
}

// 合并后的移动批次保留首尾，均匀抽样；最多三次 2 ms 间隔，避免拖慢后续抬笔。
fn move_indices(len: usize) -> impl Iterator<Item = usize> {
    let count = len.min(4);
    (0..count).map(move |i| i * (len - 1) / (count - 1).max(1))
}

fn emit_touch_move_points_on(touch_dev: &Path, points: &[LogicalPoint]) -> Result<(), String> {
    if points.is_empty() {
        return Ok(());
    }
    let mut state = TOUCH_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !state.active {
        return Ok(());
    }
    for idx in move_indices(points.len()) {
        let pt = &points[idx];
        let (px, py) = logical_to_touch_phys(pt.x, pt.y);
        let move_bytes = encode_arm32_input_events(&build_touch_move_events(px, py));
        state.write_touch_bytes(touch_dev, &move_bytes)?;
        state.last_phys = Some((px, py));
        if points.len() > 2 && idx + 1 < points.len() {
            thread::sleep(Duration::from_millis(2));
        }
    }
    state.updated_at = Some(Instant::now());
    drop(state);
    notify_stream_input_activity();
    Ok(())
}

fn emit_touch_up_on(touch_dev: &Path) -> Result<(), String> {
    let mut state = TOUCH_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !state.active {
        return Ok(());
    }
    let up_bytes = encode_arm32_input_events(&build_touch_up_events());
    let res = state.write_touch_bytes(touch_dev, &up_bytes);
    state.active = false;
    state.updated_at = None;
    drop(state);
    notify_stream_input_activity();
    res
}

pub fn reap_stale_virtual_touch() {
    let should_release = {
        let state = TOUCH_STATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.active
            && state
                .updated_at
                .map(|t| t.elapsed() > STALE_TOUCH_TIMEOUT)
                .unwrap_or(true)
    };
    if should_release {
        let touch_dev = resolve_input_device(TOUCH_BY_PATH, TOUCH_FALLBACK_PATH);
        if emit_touch_up_on(touch_dev).is_ok() {
            logging::warn("screen", "检测到虚拟触控超时未抬起，已自动注入抬笔事件");
        }
    }
}

fn emit_key_click_on(key_dev: &Path, key_code: u16) -> Result<(), String> {
    let down = [(EV_KEY, key_code, 1), (EV_SYN, SYN_REPORT, 0)];
    let up = [(EV_KEY, key_code, 0), (EV_SYN, SYN_REPORT, 0)];
    write_events_oneshot(key_dev, &down)?;
    notify_stream_input_activity();
    thread::sleep(Duration::from_millis(25));
    let res = write_events_oneshot(key_dev, &up);
    notify_stream_input_activity();
    res
}

pub fn handle_screen_input_with_devices(
    req: ScreenInputRequest,
    touch_dev: &Path,
    home_key_dev: &Path,
    power_key_dev: &Path,
    allow_hal_screen: bool,
) -> Result<ScreenInputResponse, String> {
    let auto_wake = req.auto_wake.unwrap_or(true);

    match req.action.as_str() {
        "touch_down" => {
            let x = req.x.ok_or_else(|| String::from("touch_down 缺少 x 坐标"))?;
            let y = req.y.ok_or_else(|| String::from("touch_down 缺少 y 坐标"))?;
            if allow_hal_screen && auto_wake && !is_screen_awake() {
                wake_screen_async();
            }
            emit_touch_down_on(touch_dev, x, y)?;
        }
        "touch_move" => {
            if let Some(points) = req.points.as_deref() {
                emit_touch_move_points_on(touch_dev, points)?;
            } else {
                let x = req.x.ok_or_else(|| String::from("touch_move 缺少 x 或 points"))?;
                let y = req.y.ok_or_else(|| String::from("touch_move 缺少 y 或 points"))?;
                emit_touch_move_points_on(touch_dev, &[LogicalPoint { x, y }])?;
            }
        }
        "touch_up" => {
            emit_touch_up_on(touch_dev)?;
        }
        "tap" => {
            let x = req.x.ok_or_else(|| String::from("tap 缺少 x 坐标"))?;
            let y = req.y.ok_or_else(|| String::from("tap 缺少 y 坐标"))?;
            if allow_hal_screen && auto_wake && !is_screen_awake() {
                wake_screen_async();
            }
            let hold_ms = req.duration_ms.unwrap_or(30).clamp(12, 2_000);
            emit_touch_down_on(touch_dev, x, y)?;
            thread::sleep(Duration::from_millis(hold_ms));
            emit_touch_up_on(touch_dev)?;
        }
        "swipe" => {
            let x0 = req.x.ok_or_else(|| String::from("swipe 缺少起始 x 坐标"))?;
            let y0 = req.y.ok_or_else(|| String::from("swipe 缺少起始 y 坐标"))?;
            let x1 = req.to_x.ok_or_else(|| String::from("swipe 缺少终点 toX 坐标"))?;
            let y1 = req.to_y.ok_or_else(|| String::from("swipe 缺少终点 toY 坐标"))?;
            if allow_hal_screen && auto_wake && !is_screen_awake() {
                wake_screen_async();
            }
            let steps = req.steps.unwrap_or(8).clamp(3, 24);
            let duration_ms = req.duration_ms.unwrap_or(110).clamp(24, 1_200);
            let step_sleep = Duration::from_millis((duration_ms / (steps as u64)).max(3));

            emit_touch_down_on(touch_dev, x0, y0)?;
            for i in 1..=steps {
                thread::sleep(step_sleep);
                let t_num = i as i64;
                let t_den = steps as i64;
                let xi = (x0 as i64 + ((x1 - x0) as i64 * t_num) / t_den) as i32;
                let yi = (y0 as i64 + ((y1 - y0) as i64 * t_num) / t_den) as i32;
                if let Err(err) =
                    emit_touch_move_points_on(touch_dev, &[LogicalPoint { x: xi, y: yi }])
                {
                    let _ = emit_touch_up_on(touch_dev);
                    return Err(err);
                }
            }
            thread::sleep(Duration::from_millis(8));
            emit_touch_up_on(touch_dev)?;
        }
        "key" => {
            let key_name = req
                .key
                .as_deref()
                .ok_or_else(|| String::from("key 动作缺少 key 参数"))?;
            match key_name {
                "home" => {
                    if allow_hal_screen && auto_wake && !is_screen_awake() {
                        wake_screen_async();
                    }
                    emit_key_click_on(home_key_dev, KEY_HOME)?;
                }
                "power" => {
                    let _ = emit_touch_up_on(touch_dev);
                    emit_key_click_on(power_key_dev, KEY_POWER)?;
                }
                other => {
                    return Err(format!("不支持的实体按键：{other}（可选 home / power）"));
                }
            }
        }
        "screen_power" => {
            let mode = req.mode.as_deref().unwrap_or("toggle");
            let currently_awake = is_screen_awake();
            let target_on = match mode {
                "on" => true,
                "off" => false,
                "toggle" => !currently_awake,
                other => {
                    return Err(format!(
                        "不支持的屏幕电源模式：{other}（可选 on / off / toggle）"
                    ));
                }
            };
            if !target_on {
                let _ = emit_touch_up_on(touch_dev);
            }
            if allow_hal_screen {
                set_screen_power_explicit(target_on);
            }
        }
        other => {
            return Err(format!(
                "不支持的屏幕控制动作：{other}（可选 touch_down / touch_move / touch_up / tap / swipe / key / screen_power）"
            ));
        }
    }

    Ok(ScreenInputResponse {
        ok: true,
        screen_awake: is_screen_awake(),
    })
}

pub fn handle_screen_input(req: ScreenInputRequest) -> Result<ScreenInputResponse, String> {
    let touch_dev = resolve_input_device(TOUCH_BY_PATH, TOUCH_FALLBACK_PATH);
    let home_key_dev = resolve_input_device(HOME_KEY_BY_PATH, HOME_KEY_FALLBACK_PATH);
    let power_key_dev = resolve_input_device(POWER_KEY_BY_PATH, POWER_KEY_FALLBACK_PATH);
    handle_screen_input_with_devices(req, touch_dev, home_key_dev, power_key_dev, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lz4_flex::block::decompress;

    #[test]
    fn adaptive_preview_respects_stride_and_restores_full_baseline() {
        let stride = PHYS_WIDTH * 4 + 8;
        let prev = vec![0; stride * PHYS_HEIGHT];
        let mut curr = vec![1; prev.len()];
        curr[2 * stride + 8..2 * stride + 12].copy_from_slice(&[2, 3, 4, 5]);
        let mut small = vec![0; LOGICAL_RGBA_BYTES / 4];
        sample_preview(&curr, stride, &mut small);
        assert_eq!(&small[PHYS_WIDTH * 2 + 4..PHYS_WIDTH * 2 + 8], &[2, 3, 4, 5]);
        assert_eq!(select_patch(&prev, &curr, stride, None, true), Some((FULL_SCREEN, true)));
        assert_eq!(select_patch(&prev, &curr, stride, None, false), Some((FULL_SCREEN, false)));
        let age = Some(Duration::from_millis(80));
        assert_eq!(select_patch(&curr, &curr, stride, Some(Duration::ZERO), true), None);
        assert_eq!(select_patch(&curr, &curr, stride, age, true), Some((FULL_SCREEN, false)));
        curr.fill(0);
        curr[9] = 1;
        assert_eq!(select_patch(&prev, &curr, stride, age, true), Some((FULL_SCREEN, false)));
        assert_eq!(select_patch(&prev, &curr, stride, None, true).unwrap().0.w, 1);
    }

    #[test]
    fn stream_period_includes_processing_and_socket_writes() {
        let ms = Duration::from_millis;
        assert_eq!(stream_tick_delay(ms(0), ms(10)), ms(6));
        assert_eq!(stream_tick_delay(ms(1499), ms(22)), ms(0));
        assert_eq!(stream_tick_delay(ms(1500), ms(10)), ms(65));
    }

    #[test]
    fn move_batches_preserve_order_and_endpoints_with_bounded_delay() {
        for len in 0..=100 {
            let indices: Vec<_> = move_indices(len).collect();
            assert_eq!(indices.len(), len.min(4));
            assert!(indices.windows(2).all(|pair| pair[0] < pair[1]));
            if len > 0 {
                assert_eq!(indices.first(), Some(&0));
                assert_eq!(indices.last(), Some(&(len - 1)));
            }
        }
    }

    #[test]
    fn maps_logical_936x280_coordinates_to_physical_280x936_touch_axes() {
        assert_eq!(logical_to_touch_phys(0, 0), (0, 935));
        assert_eq!(logical_to_touch_phys(935, 0), (0, 0));
        assert_eq!(logical_to_touch_phys(0, 279), (279, 935));
        assert_eq!(logical_to_touch_phys(935, 279), (279, 0));
        assert_eq!(logical_to_touch_phys(-20, 500), (279, 935));
        assert_eq!(logical_to_touch_phys(2000, -5), (0, 0));
    }

    #[test]
    fn rotates_padded_rows_without_reading_past_last_pixel() {
        let stride = PHYS_WIDTH * 4 + 12;
        let mut src = vec![0x55; stride * PHYS_HEIGHT - 12];
        for y in 0..PHYS_HEIGHT {
            for x in 0..PHYS_WIDTH {
                let off = y * stride + x * 4;
                src[off..off + 4].copy_from_slice(&[x as u8, y as u8, (y >> 8) as u8, 0]);
            }
        }
        for rect in [FULL_SCREEN, DirtyLogicalRect { x: 0, y: 279, w: 3, h: 1 }] {
            let mut dst = vec![0; rect.w * rect.h * 4];
            rotate_phys_bgra_rect_to_rgba_into(&src, stride, rect, &mut dst).unwrap();
            for (i, pixel) in dst.chunks_exact(4).enumerate() {
                let py = PHYS_HEIGHT - 1 - (rect.x + i % rect.w);
                let px = rect.y + i / rect.w;
                assert_eq!(pixel, &[(py >> 8) as u8, py as u8, px as u8, 255]);
            }
        }
    }

    #[test]
    fn computes_tight_2d_dirty_logical_rect_and_subrect_rotation() {
        let stride = PHYS_WIDTH * BYTES_PER_PIXEL;
        let prev = vec![0u8; PHYS_HEIGHT * stride];
        let mut curr = prev.clone();

        // Identical buffers -> None
        assert_eq!(diff_phys_buffers_to_logical_rect(&prev, &curr, stride), None);

        // Modify two pixels at logical (100, 40) and (130, 75):
        // (100, 40) -> phys (40, 835); (130, 75) -> phys (75, 805)
        for &(lx, ly, bgr) in &[
            (100usize, 40usize, [0x33u8, 0x22, 0x11, 0x00]),
            (130usize, 75usize, [0x99u8, 0x88, 0x77, 0x00]),
        ] {
            let px = ly;
            let py = 935 - lx;
            let off = (py * PHYS_WIDTH + px) * 4;
            curr[off..off + 4].copy_from_slice(&bgr);
        }

        let rect = diff_phys_buffers_to_logical_rect(&prev, &curr, stride).unwrap();
        assert_eq!(
            rect,
            DirtyLogicalRect {
                x: 100,
                y: 40,
                w: 31,
                h: 36,
            }
        );

        let mut patch = vec![0u8; rect.w * rect.h * 4];
        rotate_phys_bgra_rect_to_rgba_into(&curr, stride, rect, &mut patch).unwrap();
        // Top-left of patch corresponds to logical (100, 40) -> RGBA [0x11, 0x22, 0x33, 0xff]
        assert_eq!(&patch[0..4], &[0x11, 0x22, 0x33, 0xff]);
        // Bottom-right of patch corresponds to logical (130, 75) -> RGBA [0x77, 0x88, 0x99, 0xff]
        let last_off = ((35 * rect.w) + 30) * 4;
        assert_eq!(&patch[last_off..last_off + 4], &[0x77, 0x88, 0x99, 0xff]);

        // Frame into YDS2 binary packet and verify header + LZ4 round-trip
        let mut pkt = Vec::new();
        let pkt_len =
            encode_yds2_packet_into(Some(rect), true, Some(120), false, Some(Instant::now() - Duration::from_millis(3)), &patch, &mut pkt)
                .unwrap();
        assert_eq!(&pkt[0..4], b"YDS2");
        assert_eq!(u16::from_le_bytes([pkt[4], pkt[5]]), 100);
        assert_eq!(u16::from_le_bytes([pkt[6], pkt[7]]), 40);
        assert_eq!(u16::from_le_bytes([pkt[8], pkt[9]]), 31);
        assert_eq!(u16::from_le_bytes([pkt[10], pkt[11]]), 36);
        assert_eq!(pkt[12], 0x01);
        assert_eq!(pkt[13], 120);
        assert!(u16::from_le_bytes([pkt[14], pkt[15]]) >= 30);
        let payload_len = u32::from_le_bytes([pkt[16], pkt[17], pkt[18], pkt[19]]) as usize;
        assert_eq!(STREAM_HEADER_BYTES + payload_len, pkt_len);
        let decoded = decompress(&pkt[STREAM_HEADER_BYTES..pkt_len], patch.len()).unwrap();
        assert_eq!(decoded, patch);
    }

    #[test]
    fn encodes_16_byte_arm32_evdev_packets_for_touch_and_keys() {
        let temp = std::env::temp_dir().join(format!(
            "ydopen-screen-input-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&temp).unwrap();

        let touch_file = temp.join("touch.bin");
        let home_file = temp.join("home.bin");
        let power_file = temp.join("power.bin");
        for f in [&touch_file, &home_file, &power_file] {
            File::create(f).unwrap();
        }

        handle_screen_input_with_devices(
            ScreenInputRequest {
                action: String::from("touch_down"),
                x: Some(100),
                y: Some(50),
                to_x: None,
                to_y: None,
                points: None,
                duration_ms: None,
                steps: None,
                key: None,
                mode: None,
                auto_wake: Some(false),
            },
            &touch_file,
            &home_file,
            &power_file,
            false,
        )
        .unwrap();

        handle_screen_input_with_devices(
            ScreenInputRequest {
                action: String::from("touch_up"),
                x: None,
                y: None,
                to_x: None,
                to_y: None,
                points: None,
                duration_ms: None,
                steps: None,
                key: None,
                mode: None,
                auto_wake: Some(false),
            },
            &touch_file,
            &home_file,
            &power_file,
            false,
        )
        .unwrap();

        let raw_all = fs::read(&touch_file).unwrap();
        assert_eq!(raw_all.len() % 16, 0);
        let events: Vec<(u16, u16, i32)> = raw_all
            .chunks_exact(16)
            .map(|c| {
                (
                    u16::from_le_bytes([c[8], c[9]]),
                    u16::from_le_bytes([c[10], c[11]]),
                    i32::from_le_bytes([c[12], c[13], c[14], c[15]]),
                )
            })
            .collect();
        assert!(events.contains(&(EV_ABS, ABS_MT_POSITION_X, 50)));
        assert!(events.contains(&(EV_ABS, ABS_MT_POSITION_Y, 835)));
        assert!(events.contains(&(EV_KEY, BTN_TOUCH, 1)));
        assert!(events.contains(&(EV_ABS, ABS_MT_TRACKING_ID, -1)));
        assert!(events.contains(&(EV_KEY, BTN_TOUCH, 0)));
        assert_eq!(events.last(), Some(&(EV_SYN, SYN_REPORT, 0)));

        let _ = fs::remove_dir_all(&temp);
    }
}
