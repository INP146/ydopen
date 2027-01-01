import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isAbActiveSlotConfirmed,
  type BackupEntryManifest,
  type BackupManifest,
  type DeviceSystemOverview,
} from '../shared/ipc.js';
import {
  EROFS_SUPER_MAGIC_V1,
  EROFS_SUPER_OFFSET,
  PRE_AB_BACKUP_PARTITIONS,
} from '../shared/partitions.js';
import type { AdbClient } from './adbClient.js';
import { parseUpdateEngineDisplay } from './deviceProbe.js';
import {
  assertActiveSlotConfirmedForInactiveFlash,
  buildDerivedModImage,
  deleteDerivedImageDirectory,
  flashHardenedInactiveSlot,
  flashSystemImageToInactiveSlot,
  listDerivedImages,
  restoreStockInactiveSlot,
  verifyDerivedImageDirectory,
} from './hardPersistenceService.js';
import { S98_YDOPEN_AGENT_SCRIPT, buildYdopenReleaseMetadata } from './initTemplates.js';

const SYNTHETIC_SUPPORTED_BOARD = 'Synthetic Cv1813 Y18 Board';

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildSyntheticErofsImage(blocks = 2, tagByte = 0): Buffer {
  const buf = Buffer.alloc(blocks * 4096, 0);
  buf.writeUInt32LE(EROFS_SUPER_MAGIC_V1, EROFS_SUPER_OFFSET + 0x00);
  buf.writeUInt8(12, EROFS_SUPER_OFFSET + 0x0c); // 4096 B block size
  buf.writeUInt32LE(blocks, EROFS_SUPER_OFFSET + 0x24);
  buf.writeUInt32LE(0, EROFS_SUPER_OFFSET + 0x28); // feature_incompat = 0
  buf[4096] = tagByte;
  return buf;
}

function createArm32BinsFixture(): string {
  const binsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-bins-'));
  const arm32ElfStub = Buffer.alloc(52, 0);
  arm32ElfStub[0] = 0x7f;
  arm32ElfStub[1] = 0x45; // 'E'
  arm32ElfStub[2] = 0x4c; // 'L'
  arm32ElfStub[3] = 0x46; // 'F'
  arm32ElfStub[4] = 1; // ELFCLASS32
  arm32ElfStub[5] = 1; // ELFDATA2LSB
  arm32ElfStub[6] = 1; // EV_CURRENT
  arm32ElfStub.writeUInt16LE(40, 18); // EM_ARM
  fs.writeFileSync(path.join(binsDir, 'mkfs.erofs'), arm32ElfStub, { mode: 0o755 });
  fs.writeFileSync(path.join(binsDir, 'ydopen-adbd'), arm32ElfStub, { mode: 0o755 });
  fs.writeFileSync(path.join(binsDir, 'ydopen-agent'), arm32ElfStub, { mode: 0o755 });
  return binsDir;
}

function buildSyntheticFitBootBuffer(tag = 'kernel'): Buffer {
  const buf = Buffer.alloc(64, 0);
  buf.writeUInt32BE(0xd00dfeed, 0); // FDT magic
  buf.writeUInt32BE(64, 4); // totalsize
  buf.writeUInt32BE(40, 8); // off_dt_struct
  buf.writeUInt32BE(44, 12); // off_dt_strings
  buf.writeUInt32BE(40, 16); // off_mem_rsvmap
  buf.writeUInt32BE(17, 20); // version
  buf.writeUInt32BE(16, 24); // last_comp_version
  buf.writeUInt32BE(20, 32); // size_dt_strings
  buf.writeUInt32BE(4, 36); // size_dt_struct
  buf.writeUInt32BE(9, 40); // FDT_END
  buf.write(`${tag}\0`, 44, 'ascii');
  return buf;
}

