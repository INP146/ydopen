import { Zap } from 'lucide-react';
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
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card.js';
import { maskBackupId } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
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
      ? `Ydopen 镜像 · ${item.image.recipeId} r${item.image.recipeRev} · OS ${item.image.osVersion} · Agent v${item.image.bakedAgentVersion} · ${formatBytes(item.image.sizeBytes)}`
      : `原厂母盘 · OS ${item.backup.osVersion} · 刷回原厂系统`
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
    <Card>
      <CardHeader className="px-4 pt-3 pb-2">
        <CardTitle>刷写备用槽</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2.5 px-4 pb-3">
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-foreground">
              {name ?? '未选择镜像'}
            </div>
            <div className="truncate text-[11.5px] text-muted-foreground">
              {meta ?? (hasGolden ? '制作一份镜像，或选择原厂母盘刷回原厂系统' : '需要先创建原厂母盘')}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || (!hasGolden && snapshot.derivedImages.length === 0)}
            onClick={onChangeTarget}
          >
            {name ? '更换…' : '选择…'}
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="写入后的动作">
          <ChoiceCard
            checked={switching}
            disabled={busy}
            onSelect={() => onPostFlashActionChange('switch-and-reboot')}
            title="写入后切换并重启"
            description="词典笔会重启并进入新写入的系统。"
          />
          <ChoiceCard
            checked={!switching}
            disabled={busy}
            onSelect={() => onPostFlashActionChange('sync-standby-only')}
            title="只写入备用槽"
            description="不重启，继续使用当前系统，备用槽留作退路。"
          />
        </div>

        <div className="flex items-center gap-3">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" disabled={busy || blockedReason !== null}>
                <Zap />
                {switching ? `写入${overview ? ' ' : ''}${slotName}并重启` : `写入${overview ? ' ' : ''}${slotName}`}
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
          {blockedReason && !busy && (
            <span className="text-xs text-muted-foreground">{blockedReason}</span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
