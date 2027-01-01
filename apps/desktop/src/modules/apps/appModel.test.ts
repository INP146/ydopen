import { describe, expect, it } from 'vitest';
import type { InstalledMiniappSummary } from '../../../shared/ipc.js';
import { filterInstalledApps } from './appModel.js';

const app = (
  appId: string,
  appName: string,
  opts: Partial<InstalledMiniappSummary> = {},
): InstalledMiniappSummary => ({
  appId,
  appName,
  version: '1.0.0',
  isSystemApp: false,
  isCompanion: false,
  supportUninstall: true,
  ...opts,
});

describe('filterInstalledApps', () => {
  const list: InstalledMiniappSummary[] = [
    app('1000', '词典', { isSystemApp: true, supportUninstall: false }),
    app('8001', '扫雷'),
    app('8000', 'Ydopen 面板', { isCompanion: true }),
    app('1001', '设置', { isSystemApp: true, supportUninstall: false }),
  ];

  it('默认按配套、自装、系统预置的顺序排列并统计数量', () => {
    const res = filterInstalledApps(list, 'all', '');
    expect(res.totalCount).toBe(4);
    expect(res.userCount).toBe(2);
    expect(res.systemCount).toBe(2);
    expect(res.items.map((a) => a.appId)).toEqual(['8000', '8001', '1000', '1001']);
  });

  it('支持按分类和名称 / App ID 搜索过滤', () => {
    expect(filterInstalledApps(list, 'user', '').items.map((a) => a.appId)).toEqual([
      '8000',
      '8001',
    ]);
    expect(filterInstalledApps(list, 'system', '').items.map((a) => a.appId)).toEqual([
      '1000',
      '1001',
    ]);
    expect(filterInstalledApps(list, 'all', '扫雷').items.map((a) => a.appId)).toEqual(['8001']);
    expect(filterInstalledApps(list, 'all', '1001').items.map((a) => a.appId)).toEqual(['1001']);
  });
});
