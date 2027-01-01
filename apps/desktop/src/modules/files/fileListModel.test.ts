import { describe, expect, it } from 'vitest';
import type { DeviceFileEntry } from '../../../shared/ipc.js';
import { computeRangeSelection, filterAndSortEntries } from './fileListModel.js';

const entry = (
  name: string,
  kind: DeviceFileEntry['kind'],
  sizeBytes = 0,
  modifiedAtMs: number | null = 1000,
): DeviceFileEntry => ({
  name,
  path: `/userdisk/${name}`,
  kind,
  sizeBytes,
  modifiedAtMs,
  modeOctal: kind === 'dir' ? '0755' : '0644',
  symlinkTarget: null,
});

describe('fileListModel', () => {
  const items: DeviceFileEntry[] = [
    entry('b.txt', 'file', 300, 2000),
    entry('docs', 'dir', 0, 1500),
    entry('a.txt', 'file', 100, 3000),
    entry('assets', 'dir', 0, 1000),
  ];

  it('keeps directories before files and sorts by name, size, and mtime', () => {
    expect(filterAndSortEntries(items, '', 'name', 'asc').map((e) => e.name)).toEqual([
      'assets',
      'docs',
      'a.txt',
      'b.txt',
    ]);

    expect(filterAndSortEntries(items, '', 'size', 'desc').map((e) => e.name)).toEqual([
      'docs',
      'assets',
      'b.txt',
      'a.txt',
    ]);

    expect(filterAndSortEntries(items, '', 'mtime', 'desc').map((e) => e.name)).toEqual([
      'docs',
      'assets',
      'a.txt',
      'b.txt',
    ]);
  });

  it('computes inclusive range selection in both directions', () => {
    const paths = ['/a', '/b', '/c', '/d'];
    expect(computeRangeSelection(paths, '/b', '/d')).toEqual(['/b', '/c', '/d']);
    expect(computeRangeSelection(paths, '/d', '/b')).toEqual(['/b', '/c', '/d']);
    expect(computeRangeSelection(paths, null, '/c')).toEqual(['/c']);
  });
});
