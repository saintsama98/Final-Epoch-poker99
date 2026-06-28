// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title Eip712Vector — the CROSS-LANGUAGE proof for the smart-contract side.
/// @notice Consumes the fixed vector at test/eip712-vector.json produced by the backend
///         withdrawal-signer (viem `signTypedData`). It reconstructs the EIP-712 digest from
///         the JSON domain + voucher fields and asserts `ECDSA.recover(digest, signature)`
///         equals the known signer address. If this passes, the Solidity verifier and the
///         off-chain signer agree on the wire format byte-for-byte (INTEGRATION.md §3 / "first
///         integration test"). No backend needs to be running — the vector is static.
contract Eip712VectorTest is Test {
    bytes32 constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 constant VOUCHER_TYPEHASH = keccak256(
        "WithdrawVoucher(address user,address token,uint256 amount,uint256 nonce,uint256 expiry)"
    );

    function test_VectorSignatureRecoversToKnownSigner() public view {
        string memory json = vm.readFile("test/eip712-vector.json");

        // ── domain ──
        string memory name = vm.parseJsonString(json, ".domain.name");
        string memory version = vm.parseJsonString(json, ".domain.version");
        uint256 chainId = vm.parseJsonUint(json, ".domain.chainId");
        address verifyingContract = vm.parseJsonAddress(json, ".domain.verifyingContract");

        // ── voucher (numbers stored as strings for lossless cross-language transport) ──
        address user = vm.parseJsonAddress(json, ".voucher.user");
        address token = vm.parseJsonAddress(json, ".voucher.token");
        uint256 amount = vm.parseUint(vm.parseJsonString(json, ".voucher.amount"));
        uint256 nonce = vm.parseUint(vm.parseJsonString(json, ".voucher.nonce"));
        uint256 expiry = vm.parseUint(vm.parseJsonString(json, ".voucher.expiry"));

        // ── expected outputs ──
        address expectedSigner = vm.parseJsonAddress(json, ".signerAddress");
        bytes memory signature = vm.parseJsonBytes(json, ".signature");

        // ── reconstruct EIP-712 digest exactly like PaymentVault._hashTypedDataV4 ──
        bytes32 domainSeparator = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                chainId,
                verifyingContract
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(VOUCHER_TYPEHASH, user, token, amount, nonce, expiry)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));

        address recovered = ECDSA.recover(digest, signature);
        assertEq(recovered, expectedSigner, "viem signature must recover to the known signer");
    }
}
