import fs from 'node:fs';
import path from 'node:path';
import type {
  DesktopConfig,
  PairedWirelessDevice,
  PathsSummary,
  ThemeMode,
} from '../shared/ipc.js';

export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

function normalizeWirelessDevices(value: unknown): PairedWirelessDevice[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const out: PairedWirelessDevice[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<PairedWirelessDevice>;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const hostKeyPublic = typeof raw.hostKeyPublic === 'string' ? raw.hostKeyPublic.trim() : '';
    if (!id || !hostKeyPublic || seen.has(id)) continue;
    seen.add(id);
    const lastIps = Array.isArray(raw.lastIps)
      ? Array.from(
          new Set(
            raw.lastIps
              .filter((ip): ip is string => typeof ip === 'string')
              .map((ip) => ip.trim())
              .filter(Boolean),
          ),
        )
      : [];
    const port =
      typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535
        ? raw.port
        : 22;
    out.push({
      id,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id,
      lastIps,
      port,
      hostKeyPublic,
      hostKeyFingerprint:
        typeof raw.hostKeyFingerprint === 'string' && raw.hostKeyFingerprint.trim()
          ? raw.hostKeyFingerprint.trim()
          : null,
      pairedAt:
        typeof raw.pairedAt === 'string' && raw.pairedAt.trim()
          ? raw.pairedAt.trim()
          : new Date(0).toISOString(),
      lastConnectedAt:
        typeof raw.lastConnectedAt === 'string' && raw.lastConnectedAt.trim()
          ? raw.lastConnectedAt.trim()
          : null,
    });
  }
  return out;
}

export const DEFAULT_DESKTOP_CONFIG: DesktopConfig = {
  selectedSerial: null,
  customAdbPath: null,
  verifiedBackupDir: null,
  defaultBackupParentDir: null,
  themeMode: 'system',
  wirelessDevices: [],
};

export function readDesktopConfig(paths: PathsSummary): DesktopConfig {
  if (!fs.existsSync(paths.configFile)) {
    return { ...DEFAULT_DESKTOP_CONFIG };
  }
  const raw = JSON.parse(fs.readFileSync(paths.configFile, 'utf8')) as Partial<DesktopConfig>;
  return {
    selectedSerial: typeof raw.selectedSerial === 'string' && raw.selectedSerial.trim()
      ? raw.selectedSerial.trim()
      : null,
    customAdbPath: typeof raw.customAdbPath === 'string' && raw.customAdbPath.trim()
      ? raw.customAdbPath.trim()
      : null,
    verifiedBackupDir: typeof raw.verifiedBackupDir === 'string' && raw.verifiedBackupDir.trim()
      ? raw.verifiedBackupDir.trim()
      : null,
    defaultBackupParentDir:
      typeof raw.defaultBackupParentDir === 'string' && raw.defaultBackupParentDir.trim()
        ? raw.defaultBackupParentDir.trim()
        : null,
    themeMode: normalizeThemeMode(raw.themeMode),
    wirelessDevices: normalizeWirelessDevices(raw.wirelessDevices),
  };
}

export function writeDesktopConfig(paths: PathsSummary, next: DesktopConfig): DesktopConfig {
  fs.mkdirSync(path.dirname(paths.configFile), { recursive: true });
  const tmpFile = `${paths.configFile}.tmp-${process.pid}-${Date.now()}`;
  const normalized: DesktopConfig = {
    selectedSerial: next.selectedSerial?.trim() || null,
    customAdbPath: next.customAdbPath?.trim() || null,
    verifiedBackupDir: next.verifiedBackupDir?.trim() || null,
    defaultBackupParentDir: next.defaultBackupParentDir?.trim() || null,
    themeMode: normalizeThemeMode(next.themeMode),
    wirelessDevices: normalizeWirelessDevices(next.wirelessDevices),
  };
  fs.writeFileSync(tmpFile, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpFile, paths.configFile);
  return normalized;
}

export function updateDesktopConfig(
  paths: PathsSummary,
  patch: Partial<DesktopConfig>,
): DesktopConfig {
  const current = readDesktopConfig(paths);
  return writeDesktopConfig(paths, { ...current, ...patch });
}
