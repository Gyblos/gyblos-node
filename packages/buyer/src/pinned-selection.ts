import type { BuyerRouteSelection } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import type { PaidChannelEligibility } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { paidChannelEligibility } from './channel-eligibility';
import { BUYER_SELECTION_CODES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import type { BuyerExecutionFactory } from './free-startup';
import type { BuyerStartupOptions } from './session-requirements';
import * as retiring from './session-retirement';

type Context = Parameters<BuyerExecutionFactory>[0];

interface PinnedState extends retiring.RetirementState {
  activeRequest?(id: string, sellerNodeId: string): boolean;
}
export type PinnedConfirmation = (
  signal: AbortSignal,
) => Promise<PaidChannelEligibility>;
export function pinnedConfirmation(
  context: Context,
  options: BuyerStartupOptions,
  state: PinnedState,
): PinnedConfirmation {
  const { config } = context.prepared;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  return (signal): Promise<PaidChannelEligibility> => {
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
export function pinnedSelection<T>(
  confirm: PinnedConfirmation,
  pinnedNodeId: string | undefined,
  select: (
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    policy: BuyerRouteSelection,
  ) => Promise<T>,
  refuse: (signal: AbortSignal) => (error: unknown) => never,
) {
  return async (
    excluded: ReadonlySet<string>,
    current: AbortSignal,
    policy: BuyerRouteSelection,
  ): Promise<T> => {
    try {
      return await select(excluded, current, policy);
    } catch (error) {
      if (
        pinnedNodeId &&
        error instanceof FreeSelectionFailure &&
        error.decision.code === BUYER_SELECTION_CODES.NO_OFFER &&
        (
          await confirm(
            AbortSignal.any([
              current,
              AbortSignal.timeout(BUYER_PAYMENT_REVIEW.deadlineMs),
            ]),
          )
        ).blocker === SESSION_CODES.CLOSED
      )
        return refuse(current)(
          new UnsentSellerChoiceError(SESSION_CODES.CLOSED, pinnedNodeId),
        );
      return refuse(current)(error);
    }
  };
}
