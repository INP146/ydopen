import { describe, expect, it } from 'vitest';
import type { ServiceDefinition } from '../../../shared/ipc.js';
import {
  EMPTY_FORM,
  formatCommand,
  parseCommand,
  parseEnvironment,
  suggestId,
  toDefinition,
  toForm,
  usesShellSyntax,
} from './serviceForm.js';

describe('command text', () => {
  it('splits like a shell but expands nothing', () => {
    expect(parseCommand('  /bin/demo --port 8080\n -v ')).toEqual([
      '/bin/demo',
      '--port',
      '8080',
      '-v',
    ]);
    expect(parseCommand(`/bin/sh -c 'cd /x && ./run "a b"' "" $HOME`)).toEqual([
      '/bin/sh',
      '-c',
      'cd /x && ./run "a b"',
      '',
      '$HOME',
    ]);
    expect(parseCommand(String.raw`a\ b "c\"d\\e\n" 'f\g'`)).toEqual([
      'a b',
      String.raw`c"d\e\n`,
      String.raw`f\g`,
    ]);
    expect(() => parseCommand(`/bin/sh -c 'oops`)).toThrow('没有成对');
  });

  it('round-trips any arguments', () => {
    const args = ['/bin/demo', '', "it's", 'a b', '中文', '"', '\\', 'x\ny', '$HOME', '-o=1'];
    expect(parseCommand(formatCommand(args))).toEqual(args);
  });

  it('spots shell operators only when they would reach the program', () => {
    expect(usesShellSyntax(parseCommand('/bin/demo | tee log'))).toBe(true);
    expect(usesShellSyntax(parseCommand(`/bin/sh -c 'demo | tee log'`))).toBe(false);
  });
});

describe('environment text', () => {
  it('keeps everything after the first equals sign', () => {
    expect(parseEnvironment('A=1\r\n\n B =x=y z ')).toEqual({ A: '1', B: 'x=y z ' });
  });

  it('rejects lines it cannot represent', () => {
    for (const text of ['A', '=1', 'A=1\nA=2']) {
      expect(() => parseEnvironment(text), text).toThrow();
    }
  });
});

describe('form conversion', () => {
  it('round-trips a definition', () => {
    const definition: ServiceDefinition = {
      schema: 1,
      name: '示例',
      description: '说明',
      exec: ['/userdisk/apps/demo', 'a b'],
      workingDirectory: '/userdisk/apps',
      environment: { A: '1', B: 'x=y' },
      restart: 'always',
      stopTimeoutSec: 5,
    };
    expect(toDefinition(toForm(definition))).toEqual(definition);
  });

  it('leaves optional fields out and rejects a non-numeric timeout', () => {
    const form = { ...EMPTY_FORM, name: ' 示例 ', command: '/bin/demo' };
    expect(toDefinition(form)).toMatchObject({ name: '示例', workingDirectory: null });
    expect(() => toDefinition({ ...form, stopTimeoutSec: '1.5' })).toThrow();
  });
});

describe('suggestId', () => {
  it('derives a free id from the program', () => {
    const suggest = (command: string, taken: string[] = []) =>
      suggestId(parseCommand(command), taken);
    expect(suggest('/userdisk/apps/My_App.v2.sh --x')).toBe('my-app-v2');
    expect(suggest('/bin/sh /userdisk/run.sh')).toBe('run');
    expect(suggest('/bin/ssh', ['ssh', 'ssh-2'])).toBe('ssh-3');
    expect(suggest('')).toBe('');
    expect(suggest('/userdisk/中文')).toBe('');
  });
});
