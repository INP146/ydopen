export type LogSeverity = 'error' | 'warn' | 'info' | 'debug' | 'success' | 'plain';

export type LogSpanKind =
  | 'timestamp'
  | 'level-error'
  | 'level-warn'
  | 'level-info'
  | 'level-debug'
  | 'thread'
  | 'tag-supervisor'
  | 'tag-worker'
  | 'tag-sshd'
  | 'tag-usb'
  | 'tag-js'
  | 'tag-generic'
  | 'kv-key'
  | 'kv-eq'
  | 'kv-val-positive'
  | 'kv-val-muted'
  | 'kv-val'
  | 'url-or-path'
  | 'number-or-addr'
  | 'text-error'
  | 'text-success'
  | 'text-muted'
  | 'text';

export interface LogSpan {
  kind: LogSpanKind;
  text: string;
}

export interface ParsedLogLine {
  lineNumber: number;
  raw: string;
  severity: LogSeverity;
  hasExplicitLevel: boolean;
  spans: LogSpan[];
}

export interface HighlightChunk {
  text: string;
  matched: boolean;
}

const LEADING_TS_RE = /^((?:\d{4}-)?\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)(\s+)/;
const LEADING_LEVEL_RE = /^(ERROR|FATAL|WARN|WARNING|INFO|DEBUG|TRACE)\b(\s*)/i;
const LEADING_THREAD_RE = /^(\d+:\d+)(\s+)/;
const LEADING_TAG_RE = /^(\[[^\]\r\n]{1,40}\])(\s*)/;

