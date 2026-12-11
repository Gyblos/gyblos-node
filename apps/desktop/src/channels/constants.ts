import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';

export const CHANNEL_LIST_DIAGNOSTICS = {
  component: 'desktop-channels',
  operation: 'list',
  level: DIAGNOSTIC_LEVELS.ERROR,
} as const;
export const CHANNEL_LIST_PHASES = { LIST: 'list' } as const;
export type ChannelListPhase =
  (typeof CHANNEL_LIST_PHASES)[keyof typeof CHANNEL_LIST_PHASES];
export const CHANNEL_LIST_CODES = {
  LIST_FAILED: 'CHANNEL_LIST_FAILED',
} as const;
