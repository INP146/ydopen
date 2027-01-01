import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BackupEntryManifest, BackupManifest } from '../shared/ipc.js';
import {
  EROFS_SUPER_MAGIC_V1,
  EROFS_SUPER_OFFSET,
  PRE_AB_BACKUP_PARTITIONS,
} from '../shared/partitions.js';
import { verifyBackupDirectory } from './backupService.js';
import {
  inspectLocalOtaPackages,
  orderOtaPackagePaths,
  synthesizeOtaGoldenStockBackup,
} from './otaUpgradeService.js';
import {
  CVITEK_FIP_MAGIC,
  encodeYdimgPackedVersion,
  FDT_MAGIC,
  YDIMG_ENTRY_OFFSET,
  YDIMG_ENTRY_STRIDE,
  YDIMG_HDR_MAGIC,
  YDIMG_HDR_SIZE,
  YDIMG_HEAD_MAGIC,
  YDIMG_HEAD_SIZE,
} from './ydimgParser.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-ota-synth-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildSyntheticErofs(blocks: number, fillByte: number): Buffer {
  const blockSize = 4096;
  const buf = Buffer.alloc(blocks * blockSize, fillByte);
  buf.fill(0, EROFS_SUPER_OFFSET, EROFS_SUPER_OFFSET + 128);
  buf.writeUInt32LE(EROFS_SUPER_MAGIC_V1, EROFS_SUPER_OFFSET);
  buf.writeUInt8(12, EROFS_SUPER_OFFSET + 12); // blkszbits = 12 -> 4096
  buf.writeUInt32LE(blocks, EROFS_SUPER_OFFSET + 36);
  return buf;
}

function buildSyntheticFit(strings: string[]): Buffer {
  const strBuf = Buffer.from(`${strings.join('\0')}\0`, 'ascii');
  const totalSize = 64 + strBuf.length;
  const buf = Buffer.alloc(totalSize);
  buf.writeUInt32BE(FDT_MAGIC, 0);
  buf.writeUInt32BE(totalSize, 4);
  buf.writeUInt32BE(40, 8);
  buf.writeUInt32BE(64, 12);
  buf.writeUInt32BE(strBuf.length, 32);
  strBuf.copy(buf, 64);
  return buf;
}

function buildSyntheticFip(): Buffer {
  const buf = Buffer.alloc(0x100, 0);
  buf.write(CVITEK_FIP_MAGIC, 0, 'ascii');
  return buf;
}

function buildSyntheticYdimg(params: {
  baseVersion: string | null;
  targetVersion: string;
  entries: Array<{ partName: string; fileName: string; payload: Buffer }>;
}): Buffer {
  const hdrOffset = YDIMG_HEAD_SIZE;
  const dataStart = hdrOffset + YDIMG_HDR_SIZE;
  const chunks: Buffer[] = [];
  let cursor = dataStart;

  const hdr = Buffer.alloc(YDIMG_HDR_SIZE, 0);
  hdr.write(YDIMG_HDR_MAGIC, 0, 'ascii');
  hdr.writeUInt32LE(dataStart, 0x10);
  hdr.writeUInt32LE(params.entries.length, 0x18);

  params.entries.forEach((entry, idx) => {
    const base = YDIMG_ENTRY_OFFSET + idx * YDIMG_ENTRY_STRIDE;
    hdr.write(entry.partName, base, 'ascii');
    hdr.write(entry.fileName, base + 32, 'ascii');
    hdr.writeBigUInt64LE(BigInt(cursor), base + 0x60);
    hdr.writeBigUInt64LE(BigInt(0xffffffff), base + 0x68);
    hdr.writeBigUInt64LE(BigInt(entry.payload.length), base + 0x70);
    hdr.writeBigUInt64LE(BigInt(0), base + 0x78);
    hdr.writeUInt32LE(entry.payload.length, base + 0x80);
    chunks.push(entry.payload);
    cursor += entry.payload.length;
  });

  const head = Buffer.alloc(YDIMG_HEAD_SIZE, 0);
  head.write(YDIMG_HEAD_MAGIC, 4, 'ascii');
  head.writeBigUInt64LE(BigInt(cursor), 0x08);
  encodeYdimgPackedVersion(params.targetVersion).copy(head, 0x10);
  if (params.baseVersion) {
    encodeYdimgPackedVersion(params.baseVersion).copy(head, 0x14);
  }
  head.writeBigUInt64LE(BigInt(hdrOffset), 0x18);
  return Buffer.concat([head, hdr, ...chunks]);
}

