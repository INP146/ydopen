import { describe, expect, it } from 'vitest';
import type { AppSnapshot, DeviceConnectionMode } from '../../../shared/ipc.js';
import { resolveOverviewNotice } from './notice.js';

const entry = (priority: number, triesRemaining: number) => ({
  priority,
  triesRemaining,
  successfulBoot: 0,
});

function snapshot(
  mode: DeviceConnectionMode,
  options: { agentNeedsHotSync?: boolean; goldens?: number; wireless?: boolean } = {},
): AppSnapshot {
  const hardened = mode === 'agent-online';
  return {
    connection: {
      mode,
      transport: options.wireless ? 'wireless' : 'usb',
      agentNeedsHotSync: options.agentNeedsHotSync ?? false,
    },
    agent: { reachable: hardened },
    root: {
      authenticated: true,
      overview: {
        activeSlot: '_a',
        inactiveSlot: '_b',
        activeSlotHardened: hardened,
        inactiveSlotHardened: false,
        abState: hardened
          ? { crcValid: true, slotA: entry(15, 3), slotB: entry(14, 0), lastBoot: 0 }
          : { crcValid: false, slotA: entry(0, 0), slotB: entry(0, 0), lastBoot: null },
      },
    },
    backups: Array.from({ length: options.goldens ?? 1 }, () => ({ isGoldenStock: true })),
    derivedImages: [{}],
  } as unknown as AppSnapshot;
}

describe('resolveOverviewNotice', () => {
  it('连接问题优先，不与备用槽提示同时出现', () => {
    expect(resolveOverviewNotice(snapshot('no-adb'), true)).toEqual({ kind: 'no-adb' });
    expect(resolveOverviewNotice(snapshot('stock-needs-root'), true)).toEqual({
      kind: 'needs-root',
    });
    expect(
      resolveOverviewNotice(snapshot('agent-online', { agentNeedsHotSync: true }), true),
    ).toEqual({ kind: 'agent-sync' });
  });

  it('原厂设备的引导与「系统与备份」的下一步一致', () => {
    expect(resolveOverviewNotice(snapshot('stock-root-ready', { goldens: 0 }), false)).toEqual({
      kind: 'setup',
      step: 'create-golden',
    });
    expect(resolveOverviewNotice(snapshot('stock-root-ready'), false)).toEqual({
      kind: 'setup',
      step: 'flash',
    });
  });

  it('同步备用槽可以关闭，且只在现在就能做时提示', () => {
    expect(resolveOverviewNotice(snapshot('agent-online'), true)).toEqual({
      kind: 'standby-sync',
    });
    expect(resolveOverviewNotice(snapshot('agent-online'), false)).toBeNull();
    expect(resolveOverviewNotice(snapshot('agent-online', { wireless: true }), true)).toBeNull();
    expect(resolveOverviewNotice(snapshot('agent-online', { goldens: 0 }), true)).toBeNull();
  });
});
