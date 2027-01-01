import { describe, expect, it } from 'vitest';
import type { PairedWirelessDevice } from '../shared/ipc.js';
import {
  WIRELESS_BEACON_SERVICE_TAG,
  WIRELESS_BEACON_TTL_MS,
  matchDiscoveredDevices,
  parseWirelessBeaconPacket,
} from './wirelessDiscovery.js';

const SAMPLE_HOST_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISyntheticHostKeyMaterialForBeaconTest001';

describe('wirelessDiscovery', () => {
  it('parses valid UDP beacon packets and rejects malformed or unrelated payloads', () => {
    const valid = JSON.stringify({
      v: 1,
      service: WIRELESS_BEACON_SERVICE_TAG,
      sshPort: 22,
      hostKeyPublic: `${SAMPLE_HOST_KEY} root@device`,
      model: 'cvitek,cv181x',
      osVersion: '4.61.0',
    });

    const parsed = parseWirelessBeaconPacket(valid, '192.0.2.44', 1000);
    expect(parsed).toEqual({
      ip: '192.0.2.44',
      sshPort: 22,
      hostKeyPublic: SAMPLE_HOST_KEY,
      model: 'cvitek,cv181x',
      osVersion: '4.61.0',
      seenAtMs: 1000,
    });

    expect(parseWirelessBeaconPacket('not-json', '192.0.2.44', 1000)).toBeNull();
    expect(
      parseWirelessBeaconPacket(JSON.stringify({ v: 1, service: 'other' }), '192.0.2.44', 1000),
    ).toBeNull();
    expect(
      parseWirelessBeaconPacket(
        JSON.stringify({ v: 1, service: WIRELESS_BEACON_SERVICE_TAG, hostKeyPublic: 'short' }),
        '192.0.2.44',
        1000,
      ),
    ).toBeNull();
  });

  it('matches active beacons against paired wireless devices and drops expired entries', () => {
    const paired: PairedWirelessDevice[] = [
      {
        id: 'SYNTHETIC0000001',
        label: 'Youdao X8',
        lastIps: ['192.0.2.10'],
        port: 22,
        hostKeyPublic: SAMPLE_HOST_KEY,
        hostKeyFingerprint: '256 SHA256:synthetic',
        pairedAt: '2026-01-01T00:00:00.000Z',
        lastConnectedAt: null,
      },
    ];
    const fresh = parseWirelessBeaconPacket(
      JSON.stringify({
        v: 1,
        service: WIRELESS_BEACON_SERVICE_TAG,
        sshPort: 22,
        hostKeyPublic: SAMPLE_HOST_KEY,
        model: 'cvitek,cv181x',
        osVersion: '4.61.0',
      }),
      '192.0.2.88',
      100_000,
    )!;
    const stale = parseWirelessBeaconPacket(
      JSON.stringify({
        v: 1,
        service: WIRELESS_BEACON_SERVICE_TAG,
        sshPort: 22,
        hostKeyPublic:
          'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISyntheticHostKeyMaterialForBeaconTest002',
      }),
      '192.0.2.99',
      100_000 - WIRELESS_BEACON_TTL_MS - 1,
    )!;

    const matched = matchDiscoveredDevices([fresh, stale], paired, 100_000);
    expect(matched).toHaveLength(1);
    expect(matched[0]?.ip).toBe('192.0.2.88');
    expect(matched[0]?.pairedDeviceId).toBe('SYNTHETIC0000001');
  });
});
