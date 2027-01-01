import { DatabaseSync } from 'node:sqlite';
import type {
  ReciterDailyRecord,
  ReciterLocalBook,
  ReciterUserStats,
  ReciterWordItem,
  ReciterWordState,
} from '../shared/ipc.js';

export const RECITER_DB_REMOTE_PATH =
  '/userdisk/secondary/miniapp/data/mini_app/pkg/8001725935438060/data/database/reciter.db';

function toWordState(raw: unknown): ReciterWordState {
  const n = Number(raw);
  if (n === 1 || n === 2 || n === 3) return n;
  return 0;
}

export function formatReciterDate(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{8}$/.test(trimmed)) {
    return `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`;
  }
  return trimmed;
}

export function readReciterDatabase(
  localDbPath: string,
  preferredBookKey?: string,
): {
  userStats: ReciterUserStats | null;
  books: ReciterLocalBook[];
  activeBookKey: string | null;
  words: ReciterWordItem[];
  dailyHistory: ReciterDailyRecord[];
} {
  const db = new DatabaseSync(localDbPath, { readOnly: true });
  try {
    const tableExists = (name: string) =>
      Boolean(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(name),
      );

    let userStats: ReciterUserStats | null = null;
    if (tableExists('user_info_table')) {
      const row = db
        .prepare(
          `SELECT current_book_key, daily_plan_count, total_study_words,
                  total_study_days, continuous_study_days, latest_study_date
           FROM user_info_table
           ORDER BY total_study_words DESC, total_study_days DESC
           LIMIT 1`,
        )
        .get() as Record<string, unknown> | undefined;
      if (row) {
        userStats = {
          currentBookKey: typeof row.current_book_key === 'string' ? row.current_book_key : '',
          dailyPlanCount: Math.max(0, Number(row.daily_plan_count ?? 0) || 0),
          totalStudyWords: Math.max(0, Number(row.total_study_words ?? 0) || 0),
          totalStudyDays: Math.max(0, Number(row.total_study_days ?? 0) || 0),
          continuousStudyDays: Math.max(0, Number(row.continuous_study_days ?? 0) || 0),
          latestStudyDate: formatReciterDate(
            typeof row.latest_study_date === 'string' ? row.latest_study_date : '',
          ),
        };
      }
    }

    // 预先按 book_key 统计各状态词数
    const countsByBook = new Map<
      string,
      { unlearned: number; reviewing: number; mastered: number; killed: number }
    >();
    if (tableExists('word_table')) {
      const statRows = db
        .prepare(
          'SELECT book_key, word_state, COUNT(*) AS cnt FROM word_table GROUP BY book_key, word_state',
        )
        .all() as Array<{ book_key: string; word_state: number; cnt: number }>;
      for (const r of statRows) {
        const key = String(r.book_key ?? '');
        if (!key) continue;
        let bucket = countsByBook.get(key);
        if (!bucket) {
          bucket = { unlearned: 0, reviewing: 0, mastered: 0, killed: 0 };
          countsByBook.set(key, bucket);
        }
        const st = toWordState(r.word_state);
        const cnt = Number(r.cnt ?? 0) || 0;
        if (st === 1) bucket.reviewing += cnt;
        else if (st === 2) bucket.mastered += cnt;
        else if (st === 3) bucket.killed += cnt;
        else bucket.unlearned += cnt;
      }
    }

    const books: ReciterLocalBook[] = [];
    if (tableExists('local_book_table')) {
      const bookRows = db
        .prepare(
          `SELECT book_key, book_name, book_full_name, word_number,
                  word_learned_num, word_to_learn_num, word_to_review_num
           FROM local_book_table`,
        )
        .all() as Array<Record<string, unknown>>;
      const seenKeys = new Set<string>();
      for (const r of bookRows) {
        const bookKey = typeof r.book_key === 'string' ? r.book_key : '';
        if (!bookKey || seenKeys.has(bookKey)) continue;
        seenKeys.add(bookKey);
        const stateCounts = countsByBook.get(bookKey) ?? {
          unlearned: 0,
          reviewing: 0,
          mastered: 0,
          killed: 0,
        };
        const totalInWordTable =
          stateCounts.unlearned +
          stateCounts.reviewing +
          stateCounts.mastered +
          stateCounts.killed;
        books.push({
          bookKey,
          bookName:
            (typeof r.book_name === 'string' && r.book_name.trim()) ||
            (typeof r.book_full_name === 'string' && r.book_full_name.trim()) ||
            bookKey,
          bookFullName: typeof r.book_full_name === 'string' ? r.book_full_name.trim() : '',
          wordNumber: Math.max(Number(r.word_number ?? 0) || 0, totalInWordTable),
          wordLearnedNum: Number(r.word_learned_num ?? 0) || 0,
          wordToLearnNum: Number(r.word_to_learn_num ?? 0) || 0,
          wordToReviewNum: Number(r.word_to_review_num ?? 0) || 0,
          stateCounts,
        });
      }
    }

    const activeBookKey =
      (preferredBookKey && books.some((b) => b.bookKey === preferredBookKey)
        ? preferredBookKey
        : userStats?.currentBookKey &&
            books.some((b) => b.bookKey === userStats.currentBookKey)
          ? userStats.currentBookKey
          : books[0]?.bookKey) ?? null;

    let words: ReciterWordItem[] = [];
    if (activeBookKey && tableExists('word_table')) {
      const wordRows = db
        .prepare(
          `SELECT book_key, word_key, word, word_trans, word_state
           FROM word_table
           WHERE book_key = ?
           ORDER BY CASE word_state WHEN 1 THEN 0 WHEN 2 THEN 1 WHEN 3 THEN 2 ELSE 3 END, word COLLATE NOCASE ASC`,
        )
        .all(activeBookKey) as Array<Record<string, unknown>>;
      words = wordRows.map((r) => ({
        bookKey: typeof r.book_key === 'string' ? r.book_key : activeBookKey,
        wordKey: typeof r.word_key === 'string' ? r.word_key : '',
        word: typeof r.word === 'string' ? r.word : '',
        translation: typeof r.word_trans === 'string' ? r.word_trans : '',
        state: toWordState(r.word_state),
      }));
    }

    const dailyHistory: ReciterDailyRecord[] = [];
    if (tableExists('daily_study_info_table')) {
      const dailyRows = db
        .prepare(
          `SELECT date, SUM(study_words) AS total_words
           FROM daily_study_info_table
           WHERE date != ''
           GROUP BY date
           ORDER BY date DESC
           LIMIT 30`,
        )
        .all() as Array<{ date: string; total_words: number }>;
      for (const r of dailyRows) {
        dailyHistory.push({
          date: formatReciterDate(String(r.date ?? '')),
          studyWords: Math.max(0, Number(r.total_words ?? 0) || 0),
        });
      }
      dailyHistory.reverse();
    }

    return {
      userStats,
      books,
      activeBookKey,
      words,
      dailyHistory,
    };
  } finally {
    db.close();
  }
}
