import { DatabaseSync } from 'node:sqlite';
import type {
  HistoryWordEntry,
  WordbookAccountTable,
  WordbookEntry,
  WordbookExamplePair,
  WordbookExportFormat,
  WordbookKeyRef,
  WordbookUpsertItem,
} from '../shared/ipc.js';

export const WORDBOOK_DB_REMOTE_PATH = '/userdisk/database/wordbook.db';
export const HISTORY_DB_REMOTE_PATH = '/userdisk/database/history.db';

const WORDBOOK_TABLE_PREFIX = 'table_wordbook_';
const VALID_WORDBOOK_TABLE_RE = /^table_wordbook_[A-Za-z0-9_]+$/;

export function assertValidWordbookTableName(tableName: string): string {
  const trimmed = tableName.trim();
  if (!VALID_WORDBOOK_TABLE_RE.test(trimmed)) {
    throw new Error(`非法的生词本数据表名：${tableName}`);
  }
  return trimmed;
}

export function sqlQuoteString(value: string): string {
  return `'${value.replace(/\0/g, '').replace(/'/g, "''")}'`;
}

export function parseTranslateField(raw: string | null | undefined): {
  pos: string;
  translation: string;
} {
  const text = (raw ?? '').trim();
  if (!text) return { pos: '', translation: '' };
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const pos = typeof parsed.pos === 'string' ? parsed.pos.trim() : '';
      const tran =
        typeof parsed.tran === 'string'
          ? parsed.tran.trim()
          : typeof parsed.translation === 'string'
            ? parsed.translation.trim()
            : '';
      if (pos || tran) {
        return { pos, translation: tran };
      }
    } catch {
      // fall back to raw text
    }
  }
  return { pos: '', translation: text };
}

