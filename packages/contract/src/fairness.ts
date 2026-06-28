import type { Card } from './types';
import { freshDeck } from './deck';

// ─────────────────────────────────────────────────────────────────────────────
// PROVABLE FAIRNESS — commit-reveal seeded shuffle (server-side logic).
//
// Per hand the server picks a random serverSeed and publishes commitment =
// SHA256(serverSeed) BEFORE dealing. The player contributes a clientSeed; the
// hand number is the nonce. The deck is shuffled deterministically from
// (serverSeed, clientSeed, nonce) via an HMAC-SHA256 keystream. After the hand
// the server reveals serverSeed, so anyone can: (1) check SHA256(serverSeed) ==
// commitment (proves the seed was fixed before the cards were known), and (2)
// recompute the exact shuffle and reconcile it against the dealt board.
//
// This module is deterministic and self-contained, so the server's shuffle and
// the client's verifier (which import the same functions) agree by construction.
// ─────────────────────────────────────────────────────────────────────────────

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

function sha256(msg: Uint8Array): Uint8Array {
  const l = msg.length;
  const bitLen = l * 8;
  const withOne = l + 1;
  const k = (56 - (withOne % 64) + 64) % 64;
  const total = withOne + k + 8;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[l] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000));
  dv.setUint32(total - 4, bitLen >>> 0);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((hh, i) => odv.setUint32(i * 4, hh >>> 0));
  return out;
}

function hmacSha256(key: Uint8Array, msg: Uint8Array): Uint8Array {
  let k = key;
  if (k.length > 64) k = sha256(k);
  const block = new Uint8Array(64);
  block.set(k);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    ipad[i] = block[i] ^ 0x36;
    opad[i] = block[i] ^ 0x5c;
  }
  const inner = sha256(concat(ipad, msg));
  return sha256(concat(opad, inner));
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

const enc = new TextEncoder();
const utf8 = (s: string) => enc.encode(s);
const toHex = (b: Uint8Array) =>
  Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');

export function sha256Hex(s: string): string {
  return toHex(sha256(utf8(s)));
}

export function randomSeedHex(bytes = 32): string {
  const a = new Uint8Array(bytes);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(a);
  } else {
    for (let i = 0; i < bytes; i++) a[i] = Math.floor(Math.random() * 256);
  }
  return toHex(a);
}

/** Deterministic Fisher–Yates driven by an HMAC-SHA256(serverSeed; clientSeed:nonce:counter) keystream. */
export function seededShuffle<T>(
  arr: T[],
  serverSeed: string,
  clientSeed: string,
  nonce: number,
): T[] {
  const key = utf8(serverSeed);
  const d = arr.slice();
  let pool: Uint8Array = new Uint8Array(0);
  let pi = 0;
  let counter = 0;
  const nextByte = (): number => {
    if (pi >= pool.length) {
      pool = hmacSha256(key, utf8(`${clientSeed}:${nonce}:${counter++}`));
      pi = 0;
    }
    return pool[pi++];
  };
  for (let i = d.length - 1; i > 0; i--) {
    const range = i + 1;
    const max = 0x100000000; // 2^32
    const limit = max - (max % range); // rejection bound for unbiased modulo
    let r: number;
    do {
      r = ((nextByte() << 24) | (nextByte() << 16) | (nextByte() << 8) | nextByte()) >>> 0;
    } while (r >= limit);
    const j = r % range;
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

export interface FairnessProof {
  commitment: string;
  serverSeed: string;
  clientSeed: string;
  nonce: number;
}

/** Recompute the shuffled deck exactly as the server dealt it (deal order = index 0..). */
export function reconstructDeck(serverSeed: string, clientSeed: string, nonce: number): Card[] {
  return seededShuffle(freshDeck(), serverSeed, clientSeed, nonce);
}

export interface VerifyResult {
  commitmentOk: boolean;
  boardOk: boolean | null; // null when there was no board (folded pre-flop)
  expectedBoard: Card[];
  dealOrder: Card[];
}

/**
 * Client-side verification: recompute commitment + deck and reconcile the board.
 * holeCount = variant.holeCards * playersDealtIn (cards consumed before the board).
 */
export function verifyHand(
  proof: FairnessProof,
  holeCount: number,
  actualBoard: Card[],
): VerifyResult {
  const commitmentOk = sha256Hex(proof.serverSeed) === proof.commitment;
  const dealOrder = reconstructDeck(proof.serverSeed, proof.clientSeed, proof.nonce);
  const expectedBoard = dealOrder.slice(holeCount, holeCount + 5);
  let boardOk: boolean | null = null;
  if (actualBoard.length > 0) {
    boardOk = actualBoard.every(
      (c, i) => expectedBoard[i] && expectedBoard[i].rank === c.rank && expectedBoard[i].suit === c.suit,
    );
  }
  return { commitmentOk, boardOk, expectedBoard, dealOrder };
}
