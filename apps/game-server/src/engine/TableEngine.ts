import type {
  AutoAction,
  Card,
  HandWinner,
  LegalActions,
  PokerActionType,
  Pot,
  SeatReveal,
  ServerEvent,
  Street,
  TableState,
  FairnessRound,
} from '@pixelpoker/contract';
import {
  VARIANTS,
  freshDeck,
  randomSeedHex,
  seededShuffle,
  sha256Hex,
} from '@pixelpoker/contract';
import { decideBotAction, type BotPersonality } from './bots.js';
import { compareScore, evaluate, type HandScore } from './handEvaluator.js';
import { buildPublicSnapshot, RAKE_PERCENT } from './snapshot.js';
import type { TableConfig } from './tableScripts.js';

// ─────────────────────────────────────────────────────────────────────────────
// TableEngine — the authoritative poker engine, ported VERBATIM IN LOGIC from the
// client's reference MockGameServer.ts, with one structural change: it is SEAT-CENTRIC
// (supports N human seats), not hero-centric. It owns the deck and all hidden state and
// emits only visible ServerEvents through injected sinks. Hidden info is routed per-seat:
//   - CARDS_DEALT  -> only the owning seat's client
//   - ACTION_REQUEST legalActions -> only the acting seat's client
//   - STATE_SNAPSHOT -> built per-viewer (snapshotFor)
// If a card isn't placed in a seat's snapshot/event, nothing downstream can leak it.
// ─────────────────────────────────────────────────────────────────────────────

export interface ISeat {
  index: number;
  occupied: boolean;
  playerId: string | null;
  name: string | null;
  avatarId: string | null;
  isBot: boolean;
  personality: BotPersonality | null;
  stack: number;
  committed: number; // this betting round
  totalCommitted: number; // this hand
  hole: Card[]; // REAL cards — never leave the engine except to the owner / showdown
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  hasActed: boolean;
  sittingOut: boolean;
  revealed: boolean;
}

/** The room provides these — they fan engine events to the right clients (+ mirror money). */
export interface EngineSinks {
  emitPublic(event: ServerEvent): void;
  emitToSeat(seat: number, event: ServerEvent): void;
  emitToOthers(exceptSeat: number, event: ServerEvent): void;
  /** Re-send a fresh per-viewer STATE_SNAPSHOT to every connected client. */
  pushSnapshots(): void;
}

const SPEED_MULT: Record<TableConfig['speed'], number> = {
  normal: 1,
  turbo: 0.55,
  hyper: 0.3,
};

export class TableEngine {
  readonly tableId: string;
  private cfg: TableConfig;
  private sinks: EngineSinks;
  private seats: ISeat[];
  private deck: Card[] = [];
  private deckCursor = 0;
  private board: Card[] = [];
  private dealerSeat = -1;
  private tableClientSeed = randomSeedHex(8);
  private fairness: FairnessRound | null = null;
  private serverSeed = '';
  private street: Street = 'idle';
  private handId: string | null = null;
  private handNumber = 0;
  private currentBet = 0;
  private minRaiseSize = 0;
  private rakeTaken = 0;
  private pots: Pot[] = [];
  private auto = new Map<number, AutoAction>(); // per-seat auto-action
  private pending: {
    seat: number;
    resolve: (d: { action: string; amount?: number }) => void;
    timer: ReturnType<typeof setTimeout> | null;
    legal: LegalActions;
  } | null = null;
  private running = false;
  private looping = false;
  private mult: number;

