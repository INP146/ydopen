import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  YDOPEN_DESKTOP_VERSION,
  isAbActiveSlotConfirmed,
  type BuildDerivedImageOptions,
  type DerivedImageManifest,
  type DerivedImageVerificationResult,
  type DeviceSystemOverview,
  type FlashInactiveSlotRequest,
  type HardPersistenceFlashResult,
  type HardPersistenceOptions,
  type HardPersistenceProgressEvent,
} from '../shared/ipc.js';
import {
  BOOT_SLOT_PARTITION_NAME,
  EROFS_SUPER_OFFSET,
  SLOT_PARTITION_NAME,
  type SlotSuffix,
} from '../shared/partitions.js';
import type { AdbClient } from './adbClient.js';
import {
  computeFileSha256,
  findVerifiedGoldenStockBackup,
  verifyBackupDirectory,
} from './backupService.js';
import { assertArm32ElfBinary, resolveDeviceBinaries } from './deviceBinaries.js';
import { parseErofsSuperblock, probeLiveDevice } from './deviceProbe.js';
import {
  RECOVERY_OTHER_SYSTEM_STUB_SCRIPT,
  S98_YDOPEN_AGENT_SCRIPT,
  buildYdopenReleaseMetadata,
} from './initTemplates.js';
import {
  CV1813_X8_GEN1_RECIPE,
  assertStockCompatibleWithRecipe,
  buildRootfsAnchorCheckScript,
} from './modRecipe.js';
import {
  assertWritableInactiveBootSlot,
  assertWritableInactiveSystemSlot,
} from './partitionSafety.js';
import { replaceRootShadowHash, sha512Crypt } from './sha512Crypt.js';
import { inspectFitBootBuffer } from './ydimgParser.js';

const MIN_FREE_USERDISK_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB
const FLASH_STAGE_HEADROOM_BYTES = 256 * 1024 * 1024; // 256 MiB
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

