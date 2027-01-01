import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  addNetworkToWpaSupplicantConf,
  buildSetParentControlSql,
  parseWpaSupplicantConf,
  readParentControlDatabase,
  removeNetworkFromWpaSupplicantConf,
} from './stockConfigService.js';

describe('stockConfigService', () => {
  it('parses, adds (ASCII + UTF-8 hex), updates, and removes wpa_supplicant networks cleanly', () => {
    const sample = [
      'ctrl_interface=/var/run/wpa_supplicant',
      'update_config=1',
      '',
      'network={',
      '\tssid="HomeWiFi"',
      '\tpsk="secret1234"',
      '\tkey_mgmt=WPA-PSK',
      '\tpriority=3',
      '}',
      '',
    ].join('\n');

    const parsed = parseWpaSupplicantConf(sample);
    expect(parsed).toEqual([
      { index: 0, ssid: 'HomeWiFi', keyMgmt: 'WPA-PSK', hasPassword: true, priority: 3 },
    ]);

    // Add Chinese SSID
    const withZh = addNetworkToWpaSupplicantConf(sample, {
      ssid: '书房网络',
      password: 'password123',
      priority: 5,
    });
    const parsedZh = parseWpaSupplicantConf(withZh);
    expect(parsedZh).toHaveLength(2);
    expect(parsedZh[1]).toMatchObject({ ssid: '书房网络', keyMgmt: 'WPA-PSK', priority: 5 });

    // Update existing SSID without duplicating
    const updated = addNetworkToWpaSupplicantConf(withZh, {
      ssid: 'HomeWiFi',
      password: '',
    });
    const parsedUpdated = parseWpaSupplicantConf(updated);
    expect(parsedUpdated).toHaveLength(2);
    expect(parsedUpdated[0]).toMatchObject({
      ssid: 'HomeWiFi',
      keyMgmt: 'NONE',
      hasPassword: false,
    });

    // Remove first network
    const removed = removeNetworkFromWpaSupplicantConf(updated, 0);
    const parsedRemoved = parseWpaSupplicantConf(removed);
    expect(parsedRemoved).toHaveLength(1);
    expect(parsedRemoved[0]?.ssid).toBe('书房网络');

    expect(() =>
      addNetworkToWpaSupplicantConf(sample, { ssid: 'ShortPass', password: '123' }),
    ).toThrow();
  });

  it('reads and mutates parentcontrol.db scenes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-pc-test-'));
    try {
      const dbPath = path.join(tmpDir, 'parentcontrol.db');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE table_parent_control (
          user_id TEXT DEFAULT '', sceneId TEXT DEFAULT '', sceneName TEXT DEFAULT '',
          status INTEGER DEFAULT 0, sceneData TEXT DEFAULT '', appid TEXT DEFAULT '',
          CONSTRAINT user_id_sceneId PRIMARY KEY (user_id, sceneId)
        );
        INSERT INTO table_parent_control VALUES ('u1', 's102', '翻译', 1, '', '8080252464522508');
        INSERT INTO table_parent_control VALUES ('u1', 's117', '网易云音乐', 0, '', '8001649731775833');
      `);
      db.close();

      const scenes = readParentControlDatabase(dbPath);
      expect(scenes).toHaveLength(2);
      expect(scenes[0]?.enabled).toBe(true);
      expect(scenes[1]?.enabled).toBe(false);

      const sql = buildSetParentControlSql('u1', 's117', true);
      const dbWrite = new DatabaseSync(dbPath);
      dbWrite.exec(sql);
      dbWrite.close();

      expect(readParentControlDatabase(dbPath)[1]?.enabled).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
