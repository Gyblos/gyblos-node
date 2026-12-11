import {
  CHAIN_CHANNEL_CLOSED,
  CHAIN_CHANNEL_STATUSES,
  CHAIN_INSTRUCTIONS,
  CHAIN_TX_PAGE,
} from './constants';

export const CHAIN_CHANNEL_LIST = {
  route: '/v1/stats/chain/channels',
  defaultLimit: CHAIN_TX_PAGE.defaultLimit,
  maxLimit: CHAIN_TX_PAGE.maxLimit,
  params: {
    PAYER: 'payer',
    LIMIT: CHAIN_TX_PAGE.params.LIMIT,
    PAGE: CHAIN_TX_PAGE.params.PAGE,
  },
  states: {
    OPEN: CHAIN_CHANNEL_STATUSES[0],
    CLOSING: CHAIN_CHANNEL_STATUSES[2],
    CLOSED: CHAIN_CHANNEL_CLOSED,
  },
  depositing: [CHAIN_INSTRUCTIONS.OPEN, CHAIN_INSTRUCTIONS.TOP_UP],
  settling: [CHAIN_INSTRUCTIONS.SETTLE, CHAIN_INSTRUCTIONS.SETTLE_AND_SEAL],
  sealing: [CHAIN_INSTRUCTIONS.SETTLE_AND_SEAL, CHAIN_INSTRUCTIONS.SEAL],
  requesting: [CHAIN_INSTRUCTIONS.REQUEST_CLOSE],
} as const;
export type ChainChannelState =
  (typeof CHAIN_CHANNEL_LIST.states)[keyof typeof CHAIN_CHANNEL_LIST.states];
export type ChainChannelCloseKind = (typeof CHAIN_CHANNEL_LIST.sealing)[number];
