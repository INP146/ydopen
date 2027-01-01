import {
  Eye,
  EyeOff,
  Layers,
  Monitor,
  Moon,
  PackageCheck,
  RefreshCw,
  Sun,
  Unplug,
  Usb,
  Wifi,
  Zap,
} from 'lucide-react';
import type { AppSnapshot, ThemeMode } from '../../shared/ipc.js';
import { maskIp, maskSerial } from '../lib/privacy.js';
import { nextThemeMode } from '../lib/theme.js';
import { cn } from '../lib/utils.js';
import type { OverviewNotice } from '../modules/overview/notice.js';
import { describeConnectionBadge, type ToolboxModuleKey } from '../navigation.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select.js';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip.js';

export interface TopbarProps {
  snapshot: AppSnapshot | null;
  themeMode: ThemeMode;
  privacyMode: boolean;
  busyLabel: string | null;
  autoConnecting: boolean;
  showStandbySyncPrompt: boolean;
  /** 当前页面已经显示的提示，顶栏不再重复 */
  noticeOnPage: OverviewNotice['kind'] | null;
  onThemeModeChange: (mode: ThemeMode) => void;
  onTogglePrivacyMode: () => void;
  onRefresh: () => void;
  onSelectDevice: (serial: string | null) => void;
  onHotUpdateAgent: () => void;
  onSyncCompanionMiniapp: () => void;
  onDisconnectWireless: () => void;
  onJumpToModule: (moduleKey: ToolboxModuleKey) => void;
}

const IS_MAC_RENDERER =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/i.test(navigator.userAgent);

const TONE_TO_BADGE_VARIANT = {
  ok: 'success',
  warn: 'warning',
  danger: 'danger',
  muted: 'secondary',
} as const;

