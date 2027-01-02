import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import {
  BUYER_CONFIG_TOML_CODES,
  CHANNEL_WHEN_EXHAUSTED,
} from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  parseBuyerSessionPolicy,
  UnsentChannelCountError,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { answers } from './support/buyer-init';
import { multisellerLoopback } from './support/multiseller-session';

const POLICY: BuyerSessionPolicy = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '50000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  lifetimeMs: 3600000,
  withdrawDelaySeconds: 900,
  maxChannels: 1,
};

async function pool(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({ ...f.options, policy: POLICY });
  t.after(buyer.close);
  return { f, buyer, signal: new AbortController().signal };
}

function channelCount(error: unknown) {
  assert.ok(error instanceof UnsentChannelCountError);
  assert.equal(error.code, SESSION_CODES.LIMIT);
  return true;
}

void test('a new seller is refused before any deposit when the pool holds max_channels open channels', async (t) => {
  const { f, buyer, signal } = await pool(t);
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await assert.rejects(
    buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
    channelCount,
  );
  assert.deepEqual(f.b.calls, []);
  await buyer.execute(await f.offers[0]!.quote(3), f.offers[0]!.input, signal);
  assert.deepEqual(f.a.calls, ['deposit']);
  assert.equal((await inspectBatchPool(f.paths)).length, 1);
});

void test('two new sellers opening at once never exceed max_channels', async (t) => {
  const { f, buyer, signal } = await pool(t);
  const results = await Promise.allSettled([
    buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal),
    buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
  ]);
  const refused = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : [],
  );
  assert.equal(refused.length, 1);
  channelCount(refused[0]);
  assert.equal(
    [...f.a.calls, ...f.b.calls].filter((call) => call === 'deposit').length,
    1,
  );
});

void test('a closed channel no longer counts toward max_channels', async (t) => {
  const { f, buyer, signal } = await pool(t);
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await buyer.settle(signal);
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('a seller whose channel closed counts as new toward max_channels when it returns', async (t) => {
  const { f, buyer, signal } = await pool(t);
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await buyer.settle(signal);
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  const calls = [...f.a.calls];
  f.a.time(f.a.now() + 1);
  await assert.rejects(
    buyer.execute(await f.offers[0]!.quote(3), f.offers[0]!.input, signal),
    channelCount,
  );
  assert.deepEqual(f.a.calls, calls);
});

void test('max_channels is optional and accepts 1 to the session capacity', () => {
  const base = { depositAtomic: '10000', lifetimeMs: 3600000 };
  assert.equal(parseBuyerSessionPolicy(base).maxChannels, undefined);
  assert.equal(
    parseBuyerSessionPolicy({
      ...base,
      maxChannels: BATCH_SESSION_DEFAULTS.maxSessions,
    }).maxChannels,
    BATCH_SESSION_DEFAULTS.maxSessions,
  );
  for (const maxChannels of [0, BATCH_SESSION_DEFAULTS.maxSessions + 1, 1.5])
    assert.throws(() => parseBuyerSessionPolicy({ ...base, maxChannels }));
});

void test('config.toml round-trips max_channels and refuses a value outside 1 to 16', () => {
  const plan = buildBuyerInit(answers());
  const text = serializeBuyerConfigDocument({
    ...plan,
    session: { ...plan.session, maxChannels: 3 },
  });
  assert.match(text, /max_channels = 3/);
  assert.deepEqual(parseBuyerConfigToml(text), {
    ...plan,
    session: { ...plan.session, maxChannels: 3 },
  });
  for (const value of ['0', '17', '"5"'])
    assert.throws(
      () =>
        parseBuyerConfigToml(
          text.replace('max_channels = 3', `max_channels = ${value}`),
        ),
      { code: BUYER_CONFIG_TOML_CODES.INVALID },
    );
});

void test('a max_channels refusal is an unsent limit that names the setting', () => {
  const view = classifyPaidError(new UnsentChannelCountError('34'.repeat(32)));
  assert.equal(view?.code, SESSION_CODES.LIMIT);
  assert.equal(view?.neverSent, true);
  assert.equal(view?.status, HTTP_STATUS.serviceUnavailable);
  assert.match(String(view?.detail), /max_channels/);
});

async function failingOpening(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const state = { failing: true };
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: POLICY,
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        backend: async (id) => {
          const backend = await pool.backend(id);
          return {
            ...backend,
            create: async (terms) => {
              if (state.failing) throw new Error('synthetic create failure');
              return backend.create(terms);
            },
          };
        },
      };
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await assert.rejects(
    buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal),
  );
  state.failing = false;
  return { f, buyer, signal };
}

void test('an opening that failed before any deposit does not count toward max_channels', async (t) => {
  const { f, buyer, signal } = await failingOpening(t);
  assert.equal((await inspectBatchPool(f.paths)).length, 1);
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('a seller whose unfunded reservation was left out returns refused once max_channels is reached', async (t) => {
  const { f, buyer, signal } = await failingOpening(t);
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  const calls = [...f.a.calls];
  await assert.rejects(
    buyer.execute(await f.offers[0]!.quote(3), f.offers[0]!.input, signal),
    channelCount,
  );
  assert.deepEqual(f.a.calls, calls);
  assert.deepEqual(f.b.calls, ['deposit']);
});
