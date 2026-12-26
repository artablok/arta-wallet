/**
 * BIP-0039 mnemonics (24 words) for the Arta Quantum web wallet.
 * Wordlist: vendored from the BIPs repository (bip-0039/english.txt).
 * BIP-0039 (Marek Palatinus, Pavol Rusnak, Aaron Voisine, Sean Bowe) states
 * that it falls under the MIT License: https://github.com/bitcoin/bips
 * Seed derivation uses WebCrypto PBKDF2-HMAC-SHA512 (2048 rounds, salt "mnemonic").
 */

const WORDS_URL = new URL("./bip39-en.txt", import.meta.url);

let wordsPromise = null;
function loadWords() {
  if (!wordsPromise) {
    wordsPromise = fetch(WORDS_URL)
      .then((r) => {
        if (!r.ok) throw new Error("wordlist load failed: " + r.status);
        return r.text();
      })
      .then((t) => {
        const list = t
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
        if (list.length !== 2048) throw new Error("wordlist must have 2048 words, got " + list.length);
        return list;
      });
  }
  return wordsPromise;
}

export async function getWordlist() {
  return loadWords();
}

function bytesToBits(bytes) {
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  return bits;
}

/** Generate a fresh 24-word mnemonic (256-bit entropy + 8-bit checksum). */
export async function generateMnemonic(csprng) {
  const rng = csprng || ((n) => crypto.getRandomValues(new Uint8Array(n)));
  const entropy = rng(32);
  const { sha256 } = await import("./hashes.js");
  const checksumBits = bytesToBits(sha256(entropy)).slice(0, 8);
  const bits = bytesToBits(entropy) + checksumBits;
  const words = await loadWords();
  const out = [];
  for (let i = 0; i < 24; i++) out.push(words[parseInt(bits.slice(i * 11, i * 11 + 11), 2)]);
  return out.join(" ");
}

/** Validate words + checksum. Returns normalized mnemonic or throws. */
export async function validateMnemonic(mnemonic) {
  const words = await loadWords();
  const index = new Map(words.map((w, i) => [w, i]));
  const parts = String(mnemonic).trim().toLowerCase().split(/\s+/);
  if (parts.length !== 24) throw new Error("expected 24 words, got " + parts.length);
  let bits = "";
  for (const w of parts) {
    if (!index.has(w)) throw new Error('word not in BIP39 list: "' + w + '"');
    bits += index.get(w).toString(2).padStart(11, "0");
  }
  const entropyBits = bits.slice(0, 256);
  const checksum = bits.slice(256);
  const entropy = new Uint8Array(32);
  for (let i = 0; i < 32; i++) entropy[i] = parseInt(entropyBits.slice(i * 8, i * 8 + 8), 2);
  const { sha256 } = await import("./hashes.js");
  const expected = bytesToBits(sha256(entropy)).slice(0, 8);
  if (checksum !== expected) throw new Error("checksum mismatch — mnemonic is invalid");
  return parts.join(" ");
}

/** BIP39 seed (async PBKDF2-HMAC-SHA512, 2048 rounds). Optional passphrase. */
export async function mnemonicToSeed(mnemonic, passphrase = "") {
  const normalized = await validateMnemonic(mnemonic);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(normalized), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-512",
      salt: enc.encode("mnemonic" + passphrase),
      iterations: 2048,
    },
    key,
    512,
  );
  return new Uint8Array(bits);
}
