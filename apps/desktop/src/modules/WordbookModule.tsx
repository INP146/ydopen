import {
  ArrowUpDown,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AppSnapshot,
  HistoryWordEntry,
  WordbookDatasetTab,
  WordbookEntry,
  WordbookExportFormat,
  WordbookKeyRef,
  WordbookSnapshot,
  WordbookUpsertItem,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import { Card, CardContent } from '../components/ui/card.js';
import { Checkbox } from '../components/ui/checkbox.js';
import { Input } from '../components/ui/input.js';
import { Label } from '../components/ui/label.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
import { cn } from '../lib/utils.js';

export interface WordbookModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onNotice: (msg: string) => void;
}

type LangFilter = 'all' | 'en-zh' | 'zh-en' | 'other';
type SortMode = 'recent' | 'alpha';

const PAGE_SIZE = 60;

function makeEntryKey(item: Pick<WordbookKeyRef, 'word' | 'srcLang' | 'dstLang'>): string {
  return `${item.word}\0${item.srcLang}\0${item.dstLang}`;
}

function formatLangBadge(srcLang: string, dstLang: string): string {
  const mapLang = (code: string) => {
    if (code === 'en') return '英';
    if (code === 'zh-CHS' || code === 'zh') return '中';
    return code || '?';
  };
  return `${mapLang(srcLang)}→${mapLang(dstLang)}`;
}

function matchesLangFilter(srcLang: string, dstLang: string, filter: LangFilter): boolean {
  if (filter === 'all') return true;
  const isEnZh = srcLang === 'en' && (dstLang === 'zh-CHS' || dstLang === 'zh');
  const isZhEn = (srcLang === 'zh-CHS' || srcLang === 'zh') && dstLang === 'en';
  if (filter === 'en-zh') return isEnZh;
  if (filter === 'zh-en') return isZhEn;
  return !isEnZh && !isZhEn;
}

