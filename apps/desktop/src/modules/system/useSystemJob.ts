import { useCallback, useEffect, useState } from 'react';
import { desktopApi, formatBytes } from '../../api.js';

export type SystemJobKind = 'backup' | 'derive' | 'flash' | 'ota-download' | 'ota-synthesize';

export interface SystemJob {
  kind: SystemJobKind;
  label: string;
  status: 'running' | 'done' | 'failed';
  message: string;
  percent: number;
  counter: string | null;
}

/** `fn` 返回成功说明；抛出的错误会留在任务条里 */
export type RunSystemJob = (
  kind: SystemJobKind,
  label: string,
  fn: () => Promise<string>,
) => Promise<void>;

function ratio(done: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
}

/**
 * 系统与备份的长任务状态。挂在 App 上，关闭弹层或切换模块后进度与结果仍然保留。
 */
export function useSystemJob(
  runAction: (label: string, fn: () => Promise<void>) => Promise<void>,
  onNotice: (msg: string) => void,
): { job: SystemJob | null; runJob: RunSystemJob; dismissJob: () => void } {
  const [job, setJob] = useState<SystemJob | null>(null);

  useEffect(() => {
    const patch = (
      kinds: SystemJobKind[],
      next: Pick<SystemJob, 'message' | 'percent' | 'counter'>,
    ) =>
      setJob((prev) =>
        prev?.status === 'running' && kinds.includes(prev.kind) ? { ...prev, ...next } : prev,
      );
    const api = desktopApi();
    const unsubs = [
      api.onBackupProgress((ev) =>
        patch(['backup'], {
          message: ev.message,
          percent: ratio(ev.completedBytes, ev.totalBytes),
          counter: `${ev.completedEntries}/${ev.totalEntries} 项 · ${formatBytes(ev.completedBytes)} / ${formatBytes(ev.totalBytes)}`,
        }),
      ),
      api.onHardPersistenceProgress((ev) =>
        patch(['derive', 'flash'], {
          message: ev.message,
          percent: ratio(ev.stepIndex, ev.totalSteps),
          counter: `步骤 ${ev.stepIndex}/${ev.totalSteps}`,
        }),
      ),
      api.onOtaDownloadProgress((ev) =>
        patch(['ota-download'], {
          message: ev.phase === 'downloading' ? '正在下载更新包…' : '正在核验更新包…',
          percent: ratio(ev.receivedBytes, ev.totalBytes),
          counter: `${formatBytes(ev.receivedBytes)} / ${formatBytes(ev.totalBytes)}`,
        }),
      ),
      api.onOtaSynthesisProgress((ev) =>
        patch(['ota-synthesize'], {
          message: ev.message,
          percent: ratio(ev.stepIndex, ev.totalSteps),
          counter: `步骤 ${ev.stepIndex}/${ev.totalSteps}`,
        }),
      ),
    ];
    return () => unsubs.forEach((unsub) => unsub());
  }, []);

  const runJob = useCallback<RunSystemJob>(
    (kind, label, fn) =>
      runAction(label, async () => {
        setJob({ kind, label, status: 'running', message: '正在准备…', percent: 0, counter: null });
        try {
          const message = await fn();
          setJob({ kind, label, status: 'done', message, percent: 100, counter: null });
          onNotice(`${label}已完成`);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setJob((prev) => ({
            kind,
            label,
            status: 'failed',
            message,
            percent: prev?.percent ?? 0,
            counter: prev?.counter ?? null,
          }));
          throw err;
        }
      }),
    [runAction, onNotice],
  );

  const dismissJob = useCallback(() => setJob(null), []);
  return { job, runJob, dismissJob };
}
