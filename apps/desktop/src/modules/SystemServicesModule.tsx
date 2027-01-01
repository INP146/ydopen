import { Plus, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  AppSnapshot,
  ServiceAction,
  ServiceSaveRequest,
  ServiceSummary,
} from '../../shared/ipc.js';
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
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
import { cn } from '../lib/utils.js';
import { ServiceEditorDialog, type EditorTarget } from './services/ServiceEditorDialog.js';
import { ServiceLogDialog } from './services/ServiceLogDialog.js';
import { ServiceRow } from './services/ServiceRow.js';
import {
  confirmationFor,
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

interface PendingConfirmation extends ServiceConfirmation {
  onConfirm: () => void;
}

export function SystemServicesModule({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: SystemServicesModuleProps) {
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [logService, setLogService] = useState<ServiceSummary | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const settlePolls = useRef(0);
  const { services, reachable: agentOnline, customServicesPaused: paused } = snapshot.agent;
  const settling = services.some(isTransitional);

  const builtinServices = services.filter((service) => service.kind === 'builtin');
  const customServices = services.filter((service) => service.kind === 'custom');
  const runningCount = services.filter((service) => service.state === 'running').length;
  const showGroups = builtinServices.length > 0 && customServices.length > 0;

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

  async function refresh() {
    if (refreshing || busyLabel) return;
    setRefreshing(true);
    try {
      onSnapshotChange(await desktopApi().getSnapshot());
    } finally {
      setRefreshing(false);
    }
  }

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
      setPending({ ...confirmation, onConfirm: () => run(service, action) });
    } else {
      run(service, action);
    }
  }

  function edit(service: ServiceSummary) {
    void onRunAction(`读取 ${service.name}`, async () => {
      setEditor({ service, definition: await desktopApi().getServiceDefinition(service.id) });
    });
  }

  async function save(id: string, request: ServiceSaveRequest, startNow: boolean) {
    const { name } = request.definition;
    let failure: unknown = null;
    await onRunAction(`保存 ${name}`, async () => {
      try {
        onSnapshotChange(await desktopApi().saveService(id, request));
      } catch (err) {
        failure = err;
      }
    });
    if (failure) throw failure;
    setEditor(null);
    if (!startNow) {
      onNotice(`已保存 ${name}`);
      return;
    }
    settlePolls.current = 0;
    await onRunAction(`启动 ${name}`, async () => {
      onSnapshotChange(await desktopApi().controlService(id, 'start'));
      onNotice(`已添加并启动 ${name}`);
    });
  }

  function remove(service: ServiceSummary) {
    setPending({
      title: `删除「${service.name}」？`,
      body: '会删除它的设置和日志，不会删除程序文件。',
      confirmLabel: '删除',
      onConfirm: () =>
        void onRunAction(`删除 ${service.name}`, async () => {
          onSnapshotChange(await desktopApi().deleteService(service.id));
          onNotice(`已删除 ${service.name}`);
        }),
    });
  }

  function resume() {
    settlePolls.current = 0;
    void onRunAction('恢复自定义服务', async () => {
      onSnapshotChange(await desktopApi().resumeCustomServices());
      onNotice('已恢复自定义服务');
    });
  }

  function renderRow(service: ServiceSummary) {
    return (
      <ServiceRow
        key={service.id}
        service={service}
        agentOnline={agentOnline}
        disabled={Boolean(busyLabel)}
        startBlocked={service.kind === 'custom' && paused !== null}
        onAction={(action) => request(service, action)}
        onEdit={() => edit(service)}
        onShowLog={() => setLogService(service)}
        onDelete={() => remove(service)}
      />
    );
  }

  return (
    <Card className="overflow-hidden">
      {/* 头部：标题 + 中性状态胶囊 + 操作按钮，上下对称 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="text-[14px] font-semibold tracking-tight text-foreground">系统服务</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
            <span
              className={cn(
                'size-1.5 rounded-full',
                agentOnline ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500',
              )}
            />
            {agentOnline ? 'Agent 在线' : 'Agent 离线'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!agentOnline || Boolean(busyLabel)}
            onClick={() => setEditor({ service: null, definition: null })}
          >
            <Plus className="size-3.5" />
            添加服务
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={refreshing || Boolean(busyLabel)}
                onClick={() => void refresh()}
                aria-label="刷新服务状态"
              >
                <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>刷新服务状态</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* 异常暂停横幅 */}
      {paused && (
        <div className="border-b border-border/70 px-5 py-3">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200">
            <span className="flex items-start gap-2">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              {paused === 'bootGuard'
                ? '词典笔连续 3 次开机都没能稳定运行，已暂停全部自定义服务。先关闭有问题的服务的开机自启，再恢复。'
                : '词典笔正在运行只读保底版 Agent，不会启动自定义服务。在「系统与备份」的维护区更新 Agent 后恢复正常。'}
            </span>
            {paused === 'bootGuard' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={Boolean(busyLabel)}
                onClick={resume}
              >
                恢复
              </Button>
            )}
          </div>
        </div>
      )}

      {/* 服务列表主体 */}
      {services.length === 0 ? (
        <div className="flex h-28 items-center justify-center px-5 text-center text-xs text-muted-foreground">
          {agentOnline
            ? '没有读到服务列表。词典笔上的 ydopen-agent 可能不是配套版本，可在「系统与备份」的维护区替换。'
            : '连接词典笔后可查看和控制服务'}
        </div>
      ) : showGroups ? (
        <div className="flex flex-col">
          <div className="border-b border-border/60 bg-muted/25 px-5 py-1.5 text-[11px] font-medium text-muted-foreground">
            系统内置 · {builtinServices.length}
          </div>
          <div className="divide-y divide-border/70">{builtinServices.map(renderRow)}</div>

          <div className="border-y border-border/60 bg-muted/25 px-5 py-1.5 text-[11px] font-medium text-muted-foreground">
            自定义服务 · {customServices.length}
          </div>
          <div className="divide-y divide-border/70">{customServices.map(renderRow)}</div>
        </div>
      ) : (
        <div className="divide-y divide-border/70">{services.map(renderRow)}</div>
      )}

      {/* 底部说明栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/20 px-5 py-2.5 text-[11px] text-muted-foreground">
        <span>
          {!agentOnline && services.length > 0 ? (
            '当前为 ADB root 模式，仅可直接开关上方这一项；其余服务需要 ydopen-agent 在线。'
          ) : (
            <>
              由 <code className="font-mono text-foreground/80">ydopen-agent</code>{' '}
              守护并在意外退出时自动拉起；开机自启仅影响下次开机，不改变当前运行状态。
            </>
          )}
        </span>
        {services.length > 0 && (
          <span className="shrink-0 font-mono tabular-nums">
            运行中 {runningCount} / {services.length}
          </span>
        )}
      </div>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
            <AlertDialogDescription>{pending?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => pending?.onConfirm()}>
              {pending?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {editor && (
        <ServiceEditorDialog
          target={editor}
          takenIds={services.map((service) => service.id)}
          busy={Boolean(busyLabel)}
          onClose={() => setEditor(null)}
          onSave={save}
        />
      )}
      {logService && (
        <ServiceLogDialog service={logService} onClose={() => setLogService(null)} />
      )}
    </Card>
  );
}
