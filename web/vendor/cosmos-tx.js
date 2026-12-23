/**
 * Cosmos SDK transaction encoding for the Arta Quantum web wallet.
 * Original protobuf wire encoding (no dependencies) for:
 *   cosmos.bank.v1beta1.MsgSend
 *   cosmos.staking.v1beta1.MsgDelegate
 *   cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward
 *   cosmos.tx.v1beta1.TxBody / AuthInfo / SignDoc / TxRaw
 * Any previously pasted here: the top bech32 page lives in wallet.html.
 */

const enc = new TextEncoder();

function varint(n) {
  let v = BigInt(n);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return new Uint8Array(out);
}

function tag(field, wire) {
  return varint((field << 3) | wire);
}

function bytesField(field, bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return concat(tag(field, 2), varint(b.length), b);
}

function stringField(field, s) {
  return bytesField(field, enc.encode(s));
}

function uint64Field(field, n) {
  return concat(tag(field, 0), varint(n));
}

function concat(...parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function any(typeUrl, valueBytes) {
  return concat(stringField(1, typeUrl), bytesField(2, valueBytes));
}

function coin(denom, amount) {
  return concat(stringField(1, denom), stringField(2, String(amount)));
}

// ---------------------------------------------------------------- messages
export function encodeMsgSend({ fromAddress, toAddress, denom, amount }) {
  return concat(stringField(1, fromAddress), stringField(2, toAddress), bytesField(3, coin(denom, amount)));
}

export function encodeMsgDelegate({ delegatorAddress, validatorAddress, denom, amount }) {
  return concat(
    stringField(1, delegatorAddress),
    stringField(2, validatorAddress),
    bytesField(3, coin(denom, amount)),
  );
}

export function encodeMsgWithdrawDelegatorReward({ delegatorAddress, validatorAddress }) {
  return concat(stringField(1, delegatorAddress), stringField(2, validatorAddress));
}

// ---------------------------------------------------------------- tx envelopes
export function encodeTxBody(messages, memo) {
  // messages: [{ typeUrl, value }]
  let body = concat(...messages.map((m) => bytesField(1, any(m.typeUrl, m.value))));
  body = concat(body, stringField(2, memo ?? ""));
  return body;
}

const SIGN_MODE_DIRECT = 1;

export function encodeAuthInfo({ pubkeyCompressed, sequence, feeDenom, feeAmount, gasLimit }) {
  const pubkeyAny = any("/cosmos.crypto.secp256k1.PubKey", concat(bytesField(1, pubkeyCompressed)));
  const single = uint64Field(1, SIGN_MODE_DIRECT);
  const modeInfo = bytesField(2, concat(tag(1, 2), varint(single.length), single));
  // proto3: default scalar (sequence 0) is omitted, matching Go marshaling
  const signerInfo =
    sequence === 0
      ? concat(bytesField(1, pubkeyAny), modeInfo)
      : concat(bytesField(1, pubkeyAny), modeInfo, uint64Field(3, sequence));
  const fee = concat(bytesField(1, coin(feeDenom, feeAmount)), uint64Field(2, gasLimit));
  return concat(bytesField(1, signerInfo), bytesField(2, fee));
}

export function encodeSignDoc({ bodyBytes, authInfoBytes, chainId, accountNumber }) {
  return concat(
    bytesField(1, bodyBytes),
    bytesField(2, authInfoBytes),
    stringField(3, chainId),
    uint64Field(4, accountNumber),
  );
}

export function encodeTxRaw({ bodyBytes, authInfoBytes, signatures }) {
  return concat(
    bytesField(1, bodyBytes),
    bytesField(2, authInfoBytes),
    ...signatures.map((s) => bytesField(3, s)),
  );
}

export { concat as _concat, varint as _varint };
