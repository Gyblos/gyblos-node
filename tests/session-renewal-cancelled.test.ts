import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const CLOSE_SETTLED = 'gyblos:close:settled';
const HOUR_MS = 3_600_000;
const CANCEL_MS = 2000;

async function renewing(t: TestContext) {
  const f = await multisellerLoopback(
    null,
    undefined,
    undefined,
    undefined,
    async () => '1000000',
  );
  t.after(f.close);
  const withdrawn: string[] = [];
  const seller = f.a.terms.sellerNodeId;
  const open = () => {
    const buyer = createBuyerSessionPool({
      ...f.options,
      policy: {
        ...f.options.policy,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        renewalBudgetAtomic: '1000000',
      },
      withdrawExpired: async (entry) => {
        withdrawn.push(entry.terms.sellerNodeId);
        return undefined;
      },
    });
    t.after(buyer.close);
    return buyer;
  };
  const row = async () => {
    const [found] = await inspectBatchPool(f.paths);
    assert.ok(found?.stored);
    return { ...found, stored: found.stored };
  };
  const { state } = batchPoolChannelPaths(f.paths, seller);
  const expire = () => f.a.time(f.a.terms.expiresAt + HOUR_MS);
  return {
    f,
    offer: f.offers[0]!,
    seller,
    withdrawn,
    open,
    row,
    state,
    expire,
  };
}

void test('a question cancelled while its spent channel closes frees the seller and leaves the deposit to be returned', async (t) => {
  const { f, offer, seller, withdrawn, open, row, expire } = await renewing(t);
  const buyer = open();
  await buyer.execute(await offer.quote(1), offer.input, t.signal);
  f.a.time(f.a.now() + 1);
  f.a.confirmed(false);
  const person = new AbortController();
  const timer = setTimeout(() => person.abort(), CANCEL_MS);
  t.after(() => clearTimeout(timer));
  await assert.rejects(
    buyer.execute(
      await offer.quote(2, { maxAtomic: '9980' }),
      offer.input,
      person.signal,
    ),
    { code: PAID_EXECUTION_CODES.CANCELLED },
  );
  assert.equal((await row()).stored.snapshot.state, SESSION_STATES.CLOSING);
  assert.equal(offer.generations(), 1);
  assert.equal(await buyer.unresolved(seller), false);
  expire();
  await buyer.returnExpired(t.signal);
  assert.deepEqual(withdrawn, [seller]);
});

void test('a question the seller already has stays in doubt while its channel closes', async (t) => {
  const { f, offer, seller, open, row, state } = await renewing(t);
  const first = open();
  t.mock.method(f.a.seller(), 'reserve', async () => {
    throw new Error('synthetic lost question');
  });
  await assert.rejects(
    first.execute(await offer.quote(1), offer.input, t.signal),
  );
  await first.close();
  const { channelId } = (await row()).stored.snapshot;
  const record: unknown = JSON.parse(await readFile(state, 'utf8'));
  assert.ok(typeof record === 'object' && record !== null);
  await writeFile(
    state,
    JSON.stringify({
      ...record,
      state: SESSION_STATES.CLOSING,
      pending: { [CLOSE_SETTLED]: channelId },
    }),
    { mode: 0o600 },
  );
  const buyer = open();
  assert.equal(await buyer.unresolved(seller), true);
  const left = await row();
  assert.equal(left.uncertain, true);
  assert.ok(left.requestId);
});