const INLINE_TOKEN_RE =
  /(\b(?:https?|wss?):\/\/[^\s"'<>]+)|(\b[A-Za-z_][A-Za-z0-9_.-]{0,31})(=)([^\s,;，；()（）]+)|(\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)|(\bv\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?\b|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b)|(\[[^\]\r\n]{1,36}\])/g;

const ERROR_HINT_RE =
  /\b(error|fatal|failed|failure|cannot bind|address already in use|address in use|permission denied|operation not permitted|nonexistent|panic|timed out)\b|失败|异常|拒绝|无法绑定|监听中断/i;
const SUCCESS_HINT_RE =
  /^(Accepted\s+(?:publickey|password)\b|Server listening on\b)|已恢复正常|HTTP 服务就绪/;
const WARN_HINT_RE = /^(Received signal \d+)|秒后重启|回退到/;
const MUTED_SSH_HINT_RE = /^(Received disconnect from\b|Disconnected from\b)/;

const POSITIVE_VAL_RE = /^(true|ok|yes|启用.*|运行中.*|已放行.*|就绪.*)$/i;
const MUTED_VAL_RE = /^(false|none|null|no|关闭|已停用|未就绪)$/i;

function classifyBracketTag(tagText: string): LogSpanKind {
  const inner = tagText.slice(1, -1).trim().toLowerCase();
  if (inner === 'supervisor' || inner === 's98ydopen-agent') return 'tag-supervisor';
  if (inner === 'worker' || inner === 'cli') return 'tag-worker';
  if (inner === 'sshd' || inner === 'ssh') return 'tag-sshd';
  if (inner === 'usb' || inner === 'adbd') return 'tag-usb';
  if (
    inner.includes('js') ||
    inner.includes('console') ||
    inner.includes('falcon') ||
    inner.includes('miniapp')
  ) {
    return 'tag-js';
  }
  return 'tag-generic';
}

function classifyKvValue(val: string): LogSpanKind {
  if (/^(?:https?|wss?):\/\//.test(val) || val.startsWith('/')) {
    return 'url-or-path';
  }
  if (POSITIVE_VAL_RE.test(val)) {
    return 'kv-val-positive';
  }
  if (MUTED_VAL_RE.test(val)) {
    return 'kv-val-muted';
  }
  return 'kv-val';
}

function pushSpan(spans: LogSpan[], kind: LogSpanKind, text: string): void {
  if (!text) return;
  const prev = spans[spans.length - 1];
  if (prev && prev.kind === kind) {
    prev.text += text;
  } else {
    spans.push({ kind, text });
  }
}

export function parseLogLine(raw: string, lineNumber: number): ParsedLogLine {
  if (!raw) {
    return {
      lineNumber,
      raw,
      severity: 'plain',
      hasExplicitLevel: false,
      spans: [],
    };
  }

  const spans: LogSpan[] = [];
  let rest = raw;
  let severity: LogSeverity = 'plain';
  let hasExplicitLevel = false;

  const tsMatch = rest.match(LEADING_TS_RE);
  if (tsMatch) {
    pushSpan(spans, 'timestamp', tsMatch[1]!);
    pushSpan(spans, 'text', tsMatch[2]!);
    rest = rest.slice(tsMatch[0].length);

    const lvlMatch = rest.match(LEADING_LEVEL_RE);
    if (lvlMatch) {
      hasExplicitLevel = true;
      const upper = lvlMatch[1]!.toUpperCase();
      let lvlKind: LogSpanKind = 'level-info';
      if (upper === 'ERROR' || upper === 'FATAL') {
        lvlKind = 'level-error';
        severity = 'error';
      } else if (upper === 'WARN' || upper === 'WARNING') {
        lvlKind = 'level-warn';
        severity = 'warn';
      } else if (upper === 'DEBUG' || upper === 'TRACE') {
        lvlKind = 'level-debug';
        severity = 'debug';
      } else {
        lvlKind = 'level-info';
        severity = 'info';
      }
      pushSpan(spans, lvlKind, lvlMatch[1]!);
      pushSpan(spans, 'text', lvlMatch[2]!);
      rest = rest.slice(lvlMatch[0].length);
    }

    const threadMatch = rest.match(LEADING_THREAD_RE);
    if (threadMatch) {
      pushSpan(spans, 'thread', threadMatch[1]!);
      pushSpan(spans, 'text', threadMatch[2]!);
      rest = rest.slice(threadMatch[0].length);
    }
  }

  // Consume one or more leading `[module]` tags (works for both timestamped & legacy lines).
  while (rest.startsWith('[')) {
    const tagMatch = rest.match(LEADING_TAG_RE);
    if (!tagMatch) break;
    pushSpan(spans, classifyBracketTag(tagMatch[1]!), tagMatch[1]!);
    pushSpan(spans, 'text', tagMatch[2]!);
    rest = rest.slice(tagMatch[0].length);
  }

  let defaultTextKind: LogSpanKind = 'text';
  if (!hasExplicitLevel) {
    if (ERROR_HINT_RE.test(raw)) {
      severity = 'error';
      defaultTextKind = 'text-error';
    } else if (SUCCESS_HINT_RE.test(raw)) {
      severity = 'success';
      defaultTextKind = 'text-success';
    } else if (WARN_HINT_RE.test(raw)) {
      severity = 'warn';
    } else if (MUTED_SSH_HINT_RE.test(raw)) {
      defaultTextKind = 'text-muted';
    }
  } else if (severity === 'error') {
    defaultTextKind = 'text-error';
  }

  let cursor = 0;
  INLINE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_TOKEN_RE.exec(rest)) !== null) {
    if (match.index > cursor) {
      pushSpan(spans, defaultTextKind, rest.slice(cursor, match.index));
    }

    const [full, url, kvKey, kvEq, kvRawVal, unixPath, numOrAddr, inlineTag] = match;
    if (url) {
      const trimmedUrl = url.replace(/[.,;)\]）]+$/, '');
      const trailing = url.slice(trimmedUrl.length);
      pushSpan(spans, 'url-or-path', trimmedUrl);
      pushSpan(spans, defaultTextKind, trailing);
    } else if (kvKey && kvEq && kvRawVal) {
      const cleanVal = kvRawVal.replace(/[.:]+$/, '');
      const trailing = kvRawVal.slice(cleanVal.length);
      pushSpan(spans, 'kv-key', kvKey);
      pushSpan(spans, 'kv-eq', kvEq);
      if (cleanVal) {
        pushSpan(spans, classifyKvValue(cleanVal), cleanVal);
      }
      pushSpan(spans, defaultTextKind, trailing);
    } else if (unixPath) {
      pushSpan(spans, 'url-or-path', unixPath);
    } else if (numOrAddr) {
      pushSpan(spans, 'number-or-addr', numOrAddr);
    } else if (inlineTag) {
      pushSpan(spans, classifyBracketTag(inlineTag), inlineTag);
    } else {
      pushSpan(spans, defaultTextKind, full);
    }

    cursor = match.index + full.length;
  }

  if (cursor < rest.length) {
    pushSpan(spans, defaultTextKind, rest.slice(cursor));
  }

  return {
    lineNumber,
    raw,
    severity,
    hasExplicitLevel,
    spans,
  };
}

export function parseLogContent(content: string): ParsedLogLine[] {
  if (!content) return [];
  const rawLines = content.replace(/\r\n/g, '\n').split('\n');
  // Drop trailing empty string introduced by the terminating newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }
  return rawLines.map((line, idx) => parseLogLine(line, idx + 1));
}

export function splitTextByKeyword(text: string, keyword: string): HighlightChunk[] {
  const needle = keyword.trim();
  if (!needle || !text) {
    return [{ text, matched: false }];
  }
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const chunks: HighlightChunk[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const hit = lowerText.indexOf(lowerNeedle, cursor);
    if (hit === -1) {
      chunks.push({ text: text.slice(cursor), matched: false });
      break;
    }
    if (hit > cursor) {
      chunks.push({ text: text.slice(cursor, hit), matched: false });
    }
    chunks.push({
      text: text.slice(hit, hit + needle.length),
      matched: true,
    });
    cursor = hit + needle.length;
  }

  return chunks;
}
