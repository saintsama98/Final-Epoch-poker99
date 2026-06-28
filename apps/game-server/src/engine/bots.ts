import type { Card, LegalActions, PokerActionType } from '@pixelpoker/contract';
import { evaluate, HAND_CATEGORY } from './handEvaluator';

// ─────────────────────────────────────────────────────────────────────────────
// BOT AI — SERVER-SIDE ONLY. Lightweight heuristic decisions so the table feels
// live. Personality biases aggression/looseness; not meant to be a strong AI.
// ─────────────────────────────────────────────────────────────────────────────

export interface BotPersonality {
  id: string;
  aggression: number; // 0..1 likelihood to bet/raise
  looseness: number; // 0..1 likelihood to play weak hands
  bluff: number; // 0..1
  catchphrases: string[];
  emotes: string[];
}

export interface BotDecisionInput {
  hole: Card[];
  board: Card[];
  legal: LegalActions;
  mustUseHole: number | null;
  stack: number;
  bb: number;
}

export interface BotDecision {
  action: PokerActionType;
  amount?: number;
}

// Rough preflop strength heuristic in [0,1] from two hole cards.
function preflopStrength(hole: Card[]): number {
  const v = (r: string) =>
    ({ T: 10, J: 11, Q: 12, K: 13, A: 14 } as Record<string, number>)[r] ??
    Number(r);
  const [a, b] = hole.map((c) => v(c.rank)).sort((x, y) => y - x);
  const pair = a === b;
  const suited = hole[0].suit === hole[1].suit;
  const gap = a - b;
  let s = (a + b) / 28; // high cards
  if (pair) s += 0.35 + (a / 14) * 0.15;
  if (suited) s += 0.08;
  if (gap === 1) s += 0.05;
  if (gap > 4) s -= 0.1;
  return Math.max(0, Math.min(1, s));
}

// Made-hand strength in [0,1] from category once a board exists.
function madeStrength(hole: Card[], board: Card[], mustUseHole: number | null): number {
  if (board.length === 0) return preflopStrength(hole.slice(0, 2));
  const score = evaluate(hole, board, mustUseHole);
  const byCat: Record<number, number> = {
    [HAND_CATEGORY.HIGH_CARD]: 0.15,
    [HAND_CATEGORY.PAIR]: 0.4,
    [HAND_CATEGORY.TWO_PAIR]: 0.62,
    [HAND_CATEGORY.TRIPS]: 0.78,
    [HAND_CATEGORY.STRAIGHT]: 0.86,
    [HAND_CATEGORY.FLUSH]: 0.92,
    [HAND_CATEGORY.FULL_HOUSE]: 0.96,
    [HAND_CATEGORY.QUADS]: 0.99,
    [HAND_CATEGORY.STRAIGHT_FLUSH]: 1,
  };
  return byCat[score.category] ?? 0.2;
}

export function decideBotAction(
  p: BotPersonality,
  input: BotDecisionInput,
): BotDecision {
  const { legal, hole, board, mustUseHole, bb } = input;
  const strength = madeStrength(hole, board, mustUseHole);
  const roll = Math.random();
  const wantsAction = strength + p.aggression * 0.25 + (roll - 0.5) * 0.2;
  const canCheck = legal.canCheck;
  const callCost = legal.callAmount;
  const potOdds = callCost > 0 ? callCost / (legal.potSize + callCost) : 0;

  // Bluff occasionally when checked to.
  const bluffing = roll < p.bluff * 0.25 && canCheck;

  // Decide to fold facing a bet with weak hands.
  if (!canCheck) {
    const threshold = 0.32 - p.looseness * 0.12;
    if (strength < threshold && strength < potOdds && roll > p.looseness) {
      return { action: 'fold' };
    }
  }

  const wantsRaise =
    legal.actions.includes('raise') || legal.actions.includes('bet');
  const raiseLikely = wantsAction > 0.6 || bluffing;

  if (wantsRaise && raiseLikely && legal.maxRaiseTo > legal.minRaiseTo) {
    // Size between min-raise and ~pot, clamped to stack.
    const potSize = Math.max(legal.potSize, bb * 2);
    const target = Math.min(
      legal.maxRaiseTo,
      Math.max(legal.minRaiseTo, Math.round((legal.minRaiseTo + potSize * (0.5 + p.aggression * 0.5)) / 2)),
    );
    const action: PokerActionType = legal.actions.includes('bet') ? 'bet' : 'raise';
    if (target >= legal.maxRaiseTo) return { action: 'allin' };
    return { action, amount: target };
  }

  if (canCheck) return { action: 'check' };
  if (legal.actions.includes('call')) {
    // All-in call if call costs the whole stack.
    if (callCost >= input.stack) return { action: 'allin' };
    return { action: 'call' };
  }
  return { action: 'fold' };
}
