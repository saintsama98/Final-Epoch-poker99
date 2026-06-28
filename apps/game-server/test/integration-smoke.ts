// Integration smoke — drives the REAL Colyseus server over WebSocket (not the engine
// directly). Proves the full path: client joins a table room, sends a SIT intent, and
// receives its OWN private cards (CARDS_DEALT) plus public state over the wire. Confirms
// per-client hidden-info routing works across the transport, exactly as the React client's
// SocketTransport will use it.
//
// Run: start the server with DEV_FREE_CHIPS=1, then `npx tsx apps/game-server/test/integration-smoke.ts`
import { Client } from 'colyseus.js';
import type { ServerEvent } from '@pixelpoker/contract';

const URL = process.env.WS_URL ?? 'ws://localhost:2567';
const TABLE = 'oak-room';

const events: ServerEvent[] = [];
const fail = (m: string) => {
  console.error('FAIL:', m);
  process.exit(1);
};

const client = new Client(URL);
const room = await client.joinOrCreate('table', { tableId: TABLE, userId: 'wallet-0xSMOKE' });

room.onMessage('event', (e: ServerEvent) => events.push(e));
room.onError((code, message) => fail(`room error ${code}: ${message}`));

const has = (t: ServerEvent['type']) => events.some((e) => e.type === t);

// Sit down (DEV_FREE_CHIPS credits the buy-in on the server) and auto check-fold so we never
// stall a hand on our turn (no human is driving this client) — keeps the test deterministic.
room.send('intent', { type: 'SIT', seat: 0, name: 'Smoke', avatarId: 'rookie', buyIn: 200 });
room.send('intent', { type: 'SET_AUTO_ACTION', auto: 'check-fold' });

// Wait — event-driven — until we've been dealt into a hand (or 28s cap). We join mid-hand,
// so our own CARDS_DEALT only arrives on the NEXT deal; at normal table speed that can be
// 10-15s away.
const deadline = Date.now() + 28000;
while (Date.now() < deadline && !(has('HAND_STARTED') && has('CARDS_DEALT'))) {
  await new Promise((r) => setTimeout(r, 500));
}

if (events.length === 0) fail('received no events from the server');
if (!has('STATE_SNAPSHOT')) fail('never received a STATE_SNAPSHOT');
if (!has('PLAYER_JOINED')) fail('never received PLAYER_JOINED after SIT');
if (!has('HAND_STARTED')) fail('no hand started while seated');
if (!has('CARDS_DEALT')) fail('never received our own CARDS_DEALT over the wire');

// The CARDS_DEALT we received must carry real cards (our seat's hole cards).
const dealt = events.find((e) => e.type === 'CARDS_DEALT') as Extract<ServerEvent, { type: 'CARDS_DEALT' }>;
if (!dealt.cards || dealt.cards.length !== 2) fail('CARDS_DEALT did not carry 2 hole cards');

console.log('PASS: integration smoke (real Colyseus WS round-trip)');
console.log(`  events received: ${events.length}`);
console.log(`  types: ${[...new Set(events.map((e) => e.type))].join(', ')}`);
console.log(`  our hole cards over the wire: ${dealt.cards.map((c) => c.rank + c.suit).join(' ')}`);
await room.leave();
process.exit(0);
