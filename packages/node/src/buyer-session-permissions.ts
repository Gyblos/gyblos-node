import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
import {
  channelTurnAuthority,
  type StartChannelWork,
} from './buyer-channel-prepare';
import type { State } from './buyer-session';

export type BuyerSessionPermissionKey =
  | 'financialPermission'
  | 'switchingAllowed'
  | 'replacementAllowed'
  | 'onDeclined'
  | 'beforeInference';

export function windowExecution<Remote extends BatchDestination, T>(
  state: State<Remote>,
  run: (
    state: State<Remote>,
    quote: SignedOfferV2,
    data: FreeExecutionBuildInput,
    signal: AbortSignal,
    start: StartChannelWork,
    onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
  ) => Promise<T>,
) {
  const { options } = state;
  const exclusive = options.recharger && !options.recharger.supportsWindow;
  return {
    negotiatedWidth: () => (exclusive ? 1 : (state.width ?? 1)),
    sharing: () => !exclusive && Boolean(state.executing?.size),
    async acceptedPrefix(id: string) {
      const opened = await state.current;
      return (
        !!opened &&
        isBlockBuyer(opened.financial) &&
        !!opened.financial.blockWindow &&
        !!opened.financial.acceptedBill?.(id)
      );
    },
    async execute(
      quote: SignedOfferV2,
      data: FreeExecutionBuildInput,
      signal: AbortSignal,
      onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
    ) {
      const joined = options.joinedWindow?.(quote.offer.requestId);
      if (state.active || joined) {
        const opened = await state.current;
        if (
          !opened ||
          !isBlockBuyer(opened.financial) ||
          !opened.financial.blockWindow ||
          !opened.financial.usesBlocks() ||
          !state.executing ||
          (!joined && !state.executing.size) ||
          state.executing.has(quote.offer.requestId) ||
          state.executing.size >= opened.financial.blockWindow ||
          opened.terms.sellerNodeId !== quote.offer.nodeId ||
          opened.terms.owner !== quote.offer.owner ||
          exclusive
        )
          return sessionFail(SESSION_CODES.BUSY);
        state.executing.add(quote.offer.requestId);
      }
      const currentSignal = AbortSignal.any([signal, state.lifetime.signal]);
      const authority = channelTurnAuthority(
        options.authorizeRequest,
        quote,
        currentSignal,
      );
      state.active = true;
      try {
        return await run(
          state,
          quote,
          data,
          currentSignal,
          authority.start,
          onDelta,
        );
      } finally {
        await authority.settled();
        state.executing?.delete(quote.offer.requestId);
        state.active = Boolean(state.executing?.size);
      }
    },
  };
}
