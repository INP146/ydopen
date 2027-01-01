import type { AppSnapshot } from '../../../shared/ipc.js';
import { nextStepForSnapshot, type NextStepKind } from '../system/nextStep.js';

export type OverviewNotice =
  | { kind: 'no-adb' }
  | { kind: 'disconnected' }
  | { kind: 'needs-root' }
  | { kind: 'unsupported' }
  | { kind: 'agent-offline' }
  | { kind: 'agent-sync' }
  | { kind: 'setup'; step: NextStepKind }
  | { kind: 'standby-sync' };

/**
 * 概览页顶部只显示一条提示，按“不处理就没法继续”的程度排序。
 * 没轮到的提示仍由顶栏胶囊显示。
 */
export function resolveOverviewNotice(
  snapshot: AppSnapshot,
  showStandbySyncPrompt: boolean,
): OverviewNotice | null {
  const { connection } = snapshot;
  switch (connection.mode) {
    case 'no-adb':
      return { kind: 'no-adb' };
    case 'disconnected':
      return { kind: 'disconnected' };
    case 'stock-needs-root':
    case 'hardened-needs-root':
      return { kind: 'needs-root' };
    case 'unsupported-firmware':
      return { kind: 'unsupported' };
    case 'hardened-agent-offline':
      return { kind: 'agent-offline' };
    default:
      break;
  }
  if (connection.agentNeedsHotSync) return { kind: 'agent-sync' };
  const step = nextStepForSnapshot(snapshot);
  if (connection.mode === 'stock-root-ready') return { kind: 'setup', step };
  // 已硬化的设备能正常使用，只有“同步备用槽”值得在首页提醒，且可以关闭
  return showStandbySyncPrompt && step === 'sync-standby' ? { kind: 'standby-sync' } : null;
}
