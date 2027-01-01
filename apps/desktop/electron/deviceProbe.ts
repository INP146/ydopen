import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AbBootMiscSummary,
  DeviceConnectionMode,
  DeviceSystemOverview,
  PreRootDeviceProbe,
  UsbDeviceInfo,
} from '../shared/ipc.js';
import {
  EROFS_SUPER_MAGIC_V1,
  EROFS_SUPER_OFFSET,
  SLOT_PARTITION_NAME,
  oppositeSlot,
  type SlotSuffix,
} from '../shared/partitions.js';
import type { AdbClient } from './adbClient.js';
import {
  CV1813_X8_GEN1_RECIPE,
  isOsVersionInRange,
  parseYdopenRelease,
} from './modRecipe.js';
import type { PartitionMapEntry } from './partitionSafety.js';

export interface ParsedCmdlineLayout {
  slotSuffix: SlotSuffix;
  rootDev: string;
  partitions: Array<{
    index: number;
    name: string;
    devicePath: string;
    declaredBytes: number | null;
  }>;
}

export function parseKernelCmdlineLayout(cmdline: string): ParsedCmdlineLayout {
  const slotMatch = cmdline.match(/(?:^|\s)slot_suffix=(_[ab])(?:\s|$)/);
  if (!slotMatch || (slotMatch[1] !== '_a' && slotMatch[1] !== '_b')) {
    throw new Error('无法从 /proc/cmdline 解析 slot_suffix（期望 _a 或 _b）');
  }
  const slotSuffix: SlotSuffix = slotMatch[1];

  const rootMatch = cmdline.match(/(?:^|\s)root=(\/dev\/mmcblk0p\d+)(?:\s|$)/);
  if (!rootMatch || !rootMatch[1]) {
    throw new Error('无法从 /proc/cmdline 解析活动根分区 root=/dev/mmcblk0p*');
  }
  const rootDev = rootMatch[1];

  const partsMatch = cmdline.match(/(?:^|\s)blkdevparts=([^\s]+)/);
  if (!partsMatch || !partsMatch[1]) {
    throw new Error('无法从 /proc/cmdline 解析 blkdevparts 分区定义');
  }

  const mmcClause = partsMatch[1]
    .split(';')
    .find((clause) => clause.startsWith('mmcblk0:'));
  if (!mmcClause) {
    throw new Error('blkdevparts 中未找到 mmcblk0 分区列表');
  }

  const specs = mmcClause.slice('mmcblk0:'.length).split(',');
  const partitions = specs.map((spec, idx) => {
    const match = spec.match(/^(?:(\d+)([KMG])|-)[^()]*\(([^()]+)\)$/i);
    if (!match || !match[3]) {
      throw new Error(`无法解析分区项：${spec}`);
    }
    let declaredBytes: number | null = null;
    if (match[1] && match[2]) {
      const count = Number.parseInt(match[1], 10);
      const unit = match[2].toUpperCase();
      const factor = unit === 'K' ? 1024 : unit === 'M' ? 1024 * 1024 : 1024 * 1024 * 1024;
      declaredBytes = count * factor;
    }
    const index = idx + 1;
    return {
      index,
      name: match[3],
      devicePath: `/dev/mmcblk0p${index}`,
      declaredBytes,
    };
  });

  return { slotSuffix, rootDev, partitions };
}

export function parseProcPartitions(text: string): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('major')) {
      continue;
    }
    const fields = line.split(/\s+/);
    if (fields.length >= 4) {
      const blocks1k = Number.parseInt(fields[2] ?? '', 10);
      const devName = fields[3];
      if (Number.isFinite(blocks1k) && devName) {
        sizes.set(`/dev/${devName}`, blocks1k * 1024);
      }
    }
  }
  return sizes;
}

export interface ParsedErofsSuperblock {
  blockSize: number;
  blocks: number;
  imageBytes: number;
  featureCompat: number;
  featureIncompat: number;
}

/**
 * Parses an EROFS superblock buffer.
 * Accepts either a raw slice starting directly at byte 1024 (>= 64 bytes)
 * or a partition prefix starting at byte 0 (>= 1024 + 64 bytes).
 */
