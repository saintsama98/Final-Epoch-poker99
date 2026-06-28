// ─────────────────────────────────────────────────────────────────────────────
// DOMAIN TYPES — the data contract the real server will also produce.
// TableState contains ONLY information the seated player is allowed to see.
// Hidden cards are structurally absent (see Seat.holeCards / cardsHidden).
// ─────────────────────────────────────────────────────────────────────────────

export type Suit = 'c' | 'd' | 'h' | 's';
export type Rank =
  | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'T' | 'J' | 'Q' | 'K' | 'A';

export interface Card {
  rank: Rank;
  suit: Suit;
}

/** A face-down card placeholder carries no rank/suit — impossible to leak. */
export interface CardBack {
  hidden: true;
}

export type MaybeCard = Card | CardBack;

// ── Variants (data-driven; no hardcoded Hold'em assumptions) ────────────────
export type VariantId = 'holdem' | 'omaha';

export interface VariantConfig {
  id: VariantId;
  name: string;
  holeCards: number; // 2 (Hold'em) / 4 (Omaha)
  boardCards: number; // 5
  /** Omaha must use exactly 2 hole cards; Hold'em uses any. */
  mustUseHole: number | null;
}

// ── Actions ─────────────────────────────────────────────────────────────────
export type PokerActionType =
  | 'fold'
  | 'check'
  | 'call'
  | 'bet'
  | 'raise'
  | 'allin'
  | 'post'; // blind/ante posting (informational)

export type AutoAction = 'none' | 'check-fold' | 'check' | 'call-any';

/** Present in state ONLY while it is the hero's turn (mirrors ACTION_REQUEST). */
export interface LegalActions {
  actions: PokerActionType[];
  callAmount: number; // chips needed to call
  minRaiseTo: number; // minimum total bet/raise-to
  maxRaiseTo: number; // maximum (effective all-in)
  canCheck: boolean;
  potSize: number; // for pot-fraction presets
  toAct: number; // seat index this request targets
}

// ── Seats ─────────────────────────────────────────────────────────────────
export type SeatStatus =
  | 'empty'
  | 'waiting' // seated, not in current hand
  | 'active' // in the hand, can act
  | 'folded'
  | 'allin'
  | 'sitting-out';

export interface Seat {
  index: number;
  occupied: boolean;
  playerId: string | null;
  name: string | null;
  avatarId: string | null;
  stack: number; // chips at the seat
  committed: number; // chips committed THIS betting round (the current bet line)
  totalCommitted: number; // chips committed this hand (all streets)
  status: SeatStatus;
  hasCards: boolean; // dealt into the current hand
  cardsHidden: boolean; // has cards but values are hidden (render backs)
  holeCards: Card[] | null; // present only for hero, or at showdown reveal
  isDealer: boolean;
  isSB: boolean;
  isBB: boolean;
  isHero: boolean; // the local player's seat
  lastAction: string | null; // display label e.g. "Raise 200"
  showdownLabel: string | null; // hand strength at showdown
  isBot: boolean;
}

// ── Pots ─────────────────────────────────────────────────────────────────
export interface Pot {
  amount: number;
  eligibleSeats: number[];
  isSide: boolean;
}

export interface Blinds {
  sb: number;
  bb: number;
  ante: number;
  straddle: number;
}

export type Street = 'idle' | 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';

export interface TableTimers {
  actingSeat: number | null;
  turnStartedAt: number | null; // ms epoch (server clock)
  turnDurationMs: number;
  timeBankMs: number;
}

export interface RakeInfo {
  percent: number; // e.g. 0.05
  cap: number; // max chips per pot
  taken: number; // accumulated this hand
}

// ── Hand results ────────────────────────────────────────────────────────────
export interface SeatReveal {
  seat: number;
  cards: Card[];
  handLabel: string;
}

export interface HandWinner {
  seat: number;
  amount: number;
  potIndex: number;
  handLabel: string;
}

export interface HandResult {
  handId: string;
  handNumber: number;
  winners: HandWinner[];
  reveals: SeatReveal[];
  board: Card[];
  /** Revealed provable-fairness server seed (post-hand). */
  serverSeed: string;
}

// ── Provable fairness (commit-reveal) ────────────────────────────────────────
export interface FairnessRound {
  algo: string; // 'commit-reveal-hmac-sha256'
  commitment: string; // SHA256(serverSeed), published before the deal
  clientSeed: string;
  nonce: number; // = hand number
  holeCount: number; // cards consumed before the board (holeCards * playersInHand)
  serverSeed: string | null; // revealed after the hand
}

// ── Chat / social ───────────────────────────────────────────────────────────
export interface ChatMessage {
  id: string;
  seat: number | null;
  name: string;
  text: string;
  kind: 'chat' | 'emote' | 'system';
  ts: number;
}

// ── The full visible table state ─────────────────────────────────────────────
export interface TableState {
  tableId: string;
  name: string;
  variant: VariantConfig;
  maxSeats: number; // 6 or 9
  seats: Seat[];
  board: Card[];
  pots: Pot[];
  dealerSeat: number;
  blinds: Blinds;
  street: Street;
  currentActor: number | null;
  legalActions: LegalActions | null; // only when it is the hero's turn
  timers: TableTimers;
  heroSeat: number | null;
  handId: string | null;
  handNumber: number;
  minBuyIn: number;
  maxBuyIn: number;
  rake: RakeInfo;
  status: 'waiting' | 'running' | 'paused';
  lastResult: HandResult | null;
  messages: ChatMessage[];
  connection: 'connected' | 'connecting' | 'reconnecting' | 'disconnected';
  /** Current hand's provable-fairness round (commitment now, seed revealed at end). */
  fairness: FairnessRound | null;
  /** Whether opponents' names are masked (ecology / anti-profiling). */
  anonymous: boolean;
}
