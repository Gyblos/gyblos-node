import { REQUEST_TIMING_PHASES } from '@gyblos/runtime/constants';

export const REQUEST_TIMING = {
  phases: {
    CATALOG: 'catalog',
    QUOTE: 'quote',
    QUOTE_WINNER: 'quote-winner',
    CHANNEL_CHECK: 'channel-check',
    RPC_READ: 'rpc-read',
    CHANNEL_OPEN: 'channel-open',
    ...REQUEST_TIMING_PHASES,
  },
  relays: {
    NA1: 'na1',
    NA2: 'na2',
    OTHER: 'other',
  },
} as const;
