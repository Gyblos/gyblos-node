import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { StartChannelWork } from './buyer-channel-prepare';
import { bounded } from './buyer-operation';
import type { State } from './buyer-session';

// Financial startup ports shared by node hosts and adapter construction without duplicate definitions.
export type {
  BatchBuyerBackend as BuyerSessionBackend,
  BatchSellerBackend as SellerSessionBackend,
} from '@gyblos/payments-upto/batch-session';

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
