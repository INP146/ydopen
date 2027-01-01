import {
  AppWindow,
  Ban,
  CheckCircle2,
  Code2,
  FolderSearch,
  Package,
  PackagePlus,
  Play,
  Rocket,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { useState, type DragEvent } from 'react';
import {
  YDOPEN_BUNDLED_MINIAPP_VERSION,
  type AppSnapshot,
  type DevMiniappBuildSummary,
} from '../../shared/ipc.js';
import { desktopApi, formatBytes } from '../api.js';
import ydopenMiniappIconUrl from '../assets/stock-icons/ydopen-miniapp.png';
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
} from '../components/ui/alert-dialog.js';
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
import { Input } from '../components/ui/input.js';
import { Label } from '../components/ui/label.js';
import { Switch } from '../components/ui/switch.js';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../components/ui/tooltip.js';
import { cn } from '../lib/utils.js';

export interface AppsModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}

type AppFilter = 'all' | 'user' | 'system';

export function AppsModule({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: AppsModuleProps) {
  const [filter, setFilter] = useState<AppFilter>('all');
  const [launchAfterInstall, setLaunchAfterInstall] = useState<boolean>(true);
  const [dragActive, setDragActive] = useState<boolean>(false);

  // 开发者源码快编直推状态
  const [devSourceDir, setDevSourceDir] = useState<string>('');
  const [devAppId, setDevAppId] = useState<string>('');
  const [devAppName, setDevAppName] = useState<string>('');
  const [devVersion, setDevVersion] = useState<string>('');
  const [lastBuildSummary, setLastBuildSummary] =
    useState<DevMiniappBuildSummary | null>(null);

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const allApps = snapshot.installedApps;
  const userAppsCount = allApps.filter((a) => !a.isSystemApp).length;
  const systemAppsCount = allApps.filter((a) => a.isSystemApp).length;

  const filteredApps = allApps.filter((app) => {
    if (filter === 'user') return !app.isSystemApp;
    if (filter === 'system') return app.isSystemApp;
    return true;
  });

  function handleDragOver(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!busyLabel && hasControl) {
      setDragActive(true);
    }
  }

  function handleDragLeave(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    setDragActive(false);
  }

  function handleDrop(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    setDragActive(false);
    if (busyLabel || !hasControl) return;

    const file = ev.dataTransfer.files[0];
    if (!file) return;
    const localPath = desktopApi().getPathForDroppedFile(file);
    if (!localPath) {
      return;
    }

    void onRunAction('安装 .amr 应用', async () => {
      const next = await desktopApi().installAmrFromPath(localPath, launchAfterInstall);
      onSnapshotChange(next);
      onNotice(
        `已成功推送安装 ${file.name}${launchAfterInstall ? ' 并在词典笔亮屏启动' : ''}！`,
      );
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 1. 内置 Ydopen 笔端配套应用卡片 */}
      <Card className="border-border bg-gradient-to-r from-muted/60 via-card to-card">
        <CardHeader className="pb-3">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl ring-1 ring-border shadow-xs">
              <img
                src={ydopenMiniappIconUrl}
                alt="Ydopen"
                draggable={false}
                className="size-full object-cover select-none"
              />
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-[14.5px]">
                  Ydopen 词典笔端控制面板
                </CardTitle>
                <Badge
                  variant={
                    !snapshot.miniapp.installed
                      ? 'secondary'
                      : snapshot.connection.miniappNeedsSync
                        ? 'warning'
                        : 'success'
                  }
                >
                  {!snapshot.miniapp.installed
                    ? '尚未安装'
                    : snapshot.connection.miniappNeedsSync
                      ? `可更新 (笔端 v${snapshot.miniapp.version})`
                      : `已安装 v${snapshot.miniapp.version}`}
                </Badge>
              </div>
              <CardDescription className="font-mono text-[11.5px]">
                App ID {snapshot.miniapp.appId} · 内置离线包 v
                {YDOPEN_BUNDLED_MINIAPP_VERSION} · 936×280 Falcon 原生界面
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-3.5">
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
            安装在词典笔主界面的原生 Falcon 配套小程序，脱离电脑时也可直接在笔端查看系统/A/B 槽位与内存存储进度条、开关 OpenSSH / ADB 免密 / 防清退保护、亮屏启动或卸载已装应用、翻阅实时设备日志并支持二次确认安全重启。
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={Boolean(busyLabel) || !hasControl}
              onClick={() =>
                void onRunAction('安装配套应用', async () => {
                  const next = await desktopApi().installMiniapp();
                  onSnapshotChange(next);
                  onNotice('Ydopen 配套面板已安装并在词典笔亮屏打开！');
                })
              }
            >
              <PackagePlus />
              {!snapshot.miniapp.installed
                ? '一键安装并亮屏打开'
                : snapshot.connection.miniappNeedsSync
                  ? `一键升级至 v${YDOPEN_BUNDLED_MINIAPP_VERSION}`
                  : '重新覆盖安装'}
            </Button>

            {snapshot.miniapp.installed && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={Boolean(busyLabel) || !hasControl}
                  onClick={() =>
                    void onRunAction('启动配套应用', async () => {
                      const next = await desktopApi().launchMiniapp();
                      onSnapshotChange(next);
                      onNotice('已在词典笔亮屏打开 Ydopen 面板');
                    })
                  }
                >
                  <Play />
                  在笔端亮屏启动
                </Button>

                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={Boolean(busyLabel) || !hasControl}
                      className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                    >
                      <Trash2 />
                      卸载面板
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>卸载词典笔端 Ydopen 面板？</AlertDialogTitle>
                      <AlertDialogDescription>
                        将从词典笔桌面移除配套小程序（<code className="font-mono text-foreground">{snapshot.miniapp.appId}</code>），不会影响后台运行的 <code className="font-mono text-foreground">ydopen-agent</code> 服务，随时可重新一键安装。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>取消</AlertDialogCancel>
                      <AlertDialogAction
                        className="bg-red-500 text-white hover:bg-red-600"
                        onClick={() =>
                          void onRunAction('卸载配套应用', async () => {
                            const next = await desktopApi().uninstallMiniapp();
                            onSnapshotChange(next);
                            onNotice('已从词典笔卸载 Ydopen 配套面板');
                          })
                        }
                      >
                        确认卸载
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 2. 自由安装 .amr 与 开发者源码快编直推 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* 左侧：拖拽安装 .amr (5 列) */}
        <Card className="lg:col-span-5">
          <CardHeader>
            <div className="flex flex-col gap-0.5">
              <CardTitle>自由安装应用包 (.amr)</CardTitle>
              <CardDescription>拖拽或选择本地 Falcon 安装包</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="launch-after-install"
                checked={launchAfterInstall}
                onCheckedChange={setLaunchAfterInstall}
              />
              <Label
                htmlFor="launch-after-install"
                className="cursor-pointer text-[11.5px] text-muted-foreground"
              >
                装完亮屏打开
              </Label>
            </div>
          </CardHeader>

          <CardContent className="flex flex-1 flex-col">
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={cn(
                'flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-5 text-center transition-all',
                dragActive
                  ? 'border-emerald-500 bg-emerald-500/[0.06] ring-2 ring-emerald-500/20 dark:border-emerald-400'
                  : 'border-border bg-muted/35 hover:border-ring/60',
                !hasControl && 'opacity-60',
              )}
            >
              <div
                className={cn(
                  'flex size-10 items-center justify-center rounded-full border transition-colors',
                  dragActive
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                    : 'border-border bg-card text-muted-foreground',
                )}
              >
                <UploadCloud className="size-4" />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-foreground">
                  {hasControl
                    ? '将 .amr 应用包拖拽至此处直接安装'
                    : '请先连接词典笔后再推送 .amr 安装包'}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  支持 QuickJS 2020-07-05 字节码打包的 Falcon Miniapp
                </span>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={Boolean(busyLabel) || !hasControl}
                onClick={() =>
                  void onRunAction('选择并安装 .amr', async () => {
                    const res = await desktopApi().pickAndInstallAmr(launchAfterInstall);
                    onSnapshotChange(res.snapshot);
                    if (res.installed) {
                      onNotice(
                        `已成功安装 ${res.fileName ?? '.amr 应用'}${
                          launchAfterInstall ? ' 并在笔端亮屏打开' : ''
                        }！`,
                      );
                    }
                  })
                }
              >
                <Package />
                选择本地 .amr 文件…
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* 右侧：开发者快编直推工作台 (7 列) */}
        <Card className="lg:col-span-7">
          <CardHeader>
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
                <Code2 className="size-4" />
              </div>
              <div>
                <CardTitle>开发者快编直推</CardTitle>
                <CardDescription>
                  本地 JS 源码 → QuickJS <code className="font-mono">2020-07-05</code> 字节码往返校验 → 笔端秒级亮屏预览
                </CardDescription>
              </div>
            </div>
            <Badge variant="outline" className="font-mono">
              bigNum=false
            </Badge>
          </CardHeader>

          <CardContent className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Input
                className="flex-1 font-mono"
                placeholder="选择或粘贴本地 Falcon Miniapp 源码目录（含 src/app.js 或 app.js）…"
                value={devSourceDir}
                disabled={Boolean(busyLabel)}
                onChange={(e) => setDevSourceDir(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyLabel)}
                onClick={() =>
                  void onRunAction('选择源码目录', async () => {
                    const picked = await desktopApi().pickMiniappSourceDir();
                    if (picked) {
                      setDevSourceDir(picked);
                    }
                  })
                }
              >
                <FolderSearch />
                浏览…
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="dev-app-id" className="text-[11px] text-muted-foreground">
                  App ID（可选）
                </Label>
                <Input
                  id="dev-app-id"
                  className="font-mono"
                  placeholder="8009000000000099"
                  value={devAppId}
                  disabled={Boolean(busyLabel)}
                  onChange={(e) => setDevAppId(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="dev-app-name" className="text-[11px] text-muted-foreground">
                  显示名称（可选）
                </Label>
                <Input
                  id="dev-app-name"
                  placeholder="我的词典笔应用"
                  value={devAppName}
                  disabled={Boolean(busyLabel)}
                  onChange={(e) => setDevAppName(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="dev-app-ver" className="text-[11px] text-muted-foreground">
                  版本号（可选）
                </Label>
                <Input
                  id="dev-app-ver"
                  className="font-mono"
                  placeholder="0.1.0"
                  value={devVersion}
                  disabled={Boolean(busyLabel)}
                  onChange={(e) => setDevVersion(e.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                disabled={Boolean(busyLabel) || !hasControl || !devSourceDir.trim()}
                onClick={() =>
                  void onRunAction('编译并推送亮屏预览', async () => {
                    const res = await desktopApi().buildDevMiniappFromSource({
                      sourceDir: devSourceDir.trim(),
                      appId: devAppId.trim() || undefined,
                      appName: devAppName.trim() || undefined,
                      version: devVersion.trim() || undefined,
                      pushAndLaunch: true,
                    });
                    setLastBuildSummary(res);
                    onSnapshotChange(res.snapshot);
                    onNotice(
                      `已编译 ${res.compiledModules.length} 个字节码模块并推送「${res.appName}」(${res.appId}) 至词典笔亮屏启动！`,
                    );
                  })
                }
              >
                <Rocket />
                编译并推送亮屏预览
              </Button>

              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyLabel) || !devSourceDir.trim()}
                onClick={() =>
                  void onRunAction('编译导出 .amr', async () => {
                    const res = await desktopApi().exportDevMiniappAmr({
                      sourceDir: devSourceDir.trim(),
                      appId: devAppId.trim() || undefined,
                      appName: devAppName.trim() || undefined,
                      version: devVersion.trim() || undefined,
                    });
                    if (res) {
                      setLastBuildSummary(res);
                      onNotice(`已离线编译并导出安装包至 ${res.outputAmrPath}`);
                    }
                  })
                }
              >
                <Package />
                仅离线编译导出 .amr…
              </Button>
            </div>

            {lastBuildSummary && (
              <div className="flex flex-col gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    构建完成：{lastBuildSummary.appName} ({lastBuildSummary.appId} v
                    {lastBuildSummary.version})
                  </span>
                  <Badge variant="success">
                    {formatBytes(lastBuildSummary.sizeBytes)} ·{' '}
                    {lastBuildSummary.pushedToDevice ? '已推笔端亮屏' : '已导出本地'}
                  </Badge>
                </div>
                <div className="font-mono text-[11px] text-muted-foreground">
                  模块：{lastBuildSummary.compiledModules.join(' , ')}
                </div>
                <div className="truncate font-mono text-[11px] text-muted-foreground">
                  SHA-256：{lastBuildSummary.sha256}
                  {lastBuildSummary.outputAmrPath
                    ? ` · ${lastBuildSummary.outputAmrPath}`
                    : ''}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 3. 已安装应用列表 */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2.5">
            <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-foreground/80">
              <AppWindow className="size-3.5" />
            </div>
            <div>
              <CardTitle>词典笔已安装应用列表</CardTitle>
              <CardDescription>枚举笔端全部预置与自装 Falcon 小程序</CardDescription>
            </div>
          </div>

          <Tabs
            value={filter}
            onValueChange={(val) => setFilter(val as AppFilter)}
          >
            <TabsList>
              <TabsTrigger value="all">全部 ({allApps.length})</TabsTrigger>
              <TabsTrigger value="user">
                第三方 / 自制 ({userAppsCount})
              </TabsTrigger>
              <TabsTrigger value="system">
                系统预置 ({systemAppsCount})
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </CardHeader>

        <CardContent>
          {!hasControl ? (
            <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
              连接词典笔后即可读取、亮屏启动或卸载已安装的 Falcon 应用
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
              当前筛选分类下暂无应用
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead>应用名称</TableHead>
                    <TableHead>App ID</TableHead>
                    <TableHead>版本</TableHead>
                    <TableHead>来源分类</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredApps.map((app) => (
                    <TableRow key={app.appId}>
                      <TableCell className="font-medium text-foreground">
                        {app.appName}
                      </TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {app.appId}
                      </TableCell>
                      <TableCell className="font-mono text-foreground/85">
                        v{app.version}
                      </TableCell>
                      <TableCell>
                        {app.isCompanion ? (
                          <Badge variant="success">Ydopen 配套</Badge>
                        ) : app.isSystemApp ? (
                          <Badge variant="secondary">系统预置</Badge>
                        ) : (
                          <Badge variant="info">第三方 / 自制</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={Boolean(busyLabel)}
                            onClick={() =>
                              void onRunAction(`启动 ${app.appName}`, async () => {
                                const next = await desktopApi().launchApp(app.appId);
                                onSnapshotChange(next);
                                onNotice(`已在词典笔亮屏启动「${app.appName}」`);
                              })
                            }
                          >
                            <Play />
                            亮屏启动
                          </Button>

                          {app.supportUninstall ? (
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={Boolean(busyLabel)}
                                  className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                                >
                                  <Trash2 />
                                  卸载
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>
                                    确认卸载「{app.appName}」？
                                  </AlertDialogTitle>
                                  <AlertDialogDescription>
                                    将从词典笔移除应用 <strong className="text-foreground">{app.appName}</strong>（App ID <code className="font-mono text-foreground">{app.appId}</code>）。此操作不可撤销。
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>取消</AlertDialogCancel>
                                  <AlertDialogAction
                                    className="bg-red-500 text-white hover:bg-red-600"
                                    onClick={() =>
                                      void onRunAction(
                                        `卸载 ${app.appName}`,
                                        async () => {
                                          const next = await desktopApi().uninstallApp(
                                            app.appId,
                                          );
                                          onSnapshotChange(next);
                                          onNotice(`已卸载「${app.appName}」`);
                                        },
                                      )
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
                                    size="xs"
                                    disabled
                                    className="text-muted-foreground"
                                  >
                                    <Ban />
                                    卸载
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
        </CardContent>
      </Card>
    </div>
  );
}
