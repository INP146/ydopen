import {
  ArrowUp,
  Ban,
  BookOpen,
  Check,
  ChevronRight,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  HardDrive,
  Image,
  Link2,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type DragEvent } from 'react';
import type {
  AppSnapshot,
  DeviceDirectoryListing,
  DeviceFileEntry,
} from '../../shared/ipc.js';
import { desktopApi, formatBytes } from '../api.js';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../components/ui/alert-dialog.js';
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
import { Input } from '../components/ui/input.js';
import { Label } from '../components/ui/label.js';
import { Switch } from '../components/ui/switch.js';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.js';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../components/ui/tooltip.js';
import { cn } from '../lib/utils.js';

export interface FilesModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string) => void;
}

const PROTECTED_UI_PATHS = new Set([
  '/',
  '/userdisk',
  '/userdata',
  '/tmp',
  '/run',
  '/userdisk/ydopen',
  '/userdisk/ydopen/bin',
  '/userdisk/ydopen/bin/ydopen-agent',
]);

function joinPosixPath(parent: string, child: string): string {
  const cleanChild = child.trim().replace(/^\/+/, '');
  if (parent === '/') return `/${cleanChild}`;
  return `${parent.replace(/\/+$/, '')}/${cleanChild}`;
}

function renderEntryIcon(entry: DeviceFileEntry) {
  if (entry.kind === 'dir') {
    return <Folder className="size-4 shrink-0 text-sky-600 dark:text-sky-400" />;
  }
  if (entry.kind === 'symlink') {
    return <Link2 className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />;
  }
  const lower = entry.name.toLowerCase();
  if (/\.(amr|zip|tar|gz|xz|7z)$/.test(lower)) {
    return <FileArchive className="size-4 shrink-0 text-amber-600 dark:text-amber-300" />;
  }
  if (/\.(mp3|wav|flac|m4a|ogg|aac)$/.test(lower)) {
    return <FileAudio className="size-4 shrink-0 text-purple-600 dark:text-purple-400" />;
  }
  if (/\.(epub|pdf|txt|md|mobi)$/.test(lower)) {
    return <BookOpen className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  }
  if (/\.(png|jpg|jpeg|webp|bmp|gif|svg)$/.test(lower)) {
    return <Image className="size-4 shrink-0 text-pink-600 dark:text-pink-400" />;
  }
  if (/\.(js|ts|json|sh|conf|cfg|log|rs|py)$/.test(lower)) {
    return <FileCode className="size-4 shrink-0 text-foreground/75" />;
  }
  return <File className="size-4 shrink-0 text-muted-foreground" />;
}

