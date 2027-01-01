import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ssh2, { type Client as SshClientType, type ClientChannel } from 'ssh2';

const { Client: SshClient, utils: ssh2Utils } = ssh2;

export const SSH_TUNNEL_KEY_FILE = 'tunnel_ed25519';
export const SSH_TUNNEL_PUB_FILE = 'tunnel_ed25519.pub';
export const SSH_TUNNEL_AUTHORIZED_OPTIONS =
  'restrict,port-forwarding,permitopen="127.0.0.1:19461",command="/bin/false"';

export interface TunnelKeyPair {
  privateKeyPath: string;
  publicKeyPath: string;
  privateKeyPem: string;
  publicKeyLine: string;
  authorizedKeyLine: string;
}

/**
 * Encodes an Ed25519 `KeyObject` public key into standard OpenSSH wire format
 * (`ssh-ed25519 <base64>`).
 */
export function encodeEd25519PublicKeyToOpenSsh(
  publicKey: crypto.KeyObject,
  comment?: string,
): string {
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  // RFC 8410 Ed25519 SubjectPublicKeyInfo is 44 bytes; the trailing 32 bytes are the raw public key.
  if (spki.length !== 44) {
    throw new Error(`意外的 Ed25519 SPKI 公钥长度：${spki.length}`);
  }
  const rawPub = spki.subarray(spki.length - 32);
  const typeBuf = Buffer.from('ssh-ed25519', 'ascii');
  const wire = Buffer.alloc(4 + typeBuf.length + 4 + rawPub.length);
  wire.writeUInt32BE(typeBuf.length, 0);
  typeBuf.copy(wire, 4);
  wire.writeUInt32BE(rawPub.length, 4 + typeBuf.length);
  rawPub.copy(wire, 4 + typeBuf.length + 4);
  const core = `ssh-ed25519 ${wire.toString('base64')}`;
  const cleanComment = comment?.replace(/[\r\n]+/g, ' ').trim();
  return cleanComment ? `${core} ${cleanComment}` : core;
}

export function buildRestrictedTunnelAuthorizedKeyLine(publicKeyLine: string): string {
  const trimmed = publicKeyLine.trim();
  if (!trimmed) {
    throw new Error('隧道公钥不能为空');
  }
  if (trimmed.startsWith(`${SSH_TUNNEL_AUTHORIZED_OPTIONS} `)) {
    return trimmed;
  }
  return `${SSH_TUNNEL_AUTHORIZED_OPTIONS} ${trimmed}`;
}

export function normalizeOpenSshPublicKey(raw: string): string | null {
  const parts = raw.trim().split(/\s+/);
  if (parts.length < 2) {
    return null;
  }
  const [keyType, blob] = parts;
  if (!keyType || !blob || blob.length < 32) {
    return null;
  }
  return `${keyType} ${blob}`;
}

/**
 * Verifies the SSH server's presented raw host key buffer against the pinned OpenSSH
 * public key (`<type> <base64>`) captured over USB during pairing.
 */
export function verifyPinnedSshHostKey(
  presentedKey: Buffer | string,
  expectedPublicKey: string,
): boolean {
  const normalized = normalizeOpenSshPublicKey(expectedPublicKey);
  if (!normalized) {
    return false;
  }
  const expectedBlob = normalized.split(' ')[1];
  if (!expectedBlob) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedBlob, 'base64');
  const presentedBuf = Buffer.isBuffer(presentedKey)
    ? presentedKey
    : Buffer.from(presentedKey, 'hex');
  if (expectedBuf.length === 0 || expectedBuf.length !== presentedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, presentedBuf);
}

function encodeSshString(data: Buffer | string): Buffer {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const out = Buffer.alloc(4 + buf.length);
  out.writeUInt32BE(buf.length, 0);
  buf.copy(out, 4);
  return out;
}

