import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';

const { utils: ssh2Utils } = ssh2;
import {
  SSH_TUNNEL_AUTHORIZED_OPTIONS,
  SSH_TUNNEL_KEY_FILE,
  SSH_TUNNEL_PUB_FILE,
  buildRestrictedTunnelAuthorizedKeyLine,
  encodeEd25519PublicKeyToOpenSsh,
  ensureTunnelKeyPair,
  normalizeOpenSshPublicKey,
  verifyPinnedSshHostKey,
} from './sshTunnelService.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('sshTunnelService', () => {
  it('generates and persists a dedicated Ed25519 tunnel key pair parseable by ssh2', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-ssh-tunnel-test-'));
    tempDirs.push(dir);

    const first = ensureTunnelKeyPair(dir);
    expect(first.privateKeyPem).toContain('BEGIN OPENSSH PRIVATE KEY');
    const parsed = ssh2Utils.parseKey(first.privateKeyPem);
    expect(parsed instanceof Error).toBe(false);
    expect(first.publicKeyLine).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+ ydopen-tunnel@/);
    expect(first.authorizedKeyLine).toBe(
      `${SSH_TUNNEL_AUTHORIZED_OPTIONS} ${first.publicKeyLine}`,
    );

    // Subsequent calls reuse the persisted key pair verbatim.
    const second = ensureTunnelKeyPair(dir);
    expect(second.privateKeyPem).toBe(first.privateKeyPem);
    expect(second.publicKeyLine).toBe(first.publicKeyLine);
    expect(buildRestrictedTunnelAuthorizedKeyLine(first.authorizedKeyLine)).toBe(
      first.authorizedKeyLine,
    );
  });

  it('losslessly upgrades legacy PKCS#8 Ed25519 keys to OpenSSH format without changing the public key', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-ssh-tunnel-upgrade-'));
    tempDirs.push(dir);

    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const pkcs8Pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const pubLine = encodeEd25519PublicKeyToOpenSsh(publicKey, 'ydopen-tunnel@legacy');
    fs.writeFileSync(path.join(dir, SSH_TUNNEL_KEY_FILE), pkcs8Pem, 'utf8');
    fs.writeFileSync(path.join(dir, SSH_TUNNEL_PUB_FILE), `${pubLine}\n`, 'utf8');

    const upgraded = ensureTunnelKeyPair(dir);
    expect(upgraded.publicKeyLine).toBe(pubLine);
    expect(upgraded.privateKeyPem).toContain('BEGIN OPENSSH PRIVATE KEY');
    const parsed = ssh2Utils.parseKey(upgraded.privateKeyPem);
    expect(parsed instanceof Error).toBe(false);
    if (!(parsed instanceof Error) && !Array.isArray(parsed)) {
      const expectedBlob = pubLine.split(' ')[1]!;
      expect(parsed.getPublicSSH().toString('base64')).toBe(expectedBlob);
    }
  });

  it('verifies pinned OpenSSH host public keys in constant time and rejects mismatches', () => {
    const pairA = crypto.generateKeyPairSync('ed25519');
    const pairB = crypto.generateKeyPairSync('ed25519');
    const pubA = encodeEd25519PublicKeyToOpenSsh(pairA.publicKey, 'root@device');
    const pubB = encodeEd25519PublicKeyToOpenSsh(pairB.publicKey, 'root@other');

    const normalizedA = normalizeOpenSshPublicKey(pubA);
    expect(normalizedA).toBeTruthy();
    const rawWireA = Buffer.from(normalizedA!.split(' ')[1]!, 'base64');

    expect(verifyPinnedSshHostKey(rawWireA, pubA)).toBe(true);
    expect(verifyPinnedSshHostKey(rawWireA, pubB)).toBe(false);
    expect(verifyPinnedSshHostKey(Buffer.from('invalid'), pubA)).toBe(false);
    expect(verifyPinnedSshHostKey(rawWireA, 'not-a-key')).toBe(false);
  });
});
