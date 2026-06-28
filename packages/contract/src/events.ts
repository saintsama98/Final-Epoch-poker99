// ─────────────────────────────────────────────────────────────────────────────
// SERVER EVENTS — the single inbound stream. The MockGameServer emits exactly
// these shapes today; a real WebSocket server will emit the same ones later.
// CRITICAL: events never carry information the recipient is not allowed to see.
// Opponent hole cards appear ONLY in SHOWDOWN.
// ─────────────────────────────────────────────────────────────────────────────
import type {
  Blinds,
  Card,
  ChatMessage,
  HandResult,
  LegalActions,
  Pot,
  SeatReveal,
  Street,
  TableState,
  VariantConfig,
} from './types';

export interface PublicPlayer {
  playerId: string;
  name: string;
  avatarId: string;
  stack: number;
  isBot: boolean;
}

export interface BlindPost {
  seat: number;
  amount: number;
  kind: 'sb' | 'bb' | 'ante' | 'straddle';
}

export type ServerEvent =
  // Full authoritative snapshot — the reducer can rebuild everything from this.
  | { type: 'STATE_SNAPSHOT'; state: TableState }
  | { type: 'PLAYER_JOINED'; seat: number; player: PublicPlayer; isHero: boolean }
  | { type: 'PLAYER_LEFT'; seat: number }
  | {
      type: 'HAND_STARTED';
      handId: string;
      handNumber: number;
      dealerSeat: number;
      blinds: Blinds;
      variant: VariantConfig;
      seatsInHand: number[]; // these seats get face-down cards
      // Provable-fairness commitment, published BEFORE any card is dealt.
      fairness: {
        algo: string;
        commitment: string;
        clientSeed: string;
        nonce: number;
        holeCount: number;
      };
    }
  // Sent ONLY to the recipient — carries real card values for that seat alone.
  | { type: 'CARDS_DEALT'; seat: number; cards: Card[] }
  | { type: 'BLINDS_POSTED'; posts: BlindPost[] }
  // Broadcast: whose turn + timer. legalActions present ONLY for the recipient.
  | {
      type: 'ACTION_REQUEST';
      seat: number;
      legalActions: LegalActions | null;
      timeLeftMs: number;
      turnDurationMs: number;
      timeBankMs: number;
      serverNow: number;
    }
  | {
      type: 'PLAYER_ACTED';
      seat: number;
      action: string; // 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'
      amount: number; // chips moved by this action
      committed: number; // seat.committed after
      totalCommitted: number;
      stack: number; // seat.stack after
      label: string; // display label
      isAllIn: boolean;
    }
  | { type: 'COMMUNITY_CARDS'; street: Street; board: Card[] }
  | { type: 'POT_UPDATED'; pots: Pot[] }
  | { type: 'SHOWDOWN'; reveals: SeatReveal[]; board: Card[] }
  | { type: 'HAND_RESULT'; result: HandResult }
  // Ledger events — applied to a displayed stack/balance, never a direct setter.
  | { type: 'CHIP_AWARDED'; seat: number; amount: number; reason: string; stack: number }
  | { type: 'RAKE_TAKEN'; amount: number }
  | { type: 'CHAT'; message: ChatMessage }
  | { type: 'EMOTE'; seat: number; emote: string; name: string }
  | { type: 'ERROR'; code: string; message: string };

export type ServerEventType = ServerEvent['type'];
