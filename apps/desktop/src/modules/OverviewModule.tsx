import {
  Activity,
  AlertTriangle,
  AppWindow,
  ArrowRight,
  Camera,
  Check,
  Copy,
  Cpu,
  Download,
  HardDrive,
  KeyRound,
  Layers,
  Lock,
  Monitor,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Unplug,
  Usb,
  Wifi,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  YDOPEN_BUNDLED_AGENT_VERSION,
  YDOPEN_PROTOCOL_EPOCH,
  isAbActiveSlotConfirmed,
  type AbSlotEntryState,
  type AppSnapshot,
} from '../../shared/ipc.js';
import type { SlotSuffix } from '../../shared/partitions.js';
import { desktopApi } from '../api.js';
import { DeviceTelemetryGauges } from '../components/DeviceTelemetryGauges.js';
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
import { Input } from '../components/ui/input.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../components/ui/tooltip.js';
import { YoudaoX8DeviceFrame } from '../components/YoudaoX8DeviceFrame.js';
import { maskIp, maskSerial, maskSshCommand } from '../lib/privacy.js';
import { usePrivacy } from '../lib/privacyContext.js';
import { cn } from '../lib/utils.js';
import { formatUptime, type ToolboxModuleKey } from '../navigation.js';

export interface OverviewModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  showStandbySyncPrompt: boolean;
  onDismissStandbySyncPrompt: () => void;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
  onNavigate: (moduleKey: ToolboxModuleKey) => void;
}

interface CalloutBannerProps {
  icon: LucideIcon;
  tone: 'info' | 'warning' | 'danger' | 'neutral';
  title: string;
  badgeText: string;
  children: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
}

