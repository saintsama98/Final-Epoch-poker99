import type { VariantId } from '@pixelpoker/contract';
import type { BotPersonality } from './bots';

// ─────────────────────────────────────────────────────────────────────────────
// SCRIPTED TABLE CATALOG — pure data describing the mock lobby: cash tables,
// the bot roster seated at each, and tournament metadata. A real lobby service
// will later return the same shapes.
// ─────────────────────────────────────────────────────────────────────────────

export const PERSONALITIES: Record<string, BotPersonality> = {
  veteran: {
    id: 'veteran',
    aggression: 0.45,
    looseness: 0.35,
    bluff: 0.3,
    catchphrases: ['Patience wins pots.', 'Seen it all, kid.', "I'll wait for my spot."],
    emotes: ['🙂', '👍', '🎩'],
  },
  hothead: {
    id: 'hothead',
    aggression: 0.85,
    looseness: 0.7,
    bluff: 0.6,
    catchphrases: ["Let's gamble!", 'All day every day.', "You can't fold forever."],
    emotes: ['😤', '🔥', '💥'],
  },
  stoic: {
    id: 'stoic',
    aggression: 0.5,
    looseness: 0.25,
    bluff: 0.2,
    catchphrases: ['...', 'Hmph.', 'Acceptable.'],
    emotes: ['😐', '🗿', '🤔'],
  },
  cheerful: {
    id: 'cheerful',
    aggression: 0.55,
    looseness: 0.55,
    bluff: 0.35,
    catchphrases: ['Good luck everyone!', 'What a hand!', 'Nicely played!'],
    emotes: ['😄', '🎉', '✨'],
  },
  sharp: {
    id: 'sharp',
    aggression: 0.65,
    looseness: 0.3,
    bluff: 0.45,
    catchphrases: ['Math never lies.', 'Pot odds say call.', 'Expected value, friend.'],
    emotes: ['🧐', '📈', '🎯'],
  },
  rookie: {
    id: 'rookie',
    aggression: 0.4,
    looseness: 0.6,
    bluff: 0.2,
    catchphrases: ['Is this a good hand?', 'Here goes nothing!', 'I think I have something.'],
    emotes: ['😅', '🍀', '❓'],
  },
};

export interface BotSeed {
  name: string;
  avatarId: string;
  stack: number;
  personality: BotPersonality;
}

export interface TableConfig {
  id: string;
  name: string;
  variantId: VariantId;
  maxSeats: number;
  sb: number;
  bb: number;
  ante: number;
  minBuyIn: number;
  maxBuyIn: number;
  speed: 'normal' | 'turbo' | 'hyper';
  bots: BotSeed[];
  /** Anonymous table — opponent names masked (anti-profiling ecology feature). */
  anonymous?: boolean;
  /** Tournament metadata when this entry is an MTT/SNG. */
  tournament?: TournamentInfo;
}

export interface BlindLevel {
  level: number;
  sb: number;
  bb: number;
  ante: number;
  durationMin: number;
}

export interface TournamentInfo {
  kind: 'MTT' | 'SNG';
  buyIn: number;
  fee: number;
  guaranteedPrize: number;
  startingStack: number;
  registered: number;
  capacity: number;
  startsInMin: number;
  blindStructure: BlindLevel[];
  payouts: { place: number; pct: number }[];
}

function bot(name: string, avatarId: string, p: string, stack = 1000): BotSeed {
  return { name, avatarId, stack, personality: PERSONALITIES[p] };
}

const STANDARD_STRUCTURE: BlindLevel[] = [
  { level: 1, sb: 10, bb: 20, ante: 0, durationMin: 10 },
  { level: 2, sb: 15, bb: 30, ante: 0, durationMin: 10 },
  { level: 3, sb: 25, bb: 50, ante: 5, durationMin: 10 },
  { level: 4, sb: 50, bb: 100, ante: 10, durationMin: 10 },
  { level: 5, sb: 75, bb: 150, ante: 15, durationMin: 10 },
  { level: 6, sb: 100, bb: 200, ante: 25, durationMin: 10 },
  { level: 7, sb: 150, bb: 300, ante: 30, durationMin: 10 },
  { level: 8, sb: 250, bb: 500, ante: 50, durationMin: 10 },
];

const STANDARD_PAYOUTS = [
  { place: 1, pct: 50 },
  { place: 2, pct: 30 },
  { place: 3, pct: 20 },
];

