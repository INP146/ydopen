import { isAbActiveSlotConfirmed, type DeviceSystemOverview } from '../../../shared/ipc.js';

export type NextStepKind =
  | 'wireless'
  | 'connect'
  | 'create-golden'
  | 'link-golden'
  | 'confirm-slot'
  | 'build-image'
  | 'flash'
  | 'sync-standby'
  | 'standby-unknown'
  | 'ready';

export interface NextStepInput {
  overview: DeviceSystemOverview | null | undefined;
  isWireless: boolean;
  hasControl: boolean;
  goldenCount: number;
  imageCount: number;
}

/** 活动槽已固化，或从未做过 A/B 切换的原厂 `misc`（全零且无 CRC），才允许覆写对侧闲置槽 */
export function isActiveSlotSafe(overview: DeviceSystemOverview | null | undefined): boolean {
  if (!overview) return false;
  const { abState } = overview;
  const uninitializedStockMisc =
    !overview.activeSlotHardened &&
    !abState.crcValid &&
    abState.slotA.priority === 0 &&
    abState.slotB.priority === 0;
  return uninitializedStockMisc || isAbActiveSlotConfirmed(overview.activeSlot, abState);
}

export function resolveNextStep(input: NextStepInput): NextStepKind {
  const { overview } = input;
  if (input.isWireless) return 'wireless';
  if (!input.hasControl || !overview) return 'connect';
  // 已硬化的活动槽导不出原厂母盘，只能关联以前的备份
  if (input.goldenCount === 0) {
    return overview.activeSlotHardened ? 'link-golden' : 'create-golden';
  }
  if (!isActiveSlotSafe(overview)) return 'confirm-slot';
  if (input.imageCount === 0) return 'build-image';
  if (!overview.activeSlotHardened) return 'flash';
  if (overview.inactiveSlotHardened === false) return 'sync-standby';
  return overview.inactiveSlotHardened ? 'ready' : 'standby-unknown';
}
