import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { StartChannelWork } from './buyer-channel-prepare';
import type { Current, State } from './buyer-session';
import { bounded } from './operation';

// Financial startup ports shared by node hosts and adapter construction without duplicate definitions.
export type {
  BatchBuyerBackend as BuyerSessionBackend,
  BatchSellerBackend as SellerSessionBackend,
} from '@gyblos/payments-upto/batch-session';

export interface RechargeState {
  running?: {
    answered: Promise<void>;
    telling?: Promise<void>;
    ended: Promise<void>;
    waitUntil?: number;
    stop(): void;
  };
  paused?: { channelId: string | null; until: number };
}
export interface ChannelRecharger {
  readonly supportsWindow?: true;
  afterAnswer<Remote extends BatchDestination>(
    state: State<Remote>,
    opened: Current<Remote>,
    quote: SignedOfferV2,
  ): void;
  forQuestion<Remote extends BatchDestination>(
    state: State<Remote>,
    opened: Current<Remote>,
    quote: SignedOfferV2,
    signal: AbortSignal,
    start: StartChannelWork,
  ): Promise<void>;
  stop<Remote extends BatchDestination>(state: State<Remote>): Promise<void>;
}

export function getBackend<Remote extends BatchDestination>(
  state: State<Remote>,
  signal: AbortSignal,
  start: StartChannelWork,
) {
  if (!state.backend) {
    const pending = start(() => state.options.backend());
    state.backend = pending;
    void pending.catch(() => {
      if (state.backend === pending) state.backend = undefined;
    });
  }
  return bounded(state.backend, signal);
}
