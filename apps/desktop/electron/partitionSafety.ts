import {
  BOOT_SLOT_PARTITION_NAME,
  FORBIDDEN_WRITE_PARTITION_NAMES,
  SLOT_PARTITION_NAME,
  oppositeSlot,
  type SlotSuffix,
} from '../shared/partitions.js';

export interface PartitionMapEntry {
  name: string;
  devicePath: string;
  sizeBytes: number;
}

const FORBIDDEN_SHELL_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\bupdate_engine\b[^\n;|&]*--misc=check\b/,
    reason: '禁止调用 update_engine --misc=check（会触发闲置槽同步覆写）',
  },
  {
    pattern: /\b(?:dd\s+[^\n;|&]*\bof=|>\s*|>>\s*)\/dev\/mmcblk0(?:boot0|boot1|rpmb)?(?:\b|$)/,
    reason: '禁止直接写入 eMMC 主设备或硬件 boot 分区',
  },
];

// 仅允许在派生只读镜像的暂存目录内对 recovery_other_system 做归档/空桩替换/语法与内容只读校验，
// 任何直接调用、sh 执行或触碰运行中根分区 /usr/bin/recovery_other_system 的命令均会被拦截。
const ALLOWED_STAGED_RECOVERY_OTHER_SYSTEM_LINES: ReadonlyArray<RegExp> = [
  /^(?:if\s+\[\s+-[efx]\s+"(?:\$R|\$STAGE\/mnt|\/userdisk\/ydopen\/stage\/rootfs)\/usr\/bin\/recovery_other_system(?:\.orig)?"\s+\];\s+then|mv\s+"\$R\/usr\/bin\/recovery_other_system(?:\.ydopen-stub)?"\s+"\$R\/usr\/bin\/recovery_other_system(?:\.orig)?"|chown\s+0:0\s+"\$R\/usr\/bin\/recovery_other_system"\s+"\$R\/usr\/bin\/recovery_other_system\.orig"|chmod\s+(?:755|644)\s+"\$R\/usr\/bin\/recovery_other_system(?:\.orig)?"|rm\s+-f\s+"\$R\/usr\/bin\/recovery_other_system\.ydopen-stub"|sh\s+-n\s+"\$R\/usr\/bin\/recovery_other_system"|test\s+-[fx]\s+"(?:\$R|\$STAGE\/mnt)\/usr\/bin\/recovery_other_system(?:\.orig)?"|grep\s+-Fq\s+'Ydopen:'\s+"\$STAGE\/mnt\/usr\/bin\/recovery_other_system")$/,
];

function isAllowedStagedRecoveryOtherSystemLine(line: string): boolean {
  const trimmed = line.trim();
  return ALLOWED_STAGED_RECOVERY_OTHER_SYSTEM_LINES.some((re) => re.test(trimmed));
}

/**
 * Enforces hard safety redlines before executing any device shell command.
 */
export function assertSafeDeviceShellCommand(command: string): void {
  for (const line of command.split(/\r?\n/)) {
    if (/\brecovery_other_system\b/.test(line) && !isAllowedStagedRecoveryOtherSystemLine(line)) {
      throw new Error(
        '安全红线拦截：禁止调用 recovery_other_system（会用活动槽覆盖原厂保底闲置槽）',
      );
    }
  }
  for (const rule of FORBIDDEN_SHELL_PATTERNS) {
    if (rule.pattern.test(command)) {
      throw new Error(`安全红线拦截：${rule.reason}`);
    }
  }
}

/**
 * Validates that a partition target is strictly the currently INACTIVE A/B system slot.
 * Rejects bootloaders, parameters, recovery, data partitions, and the currently active system slot.
 */
export function assertWritableInactiveSystemSlot(params: {
  targetPartitionName: string;
  targetDevicePath: string;
  activeSlot: SlotSuffix;
  activeRootDev: string;
  partitionTable: ReadonlyMap<string, PartitionMapEntry>;
}): PartitionMapEntry {
  const { targetPartitionName, targetDevicePath, activeSlot, activeRootDev, partitionTable } = params;

  if (FORBIDDEN_WRITE_PARTITION_NAMES.has(targetPartitionName)) {
    throw new Error(`安全红线拦截：严禁写入受保护分区 ${targetPartitionName}`);
  }

  const expectedInactiveSlot = oppositeSlot(activeSlot);
  const expectedPartitionName = SLOT_PARTITION_NAME[expectedInactiveSlot];
  if (targetPartitionName !== expectedPartitionName) {
    throw new Error(
      `安全红线拦截：当前活动槽为 ${activeSlot}，仅允许写入闲置槽 ${expectedPartitionName}（收到 ${targetPartitionName}）`,
    );
  }

  const entry = partitionTable.get(expectedPartitionName);
  if (!entry) {
    throw new Error(`安全红线拦截：分区表中未找到闲置槽 ${expectedPartitionName}`);
  }

  if (entry.devicePath !== targetDevicePath) {
    throw new Error(
      `安全红线拦截：目标设备路径不匹配（期望 ${entry.devicePath}，收到 ${targetDevicePath}）`,
    );
  }

  if (targetDevicePath === activeRootDev) {
    throw new Error(`安全红线拦截：目标设备 ${targetDevicePath} 与当前活动根分区相同，拒绝写入`);
  }

  return entry;
}

/**
 * Validates that a boot partition write targets strictly the currently INACTIVE A/B boot slot (`boot_a` or `boot_b`).
 * Rejects the active slot's boot partition, all shared bootloader/parameter partitions, and oversized payloads.
 */
export function assertWritableInactiveBootSlot(params: {
  targetPartitionName: string;
  targetDevicePath: string;
  activeSlot: SlotSuffix;
  activeRootDev: string;
  bootImageBytes: number;
  partitionTable: ReadonlyMap<string, PartitionMapEntry>;
}): PartitionMapEntry {
  const {
    targetPartitionName,
    targetDevicePath,
    activeSlot,
    activeRootDev,
    bootImageBytes,
    partitionTable,
  } = params;

  const expectedInactiveSlot = oppositeSlot(activeSlot);
  const expectedBootName = BOOT_SLOT_PARTITION_NAME[expectedInactiveSlot];
  if (targetPartitionName !== expectedBootName) {
    throw new Error(
      `安全红线拦截：当前活动槽为 ${activeSlot}，仅允许写入闲置内核槽 ${expectedBootName}（收到 ${targetPartitionName}）`,
    );
  }

  const entry = partitionTable.get(expectedBootName);
  if (!entry) {
    throw new Error(`安全红线拦截：分区表中未找到闲置内核槽 ${expectedBootName}`);
  }

  if (entry.devicePath !== targetDevicePath) {
    throw new Error(
      `安全红线拦截：闲置内核槽设备路径不匹配（期望 ${entry.devicePath}，收到 ${targetDevicePath}）`,
    );
  }

  if (targetDevicePath === activeRootDev) {
    throw new Error(`安全红线拦截：目标设备 ${targetDevicePath} 与当前活动根分区相同，拒绝写入`);
  }

  if (!Number.isInteger(bootImageBytes) || bootImageBytes <= 0 || bootImageBytes > entry.sizeBytes) {
    throw new Error(
      `安全红线拦截：待刷内核镜像体积（${bootImageBytes}）无效或超出 ${expectedBootName} 分区容量（${entry.sizeBytes}）`,
    );
  }

  return entry;
}
