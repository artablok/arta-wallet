/**
 * Synchronous SHA-256 and RIPEMD-160 for the Arta Quantum web wallet.
 * SHA-256 implements the public standard FIPS PUB 180-4. No third-party
 * source is recorded for that part.
 * RIPEMD-160 is ported from hash.js (Fedor Indutny, MIT). The original
 * copyright and permission notice is reproduced above that section.
 * Only what the wallet needs: whole-message digests over Uint8Array.
 */

// ---------------------------------------------------------------- SHA-256
const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
];

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

export function sha256(data) {
  const msg = data instanceof Uint8Array ? data : new Uint8Array(data);
  const bitLen = msg.length * 8;
  const withLen = new Uint8Array(msg.length + 9 + ((64 - ((msg.length + 9) % 64)) % 64));
  withLen.set(msg, 0);
  withLen[msg.length] = 0x80;
  const view = new DataView(withLen.buffer);
  view.setUint32(withLen.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(withLen.length - 4, bitLen >>> 0);

  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a;
  let h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < withLen.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K256[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, h0);
  ov.setUint32(4, h1);
  ov.setUint32(8, h2);
  ov.setUint32(12, h3);
  ov.setUint32(16, h4);
  ov.setUint32(20, h5);
  ov.setUint32(24, h6);
  ov.setUint32(28, h7);
  return out;
}

function rol(x, n) {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

// ---------------------------------------------------------------- RIPEMD-160
// Ported from hash.js, lib/hash/ripemd.js (https://github.com/indutny/hash.js),
// adapted to Uint8Array and tested against node:crypto.
// Original notice from the hash.js README:
//
// This software is licensed under the MIT License.
//
// Copyright Fedor Indutny, 2014.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.
const R160 = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
  3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12, 1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
  4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13,
];
const R160H = [
  5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12, 6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
  15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13, 8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
  12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11,
];
const S160 = [
  11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8, 7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13,
  12, 11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5, 11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6,
  5, 12, 9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6,
];
const S160H = [
  8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6, 9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13,
  11, 9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5, 15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5,
  15, 8, 8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11,
];

function rf(j, x, y, z) {
  if (j <= 15) return x ^ y ^ z;
  if (j <= 31) return (x & y) | (~x & z);
  if (j <= 47) return (x | ~y) ^ z;
  if (j <= 63) return (x & z) | (y & ~z);
  return x ^ (y | ~z);
}

function K160(j) {
  if (j <= 15) return 0x00000000;
  if (j <= 31) return 0x5a827999;
  if (j <= 47) return 0x6ed9eba1;
  if (j <= 63) return 0x8f1bbcdc;
  return 0xa953fd4e;
}

function K160H(j) {
  if (j <= 15) return 0x50a28be6;
  if (j <= 31) return 0x5c4dd124;
  if (j <= 47) return 0x6d703ef3;
  if (j <= 63) return 0x7a6d76e9;
  return 0x00000000;
}

export function ripemd160(data) {
  const msg = data instanceof Uint8Array ? data : new Uint8Array(data);
  const bitLen = msg.length * 8;
  const buf = new Uint8Array(msg.length + 9 + ((64 - ((msg.length + 9) % 64)) % 64));
  buf.set(msg, 0);
  buf[msg.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, bitLen >>> 0, true);
  view.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000), true);

  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const X = new Uint32Array(16);

  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) X[i] = view.getUint32(off + i * 4, true);
    let A = h[0],
      B = h[1],
      C = h[2],
      D = h[3],
      E = h[4];
    let Ah = A,
      Bh = B,
      Ch = C,
      Dh = D,
      Eh = E;
    for (let j = 0; j < 80; j++) {
      let T = (A + rf(j, B, C, D) + X[R160[j]] + K160(j)) >>> 0;
      T = (rol(T, S160[j]) + E) >>> 0;
      A = E;
      E = D;
      D = rol(C, 10);
      C = B;
      B = T;
      T = (Ah + rf(79 - j, Bh, Ch, Dh) + X[R160H[j]] + K160H(j)) >>> 0;
      T = (rol(T, S160H[j]) + Eh) >>> 0;
      Ah = Eh;
      Eh = Dh;
      Dh = rol(Ch, 10);
      Ch = Bh;
      Bh = T;
    }
    const T = (h[1] + C + Dh) >>> 0;
    h[1] = (h[2] + D + Eh) >>> 0;
    h[2] = (h[3] + E + Ah) >>> 0;
    h[3] = (h[4] + A + Bh) >>> 0;
    h[4] = (h[0] + B + Ch) >>> 0;
    h[0] = T;
  }

  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 5; i++) ov.setUint32(i * 4, h[i], true);
  return out;
}

/** Cosmos address bytes = RIPEMD160(SHA256(compressed pubkey)). */
export function pubkeyToAddressBytes(compressedPubkey) {
  return ripemd160(sha256(compressedPubkey));
}
