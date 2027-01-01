import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BackupEntryManifest, BackupManifest } from '../shared/ipc.js';
import {
  EROFS_SUPER_MAGIC_V1,
  EROFS_SUPER_OFFSET,
  PRE_AB_BACKUP_PARTITIONS,
} from '../shared/partitions.js';
import { DesktopBackend } from './desktopBackend.js';
import { resolveYdopenPaths } from './paths.js';

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('DesktopBackend isolated home library & Golden Stock auto-discovery', () => {
  it('auto-discovers a Golden Stock backup in $YDOPEN_HOME/backups and protects it from deletion', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-backend-home-'));
    try {
      const paths = resolveYdopenPaths({ homeDirOverride: tmpHome });
      const backend = new DesktopBackend(paths);

      const goldenDir = path.join(paths.backupsDir, 'stock-4.61.0-slot_b-20261227-000000');
      fs.mkdirSync(goldenDir, { recursive: true });

      const entries: BackupEntryManifest[] = [];
      PRE_AB_BACKUP_PARTITIONS.forEach((name, idx) => {
        const fileName = `${String(idx + 1).padStart(2, '0')}-${name}.img`;
        const content = Buffer.from(`synthetic-part-${name}`);
        fs.writeFileSync(path.join(goldenDir, fileName), content);
        entries.push({
          name,
          role: name === 'mmcblk0boot0' ? 'boot-hardware' : 'pre-ab',
          devicePath: name === 'mmcblk0boot0' ? '/dev/mmcblk0boot0' : `/dev/mmcblk0p${idx}`,
          fileName,
          sizeBytes: content.length,
          partitionBytes: content.length,
          sha256: sha256Hex(content),
        });
      });

      const erofs = Buffer.alloc(8192, 0);
      erofs.writeUInt32LE(EROFS_SUPER_MAGIC_V1, EROFS_SUPER_OFFSET + 0x00);
      erofs.writeUInt8(12, EROFS_SUPER_OFFSET + 0x0c);
      erofs.writeUInt32LE(2, EROFS_SUPER_OFFSET + 0x24);
      fs.writeFileSync(path.join(goldenDir, '13-rootfs_b.erofs'), erofs);
      entries.push({
        name: 'rootfs_b',
        role: 'active-system',
        devicePath: '/dev/mmcblk0p13',
        fileName: '13-rootfs_b.erofs',
        sizeBytes: erofs.length,
        partitionBytes: 16384,
        sha256: sha256Hex(erofs),
        erofsBlocks: 2,
      });

      const manifest: BackupManifest = {
        schemaVersion: 1,
        createdAt: '2026-12-27T00:00:00.000Z',
        hardwareModel: 'Synthetic Cv1813 Y18 Board',
        osVersion: '4.61.0',
        activeSlot: '_b',
        activeRootDev: '/dev/mmcblk0p13',
        entries,
      };
      fs.writeFileSync(
        path.join(goldenDir, 'backup-manifest.json'),
        JSON.stringify(manifest, null, 2),
        'utf8',
      );

      const snapshot = await backend.getSnapshot();
      expect(snapshot.paths.imagesDir).toBe(path.join(tmpHome, 'images'));
      expect(snapshot.connection.mode).toBe('no-adb');
      expect(snapshot.backups).toHaveLength(1);
      expect(snapshot.backups[0]?.isGoldenStock).toBe(true);
      expect(snapshot.config.verifiedBackupDir).toBe(path.resolve(goldenDir));
      expect(snapshot.backup?.valid).toBe(true);
      expect(snapshot.derivedImages).toEqual([]);

      await expect(backend.deleteBackup(goldenDir)).rejects.toThrow(/原厂全量母盘备份受保护/);
      await expect(
        backend.clearDeviceLog('ota' as unknown as 'agent'),
      ).rejects.toThrow(/仅支持清空 agent 或 sshd 日志/);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
