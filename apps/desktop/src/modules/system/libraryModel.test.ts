import { describe, expect, it } from 'vitest';
import type { BackupSummary, DerivedImageManifest, LocalOtaPackage } from '../../../shared/ipc.js';
import {
  canUpgradeWith,
  findLibraryItem,
  groupLibrary,
  resolveFlashTarget,
  toFlashSource,
} from './libraryModel.js';

const backup = (id: string, isGoldenStock: boolean) =>
  ({ backupId: id, backupDir: `/b/${id}`, isGoldenStock }) as BackupSummary;
const image = (imageId: string, baseBackupId: string, baseBackupDir = `/b/${baseBackupId}`) =>
  ({ imageId, baseBackupId, baseBackupDir }) as DerivedImageManifest;

describe('groupLibrary', () => {
  it('把派生镜像挂到对应母盘下，并单列日常备份与找不到母盘的镜像', () => {
    const groups = groupLibrary(
      [backup('g1', true), backup('d1', false), backup('g2', true)],
      [image('i1', 'g2'), image('i2', 'gone'), image('i3', 'g1', '/moved/g1')],
    );
    expect(groups.goldens.map((g) => [g.backup.backupId, g.images.map((i) => i.imageId)])).toEqual([
      ['g1', ['i3']],
      ['g2', ['i1']],
    ]);
    expect(groups.orphanImages.map((i) => i.imageId)).toEqual(['i2']);
    expect(groups.dailyBackups.map((b) => b.backupId)).toEqual(['d1']);
  });
});

describe('resolveFlashTarget', () => {
  const backups = [backup('g1', true), backup('d1', false)];

  it('保留仍然存在的选择，失效后回到最新镜像', () => {
    const images = [image('new', 'g1'), image('old', 'g1')];
    expect(resolveFlashTarget('derived:old', backups, images)).toBe('derived:old');
    expect(resolveFlashTarget('stock:/b/g1', backups, images)).toBe('stock:/b/g1');
    expect(resolveFlashTarget('derived:deleted', backups, images)).toBe('derived:new');
  });

  it('没有派生镜像时不自动选中原厂母盘', () => {
    expect(resolveFlashTarget(null, backups, [])).toBeNull();
  });

  it('日常备份不能冒充母盘成为刷写来源', () => {
    expect(resolveFlashTarget('stock:/b/d1', backups, [])).toBeNull();
    expect(findLibraryItem('backup:/b/d1', backups, [])?.kind).toBe('backup');
  });
});

it('canUpgradeWith 只匹配起始版本一致的母盘和下载完整的包', () => {
  const golden = { ...backup('g1', true), osVersion: '4.61.0' };
  const pkg = { state: 'ready', baseVersion: '4.61.0' } as LocalOtaPackage;
  expect(canUpgradeWith(pkg, golden)).toBe(true);
  expect(canUpgradeWith({ ...pkg, baseVersion: null }, golden)).toBe(true);
  expect(canUpgradeWith({ ...pkg, baseVersion: '4.61.1' }, golden)).toBe(false);
  expect(canUpgradeWith({ ...pkg, state: 'partial', baseVersion: null }, golden)).toBe(false);
  expect(canUpgradeWith(pkg, { ...golden, isGoldenStock: false })).toBe(false);
});

it('toFlashSource 还原刷写来源', () => {
  expect(toFlashSource('stock:/b/g:1')).toEqual({ kind: 'golden-stock', backupDir: '/b/g:1' });
  expect(toFlashSource('derived:i1')).toEqual({ kind: 'derived-image', imageId: 'i1' });
});
