import {
  ArrowDown,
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
  FilePlus,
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
  PackageOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Upload,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from 'react';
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
import {
  computeRangeSelection,
  filterAndSortEntries,
  type FileSortKey,
  type SortDirection,
} from './files/fileListModel.js';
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

function isExtractableTarArchive(entry: DeviceFileEntry): boolean {
  if (entry.kind !== 'file') return false;
  return /\.(tar\.gz|tgz|tar)$/i.test(entry.name);
}

function pickUniqueArchivePath(
  destDir: string,
  entries: DeviceFileEntry[],
  existingNames: Set<string>,
): string {
  const base =
    entries.length === 1 && entries[0]
      ? entries[0].name.replace(/\.(tar\.gz|tgz|tar)$/i, '') || entries[0].name
      : 'archive';
  let candidate = `${base}.tar.gz`;
  let idx = 2;
  while (existingNames.has(candidate)) {
    candidate = `${base}-${idx}.tar.gz`;
    idx += 1;
  }
  return joinPosixPath(destDir, candidate);
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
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

  // 排序状态
  const [sortKey, setSortKey] = useState<FileSortKey>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');

  // 新建目录 / 新建空白文件、重命名、多选与弹层状态
  const [creatingKind, setCreatingKind] = useState<'dir' | 'file' | null>(null);
  const [createName, setCreateName] = useState<string>('');
  const [renamingEntryPath, setRenamingEntryPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [editingFile, setEditingFile] = useState<DeviceTextFileContent | null>(null);
  const [chmodEntry, setChmodEntry] = useState<DeviceFileEntry | null>(null);
  const [deletingEntries, setDeletingEntries] = useState<DeviceFileEntry[]>([]);

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const busy = Boolean(busyLabel);
  const overview = snapshot.root.overview;
  const isDirWritable = Boolean(listing?.writable);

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

  const clearSelection = useCallback(() => {
    setSelectedPaths(new Set());
    setSelectionAnchor(null);
  }, []);

  const navigateTo = useCallback(
    (nextPath: string, nextFullFs = fullFs) => {
      setCreatingKind(null);
      setRenamingEntryPath(null);
      clearSelection();
      void onRunAction('读取目录', async () => {
        await loadDirectory(nextPath, nextFullFs);
      });
    },
    [clearSelection, fullFs, loadDirectory, onRunAction],
  );

  const openTextFile = useCallback(
    (entry: DeviceFileEntry) => {
      void onRunAction(`打开 ${entry.name}`, async () => {
        const content = await desktopApi().readDeviceTextFile(entry.path, fullFs);
        setEditingFile(content);
      });
    },
    [fullFs, onRunAction],
  );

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

  function exportSelectedEntries(entries: DeviceFileEntry[]) {
    const exportable = entries.filter(
      (e): e is DeviceFileEntry & { kind: 'file' | 'dir' } =>
        e.kind === 'file' || e.kind === 'dir',
    );
    if (exportable.length === 0) return;
    if (exportable.length === 1) {
      const only = exportable[0];
      if (only) exportEntry(only);
      return;
    }
    void onRunAction(`批量导出 ${exportable.length} 项`, async () => {
      const res = await desktopApi().exportDevicePathsToFolder(
        exportable.map((e) => ({ path: e.path, kind: e.kind })),
        fullFs,
      );
      if (res) {
        onNotice(
          `已批量导出 ${res.transferredFiles} 个文件（${formatBytes(res.totalBytes)}）至 ${res.targetPath}`,
        );
      }
    });
  }

  function copyEntryPath(entry: DeviceFileEntry) {
    void navigator.clipboard.writeText(entry.path);
    onNotice(`已复制路径：${entry.path}`);
  }

  const startRename = useCallback((entry: DeviceFileEntry) => {
    setCreatingKind(null);
    setRenamingEntryPath(entry.path);
    setRenameValue(entry.name);
  }, []);

  function startCreate(kind: 'dir' | 'file') {
    setRenamingEntryPath(null);
    setCreatingKind(kind);
    setCreateName('');
  }

  function pickAndUpload(mode: 'files' | 'folder') {
    const destDir = listing?.currentPath ?? currentPath;
    void onRunAction(mode === 'folder' ? '上传文件夹' : '上传文件', async () => {
      const res = await desktopApi().pickAndUploadFilesToDevice(destDir, mode, fullFs);
      if (res) {
        await loadDirectory(destDir, fullFs);
        await onRefresh();
        onNotice(
          mode === 'folder'
            ? `已递归上传文件夹（共 ${res.transferredFiles} 个文件，${formatBytes(res.totalBytes)}）`
            : `已上传 ${res.transferredFiles} 个文件（${formatBytes(res.totalBytes)}）`,
        );
      }
    });
  }

  function compressEntries(entries: DeviceFileEntry[]) {
    const valid = entries.filter((e) => e.kind === 'file' || e.kind === 'dir');
    if (valid.length === 0) return;
    const destDir = listing?.currentPath ?? currentPath;
    const existingNames = new Set((listing?.entries ?? []).map((e) => e.name));
    const archivePath = pickUniqueArchivePath(destDir, valid, existingNames);
    const archiveName = archivePath.slice(archivePath.lastIndexOf('/') + 1);
    void onRunAction(`压缩为 ${archiveName}`, async () => {
      const res = await desktopApi().compressDevicePaths(
        valid.map((e) => e.path),
        archivePath,
        fullFs,
      );
      await loadDirectory(destDir, fullFs);
      await onRefresh();
      onNotice(
        res.bytesWritten !== undefined
          ? `已压缩生成 ${archiveName}（${formatBytes(res.bytesWritten)}）`
          : `已压缩生成 ${archiveName}`,
      );
    });
  }

  function extractEntry(entry: DeviceFileEntry) {
    const destDir = listing?.currentPath ?? currentPath;
    void onRunAction(`解压 ${entry.name}`, async () => {
      await desktopApi().extractDeviceArchive(entry.path, destDir, fullFs);
      await loadDirectory(destDir, fullFs);
      await onRefresh();
      onNotice(`已将 ${entry.name} 解压至 ${destDir}`);
    });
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
    clearSelection();
    setFullFs(enabled);
    setCurrentPath(nextPath);
    setPathInput(nextPath);
  }

  function toggleSort(nextKey: FileSortKey) {
    if (sortKey === nextKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(nextKey);
      setSortDir(nextKey === 'name' ? 'asc' : 'desc');
    }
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
      const res = await desktopApi().uploadLocalPathsToDevice(localPaths, destDir, fullFs);
      await loadDirectory(destDir, fullFs);
      await onRefresh();
      onNotice(
        `已上传 ${res.transferredFiles} 个文件（共 ${formatBytes(res.totalBytes)}）至 ${destDir}`,
      );
    });
  }

  const totalEntries = listing?.entries.length ?? 0;
  const visibleEntries = useMemo(
    () => filterAndSortEntries(listing?.entries ?? [], searchQuery, sortKey, sortDir),
    [listing?.entries, searchQuery, sortKey, sortDir],
  );
  const orderedPaths = useMemo(() => visibleEntries.map((e) => e.path), [visibleEntries]);
  const selectedEntries = useMemo(
    () => visibleEntries.filter((e) => selectedPaths.has(e.path)),
    [visibleEntries, selectedPaths],
  );
  const deletableSelected = useMemo(
    () =>
      isDirWritable
        ? selectedEntries.filter((e) => !PROTECTED_UI_PATHS.has(e.path))
        : [],
    [isDirWritable, selectedEntries],
  );
  const exportableSelectedCount = useMemo(
    () => selectedEntries.filter((e) => e.kind === 'file' || e.kind === 'dir').length,
    [selectedEntries],
  );

  function handleRowClick(ev: MouseEvent<HTMLTableRowElement>, entry: DeviceFileEntry) {
    if (ev.shiftKey) {
      const range = computeRangeSelection(orderedPaths, selectionAnchor, entry.path);
      setSelectedPaths(new Set(range));
      if (!selectionAnchor) setSelectionAnchor(entry.path);
      return;
    }
    if (ev.metaKey || ev.ctrlKey) {
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(entry.path)) {
          next.delete(entry.path);
        } else {
          next.add(entry.path);
        }
        return next;
      });
      setSelectionAnchor(entry.path);
      return;
    }
    setSelectedPaths(new Set([entry.path]));
    setSelectionAnchor(entry.path);
  }

  // 键盘快捷键：↑/↓ 选行、Enter 打开、Backspace/⌘↑ 返回上级、F2 重命名、Delete/⌘⌫ 删除、⌘A 全选、Esc 清空
  const keyStateRef = useRef({
    busy,
    hasControl,
    isDirWritable,
    parentPath: listing?.parentPath ?? null,
    visibleEntries,
    orderedPaths,
    selectedEntries,
    deletableSelected,
    selectionAnchor,
    modalOpen: Boolean(
      editingFile || chmodEntry || deletingEntries.length > 0 || renamingEntryPath || creatingKind,
    ),
  });
  keyStateRef.current = {
    busy,
    hasControl,
    isDirWritable,
    parentPath: listing?.parentPath ?? null,
    visibleEntries,
    orderedPaths,
    selectedEntries,
    deletableSelected,
    selectionAnchor,
    modalOpen: Boolean(
      editingFile || chmodEntry || deletingEntries.length > 0 || renamingEntryPath || creatingKind,
    ),
  };

  useEffect(() => {
    function onKeyDown(ev: KeyboardEvent) {
      const st = keyStateRef.current;
      if (!st.hasControl || st.busy || st.modalOpen) return;
      if (isEditableElement(ev.target)) return;

      const mod = ev.metaKey || ev.ctrlKey;

      if (mod && ev.key.toLowerCase() === 'a') {
        if (st.orderedPaths.length > 0) {
          ev.preventDefault();
          setSelectedPaths(new Set(st.orderedPaths));
          setSelectionAnchor(st.orderedPaths[0] ?? null);
        }
        return;
      }

      if (ev.key === 'Escape') {
        if (st.selectedEntries.length > 0) {
          ev.preventDefault();
          clearSelection();
        }
        return;
      }

      if ((ev.metaKey || ev.altKey) && ev.key === 'ArrowUp') {
        if (st.parentPath) {
          ev.preventDefault();
          navigateTo(st.parentPath);
        }
        return;
      }

      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        if (st.orderedPaths.length === 0) return;
        ev.preventDefault();
        const delta = ev.key === 'ArrowDown' ? 1 : -1;
        const currentFocus =
          st.selectedEntries.length === 1
            ? (st.selectedEntries[0]?.path ?? null)
            : st.selectionAnchor;
        const idx = currentFocus ? st.orderedPaths.indexOf(currentFocus) : -1;
        const nextIdx =
          idx < 0
            ? delta > 0
              ? 0
              : st.orderedPaths.length - 1
            : Math.max(0, Math.min(st.orderedPaths.length - 1, idx + delta));
        const nextPath = st.orderedPaths[nextIdx];
        if (!nextPath) return;

        if (ev.shiftKey) {
          const range = computeRangeSelection(st.orderedPaths, st.selectionAnchor, nextPath);
          setSelectedPaths(new Set(range));
        } else {
          setSelectedPaths(new Set([nextPath]));
          setSelectionAnchor(nextPath);
        }
        return;
      }

      if (ev.key === 'Enter' && st.selectedEntries.length === 1) {
        const entry = st.selectedEntries[0];
        if (!entry) return;
        if (entry.kind === 'dir') {
          ev.preventDefault();
          navigateTo(entry.path);
        } else if (isTextViewableFile(entry)) {
          ev.preventDefault();
          openTextFile(entry);
        }
        return;
      }

      if (ev.key === 'F2' && st.selectedEntries.length === 1 && st.isDirWritable) {
        const entry = st.selectedEntries[0];
        if (entry && !PROTECTED_UI_PATHS.has(entry.path)) {
          ev.preventDefault();
          startRename(entry);
        }
        return;
      }

      if (ev.key === 'Delete' || (ev.metaKey && ev.key === 'Backspace')) {
        if (st.deletableSelected.length > 0) {
          ev.preventDefault();
          setDeletingEntries(st.deletableSelected);
        }
        return;
      }

      if (ev.key === 'Backspace' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        if (st.parentPath) {
          ev.preventDefault();
          navigateTo(st.parentPath);
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearSelection, navigateTo, openTextFile, startRename]);

  function renderSortIndicator(key: FileSortKey) {
    if (sortKey !== key) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="size-3 text-foreground" />
    ) : (
      <ArrowDown className="size-3 text-foreground" />
    );
  }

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
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-3.5">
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
              onClick={() => pickAndUpload('files')}
            >
              <Upload />
              上传文件
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !hasControl || !isDirWritable}
              onClick={() => pickAndUpload('folder')}
            >
              <FolderUp />
              上传文件夹
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || !hasControl || !isDirWritable}
                >
                  <Plus />
                  新建
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => startCreate('dir')}>
                  <FolderPlus />
                  新建文件夹
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => startCreate('file')}>
                  <FilePlus />
                  新建文本文件
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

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
                <TooltipContent>返回上一级目录（Backspace / ⌘↑）</TooltipContent>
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

        {/* 3. 目录表格区（仅内部滚动，表头吸顶，空白处支持右键菜单） */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-3.5">
          {/* 内联新建文件夹 / 新建空白文本文件表单 */}
          {creatingKind && (
            <form
              className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-muted/35 px-3 py-2"
              onSubmit={(e) => {
                e.preventDefault();
                const clean = createName.trim();
                if (!clean || clean.includes('/')) return;
                const destDir = listing?.currentPath ?? currentPath;
                const newPath = joinPosixPath(destDir, clean);
                const kind = creatingKind;
                void onRunAction(kind === 'dir' ? '新建文件夹' : '新建文件', async () => {
                  if (kind === 'dir') {
                    await desktopApi().createDeviceDirectory(newPath, fullFs);
                    setCreatingKind(null);
                    setCreateName('');
                    await loadDirectory(destDir, fullFs);
                    onNotice(`已创建文件夹 ${newPath}`);
                  } else {
                    await desktopApi().writeDeviceTextFile(newPath, '', fullFs);
                    setCreatingKind(null);
                    setCreateName('');
                    await loadDirectory(destDir, fullFs);
                    setEditingFile({
                      path: newPath,
                      content: '',
                      sizeBytes: 0,
                      writable: true,
                    });
                    onNotice(`已创建文件 ${newPath}`);
                  }
                });
              }}
            >
              {creatingKind === 'dir' ? (
                <FolderPlus className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <FilePlus className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="text-xs font-medium text-foreground/85">
                {creatingKind === 'dir' ? '新建目录' : '新建文本文件'}
              </span>
              <Input
                className="h-7 flex-1 bg-card font-mono text-xs"
                placeholder={
                  creatingKind === 'dir'
                    ? '输入文件夹名称（如 Books 或 Dicts）'
                    : '输入文件名（如 notes.txt 或 start.sh）'
                }
                value={createName}
                autoFocus
                onChange={(e) => setCreateName(e.target.value)}
              />
              <Button
                type="submit"
                size="xs"
                className="h-7 px-2.5"
                disabled={!createName.trim() || createName.includes('/') || busy}
              >
                <Check />
                {creatingKind === 'dir' ? '创建' : '创建并编辑'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-7"
                onClick={() => setCreatingKind(null)}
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
          ) : (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                {visibleEntries.length === 0 ? (
                  <div
                    onClick={clearSelection}
                    className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/80 bg-muted/20 text-center"
                  >
                    <span className="text-xs font-medium text-foreground/85">
                      {searchQuery.trim() ? '没有匹配的文件' : '当前目录为空'}
                    </span>
                    <span className="text-[11.5px] text-muted-foreground">
                      {searchQuery.trim()
                        ? '换个关键词试试，或清空筛选条件'
                        : isDirWritable
                          ? '可拖入文件上传，或右键新建文件夹 / 文本文件'
                          : '该只读目录下暂无条目'}
                    </span>
                  </div>
                ) : (
                  <div
                    onClick={(ev) => {
                      if (ev.target === ev.currentTarget) clearSelection();
                    }}
                    className="min-h-0 flex-1 overflow-auto rounded-lg border border-border/75 [&>[data-slot=table-container]]:overflow-visible"
                  >
                    <Table>
                      <TableHeader className="sticky top-0 z-10 bg-muted/95 backdrop-blur-sm">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="h-8 text-[11px]">
                            <button
                              type="button"
                              onClick={() => toggleSort('name')}
                              className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground"
                            >
                              <span>名称</span>
                              {renderSortIndicator('name')}
                            </button>
                          </TableHead>
                          <TableHead className="h-8 text-[11px]">类型</TableHead>
                          <TableHead className="h-8 text-[11px]">
                            <button
                              type="button"
                              onClick={() => toggleSort('size')}
                              className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground"
                            >
                              <span>大小</span>
                              {renderSortIndicator('size')}
                            </button>
                          </TableHead>
                          <TableHead className="h-8 text-[11px]">
                            <button
                              type="button"
                              onClick={() => toggleSort('mtime')}
                              className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground"
                            >
                              <span>修改时间</span>
                              {renderSortIndicator('mtime')}
                            </button>
                          </TableHead>
                          <TableHead className="h-8 text-[11px]">权限</TableHead>
                          <TableHead className="h-8 text-right text-[11px]">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {visibleEntries.map((entry) => {
                          const isRenaming = renamingEntryPath === entry.path;
                          const isProtected = PROTECTED_UI_PATHS.has(entry.path);
                          const canViewText = isTextViewableFile(entry);
                          const canExport = entry.kind === 'file' || entry.kind === 'dir';
                          const canMutate = isDirWritable && !isProtected;
                          const isSelected = selectedPaths.has(entry.path);
                          const multiContext = isSelected && selectedEntries.length > 1;

                          return (
                            <ContextMenu key={entry.path}>
                              <ContextMenuTrigger asChild>
                                <TableRow
                                  data-state={isSelected ? 'selected' : undefined}
                                  onClick={(ev) => {
                                    if (!isRenaming) handleRowClick(ev, entry);
                                  }}
                                  onContextMenu={() => {
                                    if (isRenaming) return;
                                    if (!selectedPaths.has(entry.path)) {
                                      setSelectedPaths(new Set([entry.path]));
                                      setSelectionAnchor(entry.path);
                                    }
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
                                                onClick={() => setDeletingEntries([entry])}
                                              >
                                                <Trash2 className="size-3.5" />
                                              </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>删除「{entry.name}」</TooltipContent>
                                          </Tooltip>
                                        ))}

                                      <DropdownMenu
                                        onOpenChange={(open) => {
                                          if (open && !selectedPaths.has(entry.path)) {
                                            setSelectedPaths(new Set([entry.path]));
                                            setSelectionAnchor(entry.path);
                                          }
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
                                              {canExport && (
                                                <DropdownMenuItem
                                                  disabled={busy}
                                                  onSelect={() => compressEntries([entry])}
                                                >
                                                  <FileArchive />
                                                  压缩为 .tar.gz
                                                </DropdownMenuItem>
                                              )}
                                              {isExtractableTarArchive(entry) && (
                                                <DropdownMenuItem
                                                  disabled={busy}
                                                  onSelect={() => extractEntry(entry)}
                                                >
                                                  <PackageOpen />
                                                  解压到当前目录
                                                </DropdownMenuItem>
                                              )}
                                              <DropdownMenuItem
                                                disabled={busy || isProtected}
                                                onSelect={() => startRename(entry)}
                                              >
                                                <Pencil />
                                                重命名
                                              </DropdownMenuItem>
                                              <DropdownMenuItem
                                                disabled={
                                                  busy || isProtected || entry.kind === 'symlink'
                                                }
                                                onSelect={() => setChmodEntry(entry)}
                                              >
                                                <Shield />
                                                修改权限…
                                              </DropdownMenuItem>
                                              <DropdownMenuItem
                                                variant="destructive"
                                                disabled={busy || isProtected}
                                                onSelect={() => setDeletingEntries([entry])}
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
                                {multiContext ? (
                                  <>
                                    <ContextMenuItem
                                      disabled={busy || exportableSelectedCount === 0}
                                      onSelect={() => exportSelectedEntries(selectedEntries)}
                                    >
                                      <Download />
                                      批量导出 {exportableSelectedCount} 项到本机…
                                    </ContextMenuItem>
                                    {isDirWritable && (
                                      <>
                                        <ContextMenuItem
                                          disabled={busy || exportableSelectedCount === 0}
                                          onSelect={() => compressEntries(selectedEntries)}
                                        >
                                          <FileArchive />
                                          压缩 {exportableSelectedCount} 项为 .tar.gz
                                        </ContextMenuItem>
                                        <ContextMenuSeparator />
                                        <ContextMenuItem
                                          variant="destructive"
                                          disabled={busy || deletableSelected.length === 0}
                                          onSelect={() => setDeletingEntries(deletableSelected)}
                                        >
                                          <Trash2 />
                                          批量删除 {deletableSelected.length} 项
                                        </ContextMenuItem>
                                      </>
                                    )}
                                  </>
                                ) : (
                                  <>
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
                                        {canExport && (
                                          <ContextMenuItem
                                            disabled={busy}
                                            onSelect={() => compressEntries([entry])}
                                          >
                                            <FileArchive />
                                            压缩为 .tar.gz
                                          </ContextMenuItem>
                                        )}
                                        {isExtractableTarArchive(entry) && (
                                          <ContextMenuItem
                                            disabled={busy}
                                            onSelect={() => extractEntry(entry)}
                                          >
                                            <PackageOpen />
                                            解压到当前目录
                                          </ContextMenuItem>
                                        )}
                                        <ContextMenuItem
                                          disabled={busy || isProtected}
                                          onSelect={() => startRename(entry)}
                                        >
                                          <Pencil />
                                          重命名
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                          disabled={
                                            busy || isProtected || entry.kind === 'symlink'
                                          }
                                          onSelect={() => setChmodEntry(entry)}
                                        >
                                          <Shield />
                                          修改权限…
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                          variant="destructive"
                                          disabled={busy || isProtected}
                                          onSelect={() => setDeletingEntries([entry])}
                                        >
                                          <Trash2 />
                                          删除
                                        </ContextMenuItem>
                                      </>
                                    )}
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
              </ContextMenuTrigger>

              {/* 空白处右键菜单 */}
              <ContextMenuContent>
                {isDirWritable && (
                  <>
                    <ContextMenuItem disabled={busy} onSelect={() => startCreate('dir')}>
                      <FolderPlus />
                      新建文件夹
                    </ContextMenuItem>
                    <ContextMenuItem disabled={busy} onSelect={() => startCreate('file')}>
                      <FilePlus />
                      新建文本文件
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem disabled={busy} onSelect={() => pickAndUpload('files')}>
                      <Upload />
                      上传文件…
                    </ContextMenuItem>
                    <ContextMenuItem disabled={busy} onSelect={() => pickAndUpload('folder')}>
                      <FolderUp />
                      上传文件夹…
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                  </>
                )}
                <ContextMenuItem
                  disabled={busy || loadingDir}
                  onSelect={() => navigateTo(listing.currentPath)}
                >
                  <RefreshCw />
                  刷新当前目录
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          )}
        </div>

        {/* 4. 底部状态条（多选时自动切换为批量操作条） */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-5 py-2 text-[11px] text-muted-foreground">
          {selectedEntries.length > 1 ? (
            <>
              <span className="font-medium text-foreground tabular-nums">
                已选中 {selectedEntries.length} 项
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy || exportableSelectedCount === 0}
                  onClick={() => exportSelectedEntries(selectedEntries)}
                >
                  <Download />
                  批量导出 ({exportableSelectedCount})
                </Button>
                {isDirWritable && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy || exportableSelectedCount === 0}
                    onClick={() => compressEntries(selectedEntries)}
                  >
                    <FileArchive />
                    压缩为 .tar.gz
                  </Button>
                )}
                {isDirWritable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy || deletableSelected.length === 0}
                    className="text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400 dark:hover:text-red-300"
                    onClick={() => setDeletingEntries(deletableSelected)}
                  >
                    <Trash2 />
                    批量删除 ({deletableSelected.length})
                  </Button>
                )}
                <Button type="button" variant="ghost" size="xs" onClick={clearSelection}>
                  取消选择
                </Button>
              </div>
            </>
          ) : (
            <>
              {hasControl && listing && !isDirWritable ? (
                <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                  <Lock className="size-3 shrink-0" />
                  当前目录位于只读文件系统（EROFS），仅支持浏览与导出下载
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <UploadCloud className="size-3 opacity-75" />
                  支持拖拽上传、空白处右键新建、⌘/Shift 多选，双击打开目录或文本
                </span>
              )}
              {hasControl && listing && (
                <span className="tabular-nums">
                  显示 {visibleEntries.length} / {totalEntries} 项
                </span>
              )}
            </>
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
        open={deletingEntries.length > 0}
        onOpenChange={(open) => !open && setDeletingEntries([])}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deletingEntries.length === 1
                ? `确认永久删除「${deletingEntries[0]?.name}」？`
                : `确认永久删除选中的 ${deletingEntries.length} 个项目？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deletingEntries.length === 1 ? (
                <>
                  将从词典笔彻底移除
                  {deletingEntries[0]?.kind === 'dir'
                    ? '该文件夹及其包含的全部子文件'
                    : '该文件'}
                  （路径{' '}
                  <code className="font-mono text-foreground">{deletingEntries[0]?.path}</code>
                  ），删除后不可恢复。
                </>
              ) : (
                <>
                  将从词典笔彻底移除这 {deletingEntries.length}{' '}
                  个选中的文件或目录（包含子目录内全部内容），删除后不可恢复。
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-500 text-white hover:bg-red-600"
              onClick={() => {
                if (deletingEntries.length === 0) return;
                const targets = [...deletingEntries];
                const parentDir = listing?.currentPath ?? currentPath;
                setDeletingEntries([]);
                const singleTarget = targets.length === 1 ? targets[0] : null;
                void onRunAction(
                  singleTarget
                    ? `删除 ${singleTarget.name}`
                    : `批量删除 ${targets.length} 项`,
                  async () => {
                    for (const target of targets) {
                      await desktopApi().deleteDevicePath(target.path, fullFs);
                    }
                    clearSelection();
                    await loadDirectory(parentDir, fullFs);
                    await onRefresh();
                    onNotice(
                      singleTarget
                        ? `已删除 ${singleTarget.path}`
                        : `已批量删除 ${targets.length} 个项目`,
                    );
                  },
                );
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
