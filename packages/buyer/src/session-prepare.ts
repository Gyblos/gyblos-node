import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { selectWinner } from './free-selection';
import type { BuyerExecutionFactory } from './free-startup';
import { routedRequest } from './model-routes';
import type { makeManager, SessionState } from './session-manager';
import type { BuyerStartupOptions } from './session-requirements';
import {
  choiceLimits,
  prepareChosenSeller,
  verifyChosenOffer,
} from './session-seller-choice';

type Context = Parameters<BuyerExecutionFactory>[0];

export function preparationReason(error: unknown) {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : SESSION_CODES.UNAVAILABLE;
}

export async function prepareSellerChannel(
  context: Context,
  options: BuyerStartupOptions,
  manager: ReturnType<typeof makeManager>,
  state: SessionState,
  target: { nodeId: string; choice?: BuyerSellerChoice },
  signal: AbortSignal,
) {
  const { prepared, endpoint, relayOnly, role } = context;
  if (role.role !== P2P_ROLES.BUYER) return sessionFail(SESSION_CODES.BINDING);
  const { choice } = target;
  const chosen = choice ? prepareChosenSeller(prepared, choice) : undefined;
  const request = routedRequest(
    prepared.config.request,
    choice && {
      selection: {
        modelId: choice.modelId,
        variant: choice.variant,
        quantization: choice.quantization,
      },
      maxTokens: prepared.config.request.maxTokens,
    },
  );
  const winner = await selectWinner(
    chosen?.prepared ?? prepared,
    {
      endpoint,
      buyer: role.buyer,
      relayOnly,
      promoCode: prepared.config.promoCode,
    },
    new Set(),
    signal,
    {
      ...request,
      maxAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
      priceCeilings: choice
        ? choiceLimits(options, choice, request, request)
        : request.priceCeilings,
    },
    { pinnedNodeId: target.nodeId },
  );
  if (choice) verifyChosenOffer(choice, winner);
  return prepareWinner(
    manager,
    state,
    { ...winner, ...(chosen && { seller: chosen.seller }) },
    prepared.config.request.maxAtomic,
    signal,
  );
}

export async function prepareWinner(
  manager: Pick<ReturnType<typeof makeManager>, 'checkChannel' | 'prepare'>,
  state: SessionState,
  winner: Parameters<SessionState['selections']['set']>[1],
  maxAtomic: string,
  signal: AbortSignal,
) {
  const id = winner.quote.offer.requestId;
  state.selections.set(id, winner);
  try {
    return await manager.prepare(winner.quote, signal);
  } finally {
    state.selections.delete(id);
  }
}

export function startChannelPreparation(
  context: Context,
  options: BuyerStartupOptions,
  manager: ReturnType<typeof makeManager>,
  state: SessionState,
) {
  const lifetime = new AbortController();
  const pinned = context.prepared.config.pinnedNodeId;
  if (options.prepareChannel === true && pinned !== undefined)
    void prepareSellerChannel(
      context,
      options,
      manager,
      state,
      { nodeId: pinned },
      lifetime.signal,
    ).catch((error: unknown) =>
      options.onPreparationFailure?.(preparationReason(error)),
    );
  return {
    prepareChannel: (choice: BuyerSellerChoice, signal: AbortSignal) =>
      prepareSellerChannel(
        context,
        options,
        manager,
        state,
        { nodeId: choice.nodeId, choice },
        signal,
      ).then(() => undefined),
    stop: () => lifetime.abort(),
  };
}
