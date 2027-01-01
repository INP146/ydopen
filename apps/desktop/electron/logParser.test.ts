import { describe, expect, it } from 'vitest';
import { parseLogContent, parseLogLine, splitTextByKeyword } from '../shared/logParser.js';

describe('parseLogLine & parseLogContent', () => {
  it('tokenizes structured ydopen-agent lines with nested key-value summaries', () => {
    const line = parseLogLine(
      '2026-12-28 06:11:10 INFO  [worker] 服务对账完成：usb_adb=启用(adbd运行中), whitelist_guard=关闭, ssh=运行中(pid=1347, port=22)',
      3,
    );
    expect(line.lineNumber).toBe(3);
    expect(line.severity).toBe('info');
    expect(line.hasExplicitLevel).toBe(true);
    expect(line.spans).toEqual(
      expect.arrayContaining([
        { kind: 'timestamp', text: '2026-12-28 06:11:10' },
        { kind: 'level-info', text: 'INFO' },
        { kind: 'tag-worker', text: '[worker]' },
        { kind: 'kv-key', text: 'usb_adb' },
        { kind: 'kv-val-positive', text: '启用' },
        { kind: 'kv-key', text: 'whitelist_guard' },
        { kind: 'kv-val-muted', text: '关闭' },
        { kind: 'kv-key', text: 'pid' },
        { kind: 'kv-val', text: '1347' },
      ]),
    );
  });

  it('tokenizes Falcon miniapp host logs with MM-DD microsecond timestamps, thread IDs, and URLs', () => {
    const line = parseLogLine(
      '12-28 05:52:16.199212 WARN   184:100200 [YHttpManager] [JSConsole] request url=https://example.invalid/api/v1. timeout=5000.',
      1,
    );
    expect(line.severity).toBe('warn');
    expect(line.spans).toEqual(
      expect.arrayContaining([
        { kind: 'timestamp', text: '12-28 05:52:16.199212' },
        { kind: 'level-warn', text: 'WARN' },
        { kind: 'thread', text: '184:100200' },
        { kind: 'tag-generic', text: '[YHttpManager]' },
        { kind: 'tag-js', text: '[JSConsole]' },
        { kind: 'url-or-path', text: 'https://example.invalid/api/v1' },
      ]),
    );
  });

  it('classifies untimestamped OpenSSH daemon lines into success, muted, and error severities', () => {
    const parsed = parseLogContent(
      [
        'Server listening on 0.0.0.0 port 22.',
        'Accepted publickey for root from 192.0.2.10 port 47050 ssh2: ED25519 SHA256:synthetic',
        'Disconnected from user root 192.0.2.10 port 47050',
        'Bind to port 22 on 0.0.0.0 failed: Address already in use.',
        '',
      ].join('\r\n'),
    );
    expect(parsed).toHaveLength(4);
    expect(parsed[0]?.severity).toBe('success');
    expect(parsed[1]?.severity).toBe('success');
    expect(parsed[2]?.severity).toBe('plain');
    expect(parsed[2]?.spans[0]?.kind).toBe('text-muted');
    expect(parsed[3]?.severity).toBe('error');
  });
});

describe('splitTextByKeyword', () => {
  it('splits case-insensitively while preserving original casing', () => {
    expect(splitTextByKeyword('HTTP 服务就绪 http://127.0.0.1', 'http')).toEqual([
      { text: 'HTTP', matched: true },
      { text: ' 服务就绪 ', matched: false },
      { text: 'http', matched: true },
      { text: '://127.0.0.1', matched: false },
    ]);
  });
});
