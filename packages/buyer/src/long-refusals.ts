import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { UnsentLongRequestError } from '@gyblos/node/buyer-session';

import { FreeSelectionFailure, selectionExhausted } from './free-execution';

const withoutPin = (error: unknown) =>
  error instanceof FreeSelectionFailure &&
  error.decision.code === SELLER_SELECTION_CODES.PINNED_REJECTED
    ? new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.NO_CANDIDATES,
      })
    : error;

interface Asked {
  pinnedNodeId?: string;
  chosen?: boolean;
}

export function longRefusals({ pinnedNodeId, chosen }: Asked) {
  const pinned = chosen === true || pinnedNodeId !== undefined;
  let refused: UnsentLongRequestError | undefined;
  let skipped = false;
  return {
    async paid<T>(nodeId: string, run: () => Promise<T>) {
      try {
        return await run();
      } catch (error) {
        if (
          !(error instanceof UnsentLongRequestError) ||
          error.nodeId !== nodeId
        )
          throw error;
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
        if (refused && selectionExhausted(error)) throw map(refused);
        throw map(pinned ? error : withoutPin(error));
      };
    },
  };
}
