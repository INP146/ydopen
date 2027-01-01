import { DatabaseSync } from 'node:sqlite';
import type {
  ClassNoteExportFormat,
  ClassNoteMarkItem,
  ClassNoteRecord,
  ClassNoteSubtitleSegment,
} from '../shared/ipc.js';

export const CLASSNOTE_DB_REMOTE_PATH =
  '/userdisk/secondary/miniapp/data/mini_app/pkg/8001773299914231/data/classnote.db';

function normalizeTimestampMs(raw: unknown): number | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  // 若为 10 位秒级时间戳则转毫秒
  return num < 10_000_000_000 ? num * 1000 : num;
}

export function parseTagsJson(raw: string | null | undefined): string[] {
  const text = (raw ?? '').trim();
  if (!text || text === '[]') return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim()) {
        out.push(item.trim());
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const label =
          typeof obj.name === 'string'
            ? obj.name.trim()
            : typeof obj.tagName === 'string'
              ? obj.tagName.trim()
              : typeof obj.title === 'string'
                ? obj.title.trim()
                : '';
        if (label) out.push(label);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function parseSubtitleContent(raw: string | null | undefined): {
  segments: ClassNoteSubtitleSegment[];
  plainText: string;
} {
  const text = (raw ?? '').trim();
  if (!text) return { segments: [], plainText: '' };

  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        const segments: ClassNoteSubtitleSegment[] = [];
        for (let i = 0; i < parsed.length; i += 1) {
          const item = parsed[i];
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const dataObj =
            obj.data && typeof obj.data === 'object'
              ? (obj.data as Record<string, unknown>)
              : null;
          const segText =
            typeof dataObj?.text === 'string'
              ? dataObj.text.trim()
              : typeof obj.text === 'string'
                ? obj.text.trim()
                : '';
          if (!segText) continue;
          const startMs = Math.max(0, Number(obj.startTs ?? obj.startMs ?? 0) || 0);
          const endMs = Math.max(startMs, Number(obj.endTs ?? obj.endMs ?? startMs) || startMs);
          segments.push({
            id: Number(obj.id ?? i + 1) || i + 1,
            startMs,
            endMs,
            text: segText,
            type: typeof obj.type === 'string' ? obj.type : 'TEXT',
          });
        }
        segments.sort((a, b) => a.startMs - b.startMs);
        return {
          segments,
          plainText: segments.map((s) => s.text).join('\n'),
        };
      }
    } catch {
      // fall through to plain text
    }
  }

  return { segments: [], plainText: text };
}

