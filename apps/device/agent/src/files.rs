use crate::paths::{USERDISK_AGENT_BIN, USERDISK_ROOT, YDOPEN_BIN_DIR, YDOPEN_DIR};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_USERDISK_ROOT: &str = USERDISK_ROOT;
const WRITABLE_MOUNT_ROOTS: &[&str] = &[USERDISK_ROOT, "/userdata", "/tmp", "/run"];
const PROTECTED_EXACT_PATHS: &[&str] = &[
    "/",
    USERDISK_ROOT,
    "/userdata",
    "/tmp",
    "/run",
    YDOPEN_DIR,
    YDOPEN_BIN_DIR,
    USERDISK_AGENT_BIN,
];

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntryInfo {
    pub name: String,
    pub path: String,
    pub kind: &'static str, // "dir" | "file" | "symlink" | "other"
    pub size_bytes: u64,
    pub modified_at_ms: Option<u64>,
    pub mode_octal: String,
    pub symlink_target: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryListResponse {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub writable: bool,
    pub full_fs: bool,
    pub entries: Vec<FileEntryInfo>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PathMutationRequest {
    pub path: String,
    #[serde(default)]
    pub full_fs: bool,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RenamePathRequest {
    pub from_path: String,
    pub to_path: String,
    #[serde(default)]
    pub full_fs: bool,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChmodPathRequest {
    pub path: String,
    pub mode: String,
    #[serde(default)]
    pub full_fs: bool,
    #[serde(default)]
    pub recursive: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileMutationResponse {
    pub ok: bool,
    pub path: String,
    pub bytes_written: Option<u64>,
}

pub enum DownloadPayload {
    Stream(File),
    Bytes(Vec<u8>),
}

/// Lexically normalizes an absolute POSIX path without resolving symlinks yet.
/// Rejects relative paths, NUL bytes, and `..` traversal above `/`.
pub fn normalize_abs_posix_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(PathBuf::from(DEFAULT_USERDISK_ROOT));
    }
    if trimmed.contains('\0') {
        return Err(String::from("路径包含非法空字节"));
    }
    if !trimmed.starts_with('/') {
        return Err(format!("路径必须以 / 开头：{trimmed}"));
    }

    let mut out = PathBuf::from("/");
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::RootDir | Component::CurDir => {}
            Component::Normal(seg) => out.push(seg),
            Component::ParentDir => {
                if !out.pop() {
                    return Err(format!("路径越界（超出根目录）：{trimmed}"));
                }
            }
            Component::Prefix(_) => return Err(format!("不支持的路径前缀：{trimmed}")),
        }
    }
    Ok(out)
}

fn nearest_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut cur = Some(path);
    while let Some(p) = cur {
        if p.exists() {
            return Some(p.to_path_buf());
        }
        cur = p.parent();
    }
    None
}

fn path_is_within_any(target: &Path, roots: &[&Path]) -> bool {
    roots.iter().any(|r| target == *r || target.starts_with(r))
}

pub fn resolve_path_with_roots(
    raw: &str,
    default_root: &Path,
    writable_roots: &[&Path],
    full_fs: bool,
    for_write: bool,
    for_destructive_delete_or_move: bool,
) -> Result<PathBuf, String> {
    let norm = if raw.trim().is_empty() {
        default_root.to_path_buf()
    } else {
        normalize_abs_posix_path(raw)?
    };

    // Never allow touching /dev device nodes in file manager
    if norm == Path::new("/dev") || norm.starts_with("/dev/") {
        return Err(String::from("安全限制：禁止通过文件管理器访问 /dev 设备节点"));
    }
    if for_write && (norm == Path::new("/proc") || norm.starts_with("/proc/") || norm == Path::new("/sys") || norm.starts_with("/sys/")) {
        return Err(String::from("安全限制：禁止修改 /proc 或 /sys 内核虚拟目录"));
    }

    if !full_fs {
        if !(norm == default_root || norm.starts_with(default_root)) {
            return Err(format!(
                "当前处于安全目录模式，仅允许访问 {}（如需浏览全盘请开启高级模式）",
                default_root.display()
            ));
        }
        // Verify canonical ancestor does not escape default_root via symlink
        if let (Ok(canon_root), Some(ancestor)) =
            (fs::canonicalize(default_root), nearest_existing_ancestor(&norm))
        {
            if let Ok(canon_anc) = fs::canonicalize(ancestor) {
                if !(canon_anc == canon_root || canon_anc.starts_with(&canon_root)) {
                    return Err(String::from("安全拦截：符号链接指向受限目录外部"));
                }
            }
        }
    }

    if for_write && !path_is_within_any(&norm, writable_roots) {
        return Err(format!(
            "只读保护：目标路径 {} 不在可写数据分区内",
            norm.display()
        ));
    }

    if for_destructive_delete_or_move {
        let norm_str = norm.to_string_lossy();
        if PROTECTED_EXACT_PATHS.contains(&norm_str.as_ref())
            || norm == default_root
            || writable_roots.contains(&norm.as_path())
        {
            return Err(format!("安全保护：禁止删除或移动关键根路径 {}", norm.display()));
        }
    }

    Ok(norm)
}

