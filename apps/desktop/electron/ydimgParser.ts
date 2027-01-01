import crypto from 'node:crypto';
import fs from 'node:fs';
import { EROFS_SUPER_MAGIC_V1, EROFS_SUPER_OFFSET } from '../shared/partitions.js';

export const YDIMG_HEAD_SIZE = 136;
export const YDIMG_HDR_SIZE = 0xf84;
export const YDIMG_ENTRY_OFFSET = 0x9c;
export const YDIMG_ENTRY_STRIDE = 0x88;
export const YDIMG_MAX_ENTRIES = 24;

export const YDIMG_HEAD_MAGIC = 'YDIH';
export const YDIMG_HDR_MAGIC = 'YDII';
export const CVITEK_FIP_MAGIC = 'CVBL01';
export const FDT_MAGIC = 0xd00dfeed;

export interface YdimgEntry {
  index: number;
  partName: string;
  fileName: string;
  offset: number;
  flashOffset: number;
  sizeBytes: number;
  partSizeBytes: number;
  alignedSizeBytes: number;
  crc32: number;
}

export interface HdiffHeaderInfo {
  magic: string;
  oldDataSize: number;
  newDataSize: number;
}

export interface FipSecurityCheck {
  present: boolean;
  validMagic: boolean;
  secureBootDisabled: boolean;
  sizeBytes: number;
}

export interface FitBootSecurityCheck {
  present: boolean;
  validFdtMagic: boolean;
  hasSignatureNode: boolean;
  hasVerityKeyword: boolean;
  stringTable: string[];
  sizeBytes: number;
}

export interface PartitionXmlCheck {
  present: boolean;
  hasAbSystemSlots: boolean;
  hasAbBootSlots: boolean;
  hasMiscPartition: boolean;
}

export interface YdimgInspection {
  filePath: string;
  fileSizeBytes: number;
  totalSizeInHeader: number;
  targetVersion: string;
  baseVersion: string | null;
  isDiffPackage: boolean;
  entries: YdimgEntry[];
  systemEntry: YdimgEntry | null;
  systemPayloadKind: 'hdiff' | 'erofs' | 'unknown' | 'missing';
  hdiffHeader: HdiffHeaderInfo | null;
  bootEntry: YdimgEntry | null;
  fipCheck: FipSecurityCheck;
  bootCheck: FitBootSecurityCheck;
  partitionXmlCheck: PartitionXmlCheck;
}

export interface OtaAuditCheckItem {
  id: string;
  label: string;
  passed: boolean;
  severity: 'error' | 'warning' | 'info';
  detail: string;
}

export interface OtaChainAuditReport {
  ok: boolean;
  baseVersion: string | null;
  targetVersion: string | null;
  packages: YdimgInspection[];
  checks: OtaAuditCheckItem[];
}

function readExactAt(fd: number, offset: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  let totalRead = 0;
  while (totalRead < length) {
    const n = fs.readSync(fd, buf, totalRead, length - totalRead, offset + totalRead);
    if (n <= 0) {
      throw new Error(`读取文件意外到达末尾（offset=${offset}, expected=${length}, read=${totalRead}）`);
    }
    totalRead += n;
  }
  return buf;
}

function readNullTerminatedAscii(buf: Buffer, start: number, maxLen: number): string {
  const slice = buf.subarray(start, start + maxLen);
  const nul = slice.indexOf(0);
  const end = nul >= 0 ? nul : slice.length;
  return slice.subarray(0, end).toString('ascii');
}

/**
 * Decodes the 4-byte packed version field stored in `YDIH` headers.
 * Layout (little-endian): `[flags/channel, patch, minor, major]`, e.g. `41 01 3d 04` -> `4.61.1`.
 */
export function decodeYdimgPackedVersion(raw: Buffer): string | null {
  if (raw.length < 4) return null;
  const patch = raw[1]!;
  const minor = raw[2]!;
  const major = raw[3]!;
  if (major === 0 && minor === 0 && patch === 0) {
    return null;
  }
  return `${major}.${minor}.${patch}`;
}

/**
 * Encodes a `major.minor.patch` version into the 4-byte `YDIH` packed layout (for synthetic fixtures/tests).
 */
