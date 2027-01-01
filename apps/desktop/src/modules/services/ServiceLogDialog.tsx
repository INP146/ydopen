import { Eraser, Pause, Play, RefreshCw, Search, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  ClearableDeviceLogSource,
  DeviceLogReadResult,
  ServiceSummary,
} from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { LogViewer } from '../../components/LogViewer.js';
import { Button } from '../../components/ui/button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog.js';
import { Input } from '../../components/ui/input.js';
import { cn } from '../../lib/utils.js';
import { logSourceForService } from './serviceModel.js';

const POLL_MS = 2_000;

export function ServiceLogDialog({
  service,
  onClose,
}: {
  service: ServiceSummary;
  onClose: () => void;
}) {
  const source: ClearableDeviceLogSource =
    logSourceForService(service) ?? `service:${service.id}`;
  const [log, setLog] = useState<DeviceLogReadResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState(false);

  const loadOnce = useCallback(async () => {
    setLoading(true);
    try {
      const next = await desktopApi().readDeviceLog({ source, maxBytes: 65_536 });
      setLog(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [source]);

  useEffect(() => {
    let timer = 0;
    let cancelled = false;
    const poll = async () => {
      try {
        const next = await desktopApi().readDeviceLog({ source, maxBytes: 65_536 });
        if (cancelled) return;
        setLog(next);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      }
      if (!cancelled && !paused) {
        timer = window.setTimeout(() => void poll(), POLL_MS);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source, paused]);

  async function clear() {
    try {
      setLog(await desktopApi().clearDeviceLog(source));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[78vh] max-w-4xl flex-col gap-0 overflow-hidden p-0">
        {/* 顶栏 */}
        <div className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5 pr-12">
          <div className="flex min-w-0 items-center gap-2.5">
            <DialogTitle className="truncate text-[14px] font-semibold">
              「{service.name}」日志
            </DialogTitle>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground/90">
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  paused ? 'bg-zinc-400 dark:bg-zinc-500' : 'bg-emerald-500',
                )}
              />
              {paused ? '已暂停刷新' : '每 2 秒自动更新'}
            </span>
          </div>
          <DialogDescription className="sr-only">
            查看服务运行日志
          </DialogDescription>
        </div>

        {/* 搜索与控制工具条 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-5 py-2">
          <div className="relative flex w-full max-w-xs items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(ev) => setKeyword(ev.target.value)}
              placeholder="过滤关键字..."
              className="h-7 pl-8 pr-7 text-xs"
            />
            {keyword && (
              <button
                type="button"
                className="absolute right-2 text-muted-foreground hover:text-foreground"
                onClick={() => setKeyword('')}
                aria-label="清除搜索"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setPaused((prev) => !prev)}
            >
              {paused ? <Play className="size-3" /> : <Pause className="size-3" />}
              {paused ? '继续刷新' : '暂停'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={loading}
              onClick={() => void loadOnce()}
            >
              <RefreshCw className={cn('size-3', loading && 'animate-spin')} />
              刷新
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!log?.totalBytes}
              onClick={() => void clear()}
            >
              <Eraser className="size-3" />
              清空
            </Button>
          </div>
        </div>

        {/* 日志区 */}
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden p-4">
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 break-words">读取失败：{error}</span>
            </div>
          )}
          <LogViewer source={source} logData={log} filterKeyword={keyword} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
