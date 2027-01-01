import { describe, expect, it } from 'vitest';
import {
  adbExecutableName,
  buildAdbEnv,
  validatePlatformToolsZipEntryPath,
} from './adbProvisioner.js';
import {
  parseAdbDevicesOutput,
  unwrapRemoteShellOutput,
  wrapRemoteShellCommand,
} from './adbClient.js';

describe('adbProvisioner & adbClient helpers', () => {
  it('sets ADB_LIBUSB=1 automatically on macOS unless explicitly overridden', () => {
    expect(buildAdbEnv({}, 'darwin').ADB_LIBUSB).toBe('1');
    expect(buildAdbEnv({ ADB_LIBUSB: '0' }, 'darwin').ADB_LIBUSB).toBe('0');
    expect(buildAdbEnv({}, 'linux').ADB_LIBUSB).toBeUndefined();
    expect(adbExecutableName('win32')).toBe('adb.exe');
    expect(adbExecutableName('darwin')).toBe('adb');
  });

  it('guards zip extraction against zip-slip and unexpected root prefixes', () => {
    expect(validatePlatformToolsZipEntryPath('platform-tools/adb')).toBe('platform-tools/adb');
    expect(() => validatePlatformToolsZipEntryPath('../evil')).toThrow();
    expect(() => validatePlatformToolsZipEntryPath('platform-tools/../../evil')).toThrow();
    expect(() => validatePlatformToolsZipEntryPath('/platform-tools/adb')).toThrow();
    expect(() => validatePlatformToolsZipEntryPath('other-dir/adb')).toThrow();
    expect(() => validatePlatformToolsZipEntryPath('platform-tools\\adb.exe')).toThrow();
  });

  it('parses adb devices -l output accurately using synthetic serials', () => {
    const sample = [
      'List of devices attached',
      '* daemon started successfully',
      'SYNTHETIC0000001       device usb:0-0 product:occam model:Nexus_4 device:mako transport_id:1',
      'SYNTHETIC0000002       unauthorized usb:0-1 transport_id:2',
      '',
    ].join('\n');

    const parsed = parseAdbDevicesOutput(sample);
    expect(parsed).toEqual([
      {
        serial: 'SYNTHETIC0000001',
        state: 'device',
        usb: '0-0',
        product: 'occam',
        model: 'Nexus_4',
        device: 'mako',
        transportId: '1',
      },
      {
        serial: 'SYNTHETIC0000002',
        state: 'unauthorized',
        usb: '0-1',
        product: undefined,
        model: undefined,
        device: undefined,
        transportId: '2',
      },
    ]);
  });

  it('wraps and unwraps remote shell exit codes over legacy PTY output', () => {
    expect(wrapRemoteShellCommand('id')).toContain('__YDOPEN_EXIT__:');
    expect(unwrapRemoteShellOutput('uid=0(root)\r\n\r\n__YDOPEN_EXIT__:0\r\n')).toEqual({
      stdout: 'uid=0(root)\n',
      exitCode: 0,
    });
    expect(unwrapRemoteShellOutput('boom\r\n__YDOPEN_EXIT__:42\r\n')).toEqual({
      stdout: 'boom',
      exitCode: 42,
    });
    expect(() => unwrapRemoteShellOutput('truncated output without marker')).toThrow();
  });
});
