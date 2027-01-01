import type {
  BackupSummary,
  DerivedImageManifest,
  FlashImageSource,
  LocalOtaPackage,
} from '../../../shared/ipc.js';

/** 备份与镜像弹层中一个条目的唯一键；`stock:` 与 `derived:` 可作为刷写来源 */
export type FlashTargetKey = `stock:${string}` | `derived:${string}`;
export type LibraryKey = FlashTargetKey | `backup:${string}` | `ota:${string}`;

export interface LibraryGroups {
  goldens: Array<{ backup: BackupSummary; images: DerivedImageManifest[] }>;
  /** 基础母盘已不在库中的派生镜像，仍可直接刷写 */
  orphanImages: DerivedImageManifest[];
  dailyBackups: BackupSummary[];
}

export type LibraryItem =
  | { kind: 'stock' | 'backup'; backup: BackupSummary }
  | { kind: 'derived'; image: DerivedImageManifest };

export function backupKey(backup: BackupSummary): LibraryKey {
  return backup.isGoldenStock ? `stock:${backup.backupDir}` : `backup:${backup.backupDir}`;
}

export function groupLibrary(
  backups: readonly BackupSummary[],
  images: readonly DerivedImageManifest[],
): LibraryGroups {
  const goldens = backups
    .filter((b) => b.isGoldenStock)
    .map((backup) => ({ backup, images: [] as DerivedImageManifest[] }));
  const orphanImages: DerivedImageManifest[] = [];
  for (const image of images) {
    // 目录可能被移动，ID 可能因手工拷贝而重复：先精确匹配目录，再按 ID 匹配
    const owner =
      goldens.find((g) => g.backup.backupDir === image.baseBackupDir) ??
      goldens.find((g) => g.backup.backupId === image.baseBackupId);
    (owner?.images ?? orphanImages).push(image);
  }
  return { goldens, orphanImages, dailyBackups: backups.filter((b) => !b.isGoldenStock) };
}

export function findLibraryItem(
  key: LibraryKey | null,
  backups: readonly BackupSummary[],
  images: readonly DerivedImageManifest[],
): LibraryItem | null {
  if (!key) return null;
  if (key.startsWith('derived:')) {
    const image = images.find((i) => `derived:${i.imageId}` === key);
    return image ? { kind: 'derived', image } : null;
  }
  const backup = backups.find((b) => backupKey(b) === key);
  return backup ? { kind: backup.isGoldenStock ? 'stock' : 'backup', backup } : null;
}

/** 更新包能升级哪些母盘：增量包只认起始版本，全量包可用于任何母盘 */
export function canUpgradeWith(pkg: LocalOtaPackage, golden: BackupSummary): boolean {
  return (
    golden.isGoldenStock &&
    pkg.state === 'ready' &&
    (pkg.baseVersion === null || pkg.baseVersion === golden.osVersion)
  );
}

/**
 * 用户选过且仍在库中的优先，否则取最新的派生镜像。
 * 不会自动选中原厂母盘：刷回原厂必须由用户明确选择。
 */
export function resolveFlashTarget(
  chosen: FlashTargetKey | null,
  backups: readonly BackupSummary[],
  images: readonly DerivedImageManifest[],
): FlashTargetKey | null {
  if (chosen && findLibraryItem(chosen, backups, images)) return chosen;
  return images[0] ? `derived:${images[0].imageId}` : null;
}

export function toFlashSource(key: FlashTargetKey): FlashImageSource {
  return key.startsWith('stock:')
    ? { kind: 'golden-stock', backupDir: key.slice('stock:'.length) }
    : { kind: 'derived-image', imageId: key.slice('derived:'.length) };
}
