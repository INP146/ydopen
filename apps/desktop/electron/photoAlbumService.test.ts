import { describe, expect, it } from 'vitest';
import type { DeviceDirectoryListing } from '../shared/ipc.js';
import {
  assertAllowedPhotoRemotePath,
  buildSafeImportPhotoName,
  collectPhotosFromSource,
  getPhotoAlbumSource,
  guessImageMimeType,
  isSupportedPhotoFileName,
  parsePhotoTimestampFromName,
  resolveSubAlbumLabel,
} from './photoAlbumService.js';

describe('photoAlbumService', () => {
  it('recognizes supported image extensions and mime types', () => {
    expect(isSupportedPhotoFileName('IMG_20260922_103543.JPG')).toBe(true);
    expect(isSupportedPhotoFileName('note.png')).toBe(true);
    expect(isSupportedPhotoFileName('crop.bmp')).toBe(true);
    expect(isSupportedPhotoFileName('wordbook.db')).toBe(false);
    expect(guessImageMimeType('/userdisk/Pictures/a.JPG')).toBe('image/jpeg');
    expect(guessImageMimeType('/userdisk/Pictures/a.bmp')).toBe('image/bmp');
  });

  it('parses timestamps from stock camera and failed OCR filenames', () => {
    const ts1 = parsePhotoTimestampFromName('IMG_20260922_210934_401_1_FAKE0001.JPG');
    expect(ts1).not.toBeNull();
    const d1 = new Date(ts1!);
    expect(d1.getFullYear()).toBe(2026);
    expect(d1.getMonth()).toBe(8);
    expect(d1.getDate()).toBe(22);
    expect(d1.getHours()).toBe(21);
    expect(d1.getMinutes()).toBe(9);
    expect(d1.getSeconds()).toBe(34);
    expect(d1.getMilliseconds()).toBe(401);

    const ts2 = parsePhotoTimestampFromName('result_2026_09_17_19_38_13_1_crop.bmp');
    expect(ts2).not.toBeNull();
    const d2 = new Date(ts2!);
    expect(d2.getFullYear()).toBe(2026);
    expect(d2.getMonth()).toBe(8);
    expect(d2.getDate()).toBe(17);
    expect(d2.getHours()).toBe(19);

    expect(parsePhotoTimestampFromName('vacation_photo.png')).toBeNull();
  });

  it('enforces allowed album root paths and rejects traversal or non-images', () => {
    expect(
      assertAllowedPhotoRemotePath('/userdisk/Pictures/sample.jpg').source.id,
    ).toBe('pictures');
    expect(
      assertAllowedPhotoRemotePath(
        '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/little-p/a.JPG',
      ).source.id,
    ).toBe('ai-camera');

    expect(() => assertAllowedPhotoRemotePath('/userdisk/Pictures/../../etc/passwd')).toThrow();
    expect(() => assertAllowedPhotoRemotePath('/userdisk/database/wordbook.db')).toThrow();
    expect(() => assertAllowedPhotoRemotePath('/userdisk/Pictures/notes.txt')).toThrow();
  });

  it('generates collision-free import filenames', () => {
    const existing = new Set(['photo.jpg', 'photo_1.JPG']);
    expect(buildSafeImportPhotoName('new.png', existing)).toBe('new.png');
    expect(buildSafeImportPhotoName('photo.jpg', existing)).toBe('photo_2.jpg');
    expect(() => buildSafeImportPhotoName('archive.zip', existing)).toThrow();
  });

  it('recursively collects and sorts photos while ignoring missing directories', async () => {
    const tree: Record<string, DeviceDirectoryListing> = {
      '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera': {
        currentPath: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera',
        parentPath: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data',
        writable: true,
        fullFs: false,
        entries: [
          {
            name: 'little-p',
            path: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/little-p',
            kind: 'dir',
            sizeBytes: 0,
            modifiedAtMs: null,
            modeOctal: '0755',
            symlinkTarget: null,
          },
          {
            name: 'scantrans',
            path: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/scantrans',
            kind: 'dir',
            sizeBytes: 0,
            modifiedAtMs: null,
            modeOctal: '0755',
            symlinkTarget: null,
          },
        ],
      },
      '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/little-p': {
        currentPath:
          '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/little-p',
        parentPath: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera',
        writable: true,
        fullFs: false,
        entries: [
          {
            name: 'IMG_20260920_100000_000_1_FAKE.JPG',
            path: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/little-p/IMG_20260920_100000_000_1_FAKE.JPG',
            kind: 'file',
            sizeBytes: 12000,
            modifiedAtMs: 1700000000000,
            modeOctal: '0644',
            symlinkTarget: null,
          },
          {
            name: 'ignore.json',
            path: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/little-p/ignore.json',
            kind: 'file',
            sizeBytes: 20,
            modifiedAtMs: 1700000000000,
            modeOctal: '0644',
            symlinkTarget: null,
          },
        ],
      },
      '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/scantrans': {
        currentPath:
          '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/scantrans',
        parentPath: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera',
        writable: true,
        fullFs: false,
        entries: [
          {
            name: 'IMG_20260925_120000_000_1_FAKE.JPG',
            path: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera/scantrans/IMG_20260925_120000_000_1_FAKE.JPG',
            kind: 'file',
            sizeBytes: 25000,
            modifiedAtMs: 1700000005000,
            modeOctal: '0644',
            symlinkTarget: null,
          },
        ],
      },
    };

    const source = getPhotoAlbumSource('ai-camera');
    const result = await collectPhotosFromSource(source, async (dir) => {
      const hit = tree[dir];
      if (!hit) throw new Error('ENOENT');
      return hit;
    });

    expect(result.summary.count).toBe(2);
    expect(result.summary.totalBytes).toBe(37000);
    expect(result.photos[0]?.name).toBe('IMG_20260925_120000_000_1_FAKE.JPG');
    expect(result.photos[0]?.subAlbumLabel).toBe('拍照翻译');
    expect(result.photos[1]?.subAlbumLabel).toBe('小P老师');
    expect(resolveSubAlbumLabel('pictures', 'travel')).toBe('travel');
  });
});
