import {
  Camera,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ScanLine,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { type DragEvent, useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AppSnapshot,
  DevicePhotoItem,
  PhotoAlbumListing,
  PhotoAlbumSourceId,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
import { usePrivacy } from '../lib/privacyContext.js';
import { cn } from '../lib/utils.js';

export interface PhotosModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onNotice: (msg: string) => void;
}

const IS_MAC_RENDERER =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/i.test(navigator.userAgent);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateGroup(ms: number | null): string {
  if (!ms || ms <= 0) return '未知日期';
  const d = new Date(ms);
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

function formatDateTime(ms: number | null): string {
  if (!ms || ms <= 0) return '未知时间';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildPhotoProtocolUrl(
  deviceSerial: string,
  photo: DevicePhotoItem,
  kind: 'thumb' | 'full',
): string {
  const params = new URLSearchParams({
    serial: deviceSerial,
    path: photo.path,
    size: String(photo.sizeBytes),
    mtime: String(photo.modifiedAtMs ?? photo.capturedAtMs ?? 0),
    kind,
  });
  return `ydopen-photo://device/image?${params.toString()}`;
}

function sourceIcon(id: PhotoAlbumSourceId) {
  switch (id) {
    case 'pictures':
      return ImageIcon;
    case 'little-p':
    case 'ai-camera':
      return Camera;
    case 'failed-ocr':
      return ScanLine;
  }
}

export function PhotosModule({
  snapshot,
  busyLabel,
  onRunAction,
  onNotice,
}: PhotosModuleProps) {
  const [activeSource, setActiveSource] = useState<PhotoAlbumSourceId>('pictures');
  const [activeSubAlbum, setActiveSubAlbum] = useState<string>('all');
  const [listing, setListing] = useState<PhotoAlbumListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [confirmDeletePaths, setConfirmDeletePaths] = useState<string[] | null>(null);

  const [lightboxPath, setLightboxPath] = useState<string | null>(null);
  const [lightboxActualSize, setLightboxActualSize] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const { privacyMode } = usePrivacy();

  const deviceReady = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const connectedSerial = snapshot.connection.serial;

  const loadPhotos = useCallback(
    async (sourceId: PhotoAlbumSourceId) => {
      if (!deviceReady) {
        setListing(null);
        setLoadError(null);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const next = await desktopApi().listPhotos(sourceId);
        setListing(next);
        setSelectedPaths((prev) => {
          const valid = new Set(next.photos.map((p) => p.path));
          const filtered = new Set<string>();
          for (const p of prev) {
            if (valid.has(p)) filtered.add(p);
          }
          return filtered;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg);
      } finally {
        setLoading(false);
      }
    },
    [deviceReady],
  );

  useEffect(() => {
    setActiveSubAlbum('all');
    setSelectedPaths(new Set());
    setConfirmDeletePaths(null);
    setLightboxPath(null);
    void loadPhotos(activeSource);
  }, [activeSource, connectedSerial, deviceReady, loadPhotos]);

  const currentSourceMeta = useMemo(
    () => listing?.sources.find((s) => s.id === activeSource) ?? null,
    [listing, activeSource],
  );

  const subAlbums = useMemo(() => {
    if (!listing) return [];
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const photo of listing.photos) {
      if (!photo.subAlbum) continue;
      const existing = map.get(photo.subAlbum);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(photo.subAlbum, {
          key: photo.subAlbum,
          label: photo.subAlbumLabel ?? photo.subAlbum,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [listing]);

  const visiblePhotos = useMemo(() => {
    if (!listing) return [];
    if (activeSubAlbum === 'all') return listing.photos;
    return listing.photos.filter((p) => p.subAlbum === activeSubAlbum);
  }, [listing, activeSubAlbum]);

  const groupedPhotos = useMemo(() => {
    const groups: Array<{ label: string; photos: DevicePhotoItem[] }> = [];
    const map = new Map<string, DevicePhotoItem[]>();
    for (const photo of visiblePhotos) {
      const label = formatDateGroup(photo.capturedAtMs ?? photo.modifiedAtMs);
      let bucket = map.get(label);
      if (!bucket) {
        bucket = [];
        map.set(label, bucket);
        groups.push({ label, photos: bucket });
      }
      bucket.push(photo);
    }
    return groups;
  }, [visiblePhotos]);

  const lightboxIndex = useMemo(() => {
    if (!lightboxPath) return -1;
    return visiblePhotos.findIndex((p) => p.path === lightboxPath);
  }, [lightboxPath, visiblePhotos]);

  const lightboxPhoto = lightboxIndex >= 0 ? visiblePhotos[lightboxIndex] ?? null : null;

  useEffect(() => {
    if (!lightboxPhoto) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setLightboxPath(null);
        setConfirmDeletePaths(null);
      } else if (ev.key === 'ArrowLeft' && lightboxIndex > 0) {
        setLightboxPath(visiblePhotos[lightboxIndex - 1]!.path);
        setLightboxActualSize(false);
        setConfirmDeletePaths(null);
      } else if (ev.key === 'ArrowRight' && lightboxIndex < visiblePhotos.length - 1) {
        setLightboxPath(visiblePhotos[lightboxIndex + 1]!.path);
        setLightboxActualSize(false);
        setConfirmDeletePaths(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxPhoto, lightboxIndex, visiblePhotos]);

  const toggleSelect = (remotePath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(remotePath)) {
        next.delete(remotePath);
      } else {
        next.add(remotePath);
      }
      return next;
    });
  };

  const selectedBytes = useMemo(() => {
    if (!listing || selectedPaths.size === 0) return 0;
    let total = 0;
    for (const p of listing.photos) {
      if (selectedPaths.has(p.path)) total += p.sizeBytes;
    }
    return total;
  }, [listing, selectedPaths]);

  const handleImportPick = () => {
    void onRunAction('导入图片', async () => {
      const res = await desktopApi().pickAndImportPhotos('pictures');
      if (!res) return;
      onNotice(
        `已导入 ${res.importedCount} 张图片到词典笔相册（${formatBytes(res.totalBytes)}），在笔端重开「相册」即可看到`,
      );
      await loadPhotos(activeSource);
    });
  };

  const handleDrop = (ev: DragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    setDragOver(false);
    if (!deviceReady || activeSource !== 'pictures' || busyLabel) return;
    const files = Array.from(ev.dataTransfer.files ?? []);
    if (files.length === 0) return;
    const localPaths: string[] = [];
    for (const f of files) {
      const p = desktopApi().getPathForDroppedFile(f);
      if (p) localPaths.push(p);
    }
    if (localPaths.length === 0) return;
    void onRunAction('拖拽导入图片', async () => {
      const res = await desktopApi().importLocalPhotos(localPaths, 'pictures');
      onNotice(
        `已导入 ${res.importedCount} 张图片到词典笔相册（${formatBytes(res.totalBytes)}）`,
      );
      await loadPhotos(activeSource);
    });
  };

  const handleExport = (remotePaths: string[]) => {
    if (remotePaths.length === 0) return;
    void onRunAction(remotePaths.length === 1 ? '导出图片' : '批量导出图片', async () => {
      const res = await desktopApi().exportPhotos(remotePaths);
      if (!res) return;
      onNotice(
        `已导出 ${res.exportedCount} 张图片（${formatBytes(res.totalBytes)}）到 ${res.targetPath}`,
      );
    });
  };

  const handleDeleteConfirmed = (remotePaths: string[]) => {
    if (remotePaths.length === 0) return;
    void onRunAction(remotePaths.length === 1 ? '删除图片' : '批量删除图片', async () => {
      const res = await desktopApi().deletePhotos(remotePaths);
      setConfirmDeletePaths(null);
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        for (const p of res.deletedPaths) next.delete(p);
        return next;
      });
      if (lightboxPath && res.deletedPaths.includes(lightboxPath)) {
        const nextCandidate =
          visiblePhotos[lightboxIndex + 1]?.path ?? visiblePhotos[lightboxIndex - 1]?.path ?? null;
        setLightboxPath(nextCandidate && !res.deletedPaths.includes(nextCandidate) ? nextCandidate : null);
      }
      onNotice(`已从词典笔删除 ${res.deletedCount} 张图片`);
      await loadPhotos(activeSource);
    });
  };

  const handleCopyPhoto = (remotePath: string) => {
    void onRunAction('复制图片', async () => {
      await desktopApi().copyPhotoToClipboard(remotePath);
      onNotice('原图已复制到系统剪贴板');
    });
  };

  const deviceSerial = listing?.deviceSerial ?? connectedSerial ?? 'device';

  return (
    <div
      className={cn(
        'relative flex min-h-0 flex-1 flex-col gap-3',
        dragOver && 'rounded-xl ring-2 ring-sky-500/70 ring-offset-2 ring-offset-background',
      )}
      onDragOver={(ev) => {
        if (!deviceReady || activeSource !== 'pictures') return;
        ev.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(ev) => {
        if (ev.currentTarget.contains(ev.relatedTarget as Node | null)) return;
        setDragOver(false);
      }}
      onDrop={handleDrop}
    >
      {/* 顶部标题与分类切换 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-foreground">相册</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {currentSourceMeta?.description ??
              '浏览、导出和管理词典笔相册、AI 拍照及笔头扫描抓拍图片'}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {activeSource === 'pictures' && (
            <Button
              size="sm"
              variant="outline"
              disabled={!deviceReady || Boolean(busyLabel)}
              onClick={handleImportPick}
            >
              <Upload className="size-3.5" />
              导入图片
            </Button>
          )}

          <Button
            size="sm"
            variant={selectMode ? 'secondary' : 'outline'}
            disabled={!deviceReady || visiblePhotos.length === 0}
            onClick={() => {
              setSelectMode((v) => {
                if (v) {
                  setSelectedPaths(new Set());
                  setConfirmDeletePaths(null);
                }
                return !v;
              });
            }}
          >
            <CheckSquare className="size-3.5" />
            {selectMode ? '退出多选' : '批量管理'}
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!deviceReady || loading || Boolean(busyLabel)}
                aria-label="刷新相册"
                onClick={() => void loadPhotos(activeSource)}
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>刷新</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* 分类标签栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={activeSource}
          onValueChange={(v) => setActiveSource(v as PhotoAlbumSourceId)}
        >
          <TabsList>
            {(
              [
                { id: 'pictures', fallbackLabel: '词典笔相册' },
                { id: 'little-p', fallbackLabel: '小P老师拍题' },
                { id: 'ai-camera', fallbackLabel: 'AI 拍照' },
                { id: 'failed-ocr', fallbackLabel: '扫描抓拍' },
              ] as const
            ).map(({ id, fallbackLabel }) => {
              const meta = listing?.sources.find((s) => s.id === id);
              const Icon = sourceIcon(id);
              return (
                <TabsTrigger key={id} value={id}>
                  <Icon className="size-3.5" />
                  <span>{meta?.label ?? fallbackLabel}</span>
                  {meta && (
                    <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                      {meta.count}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>

        {/* 子目录过滤（如 AI 拍照下的 小P老师 / 拍照翻译） */}
        {subAlbums.length > 1 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveSubAlbum('all')}
              className={cn(
                'cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors',
                activeSubAlbum === 'all'
                  ? 'bg-secondary font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              全部 ({listing?.photos.length ?? 0})
            </button>
            {subAlbums.map((sub) => (
              <button
                key={sub.key}
                type="button"
                onClick={() => setActiveSubAlbum(sub.key)}
                className={cn(
                  'cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors',
                  activeSubAlbum === sub.key
                    ? 'bg-secondary font-medium text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {sub.label} ({sub.count})
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 多选操作栏 */}
      {(selectMode || selectedPaths.size > 0) && visiblePhotos.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs">
          <div className="flex items-center gap-2 text-foreground/85">
            <span>
              已选 <strong className="text-foreground">{selectedPaths.size}</strong> /{' '}
              {visiblePhotos.length} 张
            </span>
            {selectedBytes > 0 && (
              <span className="text-muted-foreground">({formatBytes(selectedBytes)})</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => {
                if (selectedPaths.size === visiblePhotos.length) {
                  setSelectedPaths(new Set());
                } else {
                  setSelectedPaths(new Set(visiblePhotos.map((p) => p.path)));
                }
              }}
            >
              {selectedPaths.size === visiblePhotos.length ? '取消全选' : '全选'}
            </Button>

            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs"
              disabled={selectedPaths.size === 0 || Boolean(busyLabel)}
              onClick={() => handleExport(Array.from(selectedPaths))}
            >
              <Download className="size-3.5" />
              导出 ({selectedPaths.size})
            </Button>

            {confirmDeletePaths ? (
              <div className="flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-0.5 dark:bg-red-950/50">
                <span className="text-[11px] text-red-700 dark:text-red-200">
                  确认删除 {confirmDeletePaths.length} 张？
                </span>
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-6 px-2 text-[11px]"
                  disabled={Boolean(busyLabel)}
                  onClick={() => handleDeleteConfirmed(confirmDeletePaths)}
                >
                  确认删除
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[11px]"
                  onClick={() => setConfirmDeletePaths(null)}
                >
                  取消
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="h-7 border-red-500/40 px-2.5 text-xs text-red-600 hover:bg-red-500/10 hover:text-red-700 dark:border-red-900/60 dark:text-red-300 dark:hover:bg-red-950/50 dark:hover:text-red-200"
                disabled={selectedPaths.size === 0 || Boolean(busyLabel)}
                onClick={() => setConfirmDeletePaths(Array.from(selectedPaths))}
              >
                <Trash2 className="size-3.5" />
                删除
              </Button>
            )}
          </div>
        </div>
      )}

      {/* 内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {!deviceReady ? (
          <div className="flex h-72 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 text-center">
            <ImageIcon className="size-8 text-muted-foreground/60" />
            <div className="text-sm font-medium text-foreground/85">未连接到词典笔</div>
            <p className="max-w-sm text-xs text-muted-foreground">
              请通过 USB 数据线连接有道词典笔并等待自动接入完成后，即可浏览与导出设备相册。
            </p>
          </div>
        ) : loadError ? (
          <div className="flex h-56 flex-col items-center justify-center gap-3 rounded-xl border border-red-500/30 bg-red-500/5 px-4 text-center">
            <div className="text-sm font-medium text-red-700 dark:text-red-200">加载相册失败</div>
            <p className="max-w-md text-xs text-red-600/85 dark:text-red-300/80">{loadError}</p>
            <Button size="sm" variant="outline" onClick={() => void loadPhotos(activeSource)}>
              重试
            </Button>
          </div>
        ) : loading && !listing ? (
          <div className="flex h-64 flex-col items-center justify-center gap-2.5 text-muted-foreground">
            <Loader2 className="size-5 animate-spin" />
            <span className="text-xs">正在扫描词典笔相册…</span>
          </div>
        ) : visiblePhotos.length === 0 ? (
          <div className="flex h-72 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-muted/30 text-center">
            <ImageIcon className="size-8 text-muted-foreground/60" />
            <div className="text-sm font-medium text-foreground/85">当前分类暂无图片</div>
            <p className="max-w-sm text-xs text-muted-foreground">
              {activeSource === 'pictures'
                ? '你可以点击右上角「导入图片」，或直接将电脑上的 JPG / PNG 图片拖入此窗口。'
                : '词典笔该目录下目前还没有留存图片记录。'}
            </p>
            {activeSource === 'pictures' && (
              <Button size="sm" variant="outline" onClick={handleImportPick}>
                <Upload className="size-3.5" />
                导入图片到相册
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-5 pb-6">
            {groupedPhotos.map((group) => (
              <section key={group.label} className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold tracking-wide text-muted-foreground">
                    {group.label}
                  </h2>
                  <span className="text-[11px] text-muted-foreground">{group.photos.length} 张</span>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                  {group.photos.map((photo) => {
                    const isSelected = selectedPaths.has(photo.path);
                    const thumbUrl = buildPhotoProtocolUrl(deviceSerial, photo, 'thumb');
                    return (
                      <div
                        key={photo.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (selectMode) {
                            toggleSelect(photo.path);
                          } else {
                            setLightboxPath(photo.path);
                            setLightboxActualSize(false);
                            setConfirmDeletePaths(null);
                          }
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            if (selectMode) {
                              toggleSelect(photo.path);
                            } else {
                              setLightboxPath(photo.path);
                              setLightboxActualSize(false);
                            }
                          }
                        }}
                        className={cn(
                          'group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-card transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                          isSelected
                            ? 'border-sky-500/80 ring-1 ring-sky-500/40'
                            : 'border-border hover:border-ring/70',
                        )}
                      >
                        {/* 缩略图区域 */}
                        <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
                          <img
                            src={thumbUrl}
                            alt={photo.name}
                            loading="lazy"
                            decoding="async"
                            className={cn(
                              'h-full w-full object-cover transition-all duration-200',
                              privacyMode
                                ? 'scale-110 blur-lg'
                                : 'group-hover:scale-[1.03]',
                            )}
                          />

                          {/* 左上角选择框 */}
                          <button
                            type="button"
                            aria-label={isSelected ? '取消选择' : '选择图片'}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              toggleSelect(photo.path);
                            }}
                            className={cn(
                              'absolute top-2 left-2 flex size-5 cursor-pointer items-center justify-center rounded-md border transition-all',
                              isSelected
                                ? 'border-sky-400 bg-sky-500 text-white opacity-100 shadow-sm'
                                : selectMode
                                  ? 'border-white/50 bg-black/45 text-transparent opacity-100 hover:border-white'
                                  : 'border-white/40 bg-black/45 text-transparent opacity-0 group-hover:opacity-100 hover:border-white',
                            )}
                          >
                            <Check className="size-3.5 stroke-[2.5]" />
                          </button>

                          {/* 右上角子分类标签 */}
                          {photo.subAlbumLabel && (
                            <span className="absolute top-2 right-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200 backdrop-blur-xs">
                              {photo.subAlbumLabel}
                            </span>
                          )}

                          {/* 右下角快捷导出按钮 */}
                          {!selectMode && (
                            <button
                              type="button"
                              title="导出原图"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handleExport([photo.path]);
                              }}
                              className="absolute right-2 bottom-2 flex size-7 cursor-pointer items-center justify-center rounded-md bg-black/65 text-zinc-200 opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100 hover:bg-black/85 hover:text-white"
                            >
                              <Download className="size-3.5" />
                            </button>
                          )}
                        </div>

                        {/* 底部元信息 */}
                        <div className="flex flex-col gap-0.5 px-2.5 py-2">
                          <span
                            className="truncate text-[11.5px] font-medium text-foreground"
                            title={photo.name}
                          >
                            {photo.name}
                          </span>
                          <div className="flex items-center justify-between gap-1 text-[10.5px] text-muted-foreground">
                            <span className="truncate">
                              {formatDateTime(photo.capturedAtMs ?? photo.modifiedAtMs).slice(11, 19)}
                            </span>
                            <span className="shrink-0 font-mono">
                              {formatBytes(photo.sizeBytes)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {/* 拖拽导入提示遮罩 */}
      {dragOver && activeSource === 'pictures' && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-xl bg-sky-950/75 backdrop-blur-xs">
          <Upload className="size-8 text-sky-300" />
          <div className="text-sm font-medium text-sky-100">松开鼠标导入到词典笔相册</div>
          <div className="text-xs text-sky-300/80">
            支持 JPG / PNG / BMP / WebP / GIF（将写入 /userdisk/Pictures）
          </div>
        </div>
      )}

      {/* 全屏灯箱预览 */}
      {lightboxPhoto && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/92 backdrop-blur-sm"
          onClick={() => {
            setLightboxPath(null);
            setConfirmDeletePaths(null);
          }}
        >
          {/* 灯箱顶栏（对齐 macOS 标题栏高度并避让左上角红绿灯安全区） */}
          <div
            className={cn(
              'app-drag-region flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-zinc-950/85 pr-4 select-none',
              IS_MAC_RENDERER ? 'pl-[88px]' : 'pl-4',
            )}
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-zinc-100">
                {lightboxPhoto.name}
              </span>
              {lightboxPhoto.subAlbumLabel && (
                <Badge variant="secondary" className="shrink-0 text-[10px]">
                  {lightboxPhoto.subAlbumLabel}
                </Badge>
              )}
              <span className="shrink-0 font-mono text-xs text-zinc-500">
                {lightboxIndex + 1} / {visiblePhotos.length}
              </span>
            </div>

            <div className="app-no-drag flex items-center gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-2.5 text-xs text-zinc-200 hover:bg-white/10"
                onClick={() => setLightboxActualSize((v) => !v)}
              >
                {lightboxActualSize ? (
                  <>
                    <Minimize2 className="size-3.5" />
                    适应窗口
                  </>
                ) : (
                  <>
                    <Maximize2 className="size-3.5" />
                    原始大小
                  </>
                )}
              </Button>

              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-2.5 text-xs text-zinc-200 hover:bg-white/10"
                disabled={Boolean(busyLabel)}
                onClick={() => handleCopyPhoto(lightboxPhoto.path)}
              >
                <Copy className="size-3.5" />
                复制
              </Button>

              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-2.5 text-xs text-zinc-200 hover:bg-white/10"
                disabled={Boolean(busyLabel)}
                onClick={() => handleExport([lightboxPhoto.path])}
              >
                <Download className="size-3.5" />
                导出原图
              </Button>

              {confirmDeletePaths?.length === 1 &&
              confirmDeletePaths[0] === lightboxPhoto.path ? (
                <div className="flex items-center gap-1 rounded-md border border-red-500/40 bg-red-950/70 px-2 py-0.5">
                  <Button
                    size="sm"
                    variant="destructive"
                    className="h-6 px-2 text-[11px]"
                    disabled={Boolean(busyLabel)}
                    onClick={() => handleDeleteConfirmed([lightboxPhoto.path])}
                  >
                    确认删除
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-[11px] text-zinc-300"
                    onClick={() => setConfirmDeletePaths(null)}
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 px-2.5 text-xs text-red-300 hover:bg-red-950/60 hover:text-red-200"
                  disabled={Boolean(busyLabel)}
                  onClick={() => setConfirmDeletePaths([lightboxPhoto.path])}
                >
                  <Trash2 className="size-3.5" />
                  删除
                </Button>
              )}

              <Button
                size="sm"
                variant="ghost"
                className="ml-1 size-8 p-0 text-zinc-300 hover:bg-white/10 hover:text-white"
                onClick={() => {
                  setLightboxPath(null);
                  setConfirmDeletePaths(null);
                }}
              >
                <X className="size-4" />
              </Button>
            </div>
          </div>

          {/* 灯箱图片主区域 */}
          <div
            className={cn(
              'relative flex min-h-0 flex-1 items-center justify-center p-6',
              lightboxActualSize && 'overflow-auto',
            )}
            onClick={(ev) => ev.stopPropagation()}
          >
            {lightboxIndex > 0 && (
              <button
                type="button"
                aria-label="上一张"
                onClick={() => {
                  setLightboxPath(visiblePhotos[lightboxIndex - 1]!.path);
                  setLightboxActualSize(false);
                  setConfirmDeletePaths(null);
                }}
                className="absolute top-1/2 left-4 z-10 flex size-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/60 text-zinc-200 backdrop-blur-xs transition-colors hover:bg-black/85 hover:text-white"
              >
                <ChevronLeft className="size-5" />
              </button>
            )}

            <img
              key={lightboxPhoto.id}
              src={buildPhotoProtocolUrl(deviceSerial, lightboxPhoto, 'full')}
              alt={lightboxPhoto.name}
              className={cn(
                'rounded-lg shadow-2xl transition-[filter] duration-200 select-none',
                lightboxActualSize
                  ? 'max-w-none'
                  : 'max-h-full max-w-full object-contain',
                privacyMode && 'blur-xl',
              )}
            />

            {lightboxIndex < visiblePhotos.length - 1 && (
              <button
                type="button"
                aria-label="下一张"
                onClick={() => {
                  setLightboxPath(visiblePhotos[lightboxIndex + 1]!.path);
                  setLightboxActualSize(false);
                  setConfirmDeletePaths(null);
                }}
                className="absolute top-1/2 right-4 z-10 flex size-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/60 text-zinc-200 backdrop-blur-xs transition-colors hover:bg-black/85 hover:text-white"
              >
                <ChevronRight className="size-5" />
              </button>
            )}
          </div>

          {/* 灯箱底栏元信息 */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-zinc-950/80 px-4 py-2 text-[11px] text-zinc-400"
            onClick={(ev) => ev.stopPropagation()}
          >
            <span className="truncate font-mono" title={lightboxPhoto.path}>
              {lightboxPhoto.path}
            </span>
            <div className="flex shrink-0 items-center gap-4">
              <span>
                拍摄时间：{formatDateTime(lightboxPhoto.capturedAtMs ?? lightboxPhoto.modifiedAtMs)}
              </span>
              <span className="font-mono">{formatBytes(lightboxPhoto.sizeBytes)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
