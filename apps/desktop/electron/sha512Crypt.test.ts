import { describe, expect, it } from 'vitest';
import { replaceRootShadowHash, sha512Crypt } from './sha512Crypt.js';

describe('sha512Crypt', () => {
  it('matches official Ulrich Drepper glibc SHA-512 crypt test vectors', () => {
    // Official Drepper SHA-crypt.txt test vector 1 (default 5000 rounds):
    expect(sha512Crypt('Hello world!', 'saltstring')).toBe(
      '$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1',
    );

    // Official test vector with 16-char salt truncation boundary & >64-byte password:
    expect(
      sha512Crypt(
        'This is just a test',
        'toolongsaltstrin',
      ),
    ).toBe(
      '$6$toolongsaltstrin$lQ8jolhgVRVhY4b5pZKaysCLi0QBxGoNeKQzQ3glMhwllF7oGDZxUhx1yxdYcz/e1JSbq3y6JMxxl8audkUEm0',
    );
  });

  it('replaces only root password hash in /etc/shadow while preserving all other fields', () => {
    const sampleShadow = [
      'root:*:10933:0:99999:7:::',
      'daemon:*:10933:0:99999:7:::',
      'sshd:*:10933:0:99999:7:::',
      '',
    ].join('\n');

    const hash = sha512Crypt('synthetic-pass-123', 'saltsaltsaltsalt');
    const out = replaceRootShadowHash(sampleShadow, hash);
    const lines = out.split('\n');
    expect(lines[0]).toBe(`root:${hash}:10933:0:99999:7:::`);
    expect(lines[1]).toBe('daemon:*:10933:0:99999:7:::');
    expect(lines[2]).toBe('sshd:*:10933:0:99999:7:::');
  });
});
