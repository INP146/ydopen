import { CheckCircle2, Code2, FolderSearch, Package, Rocket } from 'lucide-react';
import type { AppSnapshot, DevMiniappBuildSummary } from '../../../shared/ipc.js';
import { desktopApi, formatBytes } from '../../api.js';
import { Badge } from '../../components/ui/badge.js';
import { Button } from '../../components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';

export interface DevMiniappDraft {
  sourceDir: string;
  appId: string;
  appName: string;
  version: string;
}

/** 开发者源码快编直推弹层：平时收起，不挤占日常应用管理首屏 */
export function DevMiniappDialog({
  open,
  onOpenChange,
  draft,
  onDraftChange,
  lastBuildSummary,
  onBuildSummary,
  hasControl,
  busy,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: DevMiniappDraft;
  onDraftChange: (next: DevMiniappDraft) => void;
  lastBuildSummary: DevMiniappBuildSummary | null;
  onBuildSummary: (summary: DevMiniappBuildSummary) => void;
  hasControl: boolean;
  busy: boolean;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}) {
  const canCompile = !busy && Boolean(draft.sourceDir.trim());

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <div className="flex items-start gap-3 border-b border-border/70 px-5 pt-4 pb-3.5 pr-12">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/70 text-foreground/80">
            <Code2 className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <DialogTitle>开发者快编直推</DialogTitle>
              <Badge variant="outline" className="h-5 font-mono text-[10.5px]">
                QuickJS 2020-07-05 · bigNum=false
              </Badge>
            </div>
            <DialogDescription>
              编译本地 JS 源码并进行字节码往返校验，直接打包推送到词典笔亮屏预览，或导出为独立 .amr 文件。
            </DialogDescription>
          </div>
        </div>

        <div className="flex flex-col gap-4 px-5 py-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dev-source-dir" className="text-xs text-muted-foreground">
              源码目录（含 src/app.js 或 app.js）
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="dev-source-dir"
                className="flex-1 font-mono text-xs"
                placeholder="选择或粘贴本地 Falcon Miniapp 源码目录…"
                value={draft.sourceDir}
                disabled={busy}
                onChange={(e) => onDraftChange({ ...draft, sourceDir: e.target.value })}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void onRunAction('选择源码目录', async () => {
                    const picked = await desktopApi().pickMiniappSourceDir();
                    if (picked) {
                      onDraftChange({ ...draft, sourceDir: picked });
                    }
                  })
                }
              >
                <FolderSearch />
                浏览…
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="dev-app-id" className="text-[11.5px] text-muted-foreground">
                App ID（可选）
              </Label>
              <Input
                id="dev-app-id"
                className="font-mono text-xs"
                placeholder="8009000000000099"
                value={draft.appId}
                disabled={busy}
                onChange={(e) => onDraftChange({ ...draft, appId: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="dev-app-name" className="text-[11.5px] text-muted-foreground">
                显示名称（可选）
              </Label>
              <Input
                id="dev-app-name"
                className="text-xs"
                placeholder="我的词典笔应用"
                value={draft.appName}
                disabled={busy}
                onChange={(e) => onDraftChange({ ...draft, appName: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="dev-app-ver" className="text-[11.5px] text-muted-foreground">
                版本号（可选）
              </Label>
              <Input
                id="dev-app-ver"
                className="font-mono text-xs"
                placeholder="0.1.0"
                value={draft.version}
                disabled={busy}
                onChange={(e) => onDraftChange({ ...draft, version: e.target.value })}
              />
            </div>
          </div>

          {lastBuildSummary && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                  {lastBuildSummary.appName}（{lastBuildSummary.appId} v{lastBuildSummary.version}）
                </span>
                <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                  {formatBytes(lastBuildSummary.sizeBytes)} ·{' '}
                  {lastBuildSummary.pushedToDevice ? '已推笔端亮屏' : '已导出本地'}
                </span>
              </div>
              <div className="font-mono text-[11px] text-muted-foreground">
                模块：{lastBuildSummary.compiledModules.join(' , ')}
              </div>
              <div className="truncate font-mono text-[11px] text-muted-foreground">
                SHA-256：{lastBuildSummary.sha256}
                {lastBuildSummary.outputAmrPath ? ` · ${lastBuildSummary.outputAmrPath}` : ''}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/20 px-5 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canCompile}
            onClick={() =>
              void onRunAction('编译导出 .amr', async () => {
                const res = await desktopApi().exportDevMiniappAmr({
                  sourceDir: draft.sourceDir.trim(),
                  appId: draft.appId.trim() || undefined,
                  appName: draft.appName.trim() || undefined,
                  version: draft.version.trim() || undefined,
                });
                if (res) {
                  onBuildSummary(res);
                  onNotice(`已离线编译并导出安装包至 ${res.outputAmrPath}`);
                }
              })
            }
          >
            <Package />
            仅离线导出 .amr…
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={!canCompile || !hasControl}
            onClick={() =>
              void onRunAction('编译并推送亮屏预览', async () => {
                const res = await desktopApi().buildDevMiniappFromSource({
                  sourceDir: draft.sourceDir.trim(),
                  appId: draft.appId.trim() || undefined,
                  appName: draft.appName.trim() || undefined,
                  version: draft.version.trim() || undefined,
                  pushAndLaunch: true,
                });
                onBuildSummary(res);
                onSnapshotChange(res.snapshot);
                onNotice(
                  `已编译 ${res.compiledModules.length} 个字节码模块并推送「${res.appName}」(${res.appId}) 至词典笔亮屏启动`,
                );
              })
            }
          >
            <Rocket />
            编译并推送亮屏预览
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
