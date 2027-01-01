import { describe, expect, it } from 'vitest';
import type { AppSnapshot, ServiceSummary } from '../../../shared/ipc.js';
import {
  canDelete,
  confirmationFor,
  describeFacts,
  findService,
  logSourceForService,
} from './serviceModel.js';

function service(id: string, enabled = true): ServiceSummary {
  return {
    id,
    kind: 'builtin',
    name: id,
    description: '',
    enabled,
    active: true,
    state: 'running',
    pid: null,
    uptimeSec: null,
    detail: null,
    lastError: null,
    restarts: 0,
    lastExit: null,
    needsRestart: false,
  };
}

function snapshot(transport: 'usb' | 'wireless', services: ServiceSummary[]): AppSnapshot {
  return { connection: { transport }, agent: { services } } as unknown as AppSnapshot;
}

describe('confirmationFor', () => {
  it('only asks before stopping the service that carries the current connection', () => {
    const [ssh, adb] = [service('ssh'), service('usb-adb')];
    const usb = snapshot('usb', [ssh, adb]);
    const wireless = snapshot('wireless', [ssh, adb]);

    expect(confirmationFor(adb, 'stop', usb)).not.toBeNull();
    expect(confirmationFor(ssh, 'stop', usb)).toBeNull();
    expect(confirmationFor(ssh, 'stop', wireless)).not.toBeNull();
    expect(confirmationFor(adb, 'stop', wireless)).toBeNull();
    expect(confirmationFor(adb, 'restart', usb)).toBeNull();
  });

  it('asks before the last remote channel loses autostart', () => {
    const ssh = service('ssh');
    expect(
      confirmationFor(ssh, 'disable', snapshot('usb', [ssh, service('usb-adb', true)])),
    ).toBeNull();
    expect(
      confirmationFor(ssh, 'disable', snapshot('usb', [ssh, service('usb-adb', false)])),
    ).not.toBeNull();

    const guard = service('app-guard');
    expect(
      confirmationFor(guard, 'disable', snapshot('usb', [guard, service('ssh', false)])),
    ).toBeNull();
  });
});

describe('custom services', () => {
  const custom = { ...service('demo'), kind: 'custom' as const };

  it('can only be deleted once fully stopped', () => {
    const stopped = { ...custom, active: false };
    expect(canDelete({ ...stopped, state: 'stopped' })).toBe(true);
    expect(canDelete({ ...stopped, state: 'failed' })).toBe(true);
    expect(canDelete({ ...stopped, state: 'stopping' })).toBe(false);
    expect(canDelete({ ...custom, state: 'backoff' })).toBe(false);
    expect(canDelete({ ...service('ssh'), active: false, state: 'stopped' })).toBe(false);
  });

  it('shows the last exit only when nothing else explains it', () => {
    const exited = { ...custom, restarts: 2, lastExit: { reason: '退出码 1', at: 1 } };
    expect(describeFacts(exited)).toBe('自动重启 2 次 · 上次运行：退出码 1');
    expect(describeFacts({ ...exited, lastError: '退出码 1' })).toBe('自动重启 2 次');
    expect(describeFacts({ ...exited, pid: 42 })).toBe('PID 42 · 自动重启 2 次');
  });
});

describe('findService', () => {
  it('returns null for an unknown service', () => {
    expect(findService(snapshot('usb', [service('ssh')]), 'demo')).toBeNull();
  });
});

describe('logSourceForService', () => {
  it('maps ssh, usb-adb, and custom services to their device log sources', () => {
    expect(logSourceForService(service('ssh'))).toBe('sshd');
    expect(logSourceForService(service('usb-adb'))).toBe('adbd');
    expect(logSourceForService(service('app-guard'))).toBeNull();
    expect(logSourceForService({ ...service('demo'), kind: 'custom' })).toBe('service:demo');
  });
});
