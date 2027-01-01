import {
  isAbActiveSlotConfirmed,
  type AppSnapshot,
  type DeviceSystemOverview,
} from '../../../shared/ipc.js';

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

/** 「系统与备份」与「设备概览」共用，避免两处说法不一 */
export const NEXT_STEP_TEXT: Record<NextStepKind, [title: string, detail: string]> = {
  wireless: ['要备份或刷写，请改用 USB 连接', '无线连接下可以浏览备份和镜像，以及在电脑上升级母盘。'],
  connect: ['用 USB 连接词典笔', '取得控制权限后才能备份和刷写。电脑上的备份和镜像随时可以查看。'],
  'create-golden': ['下一步：创建原厂母盘', '母盘是刷回原厂系统的唯一依据，制作镜像也要用它。'],
  'link-golden': [
    '找不到原厂母盘',
    '词典笔已经在运行 Ydopen 系统，无法再导出母盘。请关联以前保存的备份。',
  ],
  'confirm-slot': [
    '当前系统还没有确认启动成功，暂时不能刷写',
    '请等词典笔进入主桌面，它会自动完成确认。如果一直没有变化，再到页面底部的“维护”中处理。',
  ],
  'build-image': ['下一步：制作镜像', '用原厂母盘制作一份 Ydopen 系统镜像，之后可以反复使用。'],
  flash: ['下一步：刷写镜像', '镜像会写入备用槽，当前系统保持不变，启动失败时会自动退回。'],
  'sync-standby': [
    '建议同步备用槽',
    '备用槽还是原厂系统。写入同样的镜像后，意外退回时也不会丢失控制权限。',
  ],
  'standby-unknown': ['当前系统正常', '没有读到备用槽的系统信息。'],
  ready: ['两个系统槽都已就绪', '任何一个启动失败，都可以退回另一个。'],
};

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

/** 备份与刷写只走 USB，无线会话不算取得控制权限 */
export function hasUsbControl(snapshot: AppSnapshot): boolean {
  return (
    snapshot.connection.transport !== 'wireless' &&
    Boolean(snapshot.agent.reachable || snapshot.root.authenticated)
  );
}

export function nextStepForSnapshot(snapshot: AppSnapshot): NextStepKind {
  return resolveNextStep({
    overview: snapshot.root.overview,
    isWireless: snapshot.connection.transport === 'wireless',
    hasControl: hasUsbControl(snapshot),
    goldenCount: snapshot.backups.filter((b) => b.isGoldenStock).length,
    imageCount: snapshot.derivedImages.length,
  });
}
