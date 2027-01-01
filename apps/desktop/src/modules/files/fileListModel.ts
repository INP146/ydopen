import type { DeviceFileEntry } from '../../../shared/ipc.js';

export type FileSortKey = 'name' | 'size' | 'mtime';
export type SortDirection = 'asc' | 'desc';

/**
 * 过滤并排序目录条目：目录始终优先排在文件前面，组内按指定字段与方向排序。
 */
export function filterAndSortEntries(
  entries: DeviceFileEntry[],
  searchQuery: string,
  sortKey: FileSortKey,
  sortDir: SortDirection,
): DeviceFileEntry[] {
  const keyword = searchQuery.trim().toLowerCase();
  const filtered = keyword
    ? entries.filter((entry) => entry.name.toLowerCase().includes(keyword))
    : [...entries];

  const factor = sortDir === 'asc' ? 1 : -1;

  return filtered.sort((a, b) => {
    const aIsDir = a.kind === 'dir' ? 0 : 1;
    const bIsDir = b.kind === 'dir' ? 0 : 1;
    if (aIsDir !== bIsDir) return aIsDir - bIsDir;

    let diff = 0;
    if (sortKey === 'size') {
      const aSize = a.kind === 'file' ? a.sizeBytes : -1;
      const bSize = b.kind === 'file' ? b.sizeBytes : -1;
      diff = aSize - bSize;
    } else if (sortKey === 'mtime') {
      diff = (a.modifiedAtMs ?? 0) - (b.modifiedAtMs ?? 0);
    }
    if (diff !== 0) return diff * factor;

    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) * factor;
  });
}

/** 计算 Shift+点击 连续区间选中的路径列表 */
export function computeRangeSelection(
  orderedPaths: string[],
  anchorPath: string | null,
  targetPath: string,
): string[] {
  const targetIdx = orderedPaths.indexOf(targetPath);
  if (targetIdx < 0) return [];
  const anchorIdx = anchorPath ? orderedPaths.indexOf(anchorPath) : -1;
  if (anchorIdx < 0) return [targetPath];
  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  return orderedPaths.slice(start, end + 1);
}
