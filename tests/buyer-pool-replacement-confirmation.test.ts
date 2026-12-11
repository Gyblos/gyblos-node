import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';

import {
  poolChannelSeller,
  replacementConfirmedFor,
} from '@gyblos/buyer/channel-eligibility';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { multisellerLoopback } from './support/multiseller-session';

void test('an Ask confirmation counts for the seller whose pool channel it replaces and no other seller', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
    },
  });
  t.after(buyer.close);
  await buyer.execute(
    await f.offers[0]!.quote(1),
    f.offers[0]!.input,
    new AbortController().signal,
  );
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const intent = randomUUID();
  const armed = async (id: string) => id === intent;
  const confirm = (nodeId: string) =>
    replacementConfirmedFor(
      true,
      false,
      intent,
      nodeId,
      () => poolChannelSeller(environment, nodeId),
      armed,
    );
  assert.equal(await confirm(f.a.terms.sellerNodeId), true);
  assert.equal(await confirm(f.b.terms.sellerNodeId), false);
});

void test('a seller id that names no readable pool channel leaves an Ask confirmation unconfirmed without throwing', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const intent = randomUUID();
  for (const nodeId of ['not-hex', '../escape'])
    assert.equal(
      await replacementConfirmedFor(
        true,
        false,
        intent,
        nodeId,
        () => poolChannelSeller(environment, nodeId),
        async (id) => id === intent,
      ),
      false,
    );
});
