import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  YDOPEN_DESKTOP_VERSION,
  type BackupEntryManifest,
  type BackupKind,
  type BackupManifest,
  type BackupProgressEvent,
  type BackupScopeFlags,
  type BackupScopeOptions,
  type BackupSummary,
  type BackupVerificationResult,
} from '../shared/ipc.js';
import {
  EROFS_SUPER_OFFSET,
  PRE_AB_BACKUP_PARTITIONS,
  SLOT_PARTITION_NAME,
} from '../shared/partitions.js';
import type { AdbClient } from './adbClient.js';
import { parseErofsSuperblock, probeLiveDevice } from './deviceProbe.js';

export const BackupEntryManifestSchema = z.object({
  name: z.string().min(1),
  role: z.enum([
    'boot-hardware',
    'pre-ab',
    'active-system',
    'inactive-system',
    'userdata-archive',
    'userdata-raw',
  ]),
  devicePath: z.string().startsWith('/dev/mmcblk0'),
  fileName: z.string().regex(/^[a-zA-Z0-9._-]+$/),
  sizeBytes: z.number().int().positive(),
  partitionBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  erofsBlocks: z.number().int().positive().optional(),
});

export const BackupScopeFlagsSchema = z.object({
  bootAndParam: z.boolean(),
  activeSystem: z.boolean(),
  inactiveSystem: z.boolean(),
  userdata: z.boolean(),
  userdataRawImg: z.boolean().optional(),
});

export const OtaSynthesisSourceMetaSchema = z.object({
  baseBackupId: z.string().min(1),
  baseOsVersion: z.string().min(1),
  targetOsVersion: z.string().min(1),
  packageChain: z
    .array(
      z.object({
        fileName: z.string().min(1),
        baseVersion: z.string().nullable(),
        targetVersion: z.string().min(1),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        sizeBytes: z.number().int().positive(),
      }),
    )
    .min(1),
  hasUpdatedBootImage: z.boolean(),
});

export const BackupManifestSchema = z.object({
  schemaVersion: z.literal(1),
  backupId: z.string().min(1).optional(),
  kind: z.enum(['golden-stock', 'custom']).optional(),
  protected: z.boolean().optional(),
  label: z.string().optional(),
  activeSlotHardened: z.boolean().optional(),
  createdByDesktopVersion: z.string().optional(),
  scope: BackupScopeFlagsSchema.optional(),
  otaSource: OtaSynthesisSourceMetaSchema.optional(),
  createdAt: z.string().min(1),
  hardwareModel: z.string().min(1),
  osVersion: z.string().min(1),
  activeSlot: z.enum(['_a', '_b']),
  activeRootDev: z.string().startsWith('/dev/mmcblk0p'),
  entries: z.array(BackupEntryManifestSchema).min(1),
});

export function isGoldenStockManifest(manifest: BackupManifest): boolean {
  if (manifest.activeSlotHardened === true || manifest.kind === 'custom') {
    return false;
  }
  const byName = new Set(manifest.entries.map((e) => e.name));
  for (const requiredName of PRE_AB_BACKUP_PARTITIONS) {
    if (!byName.has(requiredName)) {
      return false;
    }
  }
  const activeSystemEntries = manifest.entries.filter((e) => e.role === 'active-system');
  return activeSystemEntries.length === 1;
}

export function isProtectedBackupManifest(manifest: BackupManifest): boolean {
  return manifest.protected ?? isGoldenStockManifest(manifest);
}

export async function computeFileSha256(
  filePath: string,
): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    sizeBytes += buf.length;
    hash.update(buf);
  }
  return { sha256: hash.digest('hex'), sizeBytes };
}

function parseSha256sumOutput(output: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (match && match[1] && match[2]) {
      map.set(match[2].trim(), match[1].toLowerCase());
    }
  }
  return map;
}

function formatBackupFolderTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

