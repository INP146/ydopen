export const EROFS_SUPER_OFFSET = 1024;
export const EROFS_SUPER_MAGIC_V1 = 0xe0f5e1e2;

/**
 * Canonical pre-A/B boot and parameter partitions backed up in Stage 2.
 * `mmcblk0boot0` is an eMMC hardware boot area; the rest map 1:1 to `blkdevparts=mmcblk0:...`.
 */
export const PRE_AB_BACKUP_PARTITIONS = [
  'mmcblk0boot0',
  '2nd',
  'PARAM',
  'pic',
  'ENV',
  'misc',
  'uboot',
  'trust_a',
  'trust_b',
  'boot_a',
  'boot_b',
  'recovery',
] as const;

export type PreAbPartitionName = (typeof PRE_AB_BACKUP_PARTITIONS)[number];

export type SlotSuffix = '_a' | '_b';

export const SLOT_PARTITION_NAME: Record<SlotSuffix, 'rootfs_a' | 'rootfs_b'> = {
  _a: 'rootfs_a',
  _b: 'rootfs_b',
};

export const BOOT_SLOT_PARTITION_NAME: Record<SlotSuffix, 'boot_a' | 'boot_b'> = {
  _a: 'boot_a',
  _b: 'boot_b',
};

export function oppositeSlot(slot: SlotSuffix): SlotSuffix {
  return slot === '_a' ? '_b' : '_a';
}

/**
 * Partitions that Ydopen must NEVER write directly under any circumstance.
 * In v1, the ONLY block partition ever written is the currently INACTIVE system slot (`rootfs_a` or `rootfs_b`).
 */
export const FORBIDDEN_WRITE_PARTITION_NAMES = new Set<string>([
  'mmcblk0',
  'mmcblk0boot0',
  'mmcblk0boot1',
  'mmcblk0rpmb',
  '2nd',
  'PARAM',
  'pic',
  'ENV',
  'misc',
  'uboot',
  'trust_a',
  'trust_b',
  'boot_a',
  'boot_b',
  'recovery',
  'userdata',
  'userdisk',
]);
