import { PackagePlus, Play, RotateCw, Trash2 } from 'lucide-react';
import {
  YDOPEN_BUNDLED_MINIAPP_VERSION,
  type AppSnapshot,
} from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import ydopenMiniappIconUrl from '../../assets/stock-icons/ydopen-miniapp.png';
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
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip.js';

/** 顶部紧凑型 Ydopen 笔端配套面板状态栏 */
export function CompanionCard({
  snapshot,
  hasControl,
  busy,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: {
  snapshot: AppSnapshot;
  hasControl: boolean;
  busy: boolean;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}) {
  const { miniapp, connection } = snapshot;
  const installed = miniapp.installed;
  const needsSync = connection.miniappNeedsSync;

  function installOrUpdate() {
    void onRunAction(needsSync ? '升级配套面板' : '安装配套面板', async () => {
      const next = await desktopApi().installMiniapp();
      onSnapshotChange(next);
      onNotice(
        needsSync
          ? `Ydopen 面板已升级至 v${YDOPEN_BUNDLED_MINIAPP_VERSION} 并在笔端亮屏打开`
          : 'Ydopen 配套面板已安装并在词典笔亮屏打开',
      );
    });
  }

  function launch() {
    void onRunAction('启动配套面板', async () => {
      const next = await desktopApi().launchMiniapp();
      onSnapshotChange(next);
      onNotice('已在词典笔亮屏打开 Ydopen 面板');
    });
  }

  return (
    <Card className="shrink-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3.5 px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3.5">
          <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 shadow-2xs">
            <img
              src={ydopenMiniappIconUrl}
              alt="Ydopen"
              draggable={false}
              className="size-full object-cover select-none"
            />
          </div>

          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14px] font-semibold tracking-tight text-foreground">
                Ydopen 笔端面板
              </h2>

              <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
                <span
                  className={
                    !installed
                      ? 'size-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500'
                      : needsSync
                        ? 'size-1.5 rounded-full bg-amber-500'
                        : 'size-1.5 rounded-full bg-emerald-500'
                  }
                />
                {!installed
                  ? '尚未安装'
                  : needsSync
                    ? `可升级 · 笔端 v${miniapp.version}`
                    : `已安装 v${miniapp.version}`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted-foreground">
              <span className="font-mono">ID {miniapp.appId}</span>
              <span className="text-border">·</span>
              <span className="font-mono">内置 v{YDOPEN_BUNDLED_MINIAPP_VERSION}</span>
              <span className="text-border">·</span>
              <span>脱离电脑时可在笔端查看状态、开关服务与翻阅日志</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {!installed || needsSync ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={busy || !hasControl}
                onClick={installOrUpdate}
              >
                <PackagePlus />
                {needsSync
                  ? `升级至 v${YDOPEN_BUNDLED_MINIAPP_VERSION}`
                  : '一键安装并打开'}
              </Button>
              {installed && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || !hasControl}
                  onClick={launch}
                >
                  <Play />
                  启动
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !hasControl}
                onClick={launch}
              >
                <Play />
                亮屏启动
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy || !hasControl}
                    onClick={installOrUpdate}
                  >
                    <RotateCw />
                    重装
                  </Button>
                </TooltipTrigger>
                <TooltipContent>用内置 v{YDOPEN_BUNDLED_MINIAPP_VERSION} 重新覆盖安装</TooltipContent>
              </Tooltip>
            </>
          )}

          {installed && (
            <AlertDialog>
              <Tooltip>
                <TooltipTrigger asChild>
                  <AlertDialogTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="卸载 Ydopen 面板"
                      disabled={busy || !hasControl}
                      className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </AlertDialogTrigger>
                </TooltipTrigger>
                <TooltipContent>卸载 Ydopen 面板</TooltipContent>
              </Tooltip>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>卸载词典笔端 Ydopen 面板？</AlertDialogTitle>
                  <AlertDialogDescription>
                    将从词典笔桌面移除配套小程序（
                    <code className="font-mono text-foreground">{miniapp.appId}</code>
                    ），不会影响后台运行的{' '}
                    <code className="font-mono text-foreground">ydopen-agent</code>{' '}
                    服务，随时可重新一键安装。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>取消</AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-red-500 text-white hover:bg-red-600"
                    onClick={() =>
                      void onRunAction('卸载配套应用', async () => {
                        const next = await desktopApi().uninstallMiniapp();
                        onSnapshotChange(next);
                        onNotice('已从词典笔卸载 Ydopen 配套面板');
                      })
                    }
                  >
                    确认卸载
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </div>
    </Card>
  );
}