function createSyntheticGoldenStockBackup(backupsDir: string, osVersion: string): string {
  const dir = path.join(backupsDir, `stock-${osVersion}-slot_b-synthetic`);
  fs.mkdirSync(dir, { recursive: true });
  const entries: BackupEntryManifest[] = [];

  PRE_AB_BACKUP_PARTITIONS.forEach((name, idx) => {
    const fileName = `${String(idx + 1).padStart(2, '0')}-${name}.img`;
    const payload =
      name === 'boot_a' || name === 'boot_b'
        ? buildSyntheticFit(['description', 'kernel', 'fdt', 'algo'])
        : Buffer.alloc(256, idx + 1);
    fs.writeFileSync(path.join(dir, fileName), payload);
    entries.push({
      name,
      role: name === 'mmcblk0boot0' ? 'boot-hardware' : 'pre-ab',
      devicePath: name === 'mmcblk0boot0' ? '/dev/mmcblk0boot0' : `/dev/mmcblk0p${idx}`,
      fileName,
      sizeBytes: payload.length,
      partitionBytes: 16 * 1024 * 1024,
      sha256: sha256(payload),
    });
  });

  const erofsBuf = buildSyntheticErofs(4, 0x11);
  const sysFileName = '13-rootfs_b.erofs';
  fs.writeFileSync(path.join(dir, sysFileName), erofsBuf);
  entries.push({
    name: 'rootfs_b',
    role: 'active-system',
    devicePath: '/dev/mmcblk0p13',
    fileName: sysFileName,
    sizeBytes: erofsBuf.length,
    partitionBytes: 256 * 1024 * 1024,
    sha256: sha256(erofsBuf),
    erofsBlocks: 4,
  });

  const manifest: BackupManifest = {
    schemaVersion: 1,
    backupId: path.basename(dir),
    kind: 'golden-stock',
    protected: true,
    activeSlotHardened: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    hardwareModel: 'Cvitek Cv1813 for Youdao Y18 V0 version',
    osVersion,
    activeSlot: '_b',
    activeRootDev: '/dev/mmcblk0p13',
    entries,
  };
  fs.writeFileSync(path.join(dir, 'backup-manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

const VALID_XML = `<physical_partition>
  <partition label="misc" />
  <partition label="boot_a" />
  <partition label="boot_b" />
  <partition label="system_a" />
  <partition label="system_b" />
</physical_partition>`;

describe('otaUpgradeService', () => {
  it('auto-orders out-of-order multi-hop OTA packages into a contiguous chain', () => {
    const dir = makeTempDir();
    const p1 = path.join(dir, 'p1.img');
    const p2 = path.join(dir, 'p2.img');
    const erofs = buildSyntheticErofs(4, 0x22);

    fs.writeFileSync(
      p1,
      buildSyntheticYdimg({
        baseVersion: '4.61.0',
        targetVersion: '4.61.1',
        entries: [{ partName: 'system', fileName: 'rootfs.img', payload: erofs }],
      }),
    );
    fs.writeFileSync(
      p2,
      buildSyntheticYdimg({
        baseVersion: '4.61.1',
        targetVersion: '4.61.2',
        entries: [{ partName: 'system', fileName: 'rootfs.img', payload: erofs }],
      }),
    );

    expect(orderOtaPackagePaths([p2, p1], '4.61.0')).toEqual([p1, p2]);
    expect(orderOtaPackagePaths([p2, p1])).toEqual([p1, p2]);
  });

  it('synthesizes a verified golden-stock backup from a full EROFS OTA package without modifying the baseline', async () => {
    const root = makeTempDir();
    const backupsDir = path.join(root, 'backups');
    const baseDir = createSyntheticGoldenStockBackup(backupsDir, '4.61.0');

    const newErofs = buildSyntheticErofs(5, 0x33);
    const newBoot = buildSyntheticFit(['description', 'kernel', 'fdt', 'algo', 'timestamp']);
    const pkgPath = path.join(root, 'full-4.61.2.img');
    fs.writeFileSync(
      pkgPath,
      buildSyntheticYdimg({
        baseVersion: null,
        targetVersion: '4.61.2',
        entries: [
          { partName: 'bootloader', fileName: 'fip.bin', payload: buildSyntheticFip() },
          { partName: 'parameter', fileName: 'partition_emmc.xml', payload: Buffer.from(VALID_XML) },
          { partName: 'boot', fileName: 'boot.emmc', payload: newBoot },
          { partName: 'system', fileName: 'rootfs.img', payload: newErofs },
        ],
      }),
    );

    const inspected = await inspectLocalOtaPackages({
      packagePaths: [pkgPath],
      baseBackupDir: baseDir,
    });
    expect(inspected.ok).toBe(true);
    expect(inspected.targetVersion).toBe('4.61.2');

    const result = await synthesizeOtaGoldenStockBackup({
      baseBackupDir: baseDir,
      packagePaths: [pkgPath],
      backupsDir,
    });

    expect(result.manifest.osVersion).toBe('4.61.2');
    expect(result.manifest.otaSource?.baseOsVersion).toBe('4.61.0');
    expect(result.manifest.otaSource?.hasUpdatedBootImage).toBe(true);

    const verifyNew = await verifyBackupDirectory(result.backupDir);
    expect(verifyNew.valid).toBe(true);
    expect(verifyNew.isGoldenStock).toBe(true);

    // Original baseline remains intact and unmodified
    const verifyBase = await verifyBackupDirectory(baseDir);
    expect(verifyBase.valid).toBe(true);
    expect(verifyBase.manifest?.osVersion).toBe('4.61.0');
  });
});
