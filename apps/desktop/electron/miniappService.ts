import fs from 'node:fs';
import path from 'node:path';
import {
  SERVICE_APP_GUARD,
  type InstalledMiniappSummary,
  type ServiceSummary,
} from '../shared/ipc.js';
import type { AdbClient } from './adbClient.js';

export const YDOPEN_MINIAPP_ID = '8009000000000002';
export const APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH = '/userdata/.disable_app_whitelist_clean';
export const MINIAPP_PKG_ROOT = '/userdisk/secondary/miniapp/data/mini_app/pkg';

export function assertValidAmrArchive(amrPath: string): string {
  const resolved = path.resolve(amrPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`未找到 AMR 应用包：${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile() || stat.size < 22) {
    throw new Error(`文件不是有效的 AMR (ZIP) 包：${resolved}`);
  }
  const header = Buffer.alloc(4);
  const fd = fs.openSync(resolved, 'r');
  try {
    fs.readSync(fd, header, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  // ZIP local file header magic `PK\x03\x04`
  if (header.readUInt32LE(0) !== 0x04034b50) {
    throw new Error(`应用包不是有效的 AMR (ZIP) 格式：${resolved}`);
  }
  return resolved;
}

export function resolveCompanionMiniappAmr(customPath?: string): string {
  const candidates: string[] = [];
  if (customPath) {
    candidates.push(path.resolve(customPath));
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'miniapp', 'ydopen-miniapp.amr'));
  }
  candidates.push(path.resolve(import.meta.dirname, '..', 'resources', 'miniapp', 'ydopen-miniapp.amr'));
  candidates.push(
    path.resolve(import.meta.dirname, '..', '..', 'resources', 'miniapp', 'ydopen-miniapp.amr'),
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return assertValidAmrArchive(candidate);
    }
  }

  throw new Error('未找到 ydopen-miniapp.amr；请先运行 npm run build:miniapp。');
}

export function parseMiniappCliSuccess(output: string): { appId: string | null } {
  const jsonMatches = output.match(/\{[^\n]*"ret"\s*:[^\n]*\}/g);
  if (!jsonMatches || jsonMatches.length === 0) {
    throw new Error(`miniapp_cli 未返回 JSON 状态：${output.trim().slice(0, 200)}`);
  }
  let detectedAppId: string | null = null;
  for (const snippet of jsonMatches) {
    const parsed = JSON.parse(snippet) as { ret?: number; msg?: string; appid?: string };
    if (parsed.ret !== 0) {
      throw new Error(
        `miniapp_cli 返回错误（ret=${parsed.ret ?? 'unknown'}${parsed.msg ? `: ${parsed.msg}` : ''}）`,
      );
    }
    if (typeof parsed.appid === 'string' && parsed.appid.trim()) {
      detectedAppId = parsed.appid.trim();
    }
  }
  return { appId: detectedAppId };
}

export function assertMiniappCliSuccess(output: string): void {
  parseMiniappCliSuccess(output);
}

export function assertSafeMiniappId(appId: string): string {
  const trimmed = appId.trim();
  if (!trimmed || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    throw new Error(`无效的 miniapp appId：${appId}`);
  }
  return trimmed;
}

export async function installMiniappAmrViaAdb(
  adb: AdbClient,
  serial: string,
  amrLocalPath: string,
  options?: { launchAfterInstall?: boolean; fallbackAppId?: string },
): Promise<{ appId: string | null }> {
  const identity = await adb.identity(serial);
  if (!identity.includes('uid=0(root)')) {
    throw new Error('安装 miniapp 前需要先具备 root 权限');
  }

  const validatedAmr = assertValidAmrArchive(amrLocalPath);
  const remoteStageAmr = `/userdisk/ydopen/stage/install-${Date.now()}.amr`;

  await adb.shell(serial, 'mkdir -p /userdisk/ydopen/stage', 10_000);
  await adb.push(serial, validatedAmr, remoteStageAmr, 30_000);
  let installedAppId: string | null = null;
  try {
    const out = await adb.shell(serial, `/usr/bin/miniapp_cli install ${remoteStageAmr}`, 30_000);
    const parsed = parseMiniappCliSuccess(out);
    installedAppId = parsed.appId ?? options?.fallbackAppId ?? null;
  } finally {
    await adb.shell(serial, `rm -f ${remoteStageAmr}`, 10_000).catch(() => undefined);
  }

  if (options?.launchAfterInstall !== false && installedAppId) {
    await launchMiniappByIdViaAdb(adb, serial, installedAppId);
  }
  return { appId: installedAppId };
}

export async function launchMiniappByIdViaAdb(
  adb: AdbClient,
  serial: string,
  appId: string,
): Promise<void> {
  const safeId = assertSafeMiniappId(appId);
  const identity = await adb.identity(serial);
  if (!identity.includes('uid=0(root)')) {
    throw new Error('启动 miniapp 前需要先具备 root 权限');
  }
  // Note: pass `index` directly without `--index` (known miniapp_cli help text bug on X8).
  const out = await adb.shell(
    serial,
    `hal-screen on >/dev/null 2>&1 || true; /usr/bin/miniapp_cli start ${safeId} index`,
    20_000,
  );
  assertMiniappCliSuccess(out);
}

export async function uninstallMiniappByIdViaAdb(
  adb: AdbClient,
  serial: string,
  appId: string,
): Promise<void> {
  const safeId = assertSafeMiniappId(appId);
  const identity = await adb.identity(serial);
  if (!identity.includes('uid=0(root)')) {
    throw new Error('卸载 miniapp 前需要先具备 root 权限');
  }
  const out = await adb.shell(
    serial,
    `/usr/bin/miniapp_cli uninstall ${safeId}`,
    20_000,
  );
  assertMiniappCliSuccess(out);
}

export async function listInstalledMiniappsViaAdb(
  adb: AdbClient,
  serial: string,
): Promise<InstalledMiniappSummary[]> {
  const script = [
    'for d in /userdisk/secondary/miniapp/data/mini_app/pkg/*; do',
    '  [ -d "$d" ] || continue',
    '  m=""',
    '  if [ -f "$d/a/manifest.json" ]; then m="$d/a/manifest.json"; elif [ -f "$d/b/manifest.json" ]; then m="$d/b/manifest.json"; fi',
    '  [ -n "$m" ] || continue',
    '  echo "===YDOPEN_APP_MANIFEST:$(basename "$d")==="',
    '  cat "$m"',
    '  echo ""',
    'done',
  ].join('\n');
  const raw = await adb.shell(serial, script, 15_000).catch(() => '');
  const apps: InstalledMiniappSummary[] = [];
  const blocks = raw.split(/===YDOPEN_APP_MANIFEST:([^=\r\n]+)===/);
  for (let i = 1; i + 1 < blocks.length; i += 2) {
    const dirId = (blocks[i] ?? '').trim();
    const body = (blocks[i + 1] ?? '').trim();
    if (!body.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(body) as {
        appid?: string;
        appName?: string;
        version?: string;
        props?: { supportUnInstall?: boolean };
      };
      const appId = typeof parsed.appid === 'string' && parsed.appid.trim() ? parsed.appid.trim() : dirId;
      const appName =
        typeof parsed.appName === 'string' && parsed.appName.trim() ? parsed.appName.trim() : 'Unknown';
      const version =
        typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0';
      const supportUninstall =
        typeof parsed.props?.supportUnInstall === 'boolean'
          ? parsed.props.supportUnInstall
          : appId.startsWith('8009');
      apps.push({
        appId,
        appName,
        version,
        supportUninstall,
        isSystemApp: !supportUninstall,
        isCompanion: appId === YDOPEN_MINIAPP_ID,
      });
    } catch {
      // Skip malformed manifest
    }
  }
  apps.sort((a, b) => a.appId.localeCompare(b.appId));
  return apps;
}

export async function installCompanionMiniapp(
  adb: AdbClient,
  serial: string,
  options?: { launchAfterInstall?: boolean; customAmrPath?: string },
): Promise<void> {
  const amrLocalPath = resolveCompanionMiniappAmr(options?.customAmrPath);
  await installMiniappAmrViaAdb(adb, serial, amrLocalPath, {
    launchAfterInstall: options?.launchAfterInstall,
    fallbackAppId: YDOPEN_MINIAPP_ID,
  });
}

export async function launchCompanionMiniapp(adb: AdbClient, serial: string): Promise<void> {
  await launchMiniappByIdViaAdb(adb, serial, YDOPEN_MINIAPP_ID);
}

export async function uninstallCompanionMiniapp(adb: AdbClient, serial: string): Promise<void> {
  await uninstallMiniappByIdViaAdb(adb, serial, YDOPEN_MINIAPP_ID);
}

/** 没有 Agent 时直接看标记文件；此时不存在开机对账，`enabled` 与 `active` 相同。 */
export async function probeAppGuardViaAdb(
  adb: AdbClient,
  serial: string,
): Promise<ServiceSummary> {
  const raw = await adb
    .shell(
      serial,
      `if [ -f ${APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH} ]; then echo "PRESENT"; else echo "ABSENT"; fi`,
      10_000,
    )
    .catch(() => '');
  const flagPresent = raw.includes('PRESENT');
  return {
    id: SERVICE_APP_GUARD,
    kind: 'builtin',
    name: '自制应用防清退',
    description: '阻止原厂桌面联网后静默卸载自制应用',
    enabled: flagPresent,
    active: flagPresent,
    state: flagPresent ? 'running' : 'stopped',
    pid: null,
    uptimeSec: null,
    detail: null,
    lastError: null,
    restarts: 0,
    lastExit: null,
    needsRestart: false,
  };
}

export async function setAppGuardViaAdb(
  adb: AdbClient,
  serial: string,
  active: boolean,
): Promise<ServiceSummary> {
  const identity = await adb.identity(serial);
  if (!identity.includes('uid=0(root)')) {
    throw new Error('修改防清退标记文件前需要先具备 root 权限');
  }
  const cmd = active
    ? `printf '1\\n' > ${APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH} && chmod 644 ${APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH}`
    : `rm -f ${APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH}`;
  await adb.shell(serial, cmd, 10_000);
  return probeAppGuardViaAdb(adb, serial);
}

function sanitizeManifestRelativePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (!trimmed || trimmed.startsWith('/')) return null;
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
    return null;
  }
  return segments.join('/');
}

/**
 * 按 X8 桌面主题优先级提取 manifest.json 中的候选图标相对路径（已防路径穿越与去重）。
 */
export function resolveManifestIconCandidates(manifest: unknown): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (raw: unknown) => {
    const safe = sanitizeManifestRelativePath(raw);
    if (safe && !seen.has(safe)) {
      seen.add(safe);
      ordered.push(safe);
    }
  };

  if (manifest && typeof manifest === 'object') {
    const obj = manifest as {
      icon?: unknown;
      props?: { Icons?: Record<string, unknown> };
    };
    const icons = obj.props?.Icons;
    if (icons && typeof icons === 'object') {
      // 优先选择 X8 / Y02-1 高清主题图标，再尝试其他主题
      for (const preferredKey of ['theme-y02-1', 'theme-y18', 'theme-y08', 'theme-hermes-plus']) {
        if (preferredKey in icons) {
          push(icons[preferredKey]);
        }
      }
      for (const val of Object.values(icons)) {
        push(val);
      }
    }
    push(obj.icon);
  }

  push('app_icon.png');
  return ordered;
}

/** 根据文件魔数识别常见图标格式（PNG / JPEG / WebP），不匹配则返回 null */
export function detectImageMimeFromBuffer(buf: Buffer): string | null {
  if (buf.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}
