/**
 * BIP-0032 HD wallet (secp256k1, private derivation only) via WebCrypto HMAC-SHA512.
 * Arta Quantum uses the Cosmos path m/44'/118'/0'/0/0.
 */

async function hmacSha512(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-512" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, dataBytes));
}

function ser32(i) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, i >>> 0);
  return out;
}

function ser256(p) {
  const h = p.toString(16).padStart(64, "0");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function parse256(bytes) {
  return BigInt("0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
}

const N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Master key from seed (BIP32): HMAC-SHA512(key="Bitcoin seed", seed).
 */
export async function masterKeyFromSeed(seed) {
  const I = await hmacSha512(new TextEncoder().encode("Bitcoin seed"), seed);
  return { privateKey: I.slice(0, 32), chainCode: I.slice(32) };
}

/**
 * Private child key derivation (hardened and normal).
 * For normal (non-hardened) derivation the parent public key is needed —
 * pass `parentPublicKey` (compressed 33 bytes) for index < 0x80000000.
 */
export async function deriveChild(parent, index, parentPublicKey) {
  const hardened = index >= 0x80000000;
  let data;
  if (hardened) {
    data = concat(concat(new Uint8Array([0x00]), parent.privateKey), ser32(index));
  } else {
    if (!parentPublicKey) throw new Error("normal derivation requires parent public key");
    data = concat(parentPublicKey, ser32(index));
  }
  const I = await hmacSha512(parent.chainCode, data);
  const il = parse256(I.slice(0, 32));
  const childKey = (il + parse256(parent.privateKey)) % N;
  if (il >= N || childKey === 0n) throw new Error("invalid child key");
  return { privateKey: ser256(childKey), chainCode: I.slice(32) };
}

/** Derive a full path like [44'|0x80000000, 118'|0x80000000, 0, 0, 0]. */
export async function derivePath(seed, path) {
  const { getPublicKey } = await import("./secp256k1.js");
  let node = await masterKeyFromSeed(seed);
  for (const index of path) {
    const parentPub = getPublicKey(node.privateKey, true);
    node = await deriveChild(node, index, parentPub);
  }
  return node;
}