export async function verifyBackupDirectory(backupDir: string): Promise<BackupVerificationResult> {
  const resolvedDir = path.resolve(backupDir);
  const manifestPath = path.join(resolvedDir, 'backup-manifest.json');

  if (!fs.existsSync(manifestPath)) {
    return {
      valid: false,
      backupDir: resolvedDir,
      manifest: null,
      isGoldenStock: false,
      protected: false,
      checkedFiles: 0,
      totalBytes: 0,
      error: '目录中未找到 backup-manifest.json',
    };
  }

  let manifest: BackupManifest;
  try {
    const raw = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8')) as unknown;
    manifest = BackupManifestSchema.parse(raw);
  } catch (err) {
    return {
      valid: false,
      backupDir: resolvedDir,
      manifest: null,
      isGoldenStock: false,
      protected: false,
      checkedFiles: 0,
      totalBytes: 0,
      error: `backup-manifest.json 格式无效：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Full / Golden-Stock backups (including legacy schemaVersion=1 backups without `kind`) must contain
  // all 12 pre-A/B boot/parameter partitions and a single active-system EROFS image.
  if (manifest.kind !== 'custom') {
    const byName = new Set(manifest.entries.map((e) => e.name));
    for (const requiredName of PRE_AB_BACKUP_PARTITIONS) {
      if (!byName.has(requiredName)) {
        return {
          valid: false,
          backupDir: resolvedDir,
          manifest,
          isGoldenStock: false,
          protected: false,
          checkedFiles: 0,
          totalBytes: 0,
          error: `备份缺少关键前置分区：${requiredName}`,
        };
      }
    }

    const activeSystemEntries = manifest.entries.filter((e) => e.role === 'active-system');
    if (activeSystemEntries.length !== 1) {
      return {
        valid: false,
        backupDir: resolvedDir,
        manifest,
        isGoldenStock: false,
        protected: false,
        checkedFiles: 0,
        totalBytes: 0,
        error: '备份缺少唯一的原厂活动系统槽镜像',
      };
    }
  }

  let checkedFiles = 0;
  let totalBytes = 0;

  for (const entry of manifest.entries) {
    const filePath = path.join(resolvedDir, entry.fileName);
    if (!fs.existsSync(filePath)) {
      return {
        valid: false,
        backupDir: resolvedDir,
        manifest,
        isGoldenStock: false,
        protected: false,
        checkedFiles,
        totalBytes,
        error: `缺少备份镜像文件：${entry.fileName}`,
      };
    }

    const { sha256, sizeBytes } = await computeFileSha256(filePath);
    if (sizeBytes !== entry.sizeBytes) {
      return {
        valid: false,
        backupDir: resolvedDir,
        manifest,
        isGoldenStock: false,
        protected: false,
        checkedFiles,
        totalBytes,
        error: `文件大小不匹配（${entry.fileName}：期望 ${entry.sizeBytes}，实际 ${sizeBytes}）`,
      };
    }
    if (sha256 !== entry.sha256) {
      return {
        valid: false,
        backupDir: resolvedDir,
        manifest,
        isGoldenStock: false,
        protected: false,
        checkedFiles,
        totalBytes,
        error: `SHA-256 校验失败（${entry.fileName}）`,
      };
    }

    if (entry.role === 'active-system' || entry.role === 'inactive-system') {
      const fd = await fs.promises.open(filePath, 'r');
      try {
        const headerBuf = Buffer.alloc(128);
        const { bytesRead } = await fd.read(headerBuf, 0, 128, EROFS_SUPER_OFFSET);
        if (bytesRead < 128) {
          throw new Error(`系统镜像 ${entry.fileName} 过短，无法读取 EROFS superblock`);
        }
        const sb = parseErofsSuperblock(headerBuf, 0);
        if (sb.featureIncompat !== 0) {
          throw new Error(
            `系统镜像 ${entry.fileName} 含有不兼容标志（0x${sb.featureIncompat.toString(16)}）`,
          );
        }
        if (sb.imageBytes !== entry.sizeBytes) {
          throw new Error(
            `系统镜像 ${entry.fileName} 长度（${entry.sizeBytes}）与 EROFS superblock（${sb.imageBytes}）不一致`,
          );
        }
      } catch (err) {
        return {
          valid: false,
          backupDir: resolvedDir,
          manifest,
          isGoldenStock: false,
          protected: false,
          checkedFiles,
          totalBytes,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        await fd.close();
      }
    } else if (entry.role === 'userdata-archive') {
      const fd = await fs.promises.open(filePath, 'r');
      try {
        const magic = Buffer.alloc(2);
        const { bytesRead } = await fd.read(magic, 0, 2, 0);
        if (bytesRead < 2 || magic[0] !== 0x1f || magic[1] !== 0x8b) {
          return {
            valid: false,
            backupDir: resolvedDir,
            manifest,
            isGoldenStock: false,
            protected: false,
            checkedFiles,
            totalBytes,
            error: `userdata 归档 ${entry.fileName} 不是有效的 gzip 文件`,
          };
        }
      } finally {
        await fd.close();
      }
    }

    checkedFiles += 1;
    totalBytes += sizeBytes;
  }

  const isGoldenStock = isGoldenStockManifest(manifest);
  const isProtected = isProtectedBackupManifest(manifest);

  return {
    valid: true,
    backupDir: resolvedDir,
    manifest,
    isGoldenStock,
    protected: isProtected,
    checkedFiles,
    totalBytes,
  };
}

export function summarizeBackupManifest(
  backupDir: string,
  manifest: BackupManifest,
): BackupSummary {
  const resolvedDir = path.resolve(backupDir);
  const isGoldenStock = isGoldenStockManifest(manifest);
  const kind: BackupKind = manifest.kind ?? (isGoldenStock ? 'golden-stock' : 'custom');
  const isProtected = isProtectedBackupManifest(manifest);
  const totalBytes = manifest.entries.reduce((sum, e) => sum + e.sizeBytes, 0);

  return {
    backupId: manifest.backupId?.trim() || path.basename(resolvedDir),
    backupDir: resolvedDir,
    kind,
    isGoldenStock,
    protected: isProtected,
    label: manifest.label?.trim() || null,
    createdAt: manifest.createdAt,
    hardwareModel: manifest.hardwareModel,
    osVersion: manifest.osVersion,
    activeSlot: manifest.activeSlot,
    entryCount: manifest.entries.length,
    totalBytes,
    hasSystemImage: manifest.entries.some(
      (e) => e.role === 'active-system' || e.role === 'inactive-system',
    ),
    hasUserdataArchive: manifest.entries.some(
      (e) => e.role === 'userdata-archive' || e.role === 'userdata-raw',
    ),
  };
}

export function listBackupSummaries(
  backupsRootDir: string,
  extraBackupDirs: Array<string | null | undefined> = [],
): BackupSummary[] {
  const candidateDirs: string[] = [];
  if (fs.existsSync(backupsRootDir)) {
    for (const entry of fs.readdirSync(backupsRootDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidateDirs.push(path.join(backupsRootDir, entry.name));
      }
    }
  }
  for (const extra of extraBackupDirs) {
    if (extra && extra.trim() && fs.existsSync(extra)) {
      candidateDirs.push(path.resolve(extra));
    }
  }

  const seen = new Set<string>();
  const summaries: BackupSummary[] = [];

  for (const dir of candidateDirs) {
    let realDir: string;
    try {
      realDir = fs.realpathSync(dir);
    } catch {
      continue;
    }
    if (seen.has(realDir)) {
      continue;
    }
    seen.add(realDir);

    const manifestPath = path.join(dir, 'backup-manifest.json');
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
      const manifest = BackupManifestSchema.parse(raw);
      const filesIntact = manifest.entries.every((e) => {
        const fp = path.join(dir, e.fileName);
        try {
          return fs.statSync(fp).size === e.sizeBytes;
        } catch {
          return false;
        }
      });
      if (!filesIntact) {
        continue;
      }
      summaries.push(summarizeBackupManifest(dir, manifest));
    } catch {
      // Tolerate malformed folders without crashing listing (data-versioning principle 6).
    }
  }

  summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return summaries;
}

export async function findVerifiedGoldenStockBackup(params: {
  backupsRootDir: string;
  preferredBackupDir?: string | null;
  hardwareModel?: string;
}): Promise<BackupVerificationResult | null> {
  const candidates: string[] = [];
  if (params.preferredBackupDir?.trim()) {
    candidates.push(path.resolve(params.preferredBackupDir));
  }
  for (const summary of listBackupSummaries(params.backupsRootDir, [params.preferredBackupDir])) {
    if (summary.isGoldenStock && !candidates.includes(summary.backupDir)) {
      candidates.push(summary.backupDir);
    }
  }

  for (const dir of candidates) {
    const check = await verifyBackupDirectory(dir);
    if (!check.valid || !check.manifest || !check.isGoldenStock) {
      continue;
    }
    if (params.hardwareModel && check.manifest.hardwareModel !== params.hardwareModel) {
      continue;
    }
    return check;
  }
  return null;
}

export async function deleteBackupDirectory(backupDir: string): Promise<void> {
  const resolvedDir = path.resolve(backupDir);
  const manifestPath = path.join(resolvedDir, 'backup-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('目标目录不包含 backup-manifest.json，拒绝删除。');
  }

  let manifest: BackupManifest | null = null;
  try {
    const raw = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8')) as unknown;
    manifest = BackupManifestSchema.parse(raw);
  } catch {
    manifest = null;
  }

  if (manifest && (isGoldenStockManifest(manifest) || isProtectedBackupManifest(manifest))) {
    throw new Error('安全保护：原厂全量母盘备份受保护，禁止删除。');
  }
  if (!manifest && path.basename(resolvedDir).startsWith('stock-')) {
    throw new Error('安全保护：疑似原厂备份目录清单异常，为防误删母盘已拒绝删除。');
  }

  await fs.promises.rm(resolvedDir, { recursive: true, force: true });
}

export interface RunSelectableBackupParams {
  adb: AdbClient;
  serial: string;
  parentDir: string;
  scope?: BackupScopeOptions;
  requireUnhardenedStock?: boolean;
  onProgress?: (event: BackupProgressEvent) => void;
}

export async function runSelectableBackup(
  params: RunSelectableBackupParams,
): Promise<BackupVerificationResult> {
  const { adb, serial, parentDir, scope, requireUnhardenedStock, onProgress } = params;
  const emit = (event: BackupProgressEvent) => onProgress?.(event);

  const normalizedScope: BackupScopeFlags = {
    bootAndParam: scope?.bootAndParam ?? true,
    activeSystem: scope?.activeSystem ?? true,
    inactiveSystem: scope?.inactiveSystem ?? false,
    userdata: scope?.userdata ?? false,
    userdataRawImg: scope?.userdataRawImg ?? false,
  };

  if (
    !normalizedScope.bootAndParam &&
    !normalizedScope.activeSystem &&
    !normalizedScope.inactiveSystem &&
    !normalizedScope.userdata &&
    !normalizedScope.userdataRawImg
  ) {
    throw new Error('请至少勾选一项要导出的分区或数据范围。');
  }

  const identity = await adb.identity(serial);
  if (!identity.includes('uid=0(root)')) {
    throw new Error('执行分区或数据备份前需要先具备 root 权限。');
  }

  emit({
    phase: 'preparing',
    currentEntry: null,
    completedEntries: 0,
    totalEntries: 1,
    completedBytes: 0,
    totalBytes: 0,
    message: '正在探测设备分区表与 EROFS 超级块…',
  });

  const { overview, partitionTable } = await probeLiveDevice(adb, serial);
  if (requireUnhardenedStock && overview.activeSlotHardened) {
    throw new Error(
      `当前活动槽（${overview.activeSlot}）为 Ydopen 硬化槽，不能作为原厂全量母盘导出；请直接关联已有原厂母盘备份目录，或使用自选范围创建日常备份。`,
    );
  }

  const activeSystemName = SLOT_PARTITION_NAME[overview.activeSlot];
  const activeSystemPart = partitionTable.get(activeSystemName);
  const inactiveSystemName = SLOT_PARTITION_NAME[overview.inactiveSlot];
  const inactiveSystemPart = partitionTable.get(inactiveSystemName);
  const userdataPart = partitionTable.get('userdata');

  if (normalizedScope.activeSystem && !activeSystemPart) {
    throw new Error(`未找到活动系统槽分区 ${activeSystemName}`);
  }
  if (normalizedScope.inactiveSystem && !inactiveSystemPart) {
    throw new Error(`未找到对侧闲置系统槽分区 ${inactiveSystemName}`);
  }
  if ((normalizedScope.userdata || normalizedScope.userdataRawImg) && !userdataPart) {
    throw new Error('未找到 userdata 分区');
  }

  // Probe inactive slot EROFS superblock when requested so we export exact valid EROFS blocks.
  let inactiveSb: { blockSize: number; blocks: number; imageBytes: number } | null = null;
  if (normalizedScope.inactiveSystem && inactiveSystemPart) {
    const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-inactsb-'));
    try {
      const remoteSb = '/run/ydopen/inactive-sb.bin';
      const localSb = path.join(scratch, 'inactive-sb.bin');
      await adb.shell(
        serial,
        `mkdir -p /run/ydopen && dd if=${inactiveSystemPart.devicePath} of=${remoteSb} bs=4096 count=1 2>/dev/null`,
        10_000,
      );
      await adb.pull(serial, remoteSb, localSb, 10_000);
      await adb.shell(serial, `rm -f ${remoteSb}`, 5_000);
      const sb = parseErofsSuperblock(await fs.promises.readFile(localSb), EROFS_SUPER_OFFSET);
      if (sb.imageBytes > inactiveSystemPart.sizeBytes) {
        throw new Error('对侧系统槽 EROFS 超级块声明长度超出分区容量');
      }
      inactiveSb = sb;
    } finally {
      await fs.promises.rm(scratch, { recursive: true, force: true });
    }
  }

  const preAbTargets = normalizedScope.bootAndParam
    ? PRE_AB_BACKUP_PARTITIONS.map((name) => {
        const entry = partitionTable.get(name);
        if (!entry) {
          throw new Error(`设备分区表中缺少关键分区：${name}`);
        }
        return {
          name,
          role: (name === 'mmcblk0boot0' ? 'boot-hardware' : 'pre-ab') as
            | 'boot-hardware'
            | 'pre-ab',
          devicePath: entry.devicePath,
          sizeBytes: entry.sizeBytes,
          partitionBytes: entry.sizeBytes,
        };
      })
    : [];

  const totalEntries =
    preAbTargets.length +
    (normalizedScope.activeSystem ? 1 : 0) +
    (normalizedScope.inactiveSystem ? 1 : 0) +
    (normalizedScope.userdata ? 1 : 0) +
    (normalizedScope.userdataRawImg ? 1 : 0);

  const estimatedTotalBytes =
    preAbTargets.reduce((sum, item) => sum + item.sizeBytes, 0) +
    (normalizedScope.activeSystem ? overview.erofsImageBytes : 0) +
    (normalizedScope.inactiveSystem && inactiveSb ? inactiveSb.imageBytes : 0) +
    (normalizedScope.userdataRawImg && userdataPart ? userdataPart.sizeBytes : 0);

  const maxStagedBytes = Math.max(
    normalizedScope.activeSystem ? overview.erofsImageBytes : 0,
    normalizedScope.inactiveSystem && inactiveSb ? inactiveSb.imageBytes : 0,
    normalizedScope.userdataRawImg && userdataPart ? userdataPart.sizeBytes : 0,
    normalizedScope.userdata ? 128 * 1024 * 1024 : 0,
  );
  if (maxStagedBytes > 0 && overview.freeUserdiskBytes < maxStagedBytes + 256 * 1024 * 1024) {
    throw new Error('/userdisk 可用空间不足，无法暂存待导出的备份镜像');
  }

  const qualifiesAsGoldenStock =
    !overview.activeSlotHardened &&
    normalizedScope.bootAndParam &&
    normalizedScope.activeSystem;
  const kind: BackupKind = qualifiesAsGoldenStock ? 'golden-stock' : 'custom';
  const osSlug = overview.osVersion.replace(/[^a-zA-Z0-9._-]/g, '_');
  const timestamp = formatBackupFolderTimestamp();
  const backupId = qualifiesAsGoldenStock
    ? `stock-${osSlug}-slot${overview.activeSlot}-${timestamp}`
    : `custom-${osSlug}-${timestamp}`;
  const backupDir = path.join(path.resolve(parentDir), backupId);

  await fs.promises.mkdir(backupDir, { recursive: true });
  let succeeded = false;

  try {
    const manifestEntries: BackupEntryManifest[] = [];
    let completedEntries = 0;
    let completedBytes = 0;
    let nextFileIndex = 1;
    const allocFileName = (suffix: string) => {
      const prefix = String(nextFileIndex).padStart(2, '0');
      nextFileIndex += 1;
      return `${prefix}-${suffix}`;
    };

    if (preAbTargets.length > 0) {
      emit({
        phase: 'preparing',
        currentEntry: null,
        completedEntries: 0,
        totalEntries,
        completedBytes: 0,
        totalBytes: estimatedTotalBytes,
        message: '正在设备上计算引导与前置分区 SHA-256…',
      });

      const remoteHashOutput = await adb.shell(
        serial,
        `sha256sum ${preAbTargets.map((t) => t.devicePath).join(' ')}`,
        120_000,
      );
      const remoteHashes = parseSha256sumOutput(remoteHashOutput);

      for (const target of preAbTargets) {
        const expectedSha = remoteHashes.get(target.devicePath);
        if (!expectedSha) {
          throw new Error(`无法读取设备端分区哈希：${target.devicePath}`);
        }
        const fileName = allocFileName(`${target.name}.img`);

        emit({
          phase: 'pulling',
          currentEntry: target.name,
          completedEntries,
          totalEntries,
          completedBytes,
          totalBytes: estimatedTotalBytes,
          message: `正在拉取 ${target.name}（${(target.sizeBytes / (1024 * 1024)).toFixed(2)} MiB）…`,
        });

        const destFile = path.join(backupDir, fileName);
        await adb.pull(serial, target.devicePath, destFile, 180_000);
        const { sha256, sizeBytes } = await computeFileSha256(destFile);

        if (sizeBytes !== target.sizeBytes) {
          throw new Error(
            `分区 ${target.name} 拉取长度不一致（期望 ${target.sizeBytes}，实际 ${sizeBytes}）`,
          );
        }
        if (sha256 !== expectedSha) {
          throw new Error(`分区 ${target.name} SHA-256 校验失败`);
        }

        manifestEntries.push({
          name: target.name,
          role: target.role,
          devicePath: target.devicePath,
          fileName,
          sizeBytes,
          partitionBytes: target.partitionBytes,
          sha256,
        });

        completedEntries += 1;
        completedBytes += sizeBytes;
      }
    }

    const pullErofsSlot = async (slotParams: {
      partName: string;
      role: 'active-system' | 'inactive-system';
      devicePath: string;
      partitionBytes: number;
      blockSize: number;
      blocks: number;
      imageBytes: number;
    }) => {
      const fileName = allocFileName(`${slotParams.partName}.erofs`);
      const remoteStageImg = `/userdisk/ydopen/stage/backup-${slotParams.partName}.erofs`;

      emit({
        phase: 'pulling',
        currentEntry: slotParams.partName,
        completedEntries,
        totalEntries,
        completedBytes,
        totalBytes: estimatedTotalBytes,
        message: `正在导出并拉取系统槽 ${slotParams.partName}（${(slotParams.imageBytes / (1024 ** 3)).toFixed(2)} GiB EROFS 镜像）…`,
      });

      try {
        const ddAndHashOut = await adb.shell(
          serial,
          [
            'set -e',
            'mkdir -p /userdisk/ydopen/stage',
            `rm -f ${remoteStageImg}`,
            `dd if=${slotParams.devicePath} of=${remoteStageImg} bs=${slotParams.blockSize} count=${slotParams.blocks} 2>/dev/null`,
            `sha256sum ${remoteStageImg}`,
          ].join('\n'),
          300_000,
        );
        const stageHashes = parseSha256sumOutput(ddAndHashOut);
        const expectedSysSha = stageHashes.get(remoteStageImg);
        if (!expectedSysSha) {
          throw new Error(`无法获取系统镜像 ${slotParams.partName} 在设备端的 SHA-256`);
        }

        const localSysFile = path.join(backupDir, fileName);
        await adb.pull(serial, remoteStageImg, localSysFile, 600_000);
        const { sha256, sizeBytes } = await computeFileSha256(localSysFile);

        if (sizeBytes !== slotParams.imageBytes) {
          throw new Error(
            `系统镜像 ${slotParams.partName} 长度不匹配（期望 ${slotParams.imageBytes}，实际 ${sizeBytes}）`,
          );
        }
        if (sha256 !== expectedSysSha) {
          throw new Error(`系统镜像 ${slotParams.partName} 拉取后 SHA-256 校验失败`);
        }

        manifestEntries.push({
          name: slotParams.partName,
          role: slotParams.role,
          devicePath: slotParams.devicePath,
          fileName,
          sizeBytes,
          partitionBytes: slotParams.partitionBytes,
          sha256,
          erofsBlocks: slotParams.blocks,
        });

        completedEntries += 1;
        completedBytes += sizeBytes;
      } finally {
        await adb.shell(serial, `rm -f ${remoteStageImg}`, 15_000).catch(() => undefined);
      }
    };

    if (normalizedScope.activeSystem && activeSystemPart) {
      await pullErofsSlot({
        partName: activeSystemName,
        role: 'active-system',
        devicePath: overview.activeRootDev,
        partitionBytes: activeSystemPart.sizeBytes,
        blockSize: overview.erofsBlockSize,
        blocks: overview.erofsBlocks,
        imageBytes: overview.erofsImageBytes,
      });
    }

    if (normalizedScope.inactiveSystem && inactiveSystemPart && inactiveSb) {
      await pullErofsSlot({
        partName: inactiveSystemName,
        role: 'inactive-system',
        devicePath: inactiveSystemPart.devicePath,
        partitionBytes: inactiveSystemPart.sizeBytes,
        blockSize: inactiveSb.blockSize,
        blocks: inactiveSb.blocks,
        imageBytes: inactiveSb.imageBytes,
      });
    }

    if (normalizedScope.userdata && userdataPart) {
      const fileName = allocFileName('userdata.tar.gz');
      const remoteStageTar = '/userdisk/ydopen/stage/backup-userdata.tar.gz';

      emit({
        phase: 'pulling',
        currentEntry: 'userdata',
        completedEntries,
        totalEntries,
        completedBytes,
        totalBytes: estimatedTotalBytes,
        message: '正在设备上打包并导出 userdata.tar.gz（保留属主与权限）…',
      });

      try {
        const tarOut = await adb.shell(
          serial,
          [
            'set -e',
            'mkdir -p /userdisk/ydopen/stage',
            `rm -f ${remoteStageTar}`,
            'sync',
            `tar -czpf ${remoteStageTar} -C /userdata .`,
            `sha256sum ${remoteStageTar}`,
          ].join('\n'),
          240_000,
        );
        const tarHashes = parseSha256sumOutput(tarOut);
        const expectedTarSha = tarHashes.get(remoteStageTar);
        if (!expectedTarSha) {
          throw new Error('无法获取设备端 userdata.tar.gz 的 SHA-256');
        }

        const localTarFile = path.join(backupDir, fileName);
        await adb.pull(serial, remoteStageTar, localTarFile, 300_000);
        const { sha256, sizeBytes } = await computeFileSha256(localTarFile);
        if (sha256 !== expectedTarSha) {
          throw new Error('userdata.tar.gz 拉取后 SHA-256 校验失败');
        }

        manifestEntries.push({
          name: 'userdata',
          role: 'userdata-archive',
          devicePath: userdataPart.devicePath,
          fileName,
          sizeBytes,
          partitionBytes: userdataPart.sizeBytes,
          sha256,
        });

        completedEntries += 1;
        completedBytes += sizeBytes;
      } finally {
        await adb.shell(serial, `rm -f ${remoteStageTar}`, 15_000).catch(() => undefined);
      }
    }

    if (normalizedScope.userdataRawImg && userdataPart) {
      const fileName = allocFileName('userdata.img');
      const remoteStageRaw = '/userdisk/ydopen/stage/backup-userdata.img';

      emit({
        phase: 'pulling',
        currentEntry: 'userdata-raw',
        completedEntries,
        totalEntries,
        completedBytes,
        totalBytes: estimatedTotalBytes,
        message: '正在冻结 /userdata（fsfreeze）并导出原始块镜像…',
      });

      try {
        const rawOut = await adb.shell(
          serial,
          [
            'set -e',
            'command -v fsfreeze >/dev/null 2>&1 || { echo "设备不支持 fsfreeze，请使用 userdata.tar.gz 快照" >&2; exit 1; }',
            'mkdir -p /userdisk/ydopen/stage',
            `rm -f ${remoteStageRaw}`,
            'sync',
            "trap 'fsfreeze -u /userdata 2>/dev/null || true' EXIT",
            'fsfreeze -f /userdata',
            `dd if=${userdataPart.devicePath} of=${remoteStageRaw} bs=1048576 2>/dev/null`,
            'fsfreeze -u /userdata',
            'trap - EXIT',
            `sha256sum ${remoteStageRaw}`,
          ].join('\n'),
          300_000,
        );
        const rawHashes = parseSha256sumOutput(rawOut);
        const expectedRawSha = rawHashes.get(remoteStageRaw);
        if (!expectedRawSha) {
          throw new Error('无法获取设备端 userdata.img 的 SHA-256');
        }

        const localRawFile = path.join(backupDir, fileName);
        await adb.pull(serial, remoteStageRaw, localRawFile, 300_000);
        const { sha256, sizeBytes } = await computeFileSha256(localRawFile);
        if (sizeBytes !== userdataPart.sizeBytes) {
          throw new Error(
            `userdata.img 长度不匹配（期望 ${userdataPart.sizeBytes}，实际 ${sizeBytes}）`,
          );
        }
        if (sha256 !== expectedRawSha) {
          throw new Error('userdata.img 拉取后 SHA-256 校验失败');
        }

        manifestEntries.push({
          name: 'userdata-raw',
          role: 'userdata-raw',
          devicePath: userdataPart.devicePath,
          fileName,
          sizeBytes,
          partitionBytes: userdataPart.sizeBytes,
          sha256,
        });

        completedEntries += 1;
        completedBytes += sizeBytes;
      } finally {
        await adb
          .shell(serial, `fsfreeze -u /userdata 2>/dev/null || true; rm -f ${remoteStageRaw}`, 15_000)
          .catch(() => undefined);
      }
    }

    const manifest: BackupManifest = {
      schemaVersion: 1,
      backupId,
      kind,
      protected: qualifiesAsGoldenStock,
      label: scope?.label?.trim() || undefined,
      activeSlotHardened: overview.activeSlotHardened,
      createdByDesktopVersion: YDOPEN_DESKTOP_VERSION,
      scope: normalizedScope,
      createdAt: new Date().toISOString(),
      hardwareModel: overview.hardwareModel,
      osVersion: overview.osVersion,
      activeSlot: overview.activeSlot,
      activeRootDev: overview.activeRootDev,
      entries: manifestEntries,
    };

    const manifestPath = path.join(backupDir, 'backup-manifest.json');
    const tmpManifestPath = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
    await fs.promises.writeFile(tmpManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await fs.promises.rename(tmpManifestPath, manifestPath);

    emit({
      phase: 'verifying',
      currentEntry: null,
      completedEntries,
      totalEntries,
      completedBytes,
      totalBytes: completedBytes,
      message: '正在对本地备份目录做完整复核校验…',
    });

    const verification = await verifyBackupDirectory(backupDir);
    if (!verification.valid) {
      emit({
        phase: 'failed',
        currentEntry: null,
        completedEntries,
        totalEntries,
        completedBytes,
        totalBytes: completedBytes,
        message: verification.error ?? '备份复核失败',
      });
      throw new Error(verification.error ?? '备份复核失败');
    }

    succeeded = true;
    emit({
      phase: 'completed',
      currentEntry: null,
      completedEntries,
      totalEntries,
      completedBytes,
      totalBytes: completedBytes,
      message: `${qualifiesAsGoldenStock ? '原厂全量母盘备份' : '自选备份'}完成并校验通过（共 ${verification.checkedFiles} 个文件）`,
    });

    return verification;
  } finally {
    if (!succeeded) {
      await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export interface RunFullBackupOptions {
  adb: AdbClient;
  serial: string;
  parentDir: string;
  includeUserdata?: boolean;
  onProgress?: (event: BackupProgressEvent) => void;
}

export async function runFullStockBackup(
  options: RunFullBackupOptions,
): Promise<BackupVerificationResult> {
  return runSelectableBackup({
    adb: options.adb,
    serial: options.serial,
    parentDir: options.parentDir,
    requireUnhardenedStock: true,
    scope: {
      bootAndParam: true,
      activeSystem: true,
      inactiveSystem: false,
      userdata: options.includeUserdata ?? false,
    },
    onProgress: options.onProgress,
  });
}