export function FilesModule({
  snapshot,
  busyLabel,
  onRunAction,
  onRefresh,
  onNotice,
}: FilesModuleProps) {
  const [currentPath, setCurrentPath] = useState<string>('/userdisk');
  const [pathInput, setPathInput] = useState<string>('/userdisk');
  const [fullFs, setFullFs] = useState<boolean>(false);
  const [listing, setListing] = useState<DeviceDirectoryListing | null>(null);
  const [loadingDir, setLoadingDir] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dragActive, setDragActive] = useState<boolean>(false);

  // 内联新建目录与重命名状态（不依赖 Electron 已禁用的 window.prompt）
  const [creatingFolder, setCreatingFolder] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [renamingEntryPath, setRenamingEntryPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const overview = snapshot.root.overview;

  const loadDirectory = useCallback(
    async (targetPath: string, nextFullFs: boolean) => {
      if (!hasControl) return;
      setLoadingDir(true);
      try {
        const res = await desktopApi().listDeviceDirectory(targetPath, nextFullFs);
        setListing(res);
        setCurrentPath(res.currentPath);
        setPathInput(res.currentPath);
      } finally {
        setLoadingDir(false);
      }
    },
    [hasControl],
  );

  useEffect(() => {
    if (hasControl) {
      void loadDirectory(currentPath, fullFs).catch(() => undefined);
    } else {
      setListing(null);
    }
  }, [hasControl, currentPath, fullFs, loadDirectory]);

  function navigateTo(nextPath: string, nextFullFs = fullFs) {
    setCreatingFolder(false);
    setRenamingEntryPath(null);
    void onRunAction('读取目录', async () => {
      await loadDirectory(nextPath, nextFullFs);
    });
  }

  function handleToggleFullFs(enabled: boolean) {
    const nextPath =
      !enabled && currentPath !== '/userdisk' && !currentPath.startsWith('/userdisk/')
        ? '/userdisk'
        : currentPath;
    setFullFs(enabled);
    setCurrentPath(nextPath);
    setPathInput(nextPath);
  }

  const breadcrumbs = (() => {
    const activePath = listing?.currentPath ?? currentPath;
    if (!fullFs) {
      const rest = activePath
        .slice('/userdisk'.length)
        .split('/')
        .filter(Boolean);
      const crumbs: Array<{ label: string; path: string }> = [
        { label: '/userdisk', path: '/userdisk' },
      ];
      let acc = '/userdisk';
      for (const seg of rest) {
        acc = `${acc}/${seg}`;
        crumbs.push({ label: seg, path: acc });
      }
      return crumbs;
    }
    const segs = activePath.split('/').filter(Boolean);
    const crumbs: Array<{ label: string; path: string }> = [{ label: '/', path: '/' }];
    let acc = '';
    for (const seg of segs) {
      acc = `${acc}/${seg}`;
      crumbs.push({ label: seg, path: acc });
    }
    return crumbs;
  })();

  const isDirWritable = Boolean(listing?.writable);

  function handleDragOver(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!busyLabel && hasControl && isDirWritable) {
      setDragActive(true);
    }
  }

  function handleDragLeave(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    setDragActive(false);
  }

  function handleDrop(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    setDragActive(false);
    if (busyLabel || !hasControl || !isDirWritable) return;

    const files = Array.from(ev.dataTransfer.files);
    const localPaths = files
      .map((f) => desktopApi().getPathForDroppedFile(f))
      .filter((p) => Boolean(p));
    if (localPaths.length === 0) return;

    const destDir = listing?.currentPath ?? currentPath;
    void onRunAction('上传文件至词典笔', async () => {
      const res = await desktopApi().uploadLocalPathsToDevice(
        localPaths,
        destDir,
        fullFs,
      );
      await loadDirectory(destDir, fullFs);
      await onRefresh();
      onNotice(
        `已上传 ${res.transferredFiles} 个文件（共 ${formatBytes(res.totalBytes)}）至 ${destDir}`,
      );
    });
  }

  const filteredEntries: DeviceFileEntry[] = (listing?.entries ?? []).filter(
    (entry) => {
      if (!searchQuery.trim()) return true;
      return entry.name
        .toLowerCase()
        .includes(searchQuery.trim().toLowerCase());
    },
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <Card
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          'min-h-0 flex-1 transition-all',
          dragActive &&
            'border-emerald-400 ring-2 ring-emerald-500/25',
        )}
      >
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
              <FolderOpen className="size-4" />
            </div>
            <div>
              <CardTitle>词典笔文件管理器</CardTitle>
              <CardDescription>
                默认安全沙盒锁定 <code className="font-mono">/userdisk</code>，支持直接将本地文件或文件夹拖入窗口流式上传
              </CardDescription>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {overview && (
              <Badge variant="secondary" className="font-mono">
                <HardDrive className="size-3 text-muted-foreground" />
                可用 {formatBytes(overview.freeUserdiskBytes)}
              </Badge>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex items-center gap-2 rounded-md border border-border bg-muted/50 px-2.5 py-1">
                  <Switch
                    id="full-fs-switch"
                    checked={fullFs}
                    disabled={Boolean(busyLabel)}
                    onCheckedChange={handleToggleFullFs}
                  />
                  <Label
                    htmlFor="full-fs-switch"
                    className="cursor-pointer text-[11.5px] text-foreground/85"
                  >
                    高级全盘浏览
                  </Label>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                开启后可只读浏览根文件系统 / 并访问 /userdata 等分区（始终禁止触碰 /dev 特殊设备节点）
              </TooltipContent>
            </Tooltip>
          </div>
        </CardHeader>

        <CardContent className="flex min-h-0 flex-1 flex-col gap-3 pt-4">
          {/* 1. Finder 风面包屑与路径跳转栏 */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 p-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={Boolean(busyLabel) || !hasControl || !listing?.parentPath}
              onClick={() => {
                if (listing?.parentPath) navigateTo(listing.parentPath);
              }}
            >
              <ArrowUp />
              上一级
            </Button>

            <div className="flex min-w-[180px] flex-1 flex-wrap items-center gap-0.5 overflow-hidden px-1">
              {breadcrumbs.map((crumb, idx) => (
                <span key={crumb.path} className="inline-flex items-center gap-0.5">
                  {idx > 0 && (
                    <ChevronRight className="size-3 text-muted-foreground/60" />
                  )}
                  <button
                    type="button"
                    disabled={Boolean(busyLabel) || !hasControl}
                    onClick={() => navigateTo(crumb.path)}
                    className={cn(
                      'cursor-pointer rounded px-1.5 py-0.5 font-mono text-xs transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50',
                      idx === breadcrumbs.length - 1
                        ? 'bg-background font-semibold text-foreground shadow-2xs dark:bg-zinc-900'
                        : 'text-muted-foreground',
                    )}
                  >
                    {crumb.label}
                  </button>
                </span>
              ))}
            </div>

            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (pathInput.trim()) navigateTo(pathInput.trim());
              }}
            >
              <Input
                className="h-7 w-48 font-mono text-xs"
                value={pathInput}
                disabled={!hasControl || Boolean(busyLabel)}
                onChange={(e) => setPathInput(e.target.value)}
              />
              <Button
                type="submit"
                variant="secondary"
                size="xs"
                disabled={!hasControl || Boolean(busyLabel)}
              >
                前往
              </Button>
            </form>
          </div>

          {/* 高级全盘模式快捷书签栏 */}
          {fullFs && hasControl && (
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                ['/userdisk', '/userdisk (用户大盘)'],
                ['/userdata', '/userdata (配置数据)'],
                ['/oem/secondary/etc/miniapp', '/oem/.../miniapp (预置框架)'],
                ['/', '/ (只读根分区)'],
              ].map(([p, label]) => (
                <Button
                  key={p}
                  type="button"
                  variant={currentPath === p ? 'secondary' : 'outline'}
                  size="xs"
                  disabled={Boolean(busyLabel)}
                  onClick={() => navigateTo(p!)}
                  className="font-mono"
                >
                  {label}
                </Button>
              ))}
            </div>
          )}

          {/* 2. 工具操作与搜索过滤栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busyLabel) || !hasControl || !isDirWritable}
                onClick={() => {
                  const destDir = listing?.currentPath ?? currentPath;
                  void onRunAction('上传文件', async () => {
                    const res = await desktopApi().pickAndUploadFilesToDevice(
                      destDir,
                      'files',
                      fullFs,
                    );
                    if (res) {
                      await loadDirectory(destDir, fullFs);
                      await onRefresh();
                      onNotice(
                        `已上传 ${res.transferredFiles} 个文件（${formatBytes(res.totalBytes)}）`,
                      );
                    }
                  });
                }}
              >
                <Upload />
                上传文件
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={Boolean(busyLabel) || !hasControl || !isDirWritable}
                onClick={() => {
                  const destDir = listing?.currentPath ?? currentPath;
                  void onRunAction('上传文件夹', async () => {
                    const res = await desktopApi().pickAndUploadFilesToDevice(
                      destDir,
                      'folder',
                      fullFs,
                    );
                    if (res) {
                      await loadDirectory(destDir, fullFs);
                      await onRefresh();
                      onNotice(
                        `已递归上传文件夹（共 ${res.transferredFiles} 个文件，${formatBytes(res.totalBytes)}）`,
                      );
                    }
                  });
                }}
              >
                <FolderUp />
                上传文件夹
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={Boolean(busyLabel) || !hasControl || !isDirWritable}
                onClick={() => {
                  setCreatingFolder((prev) => !prev);
                  setNewFolderName('');
                }}
              >
                <FolderPlus />
                新建文件夹
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={Boolean(busyLabel) || !hasControl || loadingDir}
                onClick={() => navigateTo(listing?.currentPath ?? currentPath)}
              >
                <RefreshCw className={cn(loadingDir && 'animate-spin')} />
                {loadingDir ? '读取中…' : '刷新'}
              </Button>
            </div>

            <div className="relative min-w-[210px]">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-7 pl-8"
                placeholder="筛选当前目录文件名…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>

          {/* 内联新建文件夹表单 */}
          {creatingFolder && (
            <form
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/50 p-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                const clean = newFolderName.trim();
                if (!clean || clean.includes('/')) return;
                const destDir = listing?.currentPath ?? currentPath;
                const newDirPath = joinPosixPath(destDir, clean);
                void onRunAction('新建文件夹', async () => {
                  await desktopApi().createDeviceDirectory(newDirPath, fullFs);
                  setCreatingFolder(false);
                  setNewFolderName('');
                  await loadDirectory(destDir, fullFs);
                  onNotice(`已创建文件夹 ${newDirPath}`);
                });
              }}
            >
              <FolderPlus className="size-4 text-sky-600 dark:text-sky-400" />
              <span className="text-xs text-foreground/85">新建目录：</span>
              <Input
                className="h-7 flex-1 font-mono"
                placeholder="输入文件夹名称（如 Books 或 Dicts）"
                value={newFolderName}
                autoFocus
                onChange={(e) => setNewFolderName(e.target.value)}
              />
              <Button
                type="submit"
                size="xs"
                disabled={
                  !newFolderName.trim() ||
                  newFolderName.includes('/') ||
                  Boolean(busyLabel)
                }
              >
                <Check />
                创建
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setCreatingFolder(false)}
              >
                <X />
                取消
              </Button>
            </form>
          )}

          {/* 3. 目录表格区 */}
          {!hasControl ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-4 text-center text-xs text-muted-foreground">
              <FolderOpen className="size-5 text-muted-foreground/70" />
              <span>
                通过 USB 连接词典笔后，即可流式浏览与传输 <code className="font-mono">/userdisk</code> 中的电子书、词库与音频资料
              </span>
            </div>
          ) : !listing ? (
            <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-dashed border-border bg-muted/30 text-xs text-muted-foreground">
              正在读取目录内容…
            </div>
          ) : (
            <>
              {!isDirWritable && (
                <div className="flex shrink-0 items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                  <Lock className="size-3.5 shrink-0" />
                  <span>
                    当前目录位于只读文件系统（EROFS），仅支持浏览与导出下载。
                  </span>
                </div>
              )}

              {filteredEntries.length === 0 ? (
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border bg-muted/30 text-xs text-muted-foreground">
                  <span>
                    {searchQuery.trim()
                      ? '当前目录没有匹配筛选条件的文件'
                      : '当前文件夹为空'}
                  </span>
                  {!searchQuery.trim() && isDirWritable && (
                    <span className="text-[11px] text-muted-foreground/80">
                      可直接将电脑上的文件或文件夹拖拽到此卡片内上传
                    </span>
                  )}
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border [&>[data-slot=table-container]]:overflow-visible">
                  <Table>
                    <TableHeader className="sticky top-0 z-10 bg-muted/95 backdrop-blur-sm">
                      <TableRow className="hover:bg-transparent">
                        <TableHead>名称</TableHead>
                        <TableHead>类型</TableHead>
                        <TableHead>大小</TableHead>
                        <TableHead>修改时间</TableHead>
                        <TableHead>权限</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredEntries.map((entry) => {
                        const isRenaming = renamingEntryPath === entry.path;
                        const isProtected = PROTECTED_UI_PATHS.has(entry.path);
                        return (
                          <TableRow key={entry.path}>
                            <TableCell className="max-w-[340px]">
                              {isRenaming ? (
                                <form
                                  className="flex items-center gap-1.5"
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    const nextName = renameValue.trim();
                                    if (
                                      !nextName ||
                                      nextName === entry.name ||
                                      nextName.includes('/')
                                    ) {
                                      setRenamingEntryPath(null);
                                      return;
                                    }
                                    const parentDir = listing.currentPath;
                                    const toPath = joinPosixPath(parentDir, nextName);
                                    void onRunAction('重命名', async () => {
                                      await desktopApi().renameDevicePath(
                                        entry.path,
                                        toPath,
                                        fullFs,
                                      );
                                      setRenamingEntryPath(null);
                                      await loadDirectory(parentDir, fullFs);
                                      onNotice(`已重命名为 ${nextName}`);
                                    });
                                  }}
                                >
                                  <Input
                                    className="h-7 font-mono"
                                    value={renameValue}
                                    autoFocus
                                    onChange={(e) => setRenameValue(e.target.value)}
                                  />
                                  <Button type="submit" size="xs">
                                    <Check />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => setRenamingEntryPath(null)}
                                  >
                                    <X />
                                  </Button>
                                </form>
                              ) : entry.kind === 'dir' ? (
                                <button
                                  type="button"
                                  disabled={Boolean(busyLabel)}
                                  onClick={() => navigateTo(entry.path)}
                                  className="inline-flex max-w-full cursor-pointer items-center gap-2 text-left font-mono text-xs font-semibold text-foreground transition-colors hover:text-sky-600 disabled:opacity-50 dark:hover:text-sky-300"
                                >
                                  {renderEntryIcon(entry)}
                                  <span className="truncate">{entry.name}</span>
                                </button>
                              ) : (
                                <div className="flex items-center gap-2 font-mono text-xs text-foreground/90">
                                  {renderEntryIcon(entry)}
                                  <span className="truncate">
                                    {entry.name}
                                    {entry.symlinkTarget
                                      ? ` → ${entry.symlinkTarget}`
                                      : ''}
                                  </span>
                                </div>
                              )}
                            </TableCell>

                            <TableCell>
                              <Badge
                                variant={
                                  entry.kind === 'dir'
                                    ? 'info'
                                    : entry.kind === 'symlink'
                                      ? 'warning'
                                      : 'secondary'
                                }
                              >
                                {entry.kind === 'dir'
                                  ? '目录'
                                  : entry.kind === 'file'
                                    ? '文件'
                                    : entry.kind === 'symlink'
                                      ? '软链'
                                      : '特殊'}
                              </Badge>
                            </TableCell>

                            <TableCell className="font-mono text-foreground/85 tabular-nums">
                              {entry.kind === 'file'
                                ? formatBytes(entry.sizeBytes)
                                : '—'}
                            </TableCell>

                            <TableCell className="font-mono text-[11px] text-muted-foreground tabular-nums">
                              {entry.modifiedAtMs
                                ? new Date(entry.modifiedAtMs).toLocaleString()
                                : '—'}
                            </TableCell>

                            <TableCell className="font-mono text-[11px] text-muted-foreground">
                              {entry.modeOctal}
                            </TableCell>

                            <TableCell className="text-right">
                              <div className="inline-flex items-center justify-end gap-1">
                                {entry.kind === 'file' || entry.kind === 'dir' ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="xs"
                                    disabled={Boolean(busyLabel)}
                                    onClick={() =>
                                      void onRunAction(
                                        `导出 ${entry.name}`,
                                        async () => {
                                          const res =
                                            await desktopApi().downloadDevicePath(
                                              entry.path,
                                              entry.kind,
                                              fullFs,
                                            );
                                          if (res) {
                                            onNotice(
                                              `已导出至 ${res.targetPath}（${res.transferredFiles} 个文件，${formatBytes(res.totalBytes)}）`,
                                            );
                                          }
                                        },
                                      )
                                    }
                                  >
                                    <Download />
                                    导出
                                  </Button>
                                ) : (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <span className="inline-flex">
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="xs"
                                          disabled
                                        >
                                          <Ban />
                                          导出
                                        </Button>
                                      </span>
                                    </TooltipTrigger>
                                    <TooltipContent>仅支持导出普通文件或目录</TooltipContent>
                                  </Tooltip>
                                )}

                                {isDirWritable &&
                                  (isProtected ? (
                                    <>
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <span className="inline-flex">
                                            <Button
                                              type="button"
                                              variant="ghost"
                                              size="xs"
                                              disabled
                                              className="text-muted-foreground"
                                            >
                                              <Ban />
                                              重命名
                                            </Button>
                                          </span>
                                        </TooltipTrigger>
                                        <TooltipContent>受保护的系统路径，不可重命名</TooltipContent>
                                      </Tooltip>

                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <span className="inline-flex">
                                            <Button
                                              type="button"
                                              variant="ghost"
                                              size="xs"
                                              disabled
                                              className="text-muted-foreground"
                                            >
                                              <Ban />
                                              删除
                                            </Button>
                                          </span>
                                        </TooltipTrigger>
                                        <TooltipContent>受保护的系统路径，不可删除</TooltipContent>
                                      </Tooltip>
                                    </>
                                  ) : (
                                    <>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="xs"
                                        disabled={Boolean(busyLabel)}
                                        onClick={() => {
                                          setRenamingEntryPath(entry.path);
                                          setRenameValue(entry.name);
                                        }}
                                      >
                                        <Pencil />
                                        重命名
                                      </Button>

                                      <AlertDialog>
                                        <AlertDialogTrigger asChild>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="xs"
                                            disabled={Boolean(busyLabel)}
                                            className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                                          >
                                            <Trash2 />
                                            删除
                                          </Button>
                                        </AlertDialogTrigger>
                                        <AlertDialogContent>
                                          <AlertDialogHeader>
                                            <AlertDialogTitle>
                                              确认永久删除「{entry.name}」？
                                            </AlertDialogTitle>
                                            <AlertDialogDescription>
                                              将从词典笔彻底移除
                                              {entry.kind === 'dir'
                                                ? '该文件夹及其包含的全部子文件'
                                                : '该文件'}
                                              （路径 <code className="font-mono text-foreground">{entry.path}</code>），删除后不可恢复。
                                            </AlertDialogDescription>
                                          </AlertDialogHeader>
                                          <AlertDialogFooter>
                                            <AlertDialogCancel>取消</AlertDialogCancel>
                                            <AlertDialogAction
                                              className="bg-red-500 text-white hover:bg-red-600"
                                              onClick={() => {
                                                const parentDir = listing.currentPath;
                                                void onRunAction(
                                                  `删除 ${entry.name}`,
                                                  async () => {
                                                    await desktopApi().deleteDevicePath(
                                                      entry.path,
                                                      fullFs,
                                                    );
                                                    await loadDirectory(
                                                      parentDir,
                                                      fullFs,
                                                    );
                                                    await onRefresh();
                                                    onNotice(`已删除 ${entry.path}`);
                                                  },
                                                );
                                              }}
                                            >
                                              确认删除
                                            </AlertDialogAction>
                                          </AlertDialogFooter>
                                        </AlertDialogContent>
                                      </AlertDialog>
                                    </>
                                  ))}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
