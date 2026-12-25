import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import {
  ENGINE_ERROR_CODES,
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct } from './support/batch-block-product';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { freeSellerFixture, freeSellerSignal } from './support/free-seller';
import { welcomeFixture } from './support/welcome-spending';

const SEED = [REQUEST_OPTIONS.SEED];
const options = { seed: 7 };
const refused = async (): Promise<never> => {
  throw new EngineError(ENGINE_ERROR_CODES.REJECTED);
};
const failureOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

async function paidSeller(blocks: boolean) {
  const f = await blockProduct({ blocks });
  f.offers.live.offer = { ...f.offers.live.offer, options: SEED };
  let index = 0;
  const ask = async (asked: boolean) =>
    f.buyer.execute(
      await f.offers.quote(++index, asked ? { options: SEED } : {}),
      { ...f.offers.input, ...(asked ? { options } : {}) },
    );
  return { f, ask };
}

for (const blocks of [true, false])
  void test(`a paid request whose option the engine refuses is released on both sides, unbilled (blocks: ${blocks})`, async (t) => {
    const { f, ask } = await paidSeller(blocks);
    t.after(f.close);
    f.offers.generate(refused);
    const failure = await failureOf(ask(true));
    assert.ok(failure instanceof DeclinedChannelRequest);
    assert.equal(failure.code, PAID_EXECUTION_CODES.UNSUPPORTED);
    await f.buyer.settled();
    await f.wire.settled();
    for (const side of [f.f.buyer, f.f.seller()]) {
      assert.equal(side.snapshot().reservedAtomic, '0');
      assert.equal(side.snapshot().cumulativeAtomic, '0');
    }
    let received: unknown;
    f.offers.generate(async (input) => {
      received = input.options;
      return refused();
    });
    await failureOf(ask(true));
    assert.deepEqual(received, options);
  });

void test('another engine failure, or a refusal without options, stays a paid engine failure', async (t) => {
  const { f, ask } = await paidSeller(false);
  t.after(f.close);
  f.offers.generate(refused);
  const plain = await failureOf(ask(false));
  assert.ok(plain instanceof DeclinedChannelRequest);
  assert.equal(plain.code, PAID_EXECUTION_CODES.ENGINE);
  f.offers.generate(async () => {
    throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
  });
  const down = await failureOf(ask(true));
  assert.ok(down instanceof DeclinedChannelRequest);
  assert.equal(down.code, PAID_EXECUTION_CODES.ENGINE);
});

void test('a paid offer that stopped serving an option refuses it before a deposit and before its engine', async (t) => {
  const { f, ask } = await paidSeller(false);
  t.after(f.close);
  const served = f.offers.live.offer;
  f.offers.live.offer = { ...served, options: [] };
  const unopened = await failureOf(ask(true));
  assert.ok(unopened instanceof BatchChannelError);
  assert.equal(unopened.code, PAID_EXECUTION_CODES.UNSUPPORTED);
  assert.deepEqual(f.f.calls, []);
  await ask(false);
  assert.equal(f.offers.generations(), 1);
  const { cumulativeAtomic } = f.f.buyer.snapshot();
  const opened = await failureOf(ask(true));
  assert.ok(opened instanceof BatchChannelError);
  assert.equal(opened.code, PAID_EXECUTION_CODES.UNSUPPORTED);
  assert.equal(f.offers.generations(), 1);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, cumulativeAtomic);
});

void test('a paid question that the offer stopped serving is released, and the next one is answered', async (t) => {
  const { f, ask } = await paidSeller(false);
  t.after(f.close);
  await ask(false);
  const { cumulativeAtomic } = f.f.buyer.snapshot();
  const served = f.offers.live.offer;
  const { exchange } = f.service;
  f.service.exchange = (request, ...rest) => {
    if (request.method === BATCH_METHODS.EXECUTE)
      f.offers.live.offer = { ...served, reasoning: [] };
    return exchange(request, ...rest);
  };
  const failure = await failureOf(ask(false));
  assert.ok(failure instanceof DeclinedChannelRequest);
  assert.equal(failure.code, PAID_EXECUTION_CODES.UNSUPPORTED);
  for (const side of [f.f.buyer, f.f.seller()]) {
    assert.equal(side.snapshot().reservedAtomic, '0');
    assert.equal(side.snapshot().cumulativeAtomic, cumulativeAtomic);
  }
  f.service.exchange = exchange;
  f.offers.live.offer = served;
  await ask(false);
  assert.equal(f.offers.generations(), 2);
});

