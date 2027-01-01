import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildMiniappAmrFromSource,
  generateDefaultAppIconPng,
} from './miniappBuilder.js';
import { YDOPEN_MINIAPP_ID } from './miniappService.js';
import { parsePngDimensions } from './toolboxUtils.js';

describe('miniappBuilder (QuickJS 2020-07-05 bytecode .amr packager)', () => {
  it('generates a valid 120x120 RGBA PNG launcher icon matching stock X8 desktop dimensions', () => {
    const png = generateDefaultAppIconPng();
    expect(parsePngDimensions(png)).toEqual({ width: 120, height: 120 });
  });

  it('compiles the bundled Ydopen companion miniapp modular sources cleanly', async () => {
    const companionDir = path.resolve(import.meta.dirname, '..', '..', 'device', 'miniapp');
    const built = await buildMiniappAmrFromSource({
      sourceDir: companionDir,
      appId: YDOPEN_MINIAPP_ID,
      appName: 'Ydopen',
      version: '0.1.0',
    });
    expect(built.compiledModules).toEqual([
      'api.js.bin',
      'app.js.bin',
      'format.js.bin',
      'index.js.bin',
      'ui.js.bin',
      'views-system.js.bin',
      'views-tools.js.bin',
    ]);
    expect(built.sizeBytes).toBeGreaterThan(4096);
  });

  it('compiles multi-module Falcon JS sources into a deterministic .amr archive and catches syntax errors', async () => {
    const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-miniapp-builder-test-'));
    try {
      const srcDir = path.join(tmpProject, 'src');
      fs.mkdirSync(path.join(srcDir, 'utils'), { recursive: true });
      fs.writeFileSync(
        path.join(srcDir, 'utils', 'greeting.js'),
        'export function greet(name) { return "Hello " + name; }\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(srcDir, 'app.js'),
        'class DemoApp extends $falcon.App {} export default DemoApp;\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(srcDir, 'index.js'),
        'import { greet } from "./utils/greeting.js";\nexport default class Page extends $falcon.Page { title() { return greet("X8"); } }\n',
        'utf8',
      );

      const outAmr = path.join(tmpProject, 'out', 'demo.amr');
      const res1 = await buildMiniappAmrFromSource({
        sourceDir: tmpProject,
        appId: '8009000000000088',
        appName: 'DemoApp',
        version: '0.2.0',
        outputAmrPath: outAmr,
      });
      const res2 = await buildMiniappAmrFromSource({
        sourceDir: tmpProject,
        appId: '8009000000000088',
        appName: 'DemoApp',
        version: '0.2.0',
      });

      expect(res1.amrBytes.readUInt32LE(0)).toBe(0x04034b50);
      expect(res1.compiledModules).toEqual([
        'app.js.bin',
        'index.js.bin',
        'utils/greeting.js.bin',
      ]);
      // Deterministic reproducible archive hash
      expect(res1.sha256).toBe(res2.sha256);
      expect(fs.existsSync(outAmr)).toBe(true);

      // Introduce a JS syntax error and ensure QuickJS compile rejects with module filename
      fs.writeFileSync(path.join(srcDir, 'index.js'), 'export default function ( { broken\n', 'utf8');
      await expect(
        buildMiniappAmrFromSource({
          sourceDir: tmpProject,
          appId: '8009000000000088',
        }),
      ).rejects.toThrow(/index\.js/);
    } finally {
      fs.rmSync(tmpProject, { recursive: true, force: true });
    }
  });

  it('evaluates companion miniapp pure formatting, slot confirmation, app sorting and log tail rules', async () => {
    const formatUrl = pathToFileURL(
      path.resolve(import.meta.dirname, '..', '..', 'device', 'miniapp', 'src', 'format.js'),
    ).href;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fmt = (await import(formatUrl)) as Record<string, any>;
    const {
      YDOPEN_COMPANION_APP_ID,
      calcDiskStats,
      calcMemoryStats,
      classifyInstalledApp,
      deriveServiceSummary,
      formatUptime,
      isSlotConfirmed,
      parseLogTailLines,
      sortAndFilterApps,
      truncateVisual,
    } = fmt;

    expect(formatUptime(42)).toBe('42s');
    expect(formatUptime(125)).toBe('2m 5s');
    expect(formatUptime(7380)).toBe('2h 3m');
    expect(formatUptime(93600)).toBe('1d 2h');

    const mem = calcMemoryStats({ totalKb: 270336, availableKb: 166912 });
    expect(mem.totalMb).toBe(264);
    expect(mem.usedMb).toBe(101);
    expect(mem.percent).toBe(38);
    expect(mem.tone).toBe('emerald');

    const disk = calcDiskStats({
      totalBytes: 50 * 1024 * 1024 * 1024,
      freeBytes: 10 * 1024 * 1024 * 1024,
    });
    expect(disk.percent).toBe(80);
    expect(disk.tone).toBe('amber');

    expect(truncateVisual('Ydopen 词典笔控制面板测试超长文本', 16)).toBe('Ydopen 词典笔控…');
    expect(truncateVisual('short-ascii', 16)).toBe('short-ascii');

    // Youdao X8 rkbootloader.cpp slot confirmation: successfulBoot=0, triesRemaining=3, lastBoot=0
    const confirmedAState = {
      crcValid: true,
      lastBoot: 0,
      slotA: { priority: 15, successfulBoot: 0, triesRemaining: 3 },
      slotB: { priority: 14, successfulBoot: 0, triesRemaining: 3 },
    };
    expect(isSlotConfirmed('_a', confirmedAState)).toBe(true);
    expect(isSlotConfirmed('_b', confirmedAState)).toBe(false);

    // Unconfirmed trial boot after `--misc=other`: triesRemaining decremented to 2, lastBoot still 1
    const trialAState = {
      crcValid: true,
      lastBoot: 1,
      slotA: { priority: 15, successfulBoot: 0, triesRemaining: 2 },
      slotB: { priority: 14, successfulBoot: 0, triesRemaining: 3 },
    };
    expect(isSlotConfirmed('_a', trialAState)).toBe(false);

    // App classification & priority ordering: custom -> companion -> official-ext -> system
    const sampleApps = [
      { appId: '8080272425914438', appName: '设置', version: '2.61.0', supportUninstall: false, isSystemApp: true },
      { appId: '8001725935438060', appName: '背单词', version: '2.61.1', supportUninstall: true, isSystemApp: false },
      { appId: YDOPEN_COMPANION_APP_ID, appName: 'Ydopen', version: '0.1.0', supportUninstall: true, isSystemApp: false },
      { appId: '8009000000000099', appName: '自制阅读器', version: '0.2.0', supportUninstall: true, isSystemApp: false },
    ];
    expect(classifyInstalledApp(sampleApps[3]).kind).toBe('custom');
    expect(classifyInstalledApp(sampleApps[2]).kind).toBe('companion');
    expect(classifyInstalledApp(sampleApps[1]).kind).toBe('official-ext');
    expect(classifyInstalledApp(sampleApps[0]).kind).toBe('system');

    const userList = sortAndFilterApps(sampleApps, 'user');
    expect(userList.map((a: { appId: string }) => a.appId)).toEqual([
      '8009000000000099',
      YDOPEN_COMPANION_APP_ID,
      '8001725935438060',
    ]);

    const svc = deriveServiceSummary(
      { enabled: true, active: true, running: true, pid: 412, port: 22 },
      { adbEnabled: true, adbActive: true, adbRunning: false, usbAttached: false, adbKeysCount: 2 },
      { enabled: true, active: true, flagPresent: true },
    );
    expect(svc.ssh.shortLabel).toBe('运行中');
    expect(svc.adb.shortLabel).toBe('待插线');
    expect(svc.adb.adbKeysCount).toBe(2);
    expect(svc.guard.shortLabel).toBe('保护中');
    expect(svc.guard.flagPresent).toBe(true);

    const parsedLogs = parseLogTailLines(
      '2026-12-30 10:00:00 INFO [worker] ready\n2026-12-30 10:00:01 WARN [ssh] retry\n2026-12-30 10:00:02 ERROR [usb] failed\n',
      10,
      80,
    );
    expect(parsedLogs.map((l: { level: string }) => l.level)).toEqual(['info', 'warn', 'error']);

    const newestFirstLogs = parseLogTailLines(
      '2026-12-30 10:00:00 INFO [worker] ready\n2026-12-30 10:00:02 ERROR [usb] failed\n',
      10,
      80,
      true,
    );
    expect(newestFirstLogs.map((l: { level: string }) => l.level)).toEqual(['error', 'info']);
  });
});
