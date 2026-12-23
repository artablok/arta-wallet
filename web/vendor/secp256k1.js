/**
 * Minimal secp256k1 ECDSA over native BigInt for the Arta Quantum web wallet.
 * Original implementation by Arta Blockchain LLC (public domain style).
 * Covers: point multiply (pubkey from privkey, compressed output) and
 * ECDSA signing/verification with RFC 6979 deterministic nonces (HMAC-SHA256).
 * Not constant-time: acceptable for a browser prototype, NOT for HSM-grade use.
 */

import { sha256 } from "./hashes.js";

const P = 2n ** 256n - 2n ** 32n - 977n;
const N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
const GX = BigInt("0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798");
const GY = BigInt("0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8");
const A = 0n;

function mod(a, m) {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function powMod(base, exp, m) {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = mod(result * b, m);
    b = mod(b * b, m);
    e >>= 1n;
  }
  return result;
}

function invMod(a, m) {
  // extended Euclid
  let [old_r, r] = [mod(a, m), m];
  let [old_s, s] = [1n, 0n];
  while (r !== 0n) {
    const q = old_r / r;
    [old_r, r] = [r, old_r - q * r];
    [old_s, s] = [s, old_s - q * s];
  }
  return mod(old_s, m);
}

function isOnCurve(x, y) {
  return mod(y * y - (x * x * x + A * x + 7n), P) === 0n;
}

function pointAdd(p1, p2) {
  if (p1 === null) return p2;
  if (p2 === null) return p1;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  if (x1 === x2 && mod(y1 + y2, P) === 0n) return null;
  let m;
  if (x1 === x2 && y1 === y2) {
    m = mod((3n * x1 * x1 + A) * invMod(2n * y1, P), P);
  } else {
    m = mod((y2 - y1) * invMod(x2 - x1, P), P);
  }
  const x3 = mod(m * m - x1 - x2, P);
  const y3 = mod(m * (x1 - x3) - y1, P);
  return [x3, y3];
}

function scalarMul(k, point) {
  let result = null;
  let addend = point;
  let kk = mod(k, N);
  while (kk > 0n) {
    if (kk & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    kk >>= 1n;
  }
  return result;
}

const G = [GX, GY];

function privToPoint(priv) {
  const p = scalarMul(priv, G);
  if (p === null) throw new Error("invalid private key");
  return p;
}

export function getPublicKey(privkeyBytes, compressed = true) {
  const priv = BigInt("0x" + hex(privkeyBytes));
  if (priv <= 0n || priv >= N) throw new Error("private key out of range");
  const [x, y] = privToPoint(priv);
  const xb = bigTo32(x);
  if (!compressed) {
    const out = new Uint8Array(65);
    out[0] = 0x04;
    out.set(xb, 1);
    out.set(bigTo32(y), 33);
    return out;
  }
  const out = new Uint8Array(33);
  out[0] = mod(y, 2n) === 0n ? 0x02 : 0x03;
  out.set(xb, 1);
  return out;
}

function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function bigTo32(b) {
  const h = b.toString(16).padStart(64, "0");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function hmacSha256(key, msg) {
  const block = 64;
  let k = key;
  if (k.length > block) k = sha256(k);
  const ipad = new Uint8Array(block);
  const opad = new Uint8Array(block);
  ipad.fill(0x36);
  opad.fill(0x5c);
  for (let i = 0; i < k.length; i++) {
    ipad[i] ^= k[i];
    opad[i] ^= k[i];
  }
  const inner = new Uint8Array(block + msg.length);
  inner.set(ipad, 0);
  inner.set(msg, block);
  const outer = new Uint8Array(block + 32);
  outer.set(opad, 0);
  outer.set(sha256(inner), block);
  return sha256(outer);
}

/** RFC 6979 deterministic k for secp256k1 + HMAC-SHA256 (z = message hash). */
function deterministicK(priv, z) {
  const x = bigTo32(priv);
  const h1 = z.length === 32 ? z : sha256(z);
  let v = new Uint8Array(32).fill(0x01);
  let k = new Uint8Array(32).fill(0x00);
  k = hmacSha256(k, concat(v, [0x00], x, h1));
  v = hmacSha256(k, v);
  k = hmacSha256(k, concat(v, [0x01], x, h1));
  v = hmacSha256(k, v);
  for (;;) {
    v = hmacSha256(k, v);
    const candidate = BigInt("0x" + hex(v));
    if (candidate >= 1n && candidate < N) return candidate;
    k = hmacSha256(k, concat(v, [0x00]));
    v = hmacSha256(k, v);
  }
}

function concat(...arrays) {
  let len = 0;
  for (const a of arrays) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

/** Deterministic low-S ECDSA signature (r || s, 64 bytes) over a 32-byte hash. */
export function signDigest(privkeyBytes, digest32) {
  const priv = BigInt("0x" + hex(privkeyBytes));
  if (priv <= 0n || priv >= N) throw new Error("private key out of range");
  const z = BigInt("0x" + hex(digest32));
  const k = deterministicK(priv, digest32);
  const [x] = scalarMul(k, G);
  const r = mod(x, N);
  if (r === 0n) throw new Error("bad nonce");
  let s = mod(invMod(k, N) * (z + r * priv), N);
  if (s === 0n) throw new Error("bad signature");
  if (s > N / 2n) s = N - s; // low-S
  const out = new Uint8Array(64);
  out.set(bigTo32(r), 0);
  out.set(bigTo32(s), 32);
  return out;
}

export function verifyDigest(compressedPubkey, digest32, signature64) {
  const q = decompress(compressedPubkey);
  if (!q || !isOnCurve(q[0], q[1])) return false;
  const r = BigInt("0x" + hex(signature64.slice(0, 32)));
  const s = BigInt("0x" + hex(signature64.slice(32, 64)));
  if (r < 1n || r >= N || s < 1n || s >= N) return false;
  const z = BigInt("0x" + hex(digest32));
  const w = invMod(s, N);
  const u1 = mod(z * w, N);
  const u2 = mod(r * w, N);
  const pt = pointAdd(scalarMul(u1, G), scalarMul(u2, q));
  if (pt === null) return false;
  return mod(pt[0], N) === r;
}

function decompress(bytes) {
  if (bytes.length === 33 && (bytes[0] === 0x02 || bytes[0] === 0x03)) {
    const x = BigInt("0x" + hex(bytes.slice(1)));
    const y2 = mod(x * x * x + 7n, P);
    let y = powMod(y2, (P + 1n) / 4n, P);
    if (mod(y, 2n) !== BigInt(bytes[0] & 1)) y = P - y;
    return [x, y];
  }
  if (bytes.length === 65 && bytes[0] === 0x04) {
    return [BigInt("0x" + hex(bytes.slice(1, 33))), BigInt("0x" + hex(bytes.slice(33)))];
  }
  return null;
}

export const _internals = { P, N, G, scalarMul, pointAdd, decompress };
