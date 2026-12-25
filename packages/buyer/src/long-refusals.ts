import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { FreeSelectionFailure } from './free-execution';
import { RefusedOptionsError } from './option-refusals';
import { selectionExhausted } from './quote-selection';
import { FreeSellerAwayError, refusalOf } from './usable-channel-choice';

type PassedOver =
  UnsentLongRequestError | UnopenedQuoteError | RefusedOptionsError;
const passedOver = (error: unknown): error is PassedOver =>
  error instanceof UnsentLongRequestError ||
  error instanceof UnopenedQuoteError ||
  error instanceof RefusedOptionsError;

const closedAgain = (refused: PassedOver, error: unknown) =>
  refused instanceof UnopenedQuoteError &&
  error instanceof UnsentSellerChoiceError &&
  error.code === SESSION_CODES.CLOSED &&
  (error.nodeId === undefined || error.nodeId === refused.nodeId);

const withoutPin = (error: unknown) =>
  error instanceof FreeSelectionFailure &&
  error.decision.code === SELLER_SELECTION_CODES.PINNED_REJECTED
    ? new FreeSelectionFailure(
        { ok: false, code: SELLER_SELECTION_CODES.NO_CANDIDATES },
        error.retryAt,
      )
    : error;

export interface MissedSeller {
  error: unknown;
  away: boolean;
}
interface Asked {
  pinnedNodeId?: string;
  chosen?: boolean;
  missedFree?: () => MissedSeller | undefined;
}
export function longRefusals({ pinnedNodeId, chosen, missedFree }: Asked) {
  const pinned = chosen === true || pinnedNodeId !== undefined;
  let refused: PassedOver | undefined;
  let skipped = false;
  let optionsRefused = false;
  let unpaid: { error: unknown; freeing: boolean } | undefined;
  return {
    async paid<T>(nodeId: string, run: () => Promise<T>) {
      try {
        return await run();
      } catch (error) {
        unpaid = undefined;
        if (!passedOver(error) || error.nodeId !== nodeId) {
          const { open, unread, freeing } = refusalOf(error, nodeId);
          if (open || unread) unpaid = { error, freeing };
          throw error;
        }
        if (error instanceof RefusedOptionsError) {
          if (optionsRefused) throw error;
          optionsRefused = true;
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
      return (raw: unknown): never => {
        const error = pinned ? raw : withoutPin(raw);
        if (
          unpaid?.freeing &&
          error instanceof FreeSelectionFailure &&
          map(unpaid.error) === unpaid.error
        )
          throw unpaid.error;
        const exhausted = selectionExhausted(error);
        const ended = refused && (exhausted || closedAgain(refused, error));
        const outcome = ended ? refused : error;
        const told = map(outcome);
        if (!unpaid || told !== outcome) throw told;
        const missed =
          error === unpaid.error
            ? missedFree?.()
            : {
                error,
                away: error instanceof FreeSelectionFailure,
              };
        if (!missed) throw told;
        const missedAs = map(missed.error);
        if (missedAs !== missed.error) throw missedAs;
        if (!missed.away) throw told;
        throw new FreeSellerAwayError(
          unpaid.error,
          missedAs instanceof FreeSelectionFailure
            ? missedAs.retryAt
            : undefined,
        );
      };
    },
  };
}