export const TABLE_CATALOG: TableConfig[] = [
  {
    id: 'oak-room',
    name: 'The Oak Room',
    variantId: 'holdem',
    maxSeats: 6,
    sb: 1,
    bb: 2,
    ante: 0,
    minBuyIn: 80,
    maxBuyIn: 400,
    speed: 'normal',
    bots: [
      bot('Marcus', 'veteran', 'veteran', 380),
      bot('Trixie', 'cheerful', 'cheerful', 240),
      bot('Vince', 'hothead', 'hothead', 410),
      bot('Dr. Quinn', 'sharp', 'sharp', 300),
      bot('Stone', 'stoic', 'stoic', 350),
    ],
  },
  {
    id: 'velvet-lounge',
    name: 'Velvet Lounge',
    variantId: 'holdem',
    maxSeats: 9,
    sb: 5,
    bb: 10,
    ante: 1,
    minBuyIn: 400,
    maxBuyIn: 2000,
    speed: 'normal',
    bots: [
      bot('Marcus', 'veteran', 'veteran', 1800),
      bot('Vince', 'hothead', 'hothead', 2000),
      bot('Dr. Quinn', 'sharp', 'sharp', 1500),
      bot('Stone', 'stoic', 'stoic', 1650),
      bot('Penny', 'rookie', 'rookie', 900),
      bot('Trixie', 'cheerful', 'cheerful', 1200),
    ],
  },
  {
    id: 'brass-rail',
    name: 'Brass Rail (Turbo · Anonymous)',
    variantId: 'holdem',
    maxSeats: 6,
    sb: 2,
    bb: 5,
    ante: 0,
    minBuyIn: 200,
    maxBuyIn: 1000,
    speed: 'turbo',
    anonymous: true,
    bots: [
      bot('Vince', 'hothead', 'hothead', 800),
      bot('Sharp Sue', 'sharp', 'sharp', 950),
      bot('Penny', 'rookie', 'rookie', 600),
    ],
  },
  {
    id: 'omaha-parlor',
    name: 'Omaha Parlor (PLO)',
    variantId: 'omaha',
    maxSeats: 6,
    sb: 1,
    bb: 2,
    ante: 0,
    minBuyIn: 100,
    maxBuyIn: 500,
    speed: 'normal',
    bots: [
      bot('Marcus', 'veteran', 'veteran', 460),
      bot('Trixie', 'cheerful', 'cheerful', 380),
      bot('Dr. Quinn', 'sharp', 'sharp', 500),
    ],
  },
];

export const TOURNAMENT_CATALOG: TableConfig[] = [
  {
    id: 'sunday-major',
    name: 'Sunday Major',
    variantId: 'holdem',
    maxSeats: 9,
    sb: 10,
    bb: 20,
    ante: 0,
    minBuyIn: 1500,
    maxBuyIn: 1500,
    speed: 'normal',
    bots: [
      bot('Marcus', 'veteran', 'veteran', 1500),
      bot('Vince', 'hothead', 'hothead', 1500),
      bot('Dr. Quinn', 'sharp', 'sharp', 1500),
      bot('Stone', 'stoic', 'stoic', 1500),
      bot('Penny', 'rookie', 'rookie', 1500),
      bot('Trixie', 'cheerful', 'cheerful', 1500),
    ],
    tournament: {
      kind: 'MTT',
      buyIn: 100,
      fee: 9,
      guaranteedPrize: 100000,
      startingStack: 1500,
      registered: 842,
      capacity: 2000,
      startsInMin: 23,
      blindStructure: STANDARD_STRUCTURE,
      payouts: [
        { place: 1, pct: 22 },
        { place: 2, pct: 14 },
        { place: 3, pct: 10 },
        { place: 4, pct: 7 },
        { place: 5, pct: 5 },
      ],
    },
  },
  {
    id: 'turbo-sng',
    name: 'Turbo Sit & Go',
    variantId: 'holdem',
    maxSeats: 6,
    sb: 10,
    bb: 20,
    ante: 0,
    minBuyIn: 1500,
    maxBuyIn: 1500,
    speed: 'turbo',
    bots: [
      bot('Marcus', 'veteran', 'veteran', 1500),
      bot('Vince', 'hothead', 'hothead', 1500),
      bot('Sharp Sue', 'sharp', 'sharp', 1500),
      bot('Penny', 'rookie', 'rookie', 1500),
      bot('Stone', 'stoic', 'stoic', 1500),
    ],
    tournament: {
      kind: 'SNG',
      buyIn: 20,
      fee: 2,
      guaranteedPrize: 0,
      startingStack: 1500,
      registered: 4,
      capacity: 6,
      startsInMin: 0,
      blindStructure: STANDARD_STRUCTURE,
      payouts: STANDARD_PAYOUTS,
    },
  },
];

let catalogOverride: TableConfig[] | null = null;

/** Load lobby tables from Postgres (beta stack). Falls back to baked-in catalog. */
export function setCatalogCache(tables: TableConfig[]): void {
  catalogOverride = tables;
}

export function getAllTables(): TableConfig[] {
  return catalogOverride ?? [...TABLE_CATALOG, ...TOURNAMENT_CATALOG];
}

export function findTableConfig(id: string): TableConfig | undefined {
  return getAllTables().find((t) => t.id === id);
}
