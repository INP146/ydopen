import { ArrowLeft, FolderSearch, Plus } from 'lucide-react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type {
  BackupVerificationResult,
  DerivedImageManifest,
  LocalOtaPackage,
} from '../../../shared/ipc.js';
import { formatBytes } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog.js';
import { maskBackupId } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { cn } from '../../lib/utils.js';
import { BuildImageView } from './BuildImageView.js';
import { CreateBackupView } from './CreateBackupView.js';
import { JobBanner } from './JobBanner.js';
import { LibraryDetail } from './LibraryDetail.js';
import {
  backupKey,
  findLibraryItem,
  groupLibrary,
  type FlashTargetKey,
  type LibraryItem,
  type LibraryKey,
} from './libraryModel.js';
import type { SystemActionProps } from './types.js';
import { OtaPackageDetail } from './OtaPackageDetail.js';
import { UpgradeGoldenView, type UpgradeDraft } from './UpgradeGoldenView.js';
import type { SystemJob } from './useSystemJob.js';
import { ViewFooter } from './viewParts.js';

export type LibraryView =
  | { name: 'browse' }
  | { name: 'create-backup' }
  | { name: 'build-image'; goldenDir: string }
  | { name: 'upgrade-golden'; goldenDir: string };

export interface LibraryState {
  mode: 'manage' | 'pick';
  view: LibraryView;
  selected: LibraryKey | null;
}

const BROWSE: LibraryView = { name: 'browse' };

function Row({
  title,
  meta,
  tag,
  selected,
  onSelect,
}: {
  title: string;
  meta: string;
  tag?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        'flex w-full cursor-pointer flex-col rounded-md px-2.5 py-1 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50',
        selected ? 'bg-accent' : 'hover:bg-accent/50',
      )}
    >
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{title}</span>
        {tag && <span className="shrink-0 text-[11px] text-sky-700 dark:text-sky-300">{tag}</span>}
      </span>
      <span className="truncate text-[11px] text-muted-foreground tabular-nums">{meta}</span>
    </button>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

