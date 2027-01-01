import crypto from 'node:crypto';

const CRYPT_ALPHABET = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function b64From24Bit(b2: number, b1: number, b0: number, n: number): string {
  let w = ((b2 & 0xff) << 16) | ((b1 & 0xff) << 8) | (b0 & 0xff);
  let out = '';
  for (let i = 0; i < n; i += 1) {
    out += CRYPT_ALPHABET[w & 0x3f];
    w >>>= 6;
  }
  return out;
}

export function generateCryptSalt(length = 16): string {
  const bytes = crypto.randomBytes(length);
  let salt = '';
  for (const byte of bytes) {
    salt += CRYPT_ALPHABET[byte % 64];
  }
  return salt;
}

/**
 * Pure Node.js implementation of Ulrich Drepper's glibc SHA-512 crypt (`$6$`).
 * Computing the hash on the host ensures the plaintext root password never crosses ADB or touches `/tmp` on the device.
 */
export function sha512Crypt(password: string, rawSalt = generateCryptSalt(16)): string {
  if (!password || /[\0\r\n]/.test(password)) {
    throw new Error('root 密码不能为空，且不能包含换行或空字节');
  }
  if (!/^[./0-9A-Za-z]{1,16}$/.test(rawSalt)) {
    throw new Error('SHA-512 salt 必须为 1..16 位 crypt 字符集');
  }

  const key = Buffer.from(password, 'utf8');
  const salt = Buffer.from(rawSalt, 'ascii');
  const keyLen = key.length;
  const saltLen = salt.length;
  const rounds = 5000;

  // Steps 4..8: Alternate sum B = SHA512(key + salt + key)
  const altHash = crypto.createHash('sha512');
  altHash.update(key);
  altHash.update(salt);
  altHash.update(key);
  const altResult = altHash.digest();

  // Steps 1..3, 9..10: Digest A
  const ctx = crypto.createHash('sha512');
  ctx.update(key);
  ctx.update(salt);

  for (let cnt = keyLen; cnt > 64; cnt -= 64) {
    ctx.update(altResult);
  }
  ctx.update(altResult.subarray(0, keyLen % 64 || (keyLen > 0 ? 64 : 0)));

  // Step 11: For each bit in binary representation of key length
  for (let cnt = keyLen; cnt > 0; cnt >>>= 1) {
    if ((cnt & 1) !== 0) {
      ctx.update(altResult);
    } else {
      ctx.update(key);
    }
  }
  let tempResult = ctx.digest();

  // Steps 13..15: Byte sequence P (length = keyLen) from DP = SHA512(key repeated keyLen times)
  const pCtx = crypto.createHash('sha512');
  for (let cnt = 0; cnt < keyLen; cnt += 1) {
    pCtx.update(key);
  }
  const dp = pCtx.digest();
  const pBytes = Buffer.alloc(keyLen);
  for (let offset = 0; offset < keyLen; offset += 64) {
    const chunk = Math.min(64, keyLen - offset);
    dp.copy(pBytes, offset, 0, chunk);
  }

  // Steps 17..19: Byte sequence S (length = saltLen) from DS = SHA512(salt repeated 16 + A[0] times)
  const sCtx = crypto.createHash('sha512');
  const sRepeats = 16 + (tempResult[0] ?? 0);
  for (let cnt = 0; cnt < sRepeats; cnt += 1) {
    sCtx.update(salt);
  }
  const ds = sCtx.digest();
  const sBytes = Buffer.alloc(saltLen);
  for (let offset = 0; offset < saltLen; offset += 64) {
    const chunk = Math.min(64, saltLen - offset);
    ds.copy(sBytes, offset, 0, chunk);
  }

  // Step 21: 5000 rounds
  for (let r = 0; r < rounds; r += 1) {
    const cCtx = crypto.createHash('sha512');
    if ((r & 1) !== 0) {
      cCtx.update(pBytes);
    } else {
      cCtx.update(tempResult);
    }
    if (r % 3 !== 0) {
      cCtx.update(sBytes);
    }
    if (r % 7 !== 0) {
      cCtx.update(pBytes);
    }
    if ((r & 1) !== 0) {
      cCtx.update(tempResult);
    } else {
      cCtx.update(pBytes);
    }
    tempResult = cCtx.digest();
  }

  const c = (idx: number) => tempResult[idx] ?? 0;
  const encoded =
    b64From24Bit(c(0), c(21), c(42), 4) +
    b64From24Bit(c(22), c(43), c(1), 4) +
    b64From24Bit(c(44), c(2), c(23), 4) +
    b64From24Bit(c(3), c(24), c(45), 4) +
    b64From24Bit(c(25), c(46), c(4), 4) +
    b64From24Bit(c(47), c(5), c(26), 4) +
    b64From24Bit(c(6), c(27), c(48), 4) +
    b64From24Bit(c(28), c(49), c(7), 4) +
    b64From24Bit(c(50), c(8), c(29), 4) +
    b64From24Bit(c(9), c(30), c(51), 4) +
    b64From24Bit(c(31), c(52), c(10), 4) +
    b64From24Bit(c(53), c(11), c(32), 4) +
    b64From24Bit(c(12), c(33), c(54), 4) +
    b64From24Bit(c(34), c(55), c(13), 4) +
    b64From24Bit(c(56), c(14), c(35), 4) +
    b64From24Bit(c(15), c(36), c(57), 4) +
    b64From24Bit(c(37), c(58), c(16), 4) +
    b64From24Bit(c(59), c(17), c(38), 4) +
    b64From24Bit(c(18), c(39), c(60), 4) +
    b64From24Bit(c(40), c(61), c(19), 4) +
    b64From24Bit(c(62), c(20), c(41), 4) +
    b64From24Bit(0, 0, c(63), 2);

  return `$6$${rawSalt}$${encoded}`;
}

export function replaceRootShadowHash(shadowContent: string, newPasswordHash: string): string {
  if (!newPasswordHash.startsWith('$6$')) {
    throw new Error('仅接受 SHA-512 ($6$) 格式的 shadow 密码哈希');
  }
  const lines = shadowContent.split('\n');
  let replaced = false;
  const updated = lines.map((line) => {
    if (!line.startsWith('root:')) {
      return line;
    }
    const fields = line.split(':');
    if (fields.length < 3) {
      throw new Error('/etc/shadow 中 root 条目格式异常');
    }
    fields[1] = newPasswordHash;
    replaced = true;
    return fields.join(':');
  });
  if (!replaced) {
    throw new Error('/etc/shadow 中未找到 root 账户条目');
  }
  return updated.join('\n');
}
