/*
 * Pure C99 RSASSA-PKCS1-v1_5 (SHA-1) signature verification implementing
 * the AOSP libmincrypt `RSA_verify` interface for 2048-bit ADB public keys
 * (e = 3 or e = 65537), avoiding any runtime OpenSSL dependency.
 */

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "mincrypt/rsa.h"

/* DER DigestInfo prefix for SHA-1 (15 bytes) */
static const uint8_t SHA1_DIGEST_INFO[15] = {
    0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e,
    0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14
};

#define SHA1_DIGEST_LEN 20

/* Return 1 if a[] >= b[], else 0 (little-endian uint32_t arrays of length len). */
static int ge_mod(const uint32_t *a, const uint32_t *b, int len)
{
    int i;
    for (i = len - 1; i >= 0; --i) {
        if (a[i] > b[i]) return 1;
        if (a[i] < b[i]) return 0;
    }
    return 1;
}

/* c[] -= n[] (little-endian uint32_t arrays of length len). */
static void sub_mod(uint32_t *c, const uint32_t *n, int len)
{
    int64_t acc = 0;
    int i;
    for (i = 0; i < len; ++i) {
        acc += (int64_t)c[i] - (int64_t)n[i];
        c[i] = (uint32_t)acc;
        acc >>= 32;
    }
}

/* c[] = (c[] + a * b[] + d0 * n[]) / 2^32, keeping c[] < 2 * n[] */
static void mont_mul_add(const RSAPublicKey *key,
                         uint32_t *c,
                         uint32_t a,
                         const uint32_t *b)
{
    uint64_t A = (uint64_t)a * (uint64_t)b[0] + (uint64_t)c[0];
    uint32_t d0 = (uint32_t)A * key->n0inv;
    uint64_t B = (uint64_t)d0 * (uint64_t)key->n[0] + (uint32_t)A;
    int i;

    for (i = 1; i < key->len; ++i) {
        A = (A >> 32) + (uint64_t)a * (uint64_t)b[i] + (uint64_t)c[i];
        B = (B >> 32) + (uint64_t)d0 * (uint64_t)key->n[i] + (uint32_t)A;
        c[i - 1] = (uint32_t)B;
    }

    A = (A >> 32) + (B >> 32);
    c[i - 1] = (uint32_t)A;

    if (A >> 32) {
        sub_mod(c, key->n, key->len);
    }
}

/* c[] = a[] * b[] * R^-1 mod n[] */
static void mont_mul(const RSAPublicKey *key,
                     uint32_t *c,
                     const uint32_t *a,
                     const uint32_t *b)
{
    int i;

    memset(c, 0, (size_t)key->len * sizeof(uint32_t));
    for (i = 0; i < key->len; ++i) {
        mont_mul_add(key, c, a[i], b);
    }
    if (ge_mod(c, key->n, key->len)) {
        sub_mod(c, key->n, key->len);
    }
}

/* Compute sig^e mod n into out_be[RSANUMBYTES]. Return 1 on valid input, 0 otherwise. */
static int modpow(const RSAPublicKey *key,
                  const uint8_t *sig_be,
                  uint8_t *out_be)
{
    uint32_t a[RSANUMWORDS];
    uint32_t aR[RSANUMWORDS];
    uint32_t aaR[RSANUMWORDS];
    uint32_t *aaa = aaR;
    int i;

    /* Convert big-endian signature bytes to little-endian uint32_t array. */
    for (i = 0; i < key->len; ++i) {
        const uint8_t *p = sig_be + (key->len - 1 - i) * 4;
        a[i] = ((uint32_t)p[0] << 24) |
               ((uint32_t)p[1] << 16) |
               ((uint32_t)p[2] << 8)  |
               ((uint32_t)p[3]);
    }

    if (ge_mod(a, key->n, key->len)) {
        return 0;
    }

    mont_mul(key, aR, a, key->rr); /* aR = a * R mod n */
    if (key->exponent == 65537) {
        for (i = 0; i < 16; i += 2) {
            mont_mul(key, aaR, aR, aR);
            mont_mul(key, aR, aaR, aaR);
        }
        mont_mul(key, aaa, aR, a); /* aaa = a^65537 mod n */
    } else if (key->exponent == 3) {
        mont_mul(key, aaR, aR, aR); /* aaR = a^2 * R mod n */
        mont_mul(key, aaa, aaR, a); /* aaa = a^3 mod n */
    } else {
        return 0;
    }

    /* Convert little-endian result back to big-endian bytes. */
    for (i = 0; i < key->len; ++i) {
        uint32_t v = aaa[key->len - 1 - i];
        out_be[i * 4 + 0] = (uint8_t)(v >> 24);
        out_be[i * 4 + 1] = (uint8_t)(v >> 16);
        out_be[i * 4 + 2] = (uint8_t)(v >> 8);
        out_be[i * 4 + 3] = (uint8_t)(v);
    }

    return 1;
}

int RSA_verify(const RSAPublicKey *key,
               const uint8_t *signature,
               const int len,
               const uint8_t *sha)
{
    uint8_t buf[RSANUMBYTES];
    uint8_t expected[RSANUMBYTES];
    uint8_t diff = 0;
    size_t i;
    const size_t pad_len = RSANUMBYTES - 3 - sizeof(SHA1_DIGEST_INFO) - SHA1_DIGEST_LEN;

    if (!key || !signature || !sha) {
        return 0;
    }
    if (key->len != RSANUMWORDS || len != RSANUMBYTES) {
        return 0;
    }
    if (key->exponent != 3 && key->exponent != 65537) {
        return 0;
    }
    if (!modpow(key, signature, buf)) {
        return 0;
    }

    expected[0] = 0x00;
    expected[1] = 0x01;
    memset(expected + 2, 0xff, pad_len);
    expected[2 + pad_len] = 0x00;
    memcpy(expected + 3 + pad_len, SHA1_DIGEST_INFO, sizeof(SHA1_DIGEST_INFO));
    memcpy(expected + 3 + pad_len + sizeof(SHA1_DIGEST_INFO), sha, SHA1_DIGEST_LEN);

    for (i = 0; i < RSANUMBYTES; ++i) {
        diff |= (uint8_t)(buf[i] ^ expected[i]);
    }
    return diff == 0 ? 1 : 0;
}
