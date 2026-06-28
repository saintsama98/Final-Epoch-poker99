// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPaymentVault} from "./IPaymentVault.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title PaymentVault — REFERENCE DRAFT of the only on-chain component.
/// @notice This is a starting point owned by the smart-contract side. Treat it as a draft to
///         harden/replace — the BACKEND only depends on the IPaymentVault boundary, not on this
///         implementation. Build it however you like as long as it conforms to IPaymentVault and
///         the EIP-712 domain in INTEGRATION.md.
///
/// @dev Deposits of whitelisted ERC-20 stablecoins are held in this contract. Withdrawals are
///      authorized off-chain by the backend `signer` via EIP-712 vouchers (single-use nonces).
///      No game logic, no chips, no oracle on-chain. MUST be audited before mainnet.
contract PaymentVault is IPaymentVault, EIP712, AccessControl, Pausable {
    using SafeERC20 for IERC20;

    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");

    bytes32 private constant _VOUCHER_TYPEHASH = keccak256(
        "WithdrawVoucher(address user,address token,uint256 amount,uint256 nonce,uint256 expiry)"
    );

    address private _signer;
    mapping(address => bool) private _whitelisted;
    mapping(uint256 => bool) private _usedNonces;

    error TokenNotWhitelisted(address token);
    error VoucherExpired();
    error NonceAlreadyUsed(uint256 nonce);
    error BadSignature();
    error NotVoucherUser();
    error ZeroAddress();

    /// @param admin   address granted ADMIN_ROLE (whitelist, signer rotation, pause)
    /// @param signer_ the backend withdrawal-signer key's address
    constructor(address admin, address signer_) EIP712("PixelPokerVault", "1") {
        if (admin == address(0) || signer_ == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ADMIN_ROLE, admin);
        _signer = signer_;
        emit SignerUpdated(address(0), signer_);
    }

    // ── Deposit ──────────────────────────────────────────────────────────────────
    function deposit(address token, uint256 amount) external whenNotPaused {
        if (!_whitelisted[token]) revert TokenNotWhitelisted(token);
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        emit Deposit(msg.sender, token, amount);
    }

    // ── Withdraw (EIP-712 voucher) ─────────────────────────────────────────────────
    function withdraw(WithdrawVoucher calldata v, bytes calldata signature)
        external
        whenNotPaused
    {
        if (block.timestamp > v.expiry) revert VoucherExpired();
        if (_usedNonces[v.nonce]) revert NonceAlreadyUsed(v.nonce);
        if (!_whitelisted[v.token]) revert TokenNotWhitelisted(v.token);
        if (msg.sender != v.user) revert NotVoucherUser(); // relax here if you allow relayers

        bytes32 structHash = keccak256(
            abi.encode(_VOUCHER_TYPEHASH, v.user, v.token, v.amount, v.nonce, v.expiry)
        );
        address recovered = ECDSA.recover(_hashTypedDataV4(structHash), signature);
        if (recovered != _signer) revert BadSignature();

        _usedNonces[v.nonce] = true;
        IERC20(v.token).safeTransfer(v.user, v.amount);
        emit Withdraw(v.user, v.token, v.amount, v.nonce);
    }

    // ── Admin ───────────────────────────────────────────────────────────────────
    function setToken(address token, bool allowed) external onlyRole(ADMIN_ROLE) {
        if (token == address(0)) revert ZeroAddress();
        _whitelisted[token] = allowed;
        emit TokenWhitelisted(token, allowed);
    }

    function setSigner(address newSigner) external onlyRole(ADMIN_ROLE) {
        if (newSigner == address(0)) revert ZeroAddress();
        emit SignerUpdated(_signer, newSigner);
        _signer = newSigner;
    }

    function pause() external onlyRole(ADMIN_ROLE) { _pause(); }
    function unpause() external onlyRole(ADMIN_ROLE) { _unpause(); }

    // ── Views ─────────────────────────────────────────────────────────────────────
    function whitelistedTokens(address token) external view returns (bool) {
        return _whitelisted[token];
    }

    function usedNonces(uint256 nonce) external view returns (bool) {
        return _usedNonces[nonce];
    }

    function signer() external view returns (address) {
        return _signer;
    }
}
