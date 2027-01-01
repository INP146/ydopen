import {
  Activity,
  AppWindow,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  HardDrive,
  KeyRound,
  Layers,
  Play,
  Usb,
  Wifi,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { MiniappIcon } from '../../components/MiniappIcon.js';
import { Badge } from '../../components/ui/badge.js';
import { Card } from '../../components/ui/card.js';
import { cn } from '../../lib/utils.js';
import type { ToolboxModuleKey } from '../../navigation.js';
import type { ServiceTone } from '../services/serviceModel.js';
import type {
  AccessPanelData,
  AppsPanelData,
  LibraryPanelData,
  OverviewPanel,
  RuntimePanelData,
  ServicesPanelData,
  SlotsPanelData,
} from './panels.js';

const PANEL_ICON: Record<OverviewPanel['kind'], LucideIcon> = {
  slots: Layers,
  services: Activity,
  apps: AppWindow,
  library: HardDrive,
  access: Wifi,
  runtime: Cpu,
};

const SERVICE_DOT: Record<ServiceTone, string> = {
  success: 'bg-emerald-500 ring-2 ring-emerald-500/20',
  info: 'bg-sky-500 ring-2 ring-sky-500/20',
  warning: 'bg-amber-500 ring-2 ring-amber-500/20',
  danger: 'bg-red-500 ring-2 ring-red-500/25',
  secondary: 'bg-zinc-400 dark:bg-zinc-500',
};

const SERVICE_TEXT: Record<ServiceTone, string> = {
  success: 'text-emerald-700 dark:text-emerald-400',
  info: 'text-sky-700 dark:text-sky-400',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-red-600 dark:text-red-400',
  secondary: 'text-muted-foreground',
};

interface CopyHelper {
  copiedKey: string | null;
  copy: (key: string, label: string, text: string) => void;
}

function OverviewCardFrame({
  panel,
  onNavigate,
  headerRight,
  children,
}: {
  panel: OverviewPanel;
  onNavigate: (moduleKey: ToolboxModuleKey) => void;
  headerRight?: ReactNode;
  children: ReactNode;
}) {
  const Icon = PANEL_ICON[panel.kind];
  return (
    <Card className="group/card flex flex-col justify-between overflow-hidden transition-colors hover:border-ring/40 @max-[959px]:@min-[600px]:last:odd:col-span-2">
      <div className="flex flex-1 flex-col p-4">
        <div className="mb-3 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate(panel.module)}
            className="group/title flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/70 text-muted-foreground transition-colors group-hover/title:border-border group-hover/title:text-foreground">
              <Icon className="size-3.5" />
            </span>
            <span className="truncate text-[13.5px] font-semibold tracking-tight text-foreground">
              {panel.title}
            </span>
          </button>

          {panel.alert && (
            <Badge variant={panel.alert.tone} className="h-5 shrink-0 px-1.5 text-[10.5px]">
              {panel.alert.text}
            </Badge>
          )}

          {headerRight}

          <button
            type="button"
            aria-label={`前往${panel.title}`}
            title={`前往${panel.title}`}
            onClick={() => onNavigate(panel.module)}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/75 transition-all hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring outline-none"
          >
            <ChevronRight className="size-3.5 transition-transform group-hover/card:translate-x-0.5" />
          </button>
        </div>

        <div className="flex flex-1 flex-col">{children}</div>
      </div>
    </Card>
  );
}

function SlotsCardBody({ panel }: { panel: SlotsPanelData }) {
  return (
    <div className="grid flex-1 grid-cols-2 gap-2.5">
      {panel.slots.map((slot) => {
        const activeHealthy = slot.active && slot.confirmed;
        const activeUnconfirmed = slot.active && !slot.confirmed;
        return (
          <div
            key={slot.slot}
            title={slot.recipeFull ?? undefined}
            className={cn(
              'flex flex-col justify-between rounded-lg border px-3 py-2.5 transition-colors',
              activeHealthy
                ? 'border-emerald-500/30 bg-emerald-500/[0.05]'
                : activeUnconfirmed
                  ? 'border-amber-500/35 bg-amber-500/[0.06]'
                  : slot.needsSync
                    ? 'border-amber-500/25 bg-amber-500/[0.03]'
                    : 'border-border/70 bg-muted/35',
            )}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-xs font-semibold text-foreground">{slot.slot} 槽</span>
              <span
                className={cn(
                  'inline-flex items-center gap-1 text-[10.5px] font-medium',
                  activeHealthy
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : activeUnconfirmed
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-muted-foreground',
                )}
              >
                {slot.active && (
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      activeHealthy ? 'bg-emerald-500' : 'bg-amber-500',
                    )}
                  />
                )}
                {slot.active ? (slot.confirmed ? '运行中' : '未确认') : '备用'}
              </span>
            </div>

            <div className="my-2">
              <div
                className={cn(
                  'truncate text-[13px] font-semibold tracking-tight',
                  slot.systemKind === 'unknown'
                    ? 'text-muted-foreground'
                    : slot.needsSync
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-foreground',
                )}
              >
                {slot.systemLabel}
              </div>
              <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                {slot.device}
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-border/50 pt-1.5 font-mono text-[10.5px] text-muted-foreground tabular-nums">
              <span>优先级 {slot.priority}</span>
              <span>试 {slot.triesRemaining}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ServicesCardBody({
  panel,
  onNavigate,
}: {
  panel: ServicesPanelData;
  onNavigate: (moduleKey: ToolboxModuleKey) => void;
}) {
  if (!panel.agentReachable && panel.items.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/70 bg-muted/25 px-3 py-6 text-xs text-muted-foreground">
        ydopen-agent 未运行，暂无法读取服务状态
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col justify-between gap-2">
      <div className="flex flex-col gap-1">
        {panel.items.map((item) => (
          <div
            key={item.id}
            title={item.title}
            className={cn(
              'flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs transition-colors',
              item.attention ? 'bg-red-500/[0.06]' : 'hover:bg-muted/50',
            )}
          >
            <span className={cn('size-2 shrink-0 rounded-full', SERVICE_DOT[item.tone])} />
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
              {item.name}
            </span>
            {!item.enabled && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                不自启
              </span>
            )}
            <span
              className={cn(
                'shrink-0 text-[11px] tabular-nums',
                item.uptime && item.tone === 'success'
                  ? 'text-muted-foreground'
                  : SERVICE_TEXT[item.tone],
              )}
            >
              {item.uptime && item.tone === 'success' ? item.uptime : item.stateLabel}
            </span>
          </div>
        ))}
      </div>

      {panel.hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => onNavigate('services')}
          className="cursor-pointer border-t border-border/50 pt-2 text-left text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          另有 {panel.hiddenCount} 项服务，点击查看全部
        </button>
      )}
    </div>
  );
}

function AppsCardBody({
  panel,
  deviceSerial,
  busy,
  onLaunchApp,
}: {
  panel: AppsPanelData;
  deviceSerial: string | null;
  busy: boolean;
  onLaunchApp: (appId: string, name: string) => void;
}) {
  return (
    <div className="flex flex-1 flex-col justify-between gap-2.5">
      <div className="flex flex-col gap-1">
        {panel.items.map((app) => (
          <div
            key={app.appId}
            className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/50"
          >
            <MiniappIcon
              appId={app.appId}
              version={app.version}
              serial={deviceSerial}
              isCompanion={app.isCompanion}
              sizeClass="size-6"
            />

            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="truncate text-xs font-medium text-foreground">{app.name}</span>
                {app.installed && app.version && (
                  <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                    v{app.version}
                  </span>
                )}
              </div>
            </div>

            {app.installed ? (
              <button
                type="button"
                disabled={busy}
                aria-label={`在笔端打开${app.name}`}
                onClick={() => onLaunchApp(app.appId, app.name)}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-ring/60 hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Play className="size-2.5 fill-current" />
                打开
              </button>
            ) : (
              <span className="shrink-0 text-[11px] text-muted-foreground">未安装</span>
            )}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between border-t border-border/50 pt-2 text-[11px] text-muted-foreground tabular-nums">
        <span>
          自装 {panel.thirdPartyCount} · 系统预置 {panel.systemCount}
        </span>
        {panel.hiddenCount > 0 && <span>+{panel.hiddenCount} 个未展开</span>}
      </div>
    </div>
  );
}

function LibraryCardBody({ panel }: { panel: LibraryPanelData }) {
  const hasGolden = panel.goldenCount > 0;
  const hasImages = panel.imageCount > 0;

  return (
    <div className="flex flex-1 flex-col gap-2.5">
      <div className="grid flex-1 grid-cols-2 gap-2.5">
        <div
          className={cn(
            'flex flex-col justify-between rounded-lg border px-3 py-2.5',
            hasGolden
              ? 'border-border/70 bg-muted/35'
              : 'border-amber-500/35 bg-amber-500/[0.06]',
          )}
        >
          <div className="text-[11px] text-muted-foreground">原厂母盘</div>
          <div className="my-1.5">
            <div
              className={cn(
                'text-base font-semibold tracking-tight tabular-nums',
                hasGolden ? 'text-foreground' : 'text-amber-700 dark:text-amber-400',
              )}
            >
              {hasGolden ? `${panel.goldenCount} 份` : '未创建'}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {panel.latestGoldenOs ?? '刷机前建议先备份'}
            </div>
          </div>
          {panel.latestGoldenDay && (
            <div className="truncate border-t border-border/50 pt-1.5 text-[10.5px] text-muted-foreground/80 tabular-nums">
              最近 {panel.latestGoldenDay}
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-border/70 bg-muted/35 px-3 py-2.5">
          <div className="text-[11px] text-muted-foreground">Ydopen 镜像</div>
          <div className="my-1.5">
            <div
              className={cn(
                'text-base font-semibold tracking-tight tabular-nums',
                hasImages ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {hasImages ? `${panel.imageCount} 份` : '暂无'}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {panel.latestImageDesc ?? '可由母盘派生'}
            </div>
          </div>
          {panel.latestImageDay && (
            <div className="truncate border-t border-border/50 pt-1.5 text-[10.5px] text-muted-foreground/80 tabular-nums">
              最近 {panel.latestImageDay}
            </div>
          )}
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-3 divide-x divide-border/60 rounded-lg border border-border/60 bg-muted/20 py-2 text-center">
        <div className="px-1.5">
          <div className="text-[10.5px] text-muted-foreground">日常备份</div>
          <div className="mt-0.5 text-xs font-medium text-foreground tabular-nums">
            {panel.dailyBackupCount} 份
          </div>
        </div>
        <div className="px-1.5">
          <div className="text-[10.5px] text-muted-foreground">OTA 包</div>
          <div className="mt-0.5 text-xs font-medium text-foreground tabular-nums">
            {panel.otaPackageCount} 个
          </div>
        </div>
        <div className="px-1.5">
          <div className="text-[10.5px] text-muted-foreground">本地占用</div>
          <div className="mt-0.5 truncate text-xs font-medium text-foreground tabular-nums">
            {panel.totalSizeText}
          </div>
        </div>
      </div>
    </div>
  );
}

function AccessCardBody({
  panel,
  clipboard,
}: {
  panel: AccessPanelData;
  clipboard: CopyHelper;
}) {
  return (
    <div className="flex flex-1 flex-col gap-2.5">
      {/* 在线时的连接通道与配对状态 */}
      {panel.connected && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={panel.transport === 'wireless' ? 'info' : 'secondary'}>
            {panel.transport === 'wireless' ? (
              <Wifi className="size-3" />
            ) : (
              <Usb className="size-3" />
            )}
            {panel.transport === 'wireless' ? '无线 SSH 隧道' : 'USB 直连'}
          </Badge>
          <Badge variant={panel.pairedCurrent ? 'success' : 'outline'}>
            {panel.pairedCurrent ? '已无线配对' : '未无线配对'}
          </Badge>
        </div>
      )}

      {/* Wi-Fi IP 与主机指纹（可一键复制） */}
      {panel.hasAccessInfo ? (
        <div className="flex flex-col gap-1.5">
          {panel.wifiIps.length > 0 ? (
            panel.wifiIps.map((ip) => {
              const key = `ip-${ip.raw}`;
              const isCopied = clipboard.copiedKey === key;
              return (
                <button
                  key={key}
                  type="button"
                  title="点击复制 Wi-Fi IP"
                  onClick={() => clipboard.copy(key, 'Wi-Fi IP', ip.raw)}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/35 px-2.5 py-1.5 text-left transition-colors hover:border-ring/60 hover:bg-muted/60"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Wifi className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="truncate font-mono text-xs font-medium text-foreground">
                      {ip.display}
                    </span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {isCopied ? (
                      <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="size-3" />
                    )}
                  </span>
                </button>
              );
            })
          ) : (
            <div className="flex items-center gap-1.5 rounded-lg border border-dashed border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground">
              <Wifi className="size-3 shrink-0 opacity-60" />
              <span>Wi-Fi 未连接</span>
            </div>
          )}

          {panel.hostFingerprint && (
            <button
              type="button"
              title={`点击复制主机指纹：${panel.hostFingerprint.display}`}
              onClick={() =>
                clipboard.copy('fingerprint', '主机指纹', panel.hostFingerprint!.raw)
              }
              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-left transition-colors hover:border-ring/60 hover:bg-muted/50"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <KeyRound className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {panel.hostFingerprint.display}
                </span>
              </span>
              <span className="shrink-0 text-muted-foreground">
                {clipboard.copiedKey === 'fingerprint' ? (
                  <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="size-3" />
                )}
              </span>
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/60 bg-muted/20 px-3 py-3 text-center text-xs text-muted-foreground">
          {panel.connected
            ? '需 ydopen-agent 在线以读取局域网与公钥状态'
            : '连接词典笔后显示 Wi-Fi 与授权详情'}
        </div>
      )}

      {panel.hasAccessInfo && (
        <div className="mt-auto flex items-center justify-between border-t border-border/50 pt-2 text-[11px] text-muted-foreground tabular-nums">
          <span>SSH 端口 {panel.sshPort}</span>
          <span>
            公钥 SSH {panel.sshKeysCount} · ADB {panel.adbKeysCount}
          </span>
        </div>
      )}
    </div>
  );
}

function RuntimeCardBody({ panel }: { panel: RuntimePanelData }) {
  return (
    <div className="flex flex-1 flex-col divide-y divide-border/50">
      {panel.rows.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-3 py-1.5 first:pt-0 last:pb-0 text-xs">
          <span className="shrink-0 text-muted-foreground">{row.label}</span>
          <div className="flex min-w-0 items-center gap-1.5">
            {row.badge && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {row.badge}
              </span>
            )}
            <span
              className={cn(
                'truncate font-mono text-[11.5px] tabular-nums',
                row.tone === 'warning'
                  ? 'text-amber-700 dark:text-amber-400'
                  : row.tone === 'muted'
                    ? 'text-muted-foreground'
                    : 'text-foreground',
              )}
            >
              {row.value}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** 概览下半区：按数据形态定制的独立 Bento 卡片网格 */
export function PanelGrid({
  panels,
  deviceSerial,
  busy,
  onNavigate,
  onLaunchApp,
  onNotice,
}: {
  panels: OverviewPanel[];
  deviceSerial: string | null;
  busy: boolean;
  onNavigate: (moduleKey: ToolboxModuleKey) => void;
  onLaunchApp: (appId: string, name: string) => void;
  onNotice: (msg: string) => void;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const clipboard: CopyHelper = {
    copiedKey,
    copy(key, label, text) {
      void navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotice(`已复制${label}`);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    },
  };

  function renderBody(panel: OverviewPanel) {
    switch (panel.kind) {
      case 'slots':
        return <SlotsCardBody panel={panel} />;
      case 'services':
        return <ServicesCardBody panel={panel} onNavigate={onNavigate} />;
      case 'apps':
        return (
          <AppsCardBody
            panel={panel}
            deviceSerial={deviceSerial}
            busy={busy}
            onLaunchApp={onLaunchApp}
          />
        );
      case 'library':
        return <LibraryCardBody panel={panel} />;
      case 'access':
        return <AccessCardBody panel={panel} clipboard={clipboard} />;
      case 'runtime':
        return <RuntimeCardBody panel={panel} />;
    }
  }

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-3.5 @min-[600px]:grid-cols-2 @min-[960px]:grid-cols-3">
        {panels.map((panel) => (
          <OverviewCardFrame
            key={panel.key}
            panel={panel}
            onNavigate={onNavigate}
            headerRight={
              panel.kind === 'access' && !panel.connected ? (
                <Badge variant="secondary" className="h-5 shrink-0 px-1.5 text-[10.5px]">
                  已配对 {panel.pairedCount} 台
                </Badge>
              ) : undefined
            }
          >
            {renderBody(panel)}
          </OverviewCardFrame>
        ))}
      </div>
    </div>
  );
}
