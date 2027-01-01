import {
  YDOPEN_PROTOCOL_EPOCH,
  type AppSnapshot,
  type ServiceSummary,
} from '../../../shared/ipc.js';
import { formatBytes } from '../../api.js';
import { maskFingerprint, maskIp } from '../../lib/privacy.js';
import { formatUptime, type ToolboxModuleKey } from '../../navigation.js';
import { describeState, needsAttention, type ServiceTone } from '../services/serviceModel.js';
import { isActiveSlotSafe } from '../system/nextStep.js';

export type PanelAlert = { text: string; tone: 'warning' | 'danger' };

export interface SlotItem {
  slot: 'A' | 'B';
  active: boolean;
  confirmed: boolean;
  systemKind: 'ydopen' | 'stock' | 'unknown';
  systemLabel: string;
  recipeFull: string | null;
  device: string;
  priority: string;
  triesRemaining: string;
  needsSync: boolean;
}

export interface SlotsPanelData {
  kind: 'slots';
  key: 'slots';
  title: string;
  module: ToolboxModuleKey;
  alert: PanelAlert | null;
  slots: [SlotItem, SlotItem];
}

export interface ServiceItem {
  id: string;
  name: string;
  stateLabel: string;
  tone: ServiceTone;
  uptime: string | null;
  enabled: boolean;
  attention: boolean;
  title?: string;
}

export interface ServicesPanelData {
  kind: 'services';
  key: 'services';
  title: string;
  module: ToolboxModuleKey;
  alert: PanelAlert | null;
  agentReachable: boolean;
  items: ServiceItem[];
  hiddenCount: number;
}

export interface AppItem {
  appId: string;
  name: string;
  version: string | null;
  isCompanion: boolean;
  installed: boolean;
}

export interface AppsPanelData {
  kind: 'apps';
  key: 'apps';
  title: string;
  module: ToolboxModuleKey;
  alert: PanelAlert | null;
  items: AppItem[];
  hiddenCount: number;
  thirdPartyCount: number;
  systemCount: number;
}

export interface AccessPanelData {
  kind: 'access';
  key: 'access';
  title: string;
  module: ToolboxModuleKey;
  alert: PanelAlert | null;
  connected: boolean;
  transport: 'usb' | 'wireless' | null;
  pairedCurrent: boolean;
  pairedCount: number;
  wifiIps: Array<{ display: string; raw: string }>;
  hasAccessInfo: boolean;
  sshPort: number | null;
  sshKeysCount: number | null;
  adbKeysCount: number | null;
  hostFingerprint: { display: string; raw: string } | null;
}

export interface LibraryPanelData {
  kind: 'library';
  key: 'library';
  title: string;
  module: ToolboxModuleKey;
  alert: PanelAlert | null;
  goldenCount: number;
  latestGoldenOs: string | null;
  latestGoldenDay: string | null;
  imageCount: number;
  latestImageDesc: string | null;
  latestImageDay: string | null;
  dailyBackupCount: number;
  otaPackageCount: number;
  totalSizeText: string;
}

export interface RuntimeRow {
  key: string;
  label: string;
  value: string;
  badge?: string;
  tone?: 'warning' | 'muted';
}

export interface RuntimePanelData {
  kind: 'runtime';
  key: 'runtime';
  title: string;
  module: ToolboxModuleKey;
  alert: PanelAlert | null;
  rows: RuntimeRow[];
}

export type OverviewPanel =
  | SlotsPanelData
  | ServicesPanelData
  | AppsPanelData
  | AccessPanelData
  | LibraryPanelData
  | RuntimePanelData;

/** 服务与自装应用列表在概览卡片中的展示上限 */
const MAX_SERVICE_ITEMS = 5;
const MAX_THIRD_PARTY_APPS = 4;

function formatRecipe(id: string | null | undefined, rev: number | null | undefined) {
  return id ? `${id} r${rev ?? 1}` : null;
}

/** 当前运行系统的配方：Agent 上报优先，其次是 root 探测与免 root 探测 */
export function activeRecipeTag(snapshot: AppSnapshot): string | null {
  const { agent, root, connection } = snapshot;
  return (
    formatRecipe(agent.recipeId, agent.recipeRev) ??
    formatRecipe(root.overview?.release?.recipeId, root.overview?.release?.recipeRev) ??
    formatRecipe(connection.preRoot?.release?.recipeId, connection.preRoot?.release?.recipeRev)
  );
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '日期未知' : date.toLocaleDateString('zh-CN');
}

function latest<T extends { createdAt: string }>(items: T[]): T | null {
  return items.reduce<T | null>(
    (best, item) => (!best || item.createdAt > best.createdAt ? item : best),
    null,
  );
}

