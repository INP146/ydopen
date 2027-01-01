import { describe, expect, it } from 'vitest';
import {
  MASKED_IPV4,
  MASKED_IPV6,
  MASKED_MAC,
  MASKED_SERIAL,
  maskBackupId,
  maskFingerprint,
  maskIp,
  maskLogText,
  maskPath,
  maskSerial,
  maskSshCommand,
  maskSshComment,
  maskSshKeyPreview,
  maskSsid,
} from './privacy.js';

describe('privacy redaction helpers', () => {
  it('returns original text when disabled', () => {
    expect(maskSerial('DEMO12345678', false)).toBe('DEMO12345678');
    expect(maskIp('192.168.10.25', false)).toBe('192.168.10.25');
    expect(maskSshCommand('ssh root@192.168.10.25', false)).toBe(
      'ssh root@192.168.10.25',
    );
    expect(maskSsid('MyHomeWifi', false)).toBe('MyHomeWifi');
    expect(maskPath('/Users/alice/.ydopen', false)).toBe('/Users/alice/.ydopen');
    expect(maskLogText('client 10.0.0.8 connected', false)).toBe(
      'client 10.0.0.8 connected',
    );
  });

  it('masks serials, IPs, SSH commands and SSIDs when enabled', () => {
    expect(maskSerial('DEMO12345678', true)).toBe(MASKED_SERIAL);
    expect(maskIp('192.168.10.25', true)).toBe(MASKED_IPV4);
    expect(maskIp('fe80::1234:abcd', true)).toBe(MASKED_IPV6);
    expect(maskSshCommand('ssh -p 2222 root@192.168.10.25', true)).toBe(
      `ssh -p 2222 root@${MASKED_IPV4}`,
    );
    expect(maskSsid('MyHomeWifi', true)).toBe('••••••••');
    expect(maskSsid('OfficeNet', true)).toBe('••••••••');
    expect(maskSsid('HiddenNet', true)).toBe('••••••••');
  });

  it('masks host usernames and known serials in paths and backup IDs', () => {
    expect(maskPath('/Users/alice/.ydopen/backups', true)).toBe(
      '/Users/•••/.ydopen/backups',
    );
    expect(
      maskPath('/Users/alice/Projects/YD-DictPen/.dev/home/backups', true),
    ).toBe('/Users/•••/Projects/YD-DictPen/.dev/home/backups');
    expect(
      maskPath(
        '/Users/alice/Projects/YD-DictPen/.dev/home/tools/platform-tools/adb',
        true,
      ),
    ).toBe('/Users/•••/Projects/YD-DictPen/.dev/home/tools/platform-tools/adb');
    expect(maskPath('/home/bob/.ydopen/config.json', true)).toBe(
      '/home/•••/.ydopen/config.json',
    );
    expect(maskPath('C:\\Users\\carol\\.ydopen', true)).toBe(
      'C:\\Users\\•••\\.ydopen',
    );
    expect(
      maskPath(
        '/Users/alice/.ydopen/backups/20260401-120000-SYNTH9988',
        true,
        ['SYNTH9988'],
      ),
    ).toBe(`/Users/•••/.ydopen/backups/20260401-120000-${MASKED_SERIAL}`);
    expect(maskBackupId('20260401-120000-ABCD1234EF', true)).toBe(
      `20260401-120000-${MASKED_SERIAL}`,
    );
  });

  it('masks SSH key metadata and fingerprints', () => {
    expect(maskSshKeyPreview('AAAAC3NzaC1...xyz', true)).toBe('••••••…••••••');
    expect(maskSshComment('alice@macbook.local', true)).toBe('•••@•••');
    expect(maskSshComment('', true)).toBe('');
    expect(maskFingerprint('SHA256:abcdef1234567890', true)).toBe(
      'SHA256:••••••••••••••••',
    );
  });

  it('masks non-loopback IPv4, MAC addresses and known serials in logs', () => {
    const raw =
      'listening on 127.0.0.1:19461; peer 192.168.1.42 mac aa:bb:cc:dd:ee:ff sn SYNTH9988 mask 255.255.255.0';
    const masked = maskLogText(raw, true, ['SYNTH9988']);
    expect(masked).toBe(
      `listening on 127.0.0.1:19461; peer ${MASKED_IPV4} mac ${MASKED_MAC} sn ${MASKED_SERIAL} mask 255.255.255.0`,
    );
  });
});