export function parseExampleField(raw: string | null | undefined): WordbookExamplePair[] {
  const text = (raw ?? '').trim();
  if (!text || !text.startsWith('{')) return [];
  try {
    const parsed = JSON.parse(text) as {
      'sentence-pair'?: Array<{
        'sentence-eng'?: unknown;
        'sentence-translation'?: unknown;
      }>;
    };
    const pairs = parsed['sentence-pair'];
    if (!Array.isArray(pairs)) return [];
    const out: WordbookExamplePair[] = [];
    for (const item of pairs) {
      if (!item || typeof item !== 'object') continue;
      const eng = typeof item['sentence-eng'] === 'string' ? item['sentence-eng'].trim() : '';
      const translation =
        typeof item['sentence-translation'] === 'string'
          ? item['sentence-translation'].trim()
          : '';
      if (eng || translation) {
        out.push({ eng, translation });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function stripHtmlTags(input: string): string {
  return input.replace(/<\/?[^>]+>/g, '');
}

export function formatAccountTableLabel(accountKey: string): string {
  if (accountKey === 'InvalidId') {
    return '本地未登录词本';
  }
  const suffix = accountKey.length > 8 ? `…${accountKey.slice(-6)}` : accountKey;
  return `账号词本 (${suffix})`;
}

export function readWordbookDatabase(
  localDbPath: string,
  preferredTable?: string,
): {
  tables: WordbookAccountTable[];
  activeTable: string | null;
  words: WordbookEntry[];
} {
  const db = new DatabaseSync(localDbPath, { readOnly: true });
  try {
    const rawTables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'table_wordbook_%' ORDER BY name ASC",
      )
      .all() as Array<{ name: string }>;

    const tables: WordbookAccountTable[] = [];
    for (const row of rawTables) {
      if (!VALID_WORDBOOK_TABLE_RE.test(row.name)) continue;
      const accountKey = row.name.slice(WORDBOOK_TABLE_PREFIX.length);
      const countRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM "${row.name}" WHERE item_state = 1`)
        .get() as { cnt: number } | undefined;
      tables.push({
        tableName: row.name,
        accountKey,
        label: formatAccountTableLabel(accountKey),
        activeCount: Number(countRow?.cnt ?? 0),
      });
    }

    // 排序：有数据的账号表优先，其次有数据的本地表，最后空表
    tables.sort((a, b) => {
      const aHas = a.activeCount > 0 ? 1 : 0;
      const bHas = b.activeCount > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      const aLoggedIn = a.accountKey !== 'InvalidId' ? 1 : 0;
      const bLoggedIn = b.accountKey !== 'InvalidId' ? 1 : 0;
      if (aLoggedIn !== bLoggedIn) return bLoggedIn - aLoggedIn;
      return b.activeCount - a.activeCount;
    });

    const activeTable =
      (preferredTable && tables.some((t) => t.tableName === preferredTable)
        ? preferredTable
        : tables[0]?.tableName) ?? null;

    if (!activeTable) {
      return { tables, activeTable: null, words: [] };
    }

    const rows = db
      .prepare(
        `SELECT word, translate, dict_type, src_lang, dst_lang, wordgroup_type, lang_type, sync_state, timestamp, example
         FROM "${activeTable}"
         WHERE item_state = 1
         ORDER BY timestamp DESC, word ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    const words: WordbookEntry[] = rows.map((r) => {
      const rawTranslate = typeof r.translate === 'string' ? r.translate : '';
      const parsed = parseTranslateField(rawTranslate);
      const ts = typeof r.timestamp === 'number' && Number.isFinite(r.timestamp) ? r.timestamp : null;
      return {
        word: typeof r.word === 'string' ? r.word : '',
        pos: parsed.pos,
        translation: parsed.translation,
        rawTranslate,
        srcLang: typeof r.src_lang === 'string' ? r.src_lang : 'en',
        dstLang: typeof r.dst_lang === 'string' ? r.dst_lang : 'zh-CHS',
        dictType: Number(r.dict_type ?? 406),
        wordgroupType: Number(r.wordgroup_type ?? 1),
        langType: Number(r.lang_type ?? 1),
        timestampMs: ts && ts > 0 ? ts : null,
        examples: parseExampleField(typeof r.example === 'string' ? r.example : ''),
        synced: Number(r.sync_state ?? 0) === 1,
      };
    });

    return { tables, activeTable, words };
  } finally {
    db.close();
  }
}

export function readHistoryDatabase(localDbPath: string): HistoryWordEntry[] {
  const db = new DatabaseSync(localDbPath, { readOnly: true });
  try {
    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'table_history'")
      .get();
    if (!exists) return [];

    const rows = db
      .prepare(
        `SELECT word, translate, dict_type, src_lang, dst_lang, wordgroup_type, timestamp
         FROM table_history
         ORDER BY timestamp DESC, word ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => {
      const rawTranslate = typeof r.translate === 'string' ? r.translate : '';
      const parsed = parseTranslateField(rawTranslate);
      const ts = typeof r.timestamp === 'number' && Number.isFinite(r.timestamp) ? r.timestamp : null;
      return {
        word: typeof r.word === 'string' ? r.word : '',
        pos: parsed.pos,
        translation: parsed.translation,
        rawTranslate,
        srcLang: typeof r.src_lang === 'string' ? r.src_lang : 'en',
        dstLang: typeof r.dst_lang === 'string' ? r.dst_lang : 'zh-CHS',
        dictType: Number(r.dict_type ?? 406),
        wordgroupType: Number(r.wordgroup_type ?? 1),
        timestampMs: ts && ts > 0 ? ts : null,
      };
    });
  } finally {
    db.close();
  }
}

export function buildWordbookUpsertSql(
  tableName: string,
  items: WordbookUpsertItem[],
  nowMs = Date.now(),
): string {
  const safeTable = assertValidWordbookTableName(tableName);
  const statements: string[] = ['BEGIN IMMEDIATE;'];
  let idx = 0;

  for (const item of items) {
    const word = item.word.trim();
    if (!word) continue;
    const srcLang = (item.srcLang?.trim() || 'en').slice(0, 16);
    const dstLang = (item.dstLang?.trim() || 'zh-CHS').slice(0, 16);
    const translateJson = JSON.stringify({
      pos: (item.pos ?? '').trim(),
      tran: item.translation.trim(),
    });
    const exampleJson =
      item.examples && item.examples.length > 0
        ? JSON.stringify({
            'sentence-pair': item.examples.map((ex) => ({
              'sentence-eng': ex.eng,
              'sentence-translation': ex.translation,
            })),
          })
        : '';
    const ts = Math.floor(nowMs) + idx;
    idx += 1;

    statements.push(
      `INSERT INTO "${safeTable}" (word, translate, dict_type, src_lang, dst_lang, wordgroup_type, lang_type, item_state, sync_state, timestamp, example)` +
        ` VALUES (${sqlQuoteString(word)}, ${sqlQuoteString(translateJson)}, 406, ${sqlQuoteString(srcLang)}, ${sqlQuoteString(dstLang)}, 1, 1, 1, 0, ${ts}, ${sqlQuoteString(exampleJson)})` +
        ` ON CONFLICT(word, src_lang, dst_lang) DO UPDATE SET translate = excluded.translate, item_state = 1, sync_state = 0, timestamp = excluded.timestamp, example = CASE WHEN excluded.example != '' THEN excluded.example ELSE "${safeTable}".example END;`,
    );
  }

  statements.push('COMMIT;');
  return statements.join('\n');
}

export function buildWordbookDeleteSql(tableName: string, keys: WordbookKeyRef[]): string {
  const safeTable = assertValidWordbookTableName(tableName);
  const statements: string[] = ['BEGIN IMMEDIATE;'];
  for (const key of keys) {
    if (!key.word) continue;
    statements.push(
      `DELETE FROM "${safeTable}" WHERE word = ${sqlQuoteString(key.word)} AND src_lang = ${sqlQuoteString(key.srcLang)} AND dst_lang = ${sqlQuoteString(key.dstLang)};`,
    );
  }
  statements.push('COMMIT;');
  return statements.join('\n');
}

export function buildHistoryDeleteSql(keys: WordbookKeyRef[]): string {
  const statements: string[] = ['BEGIN IMMEDIATE;'];
  for (const key of keys) {
    if (!key.word) continue;
    statements.push(
      `DELETE FROM table_history WHERE word = ${sqlQuoteString(key.word)} AND src_lang = ${sqlQuoteString(key.srcLang)} AND dst_lang = ${sqlQuoteString(key.dstLang)};`,
    );
  }
  statements.push('COMMIT;');
  return statements.join('\n');
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatExportTimestamp(ms: number | null): string {
  if (!ms || ms <= 0) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatEntriesForExport(
  format: WordbookExportFormat,
  entries: Array<WordbookEntry | HistoryWordEntry>,
): string {
  if (format === 'csv') {
    const header = ['词条', '词性', '释义', '源语言', '目标语言', '双语例句', '记录时间'];
    const lines = [header.map(escapeCsvCell).join(',')];
    for (const item of entries) {
      const examples =
        'examples' in item && item.examples.length > 0
          ? item.examples
              .map((ex) => `${stripHtmlTags(ex.eng)} ${ex.translation}`.trim())
              .join(' | ')
          : '';
      lines.push(
        [
          item.word,
          item.pos,
          item.translation,
          item.srcLang,
          item.dstLang,
          examples,
          formatExportTimestamp(item.timestampMs),
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }
    // 带 UTF-8 BOM，确保 Excel 打开中文不乱码
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  if (format === 'markdown') {
    const lines = [
      '# 词典笔词表导出',
      '',
      `共 ${entries.length} 条记录`,
      '',
      '| 词条 | 词性 | 释义 | 语种 | 记录时间 |',
      '| --- | --- | --- | --- | --- |',
    ];
    for (const item of entries) {
      const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      lines.push(
        `| **${esc(item.word)}** | ${esc(item.pos)} | ${esc(item.translation)} | ${esc(item.srcLang)} → ${esc(item.dstLang)} | ${esc(formatExportTimestamp(item.timestampMs))} |`,
      );
    }
    return `${lines.join('\n')}\n`;
  }

  // Anki 制表符卡片（可直接导入 Anki）
  const lines = ['#separator:tab', '#html:false', '#columns:Front\tBack\tTags'];
  for (const item of entries) {
    const front = item.word.replace(/[\t\r\n]+/g, ' ').trim();
    const backParts: string[] = [];
    const mainDef = [item.pos, item.translation].filter(Boolean).join(' ');
    if (mainDef) backParts.push(mainDef);
    if ('examples' in item && item.examples.length > 0) {
      const firstEx = item.examples[0]!;
      const exText = [stripHtmlTags(firstEx.eng), firstEx.translation].filter(Boolean).join(' — ');
      if (exText) backParts.push(`例句: ${exText}`);
    }
    const back = backParts.join(' | ').replace(/[\t\r\n]+/g, ' ');
    const tag = `ydopen ${item.srcLang}_${item.dstLang}`.replace(/[^A-Za-z0-9_ -]/g, '_');
    lines.push(`${front}\t${back}\t${tag}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * 解析文本或 CSV 导入的生词列表：
 * - 支持每行 `word<TAB>translation`、`word,translation` 或 `word\tpos\ttranslation`
 * - 自动忽略空行、注释行（# 开头）及常见 CSV 表头
 */
export function parseWordbookImportText(content: string): WordbookUpsertItem[] {
  const cleaned = content.replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/);
  const items: WordbookUpsertItem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]?.trim() ?? '';
    if (!raw || raw.startsWith('#')) continue;

    let cols: string[];
    if (raw.includes('\t')) {
      cols = raw.split('\t').map((c) => c.trim());
    } else if (raw.includes(',')) {
      cols = splitSimpleCsvLine(raw).map((c) => c.trim());
    } else {
      const spaceIdx = raw.search(/\s+/);
      if (spaceIdx > 0) {
        cols = [raw.slice(0, spaceIdx).trim(), raw.slice(spaceIdx).trim()];
      } else {
        cols = [raw, ''];
      }
    }

    const word = cols[0] ?? '';
    if (!word) continue;
    // 跳过表头行
    if (
      i === 0 &&
      ['word', 'front', '词条', '单词'].includes(word.toLowerCase())
    ) {
      continue;
    }

    let pos = '';
    let translation = '';
    if (cols.length >= 3 && /^(n|v|vt|vi|adj|adv|prep|conj|pron|int|art)\.?$/i.test(cols[1] ?? '')) {
      pos = cols[1] ?? '';
      translation = cols[2] ?? '';
    } else {
      translation = cols.slice(1).filter(Boolean).join('；');
    }

    const dedupeKey = word.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    items.push({
      word,
      pos,
      translation,
      srcLang: /[\u4e00-\u9fff]/.test(word) ? 'zh-CHS' : 'en',
      dstLang: /[\u4e00-\u9fff]/.test(word) ? 'en' : 'zh-CHS',
    });
  }

  return items;
}

function splitSimpleCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}
