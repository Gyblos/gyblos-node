import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import {
  declaredSeller,
  deliversOnly,
  inputFor,
  LONG,
  PADDED,
  PROSE,
} from './support/batch-declared-seller';
import { multisellerLoopback } from './support/multiseller-session';

void test('the overbilled report reaches the buyer session pool and its managers through its options', async (t) => {
  const overbilled: string[] = [];
  const f = await multisellerLoopback('20000');
  t.after(f.close);
  declaredSeller(300, PADDED)(f.offers[0]!);
  deliversOnly(f.services[0]!, PROSE);
  const host = createBuyerSessionPool({
    ...f.options,
    onOverbilled: (nodeId) => overbilled.push(nodeId),
  });
  t.after(() => host.close());
  await host.execute(
    await f.offers[0]!.quote(1, LONG),
    inputFor(400)(f.offers[0]!),
    AbortSignal.timeout(10_000),
  );
  assert.deepEqual(overbilled, ['34'.repeat(32)]);
});