function slotsPanel(snapshot: AppSnapshot): SlotsPanelData | null {
  const overview = snapshot.root.overview;
  if (!overview) return null;
  const { abState, activeSlot } = overview;
  const safe = isActiveSlotSafe(overview);
  const activeRecipe = activeRecipeTag(snapshot);
  const standbyRecipe = formatRecipe(overview.inactiveSlotRecipeId, overview.inactiveSlotRecipeRev);
  const needsSync = Boolean(overview.activeSlotHardened && overview.inactiveSlotHardened === false);

  const buildSlot = (slot: 'A' | 'B'): SlotItem => {
    const isActive = (slot === 'A' && activeSlot === '_a') || (slot === 'B' && activeSlot === '_b');
    const hardened = isActive ? overview.activeSlotHardened : overview.inactiveSlotHardened;
    const recipe = isActive ? activeRecipe : standbyRecipe;
    const entry = slot === 'A' ? abState.slotA : abState.slotB;
    const systemKind: SlotItem['systemKind'] =
      hardened === true ? 'ydopen' : hardened === false ? 'stock' : 'unknown';
    const systemLabel =
      hardened === true
        ? (recipe ?? 'Ydopen')
        : hardened === false
          ? '原厂系统'
          : '未识别';

    return {
      slot,
      active: isActive,
      confirmed: isActive ? safe : true,
      systemKind,
      systemLabel,
      recipeFull: recipe,
      device: (isActive ? overview.activeRootDev : overview.inactiveRootDev).replace('/dev/', ''),
      priority: abState.crcValid ? String(entry.priority) : '—',
      triesRemaining: abState.crcValid ? String(entry.triesRemaining) : '—',
      needsSync: !isActive && needsSync,
    };
  };

  return {
    kind: 'slots',
    key: 'slots',
    title: 'A/B 系统槽',
    module: 'system',
    slots: [buildSlot('A'), buildSlot('B')],
    alert: !safe
      ? { text: '启动未确认', tone: 'warning' }
      : needsSync
        ? { text: '备用槽待同步', tone: 'warning' }
        : null,
  };
}

function toServiceItem(service: ServiceSummary): ServiceItem {
  const { label, tone } = describeState(service.state);
  return {
    id: service.id,
    name: service.name,
    stateLabel: label,
    tone,
    uptime: service.uptimeSec !== null ? formatUptime(service.uptimeSec) : null,
    enabled: service.enabled,
    attention: needsAttention(service),
    title: service.lastError ?? (service.pid !== null ? `PID ${service.pid}` : undefined),
  };
}

function servicesPanel(snapshot: AppSnapshot): ServicesPanelData {
  const { services, customServicesPaused, reachable } = snapshot.agent;
  const broken = services.filter(needsAttention);
  // 有问题的服务排在前面，确保不会被折叠
  const ordered = [...broken, ...services.filter((s) => !needsAttention(s))].map(toServiceItem);
  const items = ordered.slice(0, MAX_SERVICE_ITEMS);
  const hiddenCount = Math.max(0, ordered.length - items.length);

  return {
    kind: 'services',
    key: 'services',
    title: '系统服务',
    module: 'services',
    agentReachable: reachable,
    items,
    hiddenCount,
    alert:
      broken.length > 0
        ? { text: `${broken.length} 项异常`, tone: 'danger' }
        : customServicesPaused
          ? { text: '自定义服务已暂停', tone: 'warning' }
          : null,
  };
}

function appsPanel(snapshot: AppSnapshot): AppsPanelData {
  const { miniapp, installedApps, connection } = snapshot;
  const thirdParty = installedApps.filter((app) => !app.isSystemApp && !app.isCompanion);
  const systemCount = installedApps.filter((app) => app.isSystemApp).length;

  const companionItem: AppItem = {
    appId: miniapp.appId,
    name: 'Ydopen 面板',
    version: miniapp.installed ? (miniapp.version ?? '未知') : null,
    isCompanion: true,
    installed: miniapp.installed,
  };

  const shownThirdParty = thirdParty.slice(0, MAX_THIRD_PARTY_APPS).map<AppItem>((app) => ({
    appId: app.appId,
    name: app.appName,
    version: app.version,
    isCompanion: false,
    installed: true,
  }));

  return {
    kind: 'apps',
    key: 'apps',
    title: '笔端应用',
    module: 'apps',
    items: [companionItem, ...shownThirdParty],
    hiddenCount: Math.max(0, thirdParty.length - shownThirdParty.length),
    thirdPartyCount: thirdParty.length,
    systemCount,
    alert: connection.miniappNeedsSync ? { text: '面板可更新', tone: 'warning' } : null,
  };
}

