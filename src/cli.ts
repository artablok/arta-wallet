/**
 * Minimal headless CLI for the Arta Quantum devnet vertical slice.
 *
 *   status                     node chain ID + wrong-network check
 *   balance <address>          account state (number, sequence, uarta)
 *   transfer <to> <amount>     build + simulate; broadcast only with --yes
 *
 * The signing key comes from the ARTAWALLET_MNEMONIC environment variable
 * (devnet-only synthetic mnemonics). It is never printed.
 */

import { ArtaQuantumDevnetAdapter } from "./arta-quantum-devnet.js";
import { createMnemonicSigner } from "./signer.js";
import { validateAmountBase } from "./validate.js";

function usage(): never {
  console.error(
    [
      "usage:",
      "  arta-wallet status",
      "  arta-wallet balance <address>",
      "  arta-wallet transfer <to> <amount-uarta> [--memo TEXT] [--yes]",
      "",
      "env: ARTAWALLET_MNEMONIC (required for transfer; never logged)",
    ].join("\n"),
  );
  process.exit(2);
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
      const memoIdx = flags.indexOf("--memo");
      const memo = memoIdx >= 0 ? (flags[memoIdx + 1] ?? "") : "";
      const mnemonic = process.env["ARTAWALLET_MNEMONIC"];
      if (!mnemonic) {
        console.error("ARTAWALLET_MNEMONIC is required for transfer");
        process.exit(2);
      }
      validateAmountBase(amount);

      const signer = await createMnemonicSigner(mnemonic, adapter.metadata.bech32Prefix);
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

    default:
      usage();
  }
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
