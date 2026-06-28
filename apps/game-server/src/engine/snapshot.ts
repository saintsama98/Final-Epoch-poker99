import type {
  Card,
  FairnessRound,
  LegalActions,
  Pot,
  Seat,
  Street,
  TableState,
} from '@pixelpoker/contract';
import { VARIANTS } from '@pixelpoker/contract';
import type { ISeat } from './TableEngine';
import type { TableConfig } from './tableScripts';

// Builds the PUBLIC TableState from the server's internal state, RELATIVE TO ONE VIEWER.
// This is the single chokepoint that strips hidden information: a seat's real hole cards
// are included ONLY for the viewer's own seat or for seats revealed at showdown. Each
// connected client gets its own snapshot via viewerSeat. If a card isn't placed here,
// nothing downstream can leak it. (Ported from the client's single-hero snapshot; the
// `heroSeat` notion is now viewer-relative so the same chokepoint serves N humans.)
export interface SnapshotInput {
  cfg: TableConfig;
  seats: ISeat[];
  board: Card[];
  pots: Pot[];
  dealerSeat: number;
  street: Street;
  handId: string | null;
  handNumber: number;
  viewerSeat: number | null; // the seat this snapshot is being built FOR
  currentActor: number | null;
  legal: LegalActions | null;
  rakeTaken: number;
  fairness: FairnessRound | null;
  anonymous: boolean;
}

export const RAKE_PERCENT = 0.05;

function toPublicSeat(s: ISeat, viewerSeat: number | null): Seat {
  const showCards = s.index === viewerSeat || s.revealed;
  return {
    index: s.index,
    occupied: s.occupied,
    playerId: s.playerId,
    name: s.name,
    avatarId: s.avatarId,
    stack: s.stack,
    committed: s.committed,
    totalCommitted: s.totalCommitted,
    status: !s.occupied
      ? 'empty'
      : s.sittingOut
        ? 'sitting-out'
        : s.folded
          ? 'folded'
          : s.allIn
            ? 'allin'
            : s.inHand
              ? 'active'
              : 'waiting',
    hasCards: s.inHand && s.hole.length > 0,
    cardsHidden: s.inHand && s.hole.length > 0 && !showCards,
    holeCards: showCards && s.hole.length > 0 ? s.hole.slice() : null,
    isDealer: false, // set below via dealerSeat
    isSB: false,
    isBB: false,
    isHero: s.index === viewerSeat,
    lastAction: null,
    showdownLabel: null,
    isBot: s.isBot,
  };
}

export function buildPublicSnapshot(input: SnapshotInput): TableState {
  const variant = VARIANTS[input.cfg.variantId];
  const seats = input.seats.map((s) => {
    const ps = toPublicSeat(s, input.viewerSeat);
    ps.isDealer = s.index === input.dealerSeat;
    return ps;
  });
  return {
    tableId: input.cfg.id,
    name: input.cfg.name,
    variant,
    maxSeats: input.cfg.maxSeats,
    seats,
    board: input.board.slice(),
    pots: input.pots.slice(),
    dealerSeat: input.dealerSeat,
    blinds: { sb: input.cfg.sb, bb: input.cfg.bb, ante: input.cfg.ante, straddle: 0 },
    street: input.street,
    currentActor: input.currentActor,
    legalActions: input.legal,
    timers: {
      actingSeat: input.currentActor,
      turnStartedAt: null,
      turnDurationMs: 20000,
      timeBankMs: 30000,
    },
    heroSeat: input.viewerSeat,
    handId: input.handId,
    handNumber: input.handNumber,
    minBuyIn: input.cfg.minBuyIn,
    maxBuyIn: input.cfg.maxBuyIn,
    rake: { percent: RAKE_PERCENT, cap: input.cfg.bb * 3, taken: input.rakeTaken },
    status: input.street === 'idle' ? 'waiting' : 'running',
    lastResult: null,
    messages: [],
    connection: 'connected',
    fairness: input.fairness,
    anonymous: input.anonymous,
  };
}
