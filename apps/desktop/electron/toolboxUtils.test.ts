import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAppleScriptTerminalCommand,
  parsePngDimensions,
  parseSshPublicKeyLine,
  scanLocalSshPublicKeys,
  validateSshTarget,
} from './toolboxUtils.js';

const SYNTHETIC_ED25519 =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILM+syntheticKeyMaterialForVitestOnly00001 dev@host';
const SYNTHETIC_RSA =
  'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQDSyntheticRsaMaterialForVitestOnly00002 laptop@work';

describe('toolboxUtils', () => {
  it('parses valid SSH public keys and rejects malformed or multi-line keys', () => {
    const parsed = parseSshPublicKeyLine(`  ${SYNTHETIC_ED25519}  `);
    expect(parsed.keyType).toBe('ssh-ed25519');
    expect(parsed.comment).toBe('dev@host');
    expect(parsed.keyPreview).toContain('…');

    expect(() => parseSshPublicKeyLine('')).toThrow();
    expect(() => parseSshPublicKeyLine('ssh-dss AAAA1234')).toThrow();
    expect(() => parseSshPublicKeyLine(`${SYNTHETIC_ED25519}\n${SYNTHETIC_RSA}`)).toThrow();
  });

  it('scans only *.pub files in ~/.ssh in preferred algorithm order and ignores private keys', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-sshscan-'));
    try {
      // Private key must never be returned even if formatted similarly
      fs.writeFileSync(path.join(tmpDir, 'id_ed25519'), SYNTHETIC_ED25519, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'id_rsa.pub'), `${SYNTHETIC_RSA}\n`, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'id_ed25519.pub'), `${SYNTHETIC_ED25519}\n`, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'broken.pub'), 'not-a-valid-key\n', 'utf8');

      const found = scanLocalSshPublicKeys(tmpDir);
      expect(found.map((k) => k.fileName)).toEqual(['id_ed25519.pub', 'id_rsa.pub']);
      expect(found[0]?.keyType).toBe('ssh-ed25519');
      expect(found[1]?.keyType).toBe('ssh-rsa');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses PNG IHDR dimensions accurately', () => {
    const pngHeader = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHeader, 0);
    pngHeader.writeUInt32BE(13, 8);
    pngHeader.write('IHDR', 12, 'ascii');
    pngHeader.writeUInt32BE(936, 16);
    pngHeader.writeUInt32BE(280, 20);

    expect(parsePngDimensions(pngHeader)).toEqual({ width: 936, height: 280 });
    expect(() => parsePngDimensions(Buffer.from('not-a-png'))).toThrow();
  });

  it('validates SSH target host/port strictly against command injection', () => {
    expect(validateSshTarget('192.0.2.42', 22)).toEqual({
      host: '192.0.2.42',
      port: 22,
      command: 'ssh root@192.0.2.42',
    });
    expect(validateSshTarget('dictpen.local', 2222)).toEqual({
      host: 'dictpen.local',
      port: 2222,
      command: 'ssh -p 2222 root@dictpen.local',
    });

    expect(() => validateSshTarget('-oProxyCommand=evil', 22)).toThrow();
    expect(() => validateSshTarget('192.0.2.1; rm -rf /', 22)).toThrow();
    expect(() => validateSshTarget('192.0.2.1', 70000)).toThrow();

    const script = buildAppleScriptTerminalCommand('ssh root@192.0.2.42');
    expect(script).toContain('do script "ssh root@192.0.2.42"');
  });
});
