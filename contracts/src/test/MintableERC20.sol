// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MintableERC20 — a trivial mintable ERC-20 with configurable decimals.
/// @notice TEST ONLY. Used on Anvil / local deployments to stand in for a ~$1 stablecoin
///         (USDC-style 6 decimals by default). Anyone can mint — never deploy to a real network.
contract MintableERC20 is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_)
        ERC20(name_, symbol_)
    {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice Mint `amount` raw token units to `to`. Unrestricted — test fixture only.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