export function parseErofsSuperblock(buffer: Buffer, offset = 0): ParsedErofsSuperblock {
  if (buffer.length < offset + 64) {
    throw new Error(`EROFS superblock 缓冲区长度不足（收到 ${buffer.length} 字节）`);
  }
  const magic = buffer.readUInt32LE(offset + 0x00);
  if (magic !== EROFS_SUPER_MAGIC_V1) {
    throw new Error(`EROFS 魔数校验失败（期望 0xe0f5e1e2，实际 0x${magic.toString(16)}）`);
  }
  const featureCompat = buffer.readUInt32LE(offset + 0x08);
  const blkszbits = buffer.readUInt8(offset + 0x0c);
  if (blkszbits < 9 || blkszbits > 16) {
    throw new Error(`EROFS 块大小指数异常（blkszbits=${blkszbits}）`);
  }
  const blockSize = 1 << blkszbits;
  const blocks = buffer.readUInt32LE(offset + 0x24);
  if (blocks <= 0) {
    throw new Error('EROFS 总块数为 0');
  }
  const featureIncompat = buffer.readUInt32LE(offset + 0x28);
  return {
    blockSize,
    blocks,
    imageBytes: blocks * blockSize,
    featureCompat,
    featureIncompat,
  };
}

export function parseFirmwareVersionFile(text: string): {
  osVersion: string;
  buildTime: string | null;
} {
  let osVersion = 'unknown';
  let buildTime: string | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('Version:')) {
      osVersion = line.slice('Version:'.length).trim() || 'unknown';
    } else if (line.startsWith('Build_Time:')) {
      buildTime = line.slice('Build_Time:'.length).trim() || null;
    }
  }
  return { osVersion, buildTime };
}

export function parseUpdateEngineDisplay(text: string): AbBootMiscSummary {
  const summary: AbBootMiscSummary = {
    slotA: { priority: 0, successfulBoot: 0, triesRemaining: 0 },
    slotB: { priority: 0, successfulBoot: 0, triesRemaining: 0 },
    lastBoot: null,
    crcValid: false,
  };
  let calcCrc: string | null = null;
  let localCrc: string | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/\.$/, '');
    const matchSlot = line.match(/^slot\.\[(0|1)\]->(priority|successful_boot|tries_remaining)\s*=\s*(\d+)$/);
    if (matchSlot) {
      const target = matchSlot[1] === '0' ? summary.slotA : summary.slotB;
      const val = Number.parseInt(matchSlot[3] ?? '0', 10);
      if (matchSlot[2] === 'priority') target.priority = val;
      else if (matchSlot[2] === 'successful_boot') target.successfulBoot = val;
      else if (matchSlot[2] === 'tries_remaining') target.triesRemaining = val;
      continue;
    }
    const lastBootMatch = line.match(/^last_boot\s*:\s*(\d+)$/);
    if (lastBootMatch && lastBootMatch[1]) {
      summary.lastBoot = Number.parseInt(lastBootMatch[1], 10);
      continue;
    }
    const calcMatch = line.match(/^calculate crc32:\s*([0-9a-fA-F]+)$/);
    if (calcMatch && calcMatch[1]) {
      calcCrc = calcMatch[1].toLowerCase();
      continue;
    }
    const localMatch = line.match(/^local crc32:\s*([0-9a-fA-F]+)$/);
    if (localMatch && localMatch[1]) {
      localCrc = localMatch[1].toLowerCase();
    }
  }

  summary.crcValid = Boolean(calcCrc && localCrc && calcCrc === localCrc);
  return summary;
}

export function classifyDeviceConnectionMode(params: {
  adbReady: boolean;
  device: UsbDeviceInfo | null;
  agentReachable: boolean;
  rootAuthenticated: boolean;
  overview: DeviceSystemOverview | null;
  preRoot: PreRootDeviceProbe | null;
}): DeviceConnectionMode {
  if (!params.adbReady) {
    return 'no-adb';
  }
  if (!params.device) {
    return 'disconnected';
  }
  if (params.device.state !== 'device') {
    return 'adb-not-ready';
  }
  if (params.agentReachable) {
    return 'agent-online';
  }
  if (params.rootAuthenticated) {
    const isHardened = Boolean(
      params.overview?.activeSlotHardened ||
        params.overview?.release ||
        params.preRoot?.release,
    );
    return isHardened ? 'hardened-agent-offline' : 'stock-root-ready';
  }
  if (!params.preRoot || (!params.preRoot.recipeCompatible && !params.preRoot.release)) {
    return 'unsupported-firmware';
  }
  return params.preRoot.release ? 'hardened-needs-root' : 'stock-needs-root';
}

