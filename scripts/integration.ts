/**
 * Manual integration run against a live 3-validator arta-quantum devnet.
 *
 * Exercises the offline transaction lifecycle end to end:
 *   quote -> sign -> broadcast -> confirm   (faucet funds synthetic alice)
 *   quote -> sign -> broadcast -> confirm   (alice pays synthetic bob)
 *
 * Verifies: chain ID against the node, envelope integrity (request hash),
 * timeout windows, code == 0 on inclusion, and bob's final balance.
 *
 * Env:
 *   ARTA_RPC                (default http://127.0.0.1:26657)
 *   ARTA_FAUCET_MNEMONIC    devnet validator mnemonic (synthetic, disposable)
 *   ARTA_INTEGRATION_OUT    report path (default ./integration-report.txt)
 *
 * No private key ever reaches the report, logs or artifacts.
 */

import { writeFile } from "node:fs/promises";

import { ArtaQuantumDevnetAdapter } from "../src/arta-quantum-devnet.js";
import { createMnemonicSigner } from "../src/signer.js";
import { canonicalStringify, sha256Hex } from "../src/envelope.js";
import { broadcastEnvelope, confirmEnvelope, quoteTransferEnvelope, signEnvelope } from "../src/offline.js";

const RPC = process.env["ARTA_RPC"] ?? "http://127.0.0.1:26657";
const FAUCET_MNEMONIC = process.env["ARTA_FAUCET_MNEMONIC"];
const OUT = process.env["ARTA_INTEGRATION_OUT"] ?? "integration-report.txt";
const FUND_AMOUNT = "1000000";
const SPEND_AMOUNT = "400000";

async function main(): Promise<void> {
  if (!FAUCET_MNEMONIC) {
    throw new Error("ARTA_FAUCET_MNEMONIC is required (synthetic devnet validator mnemonic)");
  }
  const lines: string[] = [];
  const log = (line: string): void => {
    lines.push(line);
    console.log(line);
  };

  const adapter = new ArtaQuantumDevnetAdapter({ metadata: { rpcUrl: RPC } });
  log(`# Arta Wallet devnet integration report`);
  log(`date: ${new Date().toISOString()}`);
  log(`rpc: ${RPC}`);

  await adapter.assertChainId();
  log(`chain-id: ${adapter.metadata.chainId} (verified against node)`);

  const faucet = await createMnemonicSigner(FAUCET_MNEMONIC, adapter.metadata.bech32Prefix);
  const alice = adapter.createSyntheticAccount();
  const bob = adapter.createSyntheticAccount();
  log(`faucet: ${faucet.address}`);
  log(`synthetic alice: ${alice.address}`);
  log(`synthetic bob: ${bob.address}`);

  async function runPhase(
    label: string,
    signer: import("../src/signer.js").TxSigner,
    to: string,
    amount: string,
  ): Promise<{ txHash: string; height: bigint }> {
    log(`-- ${label}: quote`);
    const envelope = await quoteTransferEnvelope(adapter, signer, { toAddress: to, amountBase: amount });
    log(
      `${label} quote: requestId=${envelope.requestId} seq=${envelope.sequence} ` +
        `fee=${envelope.feeBase} timeoutHeight=${envelope.timeoutHeight}`,
    );
    log(`-- ${label}: sign`);
    const signed = await signEnvelope(adapter, signer, envelope);
    const hashCheck = sha256Hex(canonicalStringify(signed.request)) === signed.requestSha256;
    if (!hashCheck) throw new Error(`${label}: request hash mismatch after signing`);
    log(`${label} sign: requestSha256=${signed.requestSha256.slice(0, 16)} (verified)`);
    log(`-- ${label}: broadcast`);
    const { txHash } = await broadcastEnvelope(adapter, signed);
    log(`${label} broadcast: txhash=${txHash}`);
    log(`-- ${label}: confirm`);
    const confirmation = await confirmEnvelope(adapter, txHash);
    if (confirmation.code !== 0) throw new Error(`${label}: non-zero code ${confirmation.code}`);
    log(`${label} confirm: height=${confirmation.height} code=0`);
    return { txHash, height: confirmation.height };
  }

  await runPhase("fund", faucet, alice.address, FUND_AMOUNT);
  const aliceAfterFund = await adapter.getAccountState(alice.address);
  log(`alice balance after fund: ${aliceAfterFund.balanceBase} ${adapter.metadata.baseDenom}`);
  if (aliceAfterFund.balanceBase !== FUND_AMOUNT) {
    throw new Error(`alice balance ${aliceAfterFund.balanceBase} != ${FUND_AMOUNT}`);
  }

  const spend = await runPhase("spend", alice, bob.address, SPEND_AMOUNT);
  void spend;

  const aliceFinal = await adapter.getAccountState(alice.address);
  const bobFinal = await adapter.getAccountState(bob.address);
  log(`alice final balance: ${aliceFinal.balanceBase} ${adapter.metadata.baseDenom}`);
  log(`bob final balance: ${bobFinal.balanceBase} ${adapter.metadata.baseDenom}`);
  if (bobFinal.balanceBase !== SPEND_AMOUNT) {
    throw new Error(`bob balance ${bobFinal.balanceBase} != ${SPEND_AMOUNT}`);
  }

  log(`RESULT: PASS`);
  await writeFile(OUT, lines.join("\n") + "\n", "utf8");
  console.log(`report written to ${OUT}`);
}

main().catch((error) => {
  console.error(`integration failed: ${(error as Error).message}`);
  process.exit(1);
});
