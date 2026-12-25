import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  paysFromOpenChannel,
  usableChannels,
} from '@gyblos/buyer/session-retirement';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { rechargingPool } from './support/recharging-pool';

const PRICES = { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' };

void test('an open channel that takes no more questions is not offered as one that can pay', async (t) => {
  const f = await rechargingPool(t);
  await f.ask(10);
  const { GYBLOS_HOME } = process.env;
  const { maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  t.after(() => {
    if (GYBLOS_HOME === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = GYBLOS_HOME;
    Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests });
  });
  process.env.GYBLOS_HOME = join(f.rig.root, 'multi');
  assert.deepEqual(await usableChannels({}), [f.rig.terms.sellerNodeId]);
  Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests: 1 });
  assert.deepEqual(await usableChannels({}), []);
});

void test('a dearer seller chosen for its open channel is paid only from that channel', () => {
  const dearer = { nodeId: 'dearer', raisedFrom: PRICES };
  assert.equal(paysFromOpenChannel(dearer, false), true);
  assert.equal(
    paysFromOpenChannel(dearer, false, { replacementConfirmed: true }),
    true,
  );
  assert.equal(paysFromOpenChannel({ nodeId: 'first' }, false), false);
});
