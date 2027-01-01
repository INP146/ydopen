import {
  AlertTriangle,
  ArrowRight,
  Download,
  Layers,
  RefreshCw,
  ShieldAlert,
  Usb,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { YDOPEN_BUNDLED_AGENT_VERSION, type AppSnapshot } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { cn } from '../../lib/utils.js';
import type { ToolboxModuleKey } from '../../navigation.js';
import { NEXT_STEP_TEXT } from '../system/nextStep.js';
import type { OverviewNotice } from './notice.js';

type Tone = 'neutral' | 'info' | 'warning' | 'danger';

const TONES: Record<Tone, { box: string; iconWrap: string }> = {
  neutral: {
    box: 'border-border/80 bg-card shadow-xs',
    iconWrap: 'bg-muted text-muted-foreground',
  },
  info: {
    box: 'border-sky-500/30 bg-sky-500/[0.07]',
    iconWrap: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  },
  warning: {
    box: 'border-amber-500/30 bg-amber-500/[0.07]',
    iconWrap: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  },
  danger: {
    box: 'border-red-500/35 bg-red-500/[0.07]',
    iconWrap: 'bg-red-500/15 text-red-600 dark:text-red-400',
  },
};

interface NoticeView {
  icon: LucideIcon;
  tone: Tone;
  title: string;
  detail: ReactNode;
  action?: ReactNode;
}

export function NoticeBanner({
  notice,
  snapshot,
  busyLabel,
  onRunAction,
  onRefresh,
  onSnapshotChange,
  onNotice,
  onNavigate,
  onHotUpdateAgent,
  onDismissStandbySync,
}: {
  notice: OverviewNotice;
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
  onNavigate: (moduleKey: ToolboxModuleKey) => void;
  onHotUpdateAgent: () => void;
  onDismissStandbySync: () => void;
}) {
  const busy = Boolean(busyLabel);
  const { preRoot, mode } = snapshot.connection;

  const openSystem = (
    <Button type="button" onClick={() => onNavigate('system')}>
      前往系统与备份
      <ArrowRight />
    </Button>
  );
  const hotUpdate = (label: string) => (
    <Button type="button" disabled={busy} onClick={onHotUpdateAgent}>
      <Zap />
      {label}
    </Button>
  );

  function describe(): NoticeView {
    switch (notice.kind) {
      case 'no-adb':
        return {
          icon: Download,
          tone: 'warning',
          title: '电脑上还没有可用的 ADB 工具',
          detail: '可以自动下载 Google 官方 platform-tools 并校验，也可以指定已有的 adb。',
          action: (
            <>
              <Button type="button" variant="outline" onClick={() => onNavigate('settings')}>
                指定 ADB…
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() =>
                  void onRunAction('下载校验 ADB', async () => {
                    await desktopApi().provisionAdb();
                    await onRefresh();
                    onNotice('ADB 工具已下载并通过校验');
                  })
                }
              >
                <Download />
                自动下载
              </Button>
            </>
          ),
        };
      case 'disconnected':
        return {
          icon: Usb,
          tone: 'neutral',
          title: '用 USB 数据线连接词典笔',
          detail:
            '原厂系统需要先开启 ADB：在词典笔“设置 → 法律监管”底部连续点击约 15 次。已刷入 Ydopen 的设备插上即可使用。',
        };
      case 'needs-root':
        return {
          icon: ShieldAlert,
          tone: 'warning',
          title:
            mode === 'hardened-needs-root'
              ? '词典笔运行的是 Ydopen 系统，但还没有取得控制权限'
              : '已识别原厂系统，还没有取得 ADB root 权限',
          detail: `系统版本 ${preRoot?.osVersion ?? '未知'}。请先通过合法途径取得 ADB root（uid=0）权限，回到本窗口后会自动检测。`,
          action: (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void onRunAction('重新检测设备权限', async () => {
                  onSnapshotChange(await desktopApi().connectDevice());
                })
              }
            >
              <RefreshCw />
              重新检测
            </Button>
          ),
        };
      case 'unsupported':
        return {
          icon: AlertTriangle,
          tone: 'danger',
          title: '暂不支持当前设备或系统版本',
          detail:
            preRoot?.unsupportedReason ?? '当前硬件型号或系统版本超出已验证范围，只能查看基本信息。',
        };
      case 'agent-offline':
        return {
          icon: Zap,
          tone: 'warning',
          title: 'ydopen-agent 没有响应，当前处于维护模式',
          detail: '重新部署内置的 ydopen-agent 即可恢复，不需要刷机。备份和刷写不受影响。',
          action: hotUpdate('修复 Agent'),
        };
      case 'agent-sync':
        return {
          icon: Zap,
          tone: 'warning',
          title:
            snapshot.agent.runningFrom === 'rootfs-fallback'
              ? '词典笔正在运行保底版 ydopen-agent'
              : '词典笔上的 ydopen-agent 需要更新',
          detail: `当前 v${snapshot.agent.version ?? '未知'}，内置 v${YDOPEN_BUNDLED_AGENT_VERSION}。更新约需 1 秒，不需要刷机。`,
          action: hotUpdate('更新 Agent'),
        };
      case 'setup':
      case 'standby-sync': {
        const step = notice.kind === 'setup' ? notice.step : 'sync-standby';
        const [title, detail] = NEXT_STEP_TEXT[step];
        return {
          icon: notice.kind === 'setup' ? ShieldAlert : Layers,
          tone: notice.kind === 'setup' && step !== 'confirm-slot' ? 'info' : 'warning',
          title,
          detail,
          action: openSystem,
        };
      }
    }
  }

  const { icon: Icon, tone, title, detail, action } = describe();
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border px-4 py-3',
        TONES[tone].box,
      )}
    >
      <div className="flex min-w-64 flex-1 items-start gap-3">
        <span
          className={cn(
            'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg',
            TONES[tone].iconWrap,
          )}
        >
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-foreground">{title}</div>
          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{detail}</div>
        </div>
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      {notice.kind === 'standby-sync' && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="不再提醒当前备用槽"
          title="不再提醒当前备用槽"
          className="-mr-1.5 text-muted-foreground"
          onClick={onDismissStandbySync}
        >
          <X />
        </Button>
      )}
    </div>
  );
}
