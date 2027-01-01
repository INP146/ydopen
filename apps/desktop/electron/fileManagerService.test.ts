import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertNotBinaryBuffer,
  buildLocalUploadPlan,
  isWritableDevicePath,
  normalizeOctalMode,
  normalizeRemoteDevicePath,
  shellQuotePosix,
} from './fileManagerService.js';

describe('fileManagerService', () => {
  it('enforces /userdisk sandbox by default and protects critical paths in fullFs mode', () => {
    expect(normalizeRemoteDevicePath(undefined)).toBe('/userdisk');
    expect(normalizeRemoteDevicePath('/userdisk/books/')).toBe('/userdisk/books');

    // Escape out of /userdisk is rejected when fullFs is false
    expect(() => normalizeRemoteDevicePath('/userdisk/../etc/shadow')).toThrow();
    expect(() => normalizeRemoteDevicePath('/etc/Version')).toThrow();

    // fullFs allows reading /etc, blocks writing /etc, and always blocks /dev
    expect(normalizeRemoteDevicePath('/etc/Version', { fullFs: true })).toBe('/etc/Version');
    expect(() =>
      normalizeRemoteDevicePath('/etc/Version', { fullFs: true, forWrite: true }),
    ).toThrow();
    expect(() => normalizeRemoteDevicePath('/dev/mmcblk0p12', { fullFs: true })).toThrow();

    // Destructive actions on root mounts or agent binary are strictly blocked
    expect(() =>
      normalizeRemoteDevicePath('/userdisk', { forWrite: true, forDestructive: true }),
    ).toThrow();
    expect(() =>
      normalizeRemoteDevicePath('/userdisk/ydopen/bin/ydopen-agent', {
        forWrite: true,
        forDestructive: true,
      }),
    ).toThrow();
  });

  it('recursively plans folder and file uploads preserving relative structure', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-upload-plan-'));
    try {
      const bookFolder = path.join(tmp, '词库包');
      fs.mkdirSync(path.join(bookFolder, 'sub'), { recursive: true });
      fs.writeFileSync(path.join(bookFolder, '.DS_Store'), 'junk');
      fs.writeFileSync(path.join(bookFolder, 'oxford.mdx'), '123456');
      fs.writeFileSync(path.join(bookFolder, 'sub', 'readme.txt'), 'abc');

      const plan = buildLocalUploadPlan([bookFolder], '/userdisk/dicts');
      expect(plan.map((p) => ({ kind: p.kind, remotePath: p.remotePath }))).toEqual([
        { kind: 'dir', remotePath: '/userdisk/dicts/词库包' },
        { kind: 'file', remotePath: '/userdisk/dicts/词库包/oxford.mdx' },
        { kind: 'dir', remotePath: '/userdisk/dicts/词库包/sub' },
        { kind: 'file', remotePath: '/userdisk/dicts/词库包/sub/readme.txt' },
      ]);

      expect(shellQuotePosix("/userdisk/it's a book.epub")).toBe("'/userdisk/it'\\''s a book.epub'");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('guards text editing against read-only partitions and binary buffers', () => {
    expect(isWritableDevicePath('/userdisk/notes.txt', false)).toBe(true);
    expect(isWritableDevicePath('/etc/Version', true)).toBe(false);
    expect(isWritableDevicePath('/userdisk/ydopen/bin/ydopen-agent', false)).toBe(false);

    expect(() => assertNotBinaryBuffer(Buffer.from('hello 世界\n', 'utf8'))).not.toThrow();
    expect(() => assertNotBinaryBuffer(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00]))).toThrow(
      /二进制/,
    );

    expect(normalizeOctalMode('755')).toBe('0755');
    expect(normalizeOctalMode('0644')).toBe('0644');
    expect(() => normalizeOctalMode('0999')).toThrow(/无效的八进制权限值/);
    expect(() => normalizeOctalMode('77777')).toThrow(/无效的八进制权限值/);
  });
});
