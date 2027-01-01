import { describe, expect, it } from 'vitest';
import type { AppSnapshot } from '../../../shared/ipc.js';
import { overviewPanels, type OverviewPanel } from './panels.js';

const entry = (priority: number, triesRemaining: number) => ({
  priority,
  triesRemaining,
  successfulBoot: 0,
});
const service = (name: string, state: string) => ({
  id: name,
  name,
  state,
  enabled: true,
  pid: null,
  uptimeSec: null,
  lastError: null,
});
const FINGERPRINT = 'SHA256:SyntheticFingerprintForTests';

const online = () =>
  ({
    config: { wirelessDevices: [] },
    adb: { ready: true, version: '1.0.41', libusb: true },
    connection: { mode: 'agent-online', transport: 'usb', serial: 'DEMO0001' },
    agent: {
      reachable: true,
      version: '0.1.0',
      recipeId: 'demo',
      recipeRev: 2,
      pid: 10,
      uptimeSec: 60,
      services: [service('甲', 'running')],
      customServicesPaused: null,
      access: {
        ssh: {
          wifiIps: ['192.0.2.10'],
          port: 22,
          hostKeyFingerprint: FINGERPRINT,
          authorizedKeysCount: 1,
        },
        adb: { authorizedKeysCount: 1 },
      },
    },
    root: {
      authenticated: true,
      overview: {
        activeSlot: '_a',
        inactiveSlot: '_b',
        activeRootDev: '/dev/demo-a',
        inactiveRootDev: '/dev/demo-b',
        activeSlotHardened: true,
        inactiveSlotHardened: true,
        erofsImageBytes: 1024,
        buildTime: null,
        abState: { crcValid: true, slotA: entry(15, 3), slotB: entry(14, 0), lastBoot: 0 },
      },
    },
    miniapp: { appId: 'panel', installed: true, version: '0.1.0' },
    installedApps: [],
    backups: [
      { isGoldenStock: true, osVersion: '4.61.0', createdAt: '2026-01-01', totalBytes: 1 },
    ],
    derivedImages: [],
    otaPackages: [],
  }) as unknown as AppSnapshot;

function findPanel<K extends OverviewPanel['kind']>(
  snapshot: AppSnapshot,
  kind: K,
  privacy = false,
): Extract<OverviewPanel, { kind: K }> {
  const found = overviewPanels(snapshot, privacy).find((p) => p.kind === kind);
  if (!found) throw new Error(`没有面板 ${kind}`);
  return found as Extract<OverviewPanel, { kind: K }>;
}

describe('overviewPanels', () => {
  it('取得控制权限后有六个面板，一切正常时都不标记', () => {
    const panels = overviewPanels(online(), false);
    expect(panels).toHaveLength(6);
    expect(panels.every((p) => p.alert === null)).toBe(true);
  });

  it('系统槽固定按 A、B 排列，从 B 槽启动时不互换', () => {
    const base = online();
    const overview = {
      ...base.root.overview!,
      activeSlot: '_b' as const,
      inactiveSlot: '_a' as const,
      activeRootDev: '/dev/demo-b',
      inactiveRootDev: '/dev/demo-a',
    };
    const slots = findPanel({ ...base, root: { ...base.root, overview } }, 'slots');
    expect(slots.slots.map((s) => s.slot)).toEqual(['A', 'B']);
    expect(slots.slots.map((s) => s.device)).toEqual(['demo-a', 'demo-b']);
    expect(slots.slots.map((s) => s.priority)).toEqual(['15', '14']);
    // lastBoot 仍指向 A，说明 B 还没确认
    expect(slots.slots[0].active).toBe(false);
    expect(slots.slots[1].active).toBe(true);
    expect(slots.slots[1].confirmed).toBe(false);
    expect(slots.slots[1].systemLabel).toBe('demo r2');
    expect(slots.slots[0].systemLabel).toBe('Ydopen');
    expect(slots.alert?.text).toBe('启动未确认');
  });

  it('服务很多时折叠，异常服务始终可见', () => {
    const base = online();
    const services = [
      ...Array.from({ length: 8 }, (_, i) => service(`服务${i}`, 'running')),
      service('出错的', 'failed'),
    ] as never;
    const p = findPanel({ ...base, agent: { ...base.agent, services } }, 'services');
    expect(p.items[0]?.name).toBe('出错的');
    expect(p.items).toHaveLength(5);
    expect(p.hiddenCount).toBe(4);
    expect(p.alert).toEqual({ text: '1 项异常', tone: 'danger' });
  });

  it('脱敏模式下显示内容不含 IP 与指纹', () => {
    const normal = findPanel(online(), 'access', false);
    const masked = findPanel(online(), 'access', true);
    expect(normal.wifiIps[0]?.display).toBe('192.0.2.10');
    expect(masked.wifiIps[0]?.display).not.toContain('192.0.2.10');
    expect(masked.hostFingerprint?.display).not.toContain(FINGERPRINT);
  });

  it('读不到网络状态时不声称未连接 Wi-Fi', () => {
    const base = online();
    const p = findPanel({ ...base, agent: { ...base.agent, access: null } }, 'access');
    expect(p.hasAccessInfo).toBe(false);
    expect(p.wifiIps).toHaveLength(0);
  });

  it('未连接时只有三个本机面板，并提示缺少母盘', () => {
    const base = online();
    const panels = overviewPanels(
      {
        ...base,
        agent: { ...base.agent, reachable: false, services: [], access: null },
        root: { ...base.root, authenticated: false, overview: null },
        backups: [],
      },
      false,
    );
    expect(panels.map((p) => p.key)).toEqual(['library', 'access', 'runtime']);
    expect(panels[0]?.alert?.text).toBe('缺少母盘');
  });
});
