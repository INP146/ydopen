import { describe, expect, it } from 'vitest';
import type { AppSnapshot, ServiceSummary } from '../../../shared/ipc.js';
import { confirmationFor, findService } from './serviceModel.js';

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

describe('findService', () => {
  it('returns null for an unknown service', () => {
    expect(findService(snapshot('usb', [service('ssh')]), 'demo')).toBeNull();
  });
});
