import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  auditOtaPackageChain,
  CVITEK_FIP_MAGIC,
  decodeYdimgPackedVersion,
  encodeYdimgPackedVersion,
  extractYdimgEntryToFile,
  FDT_MAGIC,
  inspectFipHeaderBuffer,
  inspectFitBootBuffer,
  inspectYdimgPackage,
  parseHdiff19Header,
  YDIMG_ENTRY_OFFSET,
  YDIMG_ENTRY_STRIDE,
  YDIMG_HDR_MAGIC,
  YDIMG_HDR_SIZE,
  YDIMG_HEAD_MAGIC,
  YDIMG_HEAD_SIZE,
} from './ydimgParser.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-ydimg-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function encodePackUInt(value: number): Buffer {
  const bytes: number[] = [value & 0x7f];
  let v = Math.floor(value / 128);
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  return Buffer.from(bytes);
}

function buildSyntheticHdiff19(oldSize: number, newSize: number): Buffer {
  const magic = Buffer.from('HDIFF19&&crc32\0', 'ascii');
  const fields = [0, 0, 1, 1, 1, 1, 1, oldSize, 1, newSize];
  return Buffer.concat([magic, ...fields.map(encodePackUInt), Buffer.from('SYNTHETIC_PATCH_BODY')]);
}

function buildSyntheticFit(strings: string[]): Buffer {
  const strBuf = Buffer.from(`${strings.join('\0')}\0`, 'ascii');
  const totalSize = 64 + strBuf.length;
  const buf = Buffer.alloc(totalSize);
  buf.writeUInt32BE(FDT_MAGIC, 0);
  buf.writeUInt32BE(totalSize, 4);
  buf.writeUInt32BE(40, 8); // off_dt_struct
  buf.writeUInt32BE(64, 12); // off_dt_strings
  buf.writeUInt32BE(strBuf.length, 32); // size_dt_strings
  strBuf.copy(buf, 64);
  return buf;
}

function buildSyntheticFip(secureBootByte = 0): Buffer {
  const buf = Buffer.alloc(0x100, 0);
  buf.write(CVITEK_FIP_MAGIC, 0, 'ascii');
  if (secureBootByte !== 0) {
    buf[0x24] = secureBootByte;
  }
  return buf;
}

