import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  UnsentSellerBusyError,
  type BuyerRoutePorts,
  type BuyerRouteSelection,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import type { PaidChannelEligibility } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { paidChannelEligibility } from './channel-eligibility';
import { BUYER_SELECTION_CODES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import { pinnedFallback } from './pinned-policy';
import type { BuyerSelectionConfig } from './selection-config';
import type { BuyerStartupOptions } from './session-requirements';
import * as retiring from './session-retirement';

interface PinnedContext {
  prepared: { config: BuyerSelectionConfig };
  role: RoleConfig;
}

interface PinnedState extends retiring.RetirementState {
  activeRequest?(id: string, sellerNodeId: string): boolean;
}
export type PinnedConfirmation = (
  signal: AbortSignal,
) => Promise<PaidChannelEligibility>;
export function pinnedConfirmation(
  context: PinnedContext,
  options: BuyerStartupOptions,
  state: PinnedState,
): PinnedConfirmation {
  const { config } = context.prepared;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  const nothing: PaidChannelEligibility = {
    blocker: null,
    channelRemainingAtomic: null,
  };
  return async (signal): Promise<PaidChannelEligibility> => {
    if (context.role.role !== P2P_ROLES.BUYER) return nothing;
    const { buyer } = context.role;
    const eligible = (seller: {
      nodeId: string;
      owner: string;
    }): Promise<PaidChannelEligibility> =>
      paidChannelEligibility(
        process.env,
        {
          payer: buyer,
          network: config.request.network,
          mint: config.request.asset,
          maxAtomic: config.request.maxAtomic,
          renewalPolicy: config.session,
          pinnedNodeId: config.pinnedNodeId,
          activeRequest: state.activeRequest,
          retiredSellerIds: retiring.retiredSellers(state),
          nodeId: seller.nodeId,
          owner: seller.owner,
        },
        options.channelClock ?? Date.now,
        retiring.closedWhenRetired(state, observe, seller.nodeId),
        signal,
      );
    if (config.pinnedNodeId) {
      const seller = config.sellers.find(
        (entry) => entry.nodeId === config.pinnedNodeId,
      );
      if (!seller || pinnedFallback(config)) return nothing;
      return eligible(seller);
    }
    const results = await Promise.all(config.sellers.map(eligible));
    return results.length > 0 &&
      results.every((result) => result.blocker === SESSION_CODES.CLOSED)
      ? (results[0] ?? nothing)
      : nothing;
  };
}
function couldBeRetired(code: FreeSelectionFailure['decision']['code']) {
  return (
    code === BUYER_SELECTION_CODES.NO_OFFER ||
    code === SELLER_SELECTION_CODES.PINNED_REJECTED ||
    code === SELLER_SELECTION_CODES.PINNED_IN_COOLDOWN
  );
}
export function pinnedSelection<T>(
  confirm: PinnedConfirmation,
  pinnedNodeId: string | undefined,
  maxAtomic: string | undefined,
  select: (
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    policy: BuyerRouteSelection,
  ) => Promise<T>,
  refuse: (signal: AbortSignal) => (error: unknown) => never,
) {
  const pin =
    maxAtomic === undefined || BigInt(maxAtomic) > 0n
      ? pinnedNodeId
      : undefined;
  return async (
    excluded: ReadonlySet<string>,
    current: AbortSignal,
    policy: BuyerRouteSelection,
  ): Promise<T> => {
    try {
      return await select(excluded, current, policy);
    } catch (error) {
      if (
        error instanceof FreeSelectionFailure &&
        couldBeRetired(error.decision.code) &&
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
          new UnsentSellerChoiceError(SESSION_CODES.CLOSED, pin),
        );
      if (error instanceof UnsentSellerBusyError) throw error;
      return refuse(current)(error);
    }
  };
}

export function pinnedPorts<T>(
  ports: BuyerRoutePorts<T>,
  confirm: PinnedConfirmation,
  pinnedNodeId: string | undefined,
  maxAtomic: string | undefined,
  refuse: (signal: AbortSignal) => (error: unknown) => never,
): BuyerRoutePorts<T> {
  return {
    ...ports,
    select: pinnedSelection(
      confirm,
      pinnedNodeId,
      maxAtomic,
      ports.select,
      refuse,
    ),
  };
}