/**
 * Losslessly upgrades a Node PKCS#8 Ed25519 private key PEM (`BEGIN PRIVATE KEY`)
 * into OpenSSH `openssh-key-v1` format (`BEGIN OPENSSH PRIVATE KEY`) required by `ssh2`,
 * preserving the exact same key pair so already-paired devices do not need re-pairing.
 */
export function convertEd25519Pkcs8ToOpenSsh(pkcs8Pem: string, comment = ''): string {
  const privObj = crypto.createPrivateKey(pkcs8Pem);
  const pubObj = crypto.createPublicKey(privObj);
  const pkcs8Der = privObj.export({ format: 'der', type: 'pkcs8' });
  const spkiDer = pubObj.export({ format: 'der', type: 'spki' });
  // RFC 8410: Ed25519 PKCS#8 DER ends with the 32-byte private seed; SPKI ends with 32-byte pubkey.
  if (pkcs8Der.length < 32 || spkiDer.length !== 44) {
    throw new Error('无法识别的 Ed25519 PKCS#8 密钥格式');
  }
  const seed = pkcs8Der.subarray(pkcs8Der.length - 32);
  const rawPub = spkiDer.subarray(spkiDer.length - 32);
  const pubKeyBlob = Buffer.concat([encodeSshString('ssh-ed25519'), encodeSshString(rawPub)]);

  const checkInt = crypto.randomBytes(4);
  const privSectionUnpadded = Buffer.concat([
    checkInt,
    checkInt,
    encodeSshString('ssh-ed25519'),
    encodeSshString(rawPub),
    encodeSshString(Buffer.concat([seed, rawPub])),
    encodeSshString(comment),
  ]);
  const padLen = (8 - (privSectionUnpadded.length % 8)) % 8;
  const padding = Buffer.alloc(padLen);
  for (let i = 0; i < padLen; i += 1) {
    padding[i] = i + 1;
  }
  const privSection = Buffer.concat([privSectionUnpadded, padding]);

  const keyCount = Buffer.alloc(4);
  keyCount.writeUInt32BE(1, 0);
  const payload = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'ascii'),
    encodeSshString('none'),
    encodeSshString('none'),
    encodeSshString(Buffer.alloc(0)),
    keyCount,
    encodeSshString(pubKeyBlob),
    encodeSshString(privSection),
  ]);

  const b64 = payload.toString('base64');
  const lines = b64.match(/.{1,70}/g) ?? [];
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

function isSsh2ParseablePrivateKey(privateKeyPem: string): boolean {
  const parsed = ssh2Utils.parseKey(privateKeyPem);
  return !(parsed instanceof Error);
}

/**
 * Ensures a dedicated Ed25519 key pair exists under `$YDOPEN_HOME/ssh/`.
 * Never reads or modifies the user's `~/.ssh/` directory.
 */
