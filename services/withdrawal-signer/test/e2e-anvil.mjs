// ─────────────────────────────────────────────────────────────────────────────
// CROSS-LANGUAGE E2E PROOF — viem-signed voucher verifies inside the Solidity contract.
//
// What it does (against a LOCAL Anvil at 127.0.0.1:8545, started separately):
//   1. Deploys PaymentVault + MintableERC20 from the forge-compiled artifacts (../../../contracts/out).
//   2. Whitelists the token; mints float to the vault and balance to a user.
//   3. Uses the REAL WithdrawalSigner (TS, run via tsx) to sign a WithdrawVoucher with the
//      FROZEN EIP-712 domain (chainId read live from Anvil, verifyingContract = the vault).
//   4. Sends withdraw(voucher, signature) on-chain → asserts it SUCCEEDS and the user balance grew.
//   5. Re-sends the SAME voucher → asserts the contract REVERTS (nonce replay guard).
//
// Run:  cd services/withdrawal-signer && anvil & ; npm run e2e   (see README.md)
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  createPublicClient,
  createWalletClient,
  http,
  getContract,
  parseAbi,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { anvil } from 'viem/chains';
import { PAYMENT_VAULT_ABI } from '@pixelpoker/chain-interface';
import { WithdrawalSigner } from '../src/signer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(__dirname, '../../../contracts/out');

// Anvil deterministic accounts (TEST ONLY).
const DEPLOYER_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'; // acct #0
const SIGNER_PK = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'; // acct #1
const USER_PK = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a'; // acct #2

const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const VAULT_ABI = parseAbi(PAYMENT_VAULT_ABI);

function artifact(file, contract) {
  const json = JSON.parse(readFileSync(resolve(OUT, file), 'utf8'));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`✗ ASSERT FAILED: ${msg}`);
    process.exit(1);
  }
  console.log(`✓ ${msg}`);
}

async function deploy(wallet, pub, art, args) {
  const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, args });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (!receipt.contractAddress) throw new Error('deploy: no contractAddress in receipt');
  return receipt.contractAddress;
}

async function main() {
  const deployer = privateKeyToAccount(DEPLOYER_PK);
  const signerAcct = privateKeyToAccount(SIGNER_PK);
  const user = privateKeyToAccount(USER_PK);

  const pub = createPublicClient({ chain: anvil, transport: http(RPC) });
  const adminWallet = createWalletClient({ account: deployer, chain: anvil, transport: http(RPC) });
  const userWallet = createWalletClient({ account: user, chain: anvil, transport: http(RPC) });

  const chainId = await pub.getChainId();
  console.log(`[e2e] connected to Anvil chainId=${chainId} at ${RPC}`);

  // 1. Deploy MintableERC20 (6-decimal test stablecoin) + PaymentVault(admin, signer).
  const erc20Art = artifact('MintableERC20.sol/MintableERC20.json');
  const vaultArt = artifact('PaymentVault.sol/PaymentVault.json');

  const tokenAddr = await deploy(adminWallet, pub, erc20Art, ['Test USD Coin', 'tUSDC', 6]);
  const vaultAddr = await deploy(adminWallet, pub, vaultArt, [deployer.address, signerAcct.address]);
  console.log(`[e2e] token=${tokenAddr} vault=${vaultAddr} signer=${signerAcct.address}`);

  const token = getContract({ address: tokenAddr, abi: erc20Art.abi, client: { public: pub, wallet: adminWallet } });
  const vault = getContract({ address: vaultAddr, abi: VAULT_ABI, client: { public: pub, wallet: adminWallet } });

  // 2. Whitelist + fund.
  await pub.waitForTransactionReceipt({ hash: await vault.write.setToken([tokenAddr, true]) });
  assert(await vault.read.whitelistedTokens([tokenAddr]), 'token is whitelisted');

  const FLOAT = 1_000_000_000n; // 1,000 tUSDC float in the vault
  const USER_START = 5_000_000n; // 5 tUSDC pre-balance (unrelated to withdrawal)
  const WITHDRAW_AMOUNT = 250_000n; // 0.25 tUSDC payout
  await pub.waitForTransactionReceipt({ hash: await token.write.mint([vaultAddr, FLOAT]) });
  await pub.waitForTransactionReceipt({ hash: await token.write.mint([user.address, USER_START]) });

  const balBefore = await token.read.balanceOf([user.address]);
  assert(balBefore === USER_START, `user starts with ${USER_START} raw units`);

  // 3. Sign a voucher with the REAL backend signer (FROZEN domain, live chainId, vault as verifyingContract).
  const signer = new WithdrawalSigner({
    privateKey: SIGNER_PK,
    chainId,
    verifyingContract: vaultAddr,
  });
  assert(
    signer.signerAddress.toLowerCase() === signerAcct.address.toLowerCase(),
    'WithdrawalSigner address matches the on-chain signer set in the constructor',
  );

  const now = Math.floor(Date.now() / 1000);
  const { voucher, signature } = await signer.signVoucher({
    user: user.address,
    token: tokenAddr,
    amount: WITHDRAW_AMOUNT,
    nonce: 42n,
    expiry: BigInt(now + 3600),
  });
  console.log(`[e2e] signed voucher nonce=${voucher.nonce} sig=${signature.slice(0, 18)}...`);

  // 4. Redeem on-chain as the user (msg.sender must equal voucher.user).
  const userVault = getContract({ address: vaultAddr, abi: VAULT_ABI, client: { public: pub, wallet: userWallet } });
  const wHash = await userVault.write.withdraw([voucher, signature]);
  const wRcpt = await pub.waitForTransactionReceipt({ hash: wHash });
  assert(wRcpt.status === 'success', 'withdraw(voucher, signature) tx SUCCEEDS on-chain');

  const balAfter = await token.read.balanceOf([user.address]);
  assert(
    balAfter === balBefore + WITHDRAW_AMOUNT,
    `user balance increased by exactly ${WITHDRAW_AMOUNT} (${balBefore} -> ${balAfter})`,
  );
  assert(await vault.read.usedNonces([42n]), 'nonce 42 is now marked used');

  // 5. Replay the SAME voucher → must revert (nonce already used).
  let reverted = false;
  try {
    await userVault.write.withdraw([voucher, signature]);
  } catch (err) {
    reverted = true;
    console.log(`[e2e] replay rejected: ${(err.shortMessage ?? err.message ?? '').split('\n')[0]}`);
  }
  assert(reverted, 'replaying the consumed voucher REVERTS (replay guard holds)');

  console.log('\n✓✓ E2E PASSED — viem-signed EIP-712 voucher verified inside Solidity PaymentVault.');
}

main().catch((e) => {
  console.error('[e2e] FATAL:', e);
  process.exit(1);
});
