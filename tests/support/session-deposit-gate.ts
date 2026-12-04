import { bounded } from '@gyblos/node/buyer-operation';

import { batchDeferred } from './batch-deferred';

export function depositGate(at: number, holdMs = 60000) {
  const opening = batchDeferred<void>();
  const release = batchDeferred<void>();
  let deposited = 0;
  return {
    opening,
    release,
    count: () => deposited,
    beforeDeposit: async () => {
      deposited += 1;
      if (deposited === at) {
        opening.resolve();
        await bounded(release.promise, AbortSignal.timeout(holdMs));
      }
    },
  };
}
