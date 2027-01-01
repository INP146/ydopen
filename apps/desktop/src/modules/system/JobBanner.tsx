import { AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { desktopApi } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Progress } from '../../components/ui/progress.js';
import { cn } from '../../lib/utils.js';
import type { SystemJob } from './useSystemJob.js';

export function JobBanner({
  job,
  onDismiss,
  action,
  hint,
}: {
  job: SystemJob;
  onDismiss: () => void;
  action?: ReactNode;
  /** 仅在任务进行中显示 */
  hint?: string;
}) {
  const running = job.status === 'running';
  const failed = job.status === 'failed';
  return (
    <div
      role={failed ? 'alert' : 'status'}
      className={cn(
        'flex flex-col gap-2.5 rounded-xl border px-5 py-3.5 text-xs',
        running && 'border-border/80 bg-card',
        failed && 'border-red-500/35 bg-red-500/[0.08]',
        job.status === 'done' && 'border-emerald-500/30 bg-emerald-500/[0.07]',
      )}
    >
      <div className="flex items-start gap-2.5">
        {running ? (
          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />
        ) : failed ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
        ) : (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        )}
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-foreground">
            {job.label}
            {failed ? '未完成' : job.status === 'done' ? '已完成' : ''}
          </div>
          <div className="mt-0.5 leading-relaxed break-words text-muted-foreground">
            {job.message}
            {running && hint && <span className="ml-1">{hint}</span>}
          </div>
        </div>
        {running && job.counter && (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {job.counter}
          </span>
        )}
        {running && job.kind === 'ota-download' && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void desktopApi().cancelOtaDownload()}
          >
            取消下载
          </Button>
        )}
        {!running && action}
        {!running && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭提示"
            onClick={onDismiss}
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      {running && <Progress value={job.percent} indicatorClassName="bg-sky-500 dark:bg-sky-400" />}
    </div>
  );
}