fn resolve_production_path(
    raw: &str,
    full_fs: bool,
    for_write: bool,
    for_destructive: bool,
) -> Result<PathBuf, String> {
    let default_root = Path::new(DEFAULT_USERDISK_ROOT);
    let writable: Vec<&Path> = WRITABLE_MOUNT_ROOTS.iter().map(Path::new).collect();
    resolve_path_with_roots(
        raw,
        default_root,
        &writable,
        full_fs,
        for_write,
        for_destructive,
    )
}

fn classify_file_kind(ft: &fs::FileType, follow_meta: Option<&fs::Metadata>) -> &'static str {
    if ft.is_symlink() {
        if let Some(m) = follow_meta {
            if m.is_dir() {
                return "dir";
            }
        }
        return "symlink";
    }
    if ft.is_dir() {
        "dir"
    } else if ft.is_file() {
        "file"
    } else {
        "other"
    }
}

fn is_special_device_or_pipe(ft: &fs::FileType) -> bool {
    ft.is_block_device() || ft.is_char_device() || ft.is_fifo() || ft.is_socket()
}

pub fn list_directory_with_roots(
    raw_path: &str,
    full_fs: bool,
    default_root: &Path,
    writable_roots: &[&Path],
) -> Result<DirectoryListResponse, String> {
    let dir_path = resolve_path_with_roots(
        raw_path,
        default_root,
        writable_roots,
        full_fs,
        false,
        false,
    )?;

    let meta = fs::metadata(&dir_path)
        .map_err(|e| format!("无法读取目录 {}：{e}", dir_path.display()))?;
    if !meta.is_dir() {
        return Err(format!("路径不是目录：{}", dir_path.display()));
    }

    let read_dir = fs::read_dir(&dir_path)
        .map_err(|e| format!("无法列出目录 {}：{e}", dir_path.display()))?;

    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with(".ydopen-upload-") && name.ends_with(".part") {
            continue;
        }
        let entry_path = dir_path.join(&name);
        let Ok(sym_meta) = fs::symlink_metadata(&entry_path) else {
            continue;
        };
        let ft = sym_meta.file_type();
        let follow_meta = if ft.is_symlink() {
            fs::metadata(&entry_path).ok()
        } else {
            None
        };
        let effective_meta = follow_meta.as_ref().unwrap_or(&sym_meta);
        let kind = classify_file_kind(&ft, follow_meta.as_ref());
        let size_bytes = if kind == "file" {
            effective_meta.len()
        } else {
            0
        };
        let modified_at_ms = effective_meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64);
        let mode_octal = format!("{:04o}", sym_meta.permissions().mode() & 0o7777);
        let symlink_target = if ft.is_symlink() {
            fs::read_link(&entry_path)
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
        } else {
            None
        };

        entries.push(FileEntryInfo {
            name,
            path: entry_path.to_string_lossy().into_owned(),
            kind,
            size_bytes,
            modified_at_ms,
            mode_octal,
            symlink_target,
        });
    }

    entries.sort_by(|a, b| {
        let a_is_dir = a.kind == "dir";
        let b_is_dir = b.kind == "dir";
        b_is_dir
            .cmp(&a_is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    let min_root = if full_fs {
        Path::new("/")
    } else {
        default_root
    };
    let parent_path = if dir_path == min_root {
        None
    } else {
        dir_path
            .parent()
            .filter(|p| full_fs || *p == default_root || p.starts_with(default_root))
            .map(|p| p.to_string_lossy().into_owned())
    };

    let writable = path_is_within_any(&dir_path, writable_roots);

    Ok(DirectoryListResponse {
        current_path: dir_path.to_string_lossy().into_owned(),
        parent_path,
        writable,
        full_fs,
        entries,
    })
}

pub fn list_directory(raw_path: &str, full_fs: bool) -> Result<DirectoryListResponse, String> {
    let default_root = Path::new(DEFAULT_USERDISK_ROOT);
    let writable: Vec<&Path> = WRITABLE_MOUNT_ROOTS.iter().map(Path::new).collect();
    list_directory_with_roots(raw_path, full_fs, default_root, &writable)
}

pub fn open_file_for_download_with_roots(
    raw_path: &str,
    full_fs: bool,
    default_root: &Path,
    writable_roots: &[&Path],
) -> Result<DownloadPayload, String> {
    let target = resolve_path_with_roots(
        raw_path,
        default_root,
        writable_roots,
        full_fs,
        false,
        false,
    )?;
    let sym_meta = fs::symlink_metadata(&target)
        .map_err(|e| format!("无法读取文件信息 {}：{e}", target.display()))?;
    if is_special_device_or_pipe(&sym_meta.file_type()) {
        return Err(String::from("安全限制：拒绝读取设备节点、管道或套接字"));
    }
    let meta = fs::metadata(&target)
        .map_err(|e| format!("无法访问文件 {}：{e}", target.display()))?;
    if is_special_device_or_pipe(&meta.file_type()) {
        return Err(String::from("安全限制：拒绝读取设备节点、管道或套接字"));
    }
    if !meta.is_file() {
        return Err(format!("目标不是普通文件：{}", target.display()));
    }

    let file = File::open(&target)
        .map_err(|e| format!("打开文件失败 {}：{e}", target.display()))?;
    let len = meta.len();
    if len == 0 {
        // Handle 0-byte or small virtual procfs files gracefully (cap at 256 KiB)
        let mut buf = Vec::new();
        file.take(256 * 1024)
            .read_to_end(&mut buf)
            .map_err(|e| format!("读取文件失败：{e}"))?;
        return Ok(DownloadPayload::Bytes(buf));
    }
    Ok(DownloadPayload::Stream(file))
}

pub fn open_file_for_download(raw_path: &str, full_fs: bool) -> Result<DownloadPayload, String> {
    let default_root = Path::new(DEFAULT_USERDISK_ROOT);
    let writable: Vec<&Path> = WRITABLE_MOUNT_ROOTS.iter().map(Path::new).collect();
    open_file_for_download_with_roots(raw_path, full_fs, default_root, &writable)
}

pub fn stream_upload_to_path_with_roots<R: Read>(
    raw_path: &str,
    full_fs: bool,
    reader: &mut R,
    default_root: &Path,
    writable_roots: &[&Path],
) -> Result<FileMutationResponse, String> {
    let target = resolve_path_with_roots(
        raw_path,
        default_root,
        writable_roots,
        full_fs,
        true,
        false,
    )?;
    if target.exists() && target.is_dir() {
        return Err(format!("目标路径已存在且为目录：{}", target.display()));
    }
    let parent = target
        .parent()
        .ok_or_else(|| String::from("无效的目标文件路径"))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("创建父目录失败 {}：{e}", parent.display()))?;

    // Re-check canonical parent after creation when in default sandbox mode
    if !full_fs {
        if let (Ok(canon_root), Ok(canon_parent)) =
            (fs::canonicalize(default_root), fs::canonicalize(parent))
        {
            if !(canon_parent == canon_root || canon_parent.starts_with(&canon_root)) {
                return Err(String::from("安全拦截：上传父目录超出受保护范围"));
            }
        }
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(
        ".ydopen-upload-{}-{stamp}.part",
        std::process::id()
    ));

    let copy_res = (|| -> Result<u64, String> {
        let mut tmp_file = File::create(&tmp_path)
            .map_err(|e| format!("创建上传临时文件失败：{e}"))?;
        let written = io::copy(reader, &mut tmp_file)
            .map_err(|e| format!("写入上传文件流失败：{e}"))?;
        tmp_file
            .sync_all()
            .map_err(|e| format!("同步文件落盘失败：{e}"))?;
        Ok(written)
    })();

    let bytes_written = match copy_res {
        Ok(n) => n,
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
    };

    if let Err(err) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("保存上传文件失败：{err}"));
    }

    Ok(FileMutationResponse {
        ok: true,
        path: target.to_string_lossy().into_owned(),
        bytes_written: Some(bytes_written),
    })
}

