import type { Card, Rank, Suit } from './types';

const SUITS: Suit[] = ['c', 'd', 'h', 's'];
const RANKS: Rank[] = [
  '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A',
];

export function freshDeck(): Card[] {
  const deck: Card[] = [];
  for (const s of SUITS) for (const r of RANKS) deck.push({ rank: r, suit: s });
  return deck;
}

// Fisher–Yates. (Browser runtime — Math.random is fine here; a real server would
// use a CSPRNG, which the Fairness panel references as a later upgrade.)
export function shuffle(deck: Card[]): Card[] {
  const d = deck.slice();
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

export function cardToString(c: Card): string {
  return `${c.rank}${c.suit}`;
}
