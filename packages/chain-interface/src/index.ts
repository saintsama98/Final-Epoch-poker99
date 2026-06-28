// ─────────────────────────────────────────────────────────────────────────────
// CHAIN INTERFACE — the TypeScript mirror of contracts/src/IPaymentVault.sol.
// This is the off-chain half of the frozen boundary. The backend's chain-indexer and
// withdrawal-signer import these types; they must stay in lockstep with the Solidity.
// NOTHING here imports the game contract (@pixelpoker/contract) — value-edge only.
// ─────────────────────────────────────────────────────────────────────────────

/** Polygon chain ids. Use AMOY for testing, MAINNET for production. */
export const CHAIN = {
  POLYGON_MAINNET: 137,
  POLYGON_AMOY: 80002,
} as const;
export type ChainId = (typeof CHAIN)[keyof typeof CHAIN];

/** The EIP-712 domain. MUST match PaymentVault's domain byte-for-byte. */
export interface VaultDomain {
  name: 'PixelPokerVault';
  version: '1';
  chainId: ChainId;
  verifyingContract: `0x${string}`; // the deployed PaymentVault address
}

/** The EIP-712 typed-data definition for a withdrawal voucher (ethers/viem shape). */
export const WITHDRAW_VOUCHER_TYPES = {
  WithdrawVoucher: [
    { name: 'user', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
  ],
} as const;

/** A withdrawal voucher — the backend signs this; the contract verifies + redeems it. */
export interface WithdrawVoucher {
  user: `0x${string}`;
  token: `0x${string}`;
  amount: bigint; // raw token units (respect token decimals)
  nonce: bigint; // unique, single-use
  expiry: bigint; // unix seconds
}

/** A signed voucher as handed to the client to redeem on-chain. */
export interface SignedWithdrawVoucher {
  voucher: WithdrawVoucher;
  signature: `0x${string}`;
}

// ── Event shapes the indexer decodes (names/fields match IPaymentVault events) ──────
export interface DepositEvent {
  user: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  // provenance — the indexer's idempotency key into the ledger
  txHash: `0x${string}`;
  logIndex: number;
  blockNumber: number;
}

export interface WithdrawEvent {
  user: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  nonce: bigint;
  txHash: `0x${string}`;
  logIndex: number;
  blockNumber: number;
}

// ── Token registry (mirrors the on-chain whitelist; all entries are ~$1 stablecoins) ──
export interface StableToken {
  address: `0x${string}`;
  symbol: string;
  decimals: number; // USDC/USDT = 6, DAI = 18 — the indexer normalizes to CHIP_DECIMALS
}

/**
 * Canonical chip unit. Chips are tracked off-chain in fixed 6-decimal "micro-dollar"
 * units regardless of the deposited token's decimals. The indexer normalizes on credit;
 * the signer denormalizes on withdraw. (1 chip-unit = 1e-6 USD; 1 USDC = 1_000_000 units.)
 */
export const CHIP_DECIMALS = 6;

/** Normalize a raw token amount to canonical chip units. */
export function toChipUnits(rawAmount: bigint, tokenDecimals: number): bigint {
  if (tokenDecimals === CHIP_DECIMALS) return rawAmount;
  if (tokenDecimals > CHIP_DECIMALS)
    return rawAmount / 10n ** BigInt(tokenDecimals - CHIP_DECIMALS);
  return rawAmount * 10n ** BigInt(CHIP_DECIMALS - tokenDecimals);
}

/** Denormalize canonical chip units back to a token's raw amount (for withdrawal). */
export function fromChipUnits(chipUnits: bigint, tokenDecimals: number): bigint {
  if (tokenDecimals === CHIP_DECIMALS) return chipUnits;
  if (tokenDecimals > CHIP_DECIMALS)
    return chipUnits * 10n ** BigInt(tokenDecimals - CHIP_DECIMALS);
  return chipUnits / 10n ** BigInt(CHIP_DECIMALS - tokenDecimals);
}

/** The minimal ABI fragment the indexer/signer need (events + the two functions). */
export const PAYMENT_VAULT_ABI = [
  'event Deposit(address indexed user, address indexed token, uint256 amount)',
  'event Withdraw(address indexed user, address indexed token, uint256 amount, uint256 indexed nonce)',
  'event TokenWhitelisted(address indexed token, bool allowed)',
  'event SignerUpdated(address indexed previousSigner, address indexed newSigner)',
  'function deposit(address token, uint256 amount)',
  'function withdraw((address user,address token,uint256 amount,uint256 nonce,uint256 expiry) voucher, bytes signature)',
  'function setToken(address token, bool allowed)',
  'function setSigner(address newSigner)',
  'function whitelistedTokens(address) view returns (bool)',
  'function usedNonces(uint256) view returns (bool)',
  'function signer() view returns (address)',
] as const;
