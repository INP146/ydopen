import type { AppSnapshot, DeviceConnectionMode } from '../shared/ipc.js';

export type ToolboxModuleKey =
  | 'overview'
  | 'apps'
  | 'files'
  | 'photos'
  | 'wordbook'
  | 'classnotes'
  | 'reciter'
  | 'stockconfig'
  | 'services'
  | 'access'
  | 'debug'
  | 'system'
  | 'settings';

export interface ConnectionBadgeDescriptor {
  label: string;
  tone: 'ok' | 'warn' | 'danger' | 'muted';
  detail: string;
}

export function describeConnectionBadge(
  snapshot: AppSnapshot | null,
  autoConnecting: boolean,
): ConnectionBadgeDescriptor {
  if (!snapshot) {
    return { label: '正在加载…', tone: 'muted', detail: '正在读取桌面端环境状态' };
  }
  if (autoConnecting) {
    return {
      label: '正在自动接入…',
      tone: 'warn',
      detail: '正在通过 USB 自动验证权限与探测分区状态',
    };
  }

  const mode: DeviceConnectionMode = snapshot.connection.mode;
  switch (mode) {
    case 'agent-online': {
      const fallbackTag =
        snapshot.agent.runningFrom === 'rootfs-fallback' ? ' · 保底版' : '';
      if (snapshot.connection.transport === 'wireless') {
        return {
          label: `无线在线 · v${snapshot.agent.version ?? '0.1.0'}${fallbackTag}`,
          tone: 'ok',
          detail: '已通过 OpenSSH 本地端口转发隧道连接 ydopen-agent (127.0.0.1:19461)',
        };
      }
      return {
        label: `Agent v${snapshot.agent.version ?? '0.1.0'} 在线${fallbackTag}`,
        tone: 'ok',
        detail: '已通过 USB 回环连接 ydopen-agent (127.0.0.1:19461)',
      };
    }
    case 'stock-root-ready':
      return {
        label: 'ADB root 模式（原厂）',
        tone: 'warn',
        detail: '已检测到原厂 ADB root (uid=0) 权限，可前往系统与备份初始化',
      };
    case 'hardened-agent-offline':
      return {
        label: 'ydopen-adbd 维护模式',
        tone: 'warn',
        detail: '已通过 ydopen-adbd root 连上设备，但 ydopen-agent 离线，可一键热修复或直接使用刷写台',
      };
    case 'stock-needs-root':
      return {
        label: '等待 ADB root',
        tone: 'warn',
        detail: '已识别受支持的原厂固件，请先通过合法途径获取原厂 ADB root (uid=0) 权限',
      };
    case 'hardened-needs-root':
      return {
        label: '等待 ADB root',
        tone: 'warn',
        detail: '检测到硬化系统但 Agent 与 ydopen-adbd 均未就绪，等待设备具备 ADB root (uid=0) 权限',
      };
    case 'unsupported-firmware':
      return {
        label: '固件待适配',
        tone: 'danger',
        detail:
          snapshot.connection.preRoot?.unsupportedReason ??
          '当前硬件或固件版本尚未纳入默认适配范围',
      };
    case 'adb-not-ready':
      return {
        label: `ADB ${snapshot.connection.adbState ?? '未就绪'}`,
        tone: 'warn',
        detail: '检测到 USB 设备但 ADB 会话尚未就绪',
      };
    case 'no-adb':
      return {
        label: 'ADB 工具未就绪',
        tone: 'warn',
        detail: '主机尚未准备好 platform-tools (adb)',
      };
    case 'disconnected':
    default:
      return {
        label: '未连接',
        tone: 'muted',
        detail: '请使用 USB 数据线连接有道词典笔并开启 ADB',
      };
  }
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${seconds % 60}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}
