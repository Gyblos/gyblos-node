import { join } from 'node:path';

import { DEVNET } from '@gyblos/config';
import { homeLayout, ROLE_FILES } from '@gyblos/config/home';
import { IDENTITY_LOOKUP_KINDS } from '@gyblos/core/identity-policy';
import { openBuyerIdentityState } from '@gyblos/node/identity-state';
import { openSellerSequence } from '@gyblos/node/public-sequence';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

const ADDRESS = '11111111111111111111111111111111';
const NODE_ID = '01'.repeat(32);
const scope = { network: DEVNET, program: ADDRESS, collection: ADDRESS };
const environment = (home: string) => ({ GYBLOS_HOME: home });

export const lockFiles = {
  plain: (home: string) => join(home, 'ledger.lock'),
  identity: (home: string) =>
    join(
      homeLayout(environment(home)).roles.buyer,
      ROLE_FILES.identityStateLock,
    ),
  sequence: (home: string) =>
    join(
      homeLayout(environment(home)).roles.seller,
      ROLE_FILES.publicSequenceLock,
    ),
};
export type LockHolder = keyof typeof lockFiles;

export const LOCK_HOLDERS: Record<
  LockHolder,
  (home: string) => Promise<() => Promise<unknown>>
> = {
  plain: async (home) => () => acquireProcessLock(lockFiles.plain(home)),
  identity: async (home) => {
    const store = await openBuyerIdentityState(environment(home), scope);
    return () =>
      store.evaluate({
        nodeId: NODE_ID,
        owner: ADDRESS,
        lookup: {
          kind: IDENTITY_LOOKUP_KINDS.BOUND,
          scope,
          nodeId: NODE_ID,
          binding: {
            nodeId: NODE_ID,
            owner: ADDRESS,
            asset: ADDRESS,
            sequence: 1n,
          },
        },
      });
  },
  sequence: async (home) => {
    const sequence = await openSellerSequence({
      environment: environment(home),
      nodeId: NODE_ID,
    });
    return () => sequence.next();
  },
};
