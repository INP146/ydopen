import { useEffect, useMemo, useRef } from 'react';
import type { DeviceLogReadResult, DeviceLogSource } from '../../shared/ipc.js';
import {
  parseLogContent,
  splitTextByKeyword,
  type LogSpanKind,
  type ParsedLogLine,
} from '../../shared/logParser.js';
import { formatBytes } from '../api.js';
import { maskLogText } from '../lib/privacy.js';
import { usePrivacy } from '../lib/privacyContext.js';
import { cn } from '../lib/utils.js';

export interface LogViewerProps {
  source: DeviceLogSource;
  logData: DeviceLogReadResult | null;
  filterKeyword: string;
}

const SPAN_CLASS_MAP: Record<LogSpanKind, string> = {
  timestamp: 'text-muted-foreground',
  'level-error':
    'rounded bg-rose-500/15 px-1 py-px font-semibold text-rose-700 ring-1 ring-inset ring-rose-500/30 dark:text-rose-400',
  'level-warn':
    'rounded bg-amber-500/15 px-1 py-px font-semibold text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300',
  'level-info':
    'rounded bg-sky-500/15 px-1 py-px font-semibold text-sky-700 ring-1 ring-inset ring-sky-500/25 dark:text-sky-300',
  'level-debug':
    'rounded bg-violet-500/15 px-1 py-px font-semibold text-violet-700 ring-1 ring-inset ring-violet-500/25 dark:text-violet-300',
  thread: 'text-muted-foreground/75',
  'tag-supervisor': 'font-medium text-indigo-700 dark:text-indigo-300',
  'tag-worker': 'font-medium text-cyan-700 dark:text-cyan-300',
  'tag-sshd': 'font-medium text-emerald-700 dark:text-emerald-300',
  'tag-usb': 'font-medium text-sky-700 dark:text-sky-300',
  'tag-js': 'font-medium text-amber-700 dark:text-amber-300',
  'tag-generic': 'text-teal-700 dark:text-teal-300/90',
  'kv-key': 'text-muted-foreground',
  'kv-eq': 'text-muted-foreground/60',
  'kv-val-positive': 'font-medium text-emerald-700 dark:text-emerald-300',
  'kv-val-muted': 'text-muted-foreground',
  'kv-val': 'text-amber-700 dark:text-amber-200/90',
  'url-or-path': 'text-cyan-700 dark:text-cyan-300/90',
  'number-or-addr': 'text-violet-700 dark:text-violet-300',
  'text-error': 'text-rose-700 dark:text-rose-300',
  'text-success': 'text-emerald-700 dark:text-emerald-300/95',
  'text-muted': 'text-muted-foreground',
  text: 'text-foreground',
};

function rowContainerClass(line: ParsedLogLine, source: DeviceLogSource): string {
  if (line.severity === 'error') {
    return 'border-l-2 border-rose-500/70 bg-rose-500/[0.06] hover:bg-rose-500/[0.1]';
  }
  // Falcon stock host prints nearly all routine logs at WARN level; keep row background calm there.
  if (line.severity === 'warn' && source !== 'miniapp') {
    return 'border-l-2 border-amber-500/60 bg-amber-500/[0.05] hover:bg-amber-500/[0.09] dark:border-amber-400/60 dark:bg-amber-500/[0.04] dark:hover:bg-amber-500/[0.08]';
  }
  if (line.severity === 'success') {
    return 'border-l-2 border-emerald-500/50 bg-emerald-500/[0.04] hover:bg-muted/70 dark:bg-emerald-500/[0.03] dark:hover:bg-zinc-800/35';
  }
  return 'border-l-2 border-transparent hover:bg-muted/70 dark:hover:bg-zinc-800/35';
}

function HighlightedText({ text, keyword }: { text: string; keyword: string }) {
  if (!keyword) return text;
  const chunks = splitTextByKeyword(text, keyword);
  if (chunks.length === 1 && !chunks[0]?.matched) {
    return text;
  }
  return (
    <>
      {chunks.map((chunk, idx) =>
        chunk.matched ? (
          <mark
            key={idx}
            className="rounded-[2px] bg-amber-400/35 px-0.5 text-amber-950 ring-1 ring-amber-500/50 dark:bg-amber-400/30 dark:text-amber-100 dark:ring-amber-400/50"
          >
            {chunk.text}
          </mark>
        ) : (
          <span key={idx}>{chunk.text}</span>
        ),
      )}
    </>
  );
}

export function LogViewer({ source, logData, filterKeyword }: LogViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trimmedKeyword = filterKeyword.trim();
  const { privacyMode, knownSerials } = usePrivacy();

  const displayContent = useMemo(
    () => maskLogText(logData?.content ?? '', privacyMode, knownSerials),
    [logData?.content, privacyMode, knownSerials],
  );

  const allLines = useMemo(
    () => parseLogContent(displayContent),
    [displayContent],
  );

  const visibleLines = useMemo(() => {
    if (!trimmedKeyword) return allLines;
    const lower = trimmedKeyword.toLowerCase();
    return allLines.filter((line) => line.raw.toLowerCase().includes(lower));
  }, [allLines, trimmedKeyword]);

  const errorCount = useMemo(
    () => visibleLines.filter((l) => l.severity === 'error').length,
    [visibleLines],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logData?.source, logData?.selectedFile, logData?.totalBytes]);

  const gutterDigits = Math.max(2, String(allLines.length || 1).length);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card dark:bg-[#07070a]">
      {logData && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-3.5 py-1.5 font-mono text-[11px] text-muted-foreground">
          <span className="truncate text-foreground/80">{logData.path ?? '—'}</span>
          <div className="flex shrink-0 items-center gap-2.5">
            {errorCount > 0 && (
              <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-700 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300">
                {errorCount} 处异常
              </span>
            )}
            <span>
              {trimmedKeyword
                ? `匹配 ${visibleLines.length} / ${allLines.length} 行`
                : `${allLines.length} 行`}
            </span>
            <span>·</span>
            <span>
              {formatBytes(logData.totalBytes)}
              {logData.truncated ? '（末尾 64 KiB）' : ''}
            </span>
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto py-2 font-mono text-xs leading-[1.65]"
      >
        {!logData ? (
          <div className="px-3.5 py-4 text-muted-foreground">正在读取日志…</div>
        ) : !logData.exists || allLines.length === 0 ? (
          <div className="px-3.5 py-4 text-muted-foreground">
            （该日志文件在设备上尚不存在或为空）
          </div>
        ) : visibleLines.length === 0 ? (
          <div className="px-3.5 py-4 text-muted-foreground">
            （无匹配关键字「{trimmedKeyword}」的日志行）
          </div>
        ) : (
          visibleLines.map((line) => (
            <div
              key={line.lineNumber}
              className={cn(
                'flex items-baseline gap-2.5 px-3 py-[1.5px] transition-colors',
                rowContainerClass(line, source),
              )}
            >
              <span
                style={{ minWidth: `${gutterDigits}ch` }}
                className="shrink-0 text-right text-[10.5px] text-muted-foreground/65 select-none"
              >
                {line.lineNumber}
              </span>
              <div className="min-w-0 flex-1 break-all whitespace-pre-wrap">
                {line.spans.length === 0 ? (
                  <span>&nbsp;</span>
                ) : (
                  line.spans.map((span, idx) => (
                    <span key={idx} className={SPAN_CLASS_MAP[span.kind]}>
                      <HighlightedText
                        text={span.text}
                        keyword={trimmedKeyword}
                      />
                    </span>
                  ))
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
