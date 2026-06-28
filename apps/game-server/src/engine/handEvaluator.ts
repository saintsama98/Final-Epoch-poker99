import type { Card, Rank } from '@pixelpoker/contract';

// ─────────────────────────────────────────────────────────────────────────────
// HAND EVALUATOR — SERVER-SIDE ONLY. Lives behind the transport so the client
// never computes who wins. Evaluates the best 5-card hand and a comparable
// score, plus a human-readable label for showdown.
// ─────────────────────────────────────────────────────────────────────────────

const RANKS: Rank[] = [
  '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A',
];
const RANK_VALUE: Record<Rank, number> = RANKS.reduce(
  (acc, r, i) => ((acc[r] = i + 2), acc),
  {} as Record<Rank, number>,
);
const RANK_NAME: Record<number, string> = {
  2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven',
  8: 'Eight', 9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace',
};
const RANK_NAME_PLURAL: Record<number, string> = {
  2: 'Twos', 3: 'Threes', 4: 'Fours', 5: 'Fives', 6: 'Sixes', 7: 'Sevens',
  8: 'Eights', 9: 'Nines', 10: 'Tens', 11: 'Jacks', 12: 'Queens', 13: 'Kings', 14: 'Aces',
};

export const HAND_CATEGORY = {
  HIGH_CARD: 0,
  PAIR: 1,
  TWO_PAIR: 2,
  TRIPS: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  QUADS: 7,
  STRAIGHT_FLUSH: 8,
} as const;

export interface HandScore {
  category: number;
  tiebreak: number[]; // descending significance
  label: string;
}

/** a beats b => positive; tie => 0. */
export function compareScore(a: HandScore, b: HandScore): number {
  if (a.category !== b.category) return a.category - b.category;
  for (let i = 0; i < Math.max(a.tiebreak.length, b.tiebreak.length); i++) {
    const av = a.tiebreak[i] ?? 0;
    const bv = b.tiebreak[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

function combinations<T>(arr: T[], k: number): T[][] {
  const result: T[][] = [];
  const combo: T[] = [];
  const recurse = (start: number) => {
    if (combo.length === k) {
      result.push(combo.slice());
      return;
    }
    for (let i = start; i < arr.length; i++) {
      combo.push(arr[i]);
      recurse(i + 1);
      combo.pop();
    }
  };
  recurse(0);
  return result;
}

function score5(cards: Card[]): HandScore {
  const values = cards.map((c) => RANK_VALUE[c.rank]).sort((a, b) => b - a);
  const suits = cards.map((c) => c.suit);
  const isFlush = suits.every((s) => s === suits[0]);

  // Rank frequency
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  // Sort by (count desc, value desc)
  const grouped = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || b[0] - a[0],
  );

  // Straight detection (with wheel A-2-3-4-5)
  const uniq = [...new Set(values)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    else if (
      uniq[0] === 14 && uniq[1] === 5 && uniq[2] === 4 && uniq[3] === 3 && uniq[4] === 2
    ) {
      straightHigh = 5; // wheel
    }
  }

  const high = (v: number) => RANK_NAME[v];
  const highP = (v: number) => RANK_NAME_PLURAL[v];

  if (isFlush && straightHigh) {
    if (straightHigh === 14)
      return { category: HAND_CATEGORY.STRAIGHT_FLUSH, tiebreak: [14], label: 'Royal Flush' };
    return {
      category: HAND_CATEGORY.STRAIGHT_FLUSH,
      tiebreak: [straightHigh],
      label: `Straight Flush, ${high(straightHigh)} high`,
    };
  }
  if (grouped[0][1] === 4) {
    return {
      category: HAND_CATEGORY.QUADS,
      tiebreak: [grouped[0][0], grouped[1][0]],
      label: `Four of a Kind, ${highP(grouped[0][0])}`,
    };
  }
  if (grouped[0][1] === 3 && grouped[1][1] === 2) {
    return {
      category: HAND_CATEGORY.FULL_HOUSE,
      tiebreak: [grouped[0][0], grouped[1][0]],
      label: `Full House, ${highP(grouped[0][0])} full of ${highP(grouped[1][0])}`,
    };
  }
  if (isFlush) {
    return {
      category: HAND_CATEGORY.FLUSH,
      tiebreak: values,
      label: `Flush, ${high(values[0])} high`,
    };
  }
  if (straightHigh) {
    return {
      category: HAND_CATEGORY.STRAIGHT,
      tiebreak: [straightHigh],
      label: `Straight, ${high(straightHigh)} high`,
    };
  }
  if (grouped[0][1] === 3) {
    return {
      category: HAND_CATEGORY.TRIPS,
      tiebreak: [grouped[0][0], ...grouped.slice(1).map((g) => g[0])],
      label: `Three of a Kind, ${highP(grouped[0][0])}`,
    };
  }
  if (grouped[0][1] === 2 && grouped[1][1] === 2) {
    const hiPair = Math.max(grouped[0][0], grouped[1][0]);
    const loPair = Math.min(grouped[0][0], grouped[1][0]);
    return {
      category: HAND_CATEGORY.TWO_PAIR,
      tiebreak: [hiPair, loPair, grouped[2][0]],
      label: `Two Pair, ${highP(hiPair)} and ${highP(loPair)}`,
    };
  }
  if (grouped[0][1] === 2) {
    return {
      category: HAND_CATEGORY.PAIR,
      tiebreak: [grouped[0][0], ...grouped.slice(1).map((g) => g[0])],
      label: `Pair of ${highP(grouped[0][0])}`,
    };
  }
  return {
    category: HAND_CATEGORY.HIGH_CARD,
    tiebreak: values,
    label: `High Card, ${high(values[0])}`,
  };
}

function bestOf(combos: Card[][]): HandScore {
  let best: HandScore | null = null;
  for (const c of combos) {
    const s = score5(c);
    if (!best || compareScore(s, best) > 0) best = s;
  }
  return best!;
}

/** Hold'em-style: best 5 of any 7 (hole + board). */
export function evaluateHoldem(hole: Card[], board: Card[]): HandScore {
  return bestOf(combinations([...hole, ...board], 5));
}

/** Omaha: exactly 2 hole + exactly 3 board. */
export function evaluateOmaha(hole: Card[], board: Card[]): HandScore {
  const holeCombos = combinations(hole, 2);
  const boardCombos = combinations(board, 3);
  const all: Card[][] = [];
  for (const h of holeCombos)
    for (const b of boardCombos) all.push([...h, ...b]);
  return bestOf(all);
}

export function evaluate(
  hole: Card[],
  board: Card[],
  mustUseHole: number | null,
): HandScore {
  return mustUseHole === 2 ? evaluateOmaha(hole, board) : evaluateHoldem(hole, board);
}