pub fn stream_upload_to_path<R: Read>(
    raw_path: &str,
    full_fs: bool,
    reader: &mut R,
) -> Result<FileMutationResponse, String> {
    let default_root = Path::new(DEFAULT_USERDISK_ROOT);
    let writable: Vec<&Path> = WRITABLE_MOUNT_ROOTS.iter().map(Path::new).collect();
    stream_upload_to_path_with_roots(raw_path, full_fs, reader, default_root, &writable)
}

pub fn create_directory(req: PathMutationRequest) -> Result<FileMutationResponse, String> {
    let target = resolve_production_path(&req.path, req.full_fs, true, false)?;
    fs::create_dir_all(&target)
        .map_err(|e| format!("创建目录失败 {}：{e}", target.display()))?;
    Ok(FileMutationResponse {
        ok: true,
        path: target.to_string_lossy().into_owned(),
        bytes_written: None,
    })
}

pub fn rename_entry(req: RenamePathRequest) -> Result<FileMutationResponse, String> {
    let from = resolve_production_path(&req.from_path, req.full_fs, true, true)?;
    let to = resolve_production_path(&req.to_path, req.full_fs, true, true)?;
    if !from.exists() && fs::symlink_metadata(&from).is_err() {
        return Err(format!("源路径不存在：{}", from.display()));
    }
    if to.exists() || fs::symlink_metadata(&to).is_ok() {
        return Err(format!("目标名称已存在：{}", to.display()));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目标父目录失败：{e}"))?;
    }
    fs::rename(&from, &to).map_err(|e| format!("重命名失败：{e}"))?;
    Ok(FileMutationResponse {
        ok: true,
        path: to.to_string_lossy().into_owned(),
        bytes_written: None,
    })
}