export function encodeYdimgPackedVersion(version: string, channelByte = 0x41): Buffer {
  const parts = version.trim().split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`无效的三段版本号：${version}`);
  }
  return Buffer.from([channelByte & 0xff, parts[2]!, parts[1]!, parts[0]!]);
}

function readPackUInt(buf: Buffer, startPos: number): { value: number; nextPos: number } {
  let value = 0;
  let pos = startPos;
  for (let i = 0; i < 10; i += 1) {
    if (pos >= buf.length) {
      throw new Error('HDIFF19 头部变长整数截断');
    }
    const byte = buf[pos]!;
    pos += 1;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      return { value, nextPos: pos };
    }
  }
  throw new Error('HDIFF19 头部变长整数溢出');
}

/**
 * Parses an `HDIFF19` DirHDiff header buffer to extract `oldDataSize` and `newDataSize`.
 */
export function parseHdiff19Header(buf: Buffer): HdiffHeaderInfo | null {
  if (!buf.subarray(0, 7).equals(Buffer.from('HDIFF19', 'ascii'))) {
    return null;
  }
  const nul = buf.indexOf(0);
  if (nul < 7 || nul > 64) {
    return null;
  }
  const magic = buf.subarray(0, nul).toString('ascii');
  let pos = nul + 1;
  // DirHDiff head packUInt fields:
  // [0] isOldPathInputEmpty, [1] isNewPathInputEmpty, [2] oldPathCount, [3] oldPathSumSize,
  // [4] newPathCount, [5] newPathSumSize, [6] oldRefFileCount, [7] oldRefSize,
  // [8] newRefFileCount, [9] newRefSize
  const vals: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    const r = readPackUInt(buf, pos);
    vals.push(r.value);
    pos = r.nextPos;
  }
  return {
    magic,
    oldDataSize: vals[7]!,
    newDataSize: vals[9]!,
  };
}

/**
 * Inspects a U-Boot FIT (Flattened Image Tree) FDT header and string table for signature nodes.
 */
export function inspectFitBootBuffer(buf: Buffer): FitBootSecurityCheck {
  if (buf.length < 40) {
    return {
      present: true,
      validFdtMagic: false,
      hasSignatureNode: false,
      hasVerityKeyword: false,
      stringTable: [],
      sizeBytes: buf.length,
    };
  }
  const magic = buf.readUInt32BE(0);
  if (magic !== FDT_MAGIC) {
    return {
      present: true,
      validFdtMagic: false,
      hasSignatureNode: false,
      hasVerityKeyword: false,
      stringTable: [],
      sizeBytes: buf.length,
    };
  }
  const offStrings = buf.readUInt32BE(12);
  const szStrings = buf.readUInt32BE(32);
  if (offStrings + szStrings > buf.length || szStrings > 64 * 1024) {
    return {
      present: true,
      validFdtMagic: false,
      hasSignatureNode: false,
      hasVerityKeyword: false,
      stringTable: [],
      sizeBytes: buf.length,
    };
  }
  const stringTable = buf
    .subarray(offStrings, offStrings + szStrings)
    .toString('ascii')
    .split('\0')
    .filter((s) => s.length > 0);

  const lowerStrings = stringTable.map((s) => s.toLowerCase());
  const hasSignatureNode = lowerStrings.some(
    (s) => s === 'signature' || s.startsWith('signature-') || s === 'key-name-hint',
  );
  const hasVerityKeyword = lowerStrings.some((s) => s.includes('verity'));

  return {
    present: true,
    validFdtMagic: true,
    hasSignatureNode,
    hasVerityKeyword,
    stringTable,
    sizeBytes: buf.length,
  };
}

/**
 * Inspects a Cvitek `CVBL01` FIP header to verify the Secure Boot config/public-key region (`0x10..0x90`) is all-zero.
 */
