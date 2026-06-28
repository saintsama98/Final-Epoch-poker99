// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IPaymentVault — THE FROZEN BOUNDARY between the on-chain payment hook and the
///        off-chain backend. This interface is the contract both sides build against in
///        parallel. The backend's `chain-indexer` reads these events; the
///        `withdrawal-signer` produces the EIP-712 `WithdrawVoucher` this verifies.
///
/// SCOPE: deposit + withdraw of admin-whitelisted ERC-20 stablecoins on Polygon PoS.
///        No game logic, no chips, no price oracle on-chain. All stablecoins are ~$1, so
///        amounts are raw token units (respect each token's own decimals — see INTEGRATION.md).
///
/// Owned and implemented by: YOU (smart-contract side). The backend treats this as fixed.
/// If you change a signature or an event field, tell the backend — it is the wire format.
interface IPaymentVault {
    // ─────────────────────────────────────────────────────────────────────────────
    // EVENTS — the deposit/withdraw signal the backend indexer consumes.
    // The indexer keys idempotency on (transactionHash, logIndex); do NOT remove fields.
    // ─────────────────────────────────────────────────────────────────────────────

    /// Emitted when a player deposits a whitelisted stablecoin into the vault.
    /// `user` is the depositing wallet (matches client account.ts walletAddress).
    event Deposit(address indexed user, address indexed token, uint256 amount);

    /// Emitted when a withdrawal voucher is redeemed and tokens leave the vault.
    event Withdraw(
        address indexed user,
        address indexed token,
        uint256 amount,
        uint256 indexed nonce
    );

    /// Emitted when the admin adds/removes a stablecoin from the whitelist.
    event TokenWhitelisted(address indexed token, bool allowed);

    /// Emitted when the authorized withdrawal signer key is rotated.
    event SignerUpdated(address indexed previousSigner, address indexed newSigner);

    // ─────────────────────────────────────────────────────────────────────────────
    // WITHDRAWAL VOUCHER — the EIP-712 typed struct the backend signs and this verifies.
    // The EIP-712 domain + type hash MUST match the backend signer exactly (INTEGRATION.md).
    //   domain:  name="PixelPokerVault", version="1", chainId, verifyingContract=this
    //   type:    WithdrawVoucher(address user,address token,uint256 amount,uint256 nonce,uint256 expiry)
    // ─────────────────────────────────────────────────────────────────────────────
    struct WithdrawVoucher {
        address user;    // recipient (must equal msg.sender on redeem, or relayer-allowed)
        address token;   // whitelisted stablecoin to pay out
        uint256 amount;  // raw token units
        uint256 nonce;   // unique per voucher; single-use (replay guard)
        uint256 expiry;  // unix seconds; reverts if block.timestamp > expiry
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // FUNCTIONS
    // ─────────────────────────────────────────────────────────────────────────────

    /// Player deposits `amount` of whitelisted `token` (requires prior ERC-20 approve).
    /// Reverts if token not whitelisted. Emits Deposit.
    function deposit(address token, uint256 amount) external;

    /// Redeem a backend-signed withdrawal voucher. Verifies EIP-712 signature recovers to
    /// the authorized signer, the nonce is unused, expiry not passed, token whitelisted.
    /// Marks nonce used, transfers tokens, emits Withdraw.
    function withdraw(WithdrawVoucher calldata voucher, bytes calldata signature) external;

    /// Admin: add/remove a stablecoin from the whitelist. Emits TokenWhitelisted.
    function setToken(address token, bool allowed) external;

    /// Admin: rotate the authorized withdrawal-signer key. Emits SignerUpdated.
    function setSigner(address newSigner) external;

    // ── Views the backend / client may read ──────────────────────────────────────
    function whitelistedTokens(address token) external view returns (bool);
    function usedNonces(uint256 nonce) external view returns (bool);
    function signer() external view returns (address);
}