pub fn delete_entry_with_roots(
    raw_path: &str,
    full_fs: bool,
    default_root: &Path,
    writable_roots: &[&Path],
) -> Result<FileMutationResponse, String> {
    let target = resolve_path_with_roots(
        raw_path,
        default_root,
        writable_roots,
        full_fs,
        true,
        true,
    )?;
    let sym_meta = fs::symlink_metadata(&target)
        .map_err(|e| format!("目标不存在 {}：{e}", target.display()))?;
    if sym_meta.file_type().is_dir() && !sym_meta.file_type().is_symlink() {
        fs::remove_dir_all(&target)
            .map_err(|e| format!("删除目录失败 {}：{e}", target.display()))?;
    } else {
        fs::remove_file(&target)
            .map_err(|e| format!("删除文件失败 {}：{e}", target.display()))?;
    }
    Ok(FileMutationResponse {
        ok: true,
        path: target.to_string_lossy().into_owned(),
        bytes_written: None,
    })
}

pub fn delete_entry(req: PathMutationRequest) -> Result<FileMutationResponse, String> {
    let default_root = Path::new(DEFAULT_USERDISK_ROOT);
    let writable: Vec<&Path> = WRITABLE_MOUNT_ROOTS.iter().map(Path::new).collect();
    delete_entry_with_roots(&req.path, req.full_fs, default_root, &writable)
}

