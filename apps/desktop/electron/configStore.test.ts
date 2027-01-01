import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readDesktopConfig, updateDesktopConfig } from './configStore.js';
import { resolveYdopenPaths } from './paths.js';

describe('configStore', () => {
  it('returns defaults when missing and persists atomic updates', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-config-test-'));
    try {
      const paths = resolveYdopenPaths({ homeDirOverride: path.join(tmpRoot, 'home') });
      expect(readDesktopConfig(paths)).toEqual({
        selectedSerial: null,
        customAdbPath: null,
        verifiedBackupDir: null,
        defaultBackupParentDir: null,
        themeMode: 'system',
        wirelessDevices: [],
      });

      updateDesktopConfig(paths, { selectedSerial: '  SYNTHETIC0000001  ', themeMode: 'light' });
      expect(readDesktopConfig(paths)).toEqual({
        selectedSerial: 'SYNTHETIC0000001',
        customAdbPath: null,
        verifiedBackupDir: null,
        defaultBackupParentDir: null,
        themeMode: 'light',
        wirelessDevices: [],
      });

      updateDesktopConfig(paths, {
        wirelessDevices: [
          {
            id: 'SYNTHETIC0000001',
            label: 'Youdao X8',
            lastIps: ['192.0.2.10', '192.0.2.10', ''],
            port: 22,
            hostKeyPublic: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISyntheticHostKeyForUnitTestOnly001',
            hostKeyFingerprint: '256 SHA256:synthetic',
            pairedAt: '2026-01-01T00:00:00.000Z',
            lastConnectedAt: null,
          },
        ],
      });
      expect(readDesktopConfig(paths).wirelessDevices).toEqual([
        {
          id: 'SYNTHETIC0000001',
          label: 'Youdao X8',
          lastIps: ['192.0.2.10'],
          port: 22,
          hostKeyPublic: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISyntheticHostKeyForUnitTestOnly001',
          hostKeyFingerprint: '256 SHA256:synthetic',
          pairedAt: '2026-01-01T00:00:00.000Z',
          lastConnectedAt: null,
        },
      ]);

      fs.writeFileSync(
        paths.configFile,
        JSON.stringify({ selectedSerial: 'SYNTHETIC0000001', themeMode: 'unknown-value' }),
        'utf8',
      );
      expect(readDesktopConfig(paths).themeMode).toBe('system');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