export function inspectFipHeaderBuffer(buf: Buffer, totalSizeBytes: number): FipSecurityCheck {
  if (buf.length < 0x90) {
    return {
      present: true,
      validMagic: false,
      secureBootDisabled: false,
      sizeBytes: totalSizeBytes,
    };
  }
  const validMagic = buf.subarray(0, CVITEK_FIP_MAGIC.length).toString('ascii') === CVITEK_FIP_MAGIC;
  let allZero = true;
  for (let i = 0x10; i < 0x90; i += 1) {
    if (buf[i] !== 0) {
      allZero = false;
      break;
    }
  }
  return {
    present: true,
    validMagic,
    secureBootDisabled: validMagic && allZero,
    sizeBytes: totalSizeBytes,
  };
}

/**
 * Inspects `partition_emmc.xml` text to confirm expected A/B partition labels are preserved.
 */
export function inspectPartitionXmlText(xml: string): PartitionXmlCheck {
  const norm = xml.toLowerCase();
  const hasAbSystemSlots =
    (norm.includes('system_a') && norm.includes('system_b')) ||
    (norm.includes('rootfs_a') && norm.includes('rootfs_b'));
  const hasAbBootSlots = norm.includes('boot_a') && norm.includes('boot_b');
  const hasMiscPartition = norm.includes('misc');
  return {
    present: true,
    hasAbSystemSlots,
    hasAbBootSlots,
    hasMiscPartition,
  };
}

/**
 * Inspects a `ydimg` OTA package file using bounded file-descriptor reads (does not load the whole file).
 */