fn parse_octal_mode(raw: &str) -> Result<u32, String> {
    let trimmed = raw.trim();
    if trimmed.len() < 3
        || trimmed.len() > 4
        || !trimmed.bytes().all(|b| (b'0'..=b'7').contains(&b))
    {
        return Err(format!("无效的八进制权限值：{raw}"));
    }
    let mode = u32::from_str_radix(trimmed, 8)
        .map_err(|e| format!("解析权限值失败：{e}"))?;
    if mode > 0o7777 {
        return Err(format!("权限值超出范围：{raw}"));
    }
    Ok(mode)
}

fn chmod_recursive(dir: &Path, mode: u32) -> Result<(), String> {
    let entries = fs::read_dir(dir)
        .map_err(|e| format!("读取目录失败 {}：{e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历目录项失败 {}：{e}", dir.display()))?;
        let child = entry.path();
        let sym_meta = fs::symlink_metadata(&child)
            .map_err(|e| format!("读取元信息失败 {}：{e}", child.display()))?;
        let ft = sym_meta.file_type();
        // 严格跳过符号链接与特殊设备节点，避免递归跟随跳出目录
        if ft.is_symlink() || is_special_device_or_pipe(&ft) {
            continue;
        }
        fs::set_permissions(&child, fs::Permissions::from_mode(mode))
            .map_err(|e| format!("修改权限失败 {}：{e}", child.display()))?;
        if ft.is_dir() {
            chmod_recursive(&child, mode)?;
        }
    }
    Ok(())
}

pub fn chmod_entry_with_roots(
    raw_path: &str,
    raw_mode: &str,
    full_fs: bool,
    recursive: bool,
    default_root: &Path,
    writable_roots: &[&Path],
) -> Result<FileMutationResponse, String> {
    let mode = parse_octal_mode(raw_mode)?;
    let target = resolve_path_with_roots(
        raw_path,
        default_root,
        writable_roots,
        full_fs,
        true,
        true,
    )?;
    let sym_meta = fs::symlink_metadata(&target)
        .map_err(|e| format!("目标不存在 {}：{e}", target.display()))?;
    let ft = sym_meta.file_type();
    if ft.is_symlink() {
        return Err(String::from("不支持修改符号链接本身的权限"));
    }
    if is_special_device_or_pipe(&ft) {
        return Err(String::from("禁止修改特殊设备或管道文件权限"));
    }
    fs::set_permissions(&target, fs::Permissions::from_mode(mode))
        .map_err(|e| format!("修改权限失败 {}：{e}", target.display()))?;
    if recursive && ft.is_dir() {
        chmod_recursive(&target, mode)?;
    }
    Ok(FileMutationResponse {
        ok: true,
        path: target.to_string_lossy().into_owned(),
        bytes_written: None,
    })
}

