import { describe, expect, it } from 'vitest';
import {
  assertSafeDeviceShellCommand,
  assertWritableInactiveBootSlot,
  assertWritableInactiveSystemSlot,
  type PartitionMapEntry,
} from './partitionSafety.js';

function makePartitionMap(): Map<string, PartitionMapEntry> {
  return new Map<string, PartitionMapEntry>([
    ['mmcblk0boot0', { name: 'mmcblk0boot0', devicePath: '/dev/mmcblk0boot0', sizeBytes: 4 * 1024 * 1024 }],
    ['uboot', { name: 'uboot', devicePath: '/dev/mmcblk0p6', sizeBytes: 4 * 1024 * 1024 }],
    ['boot_a', { name: 'boot_a', devicePath: '/dev/mmcblk0p9', sizeBytes: 16 * 1024 * 1024 }],
    ['boot_b', { name: 'boot_b', devicePath: '/dev/mmcblk0p10', sizeBytes: 16 * 1024 * 1024 }],
    ['recovery', { name: 'recovery', devicePath: '/dev/mmcblk0p11', sizeBytes: 64 * 1024 * 1024 }],
    ['rootfs_a', { name: 'rootfs_a', devicePath: '/dev/mmcblk0p12', sizeBytes: 2560 * 1024 * 1024 }],
    ['rootfs_b', { name: 'rootfs_b', devicePath: '/dev/mmcblk0p13', sizeBytes: 2560 * 1024 * 1024 }],
  ]);
}

describe('partitionSafety', () => {
  it('blocks recovery_other_system and update_engine --misc=check', () => {
    expect(() => assertSafeDeviceShellCommand('/usr/bin/recovery_other_system')).toThrow(/安全红线拦截/);
    expect(() => assertSafeDeviceShellCommand('sh /usr/bin/recovery_other_system')).toThrow(/安全红线拦截/);
    expect(() => assertSafeDeviceShellCommand('sh "$R/usr/bin/recovery_other_system"')).toThrow(/安全红线拦截/);
    expect(() => assertSafeDeviceShellCommand('update_engine --misc=check')).toThrow(/安全红线拦截/);
    expect(() => assertSafeDeviceShellCommand('dd if=foo of=/dev/mmcblk0boot0')).toThrow(/安全红线拦截/);
    expect(() => assertSafeDeviceShellCommand('/usr/bin/update_engine --misc=display')).not.toThrow();
    expect(() => assertSafeDeviceShellCommand('/usr/bin/update_engine --misc=other')).not.toThrow();
    expect(() =>
      assertSafeDeviceShellCommand(
        [
          'if [ -e "$R/usr/bin/recovery_other_system" ]; then',
          '  mv "$R/usr/bin/recovery_other_system" "$R/usr/bin/recovery_other_system.orig"',
          '  mv "$R/usr/bin/recovery_other_system.ydopen-stub" "$R/usr/bin/recovery_other_system"',
          '  sh -n "$R/usr/bin/recovery_other_system"',
          'fi',
        ].join('\n'),
      ),
    ).not.toThrow();
  });

  it('allows writing ONLY the inactive system slot and rejects active or boot partitions', () => {
    const table = makePartitionMap();

    const allowed = assertWritableInactiveSystemSlot({
      targetPartitionName: 'rootfs_a',
      targetDevicePath: '/dev/mmcblk0p12',
      activeSlot: '_b',
      activeRootDev: '/dev/mmcblk0p13',
      partitionTable: table,
    });
    expect(allowed.devicePath).toBe('/dev/mmcblk0p12');

    expect(() =>
      assertWritableInactiveSystemSlot({
        targetPartitionName: 'rootfs_b',
        targetDevicePath: '/dev/mmcblk0p13',
        activeSlot: '_b',
        activeRootDev: '/dev/mmcblk0p13',
        partitionTable: table,
      }),
    ).toThrow(/仅允许写入闲置槽 rootfs_a/);

    expect(() =>
      assertWritableInactiveSystemSlot({
        targetPartitionName: 'uboot',
        targetDevicePath: '/dev/mmcblk0p6',
        activeSlot: '_b',
        activeRootDev: '/dev/mmcblk0p13',
        partitionTable: table,
      }),
    ).toThrow(/严禁写入受保护分区 uboot/);

    expect(() =>
      assertWritableInactiveSystemSlot({
        targetPartitionName: 'rootfs_a',
        targetDevicePath: '/dev/mmcblk0p13',
        activeSlot: '_b',
        activeRootDev: '/dev/mmcblk0p13',
        partitionTable: table,
      }),
    ).toThrow(/目标设备路径不匹配/);
  });

  it('allows writing ONLY the inactive boot slot and rejects active boot, shared partitions, and oversized images', () => {
    const table = makePartitionMap();

    const allowed = assertWritableInactiveBootSlot({
      targetPartitionName: 'boot_a',
      targetDevicePath: '/dev/mmcblk0p9',
      activeSlot: '_b',
      activeRootDev: '/dev/mmcblk0p13',
      bootImageBytes: 4 * 1024 * 1024,
      partitionTable: table,
    });
    expect(allowed.devicePath).toBe('/dev/mmcblk0p9');

    expect(() =>
      assertWritableInactiveBootSlot({
        targetPartitionName: 'boot_b',
        targetDevicePath: '/dev/mmcblk0p10',
        activeSlot: '_b',
        activeRootDev: '/dev/mmcblk0p13',
        bootImageBytes: 4 * 1024 * 1024,
        partitionTable: table,
      }),
    ).toThrow(/仅允许写入闲置内核槽 boot_a/);

    expect(() =>
      assertWritableInactiveBootSlot({
        targetPartitionName: 'mmcblk0boot0',
        targetDevicePath: '/dev/mmcblk0boot0',
        activeSlot: '_b',
        activeRootDev: '/dev/mmcblk0p13',
        bootImageBytes: 512 * 1024,
        partitionTable: table,
      }),
    ).toThrow(/仅允许写入闲置内核槽 boot_a/);

    expect(() =>
      assertWritableInactiveBootSlot({
        targetPartitionName: 'boot_a',
        targetDevicePath: '/dev/mmcblk0p9',
        activeSlot: '_b',
        activeRootDev: '/dev/mmcblk0p13',
        bootImageBytes: 32 * 1024 * 1024,
        partitionTable: table,
      }),
    ).toThrow(/超出 boot_a 分区容量/);
  });
});
