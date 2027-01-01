import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  Flame,
  GraduationCap,
  Loader2,
  RefreshCw,
  Search,
  Target,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AppSnapshot,
  ReciterSnapshot,
  ReciterWordState,
  WordbookExportFormat,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import { Card, CardContent } from '../components/ui/card.js';
import { Input } from '../components/ui/input.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { cn } from '../lib/utils.js';

export interface ReciterModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onNotice: (msg: string) => void;
}

type StateFilter = 'all' | ReciterWordState;
const PAGE_SIZE = 60;

const STATE_META: Record<
  ReciterWordState,
  { label: string; badgeClass: string }
> = {
  0: { label: '未学习', badgeClass: 'bg-secondary text-muted-foreground' },
  1: { label: '待复习', badgeClass: 'bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/30 dark:bg-amber-950/70 dark:text-amber-300 dark:ring-amber-800/60' },
  2: { label: '已掌握', badgeClass: 'bg-emerald-500/12 text-emerald-700 ring-1 ring-emerald-500/30 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-800/60' },
  3: { label: '已斩熟词', badgeClass: 'bg-sky-500/12 text-sky-700 ring-1 ring-sky-500/30 dark:bg-sky-950/70 dark:text-sky-300 dark:ring-sky-800/60' },
};

export function ReciterModule({
  snapshot,
  busyLabel,
  onRunAction,
  onNotice,
}: ReciterModuleProps) {
  const [preferredBookKey, setPreferredBookKey] = useState<string | undefined>(undefined);
  const [data, setData] = useState<ReciterSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const deviceReady = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const connectedSerial = snapshot.connection.serial;

  const loadData = useCallback(
    async (bookKeyOverride?: string) => {
      if (!deviceReady) {
        setData(null);
        setLoadError(null);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const next = await desktopApi().loadReciterSnapshot(
          bookKeyOverride ?? preferredBookKey,
        );
        setData(next);
        if (!bookKeyOverride && !preferredBookKey && next.activeBookKey) {
          setPreferredBookKey(next.activeBookKey);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [deviceReady, preferredBookKey],
  );

  useEffect(() => {
    setPage(1);
    void loadData(preferredBookKey);
  }, [connectedSerial, deviceReady, preferredBookKey, loadData]);

  useEffect(() => {
    setPage(1);
  }, [stateFilter, query]);

  const activeBook = useMemo(
    () => data?.books.find((b) => b.bookKey === data.activeBookKey) ?? data?.books[0] ?? null,
    [data],
  );

  const filteredWords = useMemo(() => {
    const words = data?.words ?? [];
    const q = query.trim().toLowerCase();
    return words.filter((w) => {
      if (stateFilter !== 'all' && w.state !== stateFilter) return false;
      if (!q) return true;
      return w.word.toLowerCase().includes(q) || w.translation.toLowerCase().includes(q);
    });
  }, [data, stateFilter, query]);

  const totalPages = Math.max(1, Math.ceil(filteredWords.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageWords = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredWords.slice(start, start + PAGE_SIZE);
  }, [filteredWords, safePage]);

  const maxDailyWords = useMemo(() => {
    let max = 1;
    for (const d of data?.dailyHistory ?? []) {
      if (d.studyWords > max) max = d.studyWords;
    }
    return max;
  }, [data]);

  const handleExport = (format: WordbookExportFormat) => {
    if (filteredWords.length === 0) return;
    const labelSuffix =
      stateFilter === 'all' ? '' : `-${STATE_META[stateFilter].label}`;
    const exportTitle = `${activeBook?.bookName ?? 'reciter'}${labelSuffix}`;
    void onRunAction('导出背单词词表', async () => {
      const res = await desktopApi().exportReciterWords(exportTitle, format, filteredWords);
      if (!res) return;
      const fmtLabel = format === 'csv' ? 'CSV' : format === 'markdown' ? 'Markdown' : 'Anki 卡片';
      onNotice(`已导出 ${res.exportedCount} 个词条为 ${fmtLabel}：${res.filePath}`);
    });
  };

  const learnedTotal = activeBook
    ? activeBook.stateCounts.reviewing +
      activeBook.stateCounts.mastered +
      activeBook.stateCounts.killed
    : 0;
  const totalWords = activeBook ? Math.max(activeBook.wordNumber, 1) : 1;
  const progressPct = Math.min(100, Math.round((learnedTotal / totalWords) * 100));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-foreground">背单词</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            查看原厂「背单词」在学词书进度、每日打卡统计，并按掌握状态筛选导出词表
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center overflow-hidden rounded-md border border-border bg-card">
            <button
              type="button"
              disabled={!deviceReady || filteredWords.length === 0 || Boolean(busyLabel)}
              onClick={() => handleExport('csv')}
              className="inline-flex h-7 cursor-pointer items-center gap-1 px-2.5 text-xs text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Download className="size-3" />
              CSV
            </button>
            <span className="h-3.5 w-px bg-border" />
            <button
              type="button"
              disabled={!deviceReady || filteredWords.length === 0 || Boolean(busyLabel)}
              onClick={() => handleExport('markdown')}
              className="inline-flex h-7 cursor-pointer items-center px-2.5 text-xs text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              MD
            </button>
            <span className="h-3.5 w-px bg-border" />
            <button
              type="button"
              disabled={!deviceReady || filteredWords.length === 0 || Boolean(busyLabel)}
              onClick={() => handleExport('anki')}
              className="inline-flex h-7 cursor-pointer items-center px-2.5 text-xs text-sky-600 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45 dark:text-sky-300"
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
                aria-label="刷新背单词数据"
                onClick={() => void loadData(data?.activeBookKey ?? undefined)}
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>刷新</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {!deviceReady ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 text-center">
          <GraduationCap className="size-8 text-muted-foreground/60" />
          <div className="text-sm font-medium text-foreground/85">未连接到词典笔</div>
          <p className="max-w-sm text-xs text-muted-foreground">
            连接词典笔后即可查看背单词进度、打卡记录并导出复习词表。
          </p>
        </div>
      ) : loadError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-red-500/30 bg-red-500/5 px-4 text-center">
          <div className="text-sm font-medium text-red-700 dark:text-red-200">加载背单词数据失败</div>
          <p className="max-w-md text-xs text-red-600/85 dark:text-red-300/80">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => void loadData(preferredBookKey)}>
            重试
          </Button>
        </div>
      ) : loading && !data ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          <span className="text-xs">正在读取背单词数据库…</span>
        </div>
      ) : !activeBook ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 text-center">
          <GraduationCap className="size-8 text-muted-foreground/60" />
          <div className="text-sm font-medium text-foreground/85">暂无在学词书</div>
          <p className="max-w-sm text-xs text-muted-foreground">
            在词典笔端「背单词」中选择一本词书开始学习后，进度会显示在这里。
          </p>
        </div>
      ) : (
        <>
          {/* 顶部统计与打卡概览 */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* 在学词书进度卡片 */}
            <Card className="md:col-span-2">
              <CardContent className="flex h-full flex-col justify-between gap-2.5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {activeBook.bookName}
                    </span>
                    <Badge variant="secondary" className="text-[10.5px]">
                      {learnedTotal} / {activeBook.wordNumber} 词 ({progressPct}%)
                    </Badge>
                  </div>

                  {(data?.books.length ?? 0) > 1 && (
                    <Select
                      value={activeBook.bookKey}
                      onValueChange={(v) => setPreferredBookKey(v)}
                    >
                      <SelectTrigger className="h-7 w-[200px] text-xs">
                        <SelectValue placeholder="选择词书" />
                      </SelectTrigger>
                      <SelectContent>
                        {data?.books.map((b) => (
                          <SelectItem key={b.bookKey} value={b.bookKey}>
                            {b.bookName} ({b.wordNumber} 词)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>

                {/* 分段进度条 */}
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-secondary">
                  <div
                    className="bg-sky-500 transition-all dark:bg-sky-400"
                    style={{ width: `${(activeBook.stateCounts.killed / totalWords) * 100}%` }}
                    title={`已斩熟词：${activeBook.stateCounts.killed}`}
                  />
                  <div
                    className="bg-emerald-500 transition-all dark:bg-emerald-400"
                    style={{ width: `${(activeBook.stateCounts.mastered / totalWords) * 100}%` }}
                    title={`已掌握：${activeBook.stateCounts.mastered}`}
                  />
                  <div
                    className="bg-amber-500 transition-all dark:bg-amber-400"
                    style={{ width: `${(activeBook.stateCounts.reviewing / totalWords) * 100}%` }}
                    title={`待复习：${activeBook.stateCounts.reviewing}`}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-amber-500 dark:bg-amber-400" />
                    待复习 <strong className="text-foreground">{activeBook.stateCounts.reviewing}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                    已掌握 <strong className="text-foreground">{activeBook.stateCounts.mastered}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-sky-500 dark:bg-sky-400" />
                    已斩熟词 <strong className="text-foreground">{activeBook.stateCounts.killed}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-zinc-400 dark:bg-zinc-600" />
                    未学习 <strong className="text-foreground">{activeBook.stateCounts.unlearned}</strong>
                  </span>
                </div>
              </CardContent>
            </Card>

            {/* 打卡与每日计划卡片 */}
            <Card>
              <CardContent className="flex h-full flex-col justify-between gap-2 p-4">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-muted/60 py-1.5">
                  <div className="flex items-center justify-center gap-1 text-[10.5px] text-muted-foreground">
                    <Target className="size-3 text-sky-600 dark:text-sky-400" />
                    每日计划
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-foreground">
                    {data?.userStats?.dailyPlanCount ?? 0}
                  </div>
                </div>
                <div className="rounded-lg bg-muted/60 py-1.5">
                  <div className="flex items-center justify-center gap-1 text-[10.5px] text-muted-foreground">
                    <Flame className="size-3 text-amber-600 dark:text-amber-400" />
                    连续天数
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-foreground">
                    {data?.userStats?.continuousStudyDays ?? 0}
                  </div>
                </div>
                <div className="rounded-lg bg-muted/60 py-1.5">
                  <div className="flex items-center justify-center gap-1 text-[10.5px] text-muted-foreground">
                    <Calendar className="size-3 text-emerald-600 dark:text-emerald-400" />
                    累计词数
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-foreground">
                    {data?.userStats?.totalStudyWords ?? 0}
                  </div>
                </div>
              </div>

              {(data?.dailyHistory.length ?? 0) > 0 && (
                <div className="flex items-end gap-1.5 pt-1">
                  {data!.dailyHistory.slice(-10).map((d) => (
                    <div
                      key={d.date}
                      className="flex flex-1 flex-col items-center gap-1"
                      title={`${d.date}：学习 ${d.studyWords} 词`}
                    >
                      <div className="flex h-8 w-full items-end rounded-sm bg-muted p-0.5">
                        <div
                          className="w-full rounded-xs bg-sky-500/80"
                          style={{
                            height: `${Math.max(18, Math.round((d.studyWords / maxDailyWords) * 100))}%`,
                          }}
                        />
                      </div>
                      <span className="font-mono text-[9.5px] text-muted-foreground">
                        {d.date.slice(5)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              </CardContent>
            </Card>
          </div>

          {/* 筛选与搜索栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tabs
              value={String(stateFilter)}
              onValueChange={(v) =>
                setStateFilter(v === 'all' ? 'all' : (Number(v) as ReciterWordState))
              }
            >
              <TabsList>
                {(
                  [
                    { id: 'all', label: '全部', count: data?.words.length ?? 0 },
                    { id: 1, label: '待复习', count: activeBook.stateCounts.reviewing },
                    { id: 2, label: '已掌握', count: activeBook.stateCounts.mastered },
                    { id: 3, label: '已斩熟词', count: activeBook.stateCounts.killed },
                    { id: 0, label: '未学习', count: activeBook.stateCounts.unlearned },
                  ] as const
                ).map((item) => (
                  <TabsTrigger key={String(item.id)} value={String(item.id)}>
                    <span>{item.label}</span>
                    <span className="font-mono text-[10.5px] text-muted-foreground">{item.count}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>

            <div className="relative w-60">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(ev) => setQuery(ev.target.value)}
                placeholder="搜索单词或中文释义…"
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
          </div>

          {/* 词条列表 */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
            <div className="grid grid-cols-[minmax(160px,1.2fr)_minmax(240px,2.5fr)_92px] items-center gap-3 border-b border-border bg-muted/60 px-3.5 py-2 text-[11px] font-medium text-muted-foreground">
              <span>单词</span>
              <span>释义</span>
              <span className="text-right">状态</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border/60">
              {pageWords.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  没有符合条件的词条
                </div>
              ) : (
                pageWords.map((w) => {
                  const meta = STATE_META[w.state];
                  return (
                    <div
                      key={`${w.bookKey}-${w.wordKey || w.word}`}
                      className="grid grid-cols-[minmax(160px,1.2fr)_minmax(240px,2.5fr)_92px] items-center gap-3 px-3.5 py-2 text-xs hover:bg-muted/50"
                    >
                      <span className="truncate font-medium text-foreground" title={w.word}>
                        {w.word}
                      </span>
                      <span className="truncate text-foreground/85" title={w.translation}>
                        {w.translation || '—'}
                      </span>
                      <div className="text-right">
                        <span
                          className={cn(
                            'inline-block rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                            meta.badgeClass,
                          )}
                        >
                          {meta.label}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border bg-muted/50 px-3.5 py-2 text-[11.5px] text-muted-foreground">
              <span>
                显示 {filteredWords.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1} –{' '}
                {Math.min(safePage * PAGE_SIZE, filteredWords.length)} / 共 {filteredWords.length}{' '}
                词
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
          </div>
        </>
      )}
    </div>
  );
}
