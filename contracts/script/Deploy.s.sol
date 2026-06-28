// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {PaymentVault} from "../src/PaymentVault.sol";
import {MintableERC20} from "../src/test/MintableERC20.sol";

/// @title Deploy — deploys PaymentVault + a test MintableERC20 and whitelists the token.
/// @notice Intended for Anvil / local & testnet use. Reads admin + signer from env, falling
///         back to the default Anvil account #0 (admin) and account #1's address (signer) so
///         `forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast`
///         works out-of-the-box against a fresh `anvil`.
///
/// Env (all optional, sensible Anvil defaults):
///   PRIVATE_KEY     deployer key            (default: Anvil account #0)
///   VAULT_ADMIN     ADMIN_ROLE holder       (default: deployer address)
///   VAULT_SIGNER    withdrawal-signer addr  (default: Anvil account #1 address)
contract Deploy is Script {
    // Anvil deterministic accounts (test mnemonic) — TEST ONLY.
    uint256 internal constant ANVIL_PK_0 =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    address internal constant ANVIL_ADDR_1 =
        0x70997970C51812dc3A010C7d01b50e0d17dc79C8;

    function run() external returns (PaymentVault vault, MintableERC20 token) {
        uint256 deployerPk = vm.envOr("PRIVATE_KEY", ANVIL_PK_0);
        address deployer = vm.addr(deployerPk);
        address admin = vm.envOr("VAULT_ADMIN", deployer);
        address signer = vm.envOr("VAULT_SIGNER", ANVIL_ADDR_1);

        vm.startBroadcast(deployerPk);

        vault = new PaymentVault(admin, signer);
        token = new MintableERC20("Test USD Coin", "tUSDC", 6);

        // Whitelist the test token. Only works if `admin` is the broadcaster (deployer).
        // When VAULT_ADMIN is overridden to a non-deployer, whitelist it separately as that admin.
        if (admin == deployer) {
            vault.setToken(address(token), true);
        }

        vm.stopBroadcast();

        console2.log("PaymentVault:", address(vault));
        console2.log("MintableERC20 (tUSDC):", address(token));
        console2.log("admin:", admin);
        console2.log("signer:", signer);
    }
}
