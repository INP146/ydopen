import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildYdopenReleaseMetadata } from './initTemplates.js';
import {
  CV1813_X8_GEN1_RECIPE,
  assertStockCompatibleWithRecipe,
  buildRootfsAnchorCheckScript,
  isOsVersionInRange,
  parseYdopenRelease,
} from './modRecipe.js';

function populateSyntheticStockRootfs(rootDir: string): void {
  const dirs = ['etc/init.d', 'usr/sbin', 'usr/bin'];
  for (const d of dirs) {
    fs.mkdirSync(path.join(rootDir, d), { recursive: true });
  }
  fs.writeFileSync(path.join(rootDir, 'etc/shadow'), 'root:*:19000:0:99999:7:::\n', {
    mode: 0o600,
  });
  for (const rel of [
    'etc/init.d/rcS',
    'usr/sbin/sshd',
    'usr/bin/ssh-keygen',
    'usr/bin/update_engine',
    'usr/bin/adbd',
    'usr/bin/runOtaMgr',
  ]) {
    fs.writeFileSync(path.join(rootDir, rel), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
}

describe('ModRecipe cv1813-x8-gen1 stock framing & release metadata', () => {
  it('matches supported Cvitek CV1813 Youdao X8 hardware models and OS version range', () => {
    expect(isOsVersionInRange('4.60.0', '4.60.0', '4.62.0')).toBe(true);
    expect(isOsVersionInRange('4.61.0', '4.60.0', '4.62.0')).toBe(true);
    expect(isOsVersionInRange('4.61.99', '4.60.0', '4.62.0')).toBe(true);
    expect(isOsVersionInRange('4.59.9', '4.60.0', '4.62.0')).toBe(false);
    expect(isOsVersionInRange('4.62.0', '4.60.0', '4.62.0')).toBe(false);
    expect(isOsVersionInRange('unknown', '4.60.0', '4.62.0')).toBe(false);

    expect(() =>
      assertStockCompatibleWithRecipe(CV1813_X8_GEN1_RECIPE, {
        hardwareModel: 'Cvitek Cv1813 for Youdao Y18 V0 version',
        osVersion: '4.61.0',
      }),
    ).not.toThrow();

    expect(() =>
      assertStockCompatibleWithRecipe(CV1813_X8_GEN1_RECIPE, {
        hardwareModel: 'Other Board X99',
        osVersion: '4.61.0',
      }),
    ).toThrow(/不在配方 cv1813-x8-gen1 支持范围内/);

    expect(() =>
      assertStockCompatibleWithRecipe(CV1813_X8_GEN1_RECIPE, {
        hardwareModel: 'Cvitek Cv1813 for Youdao Y18 V0 version',
        osVersion: '5.0.0',
      }),
    ).toThrow(/不在配方 cv1813-x8-gen1 已验证范围内/);
  });

  it('verifies rootfs anchors and blocks deriving on non-pristine stock unless allowAlreadyHardened is set', () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-recipe-anchors-'));
    try {
      populateSyntheticStockRootfs(rootDir);

      // 1) Pristine stock rootfs passes strict anchor check.
      const strictScript = buildRootfsAnchorCheckScript(rootDir, CV1813_X8_GEN1_RECIPE);
      expect(spawnSync('sh', ['-c', strictScript]).status).toBe(0);

      // 2) Missing critical binary (e.g. /usr/sbin/sshd) fails anchor check.
      fs.rmSync(path.join(rootDir, 'usr/sbin/sshd'));
      const missingRes = spawnSync('sh', ['-c', strictScript], { encoding: 'utf8' });
      expect(missingRes.status).not.toBe(0);
      expect(missingRes.stderr).toContain('/usr/sbin/sshd');

      // Restore /usr/sbin/sshd, then simulate already-hardened rootfs.
      fs.writeFileSync(path.join(rootDir, 'usr/sbin/sshd'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      fs.renameSync(
        path.join(rootDir, 'usr/bin/runOtaMgr'),
        path.join(rootDir, 'usr/bin/runOtaMgr.orig'),
      );
      fs.writeFileSync(path.join(rootDir, 'etc/ydopen-release'), 'schema=2\n', 'utf8');

      // 3) Strict stock mode rejects already-modded rootfs.
      const moddedStrict = spawnSync('sh', ['-c', strictScript], { encoding: 'utf8' });
      expect(moddedStrict.status).not.toBe(0);
      expect(moddedStrict.stderr).toContain('非纯净母盘');

      // 4) Explicit allowAlreadyHardened mode accepts runOtaMgr.orig.
      const hardenedAllowed = buildRootfsAnchorCheckScript(rootDir, CV1813_X8_GEN1_RECIPE, {
        allowAlreadyHardened: true,
      });
      expect(spawnSync('sh', ['-c', hardenedAllowed]).status).toBe(0);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('round-trips /etc/ydopen-release metadata and tolerates legacy schema=1', () => {
    const raw = buildYdopenReleaseMetadata({
      recipeId: 'cv1813-x8-gen1',
      recipeRev: 1,
      osVersion: '4.61.0',
      baseBackupId: 'stock-4.61.0-slot_b-20261227',
      bakedAgentVersion: '0.1.0',
      builtAtIso: '2026-12-27T22:00:00.000Z',
    });

    expect(raw).not.toContain('sshd_fallback_config');
    expect(parseYdopenRelease(`${raw}# comment\nfuture_key=xyz\n`)).toEqual({
      schema: 2,
      recipeId: 'cv1813-x8-gen1',
      recipeRev: 1,
      osVersion: '4.61.0',
      baseBackupId: 'stock-4.61.0-slot_b-20261227',
      bakedAgentVersion: '0.1.0',
      builtAt: '2026-12-27T22:00:00.000Z',
    });

    expect(
      parseYdopenRelease('schema=1\nsource_slot=_b\ntarget_slot=_a\nos_version=4.61.0\n'),
    ).toEqual({
      schema: 1,
      recipeId: null,
      recipeRev: null,
      osVersion: '4.61.0',
      baseBackupId: null,
      bakedAgentVersion: null,
      builtAt: null,
    });
  });
});