export function formatMsToClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatMsToSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const mins = Math.floor((clamped % 3_600_000) / 60_000);
  const secs = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(millis)}`;
}

export function readClassNoteDatabase(localDbPath: string): ClassNoteRecord[] {
  const db = new DatabaseSync(localDbPath, { readOnly: true });
  try {
    const tableExists = (name: string) =>
      Boolean(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(name),
      );

    if (!tableExists('table_note')) {
      return [];
    }

    const recordingsByKey = new Map<
      string,
      { localAudioPath: string; cloudAudioUrl: string; fileSize: number | null }
    >();
    if (tableExists('table_recording')) {
      const recRows = db
        .prepare(
          'SELECT user_voice_key, recording_key, title, local_audio_path, cloud_audio_url, file_size FROM table_recording',
        )
        .all() as Array<Record<string, unknown>>;
      for (const r of recRows) {
        const localAudioPath =
          typeof r.local_audio_path === 'string' ? r.local_audio_path.trim() : '';
        const cloudAudioUrl =
          typeof r.cloud_audio_url === 'string' ? r.cloud_audio_url.trim() : '';
        const fileSize =
          typeof r.file_size === 'number' && Number.isFinite(r.file_size) && r.file_size > 0
            ? r.file_size
            : null;
        const vkey = typeof r.user_voice_key === 'string' ? r.user_voice_key.trim() : '';
        const title = typeof r.title === 'string' ? r.title.trim() : '';
        if (vkey) recordingsByKey.set(`vk:${vkey}`, { localAudioPath, cloudAudioUrl, fileSize });
        if (title) recordingsByKey.set(`t:${title}`, { localAudioPath, cloudAudioUrl, fileSize });
      }
    }

    const marksByVoiceKey = new Map<string, ClassNoteMarkItem[]>();
    if (tableExists('table_mark')) {
      const markRows = db
        .prepare(
          'SELECT mark_id, user_voice_key, mark_type, content, timestamp_ms, created_at FROM table_mark ORDER BY timestamp_ms ASC, mark_id ASC',
        )
        .all() as Array<Record<string, unknown>>;
      for (const m of markRows) {
        const vkey = typeof m.user_voice_key === 'string' ? m.user_voice_key.trim() : '';
        if (!vkey) continue;
        const list = marksByVoiceKey.get(vkey) ?? [];
        list.push({
          markId: Number(m.mark_id ?? 0),
          markType: typeof m.mark_type === 'string' ? m.mark_type : '',
          content: typeof m.content === 'string' ? m.content : '',
          timestampMs: Math.max(0, Number(m.timestamp_ms ?? 0) || 0),
          createdAtMs: normalizeTimestampMs(m.created_at),
        });
        marksByVoiceKey.set(vkey, list);
      }
    }

    const noteRows = db
      .prepare(
        `SELECT note_id, user_voice_key, title, sub_title, voice_url, subtitle_content,
                duration, data_time, data_timestamp, tags_json,
                one_minute_overview, structured_note, homework, mind_map, vip_mind_map,
                local_audio_path, created_at, updated_at
         FROM table_note
         ORDER BY COALESCE(NULLIF(data_timestamp, 0), NULLIF(created_at, 0), note_id) DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    return noteRows.map((row) => {
      const noteId = Number(row.note_id ?? 0);
      const userVoiceKey =
        typeof row.user_voice_key === 'string' ? row.user_voice_key.trim() : '';
      const title =
        (typeof row.title === 'string' ? row.title.trim() : '') ||
        (typeof row.data_time === 'string' ? row.data_time.trim() : '') ||
        `课堂笔记 #${noteId}`;
      const subTitle = typeof row.sub_title === 'string' ? row.sub_title.trim() : '';
      const { segments, plainText } = parseSubtitleContent(
        typeof row.subtitle_content === 'string' ? row.subtitle_content : '',
      );
      const recMatch =
        (userVoiceKey ? recordingsByKey.get(`vk:${userVoiceKey}`) : undefined) ??
        recordingsByKey.get(`t:${title}`);
      const noteLocalAudio =
        typeof row.local_audio_path === 'string' ? row.local_audio_path.trim() : '';
      const resolvedAudioPath = noteLocalAudio || recMatch?.localAudioPath || null;
      const mindMap =
        (typeof row.vip_mind_map === 'string' && row.vip_mind_map.trim()) ||
        (typeof row.mind_map === 'string' && row.mind_map.trim()) ||
        '';

      return {
        noteId,
        userVoiceKey,
        title,
        subTitle,
        durationSec: Math.max(0, Number(row.duration ?? 0) || 0),
        dataTimestampMs:
          normalizeTimestampMs(row.data_timestamp) ?? normalizeTimestampMs(row.created_at),
        tags: parseTagsJson(typeof row.tags_json === 'string' ? row.tags_json : ''),
        subtitles: segments,
        rawSubtitleText: plainText,
        oneMinuteOverview:
          typeof row.one_minute_overview === 'string' ? row.one_minute_overview.trim() : '',
        structuredNote:
          typeof row.structured_note === 'string' ? row.structured_note.trim() : '',
        homework: typeof row.homework === 'string' ? row.homework.trim() : '',
        mindMap,
        localAudioPath: resolvedAudioPath,
        voiceUrl:
          (typeof row.voice_url === 'string' && row.voice_url.trim()) ||
          recMatch?.cloudAudioUrl ||
          null,
        fileSizeBytes: recMatch?.fileSize ?? null,
        marks: userVoiceKey ? (marksByVoiceKey.get(userVoiceKey) ?? []) : [],
        createdAtMs: normalizeTimestampMs(row.created_at),
        updatedAtMs: normalizeTimestampMs(row.updated_at),
      };
    });
  } finally {
    db.close();
  }
}

