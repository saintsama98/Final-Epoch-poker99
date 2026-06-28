// ─────────────────────────────────────────────────────────────────────────────
// HTTP shim around WithdrawalSigner. Built on node's built-in `http` (no framework).
//   POST /sign   { user, token, amount, nonce, expiry } -> { voucher, signature }
//   GET  /health -> { ok, signerAddress, chainId, verifyingContract }
//
// The WithdrawalSigner class is fully usable standalone — this server is just a thin
// transport. In production the signer key is KMS-backed and this endpoint sits behind
// the ledger (which decides amount/nonce after debiting the player's chip balance).
// ─────────────────────────────────────────────────────────────────────────────
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { WithdrawalSigner, type VoucherRequest } from './signer.js';

/** JSON-serialize, turning bigint into decimal strings (voucher amount/nonce/expiry). */
function jsonStringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = jsonStringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function validate(b: Record<string, unknown>): VoucherRequest {
  for (const f of ['user', 'token', 'amount', 'nonce', 'expiry'] as const) {
    if (b[f] === undefined || b[f] === null) throw new Error(`missing field: ${f}`);
  }
  return b as unknown as VoucherRequest;
}

export function createSignerServer(signer: WithdrawalSigner): Server {
  return createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        return send(res, 200, {
          ok: true,
          signerAddress: signer.signerAddress,
          chainId: signer.eip712Domain.chainId,
          verifyingContract: signer.eip712Domain.verifyingContract,
        });
      }
      if (req.method === 'POST' && req.url === '/sign') {
        const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
        const signed = await signer.signVoucher(validate(body));
        return send(res, 200, signed);
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 400, { error: (err as Error).message });
    }
  });
}
