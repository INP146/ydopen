import {
  Check,
  Code2,
  Copy,
  PackagePlus,
  Play,
  Search,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { useState, type DragEvent } from 'react';
import type { AppSnapshot } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { MiniappIcon } from '../../components/MiniappIcon.js';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../components/ui/alert-dialog.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Switch } from '../../components/ui/switch.js';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.js';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip.js';
import { cn } from '../../lib/utils.js';
import { filterInstalledApps, type AppFilter } from './appModel.js';

/** 已安装应用工作台：列表管理、搜索筛选、拖拽安装 .amr 与开发者快编入口 */
export function AppListCard({
  snapshot,
  hasControl,
  busy,
  launchAfterInstall,
  onLaunchAfterInstallChange,
  hasLastDevBuild,
  onOpenDevDialog,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: {
  snapshot: AppSnapshot;
  hasControl: boolean;
  busy: boolean;
  launchAfterInstall: boolean;
  onLaunchAfterInstallChange: (checked: boolean) => void;
  hasLastDevBuild: boolean;
  onOpenDevDialog: () => void;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}) {
  const [filter, setFilter] = useState<AppFilter>('all');
  const [query, setQuery] = useState<string>('');
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const { items, totalCount, userCount, systemCount } = filterInstalledApps(
    snapshot.installedApps,
    filter,
    query,
  );

  function copyAppId(appId: string) {
    void navigator.clipboard.writeText(appId);
    setCopiedId(appId);
    onNotice(`已复制 App ID：${appId}`);
    window.setTimeout(() => setCopiedId((prev) => (prev === appId ? null : prev)), 1600);
  }

  function handleDragOver(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!busy && hasControl) {
      setDragActive(true);
    }
  }

  function handleDragLeave(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    // 仅在真正离开卡片容器时关闭蒙层，避免子元素触发抖动
    if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
      setDragActive(false);
    }
  }

  function handleDrop(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    setDragActive(false);
    if (busy || !hasControl) return;

    const file = ev.dataTransfer.files[0];
    if (!file) return;
    const localPath = desktopApi().getPathForDroppedFile(file);
    if (!localPath) return;

    void onRunAction('安装 .amr 应用', async () => {
      const next = await desktopApi().installAmrFromPath(localPath, launchAfterInstall);
      onSnapshotChange(next);
      onNotice(
        `已安装 ${file.name}${launchAfterInstall ? ' 并在词典笔亮屏启动' : ''}`,
      );
    });
  }

  function handlePickAmr() {
    void onRunAction('选择并安装 .amr', async () => {
      const res = await desktopApi().pickAndInstallAmr(launchAfterInstall);
      onSnapshotChange(res.snapshot);
      if (res.installed) {
        onNotice(
          `已安装 ${res.fileName ?? '.amr 应用'}${
            launchAfterInstall ? ' 并在笔端亮屏打开' : ''
          }`,
        );
      }
    });
  }

  return (
    <Card
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        'relative flex min-h-0 flex-1 flex-col overflow-hidden transition-colors',
        dragActive && 'border-emerald-500/60 ring-2 ring-emerald-500/20',
      )}
    >
      {/* 拖拽 .amr 安装时的全卡接收蒙层 */}
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-background/88 backdrop-blur-[2px]">
          <div className="flex size-11 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <UploadCloud className="size-5" />
          </div>
          <div className="text-sm font-semibold text-foreground">
            松开以安装 .amr 应用包
          </div>
          <div className="text-xs text-muted-foreground">
            {launchAfterInstall ? '安装完成后将在词典笔亮屏启动' : '仅安装到词典笔，不自动启动'}
          </div>
        </div>
      )}

      {/* 顶部标题与核心操作 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3">
        <div className="flex items-baseline gap-2">
          <h2 className="text-[14.5px] font-semibold tracking-tight text-foreground">
            已安装应用
          </h2>
          {hasControl && (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {totalCount}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-1 flex items-center gap-1.5">
            <Switch
              id="apps-launch-after-install"
              checked={launchAfterInstall}
              onCheckedChange={onLaunchAfterInstallChange}
            />
            <Label
              htmlFor="apps-launch-after-install"
              className="cursor-pointer text-[11.5px] text-muted-foreground"
            >
              装完亮屏打开
            </Label>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !hasControl}
            onClick={handlePickAmr}
          >
            <PackagePlus />
            安装 .amr…
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onOpenDevDialog}
          >
            <Code2 />
            开发者快编
            {hasLastDevBuild && (
              <span
                className="size-1.5 rounded-full bg-emerald-500"
                aria-hidden="true"
              />
            )}
          </Button>
        </div>
      </div>

      {/* 筛选与搜索栏 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-y border-border/60 bg-muted/20 px-5 py-2.5">
        <Tabs value={filter} onValueChange={(val) => setFilter(val as AppFilter)}>
          <TabsList className="h-7">
            <TabsTrigger value="all" className="h-6 px-2.5 text-[11.5px]">
              全部 ({totalCount})
            </TabsTrigger>
            <TabsTrigger value="user" className="h-6 px-2.5 text-[11.5px]">
              自装 ({userCount})
            </TabsTrigger>
            <TabsTrigger value="system" className="h-6 px-2.5 text-[11.5px]">
              系统预置 ({systemCount})
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
          <Input
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
            placeholder="搜索名称或 App ID…"
            aria-label="搜索已安装应用"
            className="h-7 bg-card/80 pr-7 pl-8 text-xs"
          />
          {query && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setQuery('')}
              className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      </div>

      {/* 应用表格主体（仅表格区内部滚动，表头吸顶） */}
      <div className="flex min-h-0 flex-1 flex-col px-5 py-3.5">
        {!hasControl ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/80 bg-muted/20 px-4 text-center">
            <span className="text-xs font-medium text-foreground/85">尚未连接词典笔</span>
            <span className="text-[11.5px] text-muted-foreground">
              连接后即可浏览、亮屏启动、拖拽安装 .amr 或卸载笔端 Falcon 应用
            </span>
          </div>
        ) : items.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/80 bg-muted/20 px-4 text-center">
            <span className="text-xs font-medium text-foreground/85">没有匹配的应用</span>
            <span className="text-[11.5px] text-muted-foreground">
              {query ? '换个关键词试试，或清空搜索条件' : '可将本地 .amr 应用包直接拖入此区域安装'}
            </span>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border/75 [&>[data-slot=table-container]]:overflow-visible">
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-muted/95 backdrop-blur-sm">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-8 text-[11px]">应用</TableHead>
                  <TableHead className="h-8 text-[11px]">App ID</TableHead>
                  <TableHead className="h-8 text-[11px]">版本</TableHead>
                  <TableHead className="h-8 text-[11px]">类型</TableHead>
                  <TableHead className="h-8 text-right text-[11px]">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((app) => (
                  <TableRow key={app.appId} className="group">
                    <TableCell className="py-2 font-medium text-foreground">
                      <div className="flex items-center gap-2.5">
                        <MiniappIcon
                          appId={app.appId}
                          version={app.version}
                          serial={snapshot.connection.serial}
                          isCompanion={app.isCompanion}
                          sizeClass="size-6"
                        />
                        <span className="truncate">{app.appName}</span>
                      </div>
                    </TableCell>

                    <TableCell className="py-2">
                      <button
                        type="button"
                        title="点击复制 App ID"
                        onClick={() => copyAppId(app.appId)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 font-mono text-[11.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <span>{app.appId}</span>
                        {copiedId === app.appId ? (
                          <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="size-3 opacity-0 transition-opacity group-hover:opacity-70" />
                        )}
                      </button>
                    </TableCell>

                    <TableCell className="py-2 font-mono text-[11.5px] text-muted-foreground tabular-nums">
                      v{app.version}
                    </TableCell>

                    <TableCell className="py-2">
                      {app.isCompanion ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground/90">
                          <span className="size-1.5 rounded-full bg-emerald-500" />
                          Ydopen 配套
                        </span>
                      ) : app.isSystemApp ? (
                        <span className="inline-flex items-center rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                          系统预置
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-border/75 bg-muted/40 px-2 py-0.5 text-[11px] text-foreground/85">
                          自装
                        </span>
                      )}
                    </TableCell>

                    <TableCell className="py-2 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() =>
                            void onRunAction(`启动 ${app.appName}`, async () => {
                              const next = await desktopApi().launchApp(app.appId);
                              onSnapshotChange(next);
                              onNotice(`已在词典笔亮屏启动「${app.appName}」`);
                            })
                          }
                        >
                          <Play className="size-2.5 fill-current" />
                          启动
                        </Button>

                        {app.supportUninstall ? (
                          <AlertDialog>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <AlertDialogTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={`卸载 ${app.appName}`}
                                    disabled={busy}
                                    className="size-6 text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                                  >
                                    <Trash2 className="size-3.5" />
                                  </Button>
                                </AlertDialogTrigger>
                              </TooltipTrigger>
                              <TooltipContent>卸载「{app.appName}」</TooltipContent>
                            </Tooltip>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>确认卸载「{app.appName}」？</AlertDialogTitle>
                                <AlertDialogDescription>
                                  将从词典笔移除应用{' '}
                                  <strong className="text-foreground">{app.appName}</strong>（App ID{' '}
                                  <code className="font-mono text-foreground">{app.appId}</code>
                                  ）。此操作不可撤销。
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>取消</AlertDialogCancel>
                                <AlertDialogAction
                                  className="bg-red-500 text-white hover:bg-red-600"
                                  onClick={() =>
                                    void onRunAction(`卸载 ${app.appName}`, async () => {
                                      const next = await desktopApi().uninstallApp(app.appId);
                                      onSnapshotChange(next);
                                      onNotice(`已卸载「${app.appName}」`);
                                    })
                                  }
                                >
                                  确认卸载
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`${app.appName} 不可卸载`}
                                  disabled
                                  className="size-6 text-muted-foreground"
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>系统预置应用，不可卸载</TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      {/* 底部轻提示条 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-5 py-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <UploadCloud className="size-3 opacity-75" />
          支持将本地 <code className="font-mono text-foreground/80">.amr</code>{' '}
          应用包直接拖入此处安装（QuickJS 2020-07-05 字节码）
        </span>
        {hasControl && (
          <span className="tabular-nums">
            显示 {items.length} / {totalCount} 项
          </span>
        )}
      </div>
    </Card>
  );
}
