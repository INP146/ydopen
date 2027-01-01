import fs from 'node:fs';
import path from 'node:path';
import {
  YDOPEN_DESKTOP_VERSION,
  type BackupEntryManifest,
  type BackupManifest,
  type OtaInspectReport,
  type OtaPackageSummary,
  type OtaSynthesisProgressEvent,
  type OtaSynthesisResult,
  type OtaSynthesisSourceMeta,
} from '../shared/ipc.js';
import { EROFS_SUPER_OFFSET } from '../shared/partitions.js';
import { computeFileSha256, verifyBackupDirectory } from './backupService.js';
import { parseErofsSuperblock } from './deviceProbe.js';
import { applyHdiffPatch } from './hpatchzTool.js';
import {
  auditOtaPackageChain,
  extractYdimgEntryToFile,
  inspectYdimgPackage,
  type OtaChainAuditReport,
  type YdimgInspection,
} from './ydimgParser.js';

function formatLocalTimestamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'unknown';
}

function toPackageSummary(pkg: YdimgInspection): OtaPackageSummary {
  return {
    filePath: pkg.filePath,
    fileName: path.basename(pkg.filePath),
    fileSizeBytes: pkg.fileSizeBytes,
    baseVersion: pkg.baseVersion,
    targetVersion: pkg.targetVersion,
    isDiffPackage: pkg.isDiffPackage,
    systemPayloadKind: pkg.systemPayloadKind,
    hasBootImage: pkg.bootEntry !== null,
    fipSecureBootDisabled: pkg.fipCheck.secureBootDisabled,
    bootFitSafe:
      !pkg.bootCheck.present ||
      (pkg.bootCheck.validFdtMagic &&
        !pkg.bootCheck.hasSignatureNode &&
        !pkg.bootCheck.hasVerityKeyword),
  };
}

export function toOtaInspectReport(report: OtaChainAuditReport): OtaInspectReport {
  return {
    ok: report.ok,
    baseVersion: report.baseVersion,
    targetVersion: report.targetVersion,
    packages: report.packages.map(toPackageSummary),
    checks: report.checks,
  };
}

/**
 * Automatically orders a set of OTA package files into a contiguous version chain when possible.
 * If packages do not form a unique chain (or only 1 package is given), preserves the original order.
 */
export function orderOtaPackagePaths(filePaths: string[], baselineVersion?: string): string[] {
  if (filePaths.length <= 1) {
    return [...filePaths];
  }
  const inspected = filePaths.map((p) => ({ filePath: p, info: inspectYdimgPackage(p) }));
  const byBase = new Map<string, (typeof inspected)[number][]>();
  for (const item of inspected) {
    if (item.info.baseVersion) {
      const list = byBase.get(item.info.baseVersion) ?? [];
      list.push(item);
      byBase.set(item.info.baseVersion, list);
    }
  }

  let startVersion = baselineVersion ?? null;
  if (!startVersion) {
    const targets = new Set(inspected.map((i) => i.info.targetVersion));
    const roots = inspected.filter(
      (i) => i.info.baseVersion !== null && !targets.has(i.info.baseVersion),
    );
    if (roots.length === 1) {
      startVersion = roots[0]!.info.baseVersion;
    }
  }

  if (!startVersion) {
    return [...filePaths];
  }

  const ordered: string[] = [];
  const used = new Set<string>();
  let cur = startVersion;
  while (ordered.length < inspected.length) {
    const candidates = (byBase.get(cur) ?? []).filter((c) => !used.has(c.filePath));
    if (candidates.length !== 1) {
      return [...filePaths];
    }
    const next = candidates[0]!;
    ordered.push(next.filePath);
    used.add(next.filePath);
    cur = next.info.targetVersion;
  }
  return ordered;
}

