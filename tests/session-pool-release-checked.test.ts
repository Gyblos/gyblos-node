import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

const DEPOSIT = 20_000;
const SPARE = 5_000;

async function askedFirstSeller(t: TestContext) {
  const sent = (name: string) =>
    [...f.a.calls, ...f.b.calls].filter((call) => call === name).length;
  const f = await multisellerLoopback(
    null,
    String(DEPOSIT),
    undefined,
    undefined,
    async () =>
      String(SPARE + DEPOSIT * (1 - sent('deposit') + sent('refund'))),
  );
  t.after(f.close);
  const checking = batchDeferred<void>();
  const release = batchDeferred<void>();
  const [first, second] = f.offers;
  assert.ok(first && second);
  const buyer = createBuyerSessionPool(f.options);
  await buyer.execute(await first.quote(1), first.input, t.signal);
  await buyer.close();
  return {
    f,
    second,
    checking,
    release,
    held: async () => {
      checking.resolve();
      await release.promise;
    },
  };
}

function secondBuyer(
  t: TestContext,
  { f, second }: Awaited<ReturnType<typeof askedFirstSeller>>,
  unusedMs = 0,
) {
  const policy = { ...f.options.policy };
  const wait = (ms: number) => {
    const now = f.options.now() + ms;
    for (const rig of f.rigs) rig.time(now);
    policy.lifetimeMs -= ms;
  };
  wait(unusedMs);
  const buyer = createBuyerSessionPool({ ...f.options, policy });
  t.after(buyer.close);
  let quotes = 2;
  const winner = async () => {
    const quote = await second.quote(quotes++);
    return { nodeId: quote.offer.nodeId, quote };
  };
  return {
    buyer,
    wait,
    async ask(asks = 2) {
      const answer = await requotedPaidAttempt(
        ({ quote }) => buyer.execute(quote, second.input, t.signal),
        await winner(),
        winner,
      );
      assert.equal(quotes, 2 + asks);
      return answer;
    },
  };
}

void test('a question that needs an idle deposit waits for the check already running on that channel, then closes it and is answered', async (t) => {
  const asked = await askedFirstSeller(t);
  const { f, checking, release, held } = asked;
  const { observe } = f.a.sellerOptions;
  f.a.sellerOptions.observe = async (id) => {
    await held();
    return observe(id);
  };
  const { buyer, ask } = secondBuyer(
    t,
    asked,
    BATCH_SESSION_DEFAULTS.expiredCheckMs,
  );
  const pass = buyer.returnExpired(t.signal);
  await checking.promise;
  setTimeout(() => release.resolve(), 300).unref();
  assert.equal((await ask()).value.text, 'ok!');
  await pass;
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.deepEqual(f.b.calls, ['deposit']);
  const rows = await inspectBatchPool(f.paths);
  assert.deepEqual(
    rows.map((row) => [row.terms.sellerNodeId, row.stored?.snapshot.state]),
    [
      [f.a.terms.sellerNodeId, SESSION_STATES.CLOSED],
      [f.b.terms.sellerNodeId, SESSION_STATES.OPEN],
    ],
  );
});

function quotesExpireOnceSettled(
  { f }: Awaited<ReturnType<typeof askedFirstSeller>>,
  wait: (ms: number) => void,
) {
  const { observe } = f.a.sellerOptions;
  let waited = false;
  f.a.sellerOptions.observe = async (id) => {
    const settled = await observe(id);
    if (settled && !waited) wait(CONTROL_LIMITS.quoteLifetimeMs);
    waited ||= settled !== undefined;
    return settled;
  };
}

void test('a channel that the buyer closed to free its deposit does not say that its owner closed it', async (t) => {
  const asked = await askedFirstSeller(t);
  await secondBuyer(t, asked).ask();
  const [freed] = await inspectBatchPool(asked.f.paths);
  assert.equal(freed?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(freed.stored.closedByOwner, undefined);
});

void test('a question whose quote expires while an idle deposit returns is quoted again and answered with one deposit', async (t) => {
  const asked = await askedFirstSeller(t);
  const { f } = asked;
  const { wait, ask } = secondBuyer(t, asked);
  quotesExpireOnceSettled(asked, wait);
  assert.equal((await ask()).value.text, 'ok!');
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('a question whose quote expires while a preparation frees an idle deposit is quoted again and answered with one deposit', async (t) => {
  const asked = await askedFirstSeller(t);
  const { f, second } = asked;
  const { buyer, wait, ask } = secondBuyer(t, asked);
  quotesExpireOnceSettled(asked, wait);
  const preparing = buyer.prepare(await second.quote(9), t.signal);
  const [answer] = await Promise.all([
    ask(),
    assert.rejects(preparing, UnopenedQuoteError),
  ]);
  assert.equal(answer.value.text, 'ok!');
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('a question whose quote expires while it waits for a running channel check is quoted again and answered', async (t) => {
  const asked = await askedFirstSeller(t);
  const { f, checking, release, held } = asked;
  const { observe } = f.a.sellerOptions;
  f.a.sellerOptions.observe = async (id) => {
    await held();
    return observe(id);
  };
  const { buyer, wait, ask } = secondBuyer(
    t,
    asked,
    BATCH_SESSION_DEFAULTS.expiredCheckMs,
  );
  const pass = buyer.returnExpired(t.signal);
  await checking.promise;
  setTimeout(() => {
    wait(CONTROL_LIMITS.quoteLifetimeMs);
    release.resolve();
  }, 300).unref();
  assert.equal((await ask(3)).value.text, 'ok!');
  await pass;
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('a question the wallet cannot pay is refused without a deposit when a running channel check does not end in time', async (t) => {
  const { f, second, checking, release, held } = await askedFirstSeller(t);
  const buyer = createBuyerSessionPool({
    ...f.options,
    operationMs: 400,
    withdrawExpired: async () => {
      await held();
      return undefined;
    },
  });
  t.after(buyer.close);
  const { expiresAt } = f.a.terms;
  for (const rig of f.rigs)
    rig.time(expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  const pass = buyer.returnExpired(t.signal);
  await checking.promise;
  const started = performance.now();
  await assert.rejects(
    buyer.execute(await second.quote(2), second.input, t.signal),
    InsufficientWalletBalanceError,
  );
  assert.ok(performance.now() - started < 10_000);
  assert.deepEqual(f.b.calls, []);
  release.resolve();
  await pass;
});
