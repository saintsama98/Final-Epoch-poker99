import { resolveLedger, type Ledger } from '@pixelpoker/ledger';

// Platform-wide ledger shared across all table rooms AND the api/chain-indexer processes.
// resolveLedger() returns a RemoteLedger (HTTP client to the shared LedgerService) when
// LEDGER_URL is set, else an in-process InMemoryLedger for standalone dev/tests. Either way
// it's the same Ledger interface — the rooms don't care which is behind it.
export const ledger: Ledger = resolveLedger();
