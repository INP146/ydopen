import fs from 'node:fs';
import path from 'node:path';
import type {
  DeviceDirectoryListing,
  DeviceFileEntry,
  DeviceFileKind,
  FileTransferResult,
} from '../shared/ipc.js';
import type { AdbClient } from './adbClient.js';
import type { UsbAgentClient } from './agentClient.js';

const WRITABLE_DEVICE_ROOTS = ['/userdisk', '/userdata', '/tmp', '/run'];
const PROTECTED_DEVICE_PATHS = new Set([
  '/',
  '/userdisk',
  '/userdata',
  '/tmp',
  '/run',
  '/userdisk/ydopen',
  '/userdisk/ydopen/bin',
  '/userdisk/ydopen/bin/ydopen-agent',
]);

export const MAX_TEXT_EDIT_BYTES = 512 * 1024;

/** 校验并标准化 3-4 位八进制 POSIX 权限值（如 755 -> 0755） */
export function normalizeOctalMode(raw: string): string {
  const trimmed = raw.trim();
  if (!/^[0-7]{3,4}$/.test(trimmed)) {
    throw new Error(`无效的八进制权限值：${raw}（请输入 3 或 4 位 0-7 数字，如 0644 或 0755）`);
  }
  const parsed = Number.parseInt(trimmed, 8);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0o7777) {
    throw new Error(`权限值超出范围：${raw}`);
  }
  return parsed.toString(8).padStart(4, '0');
}

export function isWritableDevicePath(normalizedPath: string, fullFs: boolean): boolean {
  try {
    normalizeRemoteDevicePath(normalizedPath, {
      fullFs,
      forWrite: true,
      forDestructive: true,
    });
    return true;
  } catch {
    return false;
  }
}

/** 检测前 8 KiB 是否包含 NUL 字节，避免误将二进制文件当 UTF-8 文本打开或写坏 */
export function assertNotBinaryBuffer(buf: Buffer): void {
  const sampleLen = Math.min(buf.byteLength, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) {
      throw new Error('该文件包含二进制空字节，不支持以纯文本方式打开');
    }
  }
}

export function shellQuotePosix(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function normalizeRemoteDevicePath(
  rawPath: string | undefined,
  options?: { fullFs?: boolean; forWrite?: boolean; forDestructive?: boolean },
): string {
  const fullFs = Boolean(options?.fullFs);
  const forWrite = Boolean(options?.forWrite);
  const forDestructive = Boolean(options?.forDestructive);

  const trimmed = (rawPath ?? '').trim() || '/userdisk';
  if (trimmed.includes('\0')) {
    throw new Error('设备路径包含非法空字符');
  }
  if (!trimmed.startsWith('/')) {
    throw new Error(`设备路径必须以 / 开头：${trimmed}`);
  }
  // Reject explicit traversal above root
  let depth = 0;
  for (const part of trimmed.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      depth -= 1;
      if (depth < 0) {
        throw new Error(`设备路径越界：${trimmed}`);
      }
    } else {
      depth += 1;
    }
  }

  const normalized = path.posix.normalize(trimmed);
  const cleaned = normalized.length > 1 && normalized.endsWith('/')
    ? normalized.slice(0, -1)
    : normalized;

  if (cleaned === '/dev' || cleaned.startsWith('/dev/')) {
    throw new Error('安全限制：禁止访问 /dev 设备节点');
  }
  if (
    forWrite &&
    (cleaned === '/proc' ||
      cleaned.startsWith('/proc/') ||
      cleaned === '/sys' ||
      cleaned.startsWith('/sys/'))
  ) {
    throw new Error('安全限制：禁止修改 /proc 或 /sys 内核虚拟目录');
  }

  if (!fullFs && cleaned !== '/userdisk' && !cleaned.startsWith('/userdisk/')) {
    throw new Error('当前处于 /userdisk 安全目录模式；如需浏览其他分区请开启高级全盘模式');
  }

  if (
    forWrite &&
    !WRITABLE_DEVICE_ROOTS.some((root) => cleaned === root || cleaned.startsWith(`${root}/`))
  ) {
    throw new Error(`只读保护：目标路径 ${cleaned} 不位于可写数据分区内`);
  }

  if (forDestructive && PROTECTED_DEVICE_PATHS.has(cleaned)) {
    throw new Error(`安全保护：禁止删除或移动关键挂载点或核心守护目录 ${cleaned}`);
  }

  return cleaned;
}

