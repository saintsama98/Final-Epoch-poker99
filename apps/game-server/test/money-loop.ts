// FULL CROSS-PROCESS MONEY LOOP — against the LIVE deployed PaymentVault on Anvil, with the
// shared ledger service, game-server, api, and chain-indexer all running as separate processes.
// Proves: on-chain deposit → indexer credits the SHARED ledger → API balance reflects it →
// the credited chips are spendable as a real buy-in at the game-server → withdrawal voucher
// from the API redeems on-chain. Orchestrated by scripts/e2e-money-loop.sh.
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { Client } from 'colyseus.js';
import { PAYMENT_VAULT_ABI } from '@pixelpoker/chain-interface';

const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const API = process.env.API_URL ?? 'http://localhost:4090';
const WS = process.env.WS_URL ?? 'ws://localhost:2577';
const VAULT = process.env.VAULT_ADDRESS as `0x${string}`;
const TOKEN = process.env.TEST_TOKEN_ADDRESS as `0x${string}`;
// Anvil account #2 = our player wallet W (pre-funded with ETH for gas).
const W_PK = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a' as const;

const fail = (m: string) => { console.error('FAIL:', m); process.exit(1); };
if (!VAULT || !TOKEN) fail('VAULT_ADDRESS / TEST_TOKEN_ADDRESS env required');

const ERC20 = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
]);
const VAULT_ABI = parseAbi([...PAYMENT_VAULT_ABI]);

const account = privateKeyToAccount(W_PK);
const W = account.address;
const pub = createPublicClient({ chain: foundry, transport: http(RPC) });
const wallet = createWalletClient({ account, chain: foundry, transport: http(RPC) });

const DEPOSIT = 200_000_000n; // 200 tUSDC (6 decimals)
const BUYIN_CHIPS = 100;      // within oak-room 80..400
const WITHDRAW_CHIPS = 100;

async function balanceChips(): Promise<number> {
  const r = await fetch(`${API}/cashier/balance?playerId=${W}`);
  const j = (await r.json()) as { chips: number };
  return j.chips;
}
async function pollChips(want: number, label: string, ms = 20000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if ((await balanceChips()) === want) { console.log(`  ✓ ${label}: balance == ${want} chips`); return; }
    await new Promise((r) => setTimeout(r, 700));
  }
  fail(`${label}: balance never reached ${want} (last ${await balanceChips()})`);
}

// 1) Deposit on-chain as W.
console.log('1) on-chain deposit of 200 tUSDC by', W);
await wallet.writeContract({ address: TOKEN, abi: ERC20, functionName: 'mint', args: [W, DEPOSIT] })
  .then((h) => pub.waitForTransactionReceipt({ hash: h }));
await wallet.writeContract({ address: TOKEN, abi: ERC20, functionName: 'approve', args: [VAULT, DEPOSIT] })
  .then((h) => pub.waitForTransactionReceipt({ hash: h }));
await wallet.writeContract({ address: VAULT, abi: VAULT_ABI, functionName: 'deposit', args: [TOKEN, DEPOSIT] })
  .then((h) => pub.waitForTransactionReceipt({ hash: h }));

// 2) Indexer must credit the SHARED ledger; API (separate process) must see it.
await pollChips(200, '2) deposit credited cross-process (chain-indexer → shared ledger → api)');

// 3) The credited chips are spendable as a real buy-in at the game-server (NO dev free chips).
console.log('3) buy in at the game-server over WS (real ledger reservation)');
const client = new Client(WS);
const room = await client.joinOrCreate('table', { tableId: 'oak-room', userId: W });
let joined = false;
let insufficient = false;
room.onMessage('event', (e: { type: string; code?: string }) => {
  if (e.type === 'PLAYER_JOINED') joined = true;
  if (e.type === 'ERROR' && e.code === 'INSUFFICIENT_FUNDS') insufficient = true;
});
room.send('intent', { type: 'SIT', seat: 0, name: 'W', avatarId: 'rookie', buyIn: BUYIN_CHIPS });
{
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !joined && !insufficient) await new Promise((r) => setTimeout(r, 300));
}
if (insufficient) fail('game-server rejected buy-in despite a funded shared balance');
if (!joined) fail('never seated at the game-server');
console.log('  ✓ seated — shared chips were spendable');

// 4) The buy-in moved chips out of the off-table balance (game-server mutated the shared ledger).
await pollChips(100, '4) buy-in debited the shared ledger (game-server → ledger → api)');

// 5) Withdraw the remaining 100 chips via the API → signed EIP-712 voucher.
console.log('5) request withdrawal voucher from the api');
const wr = await fetch(`${API}/cashier/withdraw`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ playerId: W, token: TOKEN, amount: WITHDRAW_CHIPS, tokenDecimals: 6 }),
});
if (!wr.ok) fail(`withdraw request failed: ${wr.status} ${await wr.text()}`);
const signed = (await wr.json()) as { voucher: Record<string, string>; signature: `0x${string}` };
const v = signed.voucher;
const voucher = {
  user: v.user as `0x${string}`,
  token: v.token as `0x${string}`,
  amount: BigInt(v.amount),
  nonce: BigInt(v.nonce),
  expiry: BigInt(v.expiry),
};

// 6) Redeem the voucher on the LIVE contract as W; assert tokens actually arrive.
console.log('6) redeem the voucher on-chain');
const before = (await pub.readContract({ address: TOKEN, abi: ERC20, functionName: 'balanceOf', args: [W] })) as bigint;
await wallet.writeContract({ address: VAULT, abi: VAULT_ABI, functionName: 'withdraw', args: [voucher, signed.signature] })
  .then((h) => pub.waitForTransactionReceipt({ hash: h }));
const after = (await pub.readContract({ address: TOKEN, abi: ERC20, functionName: 'balanceOf', args: [W] })) as bigint;
const gained = after - before;
if (gained !== 100_000_000n) fail(`withdrawal paid out ${gained}, expected 100000000`);
console.log(`  ✓ received ${gained} raw tUSDC (100) from the vault`);

await room.leave();
console.log('\nPASS: full cross-process money loop (deposit → shared ledger → buy-in → withdraw → on-chain payout)');
process.exit(0);
