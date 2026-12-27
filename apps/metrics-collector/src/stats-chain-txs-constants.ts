import { CHAIN_INSTRUCTIONS, CHAIN_TX_PAGE, STATS_QUERY } from './constants';

export const CHAIN_TX_PARAMS = {
  ...CHAIN_TX_PAGE.params,
  CHANNEL: 'channel',
  KIND: 'kind',
  START: STATS_QUERY.start,
} as const;
export const CHAIN_TX_KIND_GROUPS = {
  deposit: [CHAIN_INSTRUCTIONS.OPEN, CHAIN_INSTRUCTIONS.TOP_UP],
  settled: [CHAIN_INSTRUCTIONS.SETTLE, CHAIN_INSTRUCTIONS.SETTLE_AND_SEAL],
  payout: [CHAIN_INSTRUCTIONS.DISTRIBUTE],
  reclaim: [CHAIN_INSTRUCTIONS.RECLAIM],
} as const;
export type ChainTxKindGroup = keyof typeof CHAIN_TX_KIND_GROUPS;
