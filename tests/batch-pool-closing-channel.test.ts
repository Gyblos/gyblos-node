import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { UnsentChannelRequestError } from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';
import { poolReal } from './support/pool-invariant-model';
import { sellerOf } from './support/pool-observation';
import {
  closeStep,
  executeStep,
  observationStep,
  repeatStep,
} from './support/pool-steps';

async function markClosing(
  paths: Parameters<typeof batchPoolChannelPaths>[0],
  seller: string,
) {
  const { state } = batchPoolChannelPaths(paths, seller);
  const record: unknown = JSON.parse(await readFile(state, 'utf8'));
  assert.ok(typeof record === 'object' && record !== null);
  await writeFile(
    state,
    JSON.stringify({ ...record, state: SESSION_STATES.CLOSING }),
    { mode: 0o600 },
  );
}

void test('a channel that is closing takes no new question and closes once the chain confirms it', async (t) => {
  const { real, close } = await poolReal();
  t.after(close);
  await observationStep(real, 0, false);
  assert.equal(await executeStep(real, new Set(), 0, 10), 'admitted');
  assert.equal(await closeStep(real, 0), 'waiting');
  assert.equal(await repeatStep(real, 0), `refused:${SESSION_CODES.CLOSED}`);
  const [row] = await real.pool.list();
  assert.equal(row?.requestId, null);
  assert.equal(row?.uncertain, false);
  await observationStep(real, 0, true);
  assert.equal(await closeStep(real, 0), 'closed');
  assert.equal(await real.pool.resolve(sellerOf(real, 0)), true);
});

void test('a question that finds its retired channel still closing is refused as never sent', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const [offer] = f.offers;
  assert.ok(offer);
  const first = createBuyerSessionPool(f.options);
  await first.execute(await offer.quote(1), offer.input, t.signal);
  await first.close();
  await markClosing(f.paths, f.a.terms.sellerNodeId);
  const [before] = await f.options.inspect();
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: { ...f.options.policy, renewalBudgetAtomic: '20000' },
    retired: () => true,
  });
  t.after(buyer.close);
  await assert.rejects(
    buyer.execute(await offer.quote(2), offer.input, t.signal),
    (error: unknown) =>
      error instanceof UnsentChannelRequestError &&
      error.code === SESSION_CODES.CLOSED,
  );
  assert.deepEqual(await f.options.inspect(), [before]);
});

void test('a closing channel with a question in doubt still answers that it is in doubt', async (t) => {
  const { real, close } = await poolReal();
  t.after(close);
  assert.equal(await executeStep(real, new Set(), 0, 10), 'admitted');
  const seller = sellerOf(real, 0);
  await real.pool.begin(seller, 'cd'.repeat(16));
  await markClosing(real.fixture.paths, seller);
  assert.equal(
    await repeatStep(real, 0),
    `refused:${SESSION_CODES.UNVERIFIED}`,
  );
});
