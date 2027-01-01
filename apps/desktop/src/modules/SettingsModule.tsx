import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderCog,
  FolderOpen,
  Monitor,
  Moon,
  RotateCcw,
  Sun,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import {
  YDOPEN_BUNDLED_AGENT_VERSION,
  YDOPEN_BUNDLED_MINIAPP_VERSION,
  YDOPEN_DESKTOP_VERSION,
  YDOPEN_PROTOCOL_EPOCH,
  type AppSnapshot,
  type ThemeMode,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
import { maskPath } from '../lib/privacy.js';
import { usePrivacy } from '../lib/privacyContext.js';
import { cn } from '../lib/utils.js';

export interface SettingsModuleProps {
  snapshot: AppSnapshot;
  themeMode: ThemeMode;
  busyLabel: string | null;
  onThemeModeChange: (mode: ThemeMode) => void;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}

export function SettingsModule({
  snapshot,
  themeMode,
  busyLabel,
  onThemeModeChange,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: SettingsModuleProps) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const { privacyMode, knownSerials } = usePrivacy();

  const effectiveBackupDir =
    snapshot.config.defaultBackupParentDir || snapshot.paths.backupsDir;

  function copyPath(pathStr: string, label: string) {
    void navigator.clipboard.writeText(pathStr);
    setCopiedPath(pathStr);
    onNotice(`已复制${label}路径`);
    window.setTimeout(() => {
      setCopiedPath((prev) => (prev === pathStr ? null : prev));
    }, 1800);
  }

  const storageRows: Array<{
    label: string;
    path: string;
    canOpen: boolean;
    extra?: React.ReactNode;
  }> = [
    {
      label: 'YDOPEN_HOME 根目录',
      path: snapshot.paths.homeDir,
      canOpen: true,
    },
    {
      label: '默认新备份保存目录',
      path: effectiveBackupDir,
      canOpen: true,
      extra: (
        <>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={Boolean(busyLabel)}
            onClick={() =>
              void onRunAction('修改默认备份目录', async () => {
                const picked = await desktopApi().pickBackupParentDir();
                if (!picked) return;
                const next = await desktopApi().updateSettings({
                  defaultBackupParentDir: picked,
                });
                onSnapshotChange(next);
                onNotice(`已将默认新备份保存目录设为 ${picked}`);
              })
            }
          >
            <FolderCog className="size-3" />
            更改…
          </Button>
          {snapshot.config.defaultBackupParentDir && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={Boolean(busyLabel)}
                  aria-label="恢复默认备份目录"
                  onClick={() =>
                    void onRunAction('恢复默认备份目录', async () => {
                      const next = await desktopApi().updateSettings({
                        defaultBackupParentDir: null,
                      });
                      onSnapshotChange(next);
                      onNotice(`已恢复默认备份目录 ${snapshot.paths.backupsDir}`);
                    })
                  }
                >
                  <RotateCcw className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>恢复默认 ($YDOPEN_HOME/backups)</TooltipContent>
            </Tooltip>
          )}
        </>
      ),
    },
    {
      label: '派生镜像库目录',
      path: snapshot.paths.imagesDir,
      canOpen: true,
    },
    {
      label: '配置文件',
      path: snapshot.paths.configFile,
      canOpen: false,
    },
  ];

  const versionRows: Array<[label: string, value: string]> = [
    ['桌面端 (Desktop / CLI)', `v${YDOPEN_DESKTOP_VERSION}`],
    [
      '通信协议纪元 (Protocol Epoch)',
      `内置 Epoch ${YDOPEN_PROTOCOL_EPOCH}${
        snapshot.agent.reachable
          ? ` · 实机 Epoch ${snapshot.agent.protocolEpoch ?? '未知'}`
          : ''
      }`,
    ],
    [
      '静态 ARMv7 ydopen-agent',
      `内置 v${YDOPEN_BUNDLED_AGENT_VERSION}${
        snapshot.agent.reachable
          ? ` · 实跑 v${snapshot.agent.version} (${snapshot.agent.runningFrom ?? 'userdisk'})`
          : ''
      }`,
    ],
    [
      '配套小程序 (ydopen-miniapp.amr)',
      `内置 v${YDOPEN_BUNDLED_MINIAPP_VERSION}${
        snapshot.miniapp.installed ? ` · 笔端 v${snapshot.miniapp.version}` : ' · 未安装'
      }`,
    ],
    ['只读系统槽跳板配方 (ModRecipe)', 'cv1813-x8-gen1 · r1 (OS 4.60~4.61.x)'],
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* 1. 外观主题 */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 className="text-[14px] font-semibold tracking-tight text-foreground">外观主题</h2>
            <span className="text-xs text-muted-foreground">
              实时同步原生窗口与系统对话框风格
            </span>
          </div>

          <Tabs
            value={themeMode}
            onValueChange={(val) => onThemeModeChange(val as ThemeMode)}
          >
            <TabsList>
              <TabsTrigger value="system">
                <Monitor />
                跟随系统
              </TabsTrigger>
              <TabsTrigger value="light">
                <Sun />
                浅色
              </TabsTrigger>
              <TabsTrigger value="dark">
                <Moon />
                深色
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </Card>

      {/* 2. 本地数据与存储目录 */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h2 className="text-[14px] font-semibold tracking-tight text-foreground">存储目录</h2>
            <span className="inline-flex items-center rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
              $YDOPEN_HOME
            </span>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void desktopApi().openPathInFinder(snapshot.paths.homeDir)}
          >
            <ExternalLink className="size-3.5" />
            打开根目录
          </Button>
        </div>

        <div className="divide-y divide-border/60">
          {storageRows.map((row) => (
            <div
              key={row.label}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3 transition-colors hover:bg-muted/20"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">{row.label}</span>
                <span className="truncate font-mono text-[11.5px] text-muted-foreground">
                  {maskPath(row.path, privacyMode, knownSerials)}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {row.extra}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`复制${row.label}路径`}
                      onClick={() => copyPath(row.path, row.label)}
                    >
                      {copiedPath === row.path ? (
                        <Check className="size-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>复制路径</TooltipContent>
                </Tooltip>
                {row.canOpen ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`在访达中打开${row.label}`}
                        onClick={() => void desktopApi().openPathInFinder(row.path)}
                      >
                        <FolderOpen className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>打开目录</TooltipContent>
                  </Tooltip>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled
                          aria-label="配置文件不支持作为目录打开"
                        >
                          <FolderOpen className="size-3.5" />
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>单文件，点击复制路径</TooltipContent>
                  </Tooltip>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="border-t border-border/70 bg-muted/20 px-5 py-2.5 text-[11px] text-muted-foreground">
          所有配置、工具链、母盘备份、派生镜像与 Electron 缓存单一收口，不污染系统其他目录。
        </div>
      </Card>

      {/* 3. ADB 工具链与 USB 后端 */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h2 className="text-[14px] font-semibold tracking-tight text-foreground">ADB 工具链</h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  snapshot.adb.ready ? 'bg-emerald-500' : 'bg-amber-500',
                )}
              />
              {snapshot.adb.ready ? '已就绪' : '尚未就绪'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(busyLabel)}
              onClick={() =>
                void onRunAction('选择外部 ADB', async () => {
                  const picked = await desktopApi().pickCustomAdbBinary();
                  if (!picked) return;
                  const next = await desktopApi().updateSettings({
                    customAdbPath: picked,
                  });
                  onSnapshotChange(next);
                  onNotice(
                    privacyMode ? '已切换至自定义 ADB' : `已切换至自定义 ADB：${picked}`,
                  );
                })
              }
            >
              <Wrench className="size-3.5" />
              指定外部 adb…
            </Button>

            {snapshot.config.customAdbPath && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={Boolean(busyLabel)}
                onClick={() =>
                  void onRunAction('恢复内置 ADB', async () => {
                    const next = await desktopApi().updateSettings({
                      customAdbPath: null,
                    });
                    onSnapshotChange(next);
                    onNotice('已切回内置托管 platform-tools');
                  })
                }
              >
                <RotateCcw className="size-3.5" />
                恢复内置
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(busyLabel)}
              onClick={() =>
                void onRunAction('校验准备 ADB', async () => {
                  await desktopApi().provisionAdb();
                  const next = await desktopApi().getSnapshot();
                  onSnapshotChange(next);
                  onNotice('ADB 工具链检查与准备完成');
                })
              }
            >
              <Download className="size-3.5" />
              校验 / 下载
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2">
          <div className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/15 px-3.5 py-2.5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[11px] text-muted-foreground">当前生效 ADB 可执行文件</span>
              <span className="font-mono text-xs break-all text-foreground">
                {maskPath(snapshot.adb.adbPath, privacyMode, knownSerials)}
              </span>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label="复制 ADB 路径"
                  onClick={() => copyPath(snapshot.adb.adbPath, 'ADB 可执行文件')}
                >
                  {copiedPath === snapshot.adb.adbPath ? (
                    <Check className="size-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>复制路径</TooltipContent>
            </Tooltip>
          </div>

          <div className="flex flex-col gap-0.5 rounded-lg border border-border/70 bg-muted/15 px-3.5 py-2.5">
            <span className="text-[11px] text-muted-foreground">ADB 版本号</span>
            <span className="font-mono text-xs text-foreground">
              {snapshot.adb.version ?? '—'}
            </span>
          </div>

          <div className="flex flex-col gap-0.5 rounded-lg border border-border/70 bg-muted/15 px-3.5 py-2.5">
            <span className="text-[11px] text-muted-foreground">USB 通信后端</span>
            <span className="font-mono text-xs text-foreground">
              {snapshot.adb.libusb ? 'ADB_LIBUSB=1 (libusb 稳定模式)' : '系统原生 USB 后端'}
            </span>
          </div>

          <div className="flex flex-col gap-0.5 rounded-lg border border-border/70 bg-muted/15 px-3.5 py-2.5">
            <span className="text-[11px] text-muted-foreground">工具来源模式</span>
            <span className="font-mono text-xs text-foreground">
              {snapshot.config.customAdbPath ? '用户指定外部 adb' : '内置锁定版本自动托管'}
            </span>
          </div>
        </div>
      </Card>

      {/* 4. 三端同仓锁步版本清单 */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h2 className="text-[14px] font-semibold tracking-tight text-foreground">
              组件与协议版本
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              离线内置锁步
            </span>
          </div>
        </div>

        <dl className="divide-y divide-border/60">
          {versionRows.map(([label, value]) => (
            <div
              key={label}
              className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-5 py-2.5 text-xs transition-colors hover:bg-muted/20"
            >
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-mono text-[11.5px] text-foreground tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </div>
  );
}
