import { describe, expect, it } from 'vitest';
import type { DeviceSystemOverview } from '../../../shared/ipc.js';
import { isActiveSlotSafe, resolveNextStep } from './nextStep.js';

const entry = (priority: number, triesRemaining: number) => ({
  priority,
  triesRemaining,
  successfulBoot: 0,
});
const confirmedAb = { crcValid: true, slotA: entry(15, 3), slotB: entry(14, 0), lastBoot: 0 };
const stockAb = { crcValid: false, slotA: entry(0, 0), slotB: entry(0, 0), lastBoot: null };

const overview = (patch: Record<string, unknown>) =>
  ({
    activeSlot: '_a',
    inactiveSlot: '_b',
    activeSlotHardened: true,
    inactiveSlotHardened: true,
    abState: confirmedAb,
    ...patch,
  }) as unknown as DeviceSystemOverview;
const step = (patch: Record<string, unknown>, goldenCount = 1, imageCount = 1) =>
  resolveNextStep({
    overview: overview(patch),
    isWireless: false,
    hasControl: true,
    goldenCount,
    imageCount,
  });

describe('resolveNextStep', () => {
  it('按原厂设备的初始化顺序推进', () => {
    const stock = { activeSlotHardened: false, inactiveSlotHardened: false, abState: stockAb };
    expect(step(stock, 0, 0)).toBe('create-golden');
    expect(step(stock, 1, 0)).toBe('build-image');
    expect(step(stock)).toBe('flash');
    expect(step({ inactiveSlotHardened: false })).toBe('sync-standby');
    expect(step({})).toBe('ready');
  });

  it('已硬化但没有母盘时提示关联，而不是从硬化槽新建', () => {
    expect(step({}, 0)).toBe('link-golden');
  });

  it('活动槽未固化时不引导刷写', () => {
    const abState = { ...confirmedAb, slotA: entry(15, 1) };
    expect(isActiveSlotSafe(overview({ abState }))).toBe(false);
    expect(step({ abState, inactiveSlotHardened: false })).toBe('confirm-slot');
  });

  it('备用槽状态未知时不声称已就绪', () => {
    expect(step({ inactiveSlotHardened: null })).toBe('standby-unknown');
  });

  it('无线与未连接优先于其他提示', () => {
    const base = { overview: overview({}), goldenCount: 0, imageCount: 0 };
    expect(resolveNextStep({ ...base, isWireless: true, hasControl: false })).toBe('wireless');
    expect(resolveNextStep({ ...base, isWireless: false, hasControl: false })).toBe('connect');
    expect(isActiveSlotSafe(null)).toBe(false);
  });
});
