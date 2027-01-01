import { FolderOpen } from 'lucide-react';
import { useState } from 'react';
import type { LocalOtaPackage } from '../../../shared/ipc.js';
import { desktopApi, formatBytes } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select.js';
import { maskBackupId } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { DeleteButton, Fields } from './LibraryDetail.js';
import { canUpgradeWith } from './libraryModel.js';
import type { SystemActionProps } from './types.js';

const STATE_TEXT: Record<LocalOtaPackage['state'], string> = {
  ready: '已下载',
  partial: '未下载完',
  invalid: '文件损坏',
};

export function OtaPackageDetail({
  pkg,
  snapshot,
  busyLabel,
  onUse,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: Pick<
  SystemActionProps,
  'snapshot' | 'busyLabel' | 'onRunAction' | 'onSnapshotChange' | 'onNotice'
> & {
  pkg: LocalOtaPackage;
  onUse: (pkg: LocalOtaPackage, goldenDir: string) => void;
}) {
  const { privacyMode, knownSerials } = usePrivacy();
  const busy = Boolean(busyLabel);
  const compatibleGoldens = snapshot.backups.filter((b) => canUpgradeWith(pkg, b));
  const [pickedGoldenDir, setPickedGoldenDir] = useState<string>('');
  const selectedGolden =
    compatibleGoldens.find((b) => b.backupDir === pickedGoldenDir) ?? compatibleGoldens[0] ?? null;

  const alreadyUpgraded = snapshot.backups.some(
    (b) => b.isGoldenStock && b.osVersion === pkg.targetVersion,
  );

  let note: string;
  if (pkg.state === 'partial') {
    note = '要继续下载，请在母盘的“升级母盘”里重新从词典笔查询，会从中断处接着下载。';
  } else if (pkg.state === 'invalid') {
    note = '无法读取这个文件。请删除后重新下载。';
  } else if (alreadyUpgraded) {
    note = `已经有 ${pkg.targetVersion} 的母盘，这个包可以删除。`;
  } else if (!selectedGolden) {
    note = pkg.baseVersion
      ? `需要 ${pkg.baseVersion} 的原厂母盘才能使用这个包。`
      : '需要先有一份原厂母盘才能使用这个包。';
  } else {
    note = '核验通过后，可以在电脑上合成新版母盘，不会刷写词典笔。';
  }

  return (
    <div className="flex flex-col gap-3.5">
      <h3 className="text-sm font-semibold text-foreground">官方 {pkg.targetVersion} 更新包</h3>
      <Fields
        rows={[
          ['状态', STATE_TEXT[pkg.state]],
          [pkg.state === 'partial' ? '已下载' : '大小', formatBytes(pkg.sizeBytes)],
          ...(pkg.state === 'ready'
            ? ([['适用版本', pkg.baseVersion ? `仅 ${pkg.baseVersion}` : '不限（全量包）']] as Array<
                [string, string]
              >)
            : []),
          ['下载时间', new Date(pkg.modifiedAt).toLocaleString('zh-CN', { hour12: false })],
          ['文件名', <span className="font-mono text-[11px]">{pkg.fileName}</span>, true],
        ]}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">{note}</p>

      {pkg.state === 'ready' && selectedGolden && (
        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/15 p-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">基准原厂母盘</span>
            {compatibleGoldens.length > 1 ? (
              <Select
                value={selectedGolden.backupDir}
                onValueChange={setPickedGoldenDir}
                disabled={busy}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {compatibleGoldens.map((g) => (
                    <SelectItem key={g.backupDir} value={g.backupDir} className="text-xs">
                      {maskBackupId(g.label || g.backupId, privacyMode, knownSerials)}（OS{' '}
                      {g.osVersion}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="truncate font-mono text-xs text-foreground">
                {maskBackupId(
                  selectedGolden.label || selectedGolden.backupId,
                  privacyMode,
                  knownSerials,
                )}{' '}
                <span className="text-muted-foreground">（OS {selectedGolden.osVersion}）</span>
              </span>
            )}
          </div>
          <div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onUse(pkg, selectedGolden.backupDir)}
            >
              用它升级所选母盘…
            </Button>
          </div>
        </div>
      )}

      <div className="-ml-2.5 flex flex-wrap items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void desktopApi().openPathInFinder(snapshot.paths.otaPackagesDir)}
        >
          <FolderOpen />
          打开目录
        </Button>
        <DeleteButton
          title={`删除 ${pkg.targetVersion} 更新包？`}
          description="只删除电脑上的更新包文件，已合成的母盘不受影响。需要时可以重新下载。"
          disabled={busy}
          onConfirm={() =>
            void onRunAction('删除更新包', async () => {
              onSnapshotChange(await desktopApi().deleteOtaPackage(pkg.fileName));
              onNotice('已删除更新包');
            })
          }
        />
      </div>
    </div>
  );
}
