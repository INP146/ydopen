import { ArrowRightLeft, Zap } from 'lucide-react';
import type { PostFlashAction } from '../../../shared/ipc.js';
import { desktopApi, formatBytes } from '../../api.js';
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
import { maskBackupId } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { cn } from '../../lib/utils.js';
import { findLibraryItem, toFlashSource, type FlashTargetKey } from './libraryModel.js';
import { isActiveSlotSafe } from './nextStep.js';
import type { SystemActionProps } from './types.js';
import { ChoiceCard } from './viewParts.js';

export function FlashPanel({
  snapshot,
  busyLabel,
  hasControl,
  target,
  postFlashAction,
  onPostFlashActionChange,
  onChangeTarget,
  onRunJob,
  onRefresh,
}: Pick<
  SystemActionProps,
  'snapshot' | 'busyLabel' | 'hasControl' | 'onRunJob' | 'onRefresh'
> & {
  target: FlashTargetKey | null;
  postFlashAction: PostFlashAction;
  onPostFlashActionChange: (next: PostFlashAction) => void;
  onChangeTarget: () => void;
}) {
  const { privacyMode, knownSerials } = usePrivacy();
  const overview = snapshot.root.overview;
  const busy = Boolean(busyLabel);
  const switching = postFlashAction === 'switch-and-reboot';
  const slotName = overview ? `${overview.inactiveSlot === '_a' ? 'A' : 'B'} 槽` : '备用槽';
  const activeName = overview ? `${overview.activeSlot === '_a' ? 'A' : 'B'} 槽` : '当前系统槽';

  const item = findLibraryItem(target, snapshot.backups, snapshot.derivedImages);
  const isStock = item?.kind === 'stock';
  const name = item
    ? maskBackupId(
        item.kind === 'derived' ? item.image.label : item.backup.label || item.backup.backupId,
        privacyMode,
        knownSerials,
      )
    : null;
  const meta = item
    ? item.kind === 'derived'
      ? `${item.image.recipeId} r${item.image.recipeRev} · OS ${item.image.osVersion} · Agent v${item.image.bakedAgentVersion} · ${formatBytes(item.image.sizeBytes)}`
      : `OS ${item.backup.osVersion} · 刷回原厂系统`
    : null;

  const hasGolden = snapshot.backups.some((b) => b.isGoldenStock);
  const blockedReason = !hasControl
    ? '需要用 USB 连接词典笔'
    : !hasGolden
      ? '需要先有一份原厂母盘'
      : overview && !isActiveSlotSafe(overview)
        ? '当前系统还没有确认启动成功'
        : !target
          ? '还没有选择镜像'
          : null;

  return (
    <Card className="overflow-hidden">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="text-[14px] font-semibold tracking-tight text-foreground">刷写备用槽</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
            <span
              className={cn(
                'size-1.5 rounded-full',
                overview ? 'bg-sky-500' : 'bg-zinc-400 dark:bg-zinc-500',
              )}
            />
            {overview ? `目标 ${slotName} (${overview.inactiveRootDev})` : '等待 USB 连接'}
          </span>
        </div>
      </div>

      {/* 目标镜像 + 写入后动作 */}
      <div className="flex flex-col gap-3.5 p-4">
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 bg-muted/15 px-4 py-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-[13px] font-semibold text-foreground">
                {name ?? '未选择镜像'}
              </span>
              {item && (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[10.5px] font-medium text-foreground/90">
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      isStock ? 'bg-amber-500' : 'bg-emerald-500',
                    )}
                  />
                  {isStock ? '原厂母盘' : 'Ydopen 镜像'}
                </span>
              )}
            </div>
            <div className="truncate font-mono text-[11px] text-muted-foreground">
              {meta ??
                (hasGolden ? '制作一份镜像，或选择原厂母盘刷回原厂系统' : '需要先创建原厂母盘')}
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={busy || (!hasGolden && snapshot.derivedImages.length === 0)}
            onClick={onChangeTarget}
          >
            <ArrowRightLeft className="size-3.5" />
            {name ? '更换镜像…' : '选择镜像…'}
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="radiogroup" aria-label="写入后的动作">
          <ChoiceCard
            checked={switching}
            disabled={busy}
            onSelect={() => onPostFlashActionChange('switch-and-reboot')}
            title="写入后切换并重启"
            description="词典笔会重启并进入新写入的系统，启动失败时自动回退。"
          />
          <ChoiceCard
            checked={!switching}
            disabled={busy}
            onSelect={() => onPostFlashActionChange('sync-standby-only')}
            title="只写入备用槽"
            description="不重启，继续使用当前系统，备用槽同步留作退路。"
          />
        </div>
      </div>

      {/* 底部操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-5 py-3">
        <span className="text-[11.5px] text-muted-foreground">
          {blockedReason && !busy
            ? blockedReason
            : `仅写入未运行的${slotName}，写入后清空缓存并完整物理回读校验 SHA-256。`}
        </span>

        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || blockedReason !== null}
            >
              <Zap className="size-3.5" />
              {switching
                ? `写入${overview ? ' ' : ''}${slotName}并重启`
                : `写入${overview ? ' ' : ''}${slotName}`}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                把「{name}」写入 {slotName}？
              </AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="flex flex-col gap-2">
                  <p>
                    {slotName}
                    {overview && (
                      <>
                        （<code className="font-mono">{overview.inactiveRootDev}</code>）
                      </>
                    )}
                    现有的系统会被覆盖。
                    {isStock && '写入的是原厂系统，切换过去后 Ydopen 的功能将不可用。'}
                  </p>
                  <p>
                    正在运行的 {activeName}不会改动。写入后会从词典笔完整读回，核对 SHA-256。
                  </p>
                  <p className="font-medium text-foreground">
                    {switching
                      ? '核对通过后词典笔会自动重启，完成之前请不要拔掉 USB。'
                      : '完成之前请不要拔掉 USB。词典笔不会重启。'}
                  </p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (!target) return;
                  void onRunJob('flash', '刷写备用槽', async () => {
                    const res = await desktopApi().flashImageToInactiveSlot({
                      source: toFlashSource(target),
                      postFlashAction,
                    });
                    await onRefresh();
                    return `${res.targetSlot === '_a' ? 'A' : 'B'} 槽已写入 ${formatBytes(res.imageBytes)}，读回核对一致${
                      res.switchedAndRebooted ? '，词典笔正在重启' : ''
                    }。SHA-256 ${res.sha256}`;
                  });
                }}
              >
                {switching ? '写入并重启' : '写入'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </Card>
  );
}