/**
 * Inspects device OS version, hardware model, and `/etc/ydopen-release`
 * strictly via unauthenticated `adb pull` (`sync:` protocol) with zero write side effects.
 */
export async function probeDevicePreRoot(
  adb: AdbClient,
  serial: string,
): Promise<PreRootDeviceProbe> {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-preroot-'));
  try {
    const versionLocal = path.join(scratch, 'Version');
    const modelLocal = path.join(scratch, 'model');
    const releaseLocal = path.join(scratch, 'ydopen-release');

    const versionText = await adb
      .pull(serial, '/Version', versionLocal, 10_000)
      .then(() => fs.promises.readFile(versionLocal, 'utf8'))
      .catch(() => '');
    const { osVersion, buildTime } = parseFirmwareVersionFile(versionText);

    const hardwareModel = await adb
      .pull(serial, '/proc/device-tree/model', modelLocal, 8_000)
      .then(async () => {
        const raw = await fs.promises.readFile(modelLocal, 'utf8');
        const cleaned = raw.replace(/\0/g, '').trim();
        return cleaned || null;
      })
      .catch(() => null);

    const release = await adb
      .pull(serial, '/etc/ydopen-release', releaseLocal, 8_000)
      .then(async () => {
        const raw = await fs.promises.readFile(releaseLocal, 'utf8');
        return raw.trim() ? parseYdopenRelease(raw) : null;
      })
      .catch(() => null);

    const osSupported = isOsVersionInRange(
      osVersion,
      CV1813_X8_GEN1_RECIPE.supportedStock.minOsVersionInclusive,
      CV1813_X8_GEN1_RECIPE.supportedStock.maxOsVersionExclusive,
    );
    const modelSupported = hardwareModel
      ? CV1813_X8_GEN1_RECIPE.supportedStock.matchesHardwareModel(hardwareModel)
      : true;
    const recipeCompatible = osSupported && modelSupported;

    const unsupportedReason =
      !recipeCompatible && release === null
        ? `当前固件（${hardwareModel ?? '未知硬件'} / OS ${osVersion}）尚未纳入默认适配范围`
        : undefined;

    return {
      hardwareModel,
      osVersion,
      buildTime,
      release,
      recipeCompatible,
      unsupportedReason,
    };
  } finally {
    await fs.promises.rm(scratch, { recursive: true, force: true });
  }
}

export interface LiveDeviceProbeResult {
  overview: DeviceSystemOverview;
  partitionTable: Map<string, PartitionMapEntry>;
}