export function buildDeleteClassNoteSql(noteId: number): string {
  if (!Number.isInteger(noteId) || noteId <= 0) {
    throw new Error(`非法的课堂笔记 ID：${noteId}`);
  }
  return [
    'BEGIN IMMEDIATE;',
    `DELETE FROM table_mark WHERE user_voice_key IN (SELECT user_voice_key FROM table_note WHERE note_id = ${noteId} AND user_voice_key != '');`,
    `DELETE FROM table_recording WHERE user_voice_key IN (SELECT user_voice_key FROM table_note WHERE note_id = ${noteId} AND user_voice_key != '');`,
    `DELETE FROM table_note WHERE note_id = ${noteId};`,
    'COMMIT;',
  ].join('\n');
}

export function formatClassNoteForExport(
  note: ClassNoteRecord,
  format: ClassNoteExportFormat,
): string {
  if (format === 'srt') {
    if (note.subtitles.length === 0) {
      return `1\n00:00:00,000 --> 00:00:05,000\n${note.rawSubtitleText || note.title}\n`;
    }
    return note.subtitles
      .map((seg, idx) => {
        const start = formatMsToSrtTimestamp(seg.startMs);
        const end = formatMsToSrtTimestamp(
          seg.endMs > seg.startMs ? seg.endMs : seg.startMs + 2000,
        );
        return `${idx + 1}\n${start} --> ${end}\n${seg.text}`;
      })
      .join('\n\n')
      .concat('\n');
  }

  if (format === 'txt') {
    const lines: string[] = [note.title];
    if (note.subTitle) lines.push(note.subTitle);
    lines.push('');
    if (note.subtitles.length > 0) {
      for (const seg of note.subtitles) {
        lines.push(`[${formatMsToClock(seg.startMs)}] ${seg.text}`);
      }
    } else if (note.rawSubtitleText) {
      lines.push(note.rawSubtitleText);
    }
    return `${lines.join('\n')}\n`;
  }

  // Markdown 完整笔记导出
  const sections: string[] = [`# ${note.title}`];
  const metaParts: string[] = [];
  if (note.durationSec > 0) metaParts.push(`时长：${formatMsToClock(note.durationSec * 1000)}`);
  if (note.tags.length > 0) metaParts.push(`标签：${note.tags.join(' / ')}`);
  if (metaParts.length > 0) sections.push(`> ${metaParts.join(' · ')}`);
  if (note.subTitle) sections.push(note.subTitle);

  if (note.oneMinuteOverview) {
    sections.push(`## 一分钟概览\n\n${note.oneMinuteOverview}`);
  }
  if (note.structuredNote) {
    sections.push(`## 结构化笔记\n\n${note.structuredNote}`);
  }
  if (note.homework) {
    sections.push(`## 课后作业\n\n${note.homework}`);
  }
  if (note.marks.length > 0) {
    const markLines = note.marks.map(
      (m) => `- **[${formatMsToClock(m.timestampMs)}]** ${m.content || m.markType}`,
    );
    sections.push(`## 重点打点\n\n${markLines.join('\n')}`);
  }
  if (note.subtitles.length > 0) {
    const subLines = note.subtitles.map(
      (seg) => `- \`${formatMsToClock(seg.startMs)}\` ${seg.text}`,
    );
    sections.push(`## 课堂转写逐字稿\n\n${subLines.join('\n')}`);
  } else if (note.rawSubtitleText) {
    sections.push(`## 课堂转写逐字稿\n\n${note.rawSubtitleText}`);
  }

  return `${sections.join('\n\n')}\n`;
}