export function inspectYdimgPackage(filePath: string): YdimgInspection {
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到固件包文件：${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < YDIMG_HEAD_SIZE + YDIMG_HDR_SIZE) {
    throw new Error(`文件体积过小，不是有效的 ydimg 固件包：${filePath}`);
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const head = readExactAt(fd, 0, YDIMG_HEAD_SIZE);
    const headMagic = head.subarray(4, 8).toString('ascii');
    if (headMagic !== YDIMG_HEAD_MAGIC) {
      throw new Error(`不支持的固件包头魔数：期望 ${YDIMG_HEAD_MAGIC}，实际 ${JSON.stringify(headMagic)}`);
    }

    const totalSizeInHeader = Number(head.readBigUInt64LE(0x08));
    const targetVersion = decodeYdimgPackedVersion(head.subarray(0x10, 0x14));
    if (!targetVersion) {
      throw new Error('固件包头中缺少有效的目标版本号');
    }
    const baseVersion = decodeYdimgPackedVersion(head.subarray(0x14, 0x18));
    const hdrOffset = Number(head.readBigUInt64LE(0x18));
    if (hdrOffset < YDIMG_HEAD_SIZE || hdrOffset + YDIMG_HDR_SIZE > stat.size) {
      throw new Error(`固件包目录表偏移越界：${hdrOffset}`);
    }

    const hdr = readExactAt(fd, hdrOffset, YDIMG_HDR_SIZE);
    const hdrMagic = hdr.subarray(0, 4).toString('ascii');
    if (hdrMagic !== YDIMG_HDR_MAGIC) {
      throw new Error(`固件包目录表魔数无效：期望 ${YDIMG_HDR_MAGIC}，实际 ${JSON.stringify(hdrMagic)}`);
    }

    const declaredCount = hdr.readUInt32LE(0x18);
    const maxCount = Math.min(
      declaredCount > 0 ? declaredCount : YDIMG_MAX_ENTRIES,
      Math.floor((YDIMG_HDR_SIZE - YDIMG_ENTRY_OFFSET) / YDIMG_ENTRY_STRIDE),
    );

    const entries: YdimgEntry[] = [];
    for (let i = 0; i < maxCount; i += 1) {
      const base = YDIMG_ENTRY_OFFSET + i * YDIMG_ENTRY_STRIDE;
      const entryBuf = hdr.subarray(base, base + YDIMG_ENTRY_STRIDE);
      const partName = readNullTerminatedAscii(entryBuf, 0, 32);
      if (!partName) break;
      const fileName = readNullTerminatedAscii(entryBuf, 32, 64);
      const offset = Number(entryBuf.readBigUInt64LE(0x60));
      const flashOffset = Number(entryBuf.readBigUInt64LE(0x68));
      const sizeBytes = Number(entryBuf.readBigUInt64LE(0x70));
      const partSizeBytes = Number(entryBuf.readBigUInt64LE(0x78));
      const alignedSizeBytes = entryBuf.readUInt32LE(0x80);
      const crc32 = entryBuf.readUInt32LE(0x84);

      if (offset + sizeBytes > stat.size) {
        throw new Error(`固件包条目 ${partName} 数据区越界（offset=${offset}, size=${sizeBytes}）`);
      }

      entries.push({
        index: i,
        partName,
        fileName,
        offset,
        flashOffset,
        sizeBytes,
        partSizeBytes,
        alignedSizeBytes,
        crc32,
      });
    }

    const findEntry = (names: readonly string[]): YdimgEntry | null =>
      entries.find((e) => names.includes(e.partName.toLowerCase())) ?? null;

    const systemEntry = findEntry(['system', 'rootfs']);
    let systemPayloadKind: YdimgInspection['systemPayloadKind'] = 'missing';
    let hdiffHeader: HdiffHeaderInfo | null = null;
    if (systemEntry) {
      const probeLen = Math.min(systemEntry.sizeBytes, 2048);
      const probe = readExactAt(fd, systemEntry.offset, probeLen);
      const parsedHdiff = parseHdiff19Header(probe);
      if (parsedHdiff) {
        systemPayloadKind = 'hdiff';
        hdiffHeader = parsedHdiff;
      } else if (
        probe.length >= EROFS_SUPER_OFFSET + 4 &&
        probe.readUInt32LE(EROFS_SUPER_OFFSET) === EROFS_SUPER_MAGIC_V1
      ) {
        systemPayloadKind = 'erofs';
      } else {
        systemPayloadKind = 'unknown';
      }
    }

    const fipEntry = findEntry(['bootloader', 'fip']);
    const fipCheck: FipSecurityCheck = fipEntry
      ? inspectFipHeaderBuffer(
          readExactAt(fd, fipEntry.offset, Math.min(fipEntry.sizeBytes, 0x100)),
          fipEntry.sizeBytes,
        )
      : { present: false, validMagic: false, secureBootDisabled: true, sizeBytes: 0 };

    const bootEntry = findEntry(['boot']);
    let bootCheck: FitBootSecurityCheck = {
      present: false,
      validFdtMagic: false,
      hasSignatureNode: false,
      hasVerityKeyword: false,
      stringTable: [],
      sizeBytes: 0,
    };
    if (bootEntry) {
      // Only need FIT header + FDT string table (read header first to locate string table).
      const fitHead = readExactAt(fd, bootEntry.offset, Math.min(bootEntry.sizeBytes, 64));
      if (fitHead.length >= 40 && fitHead.readUInt32BE(0) === FDT_MAGIC) {
        const offStrings = fitHead.readUInt32BE(12);
        const szStrings = fitHead.readUInt32BE(32);
        if (offStrings + szStrings <= bootEntry.sizeBytes && szStrings <= 64 * 1024) {
          const strBuf = readExactAt(fd, bootEntry.offset + offStrings, szStrings);
          const syntheticFit = Buffer.alloc(40 + szStrings);
          fitHead.copy(syntheticFit, 0, 0, 40);
          syntheticFit.writeUInt32BE(40, 12);
          strBuf.copy(syntheticFit, 40);
          bootCheck = {
            ...inspectFitBootBuffer(syntheticFit),
            sizeBytes: bootEntry.sizeBytes,
          };
        } else {
          bootCheck = {
            present: true,
            validFdtMagic: false,
            hasSignatureNode: false,
            hasVerityKeyword: false,
            stringTable: [],
            sizeBytes: bootEntry.sizeBytes,
          };
        }
      } else {
        bootCheck = {
          present: true,
          validFdtMagic: false,
          hasSignatureNode: false,
          hasVerityKeyword: false,
          stringTable: [],
          sizeBytes: bootEntry.sizeBytes,
        };
      }
    }

    const paramEntry = findEntry(['parameter']);
    const partitionXmlCheck: PartitionXmlCheck =
      paramEntry && paramEntry.sizeBytes <= 256 * 1024
        ? inspectPartitionXmlText(
            readExactAt(fd, paramEntry.offset, paramEntry.sizeBytes).toString('utf8'),
          )
        : {
            present: false,
            hasAbSystemSlots: true,
            hasAbBootSlots: true,
            hasMiscPartition: true,
          };

    return {
      filePath,
      fileSizeBytes: stat.size,
      totalSizeInHeader,
      targetVersion,
      baseVersion,
      isDiffPackage: systemPayloadKind === 'hdiff' || baseVersion !== null,
      entries,
      systemEntry,
      systemPayloadKind,
      hdiffHeader,
      bootEntry,
      fipCheck,
      bootCheck,
      partitionXmlCheck,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Streams a single entry payload out of a `ydimg` file to `destPath` and returns its SHA-256.
 */
export async function extractYdimgEntryToFile(
  pkgPath: string,
  entry: YdimgEntry,
  destPath: string,
): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = crypto.createHash('sha256');
  let written = 0;

  await new Promise<void>((resolve, reject) => {
    const readStream = fs.createReadStream(pkgPath, {
      start: entry.offset,
      end: entry.offset + entry.sizeBytes - 1,
    });
    const writeStream = fs.createWriteStream(destPath);

    readStream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      hash.update(buf);
      written += buf.length;
    });
    readStream.on('error', reject);
    writeStream.on('error', reject);
    writeStream.on('finish', () => resolve());
    readStream.pipe(writeStream);
  });

  if (written !== entry.sizeBytes) {
    throw new Error(`提取条目 ${entry.partName} 字节数不完整（期望 ${entry.sizeBytes}，实际 ${written}）`);
  }
  return { sha256: hash.digest('hex'), sizeBytes: written };
}

