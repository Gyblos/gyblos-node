import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { FreeSelectionFailure, selectionExhausted } from './free-execution';
import { FreeSellerAwayError, refusalOf } from './usable-channel-choice';

type PassedOver = UnsentLongRequestError | UnopenedQuoteError;
const passedOver = (error: unknown): error is PassedOver =>
  error instanceof UnsentLongRequestError ||
  error instanceof UnopenedQuoteError;

const closedAgain = (refused: PassedOver, error: unknown) =>
  refused instanceof UnopenedQuoteError &&
  error instanceof UnsentSellerChoiceError &&
  error.code === SESSION_CODES.CLOSED &&
  (error.nodeId === undefined || error.nodeId === refused.nodeId);

interface FreeAway {
  missedFree?: () => { away: boolean; until?: number | undefined } | undefined;
}
export function longRefusals(
  state: { freeBackAt?: number | undefined },
  { missedFree }: FreeAway,
) {
  let refused: PassedOver | undefined;
  let skipped = false;
  let unpaid: { error: unknown } | undefined;
  return {
    async paid<T>(nodeId: string, run: () => Promise<T>) {
      try {
        return await run();
      } catch (error) {
        if (!passedOver(error) || error.nodeId !== nodeId) {
          const { open, unread } = refusalOf(error, nodeId);
          unpaid = open || unread ? { error } : undefined;
          throw error;
        }
        refused = error;
        skipped = true;
        return undefined;
      }
    },
    takeRefusal() {
      const taken = skipped;
      skipped = false;
      return taken;
    },
    fail(map: (error: unknown) => unknown) {
      return (error: unknown): never => {
        const exhausted = selectionExhausted(error);
        const ended = refused && (exhausted || closedAgain(refused, error));
        const outcome = ended ? refused : error;
        const told = map(outcome);
        if (!unpaid || told !== outcome) throw told;
        if (exhausted || error instanceof FreeSelectionFailure)
          throw new FreeSellerAwayError(
            unpaid.error,
            error instanceof FreeSelectionFailure ? error.retryAt : undefined,
          );
        const missed = error === unpaid.error ? missedFree?.() : undefined;
        if (missed?.away) state.freeBackAt = missed.until;
        else if (!missed || (state.freeBackAt ?? 0) <= Date.now()) throw told;
        throw new FreeSellerAwayError(told, state.freeBackAt);
      };
    },
  };
}
