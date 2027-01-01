import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { formatReciterDate, readReciterDatabase } from './reciterService.js';

describe('reciterService', () => {
  it('formats YYYYMMDD study dates into ISO dates', () => {
    expect(formatReciterDate('20260928')).toBe('2026-09-28');
    expect(formatReciterDate('2026-09-28')).toBe('2026-09-28');
  });

  it('reads user stats, local books, word states, and aggregated daily study history', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-reciter-test-'));
    try {
      const dbPath = path.join(tmpDir, 'reciter.db');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE local_book_table (
          user_id TEXT DEFAULT '', book_key TEXT DEFAULT '', book_type INTEGER DEFAULT 0,
          book_group_key TEXT DEFAULT '', book_name TEXT DEFAULT '', book_full_name TEXT DEFAULT '',
          book_cover_url TEXT DEFAULT '', word_number INTEGER DEFAULT 0,
          word_learned_num INTEGER DEFAULT 0, word_to_learn_num INTEGER DEFAULT 0,
          word_to_review_num INTEGER DEFAULT 0, expand_info TEXT DEFAULT '',
          CONSTRAINT book_item PRIMARY KEY (user_id, book_key)
        );
        CREATE TABLE word_table (
          book_key TEXT DEFAULT '', word_key TEXT DEFAULT '', word TEXT DEFAULT '',
          word_trans TEXT DEFAULT '', word_state INTEGER DEFAULT 0,
          is_synced INTEGER DEFAULT 0, expand_info TEXT DEFAULT '',
          CONSTRAINT word_item PRIMARY KEY (book_key, word_key)
        );
        CREATE TABLE user_info_table (
          user_id TEXT PRIMARY KEY, current_book_key TEXT DEFAULT '',
          daily_plan_count INTEGER DEFAULT 0, total_study_words INTEGER DEFAULT 0,
          total_study_days INTEGER DEFAULT 0, continuous_study_days INTEGER DEFAULT 0,
          latest_study_date TEXT DEFAULT '', expand_info TEXT DEFAULT ''
        );
        CREATE TABLE daily_study_info_table (
          user_id TEXT DEFAULT '', book_key TEXT DEFAULT '', date TEXT DEFAULT '',
          update_time INTEGER DEFAULT 0, study_words INTEGER DEFAULT 0,
          is_synced INTEGER DEFAULT 0, expand_info TEXT DEFAULT '',
          CONSTRAINT book_item PRIMARY KEY (user_id, book_key, date)
        );

        INSERT INTO user_info_table VALUES ('u1', 'B_001', 20, 42, 5, 3, '20260928', '');
        INSERT INTO local_book_table VALUES ('u1', 'B_001', 1, '', '高考高频词', '高考英语高频词汇', '', 4, 2, 1, 1, '');
        INSERT INTO word_table VALUES ('B_001', 'w1', 'apple', '苹果', 0, 0, '');
        INSERT INTO word_table VALUES ('B_001', 'w2', 'brisk', '轻快的', 1, 0, '');
        INSERT INTO word_table VALUES ('B_001', 'w3', 'candid', '坦率的', 2, 0, '');
        INSERT INTO word_table VALUES ('B_001', 'w4', 'diligent', '勤奋的', 3, 0, '');
        INSERT INTO daily_study_info_table VALUES ('u1', 'B_001', '20260927', 1, 4, 0, '');
        INSERT INTO daily_study_info_table VALUES ('u1', 'B_002', '20260927', 2, 2, 0, '');
        INSERT INTO daily_study_info_table VALUES ('u1', 'B_001', '20260928', 3, 5, 0, '');
      `);
      db.close();

      const res = readReciterDatabase(dbPath);
      expect(res.userStats?.dailyPlanCount).toBe(20);
      expect(res.userStats?.latestStudyDate).toBe('2026-09-28');
      expect(res.activeBookKey).toBe('B_001');
      expect(res.books).toHaveLength(1);
      expect(res.books[0]?.stateCounts).toEqual({
        unlearned: 1,
        reviewing: 1,
        mastered: 1,
        killed: 1,
      });
      // Reviewing words sorted before mastered/killed/unlearned
      expect(res.words.map((w) => w.word)).toEqual(['brisk', 'candid', 'diligent', 'apple']);
      expect(res.dailyHistory).toEqual([
        { date: '2026-09-27', studyWords: 6 },
        { date: '2026-09-28', studyWords: 5 },
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
