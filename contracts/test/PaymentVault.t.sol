// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PaymentVault} from "../src/PaymentVault.sol";
import {IPaymentVault} from "../src/IPaymentVault.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract MockStable is ERC20 {
    uint8 private immutable _dec;
    constructor(uint8 d) ERC20("Mock USD", "mUSD") { _dec = d; }
    function decimals() public view override returns (uint8) { return _dec; }
    function mint(address to, uint256 amt) external { _mint(to, amt); }
}

/// Starter tests for the reference PaymentVault. The withdraw test demonstrates the exact
/// EIP-712 flow the backend signer will use — this is the "first integration test" surface.
contract PaymentVaultTest is Test {
    PaymentVault vault;
    MockStable usdc;
    address admin = address(0xA11CE);
    uint256 signerPk = 0xB0B; // backend signer private key (test only)
    address signerAddr;
    address user = address(0xCAFE);

    bytes32 constant VOUCHER_TYPEHASH = keccak256(
        "WithdrawVoucher(address user,address token,uint256 amount,uint256 nonce,uint256 expiry)"
    );

    function setUp() public {
        signerAddr = vm.addr(signerPk);
        vault = new PaymentVault(admin, signerAddr);
        usdc = new MockStable(6);
        vm.prank(admin);
        vault.setToken(address(usdc), true);
        usdc.mint(user, 1_000e6);
        usdc.mint(address(vault), 1_000e6); // vault float for withdrawals
    }

    function test_Deposit() public {
        vm.startPrank(user);
        usdc.approve(address(vault), 100e6);
        vault.deposit(address(usdc), 100e6);
        vm.stopPrank();
        assertEq(usdc.balanceOf(address(vault)), 1_100e6);
    }

    function test_RevertWhen_DepositNotWhitelisted() public {
        MockStable other = new MockStable(6);
        other.mint(user, 10e6);
        vm.startPrank(user);
        other.approve(address(vault), 10e6);
        vm.expectRevert(abi.encodeWithSelector(PaymentVault.TokenNotWhitelisted.selector, address(other)));
        vault.deposit(address(other), 10e6);
        vm.stopPrank();
    }

    function _domainSeparator() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("PixelPokerVault")),
                keccak256(bytes("1")),
                block.chainid,
                address(vault)
            )
        );
    }

    function _sign(IPaymentVault.WithdrawVoucher memory v) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(abi.encode(VOUCHER_TYPEHASH, v.user, v.token, v.amount, v.nonce, v.expiry));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        return abi.encodePacked(r, s, vv);
    }

    function test_WithdrawWithValidVoucher() public {
        IPaymentVault.WithdrawVoucher memory v = IPaymentVault.WithdrawVoucher({
            user: user, token: address(usdc), amount: 50e6, nonce: 1, expiry: block.timestamp + 1 hours
        });
        bytes memory sig = _sign(v);
        vm.prank(user);
        vault.withdraw(v, sig);
        assertEq(usdc.balanceOf(user), 1_050e6);
        assertTrue(vault.usedNonces(1));
    }

    function test_RevertWhen_NonceReused() public {
        IPaymentVault.WithdrawVoucher memory v = IPaymentVault.WithdrawVoucher({
            user: user, token: address(usdc), amount: 50e6, nonce: 1, expiry: block.timestamp + 1 hours
        });
        bytes memory sig = _sign(v);
        vm.prank(user);
        vault.withdraw(v, sig);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PaymentVault.NonceAlreadyUsed.selector, uint256(1)));
        vault.withdraw(v, sig);
    }

    // NOTE: the reference PaymentVault does not expose its domain separator. Either add a tiny
    // `exposedDomainSeparator()` helper for tests, or reconstruct the EIP-712 digest with the
    // known domain {name:"PixelPokerVault", version:"1", chainId, verifyingContract:vault}.
    // Claude will provide a fixed cross-language test vector so this matches the backend signer.
}
