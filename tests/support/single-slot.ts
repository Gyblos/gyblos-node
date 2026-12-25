import { rename, rm } from 'node:fs/promises';
import type { TestContext } from 'node:test';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { blockTestMeter } from './batch-block-product';
import type { closedChannelRig } from './closed-channel';

type Rig = Awaited<ReturnType<typeof closedChannelRig>>;

export async function singleSlot(
  { f, buyer }: Pick<Rig, 'f' | 'buyer'>,
  blocks = false,
) {
  await buyer.close();
  const { state } = batchPoolChannelPaths(f.paths, f.a.terms.sellerNodeId);
  await rename(state, f.paths.legacy.state);
  await rm(f.paths.state);
  return (
    t: TestContext,
    whenExhausted: ChannelWhenExhausted = CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    replacementAllowed?: () => Promise<boolean>,
  ) => {
    const updated = createBuyerSessionPool({
      ...f.options,
      policy: {
        ...f.options.policy,
        whenExhausted,
        ...(whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE && {
          renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
        }),
      },
      replacementAllowed,
      ...(blocks && { meter: blockTestMeter }),
    });
    t.after(updated.close);
    return updated;
  };
}