function createHomeFixture(hardwareModel = SYNTHETIC_SUPPORTED_BOARD): {
  homeDir: string;
  backupsDir: string;
  imagesDir: string;
  goldenDir: string;
  stockImg: Buffer;
  stockSha256: string;
  bootSha256: string;
} {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-home-stage3-'));
  const backupsDir = path.join(homeDir, 'backups');
  const imagesDir = path.join(homeDir, 'images');
  const goldenDir = path.join(backupsDir, 'stock-4.61.0-slot_b-20261227-000000');
  fs.mkdirSync(goldenDir, { recursive: true });
  fs.mkdirSync(imagesDir, { recursive: true });

  const syntheticBootBuf = buildSyntheticFitBootBuffer('kernel-4610');
  const bootSha256 = sha256Hex(syntheticBootBuf);
  const entries: BackupEntryManifest[] = [];
  PRE_AB_BACKUP_PARTITIONS.forEach((name, idx) => {
    const fileName = `${String(idx + 1).padStart(2, '0')}-${name}.img`;
    const content =
      name === 'boot_a' || name === 'boot_b'
        ? syntheticBootBuf
        : Buffer.from(`synthetic-partition-${name}`);
    fs.writeFileSync(path.join(goldenDir, fileName), content);
    entries.push({
      name,
      role: name === 'mmcblk0boot0' ? 'boot-hardware' : 'pre-ab',
      devicePath: name === 'mmcblk0boot0' ? '/dev/mmcblk0boot0' : `/dev/mmcblk0p${idx}`,
      fileName,
      sizeBytes: content.length,
      partitionBytes: name === 'boot_a' || name === 'boot_b' ? 16 * 1024 * 1024 : content.length,
      sha256: sha256Hex(content),
    });
  });

  const stockImg = buildSyntheticErofsImage(2, 0x11);
  const stockSha256 = sha256Hex(stockImg);
  const sysFile = '13-rootfs_b.erofs';
  fs.writeFileSync(path.join(goldenDir, sysFile), stockImg);
  entries.push({
    name: 'rootfs_b',
    role: 'active-system',
    devicePath: '/dev/mmcblk0p13',
    fileName: sysFile,
    sizeBytes: stockImg.length,
    partitionBytes: 2560 * 1024 * 1024,
    sha256: stockSha256,
    erofsBlocks: 2,
  });

  const manifest: BackupManifest = {
    schemaVersion: 1,
    createdAt: '2026-12-27T00:00:00.000Z',
    hardwareModel,
    osVersion: '4.61.0',
    activeSlot: '_b',
    activeRootDev: '/dev/mmcblk0p13',
    entries,
  };
  fs.writeFileSync(
    path.join(goldenDir, 'backup-manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );
  return { homeDir, backupsDir, imagesDir, goldenDir, stockImg, stockSha256, bootSha256 };
}

function makeOverview(overrides: Partial<DeviceSystemOverview> = {}): DeviceSystemOverview {
  return {
    hardwareModel: SYNTHETIC_SUPPORTED_BOARD,
    osVersion: '4.61.0',
    buildTime: null,
    activeSlot: '_a',
    activeRootDev: '/dev/mmcblk0p12',
    inactiveSlot: '_b',
    inactiveRootDev: '/dev/mmcblk0p13',
    activeSlotHardened: true,
    otaDisabled: true,
    abState: {
      slotA: { priority: 15, successfulBoot: 0, triesRemaining: 3 },
      slotB: { priority: 14, successfulBoot: 0, triesRemaining: 3 },
      lastBoot: 0,
      crcValid: true,
    },
    erofsBlockSize: 4096,
    erofsBlocks: 2,
    erofsImageBytes: 8192,
    totalMemMb: 256,
    freeUserdiskBytes: 10 * 1024 * 1024 * 1024,
    ...overrides,
  };
}

function buildProbeStdout(params: {
  activeSlot: '_a' | '_b';
  hardened: boolean;
  slotASuccessful: number;
  slotBSuccessful: number;
  hardwareModel?: string;
  osVersion?: string;
}): string {
  const activeDev = params.activeSlot === '_a' ? '/dev/mmcblk0p12' : '/dev/mmcblk0p13';
  const activeIndex = params.activeSlot === '_a' ? 0 : 1;
  const prioA = params.activeSlot === '_a' ? 15 : 14;
  const prioB = params.activeSlot === '_b' ? 15 : 14;
  return [
    '===CMDLINE===',
    `console=ttyS0,115200 root=${activeDev} rootfstype=erofs ro slot_suffix=${params.activeSlot} blkdevparts=mmcblk0:2M(2nd),64K(PARAM),4M(pic),128K(ENV),4M(misc),4M(uboot),4M(trust_a),4M(trust_b),16M(boot_a),16M(boot_b),64M(recovery),2560M(rootfs_a),2560M(rootfs_b),256M(userdata),-(userdisk)`,
    '===PARTITIONS===',
    'major minor  #blocks  name',
    ' 179        1       2048 mmcblk0p1',
    ' 179        2         64 mmcblk0p2',
    ' 179        3       4096 mmcblk0p3',
    ' 179        4        128 mmcblk0p4',
    ' 179        5       4096 mmcblk0p5',
    ' 179        6       4096 mmcblk0p6',
    ' 179        7       4096 mmcblk0p7',
    ' 179        8       4096 mmcblk0p8',
    ' 179        9      16384 mmcblk0p9',
    ' 179       10      16384 mmcblk0p10',
    ' 179       11      65536 mmcblk0p11',
    ' 179       12    2621440 mmcblk0p12',
    ' 179       13    2621440 mmcblk0p13',
    ' 179       14     262144 mmcblk0p14',
    ' 179       15   54525952 mmcblk0p15',
    '===BOOT0_SECTORS===',
    '4096',
    '===MODEL===',
    params.hardwareModel ?? SYNTHETIC_SUPPORTED_BOARD,
    '===VERSION===',
    `Version: ${params.osVersion ?? '4.61.0'}`,
    '===MEMTOTAL_KB===',
    '262144',
    '===USERDISK_AVAIL_KB===',
    '10485760',
    '===HARDENED_FLAGS===',
    `HARDENED=${params.hardened ? 1 : 0}`,
    `OTA_DISABLED=${params.hardened ? 1 : 0}`,
    '===AB_DISPLAY===',
    `slot.[0]->priority = ${prioA}.`,
    `slot.[0]->successful_boot = ${params.slotASuccessful}.`,
    'slot.[0]->tries_remaining = 3.',
    `slot.[1]->priority = ${prioB}.`,
    `slot.[1]->successful_boot = ${params.slotBSuccessful}.`,
    'slot.[1]->tries_remaining = 3.',
    `last_boot : ${activeIndex}.`,
    'calculate crc32: 4a4f6b86.',
    'local crc32: 4a4f6b86.',
  ].join('\n');
}

const SYNTHETIC_ADB_PUBLIC_KEY = `${'A'.repeat(700)} synthetic@ydopen`;

describe('Golden-Stock derived image library, S98 crash fallback & dual-mode inactive slot flasher', () => {
  it('parses update_engine --misc=display A/B slot priority and CRC32 validity', () => {
    const sample = [
      'slot.[0]->priority = 14.',
      'slot.[0]->successful_boot = 0.',
      'slot.[0]->tries_remaining = 3.',
      'slot.[1]->priority = 15.',
      'slot.[1]->successful_boot = 1.',
      'slot.[1]->tries_remaining = 3.',
      'last_boot : 1.',
      'calculate crc32: 4a4f6b86.',
      'local crc32: 4a4f6b86.',
    ].join('\n');

    const ab = parseUpdateEngineDisplay(sample);
    expect(ab).toEqual({
      slotA: { priority: 14, successfulBoot: 0, triesRemaining: 3 },
      slotB: { priority: 15, successfulBoot: 1, triesRemaining: 3 },
      lastBoot: 1,
      crcValid: true,
    });
  });

  it('validates minimal S98ydopen-agent trampoline and schema=2 release metadata', () => {
    expect(S98_YDOPEN_AGENT_SCRIPT).toContain('USER_BIN=/userdisk/ydopen/bin/ydopen-agent');
    expect(S98_YDOPEN_AGENT_SCRIPT).toContain('FALLBACK_BIN=/usr/bin/ydopen-agent');
    expect(S98_YDOPEN_AGENT_SCRIPT).toContain('try_launch_bin');
    expect(spawnSync('sh', ['-n'], { input: S98_YDOPEN_AGENT_SCRIPT }).status).toBe(0);

    const meta = buildYdopenReleaseMetadata({
      recipeId: 'cv1813-x8-gen1',
      recipeRev: 1,
      osVersion: '4.61.0',
      baseBackupId: 'stock-4.61.0-slot_b',
      bakedAgentVersion: '0.1.0',
      builtAtIso: '2026-12-27T00:00:00.000Z',
    });
    expect(meta).toContain('schema=2');
    expect(meta).toContain('recipe_id=cv1813-x8-gen1');
    expect(meta).toContain('recipe_rev=1');
    expect(meta).not.toContain('sshd_fallback_config');
  });

  it('S98_YDOPEN_AGENT_SCRIPT falls back to /usr/bin/ydopen-agent when /userdisk binary is missing, invalid, or crashes immediately after start', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-s98-agent-'));
    const runEnv = { ...process.env, YDOPEN_AGENT_VERIFY_WAIT: '0.15' };
    let scriptPath = '';
    try {
      const userBin = path.join(tmp, 'user-agent');
      const fallbackBin = path.join(tmp, 'fallback-agent');
      const runDir = path.join(tmp, 'run');
      const markerFile = path.join(tmp, 'launched-by.txt');

      const writeStubAgent = (
        filePath: string,
        tag: string,
        mode: 'healthy' | 'bad-version' | 'crash-on-start',
      ) => {
        let body: string;
        if (mode === 'bad-version') {
          body = '#!/bin/sh\nexit 127\n';
        } else if (mode === 'crash-on-start') {
          body = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "ydopen-agent 0.1.0 (${tag})"
  exit 0
fi
echo "${tag}-crashed:$*" >>"${markerFile}"
sleep 0.03
exit 1
`;
        } else {
          body = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "ydopen-agent 0.1.0 (${tag})"
  exit 0
fi
echo "${tag}:$*" >"${markerFile}"
trap 'exit 0' TERM INT
while :; do
  sleep 1
done
`;
        }
        fs.writeFileSync(filePath, body, { mode: 0o755 });
      };

      const rewrittenScript = S98_YDOPEN_AGENT_SCRIPT.replace(
        'USER_BIN=/userdisk/ydopen/bin/ydopen-agent',
        `USER_BIN="${userBin}"`,
      )
        .replace('FALLBACK_BIN=/usr/bin/ydopen-agent', `FALLBACK_BIN="${fallbackBin}"`)
        .replace('RUN_DIR=/run/ydopen', `RUN_DIR="${runDir}"`)
        .replace('LOG_DIR=/userdisk/ydopen/logs', `LOG_DIR="${path.join(tmp, 'ro-parent/logs')}"`)
        .replace(/setsid\s+nohup/g, 'nohup');

      const roParent = path.join(tmp, 'ro-parent');
      fs.mkdirSync(roParent, { mode: 0o555 });
      scriptPath = path.join(tmp, 'S98ydopen-agent');
      fs.writeFileSync(scriptPath, rewrittenScript, { mode: 0o755 });

      writeStubAgent(fallbackBin, 'fallback', 'healthy');

      // 1) Missing USER_BIN -> launches FALLBACK_BIN.
      expect(spawnSync('sh', [scriptPath, 'start'], { env: runEnv }).status).toBe(0);
      expect(fs.readFileSync(markerFile, 'utf8').trim()).toBe('fallback:--listen 127.0.0.1:19461');
      expect(spawnSync('sh', [scriptPath, 'stop'], { env: runEnv }).status).toBe(0);

      // 2) Corrupted USER_BIN (--version exits non-zero) -> falls back to FALLBACK_BIN.
      writeStubAgent(userBin, 'user', 'bad-version');
      expect(spawnSync('sh', [scriptPath, 'start'], { env: runEnv }).status).toBe(0);
      expect(fs.readFileSync(markerFile, 'utf8').trim()).toBe('fallback:--listen 127.0.0.1:19461');
      expect(spawnSync('sh', [scriptPath, 'stop'], { env: runEnv }).status).toBe(0);

      // 3) USER_BIN passes `--version` then crashes after start -> detects crash and falls back to FALLBACK_BIN.
      writeStubAgent(userBin, 'user', 'crash-on-start');
      expect(spawnSync('sh', [scriptPath, 'start'], { env: runEnv }).status).toBe(0);
      expect(fs.readFileSync(markerFile, 'utf8').trim()).toBe('fallback:--listen 127.0.0.1:19461');
      expect(fs.readFileSync(path.join(runDir, 'ydopen-agent.log'), 'utf8')).toContain(
        'falling back to',
      );
      expect(spawnSync('sh', [scriptPath, 'stop'], { env: runEnv }).status).toBe(0);

      // 4) Healthy USER_BIN -> prefers hot-updated USER_BIN.
      writeStubAgent(userBin, 'user', 'healthy');
      expect(spawnSync('sh', [scriptPath, 'start'], { env: runEnv }).status).toBe(0);
      expect(fs.readFileSync(markerFile, 'utf8').trim()).toBe('user:--listen 127.0.0.1:19461');
      expect(spawnSync('sh', [scriptPath, 'stop'], { env: runEnv }).status).toBe(0);

      fs.chmodSync(roParent, 0o755);
    } finally {
      if (scriptPath && fs.existsSync(scriptPath)) {
        spawnSync('sh', [scriptPath, 'stop'], { env: runEnv });
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('recognizes Youdao X8 --misc=now confirmation and blocks unconfirmed trial boots or pending switches', () => {
    const confirmedA = makeOverview();
    expect(isAbActiveSlotConfirmed('_a', confirmedA.abState)).toBe(true);
    expect(() => assertActiveSlotConfirmedForInactiveFlash(confirmedA)).not.toThrow();

    const trialA = makeOverview({
      activeSlot: '_a',
      abState: {
        slotA: { priority: 15, successfulBoot: 0, triesRemaining: 2 },
        slotB: { priority: 14, successfulBoot: 0, triesRemaining: 3 },
        lastBoot: 1,
        crcValid: true,
      },
    });
    expect(isAbActiveSlotConfirmed('_a', trialA.abState)).toBe(false);
    expect(() => assertActiveSlotConfirmedForInactiveFlash(trialA)).toThrow(/尚未完成启动固化确认/);

    const pendingSwitch = makeOverview({
      activeSlot: '_a',
      abState: {
        slotA: { priority: 14, successfulBoot: 0, triesRemaining: 3 },
        slotB: { priority: 15, successfulBoot: 0, triesRemaining: 3 },
        lastBoot: 0,
        crcValid: true,
      },
    });
    expect(isAbActiveSlotConfirmed('_a', pendingSwitch.abState)).toBe(false);
    expect(() => assertActiveSlotConfirmedForInactiveFlash(pendingSwitch)).toThrow(/尚未完成启动固化确认/);
  });

  it('blocks building or flashing when Golden Stock backup is missing', async () => {
    const fakeAdb = {} as unknown as AdbClient;
    await expect(
      flashHardenedInactiveSlot({
        adb: fakeAdb,
        serial: 'SYNTHETIC0000001',
        verifiedBackupDir: null,
        options: { rootPassword: 'synthetic-password' },
        hostAdbPublicKeyLine: SYNTHETIC_ADB_PUBLIC_KEY,
      }),
    ).rejects.toThrow(/尚未完成或关联原厂全量母盘备份/);

    await expect(
      restoreStockInactiveSlot({
        adb: fakeAdb,
        serial: 'SYNTHETIC0000001',
        verifiedBackupDir: null,
      }),
    ).rejects.toThrow(/尚未关联原厂全量母盘备份目录/);
  });

  it.each(['', '   ', 'not-a-key', `${'A'.repeat(200)}\nsecond-line`])(
    'refuses to build an image without a valid rescue ADB key (%j) before touching the device',
    async (hostAdbPublicKeyLine) => {
      await expect(
        buildDerivedModImage({
          adb: {} as unknown as AdbClient,
          serial: 'SYNTHETIC0000001',
          goldenBackupDir: null,
          imagesRootDir: path.join(os.tmpdir(), 'ydopen-unused-images'),
          options: { rootPassword: 'synthetic-password' },
          hostAdbPublicKeyLine,
        }),
      ).rejects.toThrow(/ADB 公钥缺失或格式无效/);
    },
  );

  it('derives a modded image purely from Golden Stock into $YDOPEN_HOME/images/ and reuses it for both switch-and-reboot and sync-standby-only without rebuilding', async () => {
    const fixture = createHomeFixture();
    const binsDir = createArm32BinsFixture();
    try {
      const derivedErofs = buildSyntheticErofsImage(2, 0x77);
      const derivedSha = sha256Hex(derivedErofs);
      const shellCalls: string[] = [];
      const pushedDestinations: string[] = [];
      let activeSlot: '_a' | '_b' = '_b';
      let rebootTriggered = 0;

      const fakeAdb = {
        identity: async () => 'uid=0(root) gid=0(root)',
        runRaw: async (args: string[]) => {
          if (args.includes('reboot')) {
            rebootTriggered += 1;
          }
          return { stdout: '', stderr: '' };
        },
        shell: async (_serial: string, script: string) => {
          shellCalls.push(script);
          if (script.includes('===CMDLINE===')) {
            return buildProbeStdout({
              activeSlot,
              hardened: activeSlot === '_a',
              slotASuccessful: 0,
              slotBSuccessful: 0,
            });
          }
          if (script.includes('/userdisk/ydopen/bin/ydopen-agent --version')) {
            return 'ydopen-agent 0.1.0\n';
          }
          if (script.includes('sha256sum "$STAGE/stock-base.erofs"')) {
            return `${fixture.stockSha256}  /userdisk/ydopen/stage/stock-base.erofs\n`;
          }
          if (script.includes('ACTUAL_SIZE=') && script.includes('new-system.erofs')) {
            return `ACTUAL_SIZE=${derivedErofs.length}\n${derivedSha}  /userdisk/ydopen/stage/new-system.erofs\n`;
          }
          if (script.includes('ACTUAL_SIZE=') && script.includes('flash-target.erofs')) {
            return `ACTUAL_SIZE=${derivedErofs.length}\n${derivedSha}  /userdisk/ydopen/stage/flash-target.erofs\n`;
          }
          if (script.includes('head -c') && script.includes('sha256sum')) {
            return `${fixture.bootSha256}  -\n`;
          }
          if (script.includes('drop_caches')) {
            return `${derivedSha}  -\n`;
          }
          return '';
        },
        pull: async (_serial: string, remotePath: string, localPath: string) => {
          if (remotePath.endsWith('active-sb.bin') || remotePath.endsWith('new-sb.bin')) {
            fs.writeFileSync(localPath, derivedErofs.subarray(0, 4096));
          } else if (remotePath.endsWith('/etc/shadow')) {
            fs.writeFileSync(localPath, 'root:*:19000:0:99999:7:::\n', 'utf8');
          } else if (remotePath.endsWith('new-system.erofs')) {
            fs.writeFileSync(localPath, derivedErofs);
          }
        },
        push: async (_serial: string, _localPath: string, remotePath: string) => {
          pushedDestinations.push(remotePath);
        },
      } as unknown as AdbClient;

      // 1) Derive modded image purely from Golden Stock (never mounts active live rootDev /dev/mmcblk0p13!).
      const manifest = await buildDerivedModImage({
        adb: fakeAdb,
        serial: 'SYNTHETIC0000001',
        goldenBackupDir: fixture.goldenDir,
        imagesRootDir: fixture.imagesDir,
        options: {
          rootPassword: 'synthetic-mod-password',
          label: '首发魔改镜像 #1',
        },
        hostAdbPublicKeyLine: SYNTHETIC_ADB_PUBLIC_KEY,
        customDeviceBinsDir: binsDir,
      });

      expect(manifest.recipeId).toBe('cv1813-x8-gen1');
      expect(manifest.recipeRev).toBe(1);
      expect(manifest.sha256).toBe(derivedSha);
      expect(manifest.label).toBe('首发魔改镜像 #1');
      expect(pushedDestinations).toContain('/userdisk/ydopen/stage/stock-base.erofs');
      expect(pushedDestinations).toContain('/userdisk/ydopen/stage/rootfs/etc/ydopen/adb_keys');
      expect(
        shellCalls.some((cmd) =>
          cmd.includes(
            `grep -Fq '${SYNTHETIC_ADB_PUBLIC_KEY.split(' ')[0]}' "$STAGE/mnt/etc/ydopen/adb_keys"`,
          ),
        ),
      ).toBe(true);
      expect(
        shellCalls.some((cmd) => cmd.includes('mount -t erofs -o ro /dev/mmcblk0p')),
      ).toBe(false);

      const listed = listDerivedImages(fixture.imagesDir);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.imageId).toBe(manifest.imageId);
      const verified = await verifyDerivedImageDirectory(
        path.join(fixture.imagesDir, manifest.imageId),
      );
      expect(verified.valid).toBe(true);

      // 2) Flash & Switch from stock _b -> inactive _a (/dev/mmcblk0p12): runs --misc=other + reboot!
      const mkfsPackCmd = '/userdisk/ydopen/bin/mkfs.erofs /userdisk/ydopen/stage/new-system.erofs';
      const mkfsCallsBeforeFlash = shellCalls.filter((c) => c.includes(mkfsPackCmd)).length;
      const firstFlash = await flashSystemImageToInactiveSlot({
        adb: fakeAdb,
        serial: 'SYNTHETIC0000001',
        imagesRootDir: fixture.imagesDir,
        backupsRootDir: fixture.backupsDir,
        request: {
          source: { kind: 'derived-image', imageId: manifest.imageId },
          postFlashAction: 'switch-and-reboot',
        },
        customDeviceBinsDir: binsDir,
      });
      expect(firstFlash.targetSlot).toBe('_a');
      expect(firstFlash.targetDevicePath).toBe('/dev/mmcblk0p12');
      expect(firstFlash.switchedAndRebooted).toBe(true);
      expect(rebootTriggered).toBe(1);
      expect(shellCalls.some((c) => c.includes('--misc=other'))).toBe(true);

      // 3) Simulate pen rebooted onto _a (confirmed by close_logo's --misc=now), then Sync Standby Slot Only (_b):
      //    reuses the exact same local `system.erofs` (zero mkfs.erofs rebuild!), writes _b, and does NOT run --misc=other or reboot!
      activeSlot = '_a';
      shellCalls.length = 0;
      const standbySync = await flashSystemImageToInactiveSlot({
        adb: fakeAdb,
        serial: 'SYNTHETIC0000001',
        imagesRootDir: fixture.imagesDir,
        backupsRootDir: fixture.backupsDir,
        request: {
          source: { kind: 'derived-image', imageId: manifest.imageId },
          postFlashAction: 'sync-standby-only',
        },
        customDeviceBinsDir: binsDir,
      });

      expect(standbySync.targetSlot).toBe('_b');
      expect(standbySync.targetDevicePath).toBe('/dev/mmcblk0p13');
      expect(standbySync.switchedAndRebooted).toBe(false);
      expect(rebootTriggered).toBe(1); // unchanged!
      expect(shellCalls.some((c) => c.includes('--misc=other'))).toBe(false);
      expect(shellCalls.filter((c) => c.includes(mkfsPackCmd)).length).toBe(0);
      expect(mkfsCallsBeforeFlash).toBe(1);

      // 4) Deleting derived image removes it from library while Golden Stock remains untouched.
      await deleteDerivedImageDirectory(fixture.imagesDir, manifest.imageId);
      expect(listDerivedImages(fixture.imagesDir)).toHaveLength(0);
      expect(fs.existsSync(fixture.goldenDir)).toBe(true);
    } finally {
      fs.rmSync(fixture.homeDir, { recursive: true, force: true });
      fs.rmSync(binsDir, { recursive: true, force: true });
    }
  });

  it('restores Golden Stock image into inactive slot and blocks cross-model restores', async () => {
    const fixture = createHomeFixture(SYNTHETIC_SUPPORTED_BOARD);
    try {
      const wrongModelAdb = {
        identity: async () => 'uid=0(root)',
        shell: async (_s: string, script: string) =>
          script.includes('===CMDLINE===')
            ? buildProbeStdout({
                activeSlot: '_a',
                hardened: true,
                slotASuccessful: 1,
                slotBSuccessful: 1,
                hardwareModel: 'Other Board X99',
              })
            : '',
        pull: async (_s: string, _r: string, localPath: string) => {
          fs.writeFileSync(localPath, fixture.stockImg.subarray(0, 4096));
        },
        push: async () => undefined,
      } as unknown as AdbClient;

      await expect(
        restoreStockInactiveSlot({
          adb: wrongModelAdb,
          serial: 'SYNTHETIC0000001',
          verifiedBackupDir: fixture.goldenDir,
          backupsRootDir: fixture.backupsDir,
          imagesRootDir: fixture.imagesDir,
        }),
      ).rejects.toThrow(/硬件板型不匹配/);

      const shellCalls: string[] = [];
      const goodAdb = {
        identity: async () => 'uid=0(root)',
        shell: async (_s: string, script: string) => {
          shellCalls.push(script);
          if (script.includes('===CMDLINE===')) {
            return buildProbeStdout({
              activeSlot: '_a',
              hardened: true,
              slotASuccessful: 0,
              slotBSuccessful: 0,
            });
          }
          if (script.includes('flash-target.erofs') && script.includes('ACTUAL_SIZE=')) {
            return `ACTUAL_SIZE=${fixture.stockImg.length}\n${fixture.stockSha256}  /userdisk/ydopen/stage/flash-target.erofs\n`;
          }
          if (script.includes('head -c') && script.includes('sha256sum')) {
            return `${fixture.bootSha256}  -\n`;
          }
          if (script.includes('drop_caches')) {
            return `${fixture.stockSha256}  -\n`;
          }
          return '';
        },
        pull: async (_s: string, _r: string, localPath: string) => {
          fs.writeFileSync(localPath, fixture.stockImg.subarray(0, 4096));
        },
        push: async () => undefined,
      } as unknown as AdbClient;

      const res = await restoreStockInactiveSlot({
        adb: goodAdb,
        serial: 'SYNTHETIC0000001',
        verifiedBackupDir: fixture.goldenDir,
        backupsRootDir: fixture.backupsDir,
        imagesRootDir: fixture.imagesDir,
      });

      expect(res).toEqual({
        mode: 'restore-stock',
        imageId: undefined,
        sourceSlot: '_b',
        targetSlot: '_b',
        targetDevicePath: '/dev/mmcblk0p13',
        imageBytes: fixture.stockImg.length,
        erofsBlocks: 2,
        sha256: fixture.stockSha256,
        switchedAndRebooted: false,
      });
      expect(
        shellCalls.some((cmd) =>
          cmd.includes('dd if=/userdisk/ydopen/stage/flash-target.erofs of=/dev/mmcblk0p13'),
        ),
      ).toBe(true);
      expect(shellCalls.some((cmd) => cmd.includes('of=/dev/mmcblk0p12'))).toBe(false);

      // Simulate rolling back an upgraded inactive boot_b (live hash differs from stock boot_b)
      const rollbackShellCalls: string[] = [];
      let bootFlashed = false;
      const rollbackAdb = {
        identity: async () => 'uid=0(root)',
        shell: async (_s: string, script: string) => {
          rollbackShellCalls.push(script);
          if (script.includes('===CMDLINE===')) {
            return buildProbeStdout({
              activeSlot: '_a',
              hardened: true,
              slotASuccessful: 0,
              slotBSuccessful: 0,
            });
          }
          if (script.includes('flash-target.erofs') && script.includes('ACTUAL_SIZE=')) {
            return `ACTUAL_SIZE=${fixture.stockImg.length}\n${fixture.stockSha256}  /userdisk/ydopen/stage/flash-target.erofs\n`;
          }
          if (script.includes('dd if="/userdisk/ydopen/stage/flash-boot.img"')) {
            bootFlashed = true;
            return `${fixture.bootSha256}  -\n`;
          }
          if (script.includes('head -c') && script.includes('sha256sum')) {
            return `${bootFlashed ? fixture.bootSha256 : 'f'.repeat(64)}  -\n`;
          }
          if (script.includes('drop_caches')) {
            return `${fixture.stockSha256}  -\n`;
          }
          return '';
        },
        pull: async (_s: string, _r: string, localPath: string) => {
          fs.writeFileSync(localPath, fixture.stockImg.subarray(0, 4096));
        },
        push: async () => undefined,
      } as unknown as AdbClient;

      const rollbackRes = await restoreStockInactiveSlot({
        adb: rollbackAdb,
        serial: 'SYNTHETIC0000001',
        verifiedBackupDir: fixture.goldenDir,
        backupsRootDir: fixture.backupsDir,
        imagesRootDir: fixture.imagesDir,
      });
      expect(rollbackRes.bootSynced).toEqual({
        partitionName: 'boot_b',
        devicePath: '/dev/mmcblk0p10',
        sizeBytes: 64,
        sha256: fixture.bootSha256,
      });
      expect(
        rollbackShellCalls.some((cmd) =>
          cmd.includes('dd if="/userdisk/ydopen/stage/flash-boot.img" of="/dev/mmcblk0p10"'),
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(fixture.homeDir, { recursive: true, force: true });
    }
  });
});
