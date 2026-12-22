/**
 * Manual integration run against a live 3-validator arta-quantum devnet.
 *
 *   1. Connect + strict chain-ID assertion.
 *   2. Fund a fresh synthetic account from the faucet (devnet validator mnemonic).
 *   3. Execute a wallet-to-wallet transfer between two fresh synthetic accounts.
 *   4. Confirm balances and code == 0; write a keyless integration report.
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

  const faucetState = await adapter.getAccountState(faucet.address);
  log(
    `faucet balance: ${faucetState.balanceBase} ${adapter.metadata.baseDenom} (sequence ${faucetState.sequence})`,
  );

  const fund = await adapter.transferWithRetry({
    signer: faucet,
    toAddress: alice.address,
    amountBase: FUND_AMOUNT,
    memo: "arta-wallet integration fund",
    confirmRetry: async (fresh) => {
      log(`sequence mismatch during funding; retry approved with sequence ${fresh.sequence}`);
      return true;
    },
  });
  log(`fund tx: ${fund.txHash} height=${fund.confirmation.height} code=${fund.confirmation.code}`);
  const aliceAfterFund = await adapter.getAccountState(alice.address);
  log(`alice balance after fund: ${aliceAfterFund.balanceBase} ${adapter.metadata.baseDenom}`);

  const spend = await adapter.transferWithRetry({
    signer: alice,
    toAddress: bob.address,
    amountBase: SPEND_AMOUNT,
    memo: "arta-wallet integration spend",
    confirmRetry: async (fresh) => {
      log(`sequence mismatch during spend; retry approved with sequence ${fresh.sequence}`);
      return true;
    },
  });
  log(`spend tx: ${spend.txHash} height=${spend.confirmation.height} code=${spend.confirmation.code}`);

  const aliceFinal = await adapter.getAccountState(alice.address);
  const bobFinal = await adapter.getAccountState(bob.address);
  log(`alice final balance: ${aliceFinal.balanceBase} ${adapter.metadata.baseDenom}`);
  log(`bob final balance: ${bobFinal.balanceBase} ${adapter.metadata.baseDenom}`);

  if (aliceAfterFund.balanceBase !== FUND_AMOUNT) {
    throw new Error(`alice balance after funding is ${aliceAfterFund.balanceBase}, expected ${FUND_AMOUNT}`);
  }
  if (bobFinal.balanceBase !== SPEND_AMOUNT) {
    throw new Error(`bob balance is ${bobFinal.balanceBase}, expected ${SPEND_AMOUNT}`);
  }
  log(`RESULT: PASS`);
  await writeFile(OUT, lines.join("\n") + "\n", "utf8");
  console.log(`report written to ${OUT}`);
}

main().catch((error) => {
  console.error(`integration failed: ${(error as Error).message}`);
  process.exit(1);
});
