/**
 * Minimal Bech32 encode/decode (BIP-0173) — avoids pulling a full crypto
 * dependency just for address validation. Cosmos SDK account addresses use
 * a 20-byte payload; the checksum constant is "bech32".
 */

import { AddressFormatError } from "./adapter.js";

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3] as const;

function hrpExpand(hrp: string): number[] {
  const ret: number[] = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >> i) & 1) chk ^= GENERATOR[i] as number;
    }
  }
  return chk;
}

function verifyChecksum(hrp: string, data: number[]): boolean {
  return polymod([...hrpExpand(hrp), ...data]) === 1;
}

function convertBits(data: number[] | Uint8Array, fromBits: number, toBits: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const ret: number[] = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    if (value < 0 || value >> fromBits !== 0) throw new AddressFormatError("invalid bech32 data value");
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
    throw new AddressFormatError("invalid bech32 padding");
  }
  return ret;
}

export interface Bech32Decoded {
  readonly prefix: string;
  readonly data: Uint8Array;
}

export function fromBech32(address: string): Bech32Decoded {
  const lowered = address.toLowerCase();
  if (lowered !== address && address.toUpperCase() !== address) {
    throw new AddressFormatError("mixed-case bech32 address");
  }
  const sep = lowered.lastIndexOf("1");
  if (sep < 1 || sep + 7 > lowered.length) {
    throw new AddressFormatError(`invalid bech32 address "${address}"`);
  }
  const hrp = lowered.slice(0, sep);
  const dataPart = lowered.slice(sep + 1);
  const data: number[] = [];
  for (const ch of dataPart) {
    const v = CHARSET.indexOf(ch);
    if (v < 0) throw new AddressFormatError(`invalid bech32 character "${ch}"`);
    data.push(v);
  }
  if (!verifyChecksum(hrp, data)) {
    throw new AddressFormatError(`bech32 checksum mismatch in "${address}"`);
  }
  return { prefix: hrp, data: new Uint8Array(convertBits(data.slice(0, -6), 5, 8, false)) };
}
