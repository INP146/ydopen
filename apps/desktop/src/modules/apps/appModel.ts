import type { InstalledMiniappSummary } from '../../../shared/ipc.js';

export type AppFilter = 'all' | 'user' | 'system';

export interface FilteredAppsResult {
  items: InstalledMiniappSummary[];
  totalCount: number;
  userCount: number;
  systemCount: number;
}

function appPriority(app: InstalledMiniappSummary): number {
  if (app.isCompanion) return 0;
  if (!app.isSystemApp) return 1;
  return 2;
}

/**
 * 按「Ydopen 配套 → 第三方/自制 → 系统预置」排序，并按分类和关键词过滤。
 */
export function filterInstalledApps(
  apps: InstalledMiniappSummary[],
  filter: AppFilter,
  query: string,
): FilteredAppsResult {
  const userCount = apps.filter((a) => !a.isSystemApp).length;
  const systemCount = apps.length - userCount;
  const keyword = query.trim().toLowerCase();

  const items = apps
    .filter((app) => {
      if (filter === 'user' && app.isSystemApp) return false;
      if (filter === 'system' && !app.isSystemApp) return false;
      if (!keyword) return true;
      return (
        app.appName.toLowerCase().includes(keyword) ||
        app.appId.toLowerCase().includes(keyword)
      );
    })
    .sort((a, b) => {
      const diff = appPriority(a) - appPriority(b);
      if (diff !== 0) return diff;
      return a.appName.localeCompare(b.appName, 'zh-CN');
    });

  return {
    items,
    totalCount: apps.length,
    userCount,
    systemCount,
  };
}
