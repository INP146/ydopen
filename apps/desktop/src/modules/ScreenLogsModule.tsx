import {
  Download,
  FileText,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  AppSnapshot,
  DeviceLogReadResult,
  DeviceLogSource,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { LogViewer } from '../components/LogViewer.js';
import { Button } from '../components/ui/button.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
import { Input } from '../components/ui/input.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { cn } from '../lib/utils.js';

export interface ScreenLogsModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onNotice: (msg: string) => void;
}

export function ScreenLogsModule({
  snapshot,
  busyLabel,
  onRunAction,
  onNotice,
}: ScreenLogsModuleProps) {
  const [logSource, setLogSource] = useState<DeviceLogSource>('agent');
  const [selectedLogFile, setSelectedLogFile] = useState<string>('');
  const [logData, setLogData] = useState<DeviceLogReadResult | null>(null);
  const [logFilter, setLogFilter] = useState<string>('');
  const [logLoading, setLogLoading] = useState<boolean>(false);

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);

  const loadLog = useCallback(
    async (source: DeviceLogSource, fileName?: string) => {
      if (!hasControl) return;
      setLogLoading(true);
      try {
        const res = await desktopApi().readDeviceLog({
          source,
          fileName: source === 'miniapp' && fileName ? fileName : undefined,
          maxBytes: 65536,
        });
        setLogData(res);
        if (source === 'miniapp' && res.selectedFile) {
          setSelectedLogFile(res.selectedFile);
        }
      } catch {
        // Keep previous or empty view on transient disconnect
      } finally {
        setLogLoading(false);
      }
    },
    [hasControl],
  );

  useEffect(() => {
    if (hasControl) {
      void loadLog(
        logSource,
        logSource === 'miniapp' ? selectedLogFile || undefined : undefined,
      );
    }
  }, [hasControl, logSource, selectedLogFile, loadLog]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {/* 在线终端级日志查看器 */}
      <Card className="min-h-0 flex-1">
        <CardHeader>
          <div className="flex items-center gap-2.5">
            <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-foreground/80">
              <FileText className="size-3.5" />
            </div>
            <div>
              <CardTitle>设备端日志查看器</CardTitle>
              <CardDescription>按行尾部流式读取守护进程与 Falcon 小程序宿主日志</CardDescription>
            </div>
          </div>

          <Tabs
            value={logSource}
            onValueChange={(val) => setLogSource(val as DeviceLogSource)}
          >
            <TabsList>
              <TabsTrigger value="agent">ydopen-agent</TabsTrigger>
              <TabsTrigger value="sshd">sshd</TabsTrigger>
              <TabsTrigger value="adbd">adbd</TabsTrigger>
              <TabsTrigger value="miniapp">Falcon 宿主</TabsTrigger>
              <TabsTrigger value="ota">ota</TabsTrigger>
            </TabsList>
          </Tabs>
        </CardHeader>

        <CardContent className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {logSource === 'miniapp' &&
              (logData?.availableFiles.length ?? 0) > 0 && (
                <Select
                  value={selectedLogFile || logData?.selectedFile || ''}
                  onValueChange={setSelectedLogFile}
                >
                  <SelectTrigger className="w-56 font-mono">
                    <SelectValue placeholder="选择日志文件…" />
                  </SelectTrigger>
                  <SelectContent>
                    {logData?.availableFiles.map((f) => (
                      <SelectItem key={f} value={f} className="font-mono">
                        {f}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-8 font-mono"
                placeholder="按关键字过滤日志行（如 console.warn / [sshd] / error）…"
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
              />
            </div>

            <Button
              type="button"
              variant="outline"
              disabled={!hasControl || logLoading}
              onClick={() =>
                void loadLog(
                  logSource,
                  logSource === 'miniapp'
                    ? selectedLogFile || undefined
                    : undefined,
                )
              }
            >
              <RefreshCw className={cn(logLoading && 'animate-spin')} />
              {logLoading ? '读取中…' : '刷新'}
            </Button>

            {(logSource === 'agent' || logSource === 'sshd' || logSource === 'adbd') && (
              <Button
                type="button"
                variant="outline"
                disabled={
                  !hasControl ||
                  logLoading ||
                  Boolean(busyLabel) ||
                  !logData?.totalBytes
                }
                onClick={() => {
                  const clearTarget = logSource;
                  void onRunAction('清空设备日志', async () => {
                    const cleared = await desktopApi().clearDeviceLog(clearTarget);
                    setLogData(cleared);
                    const label =
                      clearTarget === 'agent'
                        ? 'ydopen-agent'
                        : clearTarget === 'sshd'
                          ? 'sshd'
                          : 'adbd';
                    onNotice(`已清空设备端 ${label} 日志`);
                  });
                }}
              >
                <Trash2 />
                清空
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              disabled={!logData?.content}
              onClick={() => {
                if (!logData?.content) return;
                void onRunAction('导出日志', async () => {
                  const name = logData.selectedFile || `ydopen-${logSource}.log`;
                  const saved = await desktopApi().exportDeviceLog(
                    logData.content,
                    name,
                  );
                  if (saved) onNotice(`日志已导出至 ${saved}`);
                });
              }}
            >
              <Download />
              导出 .log…
            </Button>
          </div>

          {!hasControl ? (
            <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
              连接词典笔后即可在线读取并导出设备运行日志
            </div>
          ) : (
            <LogViewer
              source={logSource}
              logData={logData}
              filterKeyword={logFilter}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
