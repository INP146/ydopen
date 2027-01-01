import dgram from 'node:dgram';
import type { DiscoveredWirelessDevice, PairedWirelessDevice } from '../shared/ipc.js';
import { normalizeOpenSshPublicKey } from './sshTunnelService.js';

export const WIRELESS_BEACON_UDP_PORT = 19462;
export const WIRELESS_BEACON_SERVICE_TAG = 'ydopen-ssh';
export const WIRELESS_BEACON_TTL_MS = 45_000;

export interface ParsedWirelessBeacon {
  ip: string;
  sshPort: number;
  hostKeyPublic: string;
  model: string | null;
  osVersion: string | null;
  seenAtMs: number;
}

export function parseWirelessBeaconPacket(
  raw: Buffer | string,
  senderIp: string,
  nowMs = Date.now(),
): ParsedWirelessBeacon | null {
  const cleanIp = senderIp.trim();
  if (!cleanIp) return null;

  let parsed: unknown;
  try {
    const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
    if (text.length > 2048) return null;
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1 || obj.service !== WIRELESS_BEACON_SERVICE_TAG) {
    return null;
  }
  const sshPort =
    typeof obj.sshPort === 'number' &&
    Number.isInteger(obj.sshPort) &&
    obj.sshPort >= 1 &&
    obj.sshPort <= 65535
      ? obj.sshPort
      : 22;
  const hostKeyPublic =
    typeof obj.hostKeyPublic === 'string'
      ? normalizeOpenSshPublicKey(obj.hostKeyPublic)
      : null;
  if (!hostKeyPublic) {
    return null;
  }

  const model =
    typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null;
  const osVersion =
    typeof obj.osVersion === 'string' && obj.osVersion.trim() ? obj.osVersion.trim() : null;

  return {
    ip: cleanIp,
    sshPort,
    hostKeyPublic,
    model,
    osVersion,
    seenAtMs: nowMs,
  };
}

export function matchDiscoveredDevices(
  beacons: Iterable<ParsedWirelessBeacon>,
  pairedDevices: PairedWirelessDevice[],
  nowMs = Date.now(),
  ttlMs = WIRELESS_BEACON_TTL_MS,
): DiscoveredWirelessDevice[] {
  const pairedByHostKey = new Map<string, string>();
  for (const dev of pairedDevices) {
    const norm = normalizeOpenSshPublicKey(dev.hostKeyPublic);
    if (norm) {
      pairedByHostKey.set(norm, dev.id);
    }
  }

  const result: DiscoveredWirelessDevice[] = [];
  for (const b of beacons) {
    if (nowMs - b.seenAtMs > ttlMs) continue;
    result.push({
      ip: b.ip,
      sshPort: b.sshPort,
      hostKeyPublic: b.hostKeyPublic,
      model: b.model,
      osVersion: b.osVersion,
      lastSeenAt: new Date(b.seenAtMs).toISOString(),
      pairedDeviceId: pairedByHostKey.get(b.hostKeyPublic) ?? null,
    });
  }
  result.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  return result;
}

/**
 * Passive LAN UDP listener for `ydopen-agent` SSH discovery beacons (port 19462).
 * Fails silently if the port cannot be bound so it never blocks desktop startup.
 */
export class WirelessDiscoveryListener {
  private readonly port: number;
  private socket: dgram.Socket | null = null;
  private readonly seenByHostKey = new Map<string, ParsedWirelessBeacon>();

  constructor(port = WIRELESS_BEACON_UDP_PORT) {
    this.port = port;
  }

  start(): void {
    if (this.socket) return;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('message', (msg, rinfo) => {
      const beacon = parseWirelessBeaconPacket(msg, rinfo.address, Date.now());
      if (beacon) {
        this.seenByHostKey.set(beacon.hostKeyPublic, beacon);
      }
    });
    sock.on('error', () => {
      try {
        sock.close();
      } catch {
        // ignore
      }
      if (this.socket === sock) {
        this.socket = null;
      }
    });
    try {
      sock.bind(this.port, '0.0.0.0', () => {
        try {
          sock.unref();
        } catch {
          // ignore
        }
      });
      this.socket = sock;
    } catch {
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
  }

  listActive(pairedDevices: PairedWirelessDevice[], nowMs = Date.now()): DiscoveredWirelessDevice[] {
    for (const [key, item] of this.seenByHostKey.entries()) {
      if (nowMs - item.seenAtMs > WIRELESS_BEACON_TTL_MS) {
        this.seenByHostKey.delete(key);
      }
    }
    return matchDiscoveredDevices(this.seenByHostKey.values(), pairedDevices, nowMs);
  }

  close(): void {
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
    this.seenByHostKey.clear();
  }
}