export function Topbar({
  snapshot,
  themeMode,
  privacyMode,
  busyLabel,
  autoConnecting,
  showStandbySyncPrompt,
  noticeOnPage,
  onThemeModeChange,
  onTogglePrivacyMode,
  onRefresh,
  onSelectDevice,
  onHotUpdateAgent,
  onSyncCompanionMiniapp,
  onDisconnectWireless,
  onJumpToModule,
}: TopbarProps) {
  const badge = describeConnectionBadge(snapshot, autoConnecting);
  const devices = snapshot?.devices ?? [];
  const isWireless = snapshot?.connection.transport === 'wireless';
  const wirelessHost = snapshot?.connection.wirelessHost ?? null;
  const selectedSerial =
    snapshot?.connection.serial ?? snapshot?.config.selectedSerial ?? '';
  const modelLabel =
    snapshot?.root.overview?.hardwareModel ??
    snapshot?.connection.preRoot?.hardwareModel ??
    null;
  const isBusy = Boolean(busyLabel) || autoConnecting;

  const themeLabel =
    themeMode === 'light'
      ? '当前浅色模式（点击切换深色）'
      : themeMode === 'dark'
        ? '当前深色模式（点击切换跟随系统）'
        : '当前跟随系统（点击切换浅色）';

  const privacyShortcut = IS_MAC_RENDERER ? '⌘⇧H' : 'Ctrl+Shift+H';
  const privacyLabel = privacyMode
    ? `演示脱敏已开启（点击恢复显示 · ${privacyShortcut}）`
    : `开启演示脱敏：隐藏序列号、IP、Wi-Fi、公钥、路径用户名并模糊相册（${privacyShortcut}）`;

  return (
    <header
      className={cn(
        'app-drag-region flex h-[52px] shrink-0 items-center justify-end gap-4 border-b border-border/80 bg-background/90 pr-4 backdrop-blur-md select-none',
        IS_MAC_RENDERER ? 'pl-[88px]' : 'pl-4',
      )}
    >
      {/* Right: Sync Actions, Target Device Selector, Connection Status, Theme & Refresh */}
      <div className="app-no-drag flex shrink-0 items-center gap-2">
        {snapshot?.connection.agentNeedsHotSync && noticeOnPage !== 'agent-sync' && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={Boolean(busyLabel)}
                className="border-amber-600/35 bg-amber-500/10 text-amber-700 hover:border-amber-500/60 hover:bg-amber-500/15 hover:text-amber-800 dark:border-amber-500/35 dark:text-amber-300 dark:hover:border-amber-400/60 dark:hover:text-amber-200"
                onClick={onHotUpdateAgent}
              >
                <Zap className="size-3" />
                Agent 秒级热更
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              设备端 ydopen-agent 与内置版本不一致或处于只读保底版，点击 1 秒推送热更新
            </TooltipContent>
          </Tooltip>
        )}

        {snapshot?.connection.miniappNeedsSync && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={Boolean(busyLabel)}
                className="border-sky-600/35 bg-sky-500/10 text-sky-700 hover:border-sky-500/60 hover:bg-sky-500/15 hover:text-sky-800 dark:border-sky-500/35 dark:text-sky-300 dark:hover:border-sky-400/60 dark:hover:text-sky-200"
                onClick={onSyncCompanionMiniapp}
              >
                <PackageCheck className="size-3" />
                配套应用可升级
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              词典笔端 Ydopen 面板版本与内置包不一致，点击一键升级并在笔端亮屏打开
            </TooltipContent>
          </Tooltip>
        )}

        {showStandbySyncPrompt && noticeOnPage !== 'standby-sync' && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={Boolean(busyLabel)}
                className="border-amber-600/30 bg-amber-500/10 text-amber-700 hover:border-amber-500/60 hover:bg-amber-500/15 hover:text-amber-800 dark:border-amber-500/30 dark:text-amber-300 dark:hover:border-amber-400/60 dark:hover:text-amber-200"
                onClick={() => onJumpToModule('system')}
              >
                <Layers className="size-3" />
                同步备用槽
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              当前活动槽已硬化，但对侧备用槽仍为原厂系统，建议同步为双槽热备
            </TooltipContent>
          </Tooltip>
        )}

        <div className="flex min-w-0 items-center gap-1.5">
          {isWireless ? (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="inline-flex h-7 items-center gap-2 rounded-md border border-sky-500/35 bg-sky-500/10 px-2.5 text-xs text-foreground shadow-2xs">
                    <Wifi className="size-3.5 text-sky-600 dark:text-sky-400" />
                    <span className="font-medium text-foreground">
                      {modelLabel ? '有道词典笔 X8' : '无线词典笔'}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {wirelessHost ? maskIp(wirelessHost, privacyMode) : maskSerial(selectedSerial, privacyMode)}
                    </span>
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  已通过 OpenSSH 隧道无线连接 · {wirelessHost ? maskIp(wirelessHost, privacyMode) : '局域网'}（序列号 {maskSerial(selectedSerial, privacyMode)}）
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={Boolean(busyLabel)}
                    onClick={onDisconnectWireless}
                  >
                    <Unplug className="size-3" />
                    断开无线
                  </Button>
                </TooltipTrigger>
                <TooltipContent>关闭当前 OpenSSH 本地转发隧道</TooltipContent>
              </Tooltip>
            </>
          ) : devices.length === 0 ? (
            <div className="inline-flex h-7 items-center gap-2 rounded-md border border-border bg-muted/60 px-2.5 text-xs text-muted-foreground">
              <Usb className="size-3.5 text-muted-foreground/80" />
              <span>未检测到 USB 设备</span>
            </div>
          ) : devices.length === 1 && devices[0] ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="inline-flex h-7 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-xs text-foreground shadow-2xs">
                  <span className="relative flex size-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-50 dark:bg-emerald-400" />
                    <span className="relative inline-flex size-2 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                  </span>
                  <span className="font-medium text-foreground">
                    {modelLabel ? '有道词典笔 X8' : 'USB 词典笔'}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {maskSerial(devices[0].serial, privacyMode)}
                  </span>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                {modelLabel
                  ? `${modelLabel} · 序列号 ${maskSerial(devices[0].serial, privacyMode)}`
                  : `USB 序列号 ${maskSerial(devices[0].serial, privacyMode)}`}
              </TooltipContent>
            </Tooltip>
          ) : (
            <Select
              value={selectedSerial}
              disabled={Boolean(busyLabel)}
              onValueChange={(val) => onSelectDevice(val || null)}
            >
              <SelectTrigger aria-label="选择目标词典笔" className="min-w-[190px] font-mono">
                <SelectValue placeholder="选择目标词典笔…" />
              </SelectTrigger>
              <SelectContent>
                {devices.map((dev, idx) => (
                  <SelectItem key={dev.serial} value={dev.serial} className="font-mono">
                    {privacyMode
                      ? `设备 #${idx + 1} · ${maskSerial(dev.serial, true)} (${dev.state})`
                      : `${dev.serial} (${dev.state})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <span>
              <Badge
                variant={TONE_TO_BADGE_VARIANT[badge.tone]}
                className="h-6 px-2.5"
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    badge.tone === 'ok' && 'bg-emerald-500 dark:bg-emerald-400',
                    badge.tone === 'warn' && 'bg-amber-500 dark:bg-amber-400',
                    badge.tone === 'danger' && 'bg-red-500 dark:bg-red-400',
                    badge.tone === 'muted' && 'bg-muted-foreground',
                  )}
                />
                {badge.label}
              </Badge>
            </span>
          </TooltipTrigger>
          <TooltipContent>{badge.detail}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={privacyLabel}
              aria-pressed={privacyMode}
              className={cn(
                privacyMode &&
                  'border-amber-600/45 bg-amber-500/12 text-amber-700 hover:border-amber-500/60 hover:bg-amber-500/18 hover:text-amber-800 dark:border-amber-500/40 dark:text-amber-300 dark:hover:border-amber-400/60 dark:hover:text-amber-200',
              )}
              onClick={onTogglePrivacyMode}
            >
              {privacyMode ? (
                <EyeOff className="size-3.5" />
              ) : (
                <Eye className="size-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{privacyLabel}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={themeLabel}
              onClick={() => onThemeModeChange(nextThemeMode(themeMode))}
            >
              {themeMode === 'light' ? (
                <Sun className="size-3.5" />
              ) : themeMode === 'dark' ? (
                <Moon className="size-3.5" />
              ) : (
                <Monitor className="size-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{themeLabel}</TooltipContent>
        </Tooltip>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={Boolean(busyLabel)}
          onClick={onRefresh}
        >
          <RefreshCw className={cn('size-3.5', isBusy && 'animate-spin')} />
          <span>{busyLabel ? `${busyLabel}…` : '刷新'}</span>
        </Button>
      </div>
    </header>
  );
}
