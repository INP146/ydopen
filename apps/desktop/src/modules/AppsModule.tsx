import { useState } from 'react';
import type { AppSnapshot, DevMiniappBuildSummary } from '../../shared/ipc.js';
import { AppListCard } from './apps/AppListCard.js';
import { CompanionCard } from './apps/CompanionCard.js';
import { DevMiniappDialog, type DevMiniappDraft } from './apps/DevMiniappDialog.js';

export interface AppsModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}

const EMPTY_DEV_DRAFT: DevMiniappDraft = {
  sourceDir: '',
  appId: '',
  appName: '',
  version: '',
};

/** 应用管理：顶部配套面板状态栏 + 核心应用列表（支持拖拽 .amr）+ 按需弹出的开发者快编工作台 */
export function AppsModule({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: AppsModuleProps) {
  const [launchAfterInstall, setLaunchAfterInstall] = useState<boolean>(true);
  const [devDialogOpen, setDevDialogOpen] = useState<boolean>(false);
  const [devDraft, setDevDraft] = useState<DevMiniappDraft>(EMPTY_DEV_DRAFT);
  const [lastBuildSummary, setLastBuildSummary] =
    useState<DevMiniappBuildSummary | null>(null);

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const busy = Boolean(busyLabel);
  const shared = { hasControl, busy, onRunAction, onSnapshotChange, onNotice };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5">
      <CompanionCard snapshot={snapshot} {...shared} />

      <AppListCard
        snapshot={snapshot}
        {...shared}
        launchAfterInstall={launchAfterInstall}
        onLaunchAfterInstallChange={setLaunchAfterInstall}
        hasLastDevBuild={Boolean(lastBuildSummary)}
        onOpenDevDialog={() => setDevDialogOpen(true)}
      />

      <DevMiniappDialog
        open={devDialogOpen}
        onOpenChange={setDevDialogOpen}
        draft={devDraft}
        onDraftChange={setDevDraft}
        lastBuildSummary={lastBuildSummary}
        onBuildSummary={setLastBuildSummary}
        {...shared}
      />
    </div>
  );
}
