import { AppWindow } from 'lucide-react';
import { useEffect, useState } from 'react';
import ydopenMiniappIconUrl from '../assets/stock-icons/ydopen-miniapp.png';
import { cn } from '../lib/utils.js';

/**
 * 渲染词典笔端 Falcon 应用的真实桌面图标（Ydopen 面板走本地内置资源，其余经 `ydopen-appicon://` 读取并磁盘缓存），
 * 无图标的后台系统组件自动回退为克制的圆角占位图标。
 */
export function MiniappIcon({
  appId,
  version,
  serial,
  isCompanion,
  sizeClass = 'size-6',
  className,
}: {
  appId: string;
  version?: string | null;
  serial?: string | null;
  isCompanion?: boolean;
  sizeClass?: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  const src = isCompanion
    ? ydopenMiniappIconUrl
    : `ydopen-appicon://icon?appId=${encodeURIComponent(appId)}&version=${encodeURIComponent(version ?? '0')}&serial=${encodeURIComponent(serial ?? 'default')}`;

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return (
      <span
        className={cn(
          'flex shrink-0 items-center justify-center rounded-md border border-border/65 bg-muted/70 text-muted-foreground',
          sizeClass,
          className,
        )}
      >
        <AppWindow className="size-3.5 opacity-80" />
      </span>
    );
  }

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      className={cn(
        'shrink-0 rounded-md border border-border/50 bg-muted/40 object-cover select-none',
        sizeClass,
        className,
      )}
    />
  );
}
