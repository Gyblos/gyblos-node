import { UnsentLongRequestError } from '@gyblos/node/buyer-session';

import { selectionExhausted } from './free-execution';

export function longRefusals() {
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
        throw map(refused && selectionExhausted(error) ? refused : error);
      };
    },
  };
}
