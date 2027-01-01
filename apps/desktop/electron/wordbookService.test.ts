import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  assertValidWordbookTableName,
  buildHistoryDeleteSql,
  buildWordbookDeleteSql,
  buildWordbookUpsertSql,
  formatEntriesForExport,
  parseExampleField,
  parseTranslateField,
  parseWordbookImportText,
  readHistoryDatabase,
  readWordbookDatabase,
} from './wordbookService.js';

describe('wordbookService', () => {
  it('parses translate JSON, raw fallback, and bilingual example payloads', () => {
    expect(parseTranslateField('{"pos":"vt.","tran":"表明；指出"}')).toEqual({
      pos: 'vt.',
      translation: '表明；指出',
    });
    expect(parseTranslateField('纯文本释义')).toEqual({
      pos: '',
      translation: '纯文本释义',
    });
    expect(
      parseExampleField(
        '{"sentence-pair":[{"sentence-eng":"This <b>illustrates</b> the point.","sentence-translation":"这说明了这一点。"}]}',
      ),
    ).toEqual([
      {
        eng: 'This <b>illustrates</b> the point.',
        translation: '这说明了这一点。',
      },
    ]);
  });

  it('reads wordbook and history SQLite databases and applies SQL mutations cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-wb-test-'));
    try {
      const wbPath = path.join(tmpDir, 'wordbook.db');
      const histPath = path.join(tmpDir, 'history.db');

      const wb = new DatabaseSync(wbPath);
      wb.exec(`
        CREATE TABLE table_wordbook_InvalidId(
          word VARCHAR(2048), translate TEXT, dict_type SMALLINT,
          src_lang VARCHAR(16), dst_lang VARCHAR(16), wordgroup_type TINYINT,
          lang_type TINYINT, item_state TINYINT DEFAULT 1, sync_state TINYINT DEFAULT 0,
          timestamp INTEGER, example TEXT, primary key (word, src_lang, dst_lang)
        );
        CREATE TABLE table_wordbook_syntheticUser01(
          word VARCHAR(2048), translate TEXT, dict_type SMALLINT,
          src_lang VARCHAR(16), dst_lang VARCHAR(16), wordgroup_type TINYINT,
          lang_type TINYINT, item_state TINYINT DEFAULT 1, sync_state TINYINT DEFAULT 0,
          timestamp INTEGER, example TEXT, primary key (word, src_lang, dst_lang)
        );
        INSERT INTO table_wordbook_syntheticUser01 VALUES (
          'resilient', '{"pos":"adj.","tran":"有弹性的；能迅速恢复的"}', 406,
          'en', 'zh-CHS', 1, 1, 1, 1, 1790000000000,
          '{"sentence-pair":[{"sentence-eng":"She is <b>resilient</b>.","sentence-translation":"她很有韧性。"}]}'
        );
        INSERT INTO table_wordbook_syntheticUser01 VALUES (
          'deleted_word', '{"pos":"n.","tran":"已删"}', 406,
          'en', 'zh-CHS', 1, 1, 0, 1, 1780000000000, ''
        );
      `);
      wb.close();

      const snap = readWordbookDatabase(wbPath);
      expect(snap.activeTable).toBe('table_wordbook_syntheticUser01');
      expect(snap.tables).toHaveLength(2);
      expect(snap.words).toHaveLength(1);
      expect(snap.words[0]?.word).toBe('resilient');
      expect(snap.words[0]?.pos).toBe('adj.');
      expect(snap.words[0]?.examples).toHaveLength(1);

      // Apply generated upsert and delete SQL against the real SQLite database
      const upsertSql = buildWordbookUpsertSql(
        'table_wordbook_syntheticUser01',
        [{ word: "don't", pos: 'v.', translation: '不要' }],
        1790000100000,
      );
      const wbWrite = new DatabaseSync(wbPath);
      wbWrite.exec(upsertSql);
      wbWrite.close();

      const afterUpsert = readWordbookDatabase(wbPath, 'table_wordbook_syntheticUser01');
      expect(afterUpsert.words.map((w) => w.word)).toEqual(["don't", 'resilient']);

      const delSql = buildWordbookDeleteSql('table_wordbook_syntheticUser01', [
        { word: "don't", srcLang: 'en', dstLang: 'zh-CHS' },
      ]);
      const wbDel = new DatabaseSync(wbPath);
      wbDel.exec(delSql);
      wbDel.close();

      const afterDel = readWordbookDatabase(wbPath, 'table_wordbook_syntheticUser01');
      expect(afterDel.words.map((w) => w.word)).toEqual(['resilient']);

      // History DB
      const hist = new DatabaseSync(histPath);
      hist.exec(`
        CREATE TABLE table_history(
          word TEXT, translate TEXT, dict_type SMALLINT,
          src_lang TEXT, dst_lang TEXT, wordgroup_type TINYINT,
          timestamp BIGINT, uploaded TINYINT DEFAULT 0,
          primary key (word, src_lang, dst_lang)
        );
        INSERT INTO table_history VALUES ('hello', '{"pos":"int.","tran":"你好"}', 406, 'en', 'zh-CHS', 1, 1790000000000, 1);
      `);
      hist.close();

      const histEntries = readHistoryDatabase(histPath);
      expect(histEntries).toHaveLength(1);
      expect(histEntries[0]?.translation).toBe('你好');

      const histDelSql = buildHistoryDeleteSql([
        { word: 'hello', srcLang: 'en', dstLang: 'zh-CHS' },
      ]);
      const histDel = new DatabaseSync(histPath);
      histDel.exec(histDelSql);
      histDel.close();
      expect(readHistoryDatabase(histPath)).toHaveLength(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates table names and formats CSV / Markdown / Anki exports', () => {
    expect(() => assertValidWordbookTableName('table_wordbook_foo; DROP TABLE x')).toThrow();
    const entries = [
      {
        word: 'indicate',
        pos: 'vt.',
        translation: '表明, 指出',
        rawTranslate: '',
        srcLang: 'en',
        dstLang: 'zh-CHS',
        dictType: 406,
        wordgroupType: 1,
        langType: 1,
        timestampMs: 1790000000000,
        examples: [{ eng: 'Data <b>indicates</b> growth.', translation: '数据表明增长。' }],
        synced: true,
      },
    ];

    const csv = formatEntriesForExport('csv', entries);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"表明, 指出"');

    const md = formatEntriesForExport('markdown', entries);
    expect(md).toContain('| **indicate** | vt. |');

    const anki = formatEntriesForExport('anki', entries);
    expect(anki).toContain('#separator:tab');
    expect(anki).toContain('indicate\tvt. 表明, 指出 | 例句: Data indicates growth. — 数据表明增长。');
  });

  it('parses bulk import text from tab, CSV, and space-delimited lines', () => {
    const sample = [
      'word,pos,translation',
      '# comment line',
      'optimistic\tadj.\t乐观的',
      '"reinforce","加强, 强化"',
      '苹果 apple',
      'optimistic\t重复项应被忽略',
    ].join('\n');

    const parsed = parseWordbookImportText(sample);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({ word: 'optimistic', pos: 'adj.', translation: '乐观的', srcLang: 'en' });
    expect(parsed[1]).toMatchObject({ word: 'reinforce', translation: '加强, 强化' });
    expect(parsed[2]).toMatchObject({ word: '苹果', translation: 'apple', srcLang: 'zh-CHS', dstLang: 'en' });
  });
});
