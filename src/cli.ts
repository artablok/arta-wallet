/**
 * Minimal headless CLI for the Arta Quantum devnet vertical slice.
 *
 * Online helpers:
 *   status                     node chain ID + wrong-network guard
 *   balance <address>          account state (number, sequence, uarta)
 *   transfer <to> <amount>     one-shot transfer (dry-run unless --yes)
 *
 * Offline envelope phases (quote -> sign -> broadcast -> confirm):
 *   quote --to ADDR --amount N --out FILE
 *   sign --in FILE --out FILE [--allow-sequence-reuse]
 *   broadcast --in FILE
 *   confirm --txhash HASH
 *
 * The signing key comes from the ARTAWALLET_MNEMONIC environment variable
 * (devnet-only synthetic mnemonics). It is never printed. Envelope files
 * are written atomically with mode 0600 and are never overwritten.
 */

import { readFileSync } from "node:fs";

import { ArtaQuantumDevnetAdapter } from "./arta-quantum-devnet.js";
import { createMnemonicSigner } from "./signer.js";
import { validateAmountBase } from "./validate.js";
import { writeEnvelopeAtomic } from "./envelope.js";
import { broadcastEnvelope, confirmEnvelope, quoteTransferEnvelope, signEnvelope } from "./offline.js";
import { FAUCET_DEFAULT_AMOUNT, grantFaucet } from "./faucet.js";

function usage(): never {
  console.error(
    [
      "usage:",
      "  arta-wallet status",
      "  arta-wallet balance <address>",
      "  arta-wallet transfer <to> <amount-uarta> [--memo TEXT] [--yes]",
      "  arta-wallet quote --to <address> --amount <uarta> --out <file> [--memo TEXT]",
      "  arta-wallet sign --in <file> --out <file> [--allow-sequence-reuse]",
      "  arta-wallet broadcast --in <file>",
      "  arta-wallet confirm --txhash <hash>",
      "  arta-wallet faucet --to <address> [--amount <uarta>] [--state <file>]",
      "",
      "env: ARTAWALLET_MNEMONIC (required for transfer/quote; never logged)",
    ].join("\n"),
  );
  process.exit(2);
}

function flag(flags: string[], name: string): string | undefined {
  const idx = flags.indexOf(name);
  return idx >= 0 ? flags[idx + 1] : undefined;
}

async function mnemonicSigner(adapter: ArtaQuantumDevnetAdapter) {
  const mnemonic = process.env["ARTAWALLET_MNEMONIC"];
  if (!mnemonic) {
    console.error("ARTAWALLET_MNEMONIC is required for this command");
    process.exit(2);
  }
  return createMnemonicSigner(mnemonic, adapter.metadata.bech32Prefix);
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

async function main(): Promise<void> {
  const [, , command, ...rest] = process.argv;
  const adapter = new ArtaQuantumDevnetAdapter({
    metadata: { rpcUrl: process.env["ARTA_RPC"] ?? "http://127.0.0.1:26657" },
  });

  switch (command) {
    case "status": {
      const nodeChainId = await adapter.nodeChainId();
      try {
        await adapter.assertChainId();
        console.log(`chain-id OK: ${nodeChainId}`);
      } catch (error) {
        console.error((error as Error).message);
        process.exit(1);
      }
      return;
    }

    case "balance": {
      const [address] = rest;
      if (!address) usage();
      const state = await adapter.getAccountState(address);
      console.log(
        JSON.stringify(
          {
            address: state.address,
            accountNumber: state.accountNumber.toString(),
            sequence: state.sequence.toString(),
            balanceBase: state.balanceBase,
          },
          null,
          2,
        ),
      );
      return;
    }

    case "transfer": {
      const [to, amount, ...flags] = rest;
      if (!to || !amount) usage();
      const yes = flags.includes("--yes");
      const memo = flag(flags, "--memo") ?? "";
      validateAmountBase(amount);
      const signer = await mnemonicSigner(adapter);
      const unsigned = await adapter.buildTransfer({
        fromAddress: signer.address,
        toAddress: to,
        amountBase: amount,
        memo,
      });
      const fee = await adapter.estimateFee(unsigned, signer);
      console.log(
        JSON.stringify(
          {
            from: signer.address,
            to,
            amountBase: amount,
            feeBase: fee.feeBase,
            gasLimit: fee.gasLimit.toString(),
            chainId: adapter.metadata.chainId,
          },
          null,
          2,
        ),
      );
      if (!yes) {
        console.log("dry-run only; re-run with --yes to broadcast");
        return;
      }
      const { txHash, confirmation } = await adapter.transferWithRetry({
        signer,
        toAddress: to,
        amountBase: amount,
        memo,
        confirmRetry: async () => {
          console.error("sequence mismatch; refusing automatic re-sign in CLI");
          return false;
        },
      });
      console.log(
        JSON.stringify({ txHash, height: confirmation.height.toString(), success: confirmation.success }),
      );
      return;
    }

    case "quote": {
      const to = flag(rest, "--to");
      const amount = flag(rest, "--amount");
      const out = flag(rest, "--out");
      const memo = flag(rest, "--memo") ?? "";
      if (!to || !amount || !out) usage();
      validateAmountBase(amount);
      const signer = await mnemonicSigner(adapter);
      const envelope = await quoteTransferEnvelope(adapter, signer, {
        toAddress: to,
        amountBase: amount,
        memo,
      });
      writeEnvelopeAtomic(out, envelope);
      console.log(`unsigned envelope written to ${out} (requestId ${envelope.requestId})`);
      return;
    }

    case "sign": {
      const input = flag(rest, "--in");
      const out = flag(rest, "--out");
      if (!input || !out) usage();
      const signer = await mnemonicSigner(adapter);
      const envelope = readJson(input);
      const signed = await signEnvelope(adapter, signer, envelope, {
        allowSequenceReuse: rest.includes("--allow-sequence-reuse"),
      });
      writeEnvelopeAtomic(out, signed);
      console.log(`signed envelope written to ${out} (requestSha256 ${signed.requestSha256.slice(0, 16)}…)`);
      return;
    }

    case "broadcast": {
      const input = flag(rest, "--in");
      if (!input) usage();
      const signed = readJson(input);
      const { txHash } = await broadcastEnvelope(adapter, signed);
      console.log(`broadcast accepted, txhash: ${txHash}`);
      return;
    }

    case "faucet": {
      const to = flag(rest, "--to");
      const amount = flag(rest, "--amount") ?? FAUCET_DEFAULT_AMOUNT;
      const statePath = flag(rest, "--state") ?? "faucet-state.json";
      if (!to) usage();
      const signer = await mnemonicSigner(adapter);
      const { txHash, height } = await grantFaucet({
        signer,
        toAddress: to,
        amountBase: amount,
        statePath,
        rpcUrl: process.env["ARTA_RPC"] ?? "http://127.0.0.1:26657",
      });
      console.log(JSON.stringify({ txHash, height: height.toString(), to, amountBase: amount }));
      return;
    }

    case "confirm": {
      const txHash = flag(rest, "--txhash");
      if (!txHash) usage();
      const result = await confirmEnvelope(adapter, txHash);
      console.log(JSON.stringify({ txHash, height: result.height.toString(), code: result.code }));
      return;
    }

    default:
      usage();
  }
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