export const DerivedImageManifestSchema = z.object({
  schemaVersion: z.literal(1),
  imageId: z.string().regex(SAFE_ID_PATTERN),
  label: z.string().min(1),
  createdAt: z.string().min(1),
  createdByDesktopVersion: z.string().min(1),
  baseBackupId: z.string().min(1),
  baseBackupDir: z.string().min(1),
  hardwareModel: z.string().min(1),
  osVersion: z.string().min(1),
  recipeId: z.string().min(1),
  recipeRev: z.number().int().positive(),
  bakedAgentVersion: z.string().min(1),
  fileName: z.literal('system.erofs'),
  sizeBytes: z.number().int().positive(),
  erofsBlocks: z.number().int().positive(),
  erofsBlockSize: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

function formatImageTimestamp(date = new Date()): string {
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

/**
 * Ensures the currently running active slot is already confirmed stable in `misc`
 * (`update_engine --misc=now`) before overwriting the opposite inactive slot.
 *
 * Allows ping-pong upgrades and standby-slot sync from an already-hardened slot once confirmed,
 * while strictly blocking writes from an unconfirmed trial-boot slot or when a slot switch
 * (`--misc=other`) is pending reboot.
 */
export function assertActiveSlotConfirmedForInactiveFlash(overview: DeviceSystemOverview): void {
  const activeEntry =
    overview.activeSlot === '_a' ? overview.abState.slotA : overview.abState.slotB;
  const uninitializedStockMisc =
    !overview.activeSlotHardened &&
    !overview.abState.crcValid &&
    overview.abState.slotA.priority === 0 &&
    overview.abState.slotB.priority === 0;

  if (!uninitializedStockMisc && !isAbActiveSlotConfirmed(overview.activeSlot, overview.abState)) {
    throw new Error(
      `安全红线拦截：当前活动槽（${overview.activeSlot}）尚未完成启动固化确认（priority=${activeEntry.priority}, tries=${activeEntry.triesRemaining}, last_boot=${overview.abState.lastBoot ?? 'null'}）。请等待进入系统桌面完成固化后再刷写对侧闲置槽（${overview.inactiveSlot}），以防双槽同时失联。`,
    );
  }
}

export async function verifyDerivedImageDirectory(
  imageDir: string,
): Promise<DerivedImageVerificationResult> {
  const resolvedDir = path.resolve(imageDir);
  const manifestPath = path.join(resolvedDir, 'image-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      valid: false,
      imageDir: resolvedDir,
      manifest: null,
      error: '镜像目录中缺少 image-manifest.json',
    };
  }

  let manifest: DerivedImageManifest;
  try {
    const raw = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8')) as unknown;
    manifest = DerivedImageManifestSchema.parse(raw);
  } catch (err) {
    return {
      valid: false,
      imageDir: resolvedDir,
      manifest: null,
      error: `image-manifest.json 格式无效：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const erofsPath = path.join(resolvedDir, manifest.fileName);
  if (!fs.existsSync(erofsPath)) {
    return {
      valid: false,
      imageDir: resolvedDir,
      manifest,
      error: `缺少镜像文件 ${manifest.fileName}`,
    };
  }

  const { sha256, sizeBytes } = await computeFileSha256(erofsPath);
  if (sizeBytes !== manifest.sizeBytes) {
    return {
      valid: false,
      imageDir: resolvedDir,
      manifest,
      error: `镜像大小不匹配（期望 ${manifest.sizeBytes}，实际 ${sizeBytes}）`,
    };
  }
  if (sha256 !== manifest.sha256) {
    return {
      valid: false,
      imageDir: resolvedDir,
      manifest,
      error: '镜像文件 SHA-256 校验未通过',
    };
  }

  const fd = await fs.promises.open(erofsPath, 'r');
  try {
    const headerBuf = Buffer.alloc(128);
    const { bytesRead } = await fd.read(headerBuf, 0, 128, EROFS_SUPER_OFFSET);
    if (bytesRead < 128) {
      return {
        valid: false,
        imageDir: resolvedDir,
        manifest,
        error: '镜像文件过短，无法读取 EROFS superblock',
      };
    }
    const sb = parseErofsSuperblock(headerBuf, 0);
    if (sb.featureIncompat !== 0) {
      return {
        valid: false,
        imageDir: resolvedDir,
        manifest,
        error: `镜像包含内核 5.10 不兼容标志（0x${sb.featureIncompat.toString(16)}）`,
      };
    }
    if (
      sb.blockSize !== manifest.erofsBlockSize ||
      sb.blocks !== manifest.erofsBlocks ||
      sb.imageBytes !== manifest.sizeBytes
    ) {
      return {
        valid: false,
        imageDir: resolvedDir,
        manifest,
        error: '镜像 EROFS superblock 与 image-manifest.json 元数据不一致',
      };
    }
  } finally {
    await fd.close();
  }

  return {
    valid: true,
    imageDir: resolvedDir,
    manifest,
  };
}

export function listDerivedImages(imagesRootDir: string): DerivedImageManifest[] {
  if (!fs.existsSync(imagesRootDir)) {
    return [];
  }
  const results: DerivedImageManifest[] = [];
  for (const entry of fs.readdirSync(imagesRootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(imagesRootDir, entry.name);
    const manifestPath = path.join(dir, 'image-manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
      const manifest = DerivedImageManifestSchema.parse(raw);
      const imgStat = fs.statSync(path.join(dir, manifest.fileName));
      if (imgStat.size !== manifest.sizeBytes) {
        continue;
      }
      results.push(manifest);
    } catch {
      // Skip malformed directories without crashing discovery (data-versioning principle 6).
    }
  }
  results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return results;
}

export async function deleteDerivedImageDirectory(
  imagesRootDir: string,
  imageId: string,
): Promise<void> {
  if (!SAFE_ID_PATTERN.test(imageId) || imageId.includes('..')) {
    throw new Error(`无效的镜像标识：${imageId}`);
  }
  const resolvedRoot = path.resolve(imagesRootDir);
  const targetDir = path.resolve(resolvedRoot, imageId);
  if (path.dirname(targetDir) !== resolvedRoot) {
    throw new Error('镜像路径越界，拒绝删除');
  }
  const manifestPath = path.join(targetDir, 'image-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`未找到镜像 ${imageId} 的 image-manifest.json`);
  }
  await fs.promises.rm(targetDir, { recursive: true, force: true });
}

async function syncHostAdbKeyOnDevice(
  adb: AdbClient,
  serial: string,
  hostAdbPublicKeyLine: string,
): Promise<void> {
  const normalized = hostAdbPublicKeyLine.trim();
  if (!normalized) return;
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-adbkey-'));
  const localKeyFile = path.join(tmpDir, 'adbkey.pub');
  const remoteTmpKey = '/tmp/.ydopen-host-adbkey.pub';
  try {
    await fs.promises.writeFile(localKeyFile, `${normalized}\n`, { encoding: 'utf8', mode: 0o600 });
    await adb.push(serial, localKeyFile, remoteTmpKey, 15_000);
    await adb.shell(
      serial,
      [
        'set -e',
        'mkdir -p /userdisk/ydopen/config/adb',
        'chmod 700 /userdisk/ydopen/config/adb',
        'TARGET=/userdisk/ydopen/config/adb/adb_keys',
        'touch "$TARGET"',
        'chmod 600 "$TARGET"',
        `KEY_BODY=$(awk '{print $1; exit}' "${remoteTmpKey}")`,
        `if [ -n "$KEY_BODY" ] && ! grep -Fq "$KEY_BODY" "$TARGET"; then cat "${remoteTmpKey}" >>"$TARGET"; fi`,
        `rm -f "${remoteTmpKey}"`,
      ].join('\n'),
      15_000,
    );
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function deployMutableYdopenRuntime(params: {
  adb: AdbClient;
  serial: string;
  ydopenAgentPath: string;
  ydopenAdbdPath?: string;
  hostAdbPublicKeyLine?: string;
  mkfsErofsPath?: string;
}): Promise<string> {
  const { adb, serial, ydopenAgentPath, ydopenAdbdPath, hostAdbPublicKeyLine, mkfsErofsPath } =
    params;
  await adb.shell(
    serial,
    [
      'set -e',
      'mkdir -p /userdisk/ydopen/bin /userdisk/ydopen/config/ssh /userdisk/ydopen/config/usb /userdisk/ydopen/config/adb /userdisk/ydopen/logs /userdisk/ydopen/stage',
      'chmod 700 /userdisk/ydopen/config/ssh /userdisk/ydopen/config/usb /userdisk/ydopen/config/adb',
      'if [ ! -f /userdisk/ydopen/config/ssh/autostart ]; then echo "1" >/userdisk/ydopen/config/ssh/autostart; fi',
      'if [ ! -f /userdisk/ydopen/config/usb/adb_autostart ]; then echo "1" >/userdisk/ydopen/config/usb/adb_autostart; fi',
    ].join('\n'),
    30_000,
  );

  if (hostAdbPublicKeyLine) {
    await syncHostAdbKeyOnDevice(adb, serial, hostAdbPublicKeyLine);
  }
  if (mkfsErofsPath) {
    await adb.push(serial, mkfsErofsPath, '/userdisk/ydopen/bin/mkfs.erofs', 60_000);
  }
  if (ydopenAdbdPath) {
    await adb.push(serial, ydopenAdbdPath, '/userdisk/ydopen/bin/ydopen-adbd.new', 60_000);
    await adb.shell(
      serial,
      'chmod 755 /userdisk/ydopen/bin/ydopen-adbd.new && /userdisk/ydopen/bin/ydopen-adbd.new --version >/dev/null && mv /userdisk/ydopen/bin/ydopen-adbd.new /userdisk/ydopen/bin/ydopen-adbd',
      15_000,
    );
  }
  await adb.push(serial, ydopenAgentPath, '/userdisk/ydopen/bin/ydopen-agent.new', 60_000);
  const chmodTargets = mkfsErofsPath
    ? '/userdisk/ydopen/bin/mkfs.erofs /userdisk/ydopen/bin/ydopen-agent.new'
    : '/userdisk/ydopen/bin/ydopen-agent.new';
  const verOut = await adb.shell(
    serial,
    `chmod 755 ${chmodTargets} && mv /userdisk/ydopen/bin/ydopen-agent.new /userdisk/ydopen/bin/ydopen-agent && /userdisk/ydopen/bin/ydopen-agent --version`,
    10_000,
  );
  return verOut.trim().match(/^ydopen-agent\s+(\S+)/)?.[1] ?? '0.1.0';
}

export interface BuildDerivedModImageParams {
  adb: AdbClient;
  serial: string;
  goldenBackupDir: string | null;
  imagesRootDir: string;
  options: BuildDerivedImageOptions;
  /** 写入只读槽 `/etc/ydopen/adb_keys` 的救援公钥；缺失时拒绝制作镜像。 */
  hostAdbPublicKeyLine: string;
  customDeviceBinsDir?: string;
  onProgress?: (event: HardPersistenceProgressEvent) => void;
}

/**
 * Purely derives a minimal-trampoline modded `system.erofs` image from a verified Golden Stock backup
 * (never copying or stacking patches onto a live running slot) and stores it permanently under
 * `$YDOPEN_HOME/images/<imageId>/` (`system.erofs` + `image-manifest.json`).
 */
export async function buildDerivedModImage(
  params: BuildDerivedModImageParams,
): Promise<DerivedImageManifest> {
  const {
    adb,
    serial,
    goldenBackupDir,
    imagesRootDir,
    options,
    hostAdbPublicKeyLine,
    customDeviceBinsDir,
    onProgress,
  } = params;
  const totalSteps = 6;
  let currentStep = 1;
  const emit = (
    phase: HardPersistenceProgressEvent['phase'],
    stepIndex: number,
    message: string,
  ) => {
    currentStep = stepIndex;
    onProgress?.({ phase, stepIndex, totalSteps, message });
  };

  let scratch: string | null = null;
  let createdImageDir: string | null = null;
  let imagePersisted = false;
  let stageTouched = false;

  const cleanupStageDevice = async () => {
    if (!stageTouched) return;
    await adb
      .shell(
        serial,
        [
          'umount /userdisk/ydopen/stage/src 2>/dev/null || true',
          'umount /userdisk/ydopen/stage/mnt 2>/dev/null || true',
          'rm -rf /userdisk/ydopen/stage/src /userdisk/ydopen/stage/rootfs /userdisk/ydopen/stage/mnt /userdisk/ydopen/stage/new-system.erofs /userdisk/ydopen/stage/stock-base.erofs',
        ].join('\n'),
        60_000,
      )
      .catch(() => undefined);
  };

  try {
    // 1. Preflight & Golden Stock Verification
    const rescueAdbKeyLine = hostAdbPublicKeyLine.trim();
    const rescueAdbKeyBody = rescueAdbKeyLine.split(/\s+/)[0] ?? '';
    if (/[\r\n]/.test(rescueAdbKeyLine) || !/^[A-Za-z0-9+/]{128,}={0,2}$/.test(rescueAdbKeyBody)) {
      throw new Error('本机 ADB 公钥缺失或格式无效，无法写入只读救援公钥，已中止制作镜像。');
    }

    emit('preflight', 1, '正在校验本地原厂全量母盘 SHA-256…');
    const resolvedGoldenDir = options.goldenBackupDir?.trim() || goldenBackupDir?.trim() || '';
    if (!resolvedGoldenDir) {
      throw new Error('安全红线拦截：尚未完成或指定原厂全量母盘备份，无法派生制作魔改系统镜像。');
    }

    const backupCheck = await verifyBackupDirectory(resolvedGoldenDir);
    if (!backupCheck.valid || !backupCheck.manifest) {
      throw new Error(`安全红线拦截：原厂母盘备份校验未通过（${backupCheck.error ?? '未知原因'}）`);
    }
    if (!backupCheck.isGoldenStock) {
      throw new Error(
        '安全红线拦截：所选备份不是完整的纯净原厂全量母盘（必须来自未魔改原厂系统并包含全部 12 个引导参数分区与 system.erofs）。',
      );
    }

    const stockEntry = backupCheck.manifest.entries.find((e) => e.role === 'active-system');
    if (!stockEntry) {
      throw new Error('母盘备份清单中缺少原厂系统槽镜像（active-system）');
    }
    const localStockImg = path.join(backupCheck.backupDir, stockEntry.fileName);

    const recipe = CV1813_X8_GEN1_RECIPE;
    assertStockCompatibleWithRecipe(recipe, {
      hardwareModel: backupCheck.manifest.hardwareModel,
      osVersion: backupCheck.manifest.osVersion,
    });

    if (!options.rootPassword) {
      throw new Error('root 密码不能为空');
    }
    const rootPasswordHash = sha512Crypt(options.rootPassword);
    const deviceBins = resolveDeviceBinaries(customDeviceBinsDir);

    const identity = await adb.identity(serial);
    if (!identity.includes('uid=0(root)')) {
      throw new Error('借设备内核打包派生镜像前需要先具备 root 权限。');
    }
    const { overview } = await probeLiveDevice(adb, serial);
    if (overview.freeUserdiskBytes < MIN_FREE_USERDISK_BYTES) {
      throw new Error(
        `/userdisk 可用空间不足 4 GiB（当前 ${(overview.freeUserdiskBytes / (1024 ** 3)).toFixed(2)} GiB），无法暂存解包母盘`,
      );
    }

    // 2. Deploy mkfs.erofs, ydopen-agent & stage pristine Golden Stock system.erofs
    stageTouched = true;
    await cleanupStageDevice();
    emit('deploy-bins', 2, '正在向设备暂存区推送静态 mkfs.erofs、ydopen-agent 与纯净原厂母盘镜像…');
    const bakedAgentVersion = await deployMutableYdopenRuntime({
      adb,
      serial,
      ydopenAgentPath: deviceBins.ydopenAgentPath,
      ydopenAdbdPath: deviceBins.ydopenAdbdPath,
      hostAdbPublicKeyLine,
      mkfsErofsPath: deviceBins.mkfsErofsPath,
    });
    await adb.push(serial, localStockImg, '/userdisk/ydopen/stage/stock-base.erofs', 600_000);

    // 3. Verify staged stock SHA-256, loop-mount & run strict unhardened anchor self-check, then copy & free stock-base.erofs
    emit('copy-rootfs', 3, '正在挂载原厂母盘镜像、校验系统锚点并展开根文件系统…');
    const unpackOut = await adb.shell(
      serial,
      [
        'set -e',
        'STAGE=/userdisk/ydopen/stage',
        'mkdir -p "$STAGE/src" "$STAGE/rootfs" "$STAGE/mnt"',
        'sha256sum "$STAGE/stock-base.erofs"',
        'mount -t erofs -o loop,ro "$STAGE/stock-base.erofs" "$STAGE/src"',
        buildRootfsAnchorCheckScript('/userdisk/ydopen/stage/src', recipe, {
          allowAlreadyHardened: false,
        }),
        'cp -a "$STAGE/src/." "$STAGE/rootfs/"',
        'umount "$STAGE/src"',
        'rm -f "$STAGE/stock-base.erofs"',
      ].join('\n'),
      300_000,
    );
    const stagedStockSha =
      unpackOut.match(/([0-9a-fA-F]{64})\s+\S*stock-base\.erofs/)?.[1]?.toLowerCase() ?? '';
    if (stagedStockSha !== stockEntry.sha256) {
      throw new Error(
        `设备端暂存母盘 SHA-256 校验失败（期望 ${stockEntry.sha256}，实际 ${stagedStockSha || '空'}）`,
      );
    }

    // 4. Apply pure minimal ModRecipe patches onto pristine stock rootfs
    scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-derive-'));
    emit(
      'patch-rootfs',
      4,
      `正在打入极简只读引导跳板配方（${recipe.recipeId} r${recipe.recipeRev}）…`,
    );

    const localShadow = path.join(scratch, 'shadow');
    await adb.pull(serial, '/userdisk/ydopen/stage/rootfs/etc/shadow', localShadow, 15_000);
    const rawShadow = await fs.promises.readFile(localShadow, 'utf8');
    const patchedShadow = replaceRootShadowHash(rawShadow, rootPasswordHash);
    await fs.promises.writeFile(localShadow, patchedShadow, { encoding: 'utf8', mode: 0o600 });
    await adb.push(serial, localShadow, '/userdisk/ydopen/stage/rootfs/etc/shadow', 15_000);

    const baseBackupId =
      backupCheck.manifest.backupId?.trim() || path.basename(backupCheck.backupDir);
    const builtAtIso = new Date().toISOString();
    const localAgentInit = path.join(scratch, 'S98ydopen-agent');
    const localRelease = path.join(scratch, 'ydopen-release');
    const localRecoveryStub = path.join(scratch, 'recovery_other_system.stub');
    await fs.promises.writeFile(localAgentInit, S98_YDOPEN_AGENT_SCRIPT, 'utf8');
    await fs.promises.writeFile(localRecoveryStub, RECOVERY_OTHER_SYSTEM_STUB_SCRIPT, 'utf8');
    await fs.promises.writeFile(
      localRelease,
      buildYdopenReleaseMetadata({
        recipeId: recipe.recipeId,
        recipeRev: recipe.recipeRev,
        osVersion: backupCheck.manifest.osVersion,
        baseBackupId,
        bakedAgentVersion,
        builtAtIso,
      }),
      'utf8',
    );

    await adb.push(
      serial,
      localAgentInit,
      '/userdisk/ydopen/stage/rootfs/etc/init.d/S98ydopen-agent',
      15_000,
    );
    await adb.push(
      serial,
      localRelease,
      '/userdisk/ydopen/stage/rootfs/etc/ydopen-release',
      15_000,
    );
    await adb.push(
      serial,
      localRecoveryStub,
      '/userdisk/ydopen/stage/rootfs/usr/bin/recovery_other_system.ydopen-stub',
      15_000,
    );

    const localRoAdbKeys = path.join(scratch, 'adb_keys');
    await fs.promises.writeFile(localRoAdbKeys, `${rescueAdbKeyLine}\n`, 'utf8');
    await adb.shell(serial, 'mkdir -p /userdisk/ydopen/stage/rootfs/etc/ydopen', 10_000);
    await adb.push(
      serial,
      localRoAdbKeys,
      '/userdisk/ydopen/stage/rootfs/etc/ydopen/adb_keys',
      15_000,
    );

    await adb.shell(
      serial,
      [
        'set -e',
        'R=/userdisk/ydopen/stage/rootfs',
        'cp /userdisk/ydopen/bin/ydopen-agent "$R/usr/bin/ydopen-agent"',
        'cp /userdisk/ydopen/bin/ydopen-adbd "$R/usr/bin/ydopen-adbd"',
        'chown 0:0 "$R/etc/ydopen" "$R/etc/ydopen/adb_keys"',
        'chmod 755 "$R/etc/ydopen"',
        'chmod 644 "$R/etc/ydopen/adb_keys"',
        'mv "$R/usr/bin/runOtaMgr" "$R/usr/bin/runOtaMgr.orig"',
        'if [ -e "$R/usr/bin/recovery_other_system" ]; then',
        '  mv "$R/usr/bin/recovery_other_system" "$R/usr/bin/recovery_other_system.orig"',
        '  mv "$R/usr/bin/recovery_other_system.ydopen-stub" "$R/usr/bin/recovery_other_system"',
        '  chown 0:0 "$R/usr/bin/recovery_other_system" "$R/usr/bin/recovery_other_system.orig"',
        '  chmod 755 "$R/usr/bin/recovery_other_system"',
        '  chmod 644 "$R/usr/bin/recovery_other_system.orig"',
        '  sh -n "$R/usr/bin/recovery_other_system"',
        'else',
        '  rm -f "$R/usr/bin/recovery_other_system.ydopen-stub"',
        'fi',
        'chown 0:0 "$R/etc/shadow" "$R/usr/bin/ydopen-agent" "$R/usr/bin/ydopen-adbd" "$R/usr/bin/runOtaMgr.orig" "$R/etc/init.d/S98ydopen-agent" "$R/etc/ydopen-release"',
        'chmod 600 "$R/etc/shadow"',
        'chmod 755 "$R/usr/bin/ydopen-agent" "$R/usr/bin/ydopen-adbd" "$R/etc/init.d/S98ydopen-agent"',
        'chmod 644 "$R/usr/bin/runOtaMgr.orig" "$R/etc/ydopen-release"',
        'sh -n "$R/etc/init.d/S98ydopen-agent"',
        'test ! -e "$R/usr/bin/runOtaMgr"',
        'test -f "$R/usr/bin/runOtaMgr.orig"',
      ].join('\n'),
      30_000,
    );

    // 5. Pack EROFS & loop-mount self-check
    emit('pack-erofs', 5, '正在设备上执行 mkfs.erofs 打包新镜像并执行回环挂载自检…');
    await adb.shell(
      serial,
      [
        'set -e',
        '/userdisk/ydopen/bin/mkfs.erofs /userdisk/ydopen/stage/new-system.erofs /userdisk/ydopen/stage/rootfs >/userdisk/ydopen/logs/mkfs-erofs.log 2>&1',
        'rm -rf /userdisk/ydopen/stage/rootfs',
      ].join('\n'),
      300_000,
    );

    const localNewSb = path.join(scratch, 'new-sb.bin');
    await adb.shell(
      serial,
      'mkdir -p /run/ydopen && dd if=/userdisk/ydopen/stage/new-system.erofs of=/run/ydopen/new-sb.bin bs=4096 count=1 2>/dev/null',
      10_000,
    );
    await adb.pull(serial, '/run/ydopen/new-sb.bin', localNewSb, 10_000);
    await adb.shell(serial, 'rm -f /run/ydopen/new-sb.bin', 5_000);

    const newSb = parseErofsSuperblock(await fs.promises.readFile(localNewSb), EROFS_SUPER_OFFSET);
    if (newSb.featureIncompat !== 0) {
      throw new Error(
        `新 EROFS 镜像包含内核 5.10 不兼容标志（feature_incompat=0x${newSb.featureIncompat.toString(16)}）`,
      );
    }
    if (newSb.blockSize !== 4096) {
      throw new Error(`新 EROFS 块大小异常（期望 4096，实际 ${newSb.blockSize}）`);
    }

    const validateOut = await adb.shell(
      serial,
      [
        'set -e',
        'STAGE=/userdisk/ydopen/stage',
        'ACTUAL_SIZE=$(wc -c <"$STAGE/new-system.erofs" | tr -d " ")',
        'echo "ACTUAL_SIZE=$ACTUAL_SIZE"',
        'mount -t erofs -o loop,ro "$STAGE/new-system.erofs" "$STAGE/mnt"',
        'test -f "$STAGE/mnt/etc/ydopen-release"',
        `grep -Fq 'recipe_id=${recipe.recipeId}' "$STAGE/mnt/etc/ydopen-release"`,
        'test ! -e "$STAGE/mnt/etc/init.d/S98ydopen-sshd"',
        'test ! -e "$STAGE/mnt/etc/ydopen/sshd_config.fallback"',
        'test -x "$STAGE/mnt/usr/bin/ydopen-agent"',
        '"$STAGE/mnt/usr/bin/ydopen-agent" --version >/dev/null',
        'test -x "$STAGE/mnt/usr/bin/ydopen-adbd"',
        '"$STAGE/mnt/usr/bin/ydopen-adbd" --version >/dev/null',
        'test -x "$STAGE/mnt/etc/init.d/S98ydopen-agent"',
        'test ! -e "$STAGE/mnt/usr/bin/runOtaMgr"',
        'test -f "$STAGE/mnt/usr/bin/runOtaMgr.orig"',
        'if [ -f "$STAGE/mnt/usr/bin/recovery_other_system.orig" ]; then',
        '  test -x "$STAGE/mnt/usr/bin/recovery_other_system"',
        '  grep -Fq \'Ydopen:\' "$STAGE/mnt/usr/bin/recovery_other_system"',
        'fi',
        'grep -Fq \'root:$6$\' "$STAGE/mnt/etc/shadow"',
        `grep -Fq '${rescueAdbKeyBody}' "$STAGE/mnt/etc/ydopen/adb_keys"`,
        'umount "$STAGE/mnt"',
        'sha256sum "$STAGE/new-system.erofs"',
      ].join('\n'),
      120_000,
    );

    const sizeMatch = validateOut.match(/ACTUAL_SIZE=(\d+)/);
    const actualSize = sizeMatch?.[1] ? Number.parseInt(sizeMatch[1], 10) : 0;
    if (actualSize !== newSb.imageBytes) {
      throw new Error(`新 EROFS 文件长度（${actualSize}）与 superblock（${newSb.imageBytes}）不一致`);
    }
    const shaMatch = validateOut.match(/([0-9a-fA-F]{64})\s+\S*new-system\.erofs/);
    if (!shaMatch?.[1]) {
      throw new Error('无法读取新 EROFS 镜像在设备端的 SHA-256');
    }
    const expectedSha256 = shaMatch[1].toLowerCase();

    // 6. Pull built system.erofs back to `$YDOPEN_HOME/images/<imageId>/` & verify host SHA-256
    const osSlug = backupCheck.manifest.osVersion.replace(/[^a-zA-Z0-9._-]/g, '_');
    const imageId = `mod-${osSlug}-${recipe.recipeId}-r${recipe.recipeRev}-${formatImageTimestamp()}`;
    createdImageDir = path.join(path.resolve(imagesRootDir), imageId);
    await fs.promises.mkdir(createdImageDir, { recursive: true });

    const localErofsDest = path.join(createdImageDir, 'system.erofs');
    emit(
      'pull-derived-image',
      6,
      `正在将派生好的魔改系统镜像拉回电脑镜像库（${(newSb.imageBytes / (1024 ** 3)).toFixed(2)} GiB）…`,
    );
    await adb.pull(serial, '/userdisk/ydopen/stage/new-system.erofs', localErofsDest, 600_000);

    const hostDigest = await computeFileSha256(localErofsDest);
    if (hostDigest.sizeBytes !== newSb.imageBytes || hostDigest.sha256 !== expectedSha256) {
      throw new Error(
        `魔改系统镜像拉回电脑后 SHA-256 校验不一致（期望 ${expectedSha256}，实际 ${hostDigest.sha256}）`,
      );
    }

    const manifest: DerivedImageManifest = {
      schemaVersion: 1,
      imageId,
      label:
        options.label?.trim() ||
        `OS ${backupCheck.manifest.osVersion} · ${recipe.recipeId} r${recipe.recipeRev}`,
      createdAt: builtAtIso,
      createdByDesktopVersion: YDOPEN_DESKTOP_VERSION,
      baseBackupId,
      baseBackupDir: backupCheck.backupDir,
      hardwareModel: backupCheck.manifest.hardwareModel,
      osVersion: backupCheck.manifest.osVersion,
      recipeId: recipe.recipeId,
      recipeRev: recipe.recipeRev,
      bakedAgentVersion,
      fileName: 'system.erofs',
      sizeBytes: newSb.imageBytes,
      erofsBlocks: newSb.blocks,
      erofsBlockSize: newSb.blockSize,
      sha256: expectedSha256,
    };

    const manifestPath = path.join(createdImageDir, 'image-manifest.json');
    const tmpManifestPath = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
    await fs.promises.writeFile(tmpManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await fs.promises.rename(tmpManifestPath, manifestPath);
    imagePersisted = true;

    emit('completed', 6, `魔改系统镜像 ${imageId} 已落盘保存至本地镜像库，可随时直刷任意槽位！`);
    return manifest;
  } catch (err) {
    emit('failed', currentStep, err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    await cleanupStageDevice();
    if (scratch) {
      await fs.promises.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
    if (createdImageDir && !imagePersisted) {
      await fs.promises
        .rm(createdImageDir, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }
}

export interface FlashSystemImageParams {
  adb: AdbClient;
  serial: string;
  imagesRootDir: string;
  backupsRootDir: string;
  preferredGoldenBackupDir?: string | null;
  request: FlashInactiveSlotRequest;
  hostAdbPublicKeyLine?: string;
  customDeviceBinsDir?: string;
  onProgress?: (event: HardPersistenceProgressEvent) => void;
}

/**
 * Unified inactive-slot flasher: writes ANY verified local EROFS image (a derived mod image
 * from `$YDOPEN_HOME/images/<id>/` or a Golden Stock backup's `system.erofs`) into the currently
 * INACTIVE A/B slot, clears Linux page cache to verify physical eMMC readback SHA-256, and
 * executes either:
 * - `'switch-and-reboot'` (`update_engine --misc=other` + reboot; Youdao `close_logo` auto-runs `--misc=now`)
 * - `'sync-standby-only'` (1:1 standby slot mirror with zero `misc` change and no reboot)
 */
export async function flashSystemImageToInactiveSlot(
  params: FlashSystemImageParams,
): Promise<HardPersistenceFlashResult> {
  const {
    adb,
    serial,
    imagesRootDir,
    backupsRootDir,
    preferredGoldenBackupDir,
    request,
    hostAdbPublicKeyLine,
    customDeviceBinsDir,
    onProgress,
  } = params;
  const shouldSwitch = request.postFlashAction === 'switch-and-reboot';
  const totalSteps = shouldSwitch ? 6 : 5;
  let currentStep = 1;
  const emit = (
    phase: HardPersistenceProgressEvent['phase'],
    stepIndex: number,
    message: string,
  ) => {
    currentStep = stepIndex;
    onProgress?.({ phase, stepIndex, totalSteps, message });
  };

  const remoteStageImg = '/userdisk/ydopen/stage/flash-target.erofs';
  let stageTouched = false;
  const cleanupStageDevice = async () => {
    if (!stageTouched) return;
    await adb
      .shell(
        serial,
        [
          'umount /userdisk/ydopen/stage/mnt 2>/dev/null || true',
          `rm -rf /userdisk/ydopen/stage/mnt ${remoteStageImg}`,
        ].join('\n'),
        30_000,
      )
      .catch(() => undefined);
  };

  try {
    // 1. Preflight: root check, live device probe, active-slot misc confirmation, mandatory Golden Stock gate, and source image SHA-256 check
    emit('preflight', 1, '正在核验设备槽位固化状态、原厂母盘门禁与待刷镜像 SHA-256…');
    const identity = await adb.identity(serial);
    if (!identity.includes('uid=0(root)')) {
      throw new Error('刷写闲置系统槽前需要先具备 root 权限。');
    }

    const { overview, partitionTable } = await probeLiveDevice(adb, serial);
    assertActiveSlotConfirmedForInactiveFlash(overview);

    const targetPartitionName = SLOT_PARTITION_NAME[overview.inactiveSlot];
    const targetPart = assertWritableInactiveSystemSlot({
      targetPartitionName,
      targetDevicePath: overview.inactiveRootDev,
      activeSlot: overview.activeSlot,
      activeRootDev: overview.activeRootDev,
      partitionTable,
    });

    // Mandatory Golden Stock gate: never allow flashing a genuine stock pen (or any pen) unless a
    // verified Golden Stock backup matching this hardwareModel exists locally on the computer!
    const directGoldenDir =
      request.source.kind === 'golden-stock' ? request.source.backupDir : preferredGoldenBackupDir;
    const goldenGate = await findVerifiedGoldenStockBackup({
      backupsRootDir,
      preferredBackupDir: directGoldenDir,
      hardwareModel: overview.hardwareModel,
    });
    if (!goldenGate) {
      // Check if preferred backup existed for a DIFFERENT hardwareModel to give a precise error message.
      if (directGoldenDir) {
        const rawCheck = await verifyBackupDirectory(directGoldenDir);
        if (rawCheck.valid && rawCheck.manifest && rawCheck.manifest.hardwareModel !== overview.hardwareModel) {
          throw new Error(
            `硬件板型不匹配（备份为 ${rawCheck.manifest.hardwareModel}，当前设备为 ${overview.hardwareModel}），拒绝刷写。`,
          );
        }
      }
      throw new Error(
        '安全红线拦截：本地尚未找到与当前设备匹配且通过 SHA-256 校验的「原厂全量母盘备份」，拒绝刷写系统槽。',
      );
    }

    let localImagePath: string;
    let expectedSha256: string;
    let expectedBytes: number;
    let erofsBlocks: number;
    let expectHardenedImage: boolean;
    let sourceSlotForReport: SlotSuffix = overview.activeSlot;
    let imageId: string | undefined;
    let sourceStockBackupDirForBoot: string | null = null;

    if (request.source.kind === 'derived-image') {
      if (!SAFE_ID_PATTERN.test(request.source.imageId)) {
        throw new Error(`无效的镜像标识：${request.source.imageId}`);
      }
      const imageCheck = await verifyDerivedImageDirectory(
        path.join(path.resolve(imagesRootDir), request.source.imageId),
      );
      if (!imageCheck.valid || !imageCheck.manifest) {
        throw new Error(`待刷魔改镜像校验未通过：${imageCheck.error ?? '未知原因'}`);
      }
      if (imageCheck.manifest.hardwareModel !== overview.hardwareModel) {
        throw new Error(
          `硬件板型不匹配（镜像为 ${imageCheck.manifest.hardwareModel}，当前设备为 ${overview.hardwareModel}），拒绝刷写。`,
        );
      }
      localImagePath = path.join(imageCheck.imageDir, imageCheck.manifest.fileName);
      expectedSha256 = imageCheck.manifest.sha256;
      expectedBytes = imageCheck.manifest.sizeBytes;
      erofsBlocks = imageCheck.manifest.erofsBlocks;
      expectHardenedImage = true;
      imageId = imageCheck.manifest.imageId;
      sourceStockBackupDirForBoot = imageCheck.manifest.baseBackupDir;
    } else {
      const stockCheck = await verifyBackupDirectory(request.source.backupDir);
      if (!stockCheck.valid || !stockCheck.manifest || !stockCheck.isGoldenStock) {
        throw new Error(
          `待刷原厂母盘校验未通过：${stockCheck.error ?? '所选目录不是完整的原厂全量母盘'}`,
        );
      }
      if (stockCheck.manifest.hardwareModel !== overview.hardwareModel) {
        throw new Error(
          `硬件板型不匹配（母盘为 ${stockCheck.manifest.hardwareModel}，当前设备为 ${overview.hardwareModel}），拒绝刷写。`,
        );
      }
      const stockEntry = stockCheck.manifest.entries.find((e) => e.role === 'active-system');
      if (!stockEntry) {
        throw new Error('母盘备份清单中缺少原厂系统槽镜像（active-system）');
      }
      localImagePath = path.join(stockCheck.backupDir, stockEntry.fileName);
      const headerBuf = Buffer.alloc(128);
      const fd = await fs.promises.open(localImagePath, 'r');
      try {
        await fd.read(headerBuf, 0, 128, EROFS_SUPER_OFFSET);
      } finally {
        await fd.close();
      }
      const sb = parseErofsSuperblock(headerBuf, 0);
      expectedSha256 = stockEntry.sha256;
      expectedBytes = stockEntry.sizeBytes;
      erofsBlocks = sb.blocks;
      expectHardenedImage = false;
      sourceSlotForReport = stockCheck.manifest.activeSlot;
      sourceStockBackupDirForBoot = stockCheck.backupDir;
    }

    if (expectedBytes >= targetPart.sizeBytes) {
      throw new Error(
        `镜像体积（${expectedBytes}）超出目标闲置槽容量（${targetPart.sizeBytes}），拒绝刷写`,
      );
    }
    if (overview.freeUserdiskBytes < expectedBytes + FLASH_STAGE_HEADROOM_BYTES) {
      throw new Error(
        `/userdisk 可用空间不足，至少需要 ${((expectedBytes + FLASH_STAGE_HEADROOM_BYTES) / (1024 ** 3)).toFixed(2)} GiB 暂存待刷镜像`,
      );
    }

    // 2. Deploy runtime /userdisk/ydopen/ agent (for derived mod images) & push ready-made .erofs image
    stageTouched = true;
    await cleanupStageDevice();
    if (expectHardenedImage) {
      const deviceBins = resolveDeviceBinaries(customDeviceBinsDir);
      await deployMutableYdopenRuntime({
        adb,
        serial,
        ydopenAgentPath: deviceBins.ydopenAgentPath,
        ydopenAdbdPath: deviceBins.ydopenAdbdPath,
        hostAdbPublicKeyLine,
      });
    }
    emit(
      'push-stock-image',
      2,
      `正在推送现成系统镜像（${(expectedBytes / (1024 ** 3)).toFixed(2)} GiB）至设备暂存区…`,
    );
    await adb.shell(serial, 'mkdir -p /userdisk/ydopen/stage/mnt', 10_000);
    await adb.push(serial, localImagePath, remoteStageImg, 600_000);

    // 3. Device-side SHA-256 & loop-mount sanity check
    emit('validate-erofs', 3, '正在核验设备端暂存镜像 SHA-256 并执行回环挂载自检…');
    const mountAssertions = expectHardenedImage
      ? [
          'test -f "$STAGE/mnt/etc/ydopen-release"',
          'test -x "$STAGE/mnt/usr/bin/ydopen-agent"',
          '"$STAGE/mnt/usr/bin/ydopen-agent" --version >/dev/null',
          'test -x "$STAGE/mnt/etc/init.d/S98ydopen-agent"',
        ]
      : [
          'test ! -f "$STAGE/mnt/etc/ydopen-release"',
          'test ! -f "$STAGE/mnt/etc/init.d/S98ydopen-agent"',
          'test -e "$STAGE/mnt/sbin/init"',
        ];

    const validateOut = await adb.shell(
      serial,
      [
        'set -e',
        'STAGE=/userdisk/ydopen/stage',
        `ACTUAL_SIZE=$(wc -c <"${remoteStageImg}" | tr -d " ")`,
        'echo "ACTUAL_SIZE=$ACTUAL_SIZE"',
        `mount -t erofs -o loop,ro "${remoteStageImg}" "$STAGE/mnt"`,
        ...mountAssertions,
        'umount "$STAGE/mnt"',
        `sha256sum "${remoteStageImg}"`,
      ].join('\n'),
      180_000,
    );

    const sizeMatch = validateOut.match(/ACTUAL_SIZE=(\d+)/);
    const actualSize = sizeMatch?.[1] ? Number.parseInt(sizeMatch[1], 10) : 0;
    if (actualSize !== expectedBytes) {
      throw new Error(`设备端暂存镜像长度不匹配（期望 ${expectedBytes}，实际 ${actualSize}）`);
    }
    const stagedSha =
      validateOut.match(/([0-9a-fA-F]{64})\s+\S*flash-target\.erofs/)?.[1]?.toLowerCase() ?? '';
    if (stagedSha !== expectedSha256) {
      throw new Error(
        `设备端暂存镜像 SHA-256 校验失败（期望 ${expectedSha256}，实际 ${stagedSha || '空'}）`,
      );
    }

    // 4. Re-assert inactive-slot safety redline & write block device
    assertWritableInactiveSystemSlot({
      targetPartitionName,
      targetDevicePath: targetPart.devicePath,
      activeSlot: overview.activeSlot,
      activeRootDev: overview.activeRootDev,
      partitionTable,
    });

    emit(
      'flash-slot',
      4,
      `正在将镜像写入闲置槽 ${overview.inactiveSlot}（${targetPart.devicePath}，当前活动槽 ${overview.activeSlot} 保持不动）…`,
    );
    await adb.shell(
      serial,
      [
        'set -e',
        `dd if=${remoteStageImg} of=${targetPart.devicePath} bs=4096 count=${erofsBlocks}`,
        'sync',
        `rm -f ${remoteStageImg}`,
      ].join('\n'),
      300_000,
    );

    // 5. Drop Linux page cache & verify physical flash readback SHA-256
    emit(
      'verify-readback',
      5,
      `正在清空页缓存并从 ${targetPart.devicePath} 回读校验物理闪存 SHA-256…`,
    );
    const readbackOut = await adb.shell(
      serial,
      [
        'set -e',
        'echo 3 >/proc/sys/vm/drop_caches 2>/dev/null || true',
        `dd if=${targetPart.devicePath} bs=4096 count=${erofsBlocks} 2>/dev/null | sha256sum`,
      ].join('\n'),
      240_000,
    );
    const readbackSha256 = readbackOut.match(/([0-9a-fA-F]{64})/)?.[1]?.toLowerCase() ?? '';
    if (readbackSha256 !== expectedSha256) {
      throw new Error(
        `闲置槽物理闪存回读 SHA-256 校验失败（期望 ${expectedSha256}，回读 ${readbackSha256 || '空'}），已中止切槽！`,
      );
    }

    // 5b. Symmetric inactive A/B boot partition sync (covers both OTA upgrades and stock rollbacks):
    // compares the source golden-stock boot image against the live inactive boot slot and writes
    // only when their SHA-256 digests differ, under full FIT & inactive-boot safety gates.
    let bootSynced: HardPersistenceFlashResult['bootSynced'];
    if (request.syncInactiveBoot !== false && sourceStockBackupDirForBoot) {
      const stockForBoot = await verifyBackupDirectory(sourceStockBackupDirForBoot).catch(
        () => null,
      );
      if (stockForBoot?.valid && stockForBoot.manifest) {
        const targetBootName = BOOT_SLOT_PARTITION_NAME[overview.inactiveSlot];
        const bootEntry = stockForBoot.manifest.entries.find((e) => e.name === targetBootName);
        const bootPart = partitionTable.get(targetBootName);
        if (bootEntry && bootPart) {
          const currentBootShaOut = await adb.shell(
            serial,
            [
              'set -e',
              'echo 3 >/proc/sys/vm/drop_caches 2>/dev/null || true',
              `head -c ${bootEntry.sizeBytes} "${bootPart.devicePath}" | sha256sum`,
            ].join('\n'),
            60_000,
          );
          const currentBootSha =
            currentBootShaOut.match(/([0-9a-fA-F]{64})/)?.[1]?.toLowerCase() ?? '';
          const isOtaUpdatedBoot = stockForBoot.manifest.otaSource?.hasUpdatedBootImage === true;
          const needsBootSync = isOtaUpdatedBoot
            ? currentBootSha !== bootEntry.sha256
            : currentBootSha.length === 64 && currentBootSha !== bootEntry.sha256;

          if (needsBootSync) {
            const localBootPath = path.join(stockForBoot.backupDir, bootEntry.fileName);
            const bootBuf = await fs.promises.readFile(localBootPath);
            const fitCheck = inspectFitBootBuffer(bootBuf);
            if (!fitCheck.validFdtMagic || fitCheck.hasSignatureNode || fitCheck.hasVerityKeyword) {
              throw new Error(
                `安全红线拦截：待同步内核 ${bootEntry.fileName} FIT 安全核验未通过，拒绝写入 ${targetBootName}`,
              );
            }
            assertWritableInactiveBootSlot({
              targetPartitionName: targetBootName,
              targetDevicePath: bootPart.devicePath,
              activeSlot: overview.activeSlot,
              activeRootDev: overview.activeRootDev,
              bootImageBytes: bootEntry.sizeBytes,
              partitionTable,
            });

            const remoteStageBoot = '/userdisk/ydopen/stage/flash-boot.img';
            emit(
              'flash-slot',
              5,
              `检测到闲置内核槽 ${targetBootName} 与目标版本不一致，正在同步并物理回读校验…`,
            );
            await adb.push(serial, localBootPath, remoteStageBoot, 120_000);
            const bootReadbackOut = await adb.shell(
              serial,
              [
                'set -e',
                `STAGED_SHA=$(sha256sum "${remoteStageBoot}" | awk '{print $1}')`,
                `test "$STAGED_SHA" = "${bootEntry.sha256}"`,
                `dd if="${remoteStageBoot}" of="${bootPart.devicePath}" bs=4096`,
                'sync',
                `rm -f "${remoteStageBoot}"`,
                'echo 3 >/proc/sys/vm/drop_caches 2>/dev/null || true',
                `head -c ${bootEntry.sizeBytes} "${bootPart.devicePath}" | sha256sum`,
              ].join('\n'),
              120_000,
            );
            const bootReadbackSha =
              bootReadbackOut.match(/([0-9a-fA-F]{64})/)?.[1]?.toLowerCase() ?? '';
            if (bootReadbackSha !== bootEntry.sha256) {
              throw new Error(
                `闲置内核槽 ${targetBootName} 物理回读 SHA-256 校验失败（期望 ${bootEntry.sha256}，回读 ${bootReadbackSha || '空'}），已中止切槽！`,
              );
            }
            bootSynced = {
              partitionName: targetBootName,
              devicePath: bootPart.devicePath,
              sizeBytes: bootEntry.sizeBytes,
              sha256: bootEntry.sha256,
            };
          }
        }
      }
    }

    await cleanupStageDevice();
    stageTouched = false;

    // 6. Optional switch & reboot (or stay put for 1:1 standby slot mirror!)
    if (shouldSwitch) {
      emit(
        'switch-reboot',
        6,
        `物理回读校验通过，正在标记切换至 ${overview.inactiveSlot} 并重启设备（进入原厂桌面后将自动固化槽位）…`,
      );
      await switchToOtherSlotAndReboot(adb, serial);
      emit('completed', 6, `已切换至槽位 ${overview.inactiveSlot} 并触发重启，请等待词典笔重启重连。`);
    } else {
      emit(
        'completed',
        5,
        `镜像已写入备用槽 ${overview.inactiveSlot}（${targetPart.devicePath}）并通过物理回读校验（未切槽、无需重启）。`,
      );
    }

    return {
      mode: expectHardenedImage ? 'flash-derived' : 'restore-stock',
      imageId,
      sourceSlot: sourceSlotForReport,
      targetSlot: overview.inactiveSlot,
      targetDevicePath: targetPart.devicePath,
      imageBytes: expectedBytes,
      erofsBlocks,
      sha256: expectedSha256,
      switchedAndRebooted: shouldSwitch,
      bootSynced,
    };
  } catch (err) {
    emit('failed', currentStep, err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    await cleanupStageDevice();
  }
}

export interface RunHardPersistenceParams {
  adb: AdbClient;
  serial: string;
  verifiedBackupDir: string | null;
  imagesRootDir?: string;
  backupsRootDir?: string;
  options: HardPersistenceOptions;
  hostAdbPublicKeyLine: string;
  customDeviceBinsDir?: string;
  postFlashAction?: FlashInactiveSlotRequest['postFlashAction'];
  onProgress?: (event: HardPersistenceProgressEvent) => void;
}

export interface RestoreStockSlotParams {
  adb: AdbClient;
  serial: string;
  verifiedBackupDir: string | null;
  backupsRootDir?: string;
  imagesRootDir?: string;
  postFlashAction?: FlashInactiveSlotRequest['postFlashAction'];
  onProgress?: (event: HardPersistenceProgressEvent) => void;
}

/**
 * Convenience pipeline: derives a clean modded image from `verifiedBackupDir` (Golden Stock) into
 * `imagesRootDir` and flashes it to the currently inactive slot.
 */
export async function flashHardenedInactiveSlot(
  params: RunHardPersistenceParams,
): Promise<HardPersistenceFlashResult> {
  if (!params.verifiedBackupDir) {
    throw new Error('安全红线拦截：尚未完成或关联原厂全量母盘备份，拒绝刷写闲置槽。');
  }
  const resolvedBackupDir = path.resolve(params.verifiedBackupDir);
  const backupsRootDir = params.backupsRootDir ?? path.dirname(resolvedBackupDir);
  const imagesRootDir =
    params.imagesRootDir ?? path.join(path.dirname(backupsRootDir), 'images');

  const manifest = await buildDerivedModImage({
    adb: params.adb,
    serial: params.serial,
    goldenBackupDir: resolvedBackupDir,
    imagesRootDir,
    options: {
      goldenBackupDir: resolvedBackupDir,
      rootPassword: params.options.rootPassword,
      label: params.options.label,
    },
    hostAdbPublicKeyLine: params.hostAdbPublicKeyLine,
    customDeviceBinsDir: params.customDeviceBinsDir,
    onProgress: params.onProgress,
  });

  const flashRes = await flashSystemImageToInactiveSlot({
    adb: params.adb,
    serial: params.serial,
    imagesRootDir,
    backupsRootDir,
    preferredGoldenBackupDir: resolvedBackupDir,
    request: {
      source: { kind: 'derived-image', imageId: manifest.imageId },
      postFlashAction: params.postFlashAction ?? 'sync-standby-only',
    },
    hostAdbPublicKeyLine: params.hostAdbPublicKeyLine,
    customDeviceBinsDir: params.customDeviceBinsDir,
    onProgress: params.onProgress,
  });

  return {
    ...flashRes,
    mode: 'harden',
  };
}

/**
 * Flashes the verified Golden Stock system image back into the currently INACTIVE A/B slot.
 */
export async function restoreStockInactiveSlot(
  params: RestoreStockSlotParams,
): Promise<HardPersistenceFlashResult> {
  if (!params.verifiedBackupDir) {
    throw new Error('安全红线拦截：尚未关联原厂全量母盘备份目录，无法恢复原厂槽。');
  }
  const resolvedBackupDir = path.resolve(params.verifiedBackupDir);
  const backupsRootDir = params.backupsRootDir ?? path.dirname(resolvedBackupDir);
  const imagesRootDir =
    params.imagesRootDir ?? path.join(path.dirname(backupsRootDir), 'images');

  return flashSystemImageToInactiveSlot({
    adb: params.adb,
    serial: params.serial,
    imagesRootDir,
    backupsRootDir,
    preferredGoldenBackupDir: resolvedBackupDir,
    request: {
      source: { kind: 'golden-stock', backupDir: resolvedBackupDir },
      postFlashAction: params.postFlashAction ?? 'sync-standby-only',
    },
    onProgress: params.onProgress,
  });
}

export async function switchToOtherSlotAndReboot(adb: AdbClient, serial: string): Promise<void> {
  const identity = await adb.identity(serial);
  if (!identity.includes('uid=0(root)')) {
    throw new Error('切槽重启前需要先具备 root 权限');
  }
  await adb.shell(
    serial,
    [
      'set -e',
      '/usr/bin/update_engine --misc=other',
      'sync',
    ].join('\n'),
    20_000,
  );
  // Trigger adbd's built-in kernel `reboot:` service directly (avoids BusyBox `/etc/init.d/rcK` shutdown hangs).
  try {
    await adb.runRaw(['-s', serial, 'reboot'], 10_000);
  } catch {
    await adb
      .shell(
        serial,
        'setsid nohup sh -c "sleep 1; /sbin/reboot -f" >/dev/null 2>&1 </dev/null &',
        8_000,
      )
      .catch(() => undefined);
  }
}

export async function hotUpdateAgentOnDevice(
  adb: AdbClient,
  serial: string,
  customDeviceBinsDir?: string,
  customAgentBinaryPath?: string,
  hostAdbPublicKeyLine?: string,
): Promise<void> {
  const identity = await adb.identity(serial);
  if (!identity.includes('uid=0(root)')) {
    throw new Error('热更新 Agent 前需要先具备 root 权限');
  }
  const deviceBins = customAgentBinaryPath?.trim()
    ? null
    : resolveDeviceBinaries(customDeviceBinsDir);
  const localAgentBin = customAgentBinaryPath?.trim()
    ? assertArm32ElfBinary(customAgentBinaryPath)
    : deviceBins!.ydopenAgentPath;
  await adb.shell(
    serial,
    'mkdir -p /userdisk/ydopen/bin /userdisk/ydopen/config/adb /userdisk/ydopen/logs /run/ydopen && chmod 700 /userdisk/ydopen/config/adb',
    10_000,
  );
  if (hostAdbPublicKeyLine) {
    await syncHostAdbKeyOnDevice(adb, serial, hostAdbPublicKeyLine);
  }
  if (deviceBins?.ydopenAdbdPath) {
    await adb.push(serial, deviceBins.ydopenAdbdPath, '/userdisk/ydopen/bin/ydopen-adbd.new', 60_000);
    await adb.shell(
      serial,
      'chmod 755 /userdisk/ydopen/bin/ydopen-adbd.new && /userdisk/ydopen/bin/ydopen-adbd.new --version >/dev/null && mv /userdisk/ydopen/bin/ydopen-adbd.new /userdisk/ydopen/bin/ydopen-adbd',
      15_000,
    );
  }
  await adb.push(serial, localAgentBin, '/userdisk/ydopen/bin/ydopen-agent.new', 60_000);
  await adb.shell(
    serial,
    [
      'set -e',
      'chmod 755 /userdisk/ydopen/bin/ydopen-agent.new',
      'if [ -x /etc/init.d/S98ydopen-agent ]; then /etc/init.d/S98ydopen-agent stop || true; fi',
      'killall ydopen-agent 2>/dev/null || true',
      'rm -f /run/ydopen/ydopen-agent.pid',
      'sleep 1',
      'mv /userdisk/ydopen/bin/ydopen-agent.new /userdisk/ydopen/bin/ydopen-agent',
      'if [ -x /etc/init.d/S98ydopen-agent ]; then',
      '  /etc/init.d/S98ydopen-agent start',
      'else',
      '  setsid nohup /userdisk/ydopen/bin/ydopen-agent --listen 127.0.0.1:19461 >>/userdisk/ydopen/logs/ydopen-agent.log 2>&1 </dev/null &',
      '  echo "$!" >/run/ydopen/ydopen-agent.pid',
      '  sleep 1',
      'fi',
    ].join('\n'),
    25_000,
  );
}
