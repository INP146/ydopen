const PRIVACY_STORAGE_KEY = 'ydopen.privacyMode';

export const MASKED_SERIAL = '••••••••';
export const MASKED_IPV4 = '•••.•••.•••.•••';
export const MASKED_IPV6 = '••••:••••:••••';
export const MASKED_MAC = '••:••:••:••:••:••';

export function readStoredPrivacyMode(): boolean {
  try {
    return window.localStorage.getItem(PRIVACY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeStoredPrivacyMode(enabled: boolean): void {
  try {
    window.localStorage.setItem(PRIVACY_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // 忽略受限存储环境错误
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceKnownSerials(
  text: string,
  knownSerials?: readonly string[],
): string {
  if (!knownSerials || knownSerials.length === 0) return text;
  let result = text;
  for (const raw of knownSerials) {
    const serial = raw.trim();
    if (serial.length < 4) continue;
    result = result.replace(new RegExp(escapeRegExp(serial), 'gi'), MASKED_SERIAL);
  }
  return result;
}

/** 脱敏设备序列号（USB Serial / CPU Serial） */
export function maskSerial(serial: string, enabled: boolean): string {
  if (!enabled || !serial) return serial;
  return MASKED_SERIAL;
}

/** 脱敏局域网 / 公网 IP 地址 */
export function maskIp(ip: string, enabled: boolean): string {
  if (!enabled || !ip) return ip;
  if (ip.includes(':')) return MASKED_IPV6;
  return MASKED_IPV4;
}

/** 脱敏 SSH 连接命令中的主机地址，保留端口与命令结构 */
export function maskSshCommand(cmd: string, enabled: boolean): string {
  if (!enabled || !cmd) return cmd;
  return cmd.replace(/@([^\s]+)/g, `@${MASKED_IPV4}`);
}

/** 脱敏 Wi-Fi 名称（SSID） */
export function maskSsid(ssid: string, enabled: boolean): string {
  if (!enabled || !ssid) return ssid;
  return '••••••••';
}

/** 脱敏本机路径开头的系统用户名目录及已知设备序列号 */
export function maskPath(
  filePath: string,
  enabled: boolean,
  knownSerials?: readonly string[],
): string {
  if (!enabled || !filePath) return filePath;
  let masked = filePath
    // macOS: /Users/<name>（仅锚定路径开头，避免误伤中间的 .../home/... 目录）
    .replace(/^\/Users\/[^/\\]+/, '/Users/•••')
    // Linux: /home/<name>
    .replace(/^\/home\/[^/\\]+/, '/home/•••')
    // Windows: C:\Users\<name> 或 C:/Users/<name>
    .replace(/^([A-Za-z]:\\Users\\)[^\\]+/, '$1•••')
    .replace(/^([A-Za-z]:\/Users\/)[^/]+/, '$1•••');
  masked = replaceKnownSerials(masked, knownSerials);
  return masked;
}

/** 脱敏备份 ID 或目录名（通常包含设备序列号片段） */
export function maskBackupId(
  backupId: string,
  enabled: boolean,
  knownSerials?: readonly string[],
): string {
  if (!enabled || !backupId) return backupId;
  let masked = maskPath(backupId, true, knownSerials);
  // 常见格式如 20260401-120000-<serial> 或 stock-20260401-<serial>
  masked = masked.replace(
    /(\d{8}[-_]\d{6}[-_])([A-Za-z0-9]{6,})/g,
    `$1${MASKED_SERIAL}`,
  );
  return masked;
}

/** 脱敏 SSH 公钥内容预览 */
export function maskSshKeyPreview(preview: string, enabled: boolean): string {
  if (!enabled || !preview) return preview;
  return '••••••…••••••';
}

/** 脱敏 SSH 公钥注释（通常含邮箱或主机名） */
export function maskSshComment(comment: string, enabled: boolean): string {
  if (!enabled || !comment) return comment;
  return '•••@•••';
}

/** 脱敏 SSH 主机密钥指纹 */
export function maskFingerprint(fingerprint: string, enabled: boolean): string {
  if (!enabled || !fingerprint) return fingerprint;
  const colonIdx = fingerprint.indexOf(':');
  if (colonIdx > 0 && colonIdx <= 10) {
    return `${fingerprint.slice(0, colonIdx + 1)}••••••••••••••••`;
  }
  return '••••••••••••••••';
}

const IPV4_REGEX =
  /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const MAC_REGEX = /\b(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}\b/g;
const SAFE_IPV4_SET = new Set([
  '127.0.0.1',
  '0.0.0.0',
  '255.255.255.255',
  '255.255.255.0',
]);

/** 脱敏设备日志文本中的已知序列号、非回环 IPv4 与 MAC 地址 */
export function maskLogText(
  content: string,
  enabled: boolean,
  knownSerials?: readonly string[],
): string {
  if (!enabled || !content) return content;
  let masked = replaceKnownSerials(content, knownSerials);
  masked = masked.replace(MAC_REGEX, MASKED_MAC);
  masked = masked.replace(IPV4_REGEX, (ip) =>
    SAFE_IPV4_SET.has(ip) ? ip : MASKED_IPV4,
  );
  return masked;
}