  constructor(cfg: TableConfig, sinks: EngineSinks) {
    this.cfg = cfg;
    this.tableId = cfg.id;
    this.sinks = sinks;
    this.mult = SPEED_MULT[cfg.speed];
    this.seats = Array.from({ length: cfg.maxSeats }, (_, i) => this.makeEmptySeat(i));
    // Seat the bot roster (humans join via sit()).
    cfg.bots.forEach((b, i) => {
      if (i >= cfg.maxSeats) return;
      const s = this.seats[i];
      s.occupied = true;
      s.playerId = `bot-${cfg.id}-${i}`;
      s.name = b.name;
      s.avatarId = b.avatarId;
      s.isBot = true;
      s.personality = b.personality;
      s.stack = b.stack;
    });
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────
  start(): void {
    this.running = true;
    if (!this.looping) {
      this.looping = true;
      void this.loop();
    }
  }

  stop(): void {
    this.running = false;
    if (this.pending?.timer) clearTimeout(this.pending.timer);
    this.pending = null;
  }

  // ── Public API the room calls (mapped from ClientIntents) ────────────────────
  /** Seat a human. The room must have reserved the buy-in in the ledger first. */
  sit(seat: number, playerId: string, name: string, avatarId: string, buyIn: number): number {
    let idx = seat;
    if (idx < 0 || idx >= this.cfg.maxSeats || this.seats[idx].occupied) {
      idx = this.seats.findIndex((s) => !s.occupied);
    }
    if (idx < 0) {
      this.sinks.emitPublic({ type: 'ERROR', code: 'NO_SEAT', message: 'No open seats.' });
      return -1;
    }
    const s = this.seats[idx];
    s.occupied = true;
    s.playerId = playerId;
    s.name = name;
    s.avatarId = avatarId;
    s.isBot = false;
    s.personality = null;
    s.stack = buyIn;
    // PLAYER_JOINED (per-recipient isHero) + snapshots are emitted by the ROOM after it has
    // recorded the seat↔client mapping, so the joining client gets isHero:true.
    return idx;
  }

  leave(seat: number): void {
    if (seat < 0 || seat >= this.cfg.maxSeats) return;
    this.seats[seat] = this.makeEmptySeat(seat);
    this.auto.delete(seat);
    this.sinks.emitPublic({ type: 'PLAYER_LEFT', seat });
    this.sinks.pushSnapshots();
  }

  buyIn(seat: number, amount: number): void {
    const s = this.seats[seat];
    if (s?.occupied && !s.isBot) {
      s.stack += amount;
      this.sinks.pushSnapshots();
    }
  }

  /** Resolve a human's pending action (from an ACTION intent). */
  action(seat: number, actionType: PokerActionType, amount?: number): void {
    if (!this.pending || this.pending.seat !== seat) return;
    const p = this.pending;
    if (p.timer) clearTimeout(p.timer);
    this.pending = null;
    p.resolve({ action: actionType, amount });
  }

  setAuto(seat: number, auto: AutoAction): void {
    this.auto.set(seat, auto);
  }

  setClientSeed(seed: string): void {
    // Applies from the next hand (the current hand's seed is already committed).
    this.tableClientSeed = seed.trim() || randomSeedHex(8);
  }

  chat(seat: number, text: string): void {
    const s = this.seats[seat];
    this.sinks.emitPublic({
      type: 'CHAT',
      message: {
        id: `c-${this.handNumber}-${Math.floor(Math.random() * 1e6)}`,
        seat,
        name: s?.name ?? 'Player',
        text,
        kind: 'chat',
        ts: Date.now(),
      },
    });
  }

  emote(seat: number, emote: string): void {
    const s = this.seats[seat];
    this.sinks.emitPublic({ type: 'EMOTE', seat, emote, name: s?.name ?? 'Player' });
  }

  showCards(seat: number): void {
    const s = this.seats[seat];
    if (s?.hole.length) {
      this.sinks.emitPublic({
        type: 'SHOWDOWN',
        board: this.board.slice(),
        reveals: [
          {
            seat: s.index,
            cards: s.hole.slice(),
            handLabel:
              this.board.length === 5
                ? evaluate(s.hole, this.board, this.cfg.variantId === 'omaha' ? 2 : null).label
                : 'Shown',
          },
        ],
      });
    }
  }

  sitOut(seat: number): void {
    if (this.seats[seat]) this.seats[seat].sittingOut = true;
  }
  returnToPlay(seat: number): void {
    if (this.seats[seat]) this.seats[seat].sittingOut = false;
  }

  report(targetSeat: number, reason: string): void {
    const name = this.seats[targetSeat]?.name ?? `Seat ${targetSeat + 1}`;
    this.sinks.emitPublic({
      type: 'CHAT',
      message: {
        id: `rep-${this.handNumber}-${targetSeat}`,
        seat: null,
        name: 'System',
        text: `Report filed against ${name} (${reason}). Our integrity team will review.`,
        kind: 'system',
        ts: Date.now(),
      },
    });
  }

  /** Whether a seat is currently occupied by a human (for the room's client mapping). */
  isHumanSeat(seat: number): boolean {
    const s = this.seats[seat];
    return !!s?.occupied && !s.isBot;
  }
  seatStack(seat: number): number {
    return this.seats[seat]?.stack ?? 0;
  }

  // ── Snapshot (per viewer) ────────────────────────────────────────────────────
  snapshotFor(viewerSeat: number | null): TableState {
    return buildPublicSnapshot({
      cfg: this.cfg,
      seats: this.seats,
      board: this.board,
      pots: this.pots,
      dealerSeat: this.dealerSeat < 0 ? 0 : this.dealerSeat,
      street: this.street,
      handId: this.handId,
      handNumber: this.handNumber,
      viewerSeat,
      currentActor: this.pending?.seat ?? null,
      legal: this.pending && this.pending.seat === viewerSeat ? this.pending.legal : null,
      rakeTaken: this.rakeTaken,
      fairness: this.fairness,
      anonymous: this.cfg.anonymous ?? false,
    });
  }

  // ── Internals (ported from MockGameServer) ───────────────────────────────────
  private makeEmptySeat(index: number): ISeat {
    return {
      index,
      occupied: false,
      playerId: null,
      name: null,
      avatarId: null,
      isBot: false,
      personality: null,
      stack: 0,
      committed: 0,
      totalCommitted: 0,
      hole: [],
      inHand: false,
      folded: false,
      allIn: false,
      hasActed: false,
      sittingOut: false,
      revealed: false,
    };
  }

  private delay(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, Math.max(0, ms * this.mult)));
  }

  private now(): number {
    return Date.now();
  }

  private activePlayers(): ISeat[] {
    return this.seats.filter((s) => s.occupied && s.stack > 0 && !s.sittingOut);
  }

  private rebuyBots(): void {
    for (const s of this.seats) {
      if (s.occupied && s.isBot && s.stack <= 0) {
        s.stack = this.cfg.maxBuyIn;
        s.sittingOut = false;
      }
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      this.rebuyBots();
      if (this.activePlayers().length >= 2) {
        await this.runHand();
        await this.delay(2400);
      } else {
        this.street = 'idle';
        await this.delay(700);
      }
      if (!this.running) break;
    }
    this.looping = false;
  }

  private nextOccupiedActive(from: number): number {
    for (let i = 1; i <= this.cfg.maxSeats; i++) {
      const idx = (from + i) % this.cfg.maxSeats;
      const s = this.seats[idx];
      if (s.occupied && s.stack > 0 && !s.sittingOut) return idx;
    }
    return -1;
  }

  private nextInHand(from: number): number {
    for (let i = 1; i <= this.cfg.maxSeats; i++) {
      const idx = (from + i) % this.cfg.maxSeats;
      const s = this.seats[idx];
      if (s.inHand && !s.folded) return idx;
    }
    return -1;
  }

  private inHandCount(): number {
    return this.seats.filter((s) => s.inHand && !s.folded).length;
  }

  private draw(): Card {
    return this.deck[this.deckCursor++];
  }

  private async runHand(): Promise<void> {
    const v = VARIANTS[this.cfg.variantId];
    const mustUse = v.mustUseHole;
    const players = this.activePlayers();
    this.dealerSeat =
      this.dealerSeat < 0 ? players[0].index : this.nextOccupiedActive(this.dealerSeat);
    this.handNumber += 1;
    this.handId = `${this.cfg.id}-h${this.handNumber}`;
    this.street = 'preflop';
    this.board = [];
    this.pots = [];
    this.rakeTaken = 0;
    this.currentBet = 0;
    this.minRaiseSize = this.cfg.bb;

    const inHandSeats: number[] = [];
    for (const s of this.seats) {
      s.committed = 0;
      s.totalCommitted = 0;
      s.hole = [];
      s.folded = false;
      s.allIn = false;
      s.hasActed = false;
      s.revealed = false;
      s.inHand = s.occupied && s.stack > 0 && !s.sittingOut;
      if (s.inHand) inHandSeats.push(s.index);
    }
    if (inHandSeats.length < 2) return;

    // Provable fairness: commit BEFORE dealing.
    this.serverSeed = randomSeedHex(32);
    const commitment = sha256Hex(this.serverSeed);
    const holeCount = v.holeCards * inHandSeats.length;
    this.fairness = {
      algo: 'commit-reveal-hmac-sha256',
      commitment,
      clientSeed: this.tableClientSeed,
      nonce: this.handNumber,
      holeCount,
      serverSeed: null,
    };
    this.deck = seededShuffle(freshDeck(), this.serverSeed, this.tableClientSeed, this.handNumber);
    this.deckCursor = 0;

    this.sinks.emitPublic({
      type: 'HAND_STARTED',
      handId: this.handId,
      handNumber: this.handNumber,
      dealerSeat: this.dealerSeat,
      blinds: { sb: this.cfg.sb, bb: this.cfg.bb, ante: this.cfg.ante, straddle: 0 },
      variant: v,
      seatsInHand: inHandSeats,
      fairness: { algo: this.fairness.algo, commitment, clientSeed: this.tableClientSeed, nonce: this.handNumber, holeCount },
    });

    // Deal hole cards (consumes the first holeCount cards in deal order).
    for (let r = 0; r < v.holeCards; r++) {
      for (const idx of inHandSeats) {
        this.seats[idx].hole.push(this.draw());
      }
    }
    await this.delay(450);
    // Reveal each in-hand HUMAN seat's own cards (recipient-only event).
    for (const idx of inHandSeats) {
      if (!this.seats[idx].isBot) {
        this.sinks.emitToSeat(idx, { type: 'CARDS_DEALT', seat: idx, cards: this.seats[idx].hole.slice() });
      }
    }

    this.postBlinds(inHandSeats);
    this.emitPot();

    const headsUp = inHandSeats.length === 2;
    const bbSeat = headsUp
      ? this.nextOccupiedActive(this.dealerSeat)
      : this.nextOccupiedActive(this.nextOccupiedActive(this.dealerSeat));
    const firstPre = headsUp ? this.dealerSeat : this.nextOccupiedActive(bbSeat);

    let outcome = await this.bettingRound(firstPre);

    const streets: { street: Street; cards: number }[] = [
      { street: 'flop', cards: 3 },
      { street: 'turn', cards: 1 },
      { street: 'river', cards: 1 },
    ];
    for (const st of streets) {
      if (outcome === 'folded-out') break;
      for (let i = 0; i < st.cards; i++) this.board.push(this.draw());
      this.street = st.street;
      await this.delay(650);
      this.sinks.emitPublic({ type: 'COMMUNITY_CARDS', street: st.street, board: this.board.slice() });
      this.currentBet = 0;
      this.minRaiseSize = this.cfg.bb;
      for (const s of this.seats) {
        s.committed = 0;
        if (s.inHand && !s.folded && !s.allIn) s.hasActed = false;
      }
      const first = this.nextInHand(this.dealerSeat);
      if (first >= 0 && this.canAnyoneAct()) {
        outcome = await this.bettingRound(first);
      }
    }

    await this.delay(400);
    await this.finishHand(mustUse);
  }

  private canAnyoneAct(): boolean {
    return this.seats.filter((s) => s.inHand && !s.folded && !s.allIn).length >= 2;
  }

  private postBlinds(inHandSeats: number[]): void {
    const posts: { seat: number; amount: number; kind: 'sb' | 'bb' | 'ante' | 'straddle' }[] = [];
    if (this.cfg.ante > 0) {
      for (const idx of inHandSeats) {
        const amt = Math.min(this.cfg.ante, this.seats[idx].stack);
        this.moveChips(idx, amt);
        posts.push({ seat: idx, amount: amt, kind: 'ante' });
      }
      for (const idx of inHandSeats) this.seats[idx].committed = 0;
    }
    const headsUp = inHandSeats.length === 2;
    const sbSeat = headsUp ? this.dealerSeat : this.nextOccupiedActive(this.dealerSeat);
    const bbSeat = this.nextOccupiedActive(sbSeat);
    const sbAmt = Math.min(this.cfg.sb, this.seats[sbSeat].stack);
    this.moveChips(sbSeat, sbAmt);
    posts.push({ seat: sbSeat, amount: sbAmt, kind: 'sb' });
    const bbAmt = Math.min(this.cfg.bb, this.seats[bbSeat].stack);
    this.moveChips(bbSeat, bbAmt);
    posts.push({ seat: bbSeat, amount: bbAmt, kind: 'bb' });
    this.currentBet = this.cfg.bb;
    this.sinks.emitPublic({ type: 'BLINDS_POSTED', posts });
  }

  private moveChips(seatIdx: number, amount: number): void {
    const s = this.seats[seatIdx];
    const pay = Math.min(amount, s.stack);
    s.stack -= pay;
    s.committed += pay;
    s.totalCommitted += pay;
    if (s.stack === 0 && s.inHand) s.allIn = true;
  }

  private async bettingRound(firstSeat: number): Promise<'complete' | 'folded-out'> {
    let cursor = firstSeat;
    let guard = 0;
    while (this.running && guard < 200) {
      guard++;
      if (this.inHandCount() <= 1) return 'folded-out';
      const seatIdx = this.nextToActFromInclusive(cursor);
      if (seatIdx === -1) return 'complete';
      const legal = this.computeLegal(seatIdx);
      const decision = await this.requestAction(seatIdx, legal);
      if (!this.running) return 'complete';
      this.applyAction(seatIdx, decision, legal);
      cursor = (seatIdx + 1) % this.cfg.maxSeats;
    }
    return 'complete';
  }

  private nextToActFromInclusive(from: number): number {
    for (let i = 0; i < this.cfg.maxSeats; i++) {
      const idx = (from + i) % this.cfg.maxSeats;
      const s = this.seats[idx];
      if (s.inHand && !s.folded && !s.allIn && (s.committed < this.currentBet || !s.hasActed)) {
        return idx;
      }
    }
    return -1;
  }

  private computeLegal(seatIdx: number): LegalActions {
    const s = this.seats[seatIdx];
    const callAmount = Math.min(this.currentBet - s.committed, s.stack);
    const canCheck = this.currentBet - s.committed <= 0;
    const actions: LegalActions['actions'] = [];
    if (!canCheck) actions.push('fold');
    if (canCheck) actions.push('check');
    else if (callAmount > 0) actions.push('call');
    const maxRaiseTo = s.committed + s.stack;
    const minRaiseTo = Math.min(this.currentBet + this.minRaiseSize, maxRaiseTo);
    const canAggress = s.stack > callAmount;
    if (canAggress) {
      if (this.currentBet === 0) actions.push('bet');
      else actions.push('raise');
    }
    if (s.stack > 0) actions.push('allin');
    return {
      actions,
      callAmount,
      minRaiseTo: this.currentBet === 0 ? Math.min(this.cfg.bb, maxRaiseTo) : minRaiseTo,
      maxRaiseTo,
      canCheck,
      potSize: this.potTotal(),
      toAct: seatIdx,
    };
  }

  private potTotal(): number {
    return this.seats.reduce((sum, s) => sum + s.totalCommitted, 0);
  }

  private async requestAction(
    seatIdx: number,
    legal: LegalActions,
  ): Promise<{ action: string; amount?: number }> {
    const s = this.seats[seatIdx];
    const turnMs = 20000;
    const bankMs = 30000;
    if (!s.isBot) {
      // Human: send the actor their actionable request; tell others it's this seat's turn.
      const pre = this.applyAuto(seatIdx, legal);
      this.sinks.emitToSeat(seatIdx, {
        type: 'ACTION_REQUEST',
        seat: seatIdx,
        legalActions: legal,
        timeLeftMs: turnMs,
        turnDurationMs: turnMs,
        timeBankMs: bankMs,
        serverNow: this.now(),
      });
      this.sinks.emitToOthers(seatIdx, {
        type: 'ACTION_REQUEST',
        seat: seatIdx,
        legalActions: null,
        timeLeftMs: turnMs,
        turnDurationMs: turnMs,
        timeBankMs: bankMs,
        serverNow: this.now(),
      });
      if (pre) {
        await this.delay(250);
        return pre;
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pending = null;
          resolve(legal.canCheck ? { action: 'check' } : { action: 'fold' });
        }, turnMs);
        this.pending = { seat: seatIdx, resolve, timer, legal };
      });
    }
    // Bot: announce turn (no legalActions to anyone), think, decide.
    this.sinks.emitPublic({
      type: 'ACTION_REQUEST',
      seat: seatIdx,
      legalActions: null,
      timeLeftMs: turnMs,
      turnDurationMs: turnMs,
      timeBankMs: bankMs,
      serverNow: this.now(),
    });
    await this.delay(600 + Math.random() * 900);
    return decideBotAction(s.personality!, {
      hole: s.hole,
      board: this.board,
      legal,
      mustUseHole: this.cfg.variantId === 'omaha' ? 2 : null,
      stack: s.stack,
      bb: this.cfg.bb,
    });
  }

  private applyAuto(seatIdx: number, legal: LegalActions): { action: string } | null {
    switch (this.auto.get(seatIdx) ?? 'none') {
      case 'check-fold':
        return legal.canCheck ? { action: 'check' } : { action: 'fold' };
      case 'check':
        return legal.canCheck ? { action: 'check' } : null;
      case 'call-any':
        return legal.canCheck ? { action: 'check' } : { action: 'call' };
      default:
        return null;
    }
  }

  private applyAction(
    seatIdx: number,
    decision: { action: string; amount?: number },
    legal: LegalActions,
  ): void {
    const s = this.seats[seatIdx];
    let label = '';
    let isAllIn = false;
    const act = decision.action;

    switch (act) {
      case 'fold':
        s.folded = true;
        s.inHand = false;
        label = 'Fold';
        break;
      case 'check':
        label = 'Check';
        s.hasActed = true;
        break;
      case 'call': {
        const pay = Math.min(this.currentBet - s.committed, s.stack);
        this.moveChips(seatIdx, pay);
        isAllIn = s.stack === 0;
        label = isAllIn ? `Call ${s.committed} (All-in)` : `Call ${this.currentBet}`;
        s.hasActed = true;
        break;
      }
      case 'bet':
      case 'raise': {
        let target = decision.amount ?? legal.minRaiseTo;
        target = Math.max(legal.minRaiseTo, Math.min(target, legal.maxRaiseTo));
        const raiseSize = target - this.currentBet;
        const pay = target - s.committed;
        this.moveChips(seatIdx, pay);
        if (raiseSize >= this.minRaiseSize) this.minRaiseSize = raiseSize;
        this.currentBet = target;
        isAllIn = s.stack === 0;
        label = `${act === 'bet' ? 'Bet' : 'Raise'} ${target}${isAllIn ? ' (All-in)' : ''}`;
        this.resetActedExcept(seatIdx);
        s.hasActed = true;
        break;
      }
      case 'allin': {
        const target = s.committed + s.stack;
        const pay = s.stack;
        this.moveChips(seatIdx, pay);
        if (target > this.currentBet) {
          const raiseSize = target - this.currentBet;
          if (raiseSize >= this.minRaiseSize) this.minRaiseSize = raiseSize;
          this.currentBet = target;
          this.resetActedExcept(seatIdx);
        }
        isAllIn = true;
        label = `All-in ${target}`;
        s.hasActed = true;
        break;
      }
      default:
        label = 'Check';
        s.hasActed = true;
    }

    this.sinks.emitPublic({
      type: 'PLAYER_ACTED',
      seat: seatIdx,
      action: act,
      amount: decision.amount ?? 0,
      committed: s.committed,
      totalCommitted: s.totalCommitted,
      stack: s.stack,
      label,
      isAllIn,
    });
    this.emitPot();
  }

  private resetActedExcept(seatIdx: number): void {
    for (const s of this.seats) {
      if (s.index !== seatIdx && s.inHand && !s.folded && !s.allIn) s.hasActed = false;
    }
  }

  private emitPot(): void {
    const total = this.potTotal();
    this.pots = total > 0
      ? [{ amount: total, eligibleSeats: this.seats.filter((s) => s.inHand && !s.folded).map((s) => s.index), isSide: false }]
      : [];
    this.sinks.emitPublic({ type: 'POT_UPDATED', pots: this.pots });
  }

  private buildSidePots(): Pot[] {
    const contribs = this.seats
      .filter((s) => s.totalCommitted > 0)
      .map((s) => ({ index: s.index, amount: s.totalCommitted, folded: s.folded }));
    const levels = [...new Set(contribs.map((c) => c.amount))].sort((a, b) => a - b);
    const pots: Pot[] = [];
    let prev = 0;
    for (const level of levels) {
      const slice = level - prev;
      const contributors = contribs.filter((c) => c.amount >= level);
      const amount = slice * contributors.length;
      if (amount <= 0) {
        prev = level;
        continue;
      }
      const eligible = contributors.filter((c) => !c.folded).map((c) => c.index);
      const last = pots[pots.length - 1];
      if (last && sameSet(last.eligibleSeats, eligible)) {
        last.amount += amount;
      } else {
        pots.push({ amount, eligibleSeats: eligible, isSide: pots.length > 0 });
      }
      prev = level;
    }
    return pots;
  }

  private async finishHand(mustUse: number | null): Promise<void> {
    const pots = this.buildSidePots();
    const grossPot = pots.reduce((s, p) => s + p.amount, 0);
    const rake = this.inHandCount() >= 2 ? Math.min(Math.floor(grossPot * RAKE_PERCENT), this.cfg.bb * 3) : 0;
    if (rake > 0 && pots[0]) {
      pots[0].amount -= rake;
      this.rakeTaken = rake;
      this.sinks.emitPublic({ type: 'RAKE_TAKEN', amount: rake });
    }

    const contenders = this.seats.filter((s) => s.inHand && !s.folded);
    const winners: HandWinner[] = [];
    const reveals: SeatReveal[] = [];

    if (contenders.length === 1) {
      const w = contenders[0];
      const total = pots.reduce((s, p) => s + p.amount, 0);
      w.stack += total;
      winners.push({ seat: w.index, amount: total, potIndex: 0, handLabel: 'Wins uncontested' });
      this.sinks.emitPublic({ type: 'POT_UPDATED', pots });
      this.sinks.emitPublic({ type: 'CHIP_AWARDED', seat: w.index, amount: total, reason: 'pot', stack: w.stack });
    } else {
      this.street = 'showdown';
      const scores = new Map<number, HandScore>();
      for (const s of contenders) {
        const score = evaluate(s.hole, this.board, mustUse);
        scores.set(s.index, score);
        s.revealed = true;
        reveals.push({ seat: s.index, cards: s.hole.slice(), handLabel: score.label });
      }
      this.sinks.emitPublic({ type: 'SHOWDOWN', reveals, board: this.board.slice() });
      await this.delay(900);

      pots.forEach((pot, potIndex) => {
        const eligible = pot.eligibleSeats.filter((i) => scores.has(i));
        if (eligible.length === 0) return;
        let best: HandScore | null = null;
        for (const i of eligible) {
          const sc = scores.get(i)!;
          if (!best || compareScore(sc, best) > 0) best = sc;
        }
        const potWinners = eligible.filter((i) => compareScore(scores.get(i)!, best!) === 0);
        const share = Math.floor(pot.amount / potWinners.length);
        let remainder = pot.amount - share * potWinners.length;
        for (const i of potWinners) {
          let award = share;
          if (remainder > 0) {
            award += 1;
            remainder -= 1;
          }
          this.seats[i].stack += award;
          winners.push({ seat: i, amount: award, potIndex, handLabel: scores.get(i)!.label });
          this.sinks.emitPublic({
            type: 'CHIP_AWARDED',
            seat: i,
            amount: award,
            reason: pot.isSide ? `side pot ${potIndex}` : 'main pot',
            stack: this.seats[i].stack,
          });
        }
      });
    }

    if (this.fairness) this.fairness.serverSeed = this.serverSeed;
    this.sinks.emitPublic({
      type: 'HAND_RESULT',
      result: {
        handId: this.handId!,
        handNumber: this.handNumber,
        winners,
        reveals,
        board: this.board.slice(),
        serverSeed: this.serverSeed,
      },
    });

    const botWinner = winners.find((w) => this.seats[w.seat].isBot);
    if (botWinner && Math.random() < 0.4) {
      const s = this.seats[botWinner.seat];
      const phrase = s.personality!.catchphrases[Math.floor(Math.random() * s.personality!.catchphrases.length)];
      this.sinks.emitPublic({
        type: 'CHAT',
        message: { id: `bw-${this.handNumber}`, seat: s.index, name: s.name ?? 'Bot', text: phrase, kind: 'chat', ts: Date.now() },
      });
    }
  }
}

function sameSet(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const sa = new Set(a);
  return b.every((x) => sa.has(x));
}
