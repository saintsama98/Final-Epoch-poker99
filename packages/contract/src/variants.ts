import type { VariantConfig, VariantId } from './types';

// Variant configs are pure data — adding a new poker variant is a data change,
// not a code change. The engine reads holeCards/boardCards/mustUseHole.
export const VARIANTS: Record<VariantId, VariantConfig> = {
  holdem: {
    id: 'holdem',
    name: "Texas Hold'em",
    holeCards: 2,
    boardCards: 5,
    mustUseHole: null,
  },
  omaha: {
    id: 'omaha',
    name: 'Omaha (PLO)',
    holeCards: 4,
    boardCards: 5,
    mustUseHole: 2,
  },
};

export const VARIANT_LIST: VariantConfig[] = Object.values(VARIANTS);
