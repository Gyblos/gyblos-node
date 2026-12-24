import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { selectionExhausted } from './free-execution';
import { refusalOf } from './usable-channel-choice';

type PassedOver = UnsentLongRequestError | UnopenedQuoteError;
const passedOver = (error: unknown): error is PassedOver =>
  error instanceof UnsentLongRequestError ||
  error instanceof UnopenedQuoteError;

const closedAgain = (refused: PassedOver, error: unknown) =>
  refused instanceof UnopenedQuoteError &&
  error instanceof UnsentSellerChoiceError &&
  error.code === SESSION_CODES.CLOSED &&
  (error.nodeId === undefined || error.nodeId === refused.nodeId);

export function longRefusals() {
  let refused: PassedOver | undefined;
  let skipped = false;
  let unpaid: { error: unknown } | undefined;
  return {
    async paid<T>(nodeId: string, run: () => Promise<T>) {
      try {
        return await run();
      } catch (error) {
        const { open, unread } = refusalOf(error, nodeId);
        unpaid = open || unread ? { error } : undefined;
        if (!passedOver(error) || error.nodeId !== nodeId) throw error;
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
        if (unpaid && exhausted) throw map(unpaid.error);
        const ended = refused && (exhausted || closedAgain(refused, error));
        throw map(ended ? refused : error);
      };
    },
  };
}
