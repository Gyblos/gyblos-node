import { UnsentLongRequestError } from '@gyblos/node/buyer-session';

import { selectionExhausted } from './free-execution';

export function longRefusals() {
  let refused: UnsentLongRequestError | undefined;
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
        return undefined;
      }
    },
    outcome(error: unknown) {
      return refused && selectionExhausted(error) ? refused : error;
    },
  };
}