/**
 * Audits one or more `ydimg` packages as an ordered upgrade chain against an optional local golden-stock baseline.
 */
export function auditOtaPackageChain(
  filePaths: string[],
  baseline?: { osVersion: string; erofsSizeBytes: number },
): OtaChainAuditReport {
  if (filePaths.length === 0) {
    throw new Error('请至少提供一个官方固件更新包（.img）');
  }

  const packages = filePaths.map((p) => inspectYdimgPackage(p));
  const checks: OtaAuditCheckItem[] = [];

  let expectedVersion = baseline?.osVersion ?? packages[0]!.baseVersion;
  let expectedErofsSize = baseline?.erofsSizeBytes ?? packages[0]!.hdiffHeader?.oldDataSize ?? null;

  for (let i = 0; i < packages.length; i += 1) {
    const pkg = packages[i]!;
    const tag = packages.length > 1 ? `[#${i + 1} ${pkg.targetVersion}] ` : '';

    // 1. Package total size integrity
    const sizeMatch = pkg.fileSizeBytes === pkg.totalSizeInHeader;
    checks.push({
      id: `pkg-${i}-size`,
      label: `${tag}固件包长度校验`,
      passed: sizeMatch,
      severity: 'error',
      detail: sizeMatch
        ? `文件长度与包头声明一致（${pkg.fileSizeBytes} 字节）`
        : `文件可能不完整：实际 ${pkg.fileSizeBytes} 字节，包头声明 ${pkg.totalSizeInHeader} 字节`,
    });

    // 2. System entry presence & supported format
    const sysSupported = pkg.systemPayloadKind === 'hdiff' || pkg.systemPayloadKind === 'erofs';
    checks.push({
      id: `pkg-${i}-system`,
      label: `${tag}系统分区载荷格式`,
      passed: sysSupported,
      severity: 'error',
      detail:
        pkg.systemPayloadKind === 'hdiff'
          ? `HDiffPatch 增量补丁（${pkg.hdiffHeader!.magic}，${pkg.systemEntry!.sizeBytes} 字节）`
          : pkg.systemPayloadKind === 'erofs'
            ? `全量 EROFS 系统镜像（${pkg.systemEntry!.sizeBytes} 字节）`
            : `不支持或缺少 system 分区载荷（${pkg.systemPayloadKind}）`,
    });

    // 3. Version chain continuity
    if (pkg.isDiffPackage && expectedVersion !== null) {
      const verMatch = pkg.baseVersion === expectedVersion;
      checks.push({
        id: `pkg-${i}-version-chain`,
        label: `${tag}版本链路连续性`,
        passed: verMatch,
        severity: 'error',
        detail: verMatch
          ? `${pkg.baseVersion} → ${pkg.targetVersion}`
          : `版本断链：当前基线为 ${expectedVersion}，但该补丁要求基线 ${pkg.baseVersion ?? '未知'}`,
      });
    }

    // 4. HDIFF oldDataSize exact match
    if (pkg.systemPayloadKind === 'hdiff' && pkg.hdiffHeader) {
      if (expectedErofsSize !== null) {
        const oldSizeMatch = pkg.hdiffHeader.oldDataSize === expectedErofsSize;
        checks.push({
          id: `pkg-${i}-old-size`,
          label: `${tag}差分基准长度匹配`,
          passed: oldSizeMatch,
          severity: 'error',
          detail: oldSizeMatch
            ? `基线 EROFS 长度精确一致（${expectedErofsSize} → ${pkg.hdiffHeader.newDataSize} 字节）`
            : `基准长度不匹配：当前母盘为 ${expectedErofsSize} 字节，补丁期望 ${pkg.hdiffHeader.oldDataSize} 字节`,
        });
      }
      expectedErofsSize = pkg.hdiffHeader.newDataSize;
    } else if (pkg.systemPayloadKind === 'erofs' && pkg.systemEntry) {
      expectedErofsSize = pkg.systemEntry.sizeBytes;
    }

    // 5. FIP Secure Boot check
    if (pkg.fipCheck.present) {
      checks.push({
        id: `pkg-${i}-fip-secboot`,
        label: `${tag}引导区 Secure Boot 安全位`,
        passed: pkg.fipCheck.secureBootDisabled,
        severity: 'error',
        detail: pkg.fipCheck.secureBootDisabled
          ? 'CVBL01 安全配置与公钥区全为 0（未开启 Secure Boot，且刷机不触碰引导区）'
          : '检测到 FIP 头非预期或安全启动位非零，已拦截',
      });
    }

    // 6. FIT boot signature / dm-verity check
    if (pkg.bootCheck.present) {
      const bootSafe =
        pkg.bootCheck.validFdtMagic &&
        !pkg.bootCheck.hasSignatureNode &&
        !pkg.bootCheck.hasVerityKeyword;
      checks.push({
        id: `pkg-${i}-boot-fit`,
        label: `${tag}内核 FIT 签名与 dm-verity 核验`,
        passed: bootSafe,
        severity: 'error',
        detail: bootSafe
          ? `FIT 结构有效，无 signature 签名节点与 dm-verity 标识（${pkg.bootCheck.sizeBytes} 字节）`
          : !pkg.bootCheck.validFdtMagic
            ? 'boot 载荷不是有效的 FIT (FDT) 格式，已拦截'
            : `检测到内核 FIT 包含签名或校验节点（signature=${pkg.bootCheck.hasSignatureNode}, verity=${pkg.bootCheck.hasVerityKeyword}），已拦截`,
      });
    }

    // 7. Partition table XML check
    if (pkg.partitionXmlCheck.present) {
      const xmlOk =
        pkg.partitionXmlCheck.hasAbSystemSlots &&
        pkg.partitionXmlCheck.hasAbBootSlots &&
        pkg.partitionXmlCheck.hasMiscPartition;
      checks.push({
        id: `pkg-${i}-partition-xml`,
        label: `${tag}分区表 A/B 布局核验`,
        passed: xmlOk,
        severity: 'error',
        detail: xmlOk
          ? 'partition_emmc.xml 保留标准 A/B 双槽与 misc 布局'
          : 'partition_emmc.xml 分区布局与预期不符，已拦截',
      });
    }

    expectedVersion = pkg.targetVersion;
  }

  const ok = checks.every((c) => c.severity !== 'error' || c.passed);

  return {
    ok,
    baseVersion: baseline?.osVersion ?? packages[0]!.baseVersion,
    targetVersion: packages[packages.length - 1]!.targetVersion,
    packages,
    checks,
  };
}
