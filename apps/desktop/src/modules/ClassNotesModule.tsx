import {
  Bookmark,
  Clock,
  Copy,
  Download,
  FileAudio,
  FileText,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppSnapshot,
  ClassNoteExportFormat,
  ClassNoteRecord,
  ClassNotesSnapshot,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import { Input } from '../components/ui/input.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
import { cn } from '../lib/utils.js';

export interface ClassNotesModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onNotice: (msg: string) => void;
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildClassNoteAudioUrl(note: ClassNoteRecord): string | null {
  if (!note.localAudioPath && !note.voiceUrl) return null;
  const params = new URLSearchParams();
  if (note.localAudioPath) params.set('localPath', note.localAudioPath);
  if (note.voiceUrl) params.set('voiceUrl', note.voiceUrl);
  return `ydopen-audio://classnote/audio?${params.toString()}`;
}

export function ClassNotesModule({
  snapshot,
  busyLabel,
  onRunAction,
  onNotice,
}: ClassNotesModuleProps) {
  const [data, setData] = useState<ClassNotesSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState<number | null>(null);
  const [listQuery, setListQuery] = useState('');
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [currentPlayMs, setCurrentPlayMs] = useState<number>(-1);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const deviceReady = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const connectedSerial = snapshot.connection.serial;

  const loadNotes = useCallback(async () => {
    if (!deviceReady) {
      setData(null);
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const next = await desktopApi().loadClassNotesSnapshot();
      setData(next);
      setSelectedNoteId((prev) => {
        if (prev != null && next.notes.some((n) => n.noteId === prev)) {
          return prev;
        }
        return next.notes[0]?.noteId ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [deviceReady]);

  useEffect(() => {
    setConfirmDeleteId(null);
    setTranscriptQuery('');
    void loadNotes();
  }, [connectedSerial, deviceReady, loadNotes]);

  const filteredNotes = useMemo(() => {
    const notes = data?.notes ?? [];
    const q = listQuery.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.subTitle.toLowerCase().includes(q) ||
        n.rawSubtitleText.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [data, listQuery]);

  const activeNote: ClassNoteRecord | null = useMemo(() => {
    if (!data || data.notes.length === 0) return null;
    return (
      data.notes.find((n) => n.noteId === selectedNoteId) ?? filteredNotes[0] ?? data.notes[0] ?? null
    );
  }, [data, selectedNoteId, filteredNotes]);

  const visibleSubtitles = useMemo(() => {
    if (!activeNote) return [];
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return activeNote.subtitles;
    return activeNote.subtitles.filter((s) => s.text.toLowerCase().includes(q));
  }, [activeNote, transcriptQuery]);

  const handleExport = (note: ClassNoteRecord, format: ClassNoteExportFormat) => {
    void onRunAction('导出课堂笔记', async () => {
      const res = await desktopApi().exportClassNote(note, format);
      if (!res) return;
      const label = format === 'markdown' ? 'Markdown' : format === 'txt' ? '纯文本' : 'SRT 字幕';
      onNotice(`已导出「${note.title}」为 ${label}：${res.filePath}`);
    });
  };

  const handleExportAudio = (note: ClassNoteRecord) => {
    if (!note.localAudioPath && !note.voiceUrl) return;
    void onRunAction('导出课堂录音', async () => {
      const saved = await desktopApi().exportClassNoteAudio({
        localAudioPath: note.localAudioPath,
        voiceUrl: note.voiceUrl,
        suggestedTitle: note.title,
      });
      if (!saved) return;
      onNotice(`已导出原始录音文件到 ${saved}`);
    });
  };

  const handleSeekToMs = (ms: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, ms / 1000);
    void audio.play().catch(() => undefined);
  };

  const activeAudioUrl = activeNote ? buildClassNoteAudioUrl(activeNote) : null;

  const handleCopyTranscript = async (note: ClassNoteRecord) => {
    const text =
      note.subtitles.length > 0
        ? note.subtitles.map((s) => `[${formatClock(s.startMs)}] ${s.text}`).join('\n')
        : note.rawSubtitleText;
    if (!text) return;
    await navigator.clipboard.writeText(text);
    onNotice('课堂转写逐字稿已复制到剪贴板');
  };

  const handleDeleteNote = (note: ClassNoteRecord) => {
    void onRunAction('删除课堂笔记', async () => {
      await desktopApi().deleteClassNote(note.noteId);
      setConfirmDeleteId(null);
      onNotice(`已删除课堂笔记「${note.title}」`);
      await loadNotes();
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-foreground">课堂笔记</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            读取原厂「课堂笔记」转写逐字稿、AI 摘要与打点记录，支持导出 Markdown / TXT / SRT 字幕
          </p>
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={!deviceReady || loading || Boolean(busyLabel)}
              aria-label="刷新课堂笔记"
              onClick={() => void loadNotes()}
            >
              <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>刷新</TooltipContent>
        </Tooltip>
      </div>

      {/* 主体 */}
      {!deviceReady ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 text-center">
          <Mic className="size-8 text-muted-foreground/60" />
          <div className="text-sm font-medium text-foreground/85">未连接到词典笔</div>
          <p className="max-w-sm text-xs text-muted-foreground">
            请连接词典笔后查看与导出课堂录音转写及笔记。
          </p>
        </div>
      ) : loadError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-red-500/30 bg-red-500/5 px-4 text-center">
          <div className="text-sm font-medium text-red-700 dark:text-red-200">加载课堂笔记失败</div>
          <p className="max-w-md text-xs text-red-600/85 dark:text-red-300/80">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => void loadNotes()}>
            重试
          </Button>
        </div>
      ) : loading && !data ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          <span className="text-xs">正在读取课堂笔记数据库…</span>
        </div>
      ) : (data?.notes.length ?? 0) === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 text-center">
          <Mic className="size-8 text-muted-foreground/60" />
          <div className="text-sm font-medium text-foreground/85">暂无课堂笔记</div>
          <p className="max-w-sm text-xs text-muted-foreground">
            在词典笔端使用「课堂笔记」录音转写后，记录会显示在这里。
          </p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[270px_minmax(0,1fr)] gap-3 overflow-hidden">
          {/* 左侧笔记列表 */}
          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
            <div className="border-b border-border p-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={listQuery}
                  onChange={(ev) => setListQuery(ev.target.value)}
                  placeholder="搜索笔记标题或内容…"
                  className="pr-7 pl-8"
                />
                {listQuery && (
                  <button
                    type="button"
                    onClick={() => setListQuery('')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              <div className="flex flex-col gap-1">
                {filteredNotes.map((note) => {
                  const isActive = activeNote?.noteId === note.noteId;
                  return (
                    <button
                      key={note.noteId}
                      type="button"
                      onClick={() => {
                        setSelectedNoteId(note.noteId);
                        setConfirmDeleteId(null);
                        setTranscriptQuery('');
                      }}
                      className={cn(
                        'flex w-full cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors',
                        isActive
                          ? 'bg-secondary text-foreground ring-1 ring-border'
                          : 'text-foreground/85 hover:bg-muted/70',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium">{note.title}</span>
                        {note.durationSec > 0 && (
                          <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                            {formatClock(note.durationSec * 1000)}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px] text-muted-foreground">
                        <span>{note.subtitles.length} 句转写</span>
                        {note.oneMinuteOverview && (
                          <Badge variant="secondary" className="h-4 px-1 py-0 text-[9.5px]">
                            摘要
                          </Badge>
                        )}
                        {(note.localAudioPath || note.voiceUrl) && (
                          <Badge variant="secondary" className="h-4 px-1 py-0 text-[9.5px]">
                            {note.localAudioPath ? '本地录音' : '云端原音'}
                          </Badge>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 右侧详情阅读器 */}
          {activeNote && (
            <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
              {/* 笔记详情顶栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate text-sm font-semibold text-foreground">
                      {activeNote.title}
                    </h2>
                    {activeNote.tags.map((tag) => (
                      <Badge key={tag} variant="secondary" className="text-[10px]">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                    {activeNote.durationSec > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3" />
                        时长 {formatClock(activeNote.durationSec * 1000)}
                      </span>
                    )}
                    <span>{activeNote.subtitles.length} 段转写</span>
                    {activeNote.fileSizeBytes && (
                      <span className="font-mono">
                        录音 {formatBytes(activeNote.fileSizeBytes)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={!activeNote.rawSubtitleText && activeNote.subtitles.length === 0}
                    onClick={() => void handleCopyTranscript(activeNote)}
                  >
                    <Copy className="size-3.5" />
                    复制全文
                  </Button>

                  <div className="flex items-center overflow-hidden rounded-md border border-border bg-background">
                    <button
                      type="button"
                      disabled={Boolean(busyLabel)}
                      onClick={() => handleExport(activeNote, 'markdown')}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 px-2 text-xs text-foreground hover:bg-accent disabled:opacity-45"
                    >
                      <Download className="size-3" />
                      MD
                    </button>
                    <span className="h-3.5 w-px bg-border" />
                    <button
                      type="button"
                      disabled={Boolean(busyLabel)}
                      onClick={() => handleExport(activeNote, 'txt')}
                      className="inline-flex h-7 cursor-pointer items-center px-2 text-xs text-foreground hover:bg-accent disabled:opacity-45"
                    >
                      TXT
                    </button>
                    <span className="h-3.5 w-px bg-border" />
                    <button
                      type="button"
                      disabled={Boolean(busyLabel)}
                      onClick={() => handleExport(activeNote, 'srt')}
                      className="inline-flex h-7 cursor-pointer items-center px-2 text-xs text-sky-600 hover:bg-accent disabled:opacity-45 dark:text-sky-300"
                    >
                      SRT
                    </button>
                  </div>

                  {(activeNote.localAudioPath || activeNote.voiceUrl) && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      disabled={Boolean(busyLabel)}
                      onClick={() => handleExportAudio(activeNote)}
                    >
                      <FileAudio className="size-3.5" />
                      导出录音
                    </Button>
                  )}

                  {confirmDeleteId === activeNote.noteId ? (
                    <div className="flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 dark:bg-red-950/60">
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-6 px-2 text-[11px]"
                        disabled={Boolean(busyLabel)}
                        onClick={() => handleDeleteNote(activeNote)}
                      >
                        确认删除
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-1.5 text-[11px]"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        取消
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs text-red-600 hover:bg-red-500/10 hover:text-red-700 dark:text-red-300 dark:hover:bg-red-950/50 dark:hover:text-red-200"
                      disabled={Boolean(busyLabel)}
                      onClick={() => setConfirmDeleteId(activeNote.noteId)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </div>

              {/* 详情内容滚动区 */}
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                <div className="flex flex-col gap-4">
                  {/* 原始录音播放器 */}
                  {activeAudioUrl && (
                    <section className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/45 px-3 py-2.5">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <Volume2 className="size-4 text-sky-600 dark:text-sky-400" />
                        <span>{activeNote.localAudioPath ? '本地原始录音' : '云端原始录音'}</span>
                      </div>
                      <audio
                        key={activeNote.noteId}
                        ref={audioRef}
                        controls
                        preload="metadata"
                        src={activeAudioUrl}
                        onTimeUpdate={(ev) => {
                          setCurrentPlayMs(Math.floor(ev.currentTarget.currentTime * 1000));
                        }}
                        onEnded={() => setCurrentPlayMs(-1)}
                        className="h-8 min-w-[260px] flex-1"
                      />
                      <span className="text-[11px] text-muted-foreground">点击下方逐字稿可跳到对应时刻</span>
                    </section>
                  )}

                  {/* AI 摘要 / 结构化笔记 / 作业 / 打点 */}
                  {activeNote.oneMinuteOverview && (
                    <section className="rounded-lg border border-border bg-muted/40 p-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-sky-700 dark:text-sky-300">
                        <Sparkles className="size-3.5" />
                        一分钟概览
                      </div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                        {activeNote.oneMinuteOverview}
                      </p>
                    </section>
                  )}

                  {activeNote.structuredNote && (
                    <section className="rounded-lg border border-border bg-muted/40 p-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <FileText className="size-3.5" />
                        结构化笔记
                      </div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground/85">
                        {activeNote.structuredNote}
                      </p>
                    </section>
                  )}

                  {activeNote.homework && (
                    <section className="rounded-lg border border-border bg-muted/40 p-3">
                      <div className="mb-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">课后作业</div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground/85">
                        {activeNote.homework}
                      </p>
                    </section>
                  )}

                  {activeNote.marks.length > 0 && (
                    <section className="rounded-lg border border-border bg-muted/40 p-3">
                      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        <Bookmark className="size-3.5" />
                        重点打点 ({activeNote.marks.length})
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {activeNote.marks.map((m) => (
                          <div
                            key={m.markId}
                            className="flex items-baseline gap-2 text-xs text-foreground/85"
                          >
                            <span className="shrink-0 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                              {formatClock(m.timestampMs)}
                            </span>
                            <span>{m.content || m.markType}</span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* 转写逐字稿 */}
                  <section className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold text-foreground/85">
                        课堂转写逐字稿
                        {activeNote.subtitles.length > 0 && (
                          <span className="ml-1.5 font-normal text-muted-foreground">
                            ({visibleSubtitles.length} / {activeNote.subtitles.length})
                          </span>
                        )}
                      </h3>
                      {activeNote.subtitles.length > 5 && (
                        <div className="relative w-52">
                          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            value={transcriptQuery}
                            onChange={(ev) => setTranscriptQuery(ev.target.value)}
                            placeholder="在逐字稿中检索…"
                            className="h-7 pr-6 pl-7 text-[11.5px]"
                          />
                          {transcriptQuery && (
                            <button
                              type="button"
                              onClick={() => setTranscriptQuery('')}
                              className="absolute top-1/2 right-1.5 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                            >
                              <X className="size-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {activeNote.subtitles.length > 0 ? (
                      <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border bg-muted/25">
                        {visibleSubtitles.map((seg) => {
                          const isPlayingSeg =
                            currentPlayMs >= seg.startMs &&
                            currentPlayMs <= Math.max(seg.endMs, seg.startMs + 500);
                          return (
                            <div
                              key={`${seg.id}-${seg.startMs}`}
                              role={activeAudioUrl ? 'button' : undefined}
                              tabIndex={activeAudioUrl ? 0 : undefined}
                              onClick={() => {
                                if (activeAudioUrl) handleSeekToMs(seg.startMs);
                              }}
                              onKeyDown={(ev) => {
                                if (activeAudioUrl && (ev.key === 'Enter' || ev.key === ' ')) {
                                  ev.preventDefault();
                                  handleSeekToMs(seg.startMs);
                                }
                              }}
                              className={cn(
                                'group flex items-baseline gap-3 px-3 py-2 text-xs transition-colors',
                                activeAudioUrl && 'cursor-pointer',
                                isPlayingSeg
                                  ? 'bg-sky-500/12 text-sky-900 dark:bg-sky-950/45 dark:text-sky-100'
                                  : 'hover:bg-muted/60',
                              )}
                            >
                              <span
                                className={cn(
                                  'inline-flex w-14 shrink-0 items-center gap-1 font-mono text-[11px]',
                                  isPlayingSeg
                                    ? 'text-sky-600 dark:text-sky-400'
                                    : 'text-muted-foreground group-hover:text-foreground',
                                )}
                              >
                                {activeAudioUrl && (
                                  <Play className="size-2.5 opacity-0 transition-opacity group-hover:opacity-100" />
                                )}
                                {formatClock(seg.startMs)}
                              </span>
                              <p
                                className={cn(
                                  'min-w-0 flex-1 leading-relaxed',
                                  isPlayingSeg ? 'text-sky-950 dark:text-sky-50' : 'text-foreground',
                                )}
                              >
                                {seg.text}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    ) : activeNote.rawSubtitleText ? (
                      <pre className="whitespace-pre-wrap rounded-lg border border-border bg-muted/25 p-3 font-sans text-xs leading-relaxed text-foreground">
                        {activeNote.rawSubtitleText}
                      </pre>
                    ) : (
                      <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                        该笔记暂无转写逐字稿内容
                      </div>
                    )}
                  </section>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
