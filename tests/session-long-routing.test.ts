import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  executeApiKeySession,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import {
  blockProduct,
  configureBlockEngine,
} from './support/batch-block-product';
import {
  DECLARED,
  DECLARED_MODEL,
  DECLARED_SELECTION,
  declaredSeller,
} from './support/batch-declared-seller';
import {
  multisellerLoopback,
  multisellerSession,
} from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';

const LONG = 'x'.repeat(70 * 1024);

void test('a busy seller refusing a long PREPARE on a reused pooled channel stays a busy refusal', async (t) => {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  const offer = fixture.offers[0]!;
  await buyer.execute(
    await offer.quote(1),
    offer.input,
    AbortSignal.timeout(3000),
  );
  offer.busy(true);
  await assert.rejects(
    buyer.execute(
      await offer.quote(2),
      {
        ...offer.input,
        messages: [{ role: FREE_CHAT_ROLES.USER, content: LONG }],
      },
      AbortSignal.timeout(3000),
    ),
    { name: 'UnsentSellerBusyError' },
  );
  assert.equal(await poolUnresolved(buyer), false);
  assert.equal(offer.generations(), 1);
});

async function routed(onBusy?: string) {
  const source = await multisellerSession();
  const quotes = await Promise.all(
    source.offers.map((offer, index) => offer.quote(index + 1)),
  );
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(onBusy ? { onBusy } : undefined),
    pinnedNodeId: undefined,
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: async () => false,
    reference: async () => quotes[0]!.offer.prices,
  });
  const ports: BuyerRoutePorts<string> = {
    select: async (excluded) => {
      const quote = quotes.find((quote) => !excluded.has(quote.offer.nodeId));
      assert.ok(quote);
      return { nodeId: quote.offer.nodeId, quote };
    },
    free: async () => assert.fail('priced quotes only'),
    paid: async (winner) => winner.nodeId,
  };
  return {
    quotes,
    router,
    ports,
    close: async () => {
      await router.close();
      await source.close();
    },
  };
}

void test('with the wait policy a seller that refuses long requests is skipped for the next seller', async (t) => {
  const f = await routed(BUYER_BUSY_POLICIES.WAIT);
  t.after(f.close);
  const refusing = f.quotes[0]!.offer.nodeId;
  let refused = false;
  const result = await f.router.execute(
    {
      ...f.ports,
      takeRefusal: () => {
        const taken = refused;
        refused = false;
        return taken;
      },
      paid: async (winner) => {
        if (winner.nodeId !== refusing) return winner.nodeId;
        refused = true;
        return undefined;
      },
    },
    new AbortController().signal,
  );
  assert.equal(result.result, f.quotes[1]!.offer.nodeId);
});

void test('a pooled paid route starts a fresh idle window when its prompt is dispatched', async (t) => {
  const f = await routed();
  t.after(f.close);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = await f.router.execute(
    {
      ...f.ports,
      paid: async (_winner, signal, sending) => {
        t.mock.timers.tick(150_000);
        signal.throwIfAborted();
        sending?.();
        t.mock.timers.tick(150_000);
        signal.throwIfAborted();
        return 'long answer';
      },
    },
    new AbortController().signal,
  );
  assert.equal(result.result, 'long answer');
});

void test('a checkpointing channel probes a long declared request over the whole-response protocol', async (t) => {
  const f = await blockProduct({ perConnection: true });
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  f.offers.live.meter = DECLARED_METER;
  f.offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
  f.offers.live.selection = DECLARED_SELECTION;
  f.offers.live.model = DECLARED_MODEL;
  f.offers.live.offer = {
    ...f.offers.live.offer,
    modelId: DECLARED_SELECTION.modelId,
  };
  const quote = await f.offers.quote(2, {
    meteringMode: CONTROL_METERING_MODES.DECLARED,
    selection: DECLARED_SELECTION,
    model: DECLARED_MODEL,
  });
  await f.buyer.checkAgentLimits(quote, AbortSignal.timeout(3000));
});

void test('a long recounted request without tools is unsent on a channel opened whole', async (t) => {
  const f = await blockProduct({
    offer: declaredSeller(3),
    declared: true,
    depositAtomic: '4000',
  });
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1, DECLARED), {
    ...f.offers.input,
    maxTokens: 100,
  });
  configureBlockEngine(f.offers);
  const exchange = t.mock.method(f.service, 'exchange');
  const begin = t.mock.method(f.f.buyer, 'begin');
  const quote = await f.offers.quote(2, {
    meteringMode: CONTROL_METERING_MODES.RECOUNTED,
  });
  await assert.rejects(
    f.buyer.execute(
      quote,
      {
        ...f.offers.input,
        messages: [{ role: FREE_CHAT_ROLES.USER, content: LONG }],
      },
      AbortSignal.timeout(3000),
    ),
    { name: 'UnsentLongRequestError' },
  );
  assert.equal(begin.mock.callCount(), 0);
  assert.equal(
    exchange.mock.calls.filter(
      (call) => call.arguments[0].method === BATCH_METHODS.EXECUTE,
    ).length,
    0,
  );
  assert.equal(f.offers.generations(), 1);
});

void test('a busy long PREPARE on a funded single channel releases the delegated key reservation', async (t) => {
  const f = await multisellerLoopback('20000', '20000');
  t.after(() => f.close());
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: {
      network: f.a.terms.network,
      mint: f.a.terms.mint,
      payer: f.a.terms.buyer,
    },
  });
  t.after(() => keys.close());
  const key = await keys.create('Synthetic tools', '100000');
  const op = keys.operation(key.id);
  let delegated = false;
  const inspect = () => inspectBatchSession(f.a.buyerOptions.paths);
  const buyer = createBuyerSessionManager({
    ...f.options,
    inspect,
    authorizeRequest: async (signed, signal) => {
      if (!delegated) return undefined;
      await reserveApiKey(op, signed, signal);
      return op.releaseUnsent;
    },
    backend: async () => ({
      inspect,
      create: async () => f.a.buyer,
      observe: f.a.sellerOptions.observe,
      renew: async () => assert.fail('unexpected renewal'),
    }),
  });
  t.after(() => buyer.close());
  const offer = f.offers[0]!;
  await buyer.execute(
    await offer.quote(1),
    offer.input,
    AbortSignal.timeout(3000),
  );
  delegated = true;
  offer.busy(true);
  const quote = await offer.quote(2);
  await assert.rejects(
    executeApiKeySession(op, quote.offer.nodeId, () =>
      buyer.execute(
        quote,
        {
          ...offer.input,
          messages: [{ role: FREE_CHAT_ROLES.USER, content: LONG }],
        },
        AbortSignal.timeout(3000),
      ),
    ),
    { name: 'UnsentSellerBusyError' },
  );
  const snapshot = await keys.snapshot();
  assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
  assert.equal(snapshot.blocked, false);
  assert.equal(offer.generations(), 1);
});
