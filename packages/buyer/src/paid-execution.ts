import { AsyncLocalStorage } from 'node:async_hooks';

import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import type { PoolQuestion } from '@gyblos/node/idle-deposit-release';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { executeApiKeySession, recordApiKeyPayment } from './api-key-execution';
import { recheckListing, type ListingGuard } from './confirmed-listing';
import type { ChatDelta, ChatResult } from './free-sse';
import { checkManagedQuote } from './managed-permission';
import {
  attemptRouteStarted,
  questionSent,
  type ChatRequestDispatch,
} from './model-routes';
import { approvedPayment, stoppableTurn } from './paid-stop';
import type { makeManager, SessionState } from './session-manager';
import * as retiring from './session-retirement';

export type PaidManager = Pick<
  ReturnType<typeof makeManager>,
  'preflight' | 'checkChannel' | 'execute' | 'unresolved'
>;

export async function executePaidSession(
  manager: PaidManager,
  state: SessionState,
  winner: Parameters<BuyerRoutePorts<ChatResult>['paid']>[0],
  input: FreeExecutionBuildInput,
  current: AbortSignal,
  onDelta?: ChatDelta,
  sending?: () => void,
  permission?: BuyerApiKeyOperation,
  openingIntent?: string,
  progress?: () => void,
  dispatch?: ChatRequestDispatch,
  replacementConfirmed = false,
  requoted = false,
  guard?: ListingGuard,
  question?: PoolQuestion,
): Promise<ChatResult> {
  const { quote } = winner;
  current.throwIfAborted();
  checkManagedQuote(permission, quote);
  await manager.preflight(quote, input, current);
  current.throwIfAborted();
  const confirmed = await manager.checkChannel(
    quote,
    current,
    openingIntent,
    !!permission,
    replacementConfirmed,
    requoted,
  );
  if (guard && !current.aborted) await recheckListing(guard, winner);
  current.throwIfAborted();
  if (retiring.stoppedSellers(state).includes(winner.nodeId))
    throw new retiring.RetiredSellerChannel(winner.nodeId);
  const id = quote.offer.requestId;
  if (state.selections.has(id)) return sessionFail(SESSION_CODES.BINDING);
  const scope = (state.openingIntent ??= new AsyncLocalStorage());
  const turn = stoppableTurn(current);
  state.selections.set(id, {
    ...winner,
    stopping: turn.stopping,
    stop: turn.stop,
    permission,
    progress,
    dispatch,
    question,
    ...(confirmed === true && !permission && { replacementConfirmed: true }),
  });
  attemptRouteStarted(dispatch, true);
  state.sending.set(id, () => {
    questionSent(dispatch, quote.offer.blockWindow);
    sending?.();
    turn.dispatched();
  });
  let result: Awaited<ReturnType<typeof manager.execute>>;
  try {
    result = await scope.run(openingIntent, () =>
      executeApiKeySession(permission, winner.nodeId, () =>
        manager.execute(
          winner.quote,
          input,
          turn.work,
          onDelta
            ? (text, reasoning) =>
                onDelta(text, winner.quote.offer.requestDigest, reasoning)
            : undefined,
        ),
      ),
    );
  } catch (error) {
    throw turn.refused(error, winner.nodeId, dispatch);
  } finally {
    turn.close(state, id);
  }
  if (!turn.stopping.halt.aborted)
    state.brokenJson?.note(winner.nodeId, input, result.value);
  const payment = approvedPayment(quote.offer.maxAtomic, result.approval);
  await recordApiKeyPayment(permission, payment, result.value);
  return { ...result.value, payment, reasoningLevel: quote.offer.reasoning };
}
