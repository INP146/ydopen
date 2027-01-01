import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { YDOPEN_BUNDLED_AGENT_VERSION } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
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
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../components/ui/collapsible.js';
import { cn } from '../../lib/utils.js';
import type { SystemActionProps } from './types.js';

function MaintenanceRow({
  title,
  detail,
  children,
}: {
  title: string;
  detail: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 px-5 py-3.5 transition-colors hover:bg-muted/20">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="text-[13px] font-semibold text-foreground">{title}</div>
        <div className="text-xs leading-relaxed text-muted-foreground">{detail}</div>
      </div>
      {children && <div className="flex shrink-0 items-center gap-1.5">{children}</div>}
    </div>
  );
}

export function MaintenancePanel({
  snapshot,
  busyLabel,
  hasControl,
  activeSlotConfirmed,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: Pick<
  SystemActionProps,
  'snapshot' | 'busyLabel' | 'hasControl' | 'onRunAction' | 'onSnapshotChange' | 'onNotice'
> & { activeSlotConfirmed: boolean }) {
  const [open, setOpen] = useState(false);
  const overview = snapshot.root.overview;
  const disabled = Boolean(busyLabel) || !hasControl;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card className="overflow-hidden">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-3.5 text-left outline-none transition-colors hover:bg-muted/20 focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <span className="text-[14px] font-semibold tracking-tight text-foreground">
                底层维护
              </span>
              <span className="text-xs text-muted-foreground">
                启动记录、热更新 Agent、手动切换系统槽
              </span>
            </div>
            <ChevronDown
              className={cn(
                'size-4 shrink-0 text-muted-foreground transition-transform duration-200',
                open && 'rotate-180',
              )}
            />
          </button>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="divide-y divide-border/70 border-t border-border/70">
            {overview && (
              <MaintenanceRow
                title="启动记录（misc）"
                detail={
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                    {(['slotA', 'slotB'] as const).map((key) => {
                      const entry = overview.abState[key];
                      return (
                        <span
                          key={key}
                          className="rounded border border-border/70 bg-muted/40 px-2 py-0.5 text-foreground/85"
                        >
                          {key === 'slotA' ? '_a' : '_b'} p={entry.priority} t=
                          {entry.triesRemaining} ok={entry.successfulBoot}
                        </span>
                      );
                    })}
                    <span className="rounded border border-border/70 bg-muted/40 px-2 py-0.5 text-muted-foreground">
                      last_boot={overview.abState.lastBoot ?? 'null'} · crc=
                      {overview.abState.crcValid ? '有效' : '未初始化'}
                    </span>
                  </div>
                }
              >
                {!activeSlotConfirmed && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() =>
                      void onRunAction('确认当前系统槽', async () => {
                        onSnapshotChange(await desktopApi().confirmActiveSlot());
                        onNotice('已确认当前系统槽');
                      })
                    }
                  >
                    确认当前系统槽
                  </Button>
                )}
              </MaintenanceRow>
            )}

            <MaintenanceRow
              title="热更新 ydopen-agent"
              detail="写入可写分区并立即重启守护进程，不触碰只读系统槽。"
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  void onRunAction('部署内置 Agent', async () => {
                    onSnapshotChange(await desktopApi().hotUpdateAgent());
                    onNotice('已部署内置 Agent');
                  })
                }
              >
                部署内置版 v{YDOPEN_BUNDLED_AGENT_VERSION}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  void onRunAction('替换自定义 Agent', async () => {
                    const res = await desktopApi().pickAndHotUpdateAgent();
                    onSnapshotChange(res.snapshot);
                    if (res.updated) onNotice('已替换为自定义 Agent');
                  })
                }
              >
                选择文件…
              </Button>
            </MaintenanceRow>

            <MaintenanceRow
              title="手动切换到备用槽"
              detail="不写入新镜像，直接重启进入备用槽现有的系统。"
            >
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="outline" size="sm" disabled={disabled}>
                    切换并重启…
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>切换到备用槽并重启？</AlertDialogTitle>
                    <AlertDialogDescription>
                      词典笔会立即重启，并尝试进入备用槽的系统。如果多次启动失败，会自动退回当前系统。
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() =>
                        void onRunAction('切换系统槽', async () => {
                          await desktopApi().switchSlotAndReboot();
                          onNotice('已发出切换指令，请等待词典笔重启');
                        })
                      }
                    >
                      切换并重启
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </MaintenanceRow>
          </div>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
