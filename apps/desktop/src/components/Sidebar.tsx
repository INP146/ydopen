import {
  AppWindow,
  FileText,
  FolderOpen,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  Server,
  Settings2,
  type LucideIcon,
} from 'lucide-react';
import type { AppSnapshot } from '../../shared/ipc.js';
import classNotesIconUrl from '../assets/stock-icons/classnotes.png';
import photosIconUrl from '../assets/stock-icons/photos.png';
import reciterIconUrl from '../assets/stock-icons/reciter.png';
import stockConfigIconUrl from '../assets/stock-icons/stockconfig.png';
import wordbookIconUrl from '../assets/stock-icons/wordbook.png';
import { cn } from '../lib/utils.js';
import { needsAttention } from '../modules/services/serviceModel.js';
import type { ToolboxModuleKey } from '../navigation.js';
import { Badge } from './ui/badge.js';

export interface SidebarProps {
  activeModule: ToolboxModuleKey;
  snapshot: AppSnapshot | null;
  onSelectModule: (key: ToolboxModuleKey) => void;
}

interface NavItemDescriptor {
  key: ToolboxModuleKey;
  title: string;
  subtitle: string;
  icon?: LucideIcon;
  iconSrc?: string;
  badgeText?: string;
  badgeVariant?: 'success' | 'warning' | 'secondary';
}

export function Sidebar({ activeModule, snapshot, onSelectModule }: SidebarProps) {
  const goldenCount = snapshot?.backups.filter((b) => b.isGoldenStock).length ?? 0;
  const appCount = snapshot?.installedApps.length ?? 0;
  const agentOnline = Boolean(snapshot?.agent.reachable);
  const servicesAttention = Boolean(
    snapshot?.agent.customServicesPaused || snapshot?.agent.services.some(needsAttention),
  );

  const workbenchItems: NavItemDescriptor[] = [
    {
      key: 'overview',
      title: '设备概览',
      subtitle: '实机状态与快捷控制',
      icon: LayoutDashboard,
      badgeText: snapshot?.root.overview?.activeSlotHardened
        ? '已硬化'
        : snapshot?.root.connected
          ? '原厂态'
          : undefined,
      badgeVariant: snapshot?.root.overview?.activeSlotHardened ? 'success' : 'warning',
    },
    {
      key: 'apps',
      title: '应用管理',
      subtitle: 'Falcon 小程序与快编',
      icon: AppWindow,
      badgeText: appCount > 0 ? `${appCount}` : undefined,
      badgeVariant: 'secondary',
    },
    {
      key: 'files',
      title: '文件管理',
      subtitle: '/userdisk 资料传输',
      icon: FolderOpen,
    },
  ];

  const stockAppItems: NavItemDescriptor[] = [
    {
      key: 'photos',
      title: '相册',
      subtitle: '词典笔相册 · AI 拍照',
      iconSrc: photosIconUrl,
    },
    {
      key: 'wordbook',
      title: '词本与历史',
      subtitle: '生词本 · 查词历史 · 导出',
      iconSrc: wordbookIconUrl,
    },
    {
      key: 'classnotes',
      title: '课堂笔记',
      subtitle: '录音转写 · 字幕 · 笔记导出',
      iconSrc: classNotesIconUrl,
    },
    {
      key: 'reciter',
      title: '背单词',
      subtitle: '词书进度 · 打卡 · 词表导出',
      iconSrc: reciterIconUrl,
    },
    {
      key: 'stockconfig',
      title: '设备配置',
      subtitle: 'Wi-Fi · 家长管控 · 空间清理',
      iconSrc: stockConfigIconUrl,
    },
  ];

  const systemItems: NavItemDescriptor[] = [
    {
      key: 'services',
      title: '系统服务',
      subtitle: 'SSH · ADB · 防清退',
      icon: Server,
      badgeText: agentOnline
        ? servicesAttention
          ? '留意'
          : '守护'
        : snapshot?.root.authenticated
          ? '临时'
          : undefined,
      badgeVariant: servicesAttention
        ? 'warning'
        : agentOnline
          ? 'success'
          : 'secondary',
    },
    {
      key: 'access',
      title: '连接与授权',
      subtitle: '无线配对 · SSH / ADB 公钥',
      icon: KeyRound,
    },
    {
      key: 'system',
      title: '系统与备份',
      subtitle: '母盘 · 镜像库 · A/B 槽',
      icon: HardDrive,
      badgeText: goldenCount > 0 ? '母盘' : '待备',
      badgeVariant: goldenCount > 0 ? 'success' : 'warning',
    },
    {
      key: 'settings',
      title: '设置',
      subtitle: '存储路径 · 工具链',
      icon: Settings2,
    },
    {
      key: 'debug',
      title: '设备日志',
      subtitle: '守护进程 · SSH · 宿主日志',
      icon: FileText,
    },
  ];

  const renderGroup = (label: string, items: NavItemDescriptor[]) => (
    <div className="flex flex-col gap-1">
      <div className="px-2.5 pb-1 text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
        {label}
      </div>
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = activeModule === item.key;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelectModule(item.key)}
            className={cn(
              'group flex w-full cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              isActive
                ? 'border-border bg-background text-foreground shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900 dark:text-zinc-50'
                : 'border-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground dark:hover:bg-zinc-900/55',
            )}
          >
            {item.iconSrc ? (
              <div
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] shadow-xs transition-all',
                  isActive
                    ? 'ring-1 ring-foreground/15 dark:ring-white/25'
                    : 'opacity-90 group-hover:opacity-100',
                )}
              >
                <img
                  src={item.iconSrc}
                  alt={item.title}
                  draggable={false}
                  className="size-full object-cover select-none"
                />
              </div>
            ) : (
              <div
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-md border transition-colors',
                  isActive
                    ? 'border-border bg-secondary text-foreground dark:border-zinc-700/80 dark:bg-zinc-800/90 dark:text-zinc-100'
                    : 'border-transparent bg-secondary/70 text-muted-foreground group-hover:border-border group-hover:text-foreground dark:bg-zinc-900/60',
                )}
              >
                {Icon && <Icon className="size-3.5" />}
              </div>
            )}

            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className={cn(
                    'truncate text-[13px] leading-tight font-medium',
                    isActive ? 'text-foreground' : 'text-foreground/80 group-hover:text-foreground',
                  )}
                >
                  {item.title}
                </span>
                {item.badgeText && (
                  <Badge
                    variant={item.badgeVariant ?? 'secondary'}
                    className="h-4 rounded px-1.5 py-0 text-[10px]"
                  >
                    {item.badgeText}
                  </Badge>
                )}
              </div>
              <span className="truncate text-[11px] leading-snug text-muted-foreground">
                {item.subtitle}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );

  return (
    <aside
      aria-label="工具箱主导航"
      className="flex w-[228px] shrink-0 flex-col border-r border-border/80 bg-muted/40 select-none dark:bg-[#0c0c0f]"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
        {renderGroup('日常工作台', workbenchItems)}
        {renderGroup('原厂应用', stockAppItems)}
        {renderGroup('底层与系统', systemItems)}
      </div>
    </aside>
  );
}
