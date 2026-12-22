/**
 * Network-agnostic adapter boundary for Arta Wallet.
 *
 * Every chain integration implements NetworkAdapter. Generic wallet logic
 * (fee review, signing policy, confirmation handling) must never branch on
 * chain identity outside an adapter — a new network is a new adapter plus
 * metadata and test vectors.
 *
 * Reference spec: arta-quantum docs/wallet-integration.md (section 7).
 */

export interface ChainMetadata {
  /** Exact chain ID every signature and broadcast is bound to. */
  readonly chainId: string;
  /** Bech32 human-readable prefix for account addresses. */
  readonly bech32Prefix: string;
  /** Base denomination (smallest unit). */
  readonly baseDenom: string;
  /** Display denomination name. */
  readonly displayDenom: string;
  /** Conversion exponent: 1 display = 10^decimals base. */
  readonly decimals: number;
  /** CometBFT RPC endpoint, e.g. http://127.0.0.1:26657 */
  readonly rpcUrl: string;
}

export interface AccountState {
  readonly address: string;
  readonly accountNumber: bigint;
  readonly sequence: bigint;
  /** Base-denom balance as a decimal string. */
  readonly balanceBase: string;
}

export interface TransferParams {
  readonly fromAddress: string;
  readonly toAddress: string;
  /** Amount in base units (uarta), integer string. */
  readonly amountBase: string;
  readonly memo?: string;
}

export interface FeeQuote {
  readonly gasLimit: bigint;
  /** Fee in base units, integer string. */
  readonly feeBase: string;
  /** Gas price in base units per gas unit, decimal string. */
  readonly gasPriceBase: string;
  /** Denom of feeBase and gasPriceBase � must equal the chain base denom. */
  readonly feeDenom: string;
}

export interface UnsignedTransfer {
  readonly params: TransferParams;
  readonly accountNumber: bigint;
  readonly sequence: bigint;
}

export interface BroadcastResult {
  readonly txHash: string;
  readonly accepted: boolean;
}

export interface Confirmation {
  readonly txHash: string;
  readonly height: bigint;
  readonly code: number;
  readonly success: boolean;
}

/** Opaque in-memory key handle; raw keys never leave the signer module. */
export interface KeyHandle {
  readonly address: string;
}

export class WrongNetworkError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`wrong network: expected chain ID "${expected}", node reports "${actual}"`);
    this.name = "WrongNetworkError";
  }
}

export class AddressFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AddressFormatError";
  }
}

export class FeeDenomError extends Error {
  constructor(readonly denom: string) {
    super(`fee denom mismatch: expected strict "${denom}" on this chain`);
    this.name = "FeeDenomError";
  }
}

export class SequenceMismatchError extends Error {
  constructor(
    readonly address: string,
    readonly expected: bigint,
    readonly actual: bigint,
  ) {
    super(`account sequence mismatch for ${address}: expected ${expected}, node has ${actual}`);
    this.name = "SequenceMismatchError";
  }
}

export class BroadcastError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = "BroadcastError";
  }
}

export class ConfirmationTimeoutError extends Error {
  constructor(readonly txHash: string) {
    super(`transaction ${txHash} was not included within the confirmation window`);
    this.name = "ConfirmationTimeoutError";
  }
}

/**
 * Returns true to approve re-signing with the refreshed account state.
 * Implementations must obtain explicit user confirmation.
 */
export type RetryConfirmation = (fresh: AccountState) => Promise<boolean>;

export interface NetworkAdapter {
  readonly metadata: ChainMetadata;

  /**
   * Fetches the node's chain ID and enforces it matches metadata.chainId.
   * Every signing/broadcast path calls this first; mismatch => throw
   * WrongNetworkError and refuse to proceed.
   */
  assertChainId(): Promise<void>;

  /** Validates a Bech32 account address for this chain (prefix + length). */
  validateAddress(address: string): void;

  /** Account number, sequence and base-denom balance. */
  getAccountState(address: string): Promise<AccountState>;

  /** Builds an unsigned transfer against current account state. */
  buildTransfer(params: TransferParams): Promise<UnsignedTransfer>;

  /** Simulates the transfer and quotes gas/fee in the strict base denom. */
  estimateFee(unsigned: UnsignedTransfer, signer: KeyHandle): Promise<FeeQuote>;

  /**
   * Signs SIGN_MODE_DIRECT. The SignDoc carries body_bytes, auth_info_bytes,
   * chain_id and account_number (sequence is inside auth_info_bytes).
   */
  sign(unsigned: UnsignedTransfer, fee: FeeQuote, key: KeyHandle): Promise<Uint8Array>;

  /** Broadcasts a signed transaction. Throws BroadcastError on node errors. */
  broadcast(signedTx: Uint8Array): Promise<BroadcastResult>;

  /**
   * Waits for inclusion and verifies code == 0.
   * On "account sequence mismatch" the caller is expected to re-query state
   * and re-sign only after RetryConfirmation approves.
   */
  confirm(txHash: string, timeoutMs?: number): Promise<Confirmation>;
}