export function ensureTunnelKeyPair(sshDir: string): TunnelKeyPair {
  fs.mkdirSync(sshDir, { recursive: true });
  try {
    fs.chmodSync(sshDir, 0o700);
  } catch {
    // Ignore chmod failures on non-POSIX filesystems (Windows).
  }

  const privateKeyPath = path.join(sshDir, SSH_TUNNEL_KEY_FILE);
  const publicKeyPath = path.join(sshDir, SSH_TUNNEL_PUB_FILE);

  if (fs.existsSync(privateKeyPath) && fs.existsSync(publicKeyPath)) {
    const rawPrivateKey = fs.readFileSync(privateKeyPath, 'utf8').trim();
    const publicKeyLine = fs.readFileSync(publicKeyPath, 'utf8').trim();
    if (normalizeOpenSshPublicKey(publicKeyLine)) {
      if (isSsh2ParseablePrivateKey(rawPrivateKey)) {
        return {
          privateKeyPath,
          publicKeyPath,
          privateKeyPem: `${rawPrivateKey}\n`,
          publicKeyLine,
          authorizedKeyLine: buildRestrictedTunnelAuthorizedKeyLine(publicKeyLine),
        };
      }
      if (rawPrivateKey.includes('BEGIN PRIVATE KEY')) {
        const comment = publicKeyLine.split(/\s+/).slice(2).join(' ');
        const upgradedPem = convertEd25519Pkcs8ToOpenSsh(rawPrivateKey, comment);
        if (isSsh2ParseablePrivateKey(upgradedPem)) {
          const tmpPriv = `${privateKeyPath}.tmp-${process.pid}-${Date.now()}`;
          fs.writeFileSync(tmpPriv, upgradedPem, { encoding: 'utf8', mode: 0o600 });
          fs.renameSync(tmpPriv, privateKeyPath);
          try {
            fs.chmodSync(privateKeyPath, 0o600);
          } catch {
            // Ignore on Windows.
          }
          return {
            privateKeyPath,
            publicKeyPath,
            privateKeyPem: upgradedPem,
            publicKeyLine,
            authorizedKeyLine: buildRestrictedTunnelAuthorizedKeyLine(publicKeyLine),
          };
        }
      }
    }
  }

  const hostTag = os.hostname().replace(/[^a-zA-Z0-9._-]/g, '') || 'desktop';
  const generated = ssh2Utils.generateKeyPairSync('ed25519', {
    comment: `ydopen-tunnel@${hostTag}`,
  });
  const privateKeyPem = generated.private.endsWith('\n')
    ? generated.private
    : `${generated.private}\n`;
  const publicKeyLine = generated.public.trim();

  const tmpPriv = `${privateKeyPath}.tmp-${process.pid}-${Date.now()}`;
  const tmpPub = `${publicKeyPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPriv, privateKeyPem, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(tmpPub, `${publicKeyLine}\n`, { encoding: 'utf8', mode: 0o644 });
  fs.renameSync(tmpPriv, privateKeyPath);
  fs.renameSync(tmpPub, publicKeyPath);
  try {
    fs.chmodSync(privateKeyPath, 0o600);
  } catch {
    // Ignore on Windows.
  }

  return {
    privateKeyPath,
    publicKeyPath,
    privateKeyPem,
    publicKeyLine,
    authorizedKeyLine: buildRestrictedTunnelAuthorizedKeyLine(publicKeyLine),
  };
}

export interface OpenSshForwardTunnelOptions {
  host: string;
  port: number;
  remoteHost?: string;
  remotePort: number;
  privateKeyPem: string;
  expectedHostKeyPublic: string;
  connectTimeoutMs?: number;
  keepaliveIntervalMs?: number;
  keepaliveCountMax?: number;
  onDisconnect?: (reason?: string) => void;
}

export class SshLocalForwardTunnel {
  readonly host: string;
  readonly port: number;
  readonly localPort: number;

  private readonly sshClient: SshClientType;
  private readonly server: net.Server;
  private readonly activeSockets = new Set<net.Socket>();
  private readonly activeChannels = new Set<ClientChannel>();
  private closed = false;

  private constructor(
    host: string,
    port: number,
    localPort: number,
    sshClient: SshClientType,
    server: net.Server,
    onDisconnect?: (reason?: string) => void,
  ) {
    this.host = host;
    this.port = port;
    this.localPort = localPort;
    this.sshClient = sshClient;
    this.server = server;

    const handleDrop = (reason?: string) => {
      if (this.closed) return;
      this.closed = true;
      this.teardownSocketsAndServer();
      onDisconnect?.(reason);
    };

    sshClient.on('close', () => handleDrop('SSH 隧道已关闭'));
    sshClient.on('end', () => handleDrop('SSH 服务端断开了连接'));
    sshClient.on('error', (err) => handleDrop(err.message || 'SSH 隧道发生网络错误'));
  }

  isAlive(): boolean {
    return !this.closed;
  }

  private teardownSocketsAndServer(): void {
    for (const sock of this.activeSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.activeSockets.clear();
    for (const ch of this.activeChannels) {
      try {
        ch.close();
      } catch {
        // ignore
      }
    }
    this.activeChannels.clear();
    try {
      this.server.close();
    } catch {
      // ignore
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.teardownSocketsAndServer();
    try {
      this.sshClient.end();
    } catch {
      // ignore
    }
  }

  static async open(options: OpenSshForwardTunnelOptions): Promise<SshLocalForwardTunnel> {
    const remoteHost = options.remoteHost ?? '127.0.0.1';
    const sshClient = new SshClient();
    let hostKeyMismatch = false;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) {
          try {
            sshClient.end();
          } catch {
            // ignore
          }
          reject(err);
        } else {
          resolve();
        }
      };

      sshClient.once('ready', () => done());
      sshClient.once('error', (err) => {
        if (hostKeyMismatch) {
          done(
            new Error(
              `目标主机 (${options.host}:${options.port}) 的 SSH 主机公钥与 USB 配对记录不匹配，已中止连接以防中间人攻击。请确认 IP 是否正确，或重新插上 USB 更新无线配对。`,
            ),
          );
          return;
        }
        const raw = err.message || String(err);
        if (raw.includes('All configured authentication methods failed')) {
          done(
            new Error(
              `SSH 隧道密钥认证被拒绝（${options.host}:${options.port}）。请插上 USB 数据线重新执行一次无线配对。`,
            ),
          );
          return;
        }
        done(new Error(`连接词典笔 SSH 隧道失败（${options.host}:${options.port}）：${raw}`));
      });
      sshClient.once('close', () => {
        if (!settled) {
          done(new Error(`连接词典笔 SSH 隧道被远端关闭（${options.host}:${options.port}）`));
        }
      });

      sshClient.connect({
        host: options.host,
        port: options.port,
        username: 'root',
        privateKey: options.privateKeyPem,
        readyTimeout: options.connectTimeoutMs ?? 8_000,
        keepaliveInterval: options.keepaliveIntervalMs ?? 5_000,
        keepaliveCountMax: options.keepaliveCountMax ?? 2,
        hostVerifier: (key: Buffer | string) => {
          const matched = verifyPinnedSshHostKey(key, options.expectedHostKeyPublic);
          if (!matched) {
            hostKeyMismatch = true;
          }
          return matched;
        },
      });
    });

    const activeSockets = new Set<net.Socket>();
    const activeChannels = new Set<ClientChannel>();

    const server = net.createServer((socket) => {
      socket.setNoDelay(true);
      activeSockets.add(socket);
      socket.once('close', () => activeSockets.delete(socket));

      sshClient.forwardOut(
        '127.0.0.1',
        socket.remotePort ?? 0,
        remoteHost,
        options.remotePort,
        (err, stream) => {
          if (err) {
            socket.destroy();
            return;
          }
          activeChannels.add(stream);
          stream.once('close', () => activeChannels.delete(stream));

          socket.pipe(stream);
          stream.pipe(socket);

          socket.on('error', () => {
            try {
              stream.close();
            } catch {
              // ignore
            }
          });
          stream.on('error', () => {
            try {
              socket.destroy();
            } catch {
              // ignore
            }
          });
        },
      );
    });

    let localPort: number;
    try {
      localPort = await new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          server.removeListener('error', reject);
          const addr = server.address();
          if (!addr || typeof addr === 'string') {
            reject(new Error('无法获取本地 SSH 转发监听端口'));
            return;
          }
          resolve(addr.port);
        });
      });
    } catch (err) {
      try {
        sshClient.end();
      } catch {
        // ignore
      }
      throw err;
    }

    const tunnel = new SshLocalForwardTunnel(
      options.host,
      options.port,
      localPort,
      sshClient,
      server,
      options.onDisconnect,
    );
    // Share the tracked sets with the instance so teardown closes everything cleanly.
    for (const s of activeSockets) tunnel['activeSockets'].add(s);
    for (const c of activeChannels) tunnel['activeChannels'].add(c);
    server.on('connection', (sock) => {
      tunnel['activeSockets'].add(sock);
      sock.once('close', () => tunnel['activeSockets'].delete(sock));
    });
    return tunnel;
  }
}
