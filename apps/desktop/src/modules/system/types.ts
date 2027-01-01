import type { AppSnapshot } from '../../../shared/ipc.js';
import type { RunSystemJob } from './useSystemJob.js';

export interface SystemActionProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  /** USB 在线且具备底层控制权限（无线模式恒为 false） */
  hasControl: boolean;
  /** 短操作：只占用忙碌状态，出错弹提示 */
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  /** 长任务：进度与结果显示在任务条里 */
  onRunJob: RunSystemJob;
  onRefresh: () => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}
