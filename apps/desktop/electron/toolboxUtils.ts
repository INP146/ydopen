import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  LocalAdbPublicKey,
  LocalSshPublicKey,
  SshAuthorizedKeyEntry,
} from '../shared/ipc.js';

const execFileAsync = promisify(execFile);

const ALLOWED_SSH_KEY_TYPES = new Set([
  'ssh-ed25519',
  'ssh-rsa',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'sk-ssh-ed25519@openssh.com',
  'sk-ecdsa-sha2-nistp256@openssh.com',
]);

const PREFERRED_PUBKEY_ORDER = [
  'id_ed25519.pub',
  'id_ed25519_sk.pub',
  'id_ecdsa.pub',
  'id_ecdsa_sk.pub',
  'id_rsa.pub',
];

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function formatSshKeyPreview(blob: string): string {
  if (blob.length <= 24) {
    return blob;
  }
  return `${blob.slice(0, 12)}…${blob.slice(-10)}`;
}

export function parseSshPublicKeyLine(raw: string): SshAuthorizedKeyEntry {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('SSH 公钥不能为空');
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('每次仅支持单行 SSH 公钥');
  }
  const parts = trimmed.split(/\s+/);
  const keyType = parts[0];
  const blob = parts[1];
  if (!keyType || !ALLOWED_SSH_KEY_TYPES.has(keyType)) {
    throw new Error(`不支持的 SSH 公钥类型：${keyType ?? '未知'}（支持 ssh-ed25519 / ecdsa / ssh-rsa）`);
  }
  if (!blob || blob.length < 32 || !/^[A-Za-z0-9+/=]+$/.test(blob)) {
    throw new Error('SSH 公钥 Base64 主体格式无效');
  }
  const comment = parts.slice(2).join(' ');
  const keyId = `${keyType} ${blob}`;
  const rawLine = comment ? `${keyId} ${comment}` : keyId;
  return {
    keyId,
    keyType,
    keyPreview: formatSshKeyPreview(blob),
    comment,
    rawLine,
  };
}

/**
 * Scans `~/.ssh/*.pub` strictly for public key files (never touching private keys).
 */
export function scanLocalSshPublicKeys(sshDir = path.join(os.homedir(), '.ssh')): LocalSshPublicKey[] {
  if (!fs.existsSync(sshDir)) {
    return [];
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sshDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const pubFiles = entries
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.pub'))
    .map((entry) => entry.name)
    .sort((a, b) => {
      const idxA = PREFERRED_PUBKEY_ORDER.indexOf(a);
      const idxB = PREFERRED_PUBKEY_ORDER.indexOf(b);
      if (idxA !== -1 || idxB !== -1) {
        if (idxA === -1) return 1;
        if (idxB === -1) return -1;
        return idxA - idxB;
      }
      return a.localeCompare(b);
    });

  const results: LocalSshPublicKey[] = [];
  const seenKeyIds = new Set<string>();

  for (const fileName of pubFiles) {
    const filePath = path.join(sshDir, fileName);
    let text: string;
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size === 0 || stat.size > 32 * 1024) {
        continue;
      }
      text = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      try {
        const parsed = parseSshPublicKeyLine(line);
        if (seenKeyIds.has(parsed.keyId)) continue;
        seenKeyIds.add(parsed.keyId);
        results.push({
          fileName,
          filePath,
          keyId: parsed.keyId,
          keyType: parsed.keyType,
          keyPreview: parsed.keyPreview,
          comment: parsed.comment,
          publicKey: parsed.rawLine,
        });
      } catch {
        // Ignore non-standard or corrupted .pub lines
      }
    }
  }

  return results;
}

export function parsePngDimensions(pngBytes: Buffer): { width: number; height: number } {
  if (pngBytes.length < 24 || !pngBytes.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('图像数据不是有效的 PNG 文件');
  }
  const chunkType = pngBytes.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') {
    throw new Error(`PNG 首块不是 IHDR（收到 ${chunkType}）`);
  }
  const width = pngBytes.readUInt32BE(16);
  const height = pngBytes.readUInt32BE(20);
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) {
    throw new Error(`PNG 尺寸超出合理范围：${width}x${height}`);
  }
  return { width, height };
}

