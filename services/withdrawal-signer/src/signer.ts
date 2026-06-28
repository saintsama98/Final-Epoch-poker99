// ─────────────────────────────────────────────────────────────────────────────
// WithdrawalSigner — produces EIP-712 WithdrawVouchers signed by the authorized
// signer key. This is the ONLY place that authorizes value leaving the vault.
//
// The EIP-712 domain + voucher type are FROZEN (see INTEGRATION.md §3). They are
// imported from @pixelpoker/chain-interface so the signer can never drift from the
// Solidity verifier. If a signature ever fails to verify on-chain, the bug is here
// or in the contract's domain — not in the wire format, which is shared.
// ─────────────────────────────────────────────────────────────────────────────
import { privateKeyToAccount } from 'viem/accounts';
import type { PrivateKeyAccount } from 'viem';
import {
  WITHDRAW_VOUCHER_TYPES,
  type VaultDomain,
  type WithdrawVoucher,
  type SignedWithdrawVoucher,
} from '@pixelpoker/chain-interface';

/** A loosely-typed voucher request as it arrives over HTTP/JSON (numbers as strings). */
export interface VoucherRequest {
  user: `0x${string}`;
  token: `0x${string}`;
  amount: bigint | string | number;
  nonce: bigint | string | number;
  expiry: bigint | string | number;
}

export interface WithdrawalSignerOptions {
  /** The authorized signer private key (env SIGNER_PRIVATE_KEY). Whose address you set via setSigner(). */
  privateKey: `0x${string}`;
  /** 137 (mainnet) | 80002 (Amoy) — the chain the vault is deployed on. */
  chainId: number;
  /** The deployed PaymentVault address (EIP-712 verifyingContract). */
  verifyingContract: `0x${string}`;
}

export class WithdrawalSigner {
  /** The signer's public address — set this on-chain via PaymentVault.setSigner(). */
  readonly signerAddress: `0x${string}`;

  private readonly account: PrivateKeyAccount;
  private readonly domain: VaultDomain;

  constructor(opts: WithdrawalSignerOptions) {
    this.account = privateKeyToAccount(opts.privateKey);
    this.signerAddress = this.account.address;
    // The FROZEN domain. name/version are literals; chainId + verifyingContract are deployment-specific.
    this.domain = {
      name: 'PixelPokerVault',
      version: '1',
      chainId: opts.chainId as VaultDomain['chainId'],
      verifyingContract: opts.verifyingContract,
    };
  }

  /** The EIP-712 domain this signer is bound to (useful for tests / debugging). */
  get eip712Domain(): VaultDomain {
    return this.domain;
  }

  /**
   * Sign a WithdrawVoucher. Returns the voucher (with bigint fields) plus a 65-byte
   * signature that PaymentVault.withdraw() will recover to `signerAddress`.
   */
  async signVoucher(req: VoucherRequest): Promise<SignedWithdrawVoucher> {
    const voucher: WithdrawVoucher = {
      user: req.user,
      token: req.token,
      amount: BigInt(req.amount),
      nonce: BigInt(req.nonce),
      expiry: BigInt(req.expiry),
    };

    const signature = await this.account.signTypedData({
      domain: this.domain,
      types: WITHDRAW_VOUCHER_TYPES,
      primaryType: 'WithdrawVoucher',
      message: voucher,
    });

    return { voucher, signature };
  }
}