export async function probeLiveDevice(
  adb: AdbClient,
  serial: string,
): Promise<LiveDeviceProbeResult> {
  const probeScript = [
    'set -e',
    'echo "===CPU_STAT_1==="',
    'head -n 1 /proc/stat 2>/dev/null || true',
    'echo "===CMDLINE==="',
    'cat /proc/cmdline',
    'echo "===PARTITIONS==="',
    'cat /proc/partitions',
    'echo "===BOOT0_SECTORS==="',
    'cat /sys/block/mmcblk0boot0/size',
    'echo "===MODEL==="',
    'tr -d "\\0" </proc/device-tree/model || echo "Unknown"',
    'echo ""',
    'echo "===VERSION==="',
    'cat /Version 2>/dev/null || true',
    'echo "===MEMTOTAL_KB==="',
    'awk \'/^MemTotal:/ {print $2}\' /proc/meminfo',
    'echo "===MEMAVAIL_KB==="',
    'awk \'/^MemAvailable:/ {print $2}\' /proc/meminfo',
    'echo "===USERDISK_TOTAL_KB==="',
    'df -k /userdisk | awk \'NR==2 {print $2}\'',
    'echo "===USERDISK_AVAIL_KB==="',
    'df -k /userdisk | awk \'NR==2 {print $4}\'',
    'echo "===LOADAVG==="',
    'cat /proc/loadavg 2>/dev/null || true',
    'echo "===CPU_CORES==="',
    'grep -c \'^cpu[0-9]\' /proc/stat 2>/dev/null || echo 1',
    'echo "===HARDENED_FLAGS==="',
    'if [ -f /etc/ydopen-release ] || [ -f /etc/init.d/S98ydopen-agent ]; then echo "HARDENED=1"; else echo "HARDENED=0"; fi',
    'if [ ! -e /usr/bin/runOtaMgr ] && [ -f /usr/bin/runOtaMgr.orig ]; then echo "OTA_DISABLED=1"; else echo "OTA_DISABLED=0"; fi',
    'echo "===YDOPEN_RELEASE==="',
    'cat /etc/ydopen-release 2>/dev/null || true',
    'echo "===AB_DISPLAY==="',
    '/usr/bin/update_engine --misc=display 2>&1 || true',
    'echo "===CPU_STAT_2==="',
    'head -n 1 /proc/stat 2>/dev/null || true',
  ].join('\n');

  const stdout = await adb.shell(serial, probeScript, 20_000);
  const sections = new Map<string, string>();
  let currentKey: string | null = null;
  const lines: string[] = [];
  for (const line of stdout.split('\n')) {
    const header = line.match(/^===([A-Z0-9_]+)===$/);
    if (header && header[1]) {
      if (currentKey) {
        sections.set(currentKey, lines.join('\n').trim());
      }
      currentKey = header[1];
      lines.length = 0;
    } else if (currentKey) {
      lines.push(line);
    }
  }
  if (currentKey) {
    sections.set(currentKey, lines.join('\n').trim());
  }

  const cmdlineLayout = parseKernelCmdlineLayout(sections.get('CMDLINE') ?? '');
  const procSizes = parseProcPartitions(sections.get('PARTITIONS') ?? '');
  const boot0Sectors = Number.parseInt(sections.get('BOOT0_SECTORS') ?? '0', 10);
  if (!Number.isFinite(boot0Sectors) || boot0Sectors <= 0) {
    throw new Error('无法读取 /sys/block/mmcblk0boot0/size');
  }

  const partitionTable = new Map<string, PartitionMapEntry>();
  partitionTable.set('mmcblk0boot0', {
    name: 'mmcblk0boot0',
    devicePath: '/dev/mmcblk0boot0',
    sizeBytes: boot0Sectors * 512,
  });

  for (const part of cmdlineLayout.partitions) {
    const actualSize = procSizes.get(part.devicePath);
    if (!actualSize) {
      throw new Error(`在 /proc/partitions 中找不到分区 ${part.devicePath}（${part.name}）`);
    }
    if (part.declaredBytes !== null && part.declaredBytes !== actualSize) {
      throw new Error(
        `分区 ${part.name}（${part.devicePath}）大小不匹配：cmdline=${part.declaredBytes}，实际=${actualSize}`,
      );
    }
    partitionTable.set(part.name, {
      name: part.name,
      devicePath: part.devicePath,
      sizeBytes: actualSize,
    });
  }

  const activeSlot = cmdlineLayout.slotSuffix;
  const inactiveSlot = oppositeSlot(activeSlot);
  const expectedActiveEntry = partitionTable.get(SLOT_PARTITION_NAME[activeSlot]);
  const expectedInactiveEntry = partitionTable.get(SLOT_PARTITION_NAME[inactiveSlot]);
  if (!expectedActiveEntry || !expectedInactiveEntry) {
    throw new Error('分区表中缺少 rootfs_a / rootfs_b 系统槽位');
  }
  if (expectedActiveEntry.devicePath !== cmdlineLayout.rootDev) {
    throw new Error(
      `活动槽位与根分区不一致：slot_suffix=${activeSlot} 对应 ${expectedActiveEntry.devicePath}，但 root=${cmdlineLayout.rootDev}`,
    );
  }

  // Pull first 4096-byte block via ADB file sync (block-aligned read; superblock is at offset 1024).
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-sb-'));
  let superblock: ParsedErofsSuperblock;
  try {
    const remoteSb = '/run/ydopen/active-sb.bin';
    const localSb = path.join(scratch, 'active-sb.bin');
    await adb.shell(
      serial,
      `mkdir -p /run/ydopen && dd if=${expectedActiveEntry.devicePath} of=${remoteSb} bs=4096 count=1 2>/dev/null`,
      10_000,
    );
    await adb.pull(serial, remoteSb, localSb, 10_000);
    await adb.shell(serial, `rm -f ${remoteSb}`, 5_000);
    const sbBuf = await fs.promises.readFile(localSb);
    superblock = parseErofsSuperblock(sbBuf, EROFS_SUPER_OFFSET);
  } finally {
    await fs.promises.rm(scratch, { recursive: true, force: true });
  }

  if (superblock.imageBytes > expectedActiveEntry.sizeBytes) {
    throw new Error(
      `EROFS 镜像长度（${superblock.imageBytes}）超出活动分区容量（${expectedActiveEntry.sizeBytes}）`,
    );
  }

  const { osVersion, buildTime } = parseFirmwareVersionFile(sections.get('VERSION') ?? '');
  const memKb = Number.parseInt(sections.get('MEMTOTAL_KB') ?? '0', 10);
  const memAvailKb = Number.parseInt(sections.get('MEMAVAIL_KB') ?? '', 10);
  const totalUserdiskKb = Number.parseInt(sections.get('USERDISK_TOTAL_KB') ?? '', 10);
  const freeUserdiskKb = Number.parseInt(sections.get('USERDISK_AVAIL_KB') ?? '0', 10);
  const cpuCoresRaw = Number.parseInt(sections.get('CPU_CORES') ?? '1', 10);
  const cpuCores = Number.isFinite(cpuCoresRaw) && cpuCoresRaw > 0 ? cpuCoresRaw : 1;

  const parseCpuStatLine = (line: string): { total: number; idle: number } | null => {
    const parts = line.trim().split(/\s+/);
    if (parts[0] !== 'cpu' || parts.length < 5) return null;
    const nums = parts.slice(1).map((s) => Number.parseInt(s, 10)).filter((n) => Number.isFinite(n));
    if (nums.length < 4) return null;
    const idle = (nums[3] ?? 0) + (nums[4] ?? 0);
    const total = nums.reduce((acc, v) => acc + v, 0);
    return { total, idle };
  };
  let cpuUsagePercent: number | null = null;
  const s1 = parseCpuStatLine(sections.get('CPU_STAT_1') ?? '');
  const s2 = parseCpuStatLine(sections.get('CPU_STAT_2') ?? '');
  if (s1 && s2 && s2.total > s1.total) {
    const totalDelta = s2.total - s1.total;
    const idleDelta = Math.max(0, s2.idle - s1.idle);
    const busyDelta = Math.max(0, totalDelta - idleDelta);
    cpuUsagePercent = Math.round(((busyDelta / totalDelta) * 100) * 10) / 10;
  }

  let loadAvg: [number, number, number] | null = null;
  const loadParts = (sections.get('LOADAVG') ?? '').trim().split(/\s+/);
  if (loadParts.length >= 3) {
    const l1 = Number.parseFloat(loadParts[0] ?? '');
    const l5 = Number.parseFloat(loadParts[1] ?? '');
    const l15 = Number.parseFloat(loadParts[2] ?? '');
    if (Number.isFinite(l1) && Number.isFinite(l5) && Number.isFinite(l15)) {
      loadAvg = [l1, l5, l15];
    }
  }

  const flagsText = sections.get('HARDENED_FLAGS') ?? '';
  const activeSlotHardened = flagsText.includes('HARDENED=1');
  const otaDisabled = flagsText.includes('OTA_DISABLED=1');
  const releaseSection = sections.get('YDOPEN_RELEASE')?.trim() ?? '';
  const release = releaseSection ? parseYdopenRelease(releaseSection) : null;
  const abState = parseUpdateEngineDisplay(sections.get('AB_DISPLAY') ?? '');

  return {
    overview: {
      hardwareModel: sections.get('MODEL') || 'Unknown',
      osVersion,
      buildTime,
      activeSlot,
      activeRootDev: expectedActiveEntry.devicePath,
      inactiveSlot,
      inactiveRootDev: expectedInactiveEntry.devicePath,
      activeSlotHardened,
      otaDisabled,
      abState,
      erofsBlockSize: superblock.blockSize,
      erofsBlocks: superblock.blocks,
      erofsImageBytes: superblock.imageBytes,
      totalMemMb: Math.round(memKb / 1024),
      availableMemMb: Number.isFinite(memAvailKb) ? Math.round(memAvailKb / 1024) : undefined,
      totalUserdiskBytes: Number.isFinite(totalUserdiskKb) && totalUserdiskKb > 0 ? totalUserdiskKb * 1024 : undefined,
      freeUserdiskBytes: freeUserdiskKb * 1024,
      cpuUsagePercent,
      cpuCores,
      loadAvg,
      release,
    },
    partitionTable,
  };
}