export interface LocalUploadPlanItem {
  kind: 'dir' | 'file';
  localPath: string;
  remotePath: string;
  sizeBytes: number;
}

function collectLocalTreeItems(
  localPath: string,
  remoteDestPath: string,
  out: LocalUploadPlanItem[],
): void {
  const stat = fs.statSync(localPath);
  if (stat.isDirectory()) {
    out.push({
      kind: 'dir',
      localPath,
      remotePath: remoteDestPath,
      sizeBytes: 0,
    });
    for (const entry of fs.readdirSync(localPath, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      collectLocalTreeItems(
        path.join(localPath, entry.name),
        path.posix.join(remoteDestPath, entry.name),
        out,
      );
    }
  } else if (stat.isFile()) {
    out.push({
      kind: 'file',
      localPath,
      remotePath: remoteDestPath,
      sizeBytes: stat.size,
    });
  }
}

export function buildLocalUploadPlan(
  localPaths: string[],
  remoteDestDir: string,
  fullFs = false,
): LocalUploadPlanItem[] {
  const normDestDir = normalizeRemoteDevicePath(remoteDestDir, {
    fullFs,
    forWrite: true,
  });
  const plan: LocalUploadPlanItem[] = [];
  for (const rawLocal of localPaths) {
    const resolvedLocal = path.resolve(rawLocal);
    if (!fs.existsSync(resolvedLocal)) {
      throw new Error(`本地文件或文件夹不存在：${resolvedLocal}`);
    }
    const baseName = path.basename(resolvedLocal);
    if (!baseName || baseName === '.' || baseName === '..') {
      throw new Error(`无效的本地文件名：${resolvedLocal}`);
    }
    const remoteTarget = normalizeRemoteDevicePath(path.posix.join(normDestDir, baseName), {
      fullFs,
      forWrite: true,
    });
    collectLocalTreeItems(resolvedLocal, remoteTarget, plan);
  }
  return plan;
}

export async function listDeviceDirectoryViaAdb(
  adb: AdbClient,
  serial: string,
  rawDirPath: string | undefined,
  fullFs = false,
): Promise<DeviceDirectoryListing> {
  const dirPath = normalizeRemoteDevicePath(rawDirPath, { fullFs });
  const quotedDir = shellQuotePosix(dirPath);
  const script = [
    `if [ ! -d ${quotedDir} ]; then echo "__YDOPEN_NOT_DIR__"; exit 0; fi`,
    `for f in ${quotedDir}/* ${quotedDir}/.[!.]* ${quotedDir}/..?*; do`,
    '  [ -e "$f" ] || [ -L "$f" ] || continue',
    '  base=$(basename "$f")',
    '  case "$base" in .ydopen-upload-*.part) continue ;; esac',
    '  kind="other"',
    '  sym=""',
    '  if [ -L "$f" ]; then',
    '    sym=$(readlink "$f" 2>/dev/null || true)',
    '    if [ -d "$f" ]; then kind="dir"; else kind="symlink"; fi',
    '  elif [ -d "$f" ]; then kind="dir"',
    '  elif [ -f "$f" ]; then kind="file"',
    '  fi',
    '  sz=0',
    '  if [ "$kind" = "file" ]; then sz=$(wc -c <"$f" 2>/dev/null | tr -d " " || echo 0); fi',
    '  mt=$(date -r "$f" +%s 2>/dev/null || echo 0)',
    '  printf "ENTRY\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$base" "$kind" "$sz" "$mt" "$sym"',
    'done',
  ].join('\n');

  const out = await adb.shell(serial, script, 20_000);
  if (out.includes('__YDOPEN_NOT_DIR__')) {
    throw new Error(`路径不存在或不是目录：${dirPath}`);
  }

  const entries: DeviceFileEntry[] = [];
  for (const rawLine of out.split(/\r?\n/)) {
    if (!rawLine.startsWith('ENTRY\t')) continue;
    const cols = rawLine.split('\t');
    const name = cols[1] ?? '';
    const rawKind = cols[2] ?? 'other';
    if (!name) continue;
    const kind: DeviceFileKind =
      rawKind === 'dir' || rawKind === 'file' || rawKind === 'symlink' ? rawKind : 'other';
    const sizeBytes = Number.parseInt(cols[3] ?? '0', 10) || 0;
    const mtimeSec = Number.parseInt(cols[4] ?? '0', 10) || 0;
    const symlinkTarget = cols[5]?.trim() ? cols[5].trim() : null;
    entries.push({
      name,
      path: path.posix.join(dirPath, name),
      kind,
      sizeBytes,
      modifiedAtMs: mtimeSec > 0 ? mtimeSec * 1000 : null,
      modeOctal: kind === 'dir' ? '0755' : '0644',
      symlinkTarget,
    });
  }

  entries.sort((a, b) => {
    const aDir = a.kind === 'dir' ? 1 : 0;
    const bDir = b.kind === 'dir' ? 1 : 0;
    if (aDir !== bDir) return bDir - aDir;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name);
  });

  const minRoot = fullFs ? '/' : '/userdisk';
  const parentCandidate = path.posix.dirname(dirPath);
  const parentPath =
    dirPath === minRoot
      ? null
      : fullFs || parentCandidate === '/userdisk' || parentCandidate.startsWith('/userdisk/')
        ? parentCandidate
        : null;

  const writable = WRITABLE_DEVICE_ROOTS.some(
    (root) => dirPath === root || dirPath.startsWith(`${root}/`),
  );

  return {
    currentPath: dirPath,
    parentPath,
    writable,
    fullFs,
    entries,
  };
}

