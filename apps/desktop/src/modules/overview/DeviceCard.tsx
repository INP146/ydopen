import {
  AppWindow,
  ArrowRight,
  Camera,
  Check,
  Copy,
  Monitor,
  RotateCcw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
import { SERVICE_SSH, type AppSnapshot } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { DeviceTelemetryGauges } from '../../components/DeviceTelemetryGauges.js';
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
import { Badge } from '../../components/ui/badge.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip.js';
import { YoudaoX8DeviceFrame } from '../../components/YoudaoX8DeviceFrame.js';
import { maskSerial, maskSshCommand } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { findService } from '../services/serviceModel.js';
import { activeRecipeTag } from './panels.js';

/** 设备身份、拟真机身遥测与快捷操作 */
export function DeviceCard({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}) {
  const [copiedTarget, setCopiedTarget] = useState<'ssh' | 'serial' | null>(null);
  const { privacyMode } = usePrivacy();

  const overview = snapshot.root.overview;
  const { preRoot, serial } = snapshot.connection;
  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const primaryIp = snapshot.agent.access?.ssh.wifiIps[0] ?? null;
  const sshPort = snapshot.agent.access?.ssh.port ?? 22;
  const sshRunning = findService(snapshot, SERVICE_SSH)?.state === 'running';
  const sshReady = Boolean(!busyLabel && primaryIp && sshRunning);
  const sshCmd = primaryIp
    ? sshPort === 22
      ? `ssh root@${primaryIp}`
      : `ssh -p ${sshPort} root@${primaryIp}`
    : null;
  const recipeTag = activeRecipeTag(snapshot);
  const hardwareModel = overview?.hardwareModel ?? preRoot?.hardwareModel ?? null;
  const osVersion = overview?.osVersion ?? preRoot?.osVersion ?? null;

  function copyWithFeedback(target: 'ssh' | 'serial', value: string, toastLabel: string) {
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

  function handleOpenSsh() {
    if (!primaryIp) return;
    void onRunAction('启动 SSH 终端', async () => {
      await desktopApi().openSshTerminal(primaryIp, sshPort);
    });
  }

  return (
    <Card className="overflow-hidden">
      {/* 头部：标题与实时同屏锁在同一行，元信息独占下方整宽 */}
      <div className="flex flex-col gap-1.5 px-5 pt-4 pb-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
              {hardwareModel ? '有道词典笔' : '词典笔工作台'}
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
              <span
                className={
                  overview?.activeSlotHardened
                    ? 'size-1.5 rounded-full bg-emerald-500'
                    : overview || preRoot
                      ? 'size-1.5 rounded-full bg-amber-500'
                      : 'size-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500'
                }
              />
              {overview?.activeSlotHardened
                ? '硬化系统'
                : overview || preRoot
                  ? '原厂系统'
                  : '未连接'}
            </span>
            {overview &&
              (overview.otaDisabled ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">
                  <ShieldCheck className="size-3 opacity-80" />
                  OTA 已屏蔽
                </span>
              ) : (
                <Badge variant="warning" className="rounded-full">
                  原厂 OTA 开启
                </Badge>
              ))}
          </div>

          {hasControl && (
            <div className="flex shrink-0 items-center">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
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
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11.5px] text-muted-foreground">
          {osVersion ? (
            <span className="text-foreground/85">OS {osVersion}</span>
          ) : (
            <span>未接入硬件</span>
          )}
          {recipeTag && (
            <>
              <span className="text-border">·</span>
              <span>{recipeTag}</span>
            </>
          )}
          {hardwareModel && (
            <>
              <span className="text-border">·</span>
              <span className="truncate opacity-80" title={hardwareModel}>
                {hardwareModel}
              </span>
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
        </div>
      </div>

      {/* 中段：内凹微光展示台，衬托 X8 拟真机身与 936×280 硬件遥测 */}
      <div className="px-5 pb-4">
        <div className="relative overflow-hidden rounded-xl border border-border/55 bg-gradient-to-b from-muted/40 via-muted/20 to-muted/40 px-4 py-4 sm:px-6 sm:py-5 dark:from-zinc-950/75 dark:via-zinc-950/50 dark:to-zinc-950/85">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(65%_85%_at_50%_0%,rgba(255,255,255,0.06),transparent)]"
          />
          <div className="relative">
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
          </div>
        </div>
      </div>

      {/* 底栏：与下方 Bento 卡片统一质感的紧凑快捷控制条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* SSH 终端 + 命令复制连体控件 */}
          {sshCmd ? (
            <div className="inline-flex h-7 items-stretch overflow-hidden rounded-md border border-border bg-card/90 shadow-2xs">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    disabled={!sshReady}
                    onClick={handleOpenSsh}
                    className="inline-flex cursor-pointer items-center gap-1.5 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-45"
                  >
                    <Terminal className="size-3.5 text-muted-foreground" />
                    <span>打开终端</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {sshReady
                    ? `在本机默认终端拉起 ${maskSshCommand(sshCmd, privacyMode)}`
                    : '需 OpenSSH 服务正在运行'}
                </TooltipContent>
              </Tooltip>

              <span className="w-px bg-border/80" aria-hidden="true" />

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() =>
                      copyWithFeedback(
                        'ssh',
                        sshCmd,
                        privacyMode ? '已复制 SSH 命令' : `已复制 SSH 命令：${sshCmd}`,
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 px-2.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <span>{maskSshCommand(sshCmd, privacyMode)}</span>
                    {copiedTarget === 'ssh' ? (
                      <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="size-3 opacity-75" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent>点击复制 SSH 命令</TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <span>
                  <Button type="button" variant="outline" size="sm" disabled>
                    <Terminal />
                    打开终端 SSH
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>需词典笔已连接 Wi-Fi 且 OpenSSH 服务正在运行</TooltipContent>
            </Tooltip>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={Boolean(busyLabel) || !hasControl}
            onClick={handleCaptureScreen}
          >
            <Camera />
            亮屏抓屏
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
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
            {snapshot.miniapp.installed ? '在笔端唤醒 Ydopen' : '安装并打开笔端 Ydopen'}
          </Button>
        </div>

        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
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
                此次常规重启不会修改 <code className="font-mono text-foreground">misc</code>{' '}
                分区的 A/B 系统槽选择。重启耗时约 25 秒，开机后桌面端将自动重新接入。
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
    </Card>
  );
}
