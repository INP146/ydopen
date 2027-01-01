import { DatabaseSync } from 'node:sqlite';
import type {
  CleanupTargetId,
  DeviceWifiAddRequest,
  DeviceWifiNetwork,
  ParentControlScene,
} from '../shared/ipc.js';
import { sqlQuoteString } from './wordbookService.js';

export const WPA_SUPPLICANT_CONF_PATH = '/userdata/cfg/wpa_supplicant.conf';
export const PARENT_CONTROL_DB_PATH = '/userdisk/database/parentcontrol.db';

export interface CleanupTargetDefinition {
  id: CleanupTargetId;
  label: string;
  description: string;
}

export const CLEANUP_TARGET_DEFINITIONS: readonly CleanupTargetDefinition[] = [
  {
    id: 'corefile',
    label: '系统崩溃日志与转储',
    description: '/userdisk/corefile 下的程序崩溃日志与历史转储文件',
  },
  {
    id: 'failed-ocr',
    label: '扫描失败抓拍原图',
    description: '/userdisk/FailedOcr_autoUpload 下识别失败时留存的 BMP 抓拍图',
  },
  {
    id: 'miniapp-global-cache',
    label: '小程序公共缓存',
    description: '/userdisk/miniapp/cache 下的临时缓存文件',
  },
  {
    id: 'miniapp-pkg-caches',
    label: '原厂应用 LRU 缓存',
    description: '各原厂应用 data/cache 目录下的临时图片与媒体缓存（不影响用户数据库）',
  },
] as const;

function decodeWpaStringOrHex(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed
      .slice(1, -1)
      .replace(/\\(["\\])/g, '$1');
  }
  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length % 2 === 0) {
    try {
      return Buffer.from(trimmed, 'hex').toString('utf8');
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function encodeWpaSsid(ssid: string): string {
  if (/^[\x20-\x7e]+$/.test(ssid)) {
    const escaped = ssid.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return Buffer.from(ssid, 'utf8').toString('hex');
}

function encodeWpaPsk(password: string): string {
  const escaped = password.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

interface ParsedWpaBlock {
  rawBlock: string;
  network: DeviceWifiNetwork;
}

function splitWpaSupplicant(content: string): {
  header: string;
  blocks: ParsedWpaBlock[];
} {
  const networkRe = /network\s*=\s*\{[^}]*\}/g;
  const blocks: ParsedWpaBlock[] = [];
  const headerParts: string[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = networkRe.exec(content)) !== null) {
    const before = content.slice(lastIndex, match.index);
    if (before.trim()) {
      headerParts.push(before.trim());
    }
    const rawBlock = match[0];
    const body = rawBlock.slice(rawBlock.indexOf('{') + 1, rawBlock.lastIndexOf('}'));

    let ssid = '';
    let keyMgmt = 'WPA-PSK';
    let hasPassword = false;
    let priority: number | null = null;

    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (k === 'ssid') ssid = decodeWpaStringOrHex(v);
      else if (k === 'key_mgmt') keyMgmt = v;
      else if (k === 'psk') hasPassword = v.length > 0;
      else if (k === 'priority') {
        const parsed = Number.parseInt(v, 10);
        if (Number.isFinite(parsed)) priority = parsed;
      }
    }

    blocks.push({
      rawBlock,
      network: {
        index: blocks.length,
        ssid: ssid || '(未命名网络)',
        keyMgmt,
        hasPassword,
        priority,
      },
    });

    lastIndex = match.index + rawBlock.length;
  }

  const tail = content.slice(lastIndex);
  if (tail.trim()) {
    headerParts.push(tail.trim());
  }

  const header =
    headerParts.length > 0
      ? headerParts.join('\n')
      : 'ctrl_interface=/var/run/wpa_supplicant\nupdate_config=1';

  return { header, blocks };
}

export function parseWpaSupplicantConf(content: string): DeviceWifiNetwork[] {
  return splitWpaSupplicant(content).blocks.map((b) => b.network);
}

export function addNetworkToWpaSupplicantConf(
  content: string,
  req: DeviceWifiAddRequest,
): string {
  const ssid = req.ssid.trim();
  if (!ssid) {
    throw new Error('请输入 Wi-Fi 名称（SSID）');
  }
  if (/[\r\n\0]/.test(ssid)) {
    throw new Error('Wi-Fi 名称不能包含换行或空字符');
  }
  const password = req.password ?? '';
  if (/[\r\n\0]/.test(password)) {
    throw new Error('Wi-Fi 密码不能包含换行或空字符');
  }
  if (password.length > 0 && (password.length < 8 || password.length > 63)) {
    throw new Error('WPA/WPA2 密码长度需在 8 到 63 位之间（开放网络请留空）');
  }

  const { header, blocks } = splitWpaSupplicant(content);
  const lines: string[] = ['network={', `\tssid=${encodeWpaSsid(ssid)}`];
  if (password.length > 0) {
    lines.push(`\tpsk=${encodeWpaPsk(password)}`);
    lines.push('\tkey_mgmt=WPA-PSK');
  } else {
    lines.push('\tkey_mgmt=NONE');
  }
  if (req.priority != null && Number.isFinite(req.priority)) {
    lines.push(`\tpriority=${Math.max(0, Math.min(99, Math.round(req.priority)))}`);
  }
  lines.push('}');
  const nextBlock = lines.join('\n');

  const existingIdx = blocks.findIndex((b) => b.network.ssid === ssid);
  const rawBlocks = blocks.map((b) => b.rawBlock);
  if (existingIdx >= 0) {
    rawBlocks[existingIdx] = nextBlock;
  } else {
    rawBlocks.push(nextBlock);
  }

  return `${header.trim()}\n\n${rawBlocks.join('\n\n')}\n`;
}

export function removeNetworkFromWpaSupplicantConf(
  content: string,
  index: number,
): string {
  const { header, blocks } = splitWpaSupplicant(content);
  if (!Number.isInteger(index) || index < 0 || index >= blocks.length) {
    throw new Error(`找不到要删除的 Wi-Fi 记录（索引 ${index}）`);
  }
  const remaining = blocks.filter((_, idx) => idx !== index).map((b) => b.rawBlock);
  if (remaining.length === 0) {
    return `${header.trim()}\n`;
  }
  return `${header.trim()}\n\n${remaining.join('\n\n')}\n`;
}

export function readParentControlDatabase(localDbPath: string): ParentControlScene[] {
  const db = new DatabaseSync(localDbPath, { readOnly: true });
  try {
    const exists = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'table_parent_control'",
      )
      .get();
    if (!exists) return [];

    const rows = db
      .prepare(
        `SELECT user_id, sceneId, sceneName, status, appid
         FROM table_parent_control
         ORDER BY sceneId ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      userId: typeof r.user_id === 'string' ? r.user_id : '',
      sceneId: typeof r.sceneId === 'string' ? r.sceneId : '',
      sceneName: typeof r.sceneName === 'string' ? r.sceneName : '',
      enabled: Number(r.status ?? 0) === 1,
      appId: typeof r.appid === 'string' ? r.appid : '',
    }));
  } finally {
    db.close();
  }
}

export function buildSetParentControlSql(
  userId: string,
  sceneId: string,
  enabled: boolean,
): string {
  if (!sceneId.trim()) {
    throw new Error('缺少家长管控场景 ID');
  }
  const status = enabled ? 1 : 0;
  return [
    'BEGIN IMMEDIATE;',
    `UPDATE table_parent_control SET status = ${status} WHERE user_id = ${sqlQuoteString(userId)} AND sceneId = ${sqlQuoteString(sceneId)};`,
    'COMMIT;',
  ].join('\n');
}
