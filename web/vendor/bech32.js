/**
 * Bech32 (BIP-0173) encode/decode for the Arta Quantum web wallet.
 * Original implementation by Arta Blockchain LLC (public domain style).
 */

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function hrpExpand(hrp) {
  const ret = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GENERATOR[i];
  }
  return chk;
}

function verifyChecksum(hrp, data) {
  return polymod([...hrpExpand(hrp), ...data]) === 1;
}

function createChecksum(hrp, data) {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ 1;
  const out = [];
  for (let p = 0; p < 6; p++) out.push((mod >> (5 * (5 - p))) & 31);
  return out;
}

function convertBits(data, fromBits, toBits, pad) {
  let acc = 0;
  let bits = 0;
  const ret = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    if (value < 0 || value >> fromBits !== 0) throw new Error("invalid data range");
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) ret.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new Error("invalid padding");
  }
  return ret;
}

export function encodeBech32(hrp, dataBytes) {
  const data = convertBits(dataBytes, 8, 5, true);
  const checksum = createChecksum(hrp, data);
  let addr = hrp + "1";
  for (const d of [...data, ...checksum]) addr += CHARSET[d];
  return addr;
}

export function decodeBech32(address) {
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) {
    throw new Error("mixed-case bech32 address");
  }
  const a = address.toLowerCase();
  const sep = a.lastIndexOf("1");
  if (sep < 1 || sep + 7 > a.length) throw new Error("invalid bech32 shape");
  const hrp = a.slice(0, sep);
  const data = [];
  for (const ch of a.slice(sep + 1)) {
    const v = CHARSET.indexOf(ch);
    if (v < 0) throw new Error("invalid bech32 character");
    data.push(v);
  }
  if (!verifyChecksum(hrp, data)) throw new Error("bech32 checksum mismatch");
  return { hrp, bytes: new Uint8Array(convertBits(data.slice(0, -6), 5, 8, false)) };
}
