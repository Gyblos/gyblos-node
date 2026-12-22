import { CHAIN_INSTRUCTIONS, CHAIN_TX_PAGE } from './constants';

export const CHAIN_TX_PARAMS = {
  ...CHAIN_TX_PAGE.params,
  CHANNEL: 'channel',
  KIND: 'kind',
} as const;
export const CHAIN_TX_KIND_GROUPS = {
  deposit: [CHAIN_INSTRUCTIONS.OPEN, CHAIN_INSTRUCTIONS.TOP_UP],
  settled: [CHAIN_INSTRUCTIONS.SETTLE, CHAIN_INSTRUCTIONS.SETTLE_AND_SEAL],
  payout: [CHAIN_INSTRUCTIONS.DISTRIBUTE],
  reclaim: [CHAIN_INSTRUCTIONS.RECLAIM],
} as const;
export type ChainTxKindGroup = keyof typeof CHAIN_TX_KIND_GROUPS;
