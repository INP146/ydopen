import { Plus, TriangleAlert } from 'lucide-react';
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
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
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
  const settlePolls = useRef(0);
  const { services, reachable: agentOnline, customServicesPaused: paused } = snapshot.agent;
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
        <div className="flex items-center gap-3">
          <Badge variant={agentOnline ? 'success' : 'secondary'}>
            {agentOnline ? 'Agent 在线' : 'Agent 离线'}
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!agentOnline || Boolean(busyLabel)}
            onClick={() => setEditor({ service: null, definition: null })}
          >
            <Plus />
            添加服务
          </Button>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col divide-y divide-border/70">
        {paused && (
          <div className="mt-3.5 mb-1 flex items-center justify-between gap-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200">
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
        )}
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
              startBlocked={service.kind === 'custom' && paused !== null}
              onAction={(action) => request(service, action)}
              onEdit={() => edit(service)}
              onShowLog={() => setLogService(service)}
              onDelete={() => remove(service)}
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