export function validateSshTarget(
  rawHost: string,
  rawPort = 22,
): { host: string; port: number; command: string } {
  const host = rawHost.trim();
  if (!host || host.startsWith('-') || !/^[a-zA-Z0-9._-]+$/.test(host)) {
    throw new Error(`无效的 SSH 目标主机地址：${rawHost}`);
  }
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`无效的 SSH 端口：${String(rawPort)}`);
  }
  const command = port === 22 ? `ssh root@${host}` : `ssh -p ${port} root@${host}`;
  return { host, port, command };
}

export function buildAppleScriptTerminalCommand(sshCommand: string): string {
  const escaped = sshCommand.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `tell application "Terminal"
  activate
  do script "${escaped}"
end tell`;
}

export async function launchHostSshTerminal(rawHost: string, rawPort = 22): Promise<void> {
  const { host, port, command } = validateSshTarget(rawHost, rawPort);
  if (process.platform === 'darwin') {
    await execFileAsync('osascript', ['-e', buildAppleScriptTerminalCommand(command)], {
      timeout: 8_000,
    });
    return;
  }
  if (process.platform === 'win32') {
    const sshArgs = port === 22 ? [`root@${host}`] : ['-p', String(port), `root@${host}`];
    await execFileAsync('cmd.exe', ['/c', 'start', 'ssh', ...sshArgs], { timeout: 8_000 });
    return;
  }
  // Linux desktop fallback
  for (const [bin, args] of [
    ['x-terminal-emulator', ['-e', 'ssh', ...(port === 22 ? [`root@${host}`] : ['-p', String(port), `root@${host}`])]],
    ['gnome-terminal', ['--', 'ssh', ...(port === 22 ? [`root@${host}`] : ['-p', String(port), `root@${host}`])]],
  ] as const) {
    try {
      await execFileAsync(bin, [...args], { timeout: 8_000 });
      return;
    } catch {
      // try next emulator
    }
  }
  throw new Error(`当前系统未检测到可自动拉起的终端应用，请手动复制执行：${command}`);
}

/**
 * Scans `$YDOPEN_HOME/adb/adbkey.pub` (bundled YDOpen key) and optional external
 * `~/.android/adbkey.pub` (for users who also run system `adb` in terminal).
 * Never touches private keys and returns `[]` cleanly when files do not exist.
 */
export function scanLocalAdbPublicKeys(
  ydopenAdbDir: string,
  systemAndroidDir = path.join(os.homedir(), '.android'),
): LocalAdbPublicKey[] {
  const candidates: Array<{ filePath: string; source: LocalAdbPublicKey['source'] }> = [
    { filePath: path.join(ydopenAdbDir, 'adbkey.pub'), source: 'ydopen-home' },
    { filePath: path.join(systemAndroidDir, 'adbkey.pub'), source: 'system-android' },
  ];

  const results: LocalAdbPublicKey[] = [];
  const seenBodies = new Set<string>();

  for (const item of candidates) {
    if (!fs.existsSync(item.filePath)) continue;
    let text: string;
    try {
      text = fs.readFileSync(item.filePath, 'utf8');
    } catch {
      continue;
    }
    const line = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('#'));
    if (!line) continue;
    const parts = line.split(/\s+/);
    const body = parts[0] ?? '';
    if (body.length < 128 || !/^[A-Za-z0-9+/=]+$/.test(body) || seenBodies.has(body)) {
      continue;
    }
    seenBodies.add(body);
    results.push({
      fileName: path.basename(item.filePath),
      filePath: item.filePath,
      source: item.source,
      key: line,
      comment: parts.slice(1).join(' '),
      keyPreview: formatSshKeyPreview(body),
    });
  }

  return results;
}
