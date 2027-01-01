import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EROFS_SUPER_MAGIC_V1 } from '../shared/partitions.js';
import type { AdbClient } from './adbClient.js';
import {
  classifyDeviceConnectionMode,
  parseErofsSuperblock,
  parseFirmwareVersionFile,
  parseKernelCmdlineLayout,
  parseProcPartitions,
  probeDevicePreRoot,
} from './deviceProbe.js';

describe('deviceProbe parsers & pre-root USB state machine', () => {
  it('parses blkdevparts, slot_suffix, and root device from kernel cmdline', () => {
    const cmdline =
      'blkdevparts=mmcblk0:2048K@0x800000(2nd),64K(PARAM),4096K(pic),128K(ENV),4096K(misc),4096K(uboot),4096K(trust_a),4096K(trust_b),16384K(boot_a),16384K(boot_b),65536K(recovery),2621440K(rootfs_a),2621440K(rootfs_b),262144K(userdata),-(userdisk);mmcblk0boot0:1M(fip),1M(fip_bak); rootwait rw slot_suffix=_b root=/dev/mmcblk0p13 console=ttyS0,115200';

    const parsed = parseKernelCmdlineLayout(cmdline);
    expect(parsed.slotSuffix).toBe('_b');
    expect(parsed.rootDev).toBe('/dev/mmcblk0p13');
    expect(parsed.partitions).toHaveLength(15);
    expect(parsed.partitions[0]).toEqual({
      index: 1,
      name: '2nd',
      devicePath: '/dev/mmcblk0p1',
      declaredBytes: 2048 * 1024,
    });
    expect(parsed.partitions[12]).toEqual({
      index: 13,
      name: 'rootfs_b',
      devicePath: '/dev/mmcblk0p13',
      declaredBytes: 2621440 * 1024,
    });
    expect(parsed.partitions[14]).toEqual({
      index: 15,
      name: 'userdisk',
      devicePath: '/dev/mmcblk0p15',
      declaredBytes: null,
    });
  });

  it('parses /proc/partitions and EROFS superblock accurately', () => {
    const procText = [
      'major minor  #blocks  name',
      '',
      ' 179        1       2048 mmcblk0p1',
      ' 259        5    2621440 mmcblk0p13',
    ].join('\n');

    const map = parseProcPartitions(procText);
    expect(map.get('/dev/mmcblk0p1')).toBe(2048 * 1024);
    expect(map.get('/dev/mmcblk0p13')).toBe(2621440 * 1024);

    const sb = Buffer.alloc(128);
    sb.writeUInt32LE(EROFS_SUPER_MAGIC_V1, 0x00);
    sb.writeUInt32LE(0x1, 0x08);
    sb.writeUInt8(12, 0x0c); // 4096-byte blocks
    sb.writeUInt32LE(318189, 0x24);
    sb.writeUInt32LE(0x0, 0x28);

    const erofs = parseErofsSuperblock(sb, 0);
    expect(erofs.blockSize).toBe(4096);
    expect(erofs.blocks).toBe(318189);
    expect(erofs.imageBytes).toBe(1_303_302_144);
    expect(erofs.featureIncompat).toBe(0);
  });

  it('parses /Version text', () => {
    const parsed = parseFirmwareVersionFile('Build_Time:Thu Jul 30 11:48:34 CST 2026\nVersion: 4.61.0\n');
    expect(parsed.osVersion).toBe('4.61.0');
    expect(parsed.buildTime).toBe('Thu Jul 30 11:48:34 CST 2026');
  });

  it('probes genuine stock vs hardened slot pre-root via read-only adb pull and classifies unsupported OS', async () => {
    let currentVersion = 'Version: 4.61.0\n';
    let currentRelease: string | null = null;
    const shellCalled = { count: 0 };
    const pushCalled = { count: 0 };

    const fakeAdb = {
      shell: async () => {
        shellCalled.count += 1;
        return '';
      },
      push: async () => {
        pushCalled.count += 1;
      },
      pull: async (_serial: string, remotePath: string, localPath: string) => {
        if (remotePath === '/Version') {
          fs.writeFileSync(localPath, currentVersion, 'utf8');
          return;
        }
        if (remotePath === '/proc/device-tree/model') {
          fs.writeFileSync(localPath, 'Cvitek Cv1813 for Youdao Y18 V0 version\0', 'utf8');
          return;
        }
        if (remotePath === '/etc/ydopen-release') {
          if (currentRelease === null) {
            throw new Error('remote object does not exist');
          }
          fs.writeFileSync(localPath, currentRelease, 'utf8');
          return;
        }
        throw new Error(`unexpected pull: ${remotePath}`);
      },
    } as unknown as AdbClient;

    // 1) Genuine stock 4.61.0 -> compatible, release=null, zero shell/push side effects!
    const stockPre = await probeDevicePreRoot(fakeAdb, 'SYNTHETIC0000001');
    expect(shellCalled.count).toBe(0);
    expect(pushCalled.count).toBe(0);
    expect(stockPre.osVersion).toBe('4.61.0');
    expect(stockPre.hardwareModel).toBe('Cvitek Cv1813 for Youdao Y18 V0 version');
    expect(stockPre.release).toBeNull();
    expect(stockPre.recipeCompatible).toBe(true);
    expect(
      classifyDeviceConnectionMode({
        adbReady: true,
        device: { serial: 'SYNTHETIC0000001', state: 'device' },
        agentReachable: false,
        rootAuthenticated: false,
        overview: null,
        preRoot: stockPre,
      }),
    ).toBe('stock-needs-root');
    expect(
      classifyDeviceConnectionMode({
        adbReady: true,
        device: { serial: 'SYNTHETIC0000001', state: 'device' },
        agentReachable: false,
        rootAuthenticated: true,
        overview: null,
        preRoot: stockPre,
      }),
    ).toBe('stock-root-ready');

    // 2) Hardened slot with dead Agent -> hardened-needs-root (and hardened-agent-offline once uid=0 available).
    currentRelease = 'schema=2\nrecipe_id=cv1813-x8-gen1\nrecipe_rev=1\nos_version=4.61.0\n';
    const hardenedPre = await probeDevicePreRoot(fakeAdb, 'SYNTHETIC0000001');
    expect(hardenedPre.release?.recipeId).toBe('cv1813-x8-gen1');
    expect(hardenedPre.recipeCompatible).toBe(true);
    expect(
      classifyDeviceConnectionMode({
        adbReady: true,
        device: { serial: 'SYNTHETIC0000001', state: 'device' },
        agentReachable: false,
        rootAuthenticated: false,
        overview: null,
        preRoot: hardenedPre,
      }),
    ).toBe('hardened-needs-root');
    expect(
      classifyDeviceConnectionMode({
        adbReady: true,
        device: { serial: 'SYNTHETIC0000001', state: 'device' },
        agentReachable: false,
        rootAuthenticated: true,
        overview: null,
        preRoot: hardenedPre,
      }),
    ).toBe('hardened-agent-offline');

    // 3) Unknown stock OS 5.5.0 -> unsupported-firmware.
    currentRelease = null;
    currentVersion = 'Version: 5.5.0\n';
    const unknownPre = await probeDevicePreRoot(fakeAdb, 'SYNTHETIC0000001');
    expect(unknownPre.recipeCompatible).toBe(false);
    expect(
      classifyDeviceConnectionMode({
        adbReady: true,
        device: { serial: 'SYNTHETIC0000001', state: 'device' },
        agentReachable: false,
        rootAuthenticated: false,
        overview: null,
        preRoot: unknownPre,
      }),
    ).toBe('unsupported-firmware');
  });
});
