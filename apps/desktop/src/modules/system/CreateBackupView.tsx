import { HardDriveDownload } from 'lucide-react';
import { useState } from 'react';
import type { BackupScopeFlags, BackupVerificationResult } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Checkbox } from '../../components/ui/checkbox.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { ChoiceCard, ViewFooter } from './viewParts.js';
import type { SystemActionProps } from './types.js';

type Preset = 'full' | 'userdata' | 'custom';

const PRESET_SCOPES: Record<Exclude<Preset, 'custom'>, BackupScopeFlags> = {
  full: { bootAndParam: true, activeSystem: true, inactiveSystem: false, userdata: true },
  userdata: { bootAndParam: false, activeSystem: false, inactiveSystem: false, userdata: true },
};

export function CreateBackupView({
  snapshot,
  busyLabel,
  hasControl,
  onRunJob,
  onRefresh,
  onCreated,
}: Pick<
  SystemActionProps,
  'snapshot' | 'busyLabel' | 'hasControl' | 'onRunJob' | 'onRefresh'
> & { onCreated: (res: BackupVerificationResult) => void }) {
  const overview = snapshot.root.overview;
  const [preset, setPreset] = useState<Preset>('full');
  const [customScope, setCustomScope] = useState<BackupScopeFlags>(PRESET_SCOPES.full);
  const [label, setLabel] = useState('');

  const scope = preset === 'custom' ? customScope : PRESET_SCOPES[preset];
  const anyChecked = Object.values(scope).some(Boolean);
  const coversGolden = scope.bootAndParam && scope.activeSystem;
  const createsGolden = Boolean(coversGolden && overview && !overview.activeSlotHardened);

  const customRows: Array<[keyof BackupScopeFlags, string, string]> = [
    ['bootAndParam', '引导与参数分区', '12 个分区，约 120 MB'],
    ['activeSystem', `当前系统槽${overview ? `（${overview.activeSlot}）` : ''}`, '约 1.2 GB'],
    ['inactiveSystem', `备用系统槽${overview ? `（${overview.inactiveSlot}）` : ''}`, '约 1.2 GB'],
    ['userdata', '用户配置', '保留权限与属主的 userdata 文件快照'],
    ['userdataRawImg', '用户配置原始镜像', '短暂冻结文件系统后导出，256 MB'],
  ];

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
        <div className="flex flex-col gap-2" role="radiogroup" aria-label="备份范围">
          <ChoiceCard
            checked={preset === 'full'}
            disabled={Boolean(busyLabel)}
            onSelect={() => setPreset('full')}
            title="全量备份（推荐）"
            description="引导分区、当前系统和用户配置。从原厂系统导出时会成为受保护的原厂母盘。"
          />
          <ChoiceCard
            checked={preset === 'userdata'}
            disabled={Boolean(busyLabel)}
            onSelect={() => setPreset('userdata')}
            title="只备份用户配置"
            description="体积小，适合改动设置之前留一份。"
          />
          <ChoiceCard
            checked={preset === 'custom'}
            disabled={Boolean(busyLabel)}
            onSelect={() => setPreset('custom')}
            title="自选范围"
            description="逐项选择要导出的分区。"
          />
          {preset === 'custom' && (
            <div className="ml-7 flex flex-col divide-y divide-border/70 border-t border-border/70">
              {customRows.map(([key, title, desc]) => (
                <label
                  key={key}
                  htmlFor={`scope-${key}`}
                  className="flex cursor-pointer items-center gap-2.5 py-2 text-xs"
                >
                  <Checkbox
                    id={`scope-${key}`}
                    checked={Boolean(scope[key])}
                    disabled={Boolean(busyLabel)}
                    onCheckedChange={(v) =>
                      setCustomScope((prev) => ({ ...prev, [key]: Boolean(v) }))
                    }
                  />
                  <span className="font-medium text-foreground">{title}</span>
                  <span className="ml-auto text-[11px] text-muted-foreground">{desc}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="backup-label">备注（可选）</Label>
          <Input
            id="backup-label"
            placeholder="例如：换词库前"
            value={label}
            disabled={Boolean(busyLabel)}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>

        {coversGolden && overview?.activeSlotHardened && (
          <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-300">
            当前运行的是 Ydopen 系统，这份备份会存为日常备份，不能用作原厂母盘。
          </p>
        )}
      </div>

      <ViewFooter
        hint={
          hasControl ? '导出后会在词典笔和电脑两侧核对 SHA-256。' : '需要用 USB 连接词典笔才能备份。'
        }
      >
        <Button
          type="button"
          disabled={Boolean(busyLabel) || !hasControl || !anyChecked}
          onClick={() =>
            void onRunJob('backup', createsGolden ? '创建原厂母盘' : '创建备份', async () => {
              const res = await desktopApi().createBackup({
                ...scope,
                label: label.trim() || undefined,
              });
              await onRefresh();
              onCreated(res);
              return res.isGoldenStock
                ? '原厂母盘已通过双侧 SHA-256 校验，并已开启防删保护。'
                : '备份已通过双侧 SHA-256 校验。';
            })
          }
        >
          <HardDriveDownload />
          {createsGolden ? '创建原厂母盘' : '开始备份'}
        </Button>
      </ViewFooter>
    </>
  );
}
