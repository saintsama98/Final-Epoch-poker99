// Headless engine test — no Colyseus, no browser. Drives TableEngine directly with
// recording sinks to verify: (1) NO hidden-card leak (CARDS_DEALT never travels publicly,
// and no opponent hole cards appear in a viewer snapshot), (2) liveness (hands start &
// resolve), (3) chip conservation (sum of stacks + rake == initial) across a hand.
//
// Run: npx tsx apps/game-server/test/engine-headless.ts
import type { ServerEvent, TableState } from '@pixelpoker/contract';
import { TableEngine, type EngineSinks } from '../src/engine/TableEngine.js';
import { PERSONALITIES, type TableConfig } from '../src/engine/tableScripts.js';

function bot(name: string, p: string, stack: number) {
  return { name, avatarId: p, stack, personality: PERSONALITIES[p] };
}

const cfg: TableConfig = {
  id: 'test-table',
  name: 'Test Table',
  variantId: 'holdem',
  maxSeats: 6,
  sb: 1,
  bb: 2,
  ante: 0,
  minBuyIn: 80,
  maxBuyIn: 400,
  speed: 'hyper',
  bots: [bot('Marcus', 'veteran', 200), bot('Vince', 'hothead', 200), bot('Stone', 'stoic', 200)],
};

const publicEvents: ServerEvent[] = [];
const toSeatEvents: { seat: number; event: ServerEvent }[] = [];
let rakeTotal = 0;
let firstResult: TableState | null = null;
let humanSeat = -1;
let engine!: TableEngine;

function sumStacks(): number {
  const snap = engine.snapshotFor(null);
  return snap.seats.reduce((sum, s) => sum + s.stack, 0);
}

const done = new Promise<void>((resolve) => {
  const sinks: EngineSinks = {
    emitPublic: (event) => {
      publicEvents.push(event);
      if (event.type === 'RAKE_TAKEN') rakeTotal += event.amount;
      if (event.type === 'HAND_RESULT' && !firstResult) {
        firstResult = engine.snapshotFor(null);
        engine.stop();
        resolve();
      }
    },
    emitToSeat: (seat, event) => toSeatEvents.push({ seat, event }),
    emitToOthers: () => {},
    pushSnapshots: () => {},
  };
  engine = new TableEngine(cfg, sinks);
  humanSeat = engine.sit(3, 'wallet-0xUSER', 'You', 'rookie', 200);
  engine.setAuto(humanSeat, 'check-fold'); // never block on a human client in the test
  engine.start();
});

const initialTotal = sumStacks();

const timeout = setTimeout(() => {
  console.error('FAIL: timed out waiting for a hand to resolve');
  process.exit(1);
}, 30000);

await done;
clearTimeout(timeout);

// ── Assertions ────────────────────────────────────────────────────────────────
const fail = (m: string) => {
  console.error('FAIL:', m);
  process.exit(1);
};

// 1. Liveness
if (!publicEvents.some((e) => e.type === 'HAND_STARTED')) fail('no HAND_STARTED emitted');
if (!firstResult) fail('no HAND_RESULT captured');

// 2. No hidden-card leak through the public channel
if (publicEvents.some((e) => e.type === 'CARDS_DEALT')) fail('CARDS_DEALT leaked on the PUBLIC channel');

// 3. The human seat received its own cards via the targeted channel
const dealtToHuman = toSeatEvents.filter((x) => x.event.type === 'CARDS_DEALT' && x.seat === humanSeat);
if (dealtToHuman.length === 0) fail('human seat never received CARDS_DEALT');

// 4. No opponent hole cards in the human's own snapshot (before showdown reveals)
const humanView = engine.snapshotFor(humanSeat);
for (const s of humanView.seats) {
  if (s.index !== humanSeat && s.holeCards && s.holeCards.length > 0) {
    // Allowed only if that seat was revealed at showdown.
    if (s.status !== 'folded' && !s.showdownLabel && firstResult!.street !== 'showdown') {
      fail(`opponent seat ${s.index} hole cards visible in human snapshot`);
    }
  }
}

// 5. Chip conservation across the hand: stacks + rake == initial
const postTotal = firstResult!.seats.reduce((sum, s) => sum + s.stack, 0);
if (postTotal + rakeTotal !== initialTotal) {
  fail(`chips not conserved: post ${postTotal} + rake ${rakeTotal} != initial ${initialTotal}`);
}

console.log('PASS: engine headless test');
console.log(`  hands: HAND_STARTED x${publicEvents.filter((e) => e.type === 'HAND_STARTED').length}`);
console.log(`  human seat ${humanSeat} got cards via targeted channel x${dealtToHuman.length}`);
console.log(`  no CARDS_DEALT on public channel (0 leaks)`);
console.log(`  chips conserved: ${postTotal} + rake ${rakeTotal} == ${initialTotal}`);
process.exit(0);
