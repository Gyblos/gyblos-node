import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  BATCH_SESSION_DEFAULTS,
  NO_SPENDING_CAP_ATOMIC,
} from '@gyblos/config/batch-session';
import { ClosedChannelQuoteError } from '@gyblos/node/batch-buyer';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const REQUESTS = 2;

async function spentRequests(t: TestContext, asked = REQUESTS) {
  const { maxRequests } = BATCH_SESSION_DEFAULTS;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: REQUESTS });
  t.after(() => Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests }));
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const policy = {
    ...f.options.policy,
    renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  };
  const buyer = createBuyerSessionPool({ ...f.options, policy });
  t.after(buyer.close);
  const offer = f.offers[0]!;
  const ask = async (index: number) =>
    buyer.execute(await offer.quote(index), offer.input, t.signal);
  for (let index = 1; index <= asked; index++) await ask(index);
  const row = async () => (await inspectBatchPool(f.paths))[0];
  const eligible = async (
    whenExhausted: (typeof CHANNEL_WHEN_EXHAUSTED)[keyof typeof CHANNEL_WHEN_EXHAUSTED],
    replacementAuthorized = false,
    refusedOn?: string,
  ) => {
    const { terms } = f.a;
    const { blocker } = await paidChannelEligibility(
      { GYBLOS_HOME: join(f.a.root, 'multi') },
      {
        payer: terms.buyer,
        network: terms.network,
        mint: terms.mint,
        nodeId: terms.sellerNodeId,
        owner: terms.owner,
        maxAtomic: '100',
        replacementAuthorized,
        endedChannel: (channelId) => channelId === refusedOn,
        renewalPolicy: {
          depositAtomic: terms.depositAtomic,
          whenExhausted,
          ...(whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE && {
            renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
          }),
        },
      },
      f.a.now,
      async () => SESSION_STATES.OPEN,
      t.signal,
    );
    return blocker;
  };
  return { f, buyer, ask, row, eligible };
}

void test('a question on a channel that holds all the requests it can closes it and is quoted again', async (t) => {
  const { f, ask, row, eligible } = await spentRequests(t);
  const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
  assert.equal(await eligible(CONTINUE, true), null);
  await assert.rejects(ask(REQUESTS + 1), ClosedChannelQuoteError);
  const closed = await row();
  assert.equal(closed?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(closed.requestId, null);
  assert.equal(closed.uncertain, false);
  assert.equal(
    closed.refundedAtomic,
    String(
      BigInt(closed.terms.depositAtomic) -
        BigInt(closed.stored.snapshot.cumulativeAtomic),
    ),
  );
  assert.equal(f.offers[0]!.generations(), REQUESTS);
});

for (const closedFirst of [false, true])
  void test(`an API key keeps asking a seller whose channel holds all its requests, as when the deposit is spent (closed by the seller first: ${closedFirst})`, async (t) => {
    const { f, buyer, row, eligible } = await spentRequests(t);
    if (closedFirst) {
      await f.a.seller().close();
      await buyer.reconcileNow(f.a.terms.sellerNodeId, t.signal);
      assert.equal(
        (await row())?.stored?.snapshot.state,
        SESSION_STATES.CLOSED,
      );
    }
    const { ASK, CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
    assert.equal(await eligible(CONTINUE), null);
    assert.equal(await eligible(ASK), SESSION_CODES.REPLACEMENT_REQUIRED);
  });

void test('a buyer that opens no channel is told that this one needs a replacement', async (t) => {
  const { eligible } = await spentRequests(t);
  assert.equal(
    await eligible(CHANNEL_WHEN_EXHAUSTED.STOP, true),
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});

void test('an API key may replace a channel that its seller closed early only for the question refused on it', async (t) => {
  const { f, buyer, row, eligible } = await spentRequests(t, REQUESTS - 1);
  await f.a.seller().close();
  await buyer.reconcileNow(f.a.terms.sellerNodeId, t.signal);
  const { channelId, state } = (await row())!.stored!.snapshot;
  assert.equal(state, SESSION_STATES.CLOSED);
  const { ASK, CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
  assert.equal(await eligible(CONTINUE), SESSION_CODES.CLOSED);
  assert.equal(await eligible(CONTINUE, false, channelId), null);
  assert.equal(
    await eligible(ASK, false, channelId),
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});
