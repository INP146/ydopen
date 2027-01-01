import {
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FolderCog,
  FolderOpen,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Sun,
  Terminal,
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
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { maskPath } from '../lib/privacy.js';
import { usePrivacy } from '../lib/privacyContext.js';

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

  return (
    <div className="flex flex-col gap-4">
      {/* 0. 外观主题 */}
      <Card>
        <CardHeader className="pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-violet-600 dark:text-violet-400">
              <Palette className="size-4" />
            </div>
            <div>
              <CardTitle>外观主题</CardTitle>
              <CardDescription>
                切换浅色、深色或跟随系统外观，实时同步原生窗口与系统对话框风格
              </CardDescription>
            </div>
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
        </CardHeader>
      </Card>

      {/* 1. 本地数据与存储目录 ($YDOPEN_HOME) */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
              <FolderCog className="size-4" />
            </div>
            <div>
              <CardTitle>本地数据与存储目录 ($YDOPEN_HOME)</CardTitle>
              <CardDescription>
                所有配置、工具链、母盘备份、派生镜像与 Electron 缓存单一收口，不污染系统其他目录
              </CardDescription>
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            onClick={() => void desktopApi().openPathInFinder(snapshot.paths.homeDir)}
          >
            <ExternalLink />
            打开 YDOPEN_HOME
          </Button>
        </CardHeader>

        <CardContent className="flex flex-col gap-3.5 pt-4">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {(
              [
                ['YDOPEN_HOME 根目录', snapshot.paths.homeDir],
                ['默认新备份保存目录', effectiveBackupDir],
                ['纯净派生镜像库目录', snapshot.paths.imagesDir],
                ['配置文件路径', snapshot.paths.configFile],
              ] as const
            ).map(([label, pathVal]) => (
              <div
                key={label}
                className="flex flex-col justify-between gap-1.5 rounded-lg border border-border/80 bg-muted/40 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {label}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyPath(pathVal, label)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    {copiedPath === pathVal ? (
                      <>
                        <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                </div>
                <span className="font-mono text-xs break-all text-foreground">
                  {maskPath(pathVal, privacyMode, knownSerials)}
                </span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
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
              <FolderCog />
              自定义默认备份保存目录…
            </Button>

            {snapshot.config.defaultBackupParentDir && (
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyLabel)}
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
                <RotateCcw />
                恢复默认 ($YDOPEN_HOME/backups)
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              onClick={() => void desktopApi().openPathInFinder(effectiveBackupDir)}
            >
              <FolderOpen />
              打开备份库
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() =>
                void desktopApi().openPathInFinder(snapshot.paths.imagesDir)
              }
            >
              <FolderOpen />
              打开派生镜像库
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 2. ADB 工具链与 USB 后端 */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2.5">
            <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-foreground/80">
              <Terminal className="size-3.5" />
            </div>
            <div>
              <CardTitle>ADB 工具链与 USB 通信后端</CardTitle>
              <CardDescription>
                按锁定 SHA-256 托管官方 platform-tools，macOS 默认启用 libusb 稳定后端
              </CardDescription>
            </div>
          </div>

          <Badge variant={snapshot.adb.ready ? 'success' : 'warning'}>
            {snapshot.adb.ready ? 'ADB 就绪' : '尚未就绪'}
          </Badge>
        </CardHeader>

        <CardContent className="flex flex-col gap-3.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">
                当前生效 ADB 可执行文件
              </span>
              <span className="font-mono text-xs break-all text-foreground">
                {maskPath(snapshot.adb.adbPath, privacyMode, knownSerials)}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">ADB 版本号</span>
              <span className="font-mono text-xs text-foreground">
                {snapshot.adb.version ?? '—'}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">USB 通信后端</span>
              <span className="font-mono text-xs text-foreground">
                {snapshot.adb.libusb
                  ? 'ADB_LIBUSB=1 (libusb 稳定模式)'
                  : '系统原生 USB 后端'}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">工具来源模式</span>
              <span className="font-mono text-xs text-foreground">
                {snapshot.config.customAdbPath
                  ? '用户指定外部 adb'
                  : '内置锁定版本自动托管'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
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
                    privacyMode
                      ? '已切换至自定义 ADB'
                      : `已切换至自定义 ADB：${picked}`,
                  );
                })
              }
            >
              <Wrench />
              指定外部 adb 可执行文件…
            </Button>

            {snapshot.config.customAdbPath && (
              <Button
                type="button"
                variant="outline"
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
                <RotateCcw />
                恢复内置托管 ADB
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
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
              <Download />
              校验 / 下载内置 platform-tools
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 3. 三端同仓锁步版本清单 */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2.5">
            <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-emerald-600 dark:text-emerald-400">
              <Cpu className="size-3.5" />
            </div>
            <div>
              <CardTitle>Ydopen 三端组件与配方版本清单</CardTitle>
              <CardDescription>
                桌面端、ARMv7 守护进程与词典笔 Falcon 小程序同仓锁步构建
              </CardDescription>
            </div>
          </div>

          <Badge variant="success">100% 离线内置锁步</Badge>
        </CardHeader>

        <CardContent>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">
                桌面端 (Desktop / CLI)
              </span>
              <span className="font-mono text-xs text-foreground">
                v{YDOPEN_DESKTOP_VERSION}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">
                通信协议纪元 (Protocol Epoch)
              </span>
              <span className="font-mono text-xs text-foreground">
                内置 Epoch {YDOPEN_PROTOCOL_EPOCH}
                {snapshot.agent.reachable
                  ? ` · 实机 Epoch ${snapshot.agent.protocolEpoch ?? '未知'}`
                  : ''}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">
                静态 ARMv7 ydopen-agent
              </span>
              <span className="font-mono text-xs text-foreground">
                内置 v{YDOPEN_BUNDLED_AGENT_VERSION}
                {snapshot.agent.reachable
                  ? ` · 实跑 v${snapshot.agent.version} (${snapshot.agent.runningFrom ?? 'userdisk'})`
                  : ''}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">
                配套小程序 (ydopen-miniapp.amr)
              </span>
              <span className="font-mono text-xs text-foreground">
                内置 v{YDOPEN_BUNDLED_MINIAPP_VERSION}
                {snapshot.miniapp.installed
                  ? ` · 笔端 v${snapshot.miniapp.version}`
                  : ' · 未装'}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-3">
              <span className="text-[11px] text-muted-foreground">
                只读系统槽跳板配方 (ModRecipe)
              </span>
              <span className="font-mono text-xs text-foreground">
                cv1813-x8-gen1 · r1 (OS 4.60~4.61.x)
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