function formatDateTime(ms: number | null): string {
  if (!ms || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 安全渲染含 <b>...</b> 高亮标记的英文例句，不使用 innerHTML */
function renderHighlightedSentence(text: string): ReactNode {
  const parts = text.split(/(<b>.*?<\/b>)/gi);
  return parts.map((part, idx) => {
    const match = part.match(/^<b>(.*?)<\/b>$/i);
    if (match) {
      return (
        <strong key={idx} className="font-semibold text-sky-600 dark:text-sky-300">
          {match[1]}
        </strong>
      );
    }
    return <span key={idx}>{part.replace(/<\/?[^>]+>/g, '')}</span>;
  });
}

export function WordbookModule({
  snapshot,
  busyLabel,
  onRunAction,
  onNotice,
}: WordbookModuleProps) {
  const [activeTab, setActiveTab] = useState<WordbookDatasetTab>('wordbook');
  const [preferredTable, setPreferredTable] = useState<string | undefined>(undefined);
  const [data, setData] = useState<WordbookSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [langFilter, setLangFilter] = useState<LangFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [page, setPage] = useState(1);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newWord, setNewWord] = useState('');
  const [newPos, setNewPos] = useState('');
  const [newTranslation, setNewTranslation] = useState('');
  const [newDirection, setNewDirection] = useState<'en-zh' | 'zh-en'>('en-zh');

  const [pendingImport, setPendingImport] = useState<{
    fileName: string;
    items: WordbookUpsertItem[];
  } | null>(null);

  const deviceReady = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const connectedSerial = snapshot.connection.serial;

  const loadData = useCallback(
    async (tableOverride?: string) => {
      if (!deviceReady) {
        setData(null);
        setLoadError(null);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const next = await desktopApi().loadWordbookSnapshot(tableOverride ?? preferredTable);
        setData(next);
        if (!tableOverride && !preferredTable && next.activeTable) {
          setPreferredTable(next.activeTable);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [deviceReady, preferredTable],
  );

  useEffect(() => {
    setSelectedKeys(new Set());
    setConfirmDelete(false);
    setExpandedKey(null);
    setPage(1);
    void loadData(preferredTable);
  }, [connectedSerial, deviceReady, preferredTable, loadData]);

  useEffect(() => {
    setSelectedKeys(new Set());
    setConfirmDelete(false);
    setExpandedKey(null);
    setPage(1);
  }, [activeTab, query, langFilter, sortMode]);

  const wordbookKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const w of data?.words ?? []) {
      set.add(makeEntryKey(w));
    }
    return set;
  }, [data]);

  const filteredEntries = useMemo<Array<WordbookEntry | HistoryWordEntry>>(() => {
    const source: Array<WordbookEntry | HistoryWordEntry> =
      activeTab === 'wordbook' ? (data?.words ?? []) : (data?.history ?? []);
    const q = query.trim().toLowerCase();

    const filtered = source.filter((item) => {
      if (!matchesLangFilter(item.srcLang, item.dstLang, langFilter)) return false;
      if (!q) return true;
      return (
        item.word.toLowerCase().includes(q) ||
        item.translation.toLowerCase().includes(q) ||
        item.pos.toLowerCase().includes(q)
      );
    });

    if (sortMode === 'alpha') {
      return [...filtered].sort((a, b) =>
        a.word.toLowerCase().localeCompare(b.word.toLowerCase()),
      );
    }
    return filtered;
  }, [data, activeTab, query, langFilter, sortMode]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageEntries = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredEntries.slice(start, start + PAGE_SIZE);
  }, [filteredEntries, safePage]);

  const selectedEntries = useMemo(
    () => filteredEntries.filter((item) => selectedKeys.has(makeEntryKey(item))),
    [filteredEntries, selectedKeys],
  );

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setConfirmDelete(false);
  };

  const handleExport = (format: WordbookExportFormat) => {
    const target = selectedEntries.length > 0 ? selectedEntries : filteredEntries;
    if (target.length === 0) return;
    void onRunAction('导出词表', async () => {
      const res = await desktopApi().exportWordbookEntries(activeTab, format, target);
      if (!res) return;
      const formatLabel =
        format === 'csv' ? 'CSV' : format === 'markdown' ? 'Markdown' : 'Anki 卡片';
      onNotice(`已导出 ${res.exportedCount} 条记录为 ${formatLabel}：${res.filePath}`);
    });
  };

  const handleAddSingleWord = () => {
    const table = data?.activeTable;
    if (!table) return;
    const word = newWord.trim();
    if (!word) return;
    const item: WordbookUpsertItem = {
      word,
      pos: newPos.trim(),
      translation: newTranslation.trim(),
      srcLang: newDirection === 'en-zh' ? 'en' : 'zh-CHS',
      dstLang: newDirection === 'en-zh' ? 'zh-CHS' : 'en',
    };
    void onRunAction('添加生词', async () => {
      await desktopApi().upsertWordbookEntries(table, [item]);
      setNewWord('');
      setNewPos('');
      setNewTranslation('');
      setShowAddForm(false);
      onNotice(`已添加「${word}」到词典笔生词本`);
      await loadData(table);
    });
  };

  const handlePickImportFile = () => {
    void onRunAction('解析词表文件', async () => {
      const parsed = await desktopApi().pickAndParseWordbookImportFile();
      if (!parsed) return;
      setPendingImport(parsed);
    });
  };

  const handleConfirmImport = () => {
    const table = data?.activeTable;
    if (!table || !pendingImport) return;
    void onRunAction('批量导入生词', async () => {
      const res = await desktopApi().upsertWordbookEntries(table, pendingImport.items);
      const count = res.affectedCount;
      setPendingImport(null);
      onNotice(`已批量导入 ${count} 条生词到词典笔生词本`);
      await loadData(table);
    });
  };

  const handleAddHistoryToWordbook = (entries: HistoryWordEntry[]) => {
    const table = data?.activeTable;
    if (!table || entries.length === 0) return;
    const items: WordbookUpsertItem[] = entries.map((e) => ({
      word: e.word,
      pos: e.pos,
      translation: e.translation,
      srcLang: e.srcLang,
      dstLang: e.dstLang,
    }));
    void onRunAction('加入生词本', async () => {
      const res = await desktopApi().upsertWordbookEntries(table, items);
      onNotice(`已将 ${res.affectedCount} 条查词记录加入生词本`);
      await loadData(table);
    });
  };

  const handleDeleteSelected = () => {
    if (selectedEntries.length === 0) return;
    const keys: WordbookKeyRef[] = selectedEntries.map((e) => ({
      word: e.word,
      srcLang: e.srcLang,
      dstLang: e.dstLang,
    }));
    void onRunAction(activeTab === 'wordbook' ? '删除生词' : '删除查词历史', async () => {
      if (activeTab === 'wordbook') {
        const table = data?.activeTable;
        if (!table) return;
        const res = await desktopApi().deleteWordbookEntries(table, keys);
        onNotice(`已从生词本删除 ${res.affectedCount} 条记录`);
      } else {
        const res = await desktopApi().deleteHistoryEntries(keys);
        onNotice(`已从查词历史删除 ${res.affectedCount} 条记录`);
      }
      setSelectedKeys(new Set());
      setConfirmDelete(false);
      await loadData(data?.activeTable ?? undefined);
    });
  };

  const currentTotalCount =
    activeTab === 'wordbook' ? (data?.words.length ?? 0) : (data?.history.length ?? 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* 顶部标题与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-foreground">词本与历史</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            管理词典笔生词本与查词历史（/userdisk/database），支持一键导出 CSV / Markdown / Anki 卡片
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {activeTab === 'wordbook' && data?.activeTable && (
            <>
              <Button
                size="sm"
                variant={showAddForm ? 'secondary' : 'outline'}
                disabled={!deviceReady || Boolean(busyLabel)}
                onClick={() => setShowAddForm((v) => !v)}
              >
                <Plus className="size-3.5" />
                添加生词
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!deviceReady || Boolean(busyLabel)}
                onClick={handlePickImportFile}
              >
                <Upload className="size-3.5" />
                导入词表
              </Button>
            </>
          )}

          <div className="flex items-center overflow-hidden rounded-md border border-border bg-card">
            <button
              type="button"
              disabled={!deviceReady || filteredEntries.length === 0 || Boolean(busyLabel)}
              onClick={() => handleExport('csv')}
              className="inline-flex h-7 cursor-pointer items-center gap-1 px-2.5 text-xs text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
              title="导出为 Excel 兼容的 UTF-8 CSV"
            >
              <Download className="size-3" />
              CSV
            </button>
            <span className="h-3.5 w-px bg-border" />
            <button
              type="button"
              disabled={!deviceReady || filteredEntries.length === 0 || Boolean(busyLabel)}
              onClick={() => handleExport('markdown')}
              className="inline-flex h-7 cursor-pointer items-center px-2.5 text-xs text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
              title="导出为 Markdown 表格"
            >
              MD
            </button>
            <span className="h-3.5 w-px bg-border" />
            <button
              type="button"
              disabled={!deviceReady || filteredEntries.length === 0 || Boolean(busyLabel)}
              onClick={() => handleExport('anki')}
              className="inline-flex h-7 cursor-pointer items-center px-2.5 text-xs text-sky-600 transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45 dark:text-sky-300"
              title="导出为 Anki 制表符卡片（可直接导入 Anki）"
            >
              Anki
            </button>
          </div>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!deviceReady || loading || Boolean(busyLabel)}
                aria-label="刷新词本与历史"
                onClick={() => void loadData(data?.activeTable ?? undefined)}
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>刷新</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* 数据集 Tab + 账号表切换 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as WordbookDatasetTab)}
        >
          <TabsList>
            <TabsTrigger value="wordbook">
              <BookOpen className="size-3.5" />
              <span>生词本</span>
              {data && (
                <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                  {data.words.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="history">
              <History className="size-3.5" />
              <span>查词历史</span>
              {data && (
                <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                  {data.history.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* 多账号生词本表选择器 */}
        {activeTab === 'wordbook' && (data?.tables.length ?? 0) > 1 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">词本表：</span>
            <Select
              value={data?.activeTable ?? ''}
              onValueChange={(v) => setPreferredTable(v)}
            >
              <SelectTrigger className="h-7 w-[210px] text-xs">
                <SelectValue placeholder="选择词本表" />
              </SelectTrigger>
              <SelectContent>
                {data?.tables.map((t) => (
                  <SelectItem key={t.tableName} value={t.tableName}>
                    {t.label}（{t.activeCount} 词）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* 手动添加生词内联表单 */}
      {showAddForm && activeTab === 'wordbook' && (
        <Card>
          <CardContent className="flex flex-wrap items-end gap-2.5 p-3.5">
            <div className="flex min-w-[160px] flex-1 flex-col gap-1.5">
              <Label htmlFor="wb-word">单词 / 短语 *</Label>
              <Input
                id="wb-word"
                value={newWord}
                onChange={(ev) => setNewWord(ev.target.value)}
                placeholder="例如 resilient"
              />
            </div>
            <div className="flex w-24 flex-col gap-1.5">
              <Label htmlFor="wb-pos">词性</Label>
              <Input
                id="wb-pos"
                value={newPos}
                onChange={(ev) => setNewPos(ev.target.value)}
                placeholder="adj."
              />
            </div>
            <div className="flex min-w-[200px] flex-[2] flex-col gap-1.5">
              <Label htmlFor="wb-tran">中文 / 目标释义</Label>
              <Input
                id="wb-tran"
                value={newTranslation}
                onChange={(ev) => setNewTranslation(ev.target.value)}
                placeholder="有弹性的；能迅速恢复的"
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' && newWord.trim()) handleAddSingleWord();
                }}
              />
            </div>
            <div className="flex w-28 flex-col gap-1.5">
              <Label>方向</Label>
              <Select
                value={newDirection}
                onValueChange={(v) => setNewDirection(v as 'en-zh' | 'zh-en')}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="en-zh">英 → 中</SelectItem>
                  <SelectItem value="zh-en">中 → 英</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                disabled={!newWord.trim() || Boolean(busyLabel)}
                onClick={handleAddSingleWord}
              >
                保存
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowAddForm(false)}>
                取消
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* 批量导入预览确认条 */}
      {pendingImport && (
        <div className="flex flex-col gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sky-900 dark:text-sky-100">
              已解析 <strong>{pendingImport.fileName}</strong>：共{' '}
              <strong>{pendingImport.items.length}</strong> 条词条（重复词条已自动去重，导入后已有词条将更新释义）
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                disabled={Boolean(busyLabel)}
                onClick={handleConfirmImport}
              >
                确认写入生词本
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPendingImport(null)}>
                取消
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px] text-sky-800 dark:text-sky-200/80">
            {pendingImport.items.slice(0, 8).map((item) => (
              <span
                key={item.word}
                className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5"
              >
                {item.word}
                {item.translation ? ` · ${item.translation.slice(0, 14)}` : ''}
              </span>
            ))}
            {pendingImport.items.length > 8 && (
              <span className="px-1 py-0.5 text-sky-700 dark:text-sky-300/70">
                …等 {pendingImport.items.length} 条
              </span>
            )}
          </div>
        </div>
      )}

      {/* 搜索、语种筛选与排序栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
            placeholder="搜索单词、词性或中文释义…"
            className="pr-7 pl-8"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Tabs
            value={langFilter}
            onValueChange={(v) => setLangFilter(v as LangFilter)}
          >
            <TabsList>
              <TabsTrigger value="all">全部语种</TabsTrigger>
              <TabsTrigger value="en-zh">英 → 中</TabsTrigger>
              <TabsTrigger value="zh-en">中 → 英</TabsTrigger>
              <TabsTrigger value="other">其他</TabsTrigger>
            </TabsList>
          </Tabs>

          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-xs text-foreground/80"
            onClick={() => setSortMode((m) => (m === 'recent' ? 'alpha' : 'recent'))}
          >
            <ArrowUpDown className="size-3" />
            {sortMode === 'recent' ? '按时间' : '按字母'}
          </Button>
        </div>
      </div>

      {/* 多选操作栏 */}
      {selectedEntries.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs">
          <div className="text-foreground/85">
            已选中 <strong className="text-foreground">{selectedEntries.length}</strong> 条
            <span className="ml-1.5 text-muted-foreground">
              （导出按钮将优先仅导出已选词条）
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => setSelectedKeys(new Set())}
            >
              取消选择
            </Button>

            {activeTab === 'history' && data?.activeTable && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs text-sky-600 hover:text-sky-700 dark:text-sky-300 dark:hover:text-sky-200"
                disabled={Boolean(busyLabel)}
                onClick={() =>
                  handleAddHistoryToWordbook(selectedEntries as HistoryWordEntry[])
                }
              >
                <BookMarked className="size-3.5" />
                批量加入生词本
              </Button>
            )}

            {confirmDelete ? (
              <div className="flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-0.5 dark:bg-red-950/50">
                <span className="text-[11px] text-red-700 dark:text-red-200">
                  确认删除 {selectedEntries.length} 条？
                </span>
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-6 px-2 text-[11px]"
                  disabled={Boolean(busyLabel)}
                  onClick={handleDeleteSelected}
                >
                  确认删除
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[11px]"
                  onClick={() => setConfirmDelete(false)}
                >
                  取消
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="h-7 border-red-500/40 px-2.5 text-xs text-red-600 hover:bg-red-500/10 hover:text-red-700 dark:border-red-900/60 dark:text-red-300 dark:hover:bg-red-950/50 dark:hover:text-red-200"
                disabled={Boolean(busyLabel)}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 className="size-3.5" />
                删除
              </Button>
            )}
          </div>
        </div>
      )}

      {/* 词表主体 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
        {!deviceReady ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <BookOpen className="size-8 text-muted-foreground/60" />
            <div className="text-sm font-medium text-foreground/85">未连接到词典笔</div>
            <p className="max-w-sm text-xs text-muted-foreground">
              连接词典笔后即可读取与管理 `/userdisk/database/wordbook.db` 和 `history.db`。
            </p>
          </div>
        ) : loadError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
            <div className="text-sm font-medium text-red-700 dark:text-red-200">读取词库失败</div>
            <p className="max-w-md text-xs text-red-600/85 dark:text-red-300/80">{loadError}</p>
            <Button size="sm" variant="outline" onClick={() => void loadData(preferredTable)}>
              重试
            </Button>
          </div>
        ) : loading && !data ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-muted-foreground">
            <Loader2 className="size-5 animate-spin" />
            <span className="text-xs">正在读取词典笔生词本与查词历史…</span>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <BookOpen className="size-8 text-muted-foreground/60" />
            <div className="text-sm font-medium text-foreground/85">
              {currentTotalCount === 0 ? '暂无记录' : '没有匹配的词条'}
            </div>
            <p className="text-xs text-muted-foreground">
              {currentTotalCount === 0
                ? '词典笔当前词本暂无数据。'
                : '试试更换搜索关键词或切换语种筛选。'}
            </p>
          </div>
        ) : (
          <>
            {/* 表头 */}
            <div className="grid grid-cols-[32px_minmax(130px,1.2fr)_minmax(220px,2.5fr)_76px_124px_88px] items-center gap-2 border-b border-border bg-muted/60 px-3 py-2 text-[11px] font-medium text-muted-foreground">
              <Checkbox
                aria-label="全选本页"
                checked={
                  pageEntries.length > 0 &&
                  pageEntries.every((e) => selectedKeys.has(makeEntryKey(e)))
                }
                onCheckedChange={(checked) => {
                  setSelectedKeys((prev) => {
                    const next = new Set(prev);
                    for (const e of pageEntries) {
                      const k = makeEntryKey(e);
                      if (checked) next.add(k);
                      else next.delete(k);
                    }
                    return next;
                  });
                }}
              />
              <span>词条</span>
              <span>释义</span>
              <span>语种</span>
              <span>记录时间</span>
              <span className="text-right">操作</span>
            </div>

            {/* 滚动列表 */}
            <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border/60">
              {pageEntries.map((item) => {
                const key = makeEntryKey(item);
                const isSelected = selectedKeys.has(key);
                const hasExamples = 'examples' in item && item.examples.length > 0;
                const isExpanded = expandedKey === key;
                const alreadyInWordbook =
                  activeTab === 'history' && wordbookKeySet.has(key);

                return (
                  <div
                    key={key}
                    className={cn(
                      'transition-colors',
                      isSelected ? 'bg-sky-500/10' : 'hover:bg-muted/50',
                    )}
                  >
                    <div className="grid grid-cols-[32px_minmax(130px,1.2fr)_minmax(220px,2.5fr)_76px_124px_88px] items-center gap-2 px-3 py-2 text-xs">
                      <Checkbox
                        aria-label="选择词条"
                        checked={isSelected}
                        onCheckedChange={() => toggleSelect(key)}
                      />

                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="truncate font-medium text-foreground"
                          title={item.word}
                        >
                          {item.word}
                        </span>
                      </div>

                      <div className="flex min-w-0 items-center gap-1.5">
                        {item.pos && (
                          <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground">
                            {item.pos}
                          </span>
                        )}
                        <span
                          className="truncate text-foreground/85"
                          title={item.translation || item.rawTranslate}
                        >
                          {item.translation || item.rawTranslate || '—'}
                        </span>
                      </div>

                      <div>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10.5px] text-muted-foreground ring-1 ring-border">
                          {formatLangBadge(item.srcLang, item.dstLang)}
                        </span>
                      </div>

                      <span className="font-mono text-[11px] text-muted-foreground">
                        {formatDateTime(item.timestampMs)}
                      </span>

                      <div className="flex items-center justify-end gap-1">
                        {hasExamples && (
                          <button
                            type="button"
                            onClick={() => setExpandedKey(isExpanded ? null : key)}
                            className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                            title="展开双语例句"
                          >
                            例句
                            {isExpanded ? (
                              <ChevronUp className="size-3" />
                            ) : (
                              <ChevronDown className="size-3" />
                            )}
                          </button>
                        )}

                        {activeTab === 'history' && data?.activeTable && (
                          alreadyInWordbook ? (
                            <span className="text-[10.5px] text-emerald-600 dark:text-emerald-400/90">已收藏</span>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(busyLabel)}
                              onClick={() =>
                                handleAddHistoryToWordbook([item as HistoryWordEntry])
                              }
                              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] text-sky-600 hover:bg-sky-500/10 hover:text-sky-700 disabled:opacity-40 dark:text-sky-300 dark:hover:bg-sky-950/60 dark:hover:text-sky-200"
                              title="加入生词本"
                            >
                              <BookMarked className="size-3" />
                              收藏
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {/* 例句展开区 */}
                    {isExpanded && 'examples' in item && item.examples.length > 0 && (
                      <div className="mx-3 mb-2.5 ml-11 flex flex-col gap-1.5 rounded-lg border border-border/80 bg-muted/50 px-3 py-2 text-xs">
                        {item.examples.map((ex, idx) => (
                          <div key={idx} className="flex flex-col gap-0.5">
                            {ex.eng && (
                              <div className="text-foreground">
                                {renderHighlightedSentence(ex.eng)}
                              </div>
                            )}
                            {ex.translation && (
                              <div className="text-[11.5px] text-muted-foreground">
                                {ex.translation}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* 底部分页条 */}
            <div className="flex items-center justify-between border-t border-border bg-muted/50 px-3 py-2 text-[11.5px] text-muted-foreground">
              <span>
                显示 {(safePage - 1) * PAGE_SIZE + 1} –{' '}
                {Math.min(safePage * PAGE_SIZE, filteredEntries.length)} / 共{' '}
                {filteredEntries.length} 条
                {filteredEntries.length !== currentTotalCount &&
                  `（总计 ${currentTotalCount} 条）`}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="size-3.5" />
                  上一页
                </Button>
                <span className="font-mono text-foreground">
                  {safePage} / {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  下一页
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
