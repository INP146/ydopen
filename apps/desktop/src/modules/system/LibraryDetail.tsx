import { Disc, FileCheck2, FolderOpen, Lock, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BackupVerificationResult, DerivedImageManifest } from '../../../shared/ipc.js';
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
import { maskBackupId } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { cn } from '../../lib/utils.js';
import type { LibraryItem } from './libraryModel.js';
import type { SystemActionProps } from './types.js';

export function Fields({ rows }: { rows: Array<[name: string, value: ReactNode, wide?: boolean]> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs">
      {rows.map(([name, value, wide]) => (
        <div key={name} className={cn('min-w-0', wide && 'col-span-2')}>
          <dt className="text-[11px] text-muted-foreground">{name}</dt>
          <dd className="min-w-0 break-all text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DeleteButton({
  title,
  description,
  disabled,
  onConfirm,
}: {
  title: string;
  description: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          className="hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
        >
          <Trash2 />
          删除…
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction className="bg-red-500 text-white hover:bg-red-600" onClick={onConfirm}>
            删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function VerificationResult({ result }: { result: BackupVerificationResult }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p
        className={cn(
          'text-xs font-medium',
          result.valid
            ? 'text-emerald-700 dark:text-emerald-300'
            : 'text-red-600 dark:text-red-400',
        )}
      >
        {result.valid
          ? `${result.checkedFiles} 个文件全部通过 SHA-256 校验`
          : `校验失败：${result.error ?? '文件与清单不一致'}`}
      </p>
      <ul className="divide-y divide-border/60 border-y border-border/60">
        {result.manifest?.entries.map((entry) => (
          <li key={entry.fileName} className="flex items-baseline gap-3 py-1.5 text-[11px]">
            <span className="min-w-0 flex-1 truncate font-mono text-foreground" title={entry.devicePath}>
              {entry.name}
            </span>
            <span className="text-muted-foreground tabular-nums">{formatBytes(entry.sizeBytes)}</span>
            <span className="font-mono text-muted-foreground" title={entry.sha256}>
              {entry.sha256.slice(0, 12)}…
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LibraryDetail({
  item,
  images,
  manage,
  verification,
  busyLabel,
  onVerified,
  onBuildImage,
  onUpgrade,
  onRunAction,
  onRefresh,
  onSnapshotChange,
  onNotice,
}: Pick<
  SystemActionProps,
  'busyLabel' | 'onRunAction' | 'onRefresh' | 'onSnapshotChange' | 'onNotice'
> & {
  item: LibraryItem;
  /** 由这份母盘制作的镜像 */
  images: DerivedImageManifest[];
  /** 选镜像时只看信息，不提供管理操作 */
  manage: boolean;
  verification: BackupVerificationResult | null;
  onVerified: (res: BackupVerificationResult) => void;
  onBuildImage: (backupDir: string) => void;
  onUpgrade: (backupDir: string) => void;
}) {
  const { privacyMode, knownSerials } = usePrivacy();
  const mask = (text: string) => maskBackupId(text, privacyMode, knownSerials);
  const busy = Boolean(busyLabel);
  const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false });

  if (item.kind === 'derived') {
    const { image } = item;
    return (
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold break-words text-foreground">{mask(image.label)}</h3>
        <Fields
          rows={[
            ['类型', 'Ydopen 镜像'],
            ['系统版本', `OS ${image.osVersion}`],
            ['配方', `${image.recipeId} r${image.recipeRev}`],
            ['内置 Agent', `v${image.bakedAgentVersion}`],
            ['大小', formatBytes(image.sizeBytes)],
            ['制作时间', time(image.createdAt)],
            ['镜像 ID', <span className="font-mono text-[11px]">{mask(image.imageId)}</span>, true],
            ['SHA-256', <span className="font-mono text-[11px]">{image.sha256}</span>, true],
          ]}
        />
        {manage && (
          <div className="-ml-2.5">
            <DeleteButton
              title={`删除镜像「${mask(image.label)}」？`}
              description="只删除电脑上的这份镜像，原厂母盘和词典笔不受影响。之后可以重新制作。"
              disabled={busy}
              onConfirm={() =>
                void onRunAction('删除镜像', async () => {
                  onSnapshotChange(await desktopApi().deleteDerivedImage(image.imageId));
                  onNotice('已删除镜像');
                })
              }
            />
          </div>
        )}
      </div>
    );
  }

  const { backup } = item;
  const isGolden = item.kind === 'stock';
  const name = mask(backup.label || backup.backupId);
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold break-words text-foreground">{name}</h3>
      <Fields
        rows={[
          ['类型', isGolden ? '原厂母盘' : '日常备份'],
          ['系统版本', `OS ${backup.osVersion}`],
          ['来源', backup.activeSlot === '_a' ? 'A 槽' : 'B 槽'],
          ['内容', `${backup.entryCount} 项${backup.hasUserdataArchive ? '，含用户配置' : ''}`],
          ['大小', formatBytes(backup.totalBytes)],
          ['创建时间', time(backup.createdAt)],
          ...(isGolden
            ? ([
                ['已制作镜像', images.length ? images.map((i) => mask(i.label)).join('、') : '无', true],
              ] as Array<[string, ReactNode, boolean]>)
            : []),
          ['备份 ID', <span className="font-mono text-[11px]">{mask(backup.backupId)}</span>, true],
        ]}
      />
      {manage && (
        <>
          {isGolden && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => onBuildImage(backup.backupDir)}
              >
                <Disc />
                制作镜像…
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => onUpgrade(backup.backupDir)}
              >
                升级母盘…
              </Button>
            </div>
          )}
          <div className="-ml-2.5 flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                void onRunAction('校验备份', async () => {
                  const res = await desktopApi().verifyBackupDir(backup.backupDir);
                  onVerified(res);
                  if (!res.valid) throw new Error(res.error ?? '备份校验未通过');
                  await onRefresh();
                })
              }
            >
              <FileCheck2 />
              {busyLabel === '校验备份' ? '正在校验…' : '校验文件'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void desktopApi().openPathInFinder(backup.backupDir)}
            >
              <FolderOpen />
              打开目录
            </Button>
            {backup.protected || isGolden ? (
              <span className="inline-flex items-center gap-1 px-2.5 text-[11px] text-muted-foreground">
                <Lock className="size-3" />
                受保护，不能删除
              </span>
            ) : (
              <DeleteButton
                title={`删除备份「${name}」？`}
                description="将从电脑上永久删除这份日常备份，无法恢复。原厂母盘不受影响。"
                disabled={busy}
                onConfirm={() =>
                  void onRunAction('删除备份', async () => {
                    onSnapshotChange(await desktopApi().deleteBackup(backup.backupDir));
                    onNotice('已删除备份');
                  })
                }
              />
            )}
          </div>
          {verification && <VerificationResult result={verification} />}
        </>
      )}
    </div>
  );
}
