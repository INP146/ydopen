import { Archive, Plus } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { BackupVerificationResult, LocalOtaPackage, PostFlashAction } from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { Button } from '../components/ui/button.js';
import { FlashPanel } from './system/FlashPanel.js';
import { JobBanner } from './system/JobBanner.js';
import { LibraryDialog, type LibraryState, type LibraryView } from './system/LibraryDialog.js';
import { MaintenancePanel } from './system/MaintenancePanel.js';
import { StatusPanel } from './system/StatusPanel.js';
import {
  resolveFlashTarget,
  type FlashTargetKey,
  type LibraryKey,
} from './system/libraryModel.js';
import { hasUsbControl, isActiveSlotSafe, nextStepForSnapshot } from './system/nextStep.js';
import type { SystemActionProps } from './system/types.js';
import { emptyUpgradeDraft, type UpgradeDraft } from './system/UpgradeGoldenView.js';
import type { SystemJob } from './system/useSystemJob.js';

export interface SystemBackupModuleProps extends Omit<SystemActionProps, 'hasControl'> {
  job: SystemJob | null;
  onDismissJob: () => void;
}

export function SystemBackupModule({ job, onDismissJob, ...props }: SystemBackupModuleProps) {
  const { snapshot, busyLabel, onRunAction, onRefresh, onNotice } = props;
  const overview = snapshot.root.overview;
  const hasControl = hasUsbControl(snapshot);
  const actions: SystemActionProps = { ...props, hasControl };

  const [library, setLibrary] = useState<LibraryState | null>(null);
  const [chosenTarget, setChosenTarget] = useState<FlashTargetKey | null>(null);
  const [postFlashAction, setPostFlashAction] = useState<PostFlashAction>('switch-and-reboot');
  const [verification, setVerification] = useState<BackupVerificationResult | null>(null);
  const [upgradeDraft, setUpgradeDraft] = useState<UpgradeDraft | null>(null);

  // 首次切入硬化系统后，备用槽仍是原厂：默认改为只同步、不切槽
  useEffect(() => {
    if (snapshot.connection.standbySlotNeedsSync) setPostFlashAction('sync-standby-only');
  }, [snapshot.connection.standbySlotNeedsSync]);

  const goldens = snapshot.backups.filter((b) => b.isGoldenStock);
  const dailyBackupsCount = snapshot.backups.length - goldens.length;
  const derivedImagesCount = snapshot.derivedImages.length;
  const flashTarget = resolveFlashTarget(chosenTarget, snapshot.backups, snapshot.derivedImages);
  const nextStep = nextStepForSnapshot(snapshot);

  const openLibrary = (view: LibraryView = { name: 'browse' }, selected: LibraryKey | null = null) =>
    setLibrary({ mode: 'manage', view, selected });
  const openUpgrade = (goldenDir: string) => {
    setUpgradeDraft((prev) => (prev?.baseDir === goldenDir ? prev : emptyUpgradeDraft(goldenDir)));
    openLibrary({ name: 'upgrade-golden', goldenDir }, `stock:${goldenDir}`);
  };
  const upgradeWithPackage = (pkg: LocalOtaPackage, goldenDir: string) =>
    void onRunAction('核验更新包', async () => {
      const report = await desktopApi().inspectOtaPackages([pkg.filePath], goldenDir);
      setUpgradeDraft({
        ...emptyUpgradeDraft(goldenDir),
        step: 'review',
        packagePaths: [pkg.filePath],
        report,
      });
      // 核验期间用户可能已关闭弹层，此时不重新打开
      setLibrary(
        (prev) =>
          prev && {
            ...prev,
            view: { name: 'upgrade-golden', goldenDir },
            selected: `stock:${goldenDir}`,
          },
      );
    });
  const linkBackup = () =>
    void onRunAction('关联已有备份', async () => {
      const res = await desktopApi().pickExistingBackupDir();
      if (!res) return;
      if (!res.valid) throw new Error(res.error ?? '备份目录 SHA-256 校验未通过');
      setVerification(res);
      await onRefresh();
      openLibrary({ name: 'browse' }, `${res.isGoldenStock ? 'stock' : 'backup'}:${res.backupDir}`);
      onNotice('备份已通过校验并关联');
    });

  const jobRunning = job?.status === 'running';
  let nextAction: ReactNode = null;
  if (nextStep === 'create-golden') {
    nextAction = (
      <Button
        type="button"
        size="sm"
        disabled={jobRunning}
        onClick={() => openLibrary({ name: 'create-backup' })}
      >
        创建母盘…
      </Button>
    );
  } else if (nextStep === 'link-golden') {
    nextAction = (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={Boolean(busyLabel)}
        onClick={linkBackup}
      >
        关联已有备份…
      </Button>
    );
  } else if (nextStep === 'build-image' && goldens[0]) {
    const { backupDir } = goldens[0];
    nextAction = (
      <Button
        type="button"
        size="sm"
        disabled={jobRunning}
        onClick={() =>
          openLibrary({ name: 'build-image', goldenDir: backupDir }, `stock:${backupDir}`)
        }
      >
        制作镜像…
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <StatusPanel
        overview={overview}
        nextStep={nextStep}
        libraryCounts={{
          goldens: goldens.length,
          images: derivedImagesCount,
          backups: dailyBackupsCount,
        }}
        headerActions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => openLibrary()}>
              <Archive className="size-3.5" />
              管理备份与镜像
            </Button>
            {/* “创建母盘”打开的就是新建备份，不重复放两个入口 */}
            {nextStep !== 'create-golden' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openLibrary({ name: 'create-backup' })}
              >
                <Plus className="size-3.5" />
                新建备份
              </Button>
            )}
          </>
        }
        nextAction={nextAction}
      />

      {job && (
        <JobBanner
          job={job}
          onDismiss={onDismissJob}
          action={
            job.kind === 'ota-download' && job.status === 'done' && upgradeDraft ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => openUpgrade(upgradeDraft.baseDir)}
              >
                继续升级母盘
              </Button>
            ) : undefined
          }
        />
      )}

      <FlashPanel
        snapshot={snapshot}
        busyLabel={busyLabel}
        hasControl={hasControl}
        target={flashTarget}
        postFlashAction={postFlashAction}
        onPostFlashActionChange={setPostFlashAction}
        onChangeTarget={() =>
          setLibrary({ mode: 'pick', view: { name: 'browse' }, selected: flashTarget })
        }
        onRunJob={props.onRunJob}
        onRefresh={onRefresh}
      />

      <MaintenancePanel {...actions} activeSlotConfirmed={isActiveSlotSafe(overview)} />

      <LibraryDialog
        {...actions}
        state={library}
        onStateChange={setLibrary}
        job={job}
        onDismissJob={onDismissJob}
        flashTarget={flashTarget}
        onPickTarget={setChosenTarget}
        onImageBuilt={(image) => setChosenTarget(`derived:${image.imageId}`)}
        verification={verification}
        onVerified={setVerification}
        upgradeDraft={upgradeDraft}
        onUpgradeDraftChange={setUpgradeDraft}
        onOpenUpgrade={openUpgrade}
        onUseOtaPackage={upgradeWithPackage}
        onLinkBackup={linkBackup}
      />
    </div>
  );
}