function readErofsSuperblockFromFile(filePath: string): {
  blockSize: number;
  blocks: number;
  imageBytes: number;
} {
  const fd = fs.openSync(filePath, 'r');
  try {
    const sb = Buffer.alloc(64);
    const n = fs.readSync(fd, sb, 0, 64, EROFS_SUPER_OFFSET);
    if (n < 64) {
      throw new Error(`EROFS 镜像过短，无法读取 superblock：${filePath}`);
    }
    return parseErofsSuperblock(sb);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Inspects and audits one or more local `.img` OTA packages against an optional golden-stock backup directory.
 */
export async function inspectLocalOtaPackages(params: {
  packagePaths: string[];
  baseBackupDir?: string;
}): Promise<OtaInspectReport> {
  let baseline: { osVersion: string; erofsSizeBytes: number } | undefined;
  if (params.baseBackupDir) {
    const verification = await verifyBackupDirectory(params.baseBackupDir);
    if (!verification.valid || !verification.manifest) {
      throw new Error(`基线母盘校验未通过：${verification.error ?? params.baseBackupDir}`);
    }
    if (!verification.isGoldenStock) {
      throw new Error('所选备份不是受保护的原厂全量母盘（golden-stock），无法作为 OTA 合成基线');
    }
    const sysEntry = verification.manifest.entries.find((e) => e.role === 'active-system');
    if (!sysEntry) {
      throw new Error('基线母盘缺少系统分区镜像（active-system）');
    }
    baseline = {
      osVersion: verification.manifest.osVersion,
      erofsSizeBytes: sysEntry.sizeBytes,
    };
  }

  const ordered = orderOtaPackagePaths(params.packagePaths, baseline?.osVersion);
  const report = auditOtaPackageChain(ordered, baseline);
  return toOtaInspectReport(report);
}

/**
 * Offline synthesis pipeline:
 * 1. Verifies the baseline golden-stock backup (SHA-256).
 * 2. Audits the ordered OTA package chain (version continuity, FIP Secure Boot, FIT signature, HDIFF sizes).
 * 3. Applies each patch offline via host `ydopen-hpatchz` and validates EROFS superblocks.
 * 4. Atomically writes a brand-new golden-stock backup directory under `backupsDir` (leaving the original untouched).
 */
export async function synthesizeOtaGoldenStockBackup(params: {
  baseBackupDir: string;
  packagePaths: string[];
  backupsDir: string;
  label?: string;
  hpatchzPath?: string;
  onProgress?: (event: OtaSynthesisProgressEvent) => void;
}): Promise<OtaSynthesisResult> {
  const emit = (
    phase: OtaSynthesisProgressEvent['phase'],
    stepIndex: number,
    totalSteps: number,
    message: string,
  ): void => {
    params.onProgress?.({ phase, stepIndex, totalSteps, message });
  };

  const totalSteps = params.packagePaths.length + 3;
  emit('auditing', 1, totalSteps, '校验基线原厂母盘并审计官方更新包…');

  const baseVerification = await verifyBackupDirectory(params.baseBackupDir);
  if (!baseVerification.valid || !baseVerification.manifest) {
    throw new Error(`基线母盘校验失败：${baseVerification.error ?? params.baseBackupDir}`);
  }
  if (!baseVerification.isGoldenStock) {
    throw new Error('仅允许从已校验的原厂全量母盘（golden-stock）合成新版母盘');
  }
  const baseManifest = baseVerification.manifest;
  const baseSysEntry = baseManifest.entries.find((e) => e.role === 'active-system');
  if (!baseSysEntry) {
    throw new Error('基线母盘缺少系统分区镜像（active-system）');
  }
  const baseSysPath = path.join(baseVerification.backupDir, baseSysEntry.fileName);

  const orderedPaths = orderOtaPackagePaths(params.packagePaths, baseManifest.osVersion);
  const auditReport = auditOtaPackageChain(orderedPaths, {
    osVersion: baseManifest.osVersion,
    erofsSizeBytes: baseSysEntry.sizeBytes,
  });

  if (!auditReport.ok) {
    const failedMessages = auditReport.checks
      .filter((c) => c.severity === 'error' && !c.passed)
      .map((c) => `${c.label}：${c.detail}`);
    throw new Error(`安全与兼容性核验未通过，已中止合成：\n- ${failedMessages.join('\n- ')}`);
  }

  const targetVersion = auditReport.targetVersion!;
  const backupId = `stock-${sanitizeSegment(targetVersion)}-ota-${formatLocalTimestamp(new Date())}`;
  fs.mkdirSync(params.backupsDir, { recursive: true });
  const stageDir = path.join(params.backupsDir, `.stage-${backupId}-${process.pid}`);
  const finalDir = path.join(params.backupsDir, backupId);
  fs.mkdirSync(stageDir, { recursive: true });

  const workDir = path.join(stageDir, '.work');
  fs.mkdirSync(workDir, { recursive: true });

  try {
    let currentErofsPath = baseSysPath;
    let latestBootSrcPath: string | null = null;
    const packageChainMeta: OtaSynthesisSourceMeta['packageChain'] = [];

    for (let i = 0; i < auditReport.packages.length; i += 1) {
      const pkg = auditReport.packages[i]!;
      const stepNo = i + 2;
      const pkgHash = await computeFileSha256(pkg.filePath);
      packageChainMeta.push({
        fileName: path.basename(pkg.filePath),
        baseVersion: pkg.baseVersion,
        targetVersion: pkg.targetVersion,
        sha256: pkgHash.sha256,
        sizeBytes: pkgHash.sizeBytes,
      });

      const nextErofsPath = path.join(workDir, `step-${i}-${sanitizeSegment(pkg.targetVersion)}.erofs`);
      if (pkg.systemPayloadKind === 'hdiff') {
        emit(
          'extracting',
          stepNo,
          totalSteps,
          `提取 ${pkg.baseVersion ?? '?'} → ${pkg.targetVersion} 系统差分补丁…`,
        );
        const diffPath = path.join(workDir, `step-${i}.hdiff`);
        await extractYdimgEntryToFile(pkg.filePath, pkg.systemEntry!, diffPath);

        emit(
          'patching',
          stepNo,
          totalSteps,
          `离线合成 ${pkg.targetVersion} 纯净系统镜像（hpatchz CRC32 全校验）…`,
        );
        await applyHdiffPatch({
          oldFilePath: currentErofsPath,
          diffFilePath: diffPath,
          outFilePath: nextErofsPath,
          hpatchzPath: params.hpatchzPath,
        });
        fs.rmSync(diffPath, { force: true });
      } else if (pkg.systemPayloadKind === 'erofs') {
        emit('extracting', stepNo, totalSteps, `提取 ${pkg.targetVersion} 全量 EROFS 系统镜像…`);
        await extractYdimgEntryToFile(pkg.filePath, pkg.systemEntry!, nextErofsPath);
      } else {
        throw new Error(`不支持的系统载荷格式：${pkg.systemPayloadKind}`);
      }

      // Validate EROFS superblock and exact length at every hop
      const stat = fs.statSync(nextErofsPath);
      const sb = readErofsSuperblockFromFile(nextErofsPath);
      if (sb.imageBytes !== stat.size) {
        throw new Error(
          `合成后的 ${pkg.targetVersion} EROFS 长度校验不匹配（superblock=${sb.imageBytes}，文件=${stat.size}）`,
        );
      }

      // Clean up intermediate step EROFS (never touch original baseSysPath)
      if (currentErofsPath !== baseSysPath) {
        fs.rmSync(currentErofsPath, { force: true });
      }
      currentErofsPath = nextErofsPath;

      if (pkg.bootEntry) {
        const extractedBoot = path.join(workDir, `boot-${i}.emmc`);
        await extractYdimgEntryToFile(pkg.filePath, pkg.bootEntry, extractedBoot);
        if (latestBootSrcPath) {
          fs.rmSync(latestBootSrcPath, { force: true });
        }
        latestBootSrcPath = extractedBoot;
      }
    }

    emit('verifying', totalSteps - 1, totalSteps, '核对新版母盘哈希并落盘备份清单…');

    const finalEntries: BackupEntryManifest[] = [];
    for (const entry of baseManifest.entries) {
      if (entry.role === 'active-system') {
        const destPath = path.join(stageDir, entry.fileName);
        fs.renameSync(currentErofsPath, destPath);
        const { sha256, sizeBytes } = await computeFileSha256(destPath);
        const sb = readErofsSuperblockFromFile(destPath);
        finalEntries.push({
          ...entry,
          sizeBytes,
          sha256,
          erofsBlocks: sb.blocks,
        });
      } else if (
        latestBootSrcPath &&
        entry.role === 'pre-ab' &&
        (entry.name === 'boot_a' || entry.name === 'boot_b')
      ) {
        const destPath = path.join(stageDir, entry.fileName);
        fs.copyFileSync(latestBootSrcPath, destPath);
        const { sha256, sizeBytes } = await computeFileSha256(destPath);
        finalEntries.push({
          ...entry,
          sizeBytes,
          sha256,
        });
      } else if (entry.role === 'boot-hardware' || entry.role === 'pre-ab') {
        const srcPath = path.join(baseVerification.backupDir, entry.fileName);
        const destPath = path.join(stageDir, entry.fileName);
        fs.copyFileSync(srcPath, destPath);
        finalEntries.push({ ...entry });
      }
    }

    fs.rmSync(workDir, { recursive: true, force: true });

    const manifest: BackupManifest = {
      schemaVersion: 1,
      backupId,
      kind: 'golden-stock',
      protected: true,
      label: params.label?.trim() || `官方 ${targetVersion}（由 ${baseManifest.osVersion} 离线合成）`,
      activeSlotHardened: false,
      createdByDesktopVersion: YDOPEN_DESKTOP_VERSION,
      scope: {
        bootAndParam: true,
        activeSystem: true,
        inactiveSystem: false,
        userdata: false,
      },
      otaSource: {
        baseBackupId: baseManifest.backupId ?? path.basename(baseVerification.backupDir),
        baseOsVersion: baseManifest.osVersion,
        targetOsVersion: targetVersion,
        packageChain: packageChainMeta,
        hasUpdatedBootImage: latestBootSrcPath !== null,
      },
      createdAt: new Date().toISOString(),
      hardwareModel: baseManifest.hardwareModel,
      osVersion: targetVersion,
      activeSlot: baseManifest.activeSlot,
      activeRootDev: baseManifest.activeRootDev,
      entries: finalEntries,
    };

    const manifestPath = path.join(stageDir, 'backup-manifest.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    emit('finalizing', totalSteps, totalSteps, `新版原厂母盘 ${targetVersion} 合成完成`);
    fs.renameSync(stageDir, finalDir);

    const postVerify = await verifyBackupDirectory(finalDir);
    if (!postVerify.valid || !postVerify.isGoldenStock) {
      throw new Error(`合成产物复验失败：${postVerify.error ?? finalDir}`);
    }

    emit('completed', totalSteps, totalSteps, `已生成新版原厂母盘 ${backupId}`);
    return {
      backupDir: finalDir,
      manifest,
      report: toOtaInspectReport(auditReport),
    };
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    const msg = err instanceof Error ? err.message : String(err);
    emit('failed', totalSteps, totalSteps, msg);
    throw err;
  }
}
