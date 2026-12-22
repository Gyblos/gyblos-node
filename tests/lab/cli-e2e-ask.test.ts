import assert from 'node:assert/strict';
import { test } from 'node:test';

import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { cliE2ePhase } from '../support/cli-e2e-ask';
import { multisellerLoopback } from '../support/multiseller-session';

void test('a stalled question is named by the phase its seller is waiting in', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const requestId = 'ab'.repeat(16);
  const { sellerNodeId } = f.a.terms;
  const pool = await f.options.pool();
  const phase = async (nodeId?: string) =>
    cliE2ePhase(await inspectBatchPool(f.paths), nodeId);
  assert.equal(await phase(sellerNodeId), 'quote');

  await pool.allocate(f.a.terms);
  assert.equal(await phase(sellerNodeId), 'quote');
  await pool.begin(sellerNodeId, requestId);
  assert.equal(await phase(sellerNodeId), 'opening');

  const buyer = await (await pool.backend(sellerNodeId)).create(f.a.terms);
  t.after(() => buyer.dispose());
  await buyer.open();
  await buyer.openingRecovery?.claim();
  await buyer.begin({
    requestId,
    requestDigest: 'cd'.repeat(32),
    maxAtomic: '10',
  });
  assert.equal(await phase(sellerNodeId), 'chat');
  assert.equal(await phase(), 'chat');
  assert.equal(await phase(f.b.terms.sellerNodeId), 'quote');
});