function CalloutBanner({
  icon: Icon,
  tone,
  title,
  badgeText,
  children,
  actions,
  onDismiss,
  dismissLabel,
}: CalloutBannerProps) {
  const toneStyles = {
    info: {
      card: 'border-sky-500/25 bg-gradient-to-r from-sky-500/[0.08] via-card to-card',
      iconBox: 'border-sky-500/25 bg-sky-500/10 text-sky-600 dark:text-sky-400',
      badge: 'info' as const,
    },
    warning: {
      card: 'border-amber-500/25 bg-gradient-to-r from-amber-500/[0.08] via-card to-card',
      iconBox: 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400',
      badge: 'warning' as const,
    },
    danger: {
      card: 'border-red-500/25 bg-gradient-to-r from-red-500/[0.08] via-card to-card',
      iconBox: 'border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400',
      badge: 'danger' as const,
    },
    neutral: {
      card: 'border-border bg-card',
      iconBox: 'border-border bg-muted text-muted-foreground',
      badge: 'secondary' as const,
    },
  }[tone];

  return (
    <div
      className={cn(
        'relative flex flex-col gap-3.5 rounded-xl border p-4 shadow-xs sm:flex-row sm:items-start sm:justify-between',
        toneStyles.card,
      )}
    >
      <div className={cn('flex min-w-0 flex-1 items-start gap-3.5', onDismiss && 'pr-8')}>
        <div
          className={cn(
            'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border',
            toneStyles.iconBox,
          )}
        >
          <Icon className="size-4" />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[13.5px] font-semibold text-foreground">
              {title}
            </h2>
            <Badge variant={toneStyles.badge}>{badgeText}</Badge>
          </div>
          <div className="text-xs leading-relaxed text-muted-foreground">{children}</div>
          {actions && (
            <div className="mt-2 flex flex-wrap items-center gap-2">{actions}</div>
          )}
        </div>
      </div>
      {onDismiss && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={dismissLabel ?? '关闭此提示'}
              className="absolute top-3 right-3 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={onDismiss}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{dismissLabel ?? '关闭此提示'}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

export function OverviewModule({
  snapshot,
  busyLabel,
  showStandbySyncPrompt,
  onDismissStandbySyncPrompt,
  onRunAction,
  onRefresh,
  onSnapshotChange,
  onNotice,
  onNavigate,
}: OverviewModuleProps) {
  const [copiedTarget, setCopiedTarget] = useState<'ssh' | 'ip' | 'serial' | null>(
    null,
  );
  const [wirelessIpInputs, setWirelessIpInputs] = useState<Record<string, string>>({});
  const { privacyMode } = usePrivacy();

  const overview = snapshot.root.overview;
  const preRoot = snapshot.connection.preRoot;
  const mode = snapshot.connection.mode;
  const isWireless = snapshot.connection.transport === 'wireless';
  const wirelessDevices = snapshot.config.wirelessDevices ?? [];
  const discoveredByPairedId = new Map(
    (snapshot.discoveredWirelessDevices ?? [])
      .filter((d) => d.pairedDeviceId)
      .map((d) => [d.pairedDeviceId!, d]),
  );
  const currentPairedWireless = snapshot.connection.serial
    ? wirelessDevices.find((d) => d.id === snapshot.connection.serial) ?? null
    : null;
  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const wifiIps = snapshot.agent.ssh?.wifiIps ?? [];
  const primaryIp = wifiIps[0] ?? null;
  const sshPort = snapshot.agent.ssh?.port ?? 22;
  const sshCmd = primaryIp
    ? sshPort === 22
      ? `ssh root@${primaryIp}`
      : `ssh -p ${sshPort} root@${primaryIp}`
    : null;

  const goldenBackupCount = snapshot.backups.filter((b) => b.isGoldenStock).length;
  const hasGoldenBackup = goldenBackupCount > 0;

  const activeSlotConfirmed = overview
    ? isAbActiveSlotConfirmed(overview.activeSlot, overview.abState)
    : false;

  const recipeTag = snapshot.agent.recipeId
    ? `${snapshot.agent.recipeId} r${snapshot.agent.recipeRev ?? 1}`
    : overview?.release?.recipeId
      ? `${overview.release.recipeId} r${overview.release.recipeRev ?? 1}`
      : preRoot?.release?.recipeId
        ? `${preRoot.release.recipeId} r${preRoot.release.recipeRev ?? 1}`
        : null;

  const hardwareModel = overview?.hardwareModel ?? preRoot?.hardwareModel ?? null;
  const osVersion = overview?.osVersion ?? preRoot?.osVersion ?? null;
  const serial = snapshot.connection.serial;

  const thirdPartyApps = snapshot.installedApps.filter(
    (app) => !app.isSystemApp && !app.isCompanion,
  );
  const systemAppsCount = snapshot.installedApps.filter((app) => app.isSystemApp).length;

  function copyWithFeedback(
    target: 'ssh' | 'ip' | 'serial',
    value: string,
    toastLabel: string,
  ) {
    void navigator.clipboard.writeText(value);
    setCopiedTarget(target);
    onNotice(toastLabel);
    window.setTimeout(() => {
      setCopiedTarget((prev) => (prev === target ? null : prev));
    }, 1800);
  }

  function handleCaptureScreen() {
    void onRunAction('亮屏截图', async () => {
      const shot = await desktopApi().captureScreenshot();
      await desktopApi().copyScreenshotToClipboard(shot.pngBase64);
      onNotice(`已抓取词典笔屏幕 (${shot.width}×${shot.height}) 并复制到剪贴板`);
    });
  }

  function renderSlotVisualCard(slot: SlotSuffix, entry: AbSlotEntryState) {
    if (!overview) return null;
    const isActive = overview.activeSlot === slot;
    const devPath = isActive ? overview.activeRootDev : overview.inactiveRootDev;
    const hardened = isActive
      ? overview.activeSlotHardened
      : overview.inactiveSlotHardened;
    const slotRecipe = isActive
      ? recipeTag
      : overview.inactiveSlotRecipeId
        ? `${overview.inactiveSlotRecipeId} r${overview.inactiveSlotRecipeRev ?? 1}`
        : null;

    const systemDesc = isActive
      ? hardened
        ? `Ydopen 硬化系统${slotRecipe ? ` (${slotRecipe})` : ''}`
        : '原厂系统'
      : hardened === true
        ? slotRecipe
          ? `已刷 Ydopen 热备镜像 (${slotRecipe})`
          : '已刷 Ydopen 硬化镜像 (早期版本)'
        : hardened === false
          ? '原厂系统'
          : '镜像待检';

    return (
      <div
        key={slot}
        className={cn(
          'flex flex-col gap-2 rounded-lg border p-3 transition-colors',
          isActive
            ? 'border-emerald-500/35 bg-emerald-500/[0.06]'
            : hardened === false && overview.activeSlotHardened
              ? 'border-amber-500/30 bg-amber-500/[0.05]'
              : 'border-border/85 bg-muted/40',
        )}
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'inline-flex size-6 shrink-0 items-center justify-center rounded font-mono text-xs font-semibold',
                isActive
                  ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-300'
                  : 'bg-secondary text-muted-foreground',
              )}
            >
              {slot.toUpperCase()}
            </span>
            <span className="shrink-0 text-xs font-semibold text-foreground">
              {isActive ? '当前运行槽' : '对侧备用槽'}
            </span>
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {devPath}
            </span>
          </div>

          {isActive ? (
            <Badge variant="success">运行中</Badge>
          ) : hardened === false && overview.activeSlotHardened ? (
            <Badge variant="warning">待同步热备</Badge>
          ) : (
            <Badge variant="secondary">备用闲置</Badge>
          )}
        </div>

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/70 pt-2 text-[11.5px]">
          <span className="truncate text-foreground/85">{systemDesc}</span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            P={entry.priority} · tries={entry.triesRemaining}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 1. 条件引导横幅区 */}
      {mode === 'no-adb' && (
        <CalloutBanner
          icon={Download}
          tone="warning"
          title="需要先准备主机 ADB 工具链"
          badgeText="首次环境准备"
          actions={
            <>
              <Button
                type="button"
                disabled={Boolean(busyLabel)}
                onClick={() =>
                  void onRunAction('下载校验 ADB', async () => {
                    await desktopApi().provisionAdb();
                    await onRefresh();
                    onNotice('ADB 工具链下载并校验完成！');
                  })
                }
              >
                <Download />
                自动下载并校验 ADB
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => onNavigate('settings')}
              >
                <Settings2 />
                指定外部 ADB…
              </Button>
            </>
          }
        >
          尚未检测到可用的 <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">adb</code>。点击下方按钮按锁定 SHA-256 自动下载官方 Google{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">platform-tools</code> 到{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">$YDOPEN_HOME/tools/</code>。
        </CalloutBanner>
      )}

      {mode === 'disconnected' && (
        <CalloutBanner
          icon={Usb}
          tone="neutral"
          title="等待有道词典笔接入（USB 或无线 SSH 隧道）"
          badgeText="未连接"
          actions={
            (hasGoldenBackup || snapshot.backups.length > 0) ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => onNavigate('system')}
              >
                <HardDrive />
                浏览本地母盘与派生镜像库 ({snapshot.backups.length} 份备份 /{' '}
                {snapshot.derivedImages.length} 份魔改镜像)
                <ArrowRight />
              </Button>
            ) : undefined
          }
        >
          请使用支持数据传输的 USB 线连接词典笔，或在下方选择已配对的无线设备通过 OpenSSH 隧道免插线连接：已硬化设备开机即自动上线{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">ydopen-agent</code>；真原厂设备请在词典笔「设置 → 法律监管」底部连续点击约 15 次开启 ADB。
        </CalloutBanner>
      )}

      {(mode === 'disconnected' || mode === 'no-adb') && wirelessDevices.length > 0 && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <div className="flex size-7 items-center justify-center rounded-md border border-sky-500/25 bg-sky-500/10 text-sky-600 dark:text-sky-400">
                <Wifi className="size-3.5" />
              </div>
              <div>
                <CardTitle>已配对的无线设备（OpenSSH 隧道）</CardTitle>
                <CardDescription>
                  通过本地端口转发加密连接设备 127.0.0.1:19461，免插线使用全部日常工具箱能力
                </CardDescription>
              </div>
            </div>
            <Badge variant="info">{wirelessDevices.length} 台已配对</Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5">
            {wirelessDevices.map((dev) => {
              const discovered = discoveredByPairedId.get(dev.id) ?? null;
              const preferredIp = discovered?.ip ?? dev.lastIps[0] ?? '';
              const preferredPort = discovered?.sshPort ?? dev.port;
              const inputIp = wirelessIpInputs[dev.id] ?? preferredIp;
              return (
                <div
                  key={dev.id}
                  className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-muted/30 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">{dev.label}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {maskSerial(dev.id, privacyMode)}
                      </span>
                      {discovered && (
                        <Badge variant="success" className="h-4 px-1.5 text-[10px]">
                          局域网已发现
                        </Badge>
                      )}
                    </div>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      固定主机公钥 · Port {preferredPort}
                      {discovered
                        ? ` · 实时 IP ${maskIp(discovered.ip, privacyMode)}`
                        : dev.lastIps.length > 0
                          ? ` · 上次 IP ${maskIp(dev.lastIps[0]!, privacyMode)}`
                          : ' · 请填入当前 Wi-Fi IP'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="text"
                      value={privacyMode && !wirelessIpInputs[dev.id] && inputIp ? maskIp(inputIp, true) : inputIp}
                      placeholder="词典笔局域网 IP（如 192.168.1.100）"
                      aria-label={`${dev.label} 局域网 IP`}
                      className="h-8 w-44 font-mono text-xs"
                      onChange={(ev) =>
                        setWirelessIpInputs((prev) => ({ ...prev, [dev.id]: ev.target.value }))
                      }
                    />
                    <Button
                      type="button"
                      size="xs"
                      disabled={Boolean(busyLabel) || !inputIp.trim()}
                      onClick={() =>
                        void onRunAction('建立无线 SSH 隧道', async () => {
                          const targetIp = (wirelessIpInputs[dev.id] ?? preferredIp).trim();
                          const next = await desktopApi().connectWirelessDevice(
                            dev.id,
                            targetIp,
                            preferredPort,
                          );
                          onSnapshotChange(next);
                          onNotice(
                            privacyMode
                              ? '已通过 OpenSSH 隧道无线连接词典笔'
                              : `已通过 OpenSSH 隧道连接 ${targetIp}`,
                          );
                        })
                      }
                    >
                      <Wifi className="size-3" />
                      无线连接
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="移除无线配对"
                      disabled={Boolean(busyLabel)}
                      className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                      onClick={() =>
                        void onRunAction('移除无线配对', async () => {
                          const next = await desktopApi().removeWirelessDevice(dev.id);
                          onSnapshotChange(next);
                          onNotice('已移除该设备的无线配对记录');
                        })
                      }
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {(mode === 'stock-needs-root' || mode === 'hardened-needs-root') && (
        <CalloutBanner
          icon={ShieldAlert}
          tone="warning"
          title={
            mode === 'hardened-needs-root'
              ? '检测到硬化系统，等待设备 ADB root 权限以进入维护模式'
              : '已识别受支持的原厂固件，等待设备 ADB root 权限'
          }
          badgeText={`OS ${preRoot?.osVersion ?? '未知'}`}
          actions={
            <Button
              type="button"
              variant="outline"
              disabled={Boolean(busyLabel)}
              onClick={() =>
                void onRunAction('重新检测设备权限', async () => {
                  const next = await desktopApi().connectDevice();
                  onSnapshotChange(next);
                })
              }
            >
              <RefreshCw />
              重新检测
            </Button>
          }
        >
          已识别设备系统版本为{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            {preRoot?.osVersion}
          </code>
          。全量分区备份与底层维护需要当前 USB 会话具备原厂{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            ADB root (uid=0)
          </code>{' '}
          权限，请先通过合法途径获取后切回本窗口（将自动检测并接管）。
        </CalloutBanner>
      )}

      {mode === 'unsupported-firmware' && (
        <CalloutBanner
          icon={AlertTriangle}
          tone="danger"
          title="当前设备固件尚未纳入默认适配范围"
          badgeText="暂未适配"
        >
          {preRoot?.unsupportedReason ??
            '当前硬件型号或 OS 版本超出已验证范围，已进入只读提示状态。'}
        </CalloutBanner>
      )}

      {mode === 'hardened-agent-offline' && (
        <CalloutBanner
          icon={Zap}
          tone="warning"
          title="已进入 ydopen-adbd 维护模式（ydopen-agent 当前未响应）"
          badgeText="秒级热修复"
          actions={
            <Button
              type="button"
              disabled={Boolean(busyLabel)}
              onClick={() =>
                void onRunAction('热修复 Agent', async () => {
                  const next = await desktopApi().hotUpdateAgent();
                  onSnapshotChange(next);
                  onNotice('ydopen-agent 已部署并重新上线！');
                })
              }
            >
              <Zap />
              一键秒级热修复 ydopen-agent
            </Button>
          }
        >
          当前已通过{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            ydopen-adbd root
          </code>{' '}
          维护通道连上设备，可直接前往「系统与备份」使用刷写台，或点击按钮将内置静态 ARMv7{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            ydopen-agent
          </code>{' '}
          推送至 <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">/userdisk/ydopen/bin/</code> 并立即拉起守护服务。
        </CalloutBanner>
      )}

      {snapshot.connection.agentNeedsHotSync && snapshot.agent.reachable && (
        <CalloutBanner
          icon={Zap}
          tone="warning"
          title={
            snapshot.agent.runningFrom === 'rootfs-fallback'
              ? '当前正在运行只读槽保底版 ydopen-agent'
              : '设备端 ydopen-agent 可秒级热更新至桌面端内置新版'
          }
          badgeText="免刷机 1 秒同步"
          actions={
            <Button
              type="button"
              disabled={Boolean(busyLabel)}
              onClick={() =>
                void onRunAction('热更新 Agent', async () => {
                  const next = await desktopApi().hotUpdateAgent();
                  onSnapshotChange(next);
                  onNotice('已将内置 ydopen-agent 秒级热更新至 /userdisk/ydopen/bin/！');
                })
              }
            >
              <Zap />
              立即 1 秒热更新 Agent
            </Button>
          }
        >
          设备当前运行{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            v{snapshot.agent.version}
          </code>
          （来源：
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            {snapshot.agent.runningFrom ?? 'unknown'}
          </code>
          ），桌面端内置版本为{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            v{YDOPEN_BUNDLED_AGENT_VERSION}
          </code>
          （Epoch {YDOPEN_PROTOCOL_EPOCH}）。
        </CalloutBanner>
      )}

      {mode === 'stock-root-ready' && (
        <CalloutBanner
          icon={ShieldAlert}
          tone="info"
          title="已接入原厂词典笔（ADB root 已就绪）"
          badgeText="原厂未硬化"
          actions={
            <Button type="button" onClick={() => onNavigate('system')}>
              <HardDrive />
              {hasGoldenBackup
                ? '前往系统与备份派生 / 刷入魔改镜像'
                : '前往系统与备份创建原厂全量母盘'}
              <ArrowRight />
            </Button>
          }
        >
          {hasGoldenBackup
            ? '本地已存在通过校验的原厂全量母盘备份。可随时前往「系统与备份」从母盘纯净派生魔改系统并刷入闲置槽，永久开启免连点 ADB、OpenSSH 与后台 Agent。'
            : '首次初始化前，请先前往「系统与备份」创建一份受防删保护的「原厂全量母盘备份」（含 12 个引导分区、原厂系统镜像与 userdata 快照），随后从母盘派生制作魔改镜像。'}
        </CalloutBanner>
      )}

      {showStandbySyncPrompt && overview && (
        <CalloutBanner
          icon={Layers}
          tone="warning"
          title={`建议将硬化镜像同步至对侧备用槽（${overview.inactiveSlot}）`}
          badgeText="双槽热备双保险"
          onDismiss={onDismissStandbySyncPrompt}
          dismissLabel="关闭此提示（不再提醒当前备用槽）"
          actions={
            <Button type="button" onClick={() => onNavigate('system')}>
              <Layers />
              前往 A/B 刷写台同步备用槽（不切槽）
              <ArrowRight />
            </Button>
          }
        >
          当前活动槽{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            {overview.activeSlot}
          </code>{' '}
          已运行 Ydopen 硬化系统且在 <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">misc</code> 中完成固化，但对侧备用槽{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
            {overview.inactiveSlot}
          </code>{' '}
          仍为原厂系统。同步覆盖备用槽后双槽均具备防静默 OTA 与双通道救援保底。
        </CalloutBanner>
      )}

      {/* 2. 主视觉工作台：实机身份 + 936×280 词典笔机身视窗 + 快捷操作坞 */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-[15px]">
                {hardwareModel ? '有道词典笔实机控制台' : '词典笔工作台'}
              </CardTitle>
              <Badge
                variant={
                  overview?.activeSlotHardened
                    ? 'success'
                    : overview || preRoot
                      ? 'warning'
                      : 'secondary'
                }
              >
                {overview?.activeSlotHardened
                  ? '魔改系统'
                  : overview || preRoot
                    ? '原厂系统'
                    : '未连接'}
              </Badge>
              {overview && (
                <Badge variant={overview.otaDisabled ? 'info' : 'outline'}>
                  {overview.otaDisabled ? '静默 OTA 已屏蔽' : '原厂 OTA 开启'}
                </Badge>
              )}
            </div>

            <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11.5px]">
              <span>{hardwareModel ?? '未接入硬件'}</span>
              {osVersion && (
                <>
                  <span className="text-border">·</span>
                  <span>OS {osVersion}</span>
                </>
              )}
              {recipeTag && (
                <>
                  <span className="text-border">·</span>
                  <span className="text-foreground/85">{recipeTag}</span>
                </>
              )}
              {serial && (
                <>
                  <span className="text-border">·</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() =>
                          copyWithFeedback(
                            'serial',
                            serial,
                            privacyMode
                              ? '已复制设备序列号'
                              : `已复制设备序列号：${serial}`,
                          )
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <span>SN {maskSerial(serial, privacyMode)}</span>
                        {copiedTarget === 'serial' ? (
                          <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="size-3 opacity-70" />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>点击复制 USB 序列号</TooltipContent>
                  </Tooltip>
                </>
              )}
            </CardDescription>
          </div>

          {hasControl && (
            <div className="flex shrink-0 items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={!snapshot.agent.reachable}
                      onClick={() => void desktopApi().openScreenSimulator()}
                    >
                      <Monitor />
                      实时同屏
                      <ArrowRight />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {snapshot.agent.reachable
                    ? '弹出独立透明词典笔模拟器窗口'
                    : '需 ydopen-agent 在线后方可开启实时同屏'}
                </TooltipContent>
              </Tooltip>
            </div>
          )}
        </CardHeader>

        <CardContent className="flex flex-col gap-4 pt-4">
          {/* 有道词典笔 X8 1:1 拟真机身 + 936×280 极简硬件遥测面板 */}
          <YoudaoX8DeviceFrame
            screenshot={null}
            hasControl={hasControl}
            busy={Boolean(busyLabel)}
            onCapture={handleCaptureScreen}
            liveScreenOverlay={
              hasControl ? (
                <DeviceTelemetryGauges
                  overview={overview}
                  agentOnline={snapshot.agent.reachable}
                  uptimeSec={snapshot.agent.uptimeSec}
                />
              ) : undefined
            }
          />

          {/* 快捷控制栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <Button
                      type="button"
                      disabled={
                        Boolean(busyLabel) ||
                        !primaryIp ||
                        !snapshot.agent.ssh?.running
                      }
                      onClick={() => {
                        if (!primaryIp) return;
                        void onRunAction('启动 SSH 终端', async () => {
                          await desktopApi().openSshTerminal(primaryIp, sshPort);
                        });
                      }}
                    >
                      <Terminal />
                      打开本机终端 SSH
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {primaryIp && snapshot.agent.ssh?.running
                    ? `在本机默认终端拉起 ${maskSshCommand(sshCmd ?? '', privacyMode)}`
                    : '需词典笔已连接 Wi-Fi 且 OpenSSH 服务正在运行'}
                </TooltipContent>
              </Tooltip>

              {sshCmd && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    copyWithFeedback(
                      'ssh',
                      sshCmd,
                      privacyMode ? '已复制 SSH 命令' : `已复制 SSH 命令：${sshCmd}`,
                    )
                  }
                  className="font-mono text-[11.5px]"
                >
                  {copiedTarget === 'ssh' ? (
                    <Check className="text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy />
                  )}
                  {maskSshCommand(sshCmd, privacyMode)}
                </Button>
              )}

              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyLabel) || !hasControl}
                onClick={handleCaptureScreen}
              >
                <Camera />
                亮屏抓屏
              </Button>

              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyLabel) || !hasControl}
                onClick={() =>
                  void onRunAction(
                    snapshot.miniapp.installed ? '亮屏启动面板' : '安装并打开面板',
                    async () => {
                      const next = snapshot.miniapp.installed
                        ? await desktopApi().launchMiniapp()
                        : await desktopApi().installMiniapp();
                      onSnapshotChange(next);
                      onNotice('已在词典笔屏幕唤醒并打开 Ydopen 面板');
                    },
                  )
                }
              >
                <AppWindow />
                {snapshot.miniapp.installed
                  ? '在笔端唤醒 Ydopen'
                  : '安装并打开笔端 Ydopen'}
              </Button>
            </div>

            {/* 优雅的 shadcn AlertDialog 替代 window.confirm */}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={Boolean(busyLabel) || !hasControl}
                  className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                >
                  <RotateCcw />
                  重启设备
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>确认立即重启词典笔？</AlertDialogTitle>
                  <AlertDialogDescription>
                    此次常规重启不会修改 <code className="font-mono text-foreground">misc</code> 分区的 A/B 系统槽选择。重启耗时约 25 秒，开机后桌面端将自动重新接入。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>取消</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() =>
                      void onRunAction('重启词典笔', async () => {
                        await desktopApi().rebootDevice();
                        onNotice('已向词典笔下发重启指令，约 25 秒后自动重连。');
                      })
                    }
                  >
                    确认重启
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </CardContent>
      </Card>

      {/* 3. 核心遥测 Bento 双列卡片网格 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Card A: A/B 双系统槽拓扑 */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-foreground/80">
                <Layers className="size-3.5" />
              </div>
              <div>
                <CardTitle>A/B 双系统槽拓扑</CardTitle>
                <CardDescription>只读 EROFS 分区与引导槽固化状态</CardDescription>
              </div>
            </div>
            {overview && (
              <Badge variant={activeSlotConfirmed ? 'success' : 'warning'}>
                {activeSlotConfirmed
                  ? `主槽 ${overview.activeSlot} 已固化`
                  : '试启动 / 待固化'}
              </Badge>
            )}
          </CardHeader>

          <CardContent className="flex flex-col gap-3">
            {overview ? (
              <>
                <div className="flex flex-col gap-2.5">
                  {renderSlotVisualCard('_a', overview.abState.slotA)}
                  {renderSlotVisualCard('_b', overview.abState.slotB)}
                </div>

                <div className="flex items-center justify-between rounded-lg border border-border/80 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    本地黄金母盘{' '}
                    <strong className="font-mono text-foreground">
                      {goldenBackupCount}
                    </strong>{' '}
                    份 · 派生魔改镜像{' '}
                    <strong className="font-mono text-foreground">
                      {snapshot.derivedImages.length}
                    </strong>{' '}
                    份
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('system')}
                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-foreground/80 transition-colors hover:text-foreground"
                  >
                    刷写台
                    <ArrowRight className="size-3" />
                  </button>
                </div>
              </>
            ) : (
              <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
                连接词典笔后实时展示 A/B 双系统槽布局与 misc 引导优先级
              </div>
            )}
          </CardContent>
        </Card>

        {/* Card B: 词典笔应用与配套面板 */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-foreground/80">
                <AppWindow className="size-3.5" />
              </div>
              <div>
                <CardTitle>词典笔应用与配套面板</CardTitle>
                <CardDescription>笔端 Ydopen 面板与已装三方应用</CardDescription>
              </div>
            </div>
            {hasControl ? (
              <Badge variant={snapshot.miniapp.installed ? 'success' : 'secondary'}>
                {snapshot.installedApps.length > 0
                  ? `共 ${snapshot.installedApps.length} 个应用`
                  : snapshot.miniapp.installed
                    ? '配套已就绪'
                    : '待安装配套'}
              </Badge>
            ) : (
              <Badge variant="secondary">未连接</Badge>
            )}
          </CardHeader>

          <CardContent className="flex flex-col gap-3">
            {hasControl ? (
              <>
                {/* Ydopen 笔端配套面板状态与一键唤醒 */}
                <div
                  className={cn(
                    'flex items-center justify-between gap-2.5 rounded-lg border p-3 transition-colors',
                    snapshot.miniapp.installed
                      ? 'border-emerald-500/30 bg-emerald-500/[0.06]'
                      : 'border-border/85 bg-muted/40',
                  )}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-semibold text-foreground">
                        Ydopen 笔端配套面板
                      </span>
                      <Badge
                        variant={snapshot.miniapp.installed ? 'success' : 'outline'}
                        className="font-mono text-[10px]"
                      >
                        {snapshot.miniapp.installed
                          ? `v${snapshot.miniapp.version ?? '0.1.0'}`
                          : '未安装'}
                      </Badge>
                    </div>
                    <span className="truncate text-[11.5px] text-muted-foreground">
                      {snapshot.miniapp.installed
                        ? '支持脱离电脑在笔端查看系统、开关服务与日志'
                        : '安装后可在词典笔屏幕直接查看状态、管理服务与日志'}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant={snapshot.miniapp.installed ? 'secondary' : 'default'}
                    disabled={Boolean(busyLabel)}
                    onClick={() =>
                      void onRunAction(
                        snapshot.miniapp.installed ? '亮屏启动面板' : '安装并打开面板',
                        async () => {
                          const next = snapshot.miniapp.installed
                            ? await desktopApi().launchMiniapp()
                            : await desktopApi().installMiniapp();
                          onSnapshotChange(next);
                          onNotice('已在词典笔屏幕唤醒并打开 Ydopen 面板');
                        },
                      )
                    }
                  >
                    <Play className="size-3" />
                    {snapshot.miniapp.installed ? '唤醒' : '安装'}
                  </Button>
                </div>

                {/* 三方自制应用列表或统计概览 */}
                {thirdPartyApps.length > 0 ? (
                  <div className="flex flex-col gap-1.5 rounded-lg border border-border/80 bg-muted/40 p-2.5">
                    <div className="flex items-center justify-between px-0.5 text-[11px] text-muted-foreground">
                      <span>已装三方 / 自制应用</span>
                      <span className="font-mono">{thirdPartyApps.length} 个</span>
                    </div>
                    <div className="flex flex-col divide-y divide-border/60">
                      {thirdPartyApps.slice(0, 2).map((app) => (
                        <div
                          key={app.appId}
                          className="flex items-center justify-between gap-2 py-1.5 first:pt-1 last:pb-0.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {app.appName}
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                              v{app.version}
                            </span>
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={Boolean(busyLabel)}
                            onClick={() =>
                              void onRunAction(`启动 ${app.appName}`, async () => {
                                const next = await desktopApi().launchApp(app.appId);
                                onSnapshotChange(next);
                                onNotice(`已在词典笔亮屏启动「${app.appName}」`);
                              })
                            }
                            className="h-6 px-2 text-[11px] text-foreground/80 hover:text-foreground"
                          >
                            <Play className="size-2.5" />
                            启动
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between rounded-lg border border-border/80 bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
                    <span>尚未安装其他三方 `.amr` 应用，支持拖拽安装与源码快编直推</span>
                  </div>
                )}

                <div className="flex items-center justify-between rounded-lg border border-border/80 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    三方应用{' '}
                    <strong className="font-mono text-foreground">
                      {thirdPartyApps.length}
                    </strong>{' '}
                    个 · 原厂内置{' '}
                    <strong className="font-mono text-foreground">
                      {systemAppsCount}
                    </strong>{' '}
                    个
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('apps')}
                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-foreground/80 transition-colors hover:text-foreground"
                  >
                    应用管理
                    <ArrowRight className="size-3" />
                  </button>
                </div>
              </>
            ) : (
              <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
                连接词典笔后实时展示配套面板状态与已装三方应用快捷入口
              </div>
            )}
          </CardContent>
        </Card>

        {/* Card C: 无线网络与后台守护服务 */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-foreground/80">
                <Wifi className="size-3.5" />
              </div>
              <div>
                <CardTitle>无线网络与守护服务</CardTitle>
                <CardDescription>Agent 回环通道、OpenSSH 与 USB 自启</CardDescription>
              </div>
            </div>
            <Badge variant={snapshot.agent.reachable ? 'success' : 'secondary'}>
              {snapshot.agent.reachable ? 'Agent 守护中' : 'Agent 未运行'}
            </Badge>
          </CardHeader>

          <CardContent className="flex flex-col divide-y divide-border/70">
            <div className="flex items-center justify-between gap-3 pb-2.5 text-xs">
              <span className="flex items-center gap-2 text-muted-foreground">
                <Wifi className="size-3.5 text-muted-foreground/80" />
                Wi-Fi 局域网 IP
              </span>
              {primaryIp ? (
                <button
                  type="button"
                  onClick={() =>
                    copyWithFeedback(
                      'ip',
                      primaryIp,
                      privacyMode ? '已复制 Wi-Fi IP' : `已复制 IP：${primaryIp}`,
                    )
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-foreground transition-colors hover:text-sky-600 dark:hover:text-sky-300"
                >
                  <span>
                    {wifiIps.map((ip) => maskIp(ip, privacyMode)).join(', ')}
                  </span>
                  {copiedTarget === 'ip' ? (
                    <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="size-3 text-muted-foreground" />
                  )}
                </button>
              ) : (
                <span className="font-mono text-muted-foreground">未连接 Wi-Fi</span>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <span className="flex items-center gap-2 text-muted-foreground">
                <Activity className="size-3.5 text-muted-foreground/80" />
                ydopen-agent 守护
              </span>
              <span className="font-mono text-foreground">
                {snapshot.agent.reachable
                  ? `PID ${snapshot.agent.pid} · ${snapshot.agent.runningFrom ?? 'userdisk'} · ${formatUptime(snapshot.agent.uptimeSec)}`
                  : '离线'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <span className="flex items-center gap-2 text-muted-foreground">
                <KeyRound className="size-3.5 text-muted-foreground/80" />
                OpenSSH 服务
              </span>
              <span className="font-mono text-foreground">
                {snapshot.agent.ssh
                  ? `${
                      snapshot.agent.ssh.active
                        ? snapshot.agent.ssh.running
                          ? `Port ${snapshot.agent.ssh.port}`
                          : '守护拉起中'
                        : snapshot.agent.ssh.enabled
                          ? '临时停止 (开机自启)'
                          : '已停止'
                    } · ${snapshot.agent.ssh.authorizedKeysCount ?? 0} 把免密公钥`
                  : '—'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <span className="flex items-center gap-2 text-muted-foreground">
                <Usb className="size-3.5 text-muted-foreground/80" />
                USB ADB 系统服务
              </span>
              <span className="font-mono text-foreground">
                {snapshot.agent.usb
                  ? snapshot.agent.usb.adbEnabled
                    ? snapshot.agent.usb.adbActive
                      ? '常驻守护（免连点 15 次）'
                      : '已临时停用（下次开机自启）'
                    : snapshot.agent.usb.adbActive
                      ? '当前手动开启（开机不自启）'
                      : '已关闭'
                  : '—'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <span className="flex items-center gap-2 text-muted-foreground">
                <ShieldCheck className="size-3.5 text-muted-foreground/80" />
                自制应用防清退
              </span>
              <span className="font-mono text-foreground">
                {snapshot.agent.miniappGuard
                  ? snapshot.agent.miniappGuard.active
                    ? snapshot.agent.reachable && snapshot.agent.miniappGuard.enabled
                      ? '保护生效（持续守护）'
                      : '保护生效'
                    : snapshot.agent.reachable && snapshot.agent.miniappGuard.enabled
                      ? '已临时暂停（下次开机自启）'
                      : '已关闭'
                  : '—'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <span className="flex items-center gap-2 text-muted-foreground">
                <Wifi className="size-3.5 text-muted-foreground/80" />
                免插线无线隧道
              </span>
              {isWireless ? (
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sky-600 dark:text-sky-400">
                    已连接（{snapshot.connection.wirelessHost ? maskIp(snapshot.connection.wirelessHost, privacyMode) : 'SSH'}）
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={Boolean(busyLabel)}
                    onClick={() =>
                      void onRunAction('断开无线连接', async () => {
                        const next = await desktopApi().disconnectWirelessDevice();
                        onSnapshotChange(next);
                        onNotice('已断开无线 SSH 隧道');
                      })
                    }
                  >
                    <Unplug className="size-3" />
                    断开
                  </Button>
                </div>
              ) : snapshot.agent.reachable ? (
                <div className="flex items-center gap-2">
                  <span className="font-mono text-muted-foreground">
                    {currentPairedWireless ? '已配对（可拔线直连）' : '未配对'}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={Boolean(busyLabel)}
                    onClick={() =>
                      void onRunAction('配对无线 SSH 隧道', async () => {
                        const res = await desktopApi().pairWirelessDevice();
                        onSnapshotChange(res.snapshot);
                        onNotice('无线 SSH 隧道配对完成！拔掉数据线后可在首页一键无线连接。');
                      })
                    }
                  >
                    <Wifi className="size-3" />
                    {currentPairedWireless ? '刷新配对' : '一键配对无线'}
                  </Button>
                </div>
              ) : (
                <span className="font-mono text-muted-foreground">—</span>
              )}
            </div>

            <div className="flex items-center justify-end pt-2.5">
              <button
                type="button"
                onClick={() => onNavigate('services')}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-foreground/80 transition-colors hover:text-foreground"
              >
                管理全部系统服务
                <ArrowRight className="size-3" />
              </button>
            </div>
          </CardContent>
        </Card>

        {/* Card D: 硬件与安全防护基线 */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-foreground/80">
                <Shield className="size-3.5" />
              </div>
              <div>
                <CardTitle>硬件与安全防护基线</CardTitle>
                <CardDescription>板型指纹、防回写保护与母盘状态</CardDescription>
              </div>
            </div>
            <Badge variant={hasGoldenBackup ? 'success' : 'warning'}>
              {hasGoldenBackup ? '母盘已保护' : '尚无母盘'}
            </Badge>
          </CardHeader>

          <CardContent className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-2.5">
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Cpu className="size-3" />
                硬件板型
              </span>
              <span className="truncate font-mono text-xs text-foreground">
                {hardwareModel ?? '—'}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-2.5">
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Layers className="size-3" />
                系统版本 / 配方
              </span>
              <span className="truncate font-mono text-xs text-foreground">
                {osVersion ?? '—'}
                {recipeTag ? ` · ${recipeTag}` : ''}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-2.5">
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Lock className="size-3" />
                静默 OTA 屏蔽
              </span>
              <span className="truncate font-mono text-xs text-foreground">
                {overview
                  ? overview.otaDisabled
                    ? '已屏蔽 (runOtaMgr.orig)'
                    : '原厂未屏蔽'
                  : '—'}
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/40 p-2.5">
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <ShieldCheck className="size-3" />
                原厂全量母盘
              </span>
              <span className="truncate font-mono text-xs text-foreground">
                {hasGoldenBackup
                  ? `已就绪 (${goldenBackupCount} 份防删母盘)`
                  : '首次刷机前必选'}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