void test('a free offer answers the same way, and its engine receives the options', async () => {
  const fixture = await freeSellerFixture();
  const { params } = fixture.source.request;
  const [model] = fixture.source.context.models;
  assert.ok(model);
  params.options = SEED;
  fixture.source.context.models = [{ ...model, options: SEED }];
  const peer = params.buyerNodeId;
  const ask = async (sequence: number, asked = true) => {
    const request = await fixture.request(sequence);
    return fixture.service.respond(
      asked ? { ...request, input: { ...request.input, options } } : request,
      peer,
      freeSellerSignal(),
    );
  };
  const unlisted = await ask(1);
  assert.equal(unlisted.error?.code, FREE_EXECUTION_CODES.UNSUPPORTED);
  assert.equal(fixture.calls(), 0);
  fixture.options.offer.options = SEED;
  assert.ok((await ask(2)).result);
  assert.deepEqual(fixture.lastInput()?.options, options);
  fixture.setRun(refused);
  const refusal = await ask(3);
  assert.equal(refusal.error?.code, FREE_EXECUTION_CODES.UNSUPPORTED);
  const plain = await ask(4, false);
  assert.equal(plain.error?.code, FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE);
});

void test('a refused option still counts against the free allowance, like any engine failure', async () => {
  const fixture = await freeSellerFixture();
  const { params } = fixture.source.request;
  params.options = SEED;
  fixture.source.context.models = fixture.source.context.models.map(
    (model) => ({ ...model, options: SEED }),
  );
  fixture.options.offer.options = SEED;
  fixture.setRun(refused);
  const codes = [];
  for (const sequence of [1, 2, 3, 4]) {
    const request = await fixture.request(sequence);
    const answer = await fixture.service.respond(
      { ...request, input: { ...request.input, options } },
      params.buyerNodeId,
      freeSellerSignal(),
    );
    codes.push(answer.error?.code);
  }
  assert.deepEqual(codes, [
    ...Array.from({ length: 3 }, () => FREE_EXECUTION_CODES.UNSUPPORTED),
    FREE_EXECUTION_CODES.BUYER_CAP,
  ]);
  assert.equal(fixture.calls(), 3);
});

void test('signup credit pays nothing for a refused option, and its engine receives the options', async () => {
  const f = await welcomeFixture(false, false, false, SEED);
  const body = { ...f.request, input: { ...f.request.input, options } };
  let received: unknown;
  f.live.engine.generate = async (input) => {
    received = input.options;
    return refused();
  };
  const response = await f
    .serve()
    .stream(body, f.peer, freeSellerSignal(), async () => {});
  assert.deepEqual(received, options);
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.UNSUPPORTED);
  assert.equal(remaining(f.credit), BUDGET);
});

void test('an option that the engine refuses does not put the seller offer in doubt', async () => {
  const model = { name: 'synthetic', contextTokens: 2048 };
  for (const [asked, ready] of [
    [{ options }, true],
    [{}, false],
  ] as const) {
    const observed = observeControlReadiness(
      {
        describe: async () => model,
        capabilities: () => ({
          reportsUsage: true,
          logprobs: false,
          cancellable: true,
          recountable: false,
          modelIdentity: 'name-only',
        }),
        generate: refused,
      },
      2_000,
      () => 1_000,
    );
    await assert.rejects(
      observed.engine.generate({ prompt: 'x', maxTokens: 1, ...asked }),
      { code: ENGINE_ERROR_CODES.REJECTED },
    );
    assert.equal(observed.readiness().validUntil > 1_000, ready);
  }
});