function buildSyntheticYdimg(params: {
  baseVersion: string;
  targetVersion: string;
  entries: Array<{ partName: string; fileName: string; payload: Buffer }>;
  corruptTotalSize?: boolean;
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

  const totalSize = params.corruptTotalSize ? cursor + 4096 : cursor;
  const head = Buffer.alloc(YDIMG_HEAD_SIZE, 0);
  head.write(YDIMG_HEAD_MAGIC, 4, 'ascii');
  head.writeBigUInt64LE(BigInt(totalSize), 0x08);
  encodeYdimgPackedVersion(params.targetVersion).copy(head, 0x10);
  encodeYdimgPackedVersion(params.baseVersion).copy(head, 0x14);
  head.writeBigUInt64LE(BigInt(hdrOffset), 0x18);

  return Buffer.concat([head, hdr, ...chunks]);
}

const VALID_PARTITION_XML = `<physical_partition>
  <partition label="misc" />
  <partition label="boot_a" />
  <partition label="boot_b" />
  <partition label="system_a" />
  <partition label="system_b" />
</physical_partition>`;

describe('ydimgParser', () => {
  it('encodes and decodes 4-byte packed versions', () => {
    const raw = encodeYdimgPackedVersion('4.61.2');
    expect(decodeYdimgPackedVersion(raw)).toBe('4.61.2');
  });

  it('parses HDIFF19 oldDataSize and newDataSize', () => {
    const hdiff = buildSyntheticHdiff19(1_300_000_000, 1_300_123_456);
    const parsed = parseHdiff19Header(hdiff);
    expect(parsed).toEqual({
      magic: 'HDIFF19&&crc32',
      oldDataSize: 1_300_000_000,
      newDataSize: 1_300_123_456,
    });
  });

  it('detects Secure Boot non-zero bytes in CVBL01 FIP header', () => {
    expect(inspectFipHeaderBuffer(buildSyntheticFip(0), 65536).secureBootDisabled).toBe(true);
    expect(inspectFipHeaderBuffer(buildSyntheticFip(0x01), 65536).secureBootDisabled).toBe(false);
  });

  it('detects signature or verity nodes in FIT FDT string table', () => {
    const clean = inspectFitBootBuffer(buildSyntheticFit(['description', 'kernel', 'fdt', 'algo']));
    expect(clean.validFdtMagic).toBe(true);
    expect(clean.hasSignatureNode).toBe(false);
    expect(clean.hasVerityKeyword).toBe(false);

    const signed = inspectFitBootBuffer(buildSyntheticFit(['kernel', 'signature-1', 'key-name-hint']));
    expect(signed.hasSignatureNode).toBe(true);
  });

  it('passes audit for a clean two-hop synthetic upgrade chain and extracts entry payloads', async () => {
    const dir = makeTempDir();
    const pkg1Path = path.join(dir, '4.61.0-to-4.61.1.img');
    const pkg2Path = path.join(dir, '4.61.1-to-4.61.2.img');

    const hdiff1 = buildSyntheticHdiff19(10_000_000, 10_004_096);
    const hdiff2 = buildSyntheticHdiff19(10_004_096, 10_008_192);
    const fitBuf = buildSyntheticFit(['description', 'kernel', 'fdt', 'algo', 'value']);

    fs.writeFileSync(
      pkg1Path,
      buildSyntheticYdimg({
        baseVersion: '4.61.0',
        targetVersion: '4.61.1',
        entries: [
          { partName: 'bootloader', fileName: 'fip.bin', payload: buildSyntheticFip(0) },
          { partName: 'parameter', fileName: 'partition_emmc.xml', payload: Buffer.from(VALID_PARTITION_XML) },
          { partName: 'boot', fileName: 'boot.emmc', payload: fitBuf },
          { partName: 'system', fileName: 'rootfs.img', payload: hdiff1 },
        ],
      }),
    );

    fs.writeFileSync(
      pkg2Path,
      buildSyntheticYdimg({
        baseVersion: '4.61.1',
        targetVersion: '4.61.2',
        entries: [
          { partName: 'bootloader', fileName: 'fip.bin', payload: buildSyntheticFip(0) },
          { partName: 'parameter', fileName: 'partition_emmc.xml', payload: Buffer.from(VALID_PARTITION_XML) },
          { partName: 'boot', fileName: 'boot.emmc', payload: fitBuf },
          { partName: 'system', fileName: 'rootfs.img', payload: hdiff2 },
        ],
      }),
    );

    const report = auditOtaPackageChain([pkg1Path, pkg2Path], {
      osVersion: '4.61.0',
      erofsSizeBytes: 10_000_000,
    });
    expect(report.ok).toBe(true);
    expect(report.baseVersion).toBe('4.61.0');
    expect(report.targetVersion).toBe('4.61.2');
    expect(report.checks.every((c) => c.passed)).toBe(true);

    const inspected = inspectYdimgPackage(pkg1Path);
    const extractedPath = path.join(dir, 'extracted.hdiff');
    const extracted = await extractYdimgEntryToFile(pkg1Path, inspected.systemEntry!, extractedPath);
    expect(extracted.sizeBytes).toBe(hdiff1.length);
    expect(fs.readFileSync(extractedPath).equals(hdiff1)).toBe(true);
  });

  it('blocks upgrade chain when FIP Secure Boot is enabled, FIT is signed, or baseline mismatches', () => {
    const dir = makeTempDir();
    const unsafePkgPath = path.join(dir, 'unsafe.img');

    fs.writeFileSync(
      unsafePkgPath,
      buildSyntheticYdimg({
        baseVersion: '4.61.5',
        targetVersion: '4.61.6',
        entries: [
          { partName: 'bootloader', fileName: 'fip.bin', payload: buildSyntheticFip(0xaa) },
          { partName: 'boot', fileName: 'boot.emmc', payload: buildSyntheticFit(['kernel', 'signature']) },
          { partName: 'system', fileName: 'rootfs.img', payload: buildSyntheticHdiff19(9_999_999, 10_000_000) },
        ],
      }),
    );

    const report = auditOtaPackageChain([unsafePkgPath], {
      osVersion: '4.61.0',
      erofsSizeBytes: 10_000_000,
    });
    expect(report.ok).toBe(false);
    const failedIds = report.checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failedIds).toContain('pkg-0-version-chain');
    expect(failedIds).toContain('pkg-0-old-size');
    expect(failedIds).toContain('pkg-0-fip-secboot');
    expect(failedIds).toContain('pkg-0-boot-fit');
  });
});