function accessPanel(
  snapshot: AppSnapshot,
  connected: boolean,
  privacyMode: boolean,
): AccessPanelData {
  const { connection, agent } = snapshot;
  const paired = snapshot.config.wirelessDevices ?? [];
  const access = agent.access;

  return {
    kind: 'access',
    key: 'access',
    title: '网络与授权',
    module: 'access',
    alert: null,
    connected,
    transport: connected
      ? connection.transport === 'wireless'
        ? 'wireless'
        : 'usb'
      : null,
    pairedCurrent: Boolean(connection.serial && paired.some((d) => d.id === connection.serial)),
    pairedCount: paired.length,
    hasAccessInfo: Boolean(access),
    wifiIps: access
      ? access.ssh.wifiIps.map((ip) => ({ display: maskIp(ip, privacyMode), raw: ip }))
      : [],
    sshPort: access ? access.ssh.port : null,
    sshKeysCount: access ? access.ssh.authorizedKeysCount : null,
    adbKeysCount: access ? access.adb.authorizedKeysCount : null,
    hostFingerprint: access?.ssh.hostKeyFingerprint
      ? {
          display: maskFingerprint(access.ssh.hostKeyFingerprint, privacyMode),
          raw: access.ssh.hostKeyFingerprint,
        }
      : null,
  };
}

function libraryPanel(snapshot: AppSnapshot): LibraryPanelData {
  const { backups, derivedImages, otaPackages } = snapshot;
  const goldens = backups.filter((b) => b.isGoldenStock);
  const golden = latest(goldens);
  const image = latest(derivedImages);
  const totalBytes =
    backups.reduce((sum, b) => sum + b.totalBytes, 0) +
    derivedImages.reduce((sum, i) => sum + i.sizeBytes, 0) +
    otaPackages.reduce((sum, p) => sum + p.sizeBytes, 0);

  return {
    kind: 'library',
    key: 'library',
    title: '备份与镜像',
    module: 'system',
    goldenCount: goldens.length,
    latestGoldenOs: golden ? `OS ${golden.osVersion}` : null,
    latestGoldenDay: golden ? formatDay(golden.createdAt) : null,
    imageCount: derivedImages.length,
    latestImageDesc: image ? `OS ${image.osVersion} r${image.recipeRev}` : null,
    latestImageDay: image ? formatDay(image.createdAt) : null,
    dailyBackupCount: backups.length - goldens.length,
    otaPackageCount: otaPackages.length,
    totalSizeText: formatBytes(totalBytes),
    alert: golden ? null : { text: '缺少母盘', tone: 'warning' },
  };
}

function runtimePanel(snapshot: AppSnapshot): RuntimePanelData {
  const { agent, adb } = snapshot;
  const overview = snapshot.root.overview;
  const source =
    agent.runningFrom === 'rootfs-fallback'
      ? '保底版'
      : agent.runningFrom === 'custom'
        ? '自定义'
        : '热更版';

  const rows: RuntimeRow[] = [];
  if (agent.reachable) {
    rows.push(
      {
        key: 'agent',
        label: 'ydopen-agent',
        value: `v${agent.version ?? '未知'}`,
        badge: source,
      },
      {
        key: 'process',
        label: '进程状态',
        value: `PID ${agent.pid ?? '—'} · ${formatUptime(agent.uptimeSec)}`,
      },
      {
        key: 'epoch',
        label: '协议代际',
        value: `笔端 v${agent.protocolEpoch ?? '—'} / 电脑 v${YDOPEN_PROTOCOL_EPOCH}`,
      },
    );
  } else if (overview) {
    rows.push({
      key: 'agent',
      label: 'ydopen-agent',
      value: '未运行',
      tone: 'muted',
    });
  }

  if (overview) {
    if (overview.erofsImageBytes > 0) {
      rows.push({ key: 'image', label: '系统镜像', value: formatBytes(overview.erofsImageBytes) });
    }
    if (overview.buildTime) {
      rows.push({ key: 'build', label: '固件构建', value: overview.buildTime });
    }
  }

  rows.push({
    key: 'adb',
    label: '电脑 ADB',
    value: adb.ready ? (adb.version ?? '已就绪') : '未就绪',
    ...(adb.ready && adb.libusb ? { badge: 'libusb' } : {}),
    ...(adb.ready ? {} : { tone: 'warning' as const }),
  });

  return {
    kind: 'runtime',
    key: 'runtime',
    title: '运行环境',
    module: 'settings',
    rows,
    alert: null,
  };
}

/** 未取得控制权限时只列本机就能确定的三个面板 */
export function overviewPanels(snapshot: AppSnapshot, privacyMode: boolean): OverviewPanel[] {
  const connected = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  return [
    slotsPanel(snapshot),
    connected ? servicesPanel(snapshot) : null,
    connected ? appsPanel(snapshot) : null,
    libraryPanel(snapshot),
    accessPanel(snapshot, connected, privacyMode),
    runtimePanel(snapshot),
  ].filter((panel): panel is OverviewPanel => panel !== null);
}
