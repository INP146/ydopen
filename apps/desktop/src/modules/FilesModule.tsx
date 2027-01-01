import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  HardDrive,
  Image,
  Link2,
  Lock,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Upload,
  UploadCloud,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type DragEvent } from 'react';
import type {
  AppSnapshot,
  DeviceDirectoryListing,
  DeviceFileEntry,
  DeviceTextFileContent,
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
} from '../components/ui/alert-dialog.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../components/ui/context-menu.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu.js';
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
import { ChmodDialog } from './files/ChmodDialog.js';
import { TextFileDialog, isTextViewableFile } from './files/TextFileDialog.js';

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
    return <Folder className="size-4 shrink-0 text-foreground/80" />;
  }
  if (entry.kind === 'symlink') {
    return <Link2 className="size-4 shrink-0 text-amber-600/90 dark:text-amber-400/90" />;
  }
  const lower = entry.name.toLowerCase();
  if (/\.(amr|zip|tar|gz|xz|7z)$/.test(lower)) {
    return <FileArchive className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (/\.(mp3|wav|flac|m4a|ogg|aac)$/.test(lower)) {
    return <FileAudio className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (/\.(epub|pdf|txt|md|mobi)$/.test(lower)) {
    return <BookOpen className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (/\.(png|jpg|jpeg|webp|bmp|gif|svg)$/.test(lower)) {
    return <Image className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (/\.(js|ts|json|sh|conf|cfg|log|rs|py)$/.test(lower)) {
    return <FileCode className="size-4 shrink-0 text-muted-foreground" />;
  }
  return <File className="size-4 shrink-0 text-muted-foreground/80" />;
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

  // 内联新建目录、重命名与纯文本查看/编辑状态（不依赖 Electron 已禁用的 window.prompt）
  const [creatingFolder, setCreatingFolder] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [renamingEntryPath, setRenamingEntryPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [editingFile, setEditingFile] = useState<DeviceTextFileContent | null>(null);
  const [chmodEntry, setChmodEntry] = useState<DeviceFileEntry | null>(null);
  const [deletingEntry, setDeletingEntry] = useState<DeviceFileEntry | null>(null);

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const busy = Boolean(busyLabel);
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
    setSelectedPath(null);
    void onRunAction('读取目录', async () => {
      await loadDirectory(nextPath, nextFullFs);
    });
  }

  function openTextFile(entry: DeviceFileEntry) {
    void onRunAction(`打开 ${entry.name}`, async () => {
      const content = await desktopApi().readDeviceTextFile(entry.path, fullFs);
      setEditingFile(content);
    });
  }

  function exportEntry(entry: DeviceFileEntry) {
    if (entry.kind !== 'file' && entry.kind !== 'dir') return;
    void onRunAction(`导出 ${entry.name}`, async () => {
      const res = await desktopApi().downloadDevicePath(entry.path, entry.kind, fullFs);
      if (res) {
        onNotice(
          `已导出至 ${res.targetPath}（${res.transferredFiles} 个文件，${formatBytes(res.totalBytes)}）`,
        );
      }
    });
  }

  function copyEntryPath(entry: DeviceFileEntry) {
    void navigator.clipboard.writeText(entry.path);
    onNotice(`已复制路径：${entry.path}`);
  }

  function startRename(entry: DeviceFileEntry) {
    setRenamingEntryPath(entry.path);
    setRenameValue(entry.name);
  }

  async function applyChmod(modeOctal: string, recursive: boolean) {
    if (!chmodEntry) return;
    const target = chmodEntry;
    const parentDir = listing?.currentPath ?? currentPath;
    await onRunAction(`修改权限 ${target.name}`, async () => {
      await desktopApi().chmodDevicePath(target.path, modeOctal, fullFs, recursive);
      setChmodEntry(null);
      await loadDirectory(parentDir, fullFs);
      onNotice(
        recursive
          ? `已递归将 ${target.name} 及其子项权限修改为 ${modeOctal}`
          : `已将 ${target.name} 的权限修改为 ${modeOctal}`,
      );
    });
  }

  async function saveTextFile(nextContent: string) {
    if (!editingFile) return;
    const targetPath = editingFile.path;
    const parentDir = listing?.currentPath ?? currentPath;
    await onRunAction(`保存 ${targetPath.slice(targetPath.lastIndexOf('/') + 1)}`, async () => {
      const res = await desktopApi().writeDeviceTextFile(targetPath, nextContent, fullFs);
      setEditingFile((prev) =>
        prev && prev.path === targetPath
          ? { ...prev, content: nextContent, sizeBytes: res.sizeBytes }
          : prev,
      );
      await loadDirectory(parentDir, fullFs);
      onNotice(`已保存修改至 ${targetPath}`);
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
    if (!busy && hasControl && isDirWritable) {
      setDragActive(true);
    }
  }

  function handleDragLeave(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
      setDragActive(false);
    }
  }

  function handleDrop(ev: DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    ev.stopPropagation();
    setDragActive(false);
    if (busy || !hasControl || !isDirWritable) return;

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

  const totalEntries = listing?.entries.length ?? 0;
  const filteredEntries: DeviceFileEntry[] = (listing?.entries ?? []).filter((entry) => {
    if (!searchQuery.trim()) return true;
    return entry.name.toLowerCase().includes(searchQuery.trim().toLowerCase());
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Card
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          'relative flex min-h-0 flex-1 flex-col overflow-hidden transition-colors',
          dragActive && 'border-emerald-500/60 ring-2 ring-emerald-500/20',
        )}
      >
        {/* 全卡拖拽上传接收蒙层 */}
        {dragActive && (
          <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-background/88 backdrop-blur-[2px]">
            <div className="flex size-11 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <UploadCloud className="size-5" />
            </div>
            <div className="text-sm font-semibold text-foreground">
              松开以上传到词典笔
            </div>
            <div className="font-mono text-xs text-muted-foreground">
              目标目录：{listing?.currentPath ?? currentPath}
            </div>
          </div>
        )}

        {/* 1. 顶部标题与文件操作 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-[14.5px] font-semibold tracking-tight text-foreground">
              文件管理
            </h2>

            {overview && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                <HardDrive className="size-3 opacity-80" />
                可用 {formatBytes(overview.freeUserdiskBytes)}
              </span>
            )}

            {hasControl && listing && !isDirWritable && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/[0.08] px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                <Lock className="size-3" />
                只读分区
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="mr-1 flex items-center gap-1.5">
                  <Switch
                    id="full-fs-switch"
                    checked={fullFs}
                    disabled={busy}
                    onCheckedChange={handleToggleFullFs}
                  />
                  <Label
                    htmlFor="full-fs-switch"
                    className="cursor-pointer text-[11.5px] text-muted-foreground"
                  >
                    高级全盘浏览
                  </Label>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                开启后可只读浏览根文件系统 / 并访问 /userdata 等分区（始终禁止触碰 /dev 节点）
              </TooltipContent>
            </Tooltip>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !hasControl || !isDirWritable}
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
              disabled={busy || !hasControl || !isDirWritable}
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
              disabled={busy || !hasControl || !isDirWritable}
              onClick={() => {
                setCreatingFolder((prev) => !prev);
                setNewFolderName('');
              }}
            >
              <FolderPlus />
              新建文件夹
            </Button>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="刷新目录"
                  disabled={busy || !hasControl || loadingDir}
                  onClick={() => navigateTo(listing?.currentPath ?? currentPath)}
                >
                  <RefreshCw className={cn('size-3.5', loadingDir && 'animate-spin')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>刷新当前目录</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* 2. 面包屑导航、路径直达与搜索栏 */}
        <div className="flex shrink-0 flex-col gap-2 border-y border-border/60 bg-muted/20 px-5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="返回上一级"
                    disabled={busy || !hasControl || !listing?.parentPath}
                    onClick={() => {
                      if (listing?.parentPath) navigateTo(listing.parentPath);
                    }}
                    className="size-7 shrink-0"
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>返回上一级目录</TooltipContent>
              </Tooltip>

              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 overflow-hidden">
                {breadcrumbs.map((crumb, idx) => (
                  <span key={crumb.path} className="inline-flex items-center gap-0.5">
                    {idx > 0 && (
                      <ChevronRight className="size-3 text-muted-foreground/55" />
                    )}
                    <button
                      type="button"
                      disabled={busy || !hasControl}
                      onClick={() => navigateTo(crumb.path)}
                      className={cn(
                        'cursor-pointer rounded-md px-1.5 py-0.5 font-mono text-xs transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50',
                        idx === breadcrumbs.length - 1
                          ? 'bg-card font-semibold text-foreground shadow-2xs ring-1 ring-border/70'
                          : 'text-muted-foreground',
                      )}
                    >
                      {crumb.label}
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (pathInput.trim()) navigateTo(pathInput.trim());
                }}
              >
                <Input
                  className="h-7 w-44 bg-card/80 font-mono text-xs"
                  aria-label="目标路径"
                  value={pathInput}
                  disabled={!hasControl || busy}
                  onChange={(e) => setPathInput(e.target.value)}
                />
                <Button
                  type="submit"
                  variant="outline"
                  size="xs"
                  className="h-7 px-2"
                  disabled={!hasControl || busy}
                >
                  前往
                </Button>
              </form>

              <div className="relative w-48">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
                <Input
                  className="h-7 bg-card/80 pr-7 pl-8 text-xs"
                  placeholder="筛选文件名…"
                  aria-label="筛选当前目录文件名"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="清空筛选"
                    onClick={() => setSearchQuery('')}
                    className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 高级全盘快捷书签 */}
          {fullFs && hasControl && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {[
                ['/userdisk', '/userdisk · 用户大盘'],
                ['/userdata', '/userdata · 配置数据'],
                ['/oem/secondary/etc/miniapp', '/oem/.../miniapp · 预置框架'],
                ['/', '/ · 只读根分区'],
              ].map(([p, label]) => (
                <button
                  key={p}
                  type="button"
                  disabled={busy}
                  onClick={() => navigateTo(p!)}
                  className={cn(
                    'cursor-pointer rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition-colors disabled:opacity-50',
                    currentPath === p
                      ? 'border-border bg-card font-medium text-foreground shadow-2xs'
                      : 'border-border/60 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 3. 目录表格区（仅内部滚动，表头吸顶） */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-3.5">
          {/* 内联新建文件夹表单 */}
          {creatingFolder && (
            <form
              className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-muted/35 px-3 py-2"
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
              <FolderPlus className="size-4 shrink-0 text-muted-foreground" />
              <span className="text-xs font-medium text-foreground/85">新建目录</span>
              <Input
                className="h-7 flex-1 bg-card font-mono text-xs"
                placeholder="输入文件夹名称（如 Books 或 Dicts）"
                value={newFolderName}
                autoFocus
                onChange={(e) => setNewFolderName(e.target.value)}
              />
              <Button
                type="submit"
                size="xs"
                className="h-7 px-2.5"
                disabled={!newFolderName.trim() || newFolderName.includes('/') || busy}
              >
                <Check />
                创建
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-7"
                onClick={() => setCreatingFolder(false)}
              >
                <X />
                取消
              </Button>
            </form>
          )}

          {!hasControl ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/80 bg-muted/20 px-4 text-center">
              <FolderOpen className="size-5 text-muted-foreground/70" />
              <span className="text-xs font-medium text-foreground/85">尚未连接词典笔</span>
              <span className="text-[11.5px] text-muted-foreground">
                连接后即可流式浏览与传输 <code className="font-mono">/userdisk</code>{' '}
                中的电子书、词库与音频资料
              </span>
            </div>
          ) : !listing ? (
            <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-dashed border-border/80 bg-muted/20 text-xs text-muted-foreground">
              正在读取目录内容…
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/80 bg-muted/20 text-center">
              <span className="text-xs font-medium text-foreground/85">
                {searchQuery.trim() ? '没有匹配的文件' : '当前目录为空'}
              </span>
              <span className="text-[11.5px] text-muted-foreground">
                {searchQuery.trim()
                  ? '换个关键词试试，或清空筛选条件'
                  : isDirWritable
                    ? '可直接将电脑上的文件或文件夹拖入此处上传'
                    : '该只读目录下暂无条目'}
              </span>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border/75 [&>[data-slot=table-container]]:overflow-visible">
              <Table>
                <TableHeader className="sticky top-0 z-10 bg-muted/95 backdrop-blur-sm">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-8 text-[11px]">名称</TableHead>
                    <TableHead className="h-8 text-[11px]">类型</TableHead>
                    <TableHead className="h-8 text-[11px]">大小</TableHead>
                    <TableHead className="h-8 text-[11px]">修改时间</TableHead>
                    <TableHead className="h-8 text-[11px]">权限</TableHead>
                    <TableHead className="h-8 text-right text-[11px]">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEntries.map((entry) => {
                    const isRenaming = renamingEntryPath === entry.path;
                    const isProtected = PROTECTED_UI_PATHS.has(entry.path);
                    const canViewText = isTextViewableFile(entry);
                    const canExport = entry.kind === 'file' || entry.kind === 'dir';
                    const canMutate = isDirWritable && !isProtected;
                    const isSelected = selectedPath === entry.path;
                    return (
                      <ContextMenu key={entry.path}>
                        <ContextMenuTrigger asChild>
                          <TableRow
                            data-state={isSelected ? 'selected' : undefined}
                            onClick={() => {
                              if (!isRenaming) setSelectedPath(entry.path);
                            }}
                            onContextMenu={() => {
                              if (!isRenaming) setSelectedPath(entry.path);
                            }}
                            onDoubleClick={() => {
                              if (busy || isRenaming) return;
                              if (entry.kind === 'dir') {
                                navigateTo(entry.path);
                              } else if (canViewText) {
                                openTextFile(entry);
                              }
                            }}
                            className={cn(
                              'select-none',
                              !isRenaming && 'cursor-default',
                              isSelected && 'bg-accent/70 hover:bg-accent/80',
                              'data-[state=open]:bg-accent/70',
                            )}
                          >
                            <TableCell className="max-w-[340px] py-2">
                              {isRenaming ? (
                                <form
                                  className="flex items-center gap-1.5"
                                  onClick={(e) => e.stopPropagation()}
                                  onDoubleClick={(e) => e.stopPropagation()}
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
                                    className="h-7 font-mono text-xs"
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
                              ) : (
                                <div
                                  className={cn(
                                    'flex items-center gap-2 font-mono text-xs',
                                    entry.kind === 'dir'
                                      ? 'font-medium text-foreground'
                                      : 'text-foreground/90',
                                  )}
                                >
                                  {renderEntryIcon(entry)}
                                  <span className="truncate">
                                    {entry.name}
                                    {entry.symlinkTarget ? ` → ${entry.symlinkTarget}` : ''}
                                  </span>
                                </div>
                              )}
                            </TableCell>

                            <TableCell className="py-2">
                              {entry.kind === 'dir' ? (
                                <span className="inline-flex items-center rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground/85">
                                  目录
                                </span>
                              ) : entry.kind === 'symlink' ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-border/75 bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground">
                                  <span className="size-1.5 rounded-full bg-amber-500" />
                                  软链
                                </span>
                              ) : (
                                <span className="inline-flex items-center rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                                  {entry.kind === 'file' ? '文件' : '特殊'}
                                </span>
                              )}
                            </TableCell>

                            <TableCell className="py-2 font-mono text-[11.5px] text-muted-foreground tabular-nums">
                              {entry.kind === 'file' ? formatBytes(entry.sizeBytes) : '—'}
                            </TableCell>

                            <TableCell className="py-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                              {entry.modifiedAtMs
                                ? new Date(entry.modifiedAtMs).toLocaleString()
                                : '—'}
                            </TableCell>

                            <TableCell className="py-2 font-mono text-[11px] text-muted-foreground">
                              {entry.modeOctal}
                            </TableCell>

                            <TableCell
                              className="py-2 text-right"
                              onClick={(e) => e.stopPropagation()}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center justify-end gap-1">
                                {canExport ? (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={`导出 ${entry.name}`}
                                        disabled={busy}
                                        className="size-6 text-muted-foreground hover:text-foreground"
                                        onClick={() => exportEntry(entry)}
                                      >
                                        <Download className="size-3.5" />
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>导出到本机</TooltipContent>
                                  </Tooltip>
                                ) : (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <span className="inline-flex">
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon-sm"
                                          aria-label={`${entry.name} 不可导出`}
                                          disabled
                                          className="size-6 text-muted-foreground"
                                        >
                                          <Download className="size-3.5" />
                                        </Button>
                                      </span>
                                    </TooltipTrigger>
                                    <TooltipContent>仅支持导出普通文件或目录</TooltipContent>
                                  </Tooltip>
                                )}

                                {isDirWritable &&
                                  (isProtected ? (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <span className="inline-flex">
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            aria-label={`${entry.name} 不可删除`}
                                            disabled
                                            className="size-6 text-muted-foreground"
                                          >
                                            <Trash2 className="size-3.5" />
                                          </Button>
                                        </span>
                                      </TooltipTrigger>
                                      <TooltipContent>受保护的系统路径，不可删除</TooltipContent>
                                    </Tooltip>
                                  ) : (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon-sm"
                                          aria-label={`删除 ${entry.name}`}
                                          disabled={busy}
                                          className="size-6 text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                                          onClick={() => setDeletingEntry(entry)}
                                        >
                                          <Trash2 className="size-3.5" />
                                        </Button>
                                      </TooltipTrigger>
                                      <TooltipContent>删除「{entry.name}」</TooltipContent>
                                    </Tooltip>
                                  ))}

                                <DropdownMenu
                                  onOpenChange={(open) => {
                                    if (open) setSelectedPath(entry.path);
                                  }}
                                >
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-sm"
                                      aria-label={`更多操作：${entry.name}`}
                                      className="size-6 text-muted-foreground hover:text-foreground"
                                    >
                                      <MoreHorizontal className="size-3.5" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent>
                                    {entry.kind === 'dir' && (
                                      <DropdownMenuItem
                                        disabled={busy}
                                        onSelect={() => navigateTo(entry.path)}
                                      >
                                        <FolderOpen />
                                        打开目录
                                      </DropdownMenuItem>
                                    )}

                                    {canViewText && (
                                      <DropdownMenuItem
                                        disabled={busy}
                                        onSelect={() => openTextFile(entry)}
                                      >
                                        <FileText />
                                        {canMutate ? '以文本编辑' : '以只读文本查看'}
                                      </DropdownMenuItem>
                                    )}

                                    {canExport && (
                                      <DropdownMenuItem
                                        disabled={busy}
                                        onSelect={() => exportEntry(entry)}
                                      >
                                        <Download />
                                        导出到本机
                                      </DropdownMenuItem>
                                    )}

                                    <DropdownMenuItem onSelect={() => copyEntryPath(entry)}>
                                      <Copy />
                                      复制路径
                                    </DropdownMenuItem>

                                    {isDirWritable && (
                                      <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          disabled={busy || isProtected}
                                          onSelect={() => startRename(entry)}
                                        >
                                          <Pencil />
                                          重命名
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          disabled={busy || isProtected || entry.kind === 'symlink'}
                                          onSelect={() => setChmodEntry(entry)}
                                        >
                                          <Shield />
                                          修改权限…
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          variant="destructive"
                                          disabled={busy || isProtected}
                                          onSelect={() => setDeletingEntry(entry)}
                                        >
                                          <Trash2 />
                                          删除
                                        </DropdownMenuItem>
                                      </>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </TableCell>
                          </TableRow>
                        </ContextMenuTrigger>

                        <ContextMenuContent>
                          {entry.kind === 'dir' && (
                            <ContextMenuItem
                              disabled={busy}
                              onSelect={() => navigateTo(entry.path)}
                            >
                              <FolderOpen />
                              打开目录
                            </ContextMenuItem>
                          )}

                          {canViewText && (
                            <ContextMenuItem
                              disabled={busy}
                              onSelect={() => openTextFile(entry)}
                            >
                              <FileText />
                              {canMutate ? '以文本编辑' : '以只读文本查看'}
                            </ContextMenuItem>
                          )}

                          {canExport && (
                            <ContextMenuItem
                              disabled={busy}
                              onSelect={() => exportEntry(entry)}
                            >
                              <Download />
                              导出到本机
                            </ContextMenuItem>
                          )}

                          <ContextMenuItem onSelect={() => copyEntryPath(entry)}>
                            <Copy />
                            复制路径
                          </ContextMenuItem>

                          {isDirWritable && (
                            <>
                              <ContextMenuSeparator />
                              <ContextMenuItem
                                disabled={busy || isProtected}
                                onSelect={() => startRename(entry)}
                              >
                                <Pencil />
                                重命名
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={busy || isProtected || entry.kind === 'symlink'}
                                onSelect={() => setChmodEntry(entry)}
                              >
                                <Shield />
                                修改权限…
                              </ContextMenuItem>
                              <ContextMenuItem
                                variant="destructive"
                                disabled={busy || isProtected}
                                onSelect={() => setDeletingEntry(entry)}
                              >
                                <Trash2 />
                                删除
                              </ContextMenuItem>
                            </>
                          )}
                        </ContextMenuContent>
                      </ContextMenu>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        {/* 4. 底部轻状态条 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-5 py-2 text-[11px] text-muted-foreground">
          {hasControl && listing && !isDirWritable ? (
            <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
              <Lock className="size-3 shrink-0" />
              当前目录位于只读文件系统（EROFS），仅支持浏览与导出下载
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <UploadCloud className="size-3 opacity-75" />
              默认沙盒锁定 <code className="font-mono text-foreground/80">/userdisk</code>
              ，支持将本地文件或文件夹直接拖入此处流式上传
            </span>
          )}
          {hasControl && listing && (
            <span className="tabular-nums">
              显示 {filteredEntries.length} / {totalEntries} 项
            </span>
          )}
        </div>
      </Card>

      <TextFileDialog
        file={editingFile}
        busy={busy}
        onClose={() => setEditingFile(null)}
        onSave={saveTextFile}
        onNotice={onNotice}
      />

      <ChmodDialog
        entry={chmodEntry}
        busy={busy}
        onClose={() => setChmodEntry(null)}
        onApply={applyChmod}
      />

      <AlertDialog
        open={Boolean(deletingEntry)}
        onOpenChange={(open) => !open && setDeletingEntry(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认永久删除「{deletingEntry?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              将从词典笔彻底移除
              {deletingEntry?.kind === 'dir'
                ? '该文件夹及其包含的全部子文件'
                : '该文件'}
              （路径{' '}
              <code className="font-mono text-foreground">{deletingEntry?.path}</code>
              ），删除后不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-500 text-white hover:bg-red-600"
              onClick={() => {
                if (!deletingEntry) return;
                const target = deletingEntry;
                const parentDir = listing?.currentPath ?? currentPath;
                setDeletingEntry(null);
                void onRunAction(`删除 ${target.name}`, async () => {
                  await desktopApi().deleteDevicePath(target.path, fullFs);
                  await loadDirectory(parentDir, fullFs);
                  await onRefresh();
                  onNotice(`已删除 ${target.path}`);
                });
              }}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