export async function uploadPlanViaAgent(
  agentClient: UsbAgentClient,
  plan: LocalUploadPlanItem[],
  remoteDestDir: string,
  fullFs = false,
): Promise<FileTransferResult> {
  let transferredFiles = 0;
  let totalBytes = 0;
  for (const item of plan) {
    if (item.kind === 'dir') {
      await agentClient.createDirectory(item.remotePath, fullFs);
    } else {
      const res = await agentClient.uploadFileStream(item.localPath, item.remotePath, fullFs);
      transferredFiles += 1;
      totalBytes += res.bytesWritten ?? item.sizeBytes;
    }
  }
  return {
    transferredFiles,
    totalBytes,
    targetPath: remoteDestDir,
  };
}

export async function uploadPlanViaAdb(
  adb: AdbClient,
  serial: string,
  plan: LocalUploadPlanItem[],
  remoteDestDir: string,
): Promise<FileTransferResult> {
  let transferredFiles = 0;
  let totalBytes = 0;
  for (const item of plan) {
    if (item.kind === 'dir') {
      await adb.shell(serial, `mkdir -p ${shellQuotePosix(item.remotePath)}`, 15_000);
    } else {
      const parent = path.posix.dirname(item.remotePath);
      await adb.shell(serial, `mkdir -p ${shellQuotePosix(parent)}`, 15_000);
      await adb.push(serial, item.localPath, item.remotePath, 600_000);
      transferredFiles += 1;
      totalBytes += item.sizeBytes;
    }
  }
  return {
    transferredFiles,
    totalBytes,
    targetPath: remoteDestDir,
  };
}

export async function downloadDirectoryTreeViaAgent(
  agentClient: UsbAgentClient,
  remoteDirPath: string,
  localDirPath: string,
  fullFs = false,
): Promise<{ files: number; bytes: number }> {
  await fs.promises.mkdir(localDirPath, { recursive: true });
  const listing = await agentClient.listDirectory(remoteDirPath, fullFs);
  let files = 0;
  let bytes = 0;

  for (const entry of listing.entries) {
    const localChild = path.join(localDirPath, entry.name);
    if (entry.kind === 'dir' && !entry.symlinkTarget) {
      const sub = await downloadDirectoryTreeViaAgent(
        agentClient,
        entry.path,
        localChild,
        fullFs,
      );
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.kind === 'file') {
      const written = await agentClient.downloadFileStream(entry.path, localChild, fullFs);
      files += 1;
      bytes += written;
    }
  }
  return { files, bytes };
}
