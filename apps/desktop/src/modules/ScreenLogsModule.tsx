import { Download, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  AppSnapshot,
  DeviceLogReadResult,
  DeviceLogSource,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { LogViewer } from '../components/LogViewer.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { Input } from '../components/ui/input.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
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
    <div className="flex min-h-0 flex-1 flex-col">
      <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* 顶栏：对称 py-3.5，无多余图标方块 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h2 className="text-[14px] font-semibold tracking-tight text-foreground">设备日志</h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  hasControl ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500',
                )}
              />
              {hasControl ? '实时读取' : '未连接'}
            </span>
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
        </div>

        {/* 过滤与操作工具条 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-muted/20 px-5 py-2.5">
          {logSource === 'miniapp' &&
            (logData?.availableFiles.length ?? 0) > 0 && (
              <Select
                value={selectedLogFile || logData?.selectedFile || ''}
                onValueChange={setSelectedLogFile}
              >
                <SelectTrigger className="h-7 w-56 font-mono text-xs">
                  <SelectValue placeholder="选择日志文件…" />
                </SelectTrigger>
                <SelectContent>
                  {logData?.availableFiles.map((f) => (
                    <SelectItem key={f} value={f} className="font-mono text-xs">
                      {f}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

          <div className="relative flex min-w-[220px] flex-1 items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
            <Input
              className="h-7 pl-8 pr-7 font-mono text-xs"
              placeholder="按关键字过滤日志行（如 console.warn / [sshd] / error）…"
              value={logFilter}
              onChange={(e) => setLogFilter(e.target.value)}
            />
            {logFilter && (
              <button
                type="button"
                className="absolute right-2 text-muted-foreground hover:text-foreground"
                onClick={() => setLogFilter('')}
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
              size="sm"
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
              <Download className="size-3.5" />
              导出 .log…
            </Button>

            {(logSource === 'agent' || logSource === 'sshd' || logSource === 'adbd') && (
              <Button
                type="button"
                variant="outline"
                size="sm"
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
                <Trash2 className="size-3.5" />
                清空
              </Button>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={!hasControl || logLoading}
                  aria-label="刷新日志"
                  onClick={() =>
                    void loadLog(
                      logSource,
                      logSource === 'miniapp'
                        ? selectedLogFile || undefined
                        : undefined,
                    )
                  }
                >
                  <RefreshCw className={cn('size-3.5', logLoading && 'animate-spin')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>刷新日志</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* 日志主体 */}
        <div className="flex min-h-0 flex-1 flex-col p-4">
          {!hasControl ? (
            <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-dashed border-border bg-muted/20 px-4 text-xs text-muted-foreground">
              连接词典笔后即可在线读取并导出设备运行日志
            </div>
          ) : (
            <LogViewer
              source={logSource}
              logData={logData}
              filterKeyword={logFilter}
            />
          )}
        </div>
      </Card>
    </div>
  );
}