pub fn chmod_entry(req: ChmodPathRequest) -> Result<FileMutationResponse, String> {
    let default_root = Path::new(DEFAULT_USERDISK_ROOT);
    let writable: Vec<&Path> = WRITABLE_MOUNT_ROOTS.iter().map(Path::new).collect();
    chmod_entry_with_roots(
        &req.path,
        &req.mode,
        req.full_fs,
        req.recursive,
        default_root,
        &writable,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn normalizes_paths_and_blocks_sandbox_escapes() {
        let temp = std::env::temp_dir().join(format!(
            "ydopen-files-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let userdisk = temp.join("userdisk");
        let outside = temp.join("outside");
        fs::create_dir_all(&userdisk).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.txt"), b"top-secret").unwrap();
        symlink(&outside, userdisk.join("escape-link")).unwrap();

        let writable = [userdisk.as_path()];

        // Traversal via .. out of userdisk is blocked in default mode
        let escaped = format!("{}/../outside/secret.txt", userdisk.display());
        assert!(
            resolve_path_with_roots(&escaped, &userdisk, &writable, false, false, false).is_err()
        );

        // Symlink escaping userdisk is blocked in default mode
        let sym_escape = format!("{}/escape-link/secret.txt", userdisk.display());
        assert!(
            resolve_path_with_roots(&sym_escape, &userdisk, &writable, false, false, false)
                .is_err()
        );

        // /dev access is blocked even in full_fs mode
        assert!(
            resolve_path_with_roots("/dev/mmcblk0", &userdisk, &writable, true, false, false)
                .is_err()
        );

        // Deleting root mount itself is strictly rejected
        assert!(
            delete_entry_with_roots(
                &userdisk.to_string_lossy(),
                false,
                &userdisk,
                &writable
            )
            .is_err()
        );

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn streams_upload_lists_sorted_entries_downloads_and_deletes() {
        let temp = std::env::temp_dir().join(format!(
            "ydopen-files-crud-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let userdisk = temp.join("userdisk");
        fs::create_dir_all(&userdisk).unwrap();
        let writable = [userdisk.as_path()];

        let book_path = format!("{}/books/demo.txt", userdisk.display());
        let mut payload = io::Cursor::new(b"Hello Ydopen Bookshelf!".to_vec());
        let up = stream_upload_to_path_with_roots(
            &book_path,
            false,
            &mut payload,
            &userdisk,
            &writable,
        )
        .unwrap();
        assert_eq!(up.bytes_written, Some(23));

        let root_file = format!("{}/alpha.md", userdisk.display());
        let mut payload2 = io::Cursor::new(b"# Notes".to_vec());
        stream_upload_to_path_with_roots(&root_file, false, &mut payload2, &userdisk, &writable)
            .unwrap();

        let listing =
            list_directory_with_roots(&userdisk.to_string_lossy(), false, &userdisk, &writable)
                .unwrap();
        // Directories must sort before files
        assert_eq!(listing.entries.len(), 2);
        assert_eq!(listing.entries[0].name, "books");
        assert_eq!(listing.entries[0].kind, "dir");
        assert_eq!(listing.entries[1].name, "alpha.md");
        assert_eq!(listing.entries[1].kind, "file");

        match open_file_for_download_with_roots(&book_path, false, &userdisk, &writable).unwrap() {
            DownloadPayload::Stream(mut file) => {
                let mut read_back = String::new();
                file.read_to_string(&mut read_back).unwrap();
                assert_eq!(read_back, "Hello Ydopen Bookshelf!");
            }
            DownloadPayload::Bytes(_) => panic!("expected streamed non-empty file"),
        }

        delete_entry_with_roots(&root_file, false, &userdisk, &writable).unwrap();
        let after_del =
            list_directory_with_roots(&userdisk.to_string_lossy(), false, &userdisk, &writable)
                .unwrap();
        assert_eq!(after_del.entries.len(), 1);

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn chmods_regular_files_and_rejects_invalid_modes_or_symlinks() {
        let temp = std::env::temp_dir().join(format!(
            "ydopen-files-chmod-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let userdisk = temp.join("userdisk");
        fs::create_dir_all(&userdisk).unwrap();
        let script = userdisk.join("run.sh");
        fs::write(&script, b"#!/bin/sh\necho ok\n").unwrap();
        let link = userdisk.join("run.link");
        symlink(&script, &link).unwrap();

        let script_str = script.to_string_lossy().into_owned();
        let link_str = link.to_string_lossy().into_owned();

        chmod_entry_with_roots(&script_str, "0755", false, false, &userdisk, &[&userdisk]).unwrap();
        let actual_mode = fs::metadata(&script).unwrap().permissions().mode() & 0o7777;
        assert_eq!(actual_mode, 0o755);

        let sub = userdisk.join("nested");
        let child_file = sub.join("a.txt");
        fs::create_dir_all(&sub).unwrap();
        fs::write(&child_file, b"hi").unwrap();
        fs::set_permissions(&child_file, fs::Permissions::from_mode(0o600)).unwrap();
        chmod_entry_with_roots(
            &sub.to_string_lossy(),
            "0755",
            false,
            true,
            &userdisk,
            &[&userdisk],
        )
        .unwrap();
        assert_eq!(fs::metadata(&child_file).unwrap().permissions().mode() & 0o7777, 0o755);

        assert!(
            chmod_entry_with_roots(&script_str, "0999", false, false, &userdisk, &[&userdisk])
                .is_err()
        );
        assert!(
            chmod_entry_with_roots(&script_str, "77777", false, false, &userdisk, &[&userdisk])
                .is_err()
        );
        assert!(
            chmod_entry_with_roots(&link_str, "0644", false, false, &userdisk, &[&userdisk])
                .is_err()
        );

        let _ = fs::remove_dir_all(&temp);
    }
}
