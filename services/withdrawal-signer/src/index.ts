// @pixelpoker/withdrawal-signer — entry point.
// Wires the WithdrawalSigner (FROZEN EIP-712 domain) to a tiny HTTP endpoint.
// Run directly:  tsx src/index.ts   (env below)
//
// Env:
//   SIGNER_PRIVATE_KEY   0x-prefixed signer key (REQUIRED; the address you set via setSigner)
//   CHAIN_ID             137 | 80002              (default 80002 Amoy)
//   VAULT_ADDRESS        deployed PaymentVault    (REQUIRED — EIP-712 verifyingContract)
//   PORT                 HTTP port                (default 8787)
import { WithdrawalSigner } from './signer.js';
import { createSignerServer } from './server.js';

export { WithdrawalSigner } from './signer.js';
export type { WithdrawalSignerOptions, VoucherRequest } from './signer.js';
export { createSignerServer } from './server.js';

function buildSignerFromEnv(): WithdrawalSigner {
  const privateKey = process.env.SIGNER_PRIVATE_KEY;
  const verifyingContract = process.env.VAULT_ADDRESS;
  if (!privateKey) throw new Error('SIGNER_PRIVATE_KEY is required');
  if (!verifyingContract) throw new Error('VAULT_ADDRESS is required');
  const chainId = Number(process.env.CHAIN_ID ?? 80002);
  return new WithdrawalSigner({
    privateKey: privateKey as `0x${string}`,
    chainId,
    verifyingContract: verifyingContract as `0x${string}`,
  });
}

function main(): void {
  const signer = buildSignerFromEnv();
  const port = Number(process.env.PORT ?? 8787);
  const server = createSignerServer(signer);
  server.listen(port, () => {
    console.log(`[withdrawal-signer] listening on :${port}`);
    console.log(`[withdrawal-signer] signer address = ${signer.signerAddress}`);
    console.log(`[withdrawal-signer] domain = ${JSON.stringify(signer.eip712Domain)}`);
    console.log('[withdrawal-signer] set this address on-chain via PaymentVault.setSigner()');
  });
}

// Run only when invoked directly (not when imported by tests).
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  main();
}
