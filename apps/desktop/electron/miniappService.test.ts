import { describe, expect, it } from 'vitest';
import type { AdbClient } from './adbClient.js';
import {
  APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH,
  YDOPEN_MINIAPP_ID,
  assertMiniappCliSuccess,
  probeAppGuardViaAdb,
  setAppGuardViaAdb,
} from './miniappService.js';

describe('miniappService', () => {
  it('validates miniapp_cli JSON return payloads accurately', () => {
    expect(YDOPEN_MINIAPP_ID).toBe('8009000000000002');
    expect(() =>
      assertMiniappCliSuccess('install log line\n{"appid":"8009000000000002","ret":0}\n'),
    ).not.toThrow();

    expect(() =>
      assertMiniappCliSuccess('{"appid":"8009000000000002","ret":-1,"msg":"bad cert"}'),
    ).toThrow(/ret=-1/);

    expect(() => assertMiniappCliSuccess('no json here')).toThrow(/未返回 JSON 状态/);
  });

  it('probes and toggles /userdata/.disable_app_whitelist_clean via ADB root shell', async () => {
    let flagExists = false;
    const executedCommands: string[] = [];
    const fakeAdb = {
      identity: async () => 'uid=0(root) gid=0(root)',
      shell: async (_serial: string, cmd: string) => {
        executedCommands.push(cmd);
        if (cmd.includes('if [ -f')) {
          return flagExists ? 'PRESENT\n' : 'ABSENT\n';
        }
        if (cmd.includes(`> ${APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH}`)) {
          flagExists = true;
          return '';
        }
        if (cmd.includes(`rm -f ${APP_WHITELIST_CLEAN_DISABLE_FLAG_PATH}`)) {
          flagExists = false;
          return '';
        }
        return '';
      },
    } as unknown as AdbClient;

    const initial = await probeAppGuardViaAdb(fakeAdb, 'SYNTHETIC0000001');
    expect(initial).toMatchObject({
      id: 'app-guard',
      enabled: false,
      active: false,
      state: 'stopped',
    });

    const enabled = await setAppGuardViaAdb(fakeAdb, 'SYNTHETIC0000001', true);
    expect(enabled).toMatchObject({
      id: 'app-guard',
      enabled: true,
      active: true,
      state: 'running',
    });

    const disabled = await setAppGuardViaAdb(fakeAdb, 'SYNTHETIC0000001', false);
    expect(disabled).toMatchObject({
      id: 'app-guard',
      enabled: false,
      active: false,
      state: 'stopped',
    });
    expect(executedCommands.length).toBeGreaterThanOrEqual(5);
  });
});
