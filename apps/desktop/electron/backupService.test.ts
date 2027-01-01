import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { BackupEntryManifest, BackupManifest } from '../shared/ipc.js';
import {
  EROFS_SUPER_MAGIC_V1,
  EROFS_SUPER_OFFSET,
  PRE_AB_BACKUP_PARTITIONS,
} from '../shared/partitions.js';
import type { AdbClient } from './adbClient.js';
import {
  deleteBackupDirectory,
  findVerifiedGoldenStockBackup,
  listBackupSummaries,
  runSelectableBackup,
  verifyBackupDirectory,
} from './backupService.js';

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildSyntheticErofs(blocks = 2): Buffer {
  const erofsImg = Buffer.alloc(blocks * 4096, 0);
  erofsImg.writeUInt32LE(EROFS_SUPER_MAGIC_V1, EROFS_SUPER_OFFSET + 0x00);
  erofsImg.writeUInt8(12, EROFS_SUPER_OFFSET + 0x0c); // 4096 B
  erofsImg.writeUInt32LE(blocks, EROFS_SUPER_OFFSET + 0x24);
  return erofsImg;
}

describe('backupService verification, selectable scope & Golden Stock protection', () => {
  it('validates legacy schemaVersion=1 full stock backup as protected Golden Stock and blocks deletion', async () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-backup-root-'));
    const tmpDir = path.join(parentDir, 'stock-4.61.0-slot_b-20261227-000000');
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      const entries: BackupEntryManifest[] = [];

      PRE_AB_BACKUP_PARTITIONS.forEach((name, idx) => {
        const fileName = `${String(idx + 1).padStart(2, '0')}-${name}.img`;
        const content = Buffer.from(`synthetic-partition-${name}`);
        fs.writeFileSync(path.join(tmpDir, fileName), content);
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

      const erofsImg = buildSyntheticErofs(2);
      const sysFile = '13-rootfs_b.erofs';
      fs.writeFileSync(path.join(tmpDir, sysFile), erofsImg);

      entries.push({
        name: 'rootfs_b',
        role: 'active-system',
        devicePath: '/dev/mmcblk0p13',
        fileName: sysFile,
        sizeBytes: erofsImg.length,
        partitionBytes: 16384,
        sha256: sha256Hex(erofsImg),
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
        path.join(tmpDir, 'backup-manifest.json'),
        JSON.stringify(manifest, null, 2),
        'utf8',
      );

      const ok = await verifyBackupDirectory(tmpDir);
      expect(ok.valid).toBe(true);
      expect(ok.isGoldenStock).toBe(true);
      expect(ok.protected).toBe(true);
      expect(ok.checkedFiles).toBe(13);

      const listed = listBackupSummaries(parentDir);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.isGoldenStock).toBe(true);
      expect(listed[0]?.protected).toBe(true);

      const foundGolden = await findVerifiedGoldenStockBackup({
        backupsRootDir: parentDir,
        hardwareModel: 'Synthetic Cv1813 Y18 Board',
      });
      expect(foundGolden?.backupDir).toBe(path.resolve(tmpDir));

      // Protected Golden Stock backup must refuse deletion!
      await expect(deleteBackupDirectory(tmpDir)).rejects.toThrow(/原厂全量母盘备份受保护，禁止删除/);
      expect(fs.existsSync(tmpDir)).toBe(true);

      // Corrupt 1 byte in `uboot.img` and ensure verification fails immediately.
      const ubootFile = path.join(tmpDir, '07-uboot.img');
      fs.writeFileSync(ubootFile, Buffer.from('corrupted-uboot-data'));
      const corrupted = await verifyBackupDirectory(tmpDir);
      expect(corrupted.valid).toBe(false);
      expect(corrupted.error).toMatch(/文件大小不匹配|SHA-256 校验失败/);
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  });

  it('creates a selectable userdata.tar.gz backup from an already-hardened slot as deletable custom backup', async () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-custom-bkp-'));
    try {
      const erofsSb = buildSyntheticErofs(2);
      const gzPayload = zlib.gzipSync(Buffer.from('synthetic-userdata-tar-stream'));
      const gzSha = sha256Hex(gzPayload);

      const fakeAdb = {
        identity: async () => 'uid=0(root)',
        shell: async (_serial: string, script: string) => {
          if (script.includes('===CMDLINE===')) {
            return [
              '===CMDLINE===',
              'console=ttyS0,115200 root=/dev/mmcblk0p12 rootfstype=erofs ro slot_suffix=_a blkdevparts=mmcblk0:2M(2nd),64K(PARAM),4M(pic),128K(ENV),4M(misc),4M(uboot),4M(trust_a),4M(trust_b),16M(boot_a),16M(boot_b),64M(recovery),2560M(rootfs_a),2560M(rootfs_b),256M(userdata),-(userdisk)',
              '===PARTITIONS===',
              'major minor  #blocks  name',
              ' 179        1       2048 mmcblk0p1',
              ' 179        2         64 mmcblk0p2',
              ' 179        3       4096 mmcblk0p3',
              ' 179        4        128 mmcblk0p4',
              ' 179        5       4096 mmcblk0p5',
              ' 179        6       4096 mmcblk0p6',
              ' 179        7       4096 mmcblk0p7',
              ' 179        8       4096 mmcblk0p8',
              ' 179        9      16384 mmcblk0p9',
              ' 179       10      16384 mmcblk0p10',
              ' 179       11      65536 mmcblk0p11',
              ' 179       12    2621440 mmcblk0p12',
              ' 179       13    2621440 mmcblk0p13',
              ' 179       14     262144 mmcblk0p14',
              ' 179       15   54525952 mmcblk0p15',
              '===BOOT0_SECTORS===',
              '4096',
              '===MODEL===',
              'Synthetic Cv1813 Y18 Board',
              '===VERSION===',
              'Version: 4.61.0',
              '===MEMTOTAL_KB===',
              '262144',
              '===USERDISK_AVAIL_KB===',
              '10485760',
              '===HARDENED_FLAGS===',
              'HARDENED=1',
              'OTA_DISABLED=1',
              '===AB_DISPLAY===',
              'slot.[0]->priority = 15.',
              'slot.[0]->successful_boot = 0.',
              'slot.[0]->tries_remaining = 3.',
              'slot.[1]->priority = 14.',
              'slot.[1]->successful_boot = 0.',
              'slot.[1]->tries_remaining = 3.',
              'last_boot : 0.',
              'calculate crc32: 4a4f6b86.',
              'local crc32: 4a4f6b86.',
            ].join('\n');
          }
          if (script.includes('backup-userdata.tar.gz') && script.includes('tar -czpf')) {
            return `${gzSha}  /userdisk/ydopen/stage/backup-userdata.tar.gz\n`;
          }
          return '';
        },
        pull: async (_serial: string, remotePath: string, localPath: string) => {
          if (remotePath.endsWith('active-sb.bin')) {
            fs.writeFileSync(localPath, erofsSb.subarray(0, 4096));
            return;
          }
          if (remotePath.endsWith('backup-userdata.tar.gz')) {
            fs.writeFileSync(localPath, gzPayload);
            return;
          }
          throw new Error(`unexpected pull: ${remotePath}`);
        },
      } as unknown as AdbClient;

      const res = await runSelectableBackup({
        adb: fakeAdb,
        serial: 'SYNTHETIC0000001',
        parentDir,
        scope: {
          bootAndParam: false,
          activeSystem: false,
          inactiveSystem: false,
          userdata: true,
          label: '日常词书笔记快照',
        },
      });

      expect(res.valid).toBe(true);
      expect(res.isGoldenStock).toBe(false);
      expect(res.protected).toBe(false);
      expect(res.checkedFiles).toBe(1);
      expect(res.manifest?.kind).toBe('custom');
      expect(res.manifest?.label).toBe('日常词书笔记快照');
      expect(res.manifest?.entries[0]?.role).toBe('userdata-archive');

      const summaries = listBackupSummaries(parentDir);
      expect(summaries).toHaveLength(1);
      expect(summaries[0]?.hasUserdataArchive).toBe(true);
      expect(summaries[0]?.isGoldenStock).toBe(false);

      // Custom non-golden backup CAN be deleted cleanly.
      await deleteBackupDirectory(res.backupDir);
      expect(fs.existsSync(res.backupDir)).toBe(false);
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  });
});
