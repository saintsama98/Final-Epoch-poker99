// ─────────────────────────────────────────────────────────────────────────────
// CLIENT INTENTS — the only thing the client emits. It never mutates game state
// directly; it asks the (mock/real) server to, via transport.send(intent).
// ─────────────────────────────────────────────────────────────────────────────
import type { AutoAction, PokerActionType } from './types';

export type ClientIntent =
  | { type: 'SIT'; seat: number; name: string; avatarId: string; buyIn: number }
  | { type: 'LEAVE' }
  | { type: 'BUY_IN'; amount: number }
  | { type: 'ACTION'; action: PokerActionType; amount?: number }
  | { type: 'SET_AUTO_ACTION'; auto: AutoAction }
  | { type: 'CHAT'; text: string }
  | { type: 'EMOTE'; emote: string }
  | { type: 'SHOW_CARDS' }
  | { type: 'SIT_OUT' }
  | { type: 'RETURN' }
  | { type: 'SET_CLIENT_SEED'; clientSeed: string }
  | { type: 'REPORT_PLAYER'; seat: number; reason: string };

export type ClientIntentType = ClientIntent['type'];
