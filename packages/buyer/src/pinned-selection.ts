import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { PaidChannelEligibility } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  paidChannelEligibility,
  type ObserveChannel,
} from './channel-eligibility';
import { BUYER_SELECTION_CODES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import type { BuyerExecutionFactory } from './free-startup';
import type { SessionState } from './session-manager';
import type { BuyerStartupOptions } from './session-requirements';
import * as retiring from './session-retirement';

type Context = Parameters<BuyerExecutionFactory>[0];

export type PinnedEligibility = (
  signal: AbortSignal,
) => Promise<PaidChannelEligibility>;
export interface PinnedProbes {
  inspect: PinnedEligibility;
  confirm: PinnedEligibility;
}
function pinnedChannel(
  context: Context,
  options: BuyerStartupOptions,
  state: SessionState,
  observe: ObserveChannel,
): PinnedEligibility {
  const { config } = context.prepared;
  return (signal) => {
    const seller = config.sellers.find(
      (entry) => entry.nodeId === config.pinnedNodeId,
    );
    if (
      !seller ||
      context.role.role !== P2P_ROLES.BUYER ||
      (config.session?.totalDepositAtomic !== undefined &&
        config.routing?.allowPinnedFallback)
    )
      return Promise.resolve({ blocker: null, channelRemainingAtomic: null });
    return paidChannelEligibility(
      process.env,
      {
        payer: context.role.buyer,
        network: config.request.network,
        mint: config.request.asset,
        maxAtomic: config.request.maxAtomic,
        renewalPolicy: config.session,
        pinnedNodeId: config.pinnedNodeId,
        activeRequest: state.activeRequest,
        nodeId: seller.nodeId,
        owner: seller.owner,
      },
      options.channelClock ?? Date.now,
      observe,
      signal,
    );
  };
}
export function pinnedChannels(
  context: Context,
  options: BuyerStartupOptions,
  state: SessionState,
): PinnedProbes {
  return {
    inspect: pinnedChannel(
      context,
      options,
      state,
      async () => SESSION_STATES.OPEN,
    ),
    confirm: pinnedChannel(
      context,
      options,
      state,
      retiring.observe(state, options, context.role.rpcUrl),
    ),
  };
}
export function pinnedSelection<T>(
  pinned: PinnedProbes,
  pinnedNodeId: string | undefined,
  select: (excluded: ReadonlySet<string>, signal: AbortSignal) => Promise<T>,
  refuse: (signal: AbortSignal) => (error: unknown) => never,
) {
  const refusal = async (
    error: unknown,
    signal: AbortSignal,
  ): Promise<never> => {
    if (
      pinnedNodeId &&
      error instanceof FreeSelectionFailure &&
      error.decision.code === BUYER_SELECTION_CODES.NO_OFFER &&
      (await pinned.confirm(signal)).blocker === SESSION_CODES.CLOSED
    )
      throw new UnsentSellerChoiceError(SESSION_CODES.CLOSED, pinnedNodeId);
    return refuse(signal)(error);
  };
  return async (
    excluded: ReadonlySet<string>,
    current: AbortSignal,
  ): Promise<T> => {
    if (
      pinnedNodeId &&
      (await pinned.inspect(current)).blocker === SESSION_CODES.CLOSED
    )
      throw new UnsentSellerChoiceError(SESSION_CODES.CLOSED, pinnedNodeId);
    return select(excluded, current).catch((error: unknown) =>
      refusal(error, current),
    );
  };
}
