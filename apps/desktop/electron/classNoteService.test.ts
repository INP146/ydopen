import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  buildDeleteClassNoteSql,
  formatClassNoteForExport,
  formatMsToClock,
  formatMsToSrtTimestamp,
  parseSubtitleContent,
  parseTagsJson,
  readClassNoteDatabase,
} from './classNoteService.js';

describe('classNoteService', () => {
  it('parses timestamped subtitle JSON arrays and tags', () => {
    const raw = JSON.stringify([
      { id: 2, startTs: 3560, endTs: 8600, type: 'TEXT', data: { text: 'Second line.' } },
      { id: 1, startTs: 0, endTs: 3560, type: 'TEXT', data: { text: 'First line.' } },
    ]);
    const parsed = parseSubtitleContent(raw);
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0]?.text).toBe('First line.');
    expect(parsed.segments[1]?.startMs).toBe(3560);
    expect(parsed.plainText).toBe('First line.\nSecond line.');

    expect(parseTagsJson('["英语", {"name": "听力"}]')).toEqual(['英语', '听力']);
    expect(formatMsToClock(77_000)).toBe('01:17');
    expect(formatMsToSrtTimestamp(3_661_234)).toBe('01:01:01,234');
  });

  it('reads classnote.db tables, joins marks/recordings, exports Markdown/SRT, and builds delete SQL', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-cn-test-'));
    try {
      const dbPath = path.join(tmpDir, 'classnote.db');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE table_note (
          note_id INTEGER PRIMARY KEY, user_voice_key TEXT UNIQUE DEFAULT '',
          title TEXT DEFAULT '', sub_title TEXT DEFAULT '', voice_url TEXT DEFAULT '',
          subtitle_content TEXT DEFAULT '', subtitle_url TEXT DEFAULT '',
          status INTEGER DEFAULT 0, duration INTEGER DEFAULT 0, data_time TEXT DEFAULT '',
          data_timestamp INTEGER DEFAULT 0, tags_json TEXT DEFAULT '',
          one_minute_overview TEXT DEFAULT '', structured_note TEXT DEFAULT '',
          homework TEXT DEFAULT '', mind_map TEXT DEFAULT '', vip_mind_map TEXT DEFAULT '',
          local_audio_path TEXT DEFAULT '', created_at INTEGER DEFAULT 0, updated_at INTEGER DEFAULT 0
        );
        CREATE TABLE table_mark (
          mark_id INTEGER PRIMARY KEY AUTOINCREMENT, recording_key TEXT DEFAULT '',
          user_voice_key TEXT DEFAULT '', tag_id TEXT DEFAULT '', mark_type TEXT DEFAULT '',
          content TEXT DEFAULT '', timestamp_ms INTEGER DEFAULT 0, created_at INTEGER DEFAULT 0
        );
        CREATE TABLE table_recording (
          recording_id INTEGER PRIMARY KEY AUTOINCREMENT, recording_key TEXT UNIQUE DEFAULT '',
          title TEXT DEFAULT '', local_audio_path TEXT DEFAULT '', duration INTEGER DEFAULT 0,
          file_size INTEGER DEFAULT 0, note_status INTEGER DEFAULT 0, user_voice_key TEXT DEFAULT '',
          cloud_audio_url TEXT DEFAULT ''
        );
        INSERT INTO table_note VALUES (
          101, 'vk_001', '2026-09-22 英语精听', 'Unit 3', '',
          '[{"id":1,"startTs":0,"endTs":3500,"type":"TEXT","data":{"text":"Hello class."}}]',
          '', 2, 77, '', 1790073772000, '["英语"]',
          '本节讲解了听力核心句型。', '1. 精听训练要点', '背诵前两段', '', '', '',
          1790073772000, 1790073772000
        );
        INSERT INTO table_recording (recording_key, title, local_audio_path, duration, file_size, note_status, user_voice_key, cloud_audio_url)
        VALUES ('rk_001', '2026-09-22 英语精听', '/userdisk/record/sample.wav', 77, 617472, 2, 'vk_001', 'https://example.invalid/audio.mp3');
        INSERT INTO table_mark (recording_key, user_voice_key, mark_type, content, timestamp_ms, created_at)
        VALUES ('rk_001', 'vk_001', 'star', '重点句型', 2000, 1790073775000);
      `);
      db.close();

      const notes = readClassNoteDatabase(dbPath);
      expect(notes).toHaveLength(1);
      const note = notes[0]!;
      expect(note.title).toBe('2026-09-22 英语精听');
      expect(note.localAudioPath).toBe('/userdisk/record/sample.wav');
      expect(note.fileSizeBytes).toBe(617472);
      expect(note.marks).toHaveLength(1);
      expect(note.subtitles).toHaveLength(1);

      const md = formatClassNoteForExport(note, 'markdown');
      expect(md).toContain('# 2026-09-22 英语精听');
      expect(md).toContain('## 一分钟概览');
      expect(md).toContain('## 重点打点');
      expect(md).toContain('`00:00` Hello class.');

      const srt = formatClassNoteForExport(note, 'srt');
      expect(srt).toContain('00:00:00,000 --> 00:00:03,500\nHello class.');

      const delSql = buildDeleteClassNoteSql(101);
      const dbWrite = new DatabaseSync(dbPath);
      dbWrite.exec(delSql);
      dbWrite.close();
      expect(readClassNoteDatabase(dbPath)).toHaveLength(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
