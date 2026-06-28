// @pixelpoker/contract — the shared game wire-protocol. Server and client both import these.
// Seeded verbatim from the client's src/domain (+ fairness/deck from transport/mock). The
// game-server emits exactly these ServerEvent shapes and accepts exactly these ClientIntents.
export * from './types.js';
export * from './events.js';
export * from './intents.js';
export * from './variants.js';
export * from './fairness.js';
export * from './deck.js';
