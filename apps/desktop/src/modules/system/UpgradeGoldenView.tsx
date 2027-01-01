import { AlertTriangle, Check, FolderSearch, RefreshCw } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';
import type {
  BackupSummary,
  OtaInspectReport,
  OtaPackageOfferSummary,
} from '../../../shared/ipc.js';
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
} from '../../components/ui/alert-dialog.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { cn } from '../../lib/utils.js';
import { canUpgradeWith } from './libraryModel.js';
import type { SystemActionProps } from './types.js';
import { ViewFooter } from './viewParts.js';

/** 由页面持有：下载期间关闭弹层后，选包与核验结果不能丢 */
export interface UpgradeDraft {
  baseDir: string;
  step: 'pick' | 'review' | 'synthesize';
  packagePaths: string[];
  report: OtaInspectReport | null;
  label: string;
}

export function emptyUpgradeDraft(baseDir: string): UpgradeDraft {
  return { baseDir, step: 'pick', packagePaths: [], report: null, label: '' };
}

const STEPS = [
  ['pick', '选包'],
  ['review', '核验'],
  ['synthesize', '合成'],
] as const;

export function UpgradeGoldenView({
  golden,
  draft,
  onDraftChange,
  snapshot,
  busyLabel,
  onRunAction,
  onRunJob,
  onRefresh,
  onSnapshotChange,
  onNotice,
  onSynthesized,
}: Omit<SystemActionProps, 'hasControl'> & {
  golden: BackupSummary;
  draft: UpgradeDraft;
  onDraftChange: Dispatch<SetStateAction<UpgradeDraft | null>>;
  onSynthesized: (backupDir: string) => void;
}) {
  const [offer, setOffer] = useState<OtaPackageOfferSummary | null>(null);
  const baseDir = golden.backupDir;
  const busy = Boolean(busyLabel);
  const { report } = draft;
  const stepIndex = STEPS.findIndex(([key]) => key === draft.step);
  const setStep = (step: UpgradeDraft['step']) => onDraftChange({ ...draft, step });
  const showReport = (packagePaths: string[], next: OtaInspectReport) =>
    onDraftChange({ ...emptyUpgradeDraft(baseDir), step: 'review', packagePaths, report: next });

  const inspect = (pick: () => Promise<string[]>) =>
    void onRunAction('核验更新包', async () => {
      const picked = await pick();
      if (picked.length === 0) return;
      showReport(picked, await desktopApi().inspectOtaPackages(picked, baseDir));
    });
  const usablePackages = snapshot.otaPackages.filter((pkg) => canUpgradeWith(pkg, golden));

  // 未通过的排在前面
  const checks = [...(report?.checks ?? [])].sort((a, b) => Number(a.passed) - Number(b.passed));

  return (
    <>
      <ol className="flex shrink-0 items-center gap-2 border-b border-border px-5 py-2.5 text-xs">
        {STEPS.map(([key, title], index) => (
          <li
            key={key}
            aria-current={index === stepIndex ? 'step' : undefined}
            className={cn(
              'flex items-center gap-2',
              index === stepIndex ? 'font-semibold text-foreground' : 'text-muted-foreground',
            )}
          >
            {index > 0 && <span className="h-px w-6 bg-border" />}
            <span className="tabular-nums">{index + 1}</span>
            {title}
          </li>
        ))}
      </ol>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {draft.step === 'pick' && (
          <div className="flex flex-col divide-y divide-border/70">
            {usablePackages.map((pkg) => (
              <div key={pkg.fileName} className="flex items-center justify-between gap-6 pb-4 not-first:pt-4">
                <div>
                  <div className="text-xs font-semibold text-foreground">
                    已下载的 {pkg.targetVersion} 更新包
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-muted-foreground tabular-nums">
                    {formatBytes(pkg.sizeBytes)} ·{' '}
                    {new Date(pkg.modifiedAt).toLocaleDateString('zh-CN')} 下载
                  </p>
                </div>
                <Button type="button" disabled={busy} onClick={() => inspect(async () => [pkg.filePath])}>
                  使用
                </Button>
              </div>
            ))}
            <div className="flex items-center justify-between gap-6 pb-4 not-first:pt-4">
              <div>
                <div className="text-xs font-semibold text-foreground">使用本地更新包</div>
                <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                  选择官方 .img 文件。跨多个版本时，可以一次选中连续的增量包。
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => inspect(() => desktopApi().pickOtaPackageFiles())}
              >
                <FolderSearch />
                选择文件…
              </Button>
            </div>
            <div className="flex items-center justify-between gap-6 pt-4">
              <div>
                <div className="text-xs font-semibold text-foreground">从词典笔查询</div>
                <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                  {snapshot.agent.reachable
                    ? '由词典笔查询官方更新，确认后下载到电脑，不会刷写词典笔。'
                    : '需要先连接词典笔，并且 Agent 在线。'}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={busy || !snapshot.agent.reachable}
                onClick={() =>
                  void onRunAction('从词典笔查询官方更新', async () => {
                    const next = await desktopApi().checkOtaUpdate();
                    setOffer(next);
                    if (!next) {
                      onNotice('当前未查到更新。结果取决于词典笔所在网络，不代表已是最新版本。');
                    }
                  })
                }
              >
                <RefreshCw />
                查询更新
              </Button>
            </div>
          </div>
        )}

        {draft.step === 'review' && report && (
          <div className="flex flex-col gap-3">
            <div>
              <div className="text-xs font-semibold text-foreground">
                {report.baseVersion ?? '未知版本'} → {report.targetVersion ?? '未知版本'}（
                {report.packages.length} 个包）
              </div>
              <p
                className={cn(
                  'text-xs',
                  report.ok ? 'text-muted-foreground' : 'text-red-600 dark:text-red-400',
                )}
              >
                {report.ok ? '核验通过，可以合成。' : '核验未通过，不能用这些包合成。'}
              </p>
            </div>
            <ul className="divide-y divide-border/70 border-y border-border/70">
              {checks.map((chk) => (
                <li key={chk.id} className="flex items-start gap-2.5 py-2 text-xs">
                  {chk.passed ? (
                    <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <AlertTriangle
                      className={cn(
                        'mt-0.5 size-3.5 shrink-0',
                        chk.severity === 'error'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-600 dark:text-amber-400',
                      )}
                    />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">{chk.label}</div>
                    <div className="text-[11px] break-words text-muted-foreground">{chk.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {draft.step === 'synthesize' && (
          <div className="flex flex-col gap-4">
            <p className="text-xs leading-relaxed text-foreground">
              将在电脑上合成一份 {report?.targetVersion ?? '新版'}{' '}
              原厂母盘。原来的母盘不会改动，也不会刷写词典笔。
            </p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ota-label">新母盘备注（可选）</Label>
              <Input
                id="ota-label"
                value={draft.label}
                disabled={busy}
                placeholder="留空则按版本自动命名"
                onChange={(e) => onDraftChange({ ...draft, label: e.target.value })}
              />
            </div>
          </div>
        )}
      </div>

      {draft.step === 'review' && (
        <ViewFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setStep('pick')}>
            重新选包
          </Button>
          <Button
            type="button"
            disabled={busy || !report?.ok}
            onClick={() => setStep('synthesize')}
          >
            下一步
          </Button>
        </ViewFooter>
      )}
      {draft.step === 'synthesize' && (
        <ViewFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setStep('review')}>
            上一步
          </Button>
          <Button
            type="button"
            disabled={busy || !report?.ok || draft.packagePaths.length === 0}
            onClick={() =>
              void onRunJob('ota-synthesize', '合成新版母盘', async () => {
                const { result, snapshot: next } = await desktopApi().synthesizeOtaGoldenStock({
                  baseBackupDir: baseDir,
                  packagePaths: draft.packagePaths,
                  label: draft.label.trim() || undefined,
                });
                onSnapshotChange(next);
                onDraftChange(null);
                onSynthesized(result.backupDir);
                return `OS ${result.manifest.osVersion} 原厂母盘已存入本地，可以用它制作镜像。`;
              })
            }
          >
            合成新版母盘
          </Button>
        </ViewFooter>
      )}

      <AlertDialog open={offer !== null} onOpenChange={(open) => !open && setOffer(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>下载官方更新包 {offer?.targetVersion}？</AlertDialogTitle>
            <AlertDialogDescription>
              将从 <span className="font-mono">{offer?.host}</span> 下载{' '}
              {formatBytes(offer?.sizeBytes ?? 0)}{' '}
              到电脑并自动核验，不会刷写词典笔。请确认域名可信。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {offer?.releaseNotes && (
            <p className="max-h-40 overflow-y-auto text-xs whitespace-pre-wrap text-muted-foreground">
              {offer.releaseNotes}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const host = offer?.host;
                if (!host) return;
                void onRunJob('ota-download', '下载更新包', async () => {
                  const res = await desktopApi().downloadOtaUpdate({
                    confirmedHost: host,
                    baseBackupDir: baseDir,
                  });
                  showReport([res.packagePath], res.report);
                  await onRefresh();
                  return res.report.ok
                    ? '更新包已下载并通过核验，可以继续合成。'
                    : '更新包已下载，但核验未通过，请查看原因。';
                });
              }}
            >
              确认下载
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
