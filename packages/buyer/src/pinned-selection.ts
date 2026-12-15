import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  UnsentSellerBusyError,
  type BuyerRoutePorts,
  type BuyerRouteSelection,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import type { UnsentOpeningFlights } from '@gyblos/payments-upto/batch-session';
import type { PaidChannelEligibility } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import {
  credentialBlockedFor,
  openingReconcilerFor,
  reconciledEligibility,
  type ReleaseHeld,
  type ReleaseOpening,
} from './channel-observer';
import { BUYER_SELECTION_CODES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import { pinnedFallback } from './pinned-policy';
import type { BuyerSelectionConfig } from './selection-config';
import type { BuyerStartupOptions } from './session-requirements';
import * as retiring from './session-retirement';

interface PinnedContext {
  prepared: { config: BuyerSelectionConfig };
  role: RoleConfig;
  diagnostics?: DiagnosticSink;
}

interface PinnedState extends retiring.RetirementState {
  releaseOpening?: ReleaseOpening;
  releaseHeldOpening?: ReleaseHeld;
  unsentOpenings?: UnsentOpeningFlights;
  keysBlocked?: () => Promise<boolean>;
  activeRequest?(id: string, sellerNodeId: string): boolean;
}
export type PinnedConfirmation = (
  signal: AbortSignal,
) => Promise<PaidChannelEligibility>;
function nothing(): PaidChannelEligibility {
  return { blocker: null, channelRemainingAtomic: null };
}
function sellerReader(
  context: PinnedContext,
  options: BuyerStartupOptions,
  state: PinnedState,
) {
  const { config } = context.prepared;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  const reconcile = openingReconcilerFor(state, {
    rpcUrl: context.role.rpcUrl,
    diagnostics: context.diagnostics,
    retired: () => retiring.retiredSellers(state),
  });
  return async (
    buyer: string,
    retired: ReadonlySet<string>,
    seller: { nodeId: string; owner: string },
    signal: AbortSignal,
  ): Promise<PaidChannelEligibility> =>
    reconciledEligibility(
      process.env,
      {
        payer: buyer,
        network: config.request.network,
        mint: config.request.asset,
        maxAtomic: config.request.maxAtomic,
        renewalPolicy: config.session,
        pinnedNodeId: config.pinnedNodeId,
        activeRequest: state.activeRequest,
        retiredSellerIds: retired,
        nodeId: seller.nodeId,
        owner: seller.owner,
        credentialBlocked: await credentialBlockedFor(state),
      },
      options.channelClock ?? Date.now,
      retiring.closedWhenRetired(state, observe, seller.nodeId),
      signal,
      reconcile,
    );
}
export function pinnedConfirmation(
  context: PinnedContext,
  options: BuyerStartupOptions,
  state: PinnedState,
): PinnedConfirmation {
  const { config } = context.prepared;
  const read = sellerReader(context, options, state);
  return async (signal): Promise<PaidChannelEligibility> => {
    const role = context.role;
    if (role.role !== P2P_ROLES.BUYER) return nothing();
    const pinned = config.pinnedNodeId;
    if (pinned === undefined) return nothing();
    const seller = config.sellers.find((entry) => entry.nodeId === pinned);
    if (!seller || pinnedFallback(config)) return nothing();
    return read(role.buyer, retiring.retiredSellers(state), seller, signal);
  };
}
export function retiredConfirmation(
  context: PinnedContext,
  options: BuyerStartupOptions,
  state: PinnedState,
): PinnedConfirmation {
  const { config } = context.prepared;
  const read = sellerReader(context, options, state);
  return async (signal): Promise<PaidChannelEligibility> => {
    const role = context.role;
    if (role.role !== P2P_ROLES.BUYER) return nothing();
    const retired = retiring.retiredSellers(state);
    if (retired.size === 0) return nothing();
    const results = await Promise.all(
      config.sellers.map((seller) => read(role.buyer, retired, seller, signal)),
    );
    return results.length > 0 &&
      results.every((result) => result.blocker === SESSION_CODES.CLOSED)
      ? (results[0] ?? nothing())
      : nothing();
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
  retired?: PinnedConfirmation,
) {
  const paid = maxAtomic === undefined || BigInt(maxAtomic) > 0n;
  const pin = paid ? pinnedNodeId : undefined;
  return async (
    excluded: ReadonlySet<string>,
    current: AbortSignal,
    policy: BuyerRouteSelection,
  ): Promise<T> => {
    try {
      return await select(excluded, current, policy);
    } catch (error) {
      if (
        paid &&
        error instanceof FreeSelectionFailure &&
        couldBeRetired(error.decision.code)
      ) {
        const confirmation = pin === undefined ? retired : confirm;
        if (confirmation) {
          const deadline = AbortSignal.any([
            current,
            AbortSignal.timeout(BUYER_PAYMENT_REVIEW.deadlineMs),
          ]);
          const confirmed = await confirmation(deadline);
          if (confirmed.blocker === SESSION_CODES.CLOSED)
            return refuse(current)(
              new UnsentSellerChoiceError(SESSION_CODES.CLOSED, pin),
            );
        }
      }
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
  retired?: PinnedConfirmation,
): BuyerRoutePorts<T> {
  return {
    ...ports,
    select: pinnedSelection(
      confirm,
      pinnedNodeId,
      maxAtomic,
      ports.select,
      refuse,
      retired,
    ),
  };
}
