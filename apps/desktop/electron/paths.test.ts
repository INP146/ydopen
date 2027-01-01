import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ensureYdopenDirs, resolveYdopenPaths } from './paths.js';

describe('resolveYdopenPaths', () => {
  it('defaults to ~/.ydopen when YDOPEN_HOME is unset', () => {
    const resolved = resolveYdopenPaths({ env: {} });
    expect(resolved.homeDir).toBe(path.join(os.homedir(), '.ydopen'));
    expect(resolved.electronDir).toBe(path.join(os.homedir(), '.ydopen', 'electron'));
    expect(resolved.adbDir).toBe(path.join(os.homedir(), '.ydopen', 'adb'));
    expect(resolved.backupsDir).toBe(path.join(os.homedir(), '.ydopen', 'backups'));
    expect(resolved.imagesDir).toBe(path.join(os.homedir(), '.ydopen', 'images'));
  });

  it('uses YDOPEN_HOME when provided, including relative paths and ~/ expansion', () => {
    const devHome = resolveYdopenPaths({
      env: { YDOPEN_HOME: '.dev/home' },
    });
    expect(devHome.homeDir).toBe(path.resolve('.dev/home'));

    const scratch = resolveYdopenPaths({
      env: { YDOPEN_HOME: '.local/try/smoke-1' },
    });
    expect(scratch.homeDir).toBe(path.resolve('.local/try/smoke-1'));

    const tilde = resolveYdopenPaths({
      env: { YDOPEN_HOME: '~/custom-ydopen' },
    });
    expect(tilde.homeDir).toBe(path.join(os.homedir(), 'custom-ydopen'));

    const withInitCwd = resolveYdopenPaths({
      env: { YDOPEN_HOME: '.local/try/smoke', INIT_CWD: '/tmp/ydopen-workspace-root' },
    });
    expect(withInitCwd.homeDir).toBe('/tmp/ydopen-workspace-root/.local/try/smoke');
  });

  it('creates all unified home subdirectories via ensureYdopenDirs', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-paths-test-'));
    try {
      const targetHome = path.join(tmpRoot, 'home');
      const paths = resolveYdopenPaths({ homeDirOverride: targetHome });
      ensureYdopenDirs(paths);
      for (const dir of [
        paths.homeDir,
        paths.adbDir,
        paths.toolsDir,
        paths.backupsDir,
        paths.imagesDir,
        paths.otaPackagesDir,
        paths.logsDir,
        paths.electronDir,
      ]) {
        expect(fs.statSync(dir).isDirectory()).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