export function LibraryDialog({
  state,
  onStateChange,
  job,
  onDismissJob,
  flashTarget,
  onPickTarget,
  onImageBuilt,
  verification,
  onVerified,
  upgradeDraft,
  onUpgradeDraftChange,
  onOpenUpgrade,
  onUseOtaPackage,
  onLinkBackup,
  ...actions
}: SystemActionProps & {
  /** null 表示弹层关闭 */
  state: LibraryState | null;
  onStateChange: Dispatch<SetStateAction<LibraryState | null>>;
  job: SystemJob | null;
  onDismissJob: () => void;
  flashTarget: FlashTargetKey | null;
  onPickTarget: (key: FlashTargetKey) => void;
  onImageBuilt: (image: DerivedImageManifest) => void;
  verification: BackupVerificationResult | null;
  onVerified: (res: BackupVerificationResult) => void;
  upgradeDraft: UpgradeDraft | null;
  onUpgradeDraftChange: Dispatch<SetStateAction<UpgradeDraft | null>>;
  onOpenUpgrade: (goldenDir: string) => void;
  onUseOtaPackage: (pkg: LocalOtaPackage, goldenDir: string) => void;
  onLinkBackup: () => void;
}) {
  const { snapshot, busyLabel } = actions;
  const { privacyMode, knownSerials } = usePrivacy();
  const mask = (text: string) => maskBackupId(text, privacyMode, knownSerials);
  const close = () => onStateChange(null);
  // 任务完成时弹层可能已被关闭，此时不重新打开
  const show = (view: LibraryView, selected?: LibraryKey) =>
    onStateChange((prev) => prev && { ...prev, view, selected: selected ?? prev.selected });

  if (!state) return null;

  const { backups, derivedImages, otaPackages } = snapshot;
  const groups = groupLibrary(backups, derivedImages);
  const manage = state.mode === 'manage';
  const firstKey: LibraryKey | null =
    groups.goldens[0]
      ? backupKey(groups.goldens[0].backup)
      : groups.orphanImages[0]
        ? `derived:${groups.orphanImages[0].imageId}`
        : manage && groups.dailyBackups[0]
          ? backupKey(groups.dailyBackups[0])
          : manage && otaPackages[0]
            ? `ota:${otaPackages[0].fileName}`
            : null;
  const findPackage = (key: LibraryKey | null) =>
    (manage && otaPackages.find((p) => `ota:${p.fileName}` === key)) || null;
  const selectedKey =
    findLibraryItem(state.selected, backups, derivedImages) || findPackage(state.selected)
      ? state.selected
      : firstKey;
  const otaPackage = findPackage(selectedKey);
  const item = findLibraryItem(selectedKey, backups, derivedImages);

  const derivedGroup = (it: LibraryItem) =>
    it.kind === 'stock'
      ? (groups.goldens.find((g) => g.backup.backupDir === it.backup.backupDir)?.images ?? [])
      : [];

  const goldenDir = 'goldenDir' in state.view ? state.view.goldenDir : null;
  const golden = backups.find((b) => b.isGoldenStock && b.backupDir === goldenDir) ?? null;
  // 表单依赖的母盘已经不在库里时退回列表
  const view = goldenDir && !golden ? BROWSE : state.view;
  const goldenName = golden ? mask(golden.label || golden.backupId) : '';

  const heading = {
    browse: manage
      ? ['备份与镜像', '保存在这台电脑上的原厂母盘、系统镜像、日常备份和官方更新包。']
      : ['选择要刷写的镜像', '原厂母盘可以把词典笔刷回原厂系统。'],
    'create-backup': ['新建备份', '从已连接的词典笔导出到电脑。'],
    'build-image': ['制作镜像', `母盘：${goldenName} · OS ${golden?.osVersion ?? ''}`],
    'upgrade-golden': ['升级母盘', `基于：${goldenName} · OS ${golden?.osVersion ?? ''}`],
  }[view.name];

  const imageRow = (image: DerivedImageManifest) => {
    const key: LibraryKey = `derived:${image.imageId}`;
    return (
      <Row
        key={key}
        title={mask(image.label)}
        meta={`镜像 r${image.recipeRev} · OS ${image.osVersion} · ${formatBytes(image.sizeBytes)}`}
        tag={flashTarget === key ? '待刷写' : undefined}
        selected={selectedKey === key}
        onSelect={() => show(BROWSE, key)}
      />
    );
  };
  const backupRow = (backup: (typeof backups)[number]) => {
    const key = backupKey(backup);
    return (
      <Row
        key={key}
        title={mask(backup.label || backup.backupId)}
        meta={`OS ${backup.osVersion} · ${formatBytes(backup.totalBytes)} · ${new Date(backup.createdAt).toLocaleDateString('zh-CN')}`}
        tag={flashTarget === key ? '待刷写' : undefined}
        selected={selectedKey === key}
        onSelect={() => show(BROWSE, key)}
      />
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className={cn(
          'max-h-[calc(100vh-4rem)]',
          view.name === 'browse'
            ? 'h-[min(560px,calc(100vh-4rem))] max-w-[min(860px,calc(100vw-4rem))]'
            : 'max-w-[600px]',
        )}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border py-2.5 pr-14 pl-5">
          {view.name !== 'browse' && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="返回列表"
              className="-ml-2"
              onClick={() => show(BROWSE)}
            >
              <ArrowLeft />
            </Button>
          )}
          <div className="min-w-0 flex-1">
            <DialogTitle>{heading[0]}</DialogTitle>
            <DialogDescription className="truncate">{heading[1]}</DialogDescription>
          </div>
          {view.name === 'browse' && manage && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={Boolean(busyLabel)}
                onClick={onLinkBackup}
              >
                <FolderSearch />
                关联已有备份…
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => show({ name: 'create-backup' })}
              >
                <Plus />
                新建备份
              </Button>
            </>
          )}
        </div>

        {job && (
          <div className="shrink-0 px-5 pt-3">
            <JobBanner job={job} onDismiss={onDismissJob} hint="可以关闭这个窗口，任务会继续。" />
          </div>
        )}

        {view.name === 'browse' && (
          <div className="grid min-h-0 flex-1 grid-cols-[19rem_1fr]">
            <div className="flex min-h-0 flex-col gap-3 overflow-y-auto border-r border-border p-2">
              {groups.goldens.length > 0 && (
                <Group title="原厂母盘与镜像">
                  {groups.goldens.map(({ backup, images }) => (
                    <div key={backup.backupDir} className="flex flex-col gap-0.5">
                      {backupRow(backup)}
                      {images.length > 0 && (
                        <div className="ml-4 flex flex-col gap-0.5 border-l border-ring/50 pl-1.5">
                          {images.map(imageRow)}
                        </div>
                      )}
                    </div>
                  ))}
                </Group>
              )}
              {groups.orphanImages.length > 0 && (
                <Group title="母盘不在库中的镜像">
                  {groups.orphanImages.map(imageRow)}
                </Group>
              )}
              {manage && groups.dailyBackups.length > 0 && (
                <Group title="日常备份">{groups.dailyBackups.map(backupRow)}</Group>
              )}
              {manage && otaPackages.length > 0 && (
                <Group title="官方更新包">
                  {otaPackages.map((pkg) => {
                    const key: LibraryKey = `ota:${pkg.fileName}`;
                    return (
                      <Row
                        key={key}
                        title={
                          pkg.baseVersion
                            ? `${pkg.baseVersion} → ${pkg.targetVersion}`
                            : pkg.targetVersion
                        }
                        meta={`${formatBytes(pkg.sizeBytes)} · ${new Date(pkg.modifiedAt).toLocaleDateString('zh-CN')}`}
                        tag={
                          pkg.state === 'partial'
                            ? '未下载完'
                            : pkg.state === 'invalid'
                              ? '文件损坏'
                              : undefined
                        }
                        selected={selectedKey === key}
                        onSelect={() => show(BROWSE, key)}
                      />
                    );
                  })}
                </Group>
              )}
              {!firstKey && (
                <p className="px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
                  {manage
                    ? '还没有备份。先从原厂系统创建一份母盘，才能制作镜像。'
                    : '还没有可刷写的镜像。'}
                </p>
              )}
            </div>
            <div className="min-h-0 overflow-y-auto px-5 py-4">
              {otaPackage && (
                <OtaPackageDetail
                  pkg={otaPackage}
                  snapshot={snapshot}
                  busyLabel={busyLabel}
                  onUse={onUseOtaPackage}
                  onRunAction={actions.onRunAction}
                  onSnapshotChange={actions.onSnapshotChange}
                  onNotice={actions.onNotice}
                />
              )}
              {item && (
                <LibraryDetail
                  item={item}
                  images={derivedGroup(item)}
                  manage={manage}
                  verification={
                    item.kind !== 'derived' && verification?.backupDir === item.backup.backupDir
                      ? verification
                      : null
                  }
                  busyLabel={busyLabel}
                  onVerified={onVerified}
                  onBuildImage={(dir) => show({ name: 'build-image', goldenDir: dir })}
                  onUpgrade={onOpenUpgrade}
                  onRunAction={actions.onRunAction}
                  onRefresh={actions.onRefresh}
                  onSnapshotChange={actions.onSnapshotChange}
                  onNotice={actions.onNotice}
                />
              )}
            </div>
          </div>
        )}
        {view.name === 'browse' && !manage && (
          <ViewFooter>
            <Button type="button" variant="outline" onClick={close}>
              取消
            </Button>
            <Button
              type="button"
              disabled={Boolean(busyLabel) || !item || item.kind === 'backup'}
              onClick={() => {
                onPickTarget(selectedKey as FlashTargetKey);
                close();
              }}
            >
              用这个刷写
            </Button>
          </ViewFooter>
        )}

        {view.name === 'create-backup' && (
          <CreateBackupView
            snapshot={snapshot}
            busyLabel={busyLabel}
            hasControl={actions.hasControl}
            onRunJob={actions.onRunJob}
            onRefresh={actions.onRefresh}
            onCreated={(res) => {
              onVerified(res);
              show(BROWSE, `${res.isGoldenStock ? 'stock' : 'backup'}:${res.backupDir}`);
            }}
          />
        )}
        {view.name === 'build-image' && golden && (
          <BuildImageView
            golden={golden}
            busyLabel={busyLabel}
            hasControl={actions.hasControl}
            onRunJob={actions.onRunJob}
            onRefresh={actions.onRefresh}
            onBuilt={(image) => {
              onImageBuilt(image);
              show(BROWSE, `derived:${image.imageId}`);
            }}
          />
        )}
        {view.name === 'upgrade-golden' && golden && upgradeDraft && (
          <UpgradeGoldenView
            golden={golden}
            draft={upgradeDraft}
            onDraftChange={onUpgradeDraftChange}
            snapshot={snapshot}
            busyLabel={busyLabel}
            onRunAction={actions.onRunAction}
            onRunJob={actions.onRunJob}
            onRefresh={actions.onRefresh}
            onSnapshotChange={actions.onSnapshotChange}
            onNotice={actions.onNotice}
            onSynthesized={(dir) => show(BROWSE, `stock:${dir}`)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
