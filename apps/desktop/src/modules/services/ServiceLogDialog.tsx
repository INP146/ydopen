import { Eraser } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DeviceLogReadResult, ServiceLogSource, ServiceSummary } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { LogViewer } from '../../components/LogViewer.js';
import { Button } from '../../components/ui/button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog.js';

const POLL_MS = 2_000;

export function ServiceLogDialog({
  service,
  onClose,
}: {
  service: ServiceSummary;
  onClose: () => void;
}) {
  const source: ServiceLogSource = `service:${service.id}`;
  const [log, setLog] = useState<DeviceLogReadResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let timer = 0;
    let cancelled = false;
    const load = async () => {
      try {
        const next = await desktopApi().readDeviceLog({ source, maxBytes: 65_536 });
        if (cancelled) return;
        setLog(next);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      }
      timer = window.setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source]);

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
      <DialogContent className="h-[76vh] max-w-4xl gap-3 p-5">
        <div className="flex items-end justify-between gap-4 pr-10">
          <div className="flex flex-col gap-1">
            <DialogTitle>「{service.name}」的日志</DialogTitle>
            <DialogDescription>
              {error ? `读取失败：${error}` : '程序的标准输出和错误输出，每 2 秒更新'}
            </DialogDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!log?.totalBytes}
            onClick={() => void clear()}
          >
            <Eraser />
            清空
          </Button>
        </div>
        <LogViewer source={source} logData={log} filterKeyword="" />
      </DialogContent>
    </Dialog>
  );
}
