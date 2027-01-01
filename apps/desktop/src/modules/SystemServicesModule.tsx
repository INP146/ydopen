import { AlertTriangle, Play, RotateCw, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AppSnapshot, ServiceAction, ServiceSummary } from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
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
import { Label } from '../components/ui/label.js';
import { Switch } from '../components/ui/switch.js';
import { formatUptime } from '../navigation.js';
import {
  confirmationFor,
  describeState,
  isTransitional,
  type ServiceConfirmation,
} from './services/serviceModel.js';

export interface SystemServicesModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}

const ACTION_LABELS: Record<ServiceAction, string> = {
  start: '启动',
  stop: '停止',
  restart: '重启',
  enable: '开启开机自启：',
  disable: '关闭开机自启：',
};

const SETTLE_POLL_MS = 1_500;
const SETTLE_POLL_LIMIT = 5;

interface PendingAction {
  service: ServiceSummary;
  action: ServiceAction;
  confirmation: ServiceConfirmation;
}

export function SystemServicesModule({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: SystemServicesModuleProps) {
  const [pending, setPending] = useState<PendingAction | null>(null);
  const settlePolls = useRef(0);
  const { services, reachable: agentOnline } = snapshot.agent;
  const settling = services.some(isTransitional);

  // 启动和停止是异步的，短暂跟进到状态稳定；超过次数就留给用户手动刷新。
  useEffect(() => {
    if (!settling) {
      settlePolls.current = 0;
      return;
    }
    if (busyLabel || settlePolls.current >= SETTLE_POLL_LIMIT) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      settlePolls.current += 1;
      void desktopApi()
        .getSnapshot()
        .then((next) => {
          if (!cancelled) onSnapshotChange(next);
        })
        .catch(() => undefined);
    }, SETTLE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [snapshot, settling, busyLabel, onSnapshotChange]);

  function run(service: ServiceSummary, action: ServiceAction) {
    const label = `${ACTION_LABELS[action]} ${service.name}`;
    settlePolls.current = 0;
    void onRunAction(label, async () => {
      onSnapshotChange(await desktopApi().controlService(service.id, action));
      onNotice(`已${label}`);
    });
  }

  function request(service: ServiceSummary, action: ServiceAction) {
    const confirmation = confirmationFor(service, action, snapshot);
    if (confirmation) {
      setPending({ service, action, confirmation });
    } else {
      run(service, action);
    }
  }

  return (
    <Card>
      <CardHeader className="border-b border-border/70 pb-3.5">
        <div>
          <CardTitle>系统服务</CardTitle>
          <CardDescription>
            由 <code className="font-mono">ydopen-agent</code>{' '}
            保持运行，意外停止时会自动恢复。开机自启只影响下次开机，不改变当前状态
          </CardDescription>
        </div>
        <Badge variant={agentOnline ? 'success' : 'secondary'}>
          {agentOnline ? 'Agent 在线' : 'Agent 离线'}
        </Badge>
      </CardHeader>

      <CardContent className="flex flex-col divide-y divide-border/70">
        {services.length === 0 ? (
          <div className="flex h-24 items-center justify-center px-4 text-center text-xs text-muted-foreground">
            {agentOnline
              ? '没有读到服务列表。词典笔上的 ydopen-agent 可能不是配套版本，可在「系统与备份」的维护区替换。'
              : '连接词典笔后可查看和控制服务'}
          </div>
        ) : (
          services.map((service) => (
            <ServiceRow
              key={service.id}
              service={service}
              agentOnline={agentOnline}
              disabled={Boolean(busyLabel)}
              onAction={(action) => request(service, action)}
            />
          ))
        )}
        {!agentOnline && services.length > 0 && (
          <p className="pt-3 text-[11px] text-muted-foreground">
            当前为 ADB root 模式，只能直接开关上面这一项。其余服务需要 ydopen-agent 在线。
          </p>
        )}
      </CardContent>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.confirmation.title}</AlertDialogTitle>
            <AlertDialogDescription>{pending?.confirmation.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => pending && run(pending.service, pending.action)}>
              {pending?.confirmation.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

interface ServiceRowProps {
  service: ServiceSummary;
  agentOnline: boolean;
  disabled: boolean;
  onAction: (action: ServiceAction) => void;
}

function ServiceRow({ service, agentOnline, disabled, onAction }: ServiceRowProps) {
  const state = describeState(service.state);
  const switchId = `service-autostart-${service.id}`;
  const facts = [
    service.detail,
    service.pid !== null ? `PID ${service.pid}` : null,
    service.uptimeSec !== null ? `已运行 ${formatUptime(service.uptimeSec)}` : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-2 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-foreground">{service.name}</span>
            <Badge variant={state.tone}>{state.label}</Badge>
          </div>
          <span className="text-xs text-muted-foreground">{service.description}</span>
          {facts.length > 0 && (
            <span className="font-mono text-[11px] text-muted-foreground">
              {facts.join(' · ')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-4">
          {agentOnline && (
            <div className="flex items-center gap-2">
              <Label htmlFor={switchId} className="cursor-pointer text-xs text-muted-foreground">
                开机自启
              </Label>
              <Switch
                id={switchId}
                checked={service.enabled}
                disabled={disabled}
                onCheckedChange={(next) => onAction(next ? 'enable' : 'disable')}
              />
            </div>
          )}
          <div className="flex items-center gap-1.5">
            {service.active ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => onAction('stop')}
              >
                <Square />
                停止
              </Button>
            ) : (
              <Button type="button" size="sm" disabled={disabled} onClick={() => onAction('start')}>
                <Play />
                启动
              </Button>
            )}
            {agentOnline && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled || !service.active}
                onClick={() => onAction('restart')}
              >
                <RotateCw />
                重启
              </Button>
            )}
          </div>
        </div>
      </div>

      {service.lastError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <AlertTriangle className="mt-px size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span>{service.lastError}</span>
        </div>
      )}
    </div>
  );
}
