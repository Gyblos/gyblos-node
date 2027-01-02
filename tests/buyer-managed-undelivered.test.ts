import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import {
  executeApiKey,
  executeApiKeySession,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import { managedBuyer } from '@gyblos/gateway/host';
import {
  createBuyerApiKeys,
  type BuyerApiKeyOperation,
} from '@gyblos/node/buyer-api-keys';
import { PaidUndeliveredError } from '@gyblos/node/buyer-paid-error';
import { recountedMeter } from '@gyblos/node/free-meter';
import {
  CACHE_USAGE_OPTION,
  ENGINE_DONE_REASONS,
} from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  BLOCK_TEXT,
  blockProduct,
  blockTestMeter,
  trailingBlockByte,
} from './support/batch-block-product';
import { OPERATOR_TOKEN } from './support/buyer-http-auth';
import { asMap } from './support/gateway';
import { options as connectorOptions } from './support/gateway-managed-buyer';

interface Options {
  cut?: boolean;
  cached?: number;
  mismatch?: 'execution' | 'key' | 'quote' | 'request' | 'maximum';
  failure?: 'storage' | 'unrevealed' | 'recount' | 'prefix' | 'trailing';
}

async function fixture(t: TestContext, options: Options) {
  let current: BuyerApiKeyOperation | undefined;
  let executionDigest: string | undefined;
  const halt = new AbortController();
  const f = await blockProduct({
    maxInFlight: options.cut ? 2 : undefined,
    stopping: options.cut ? () => ({ halt: halt.signal }) : undefined,
    managed: {
      network: MAINNET,
      mint: MAINNET_USDC,
      credentialId: () =>
        options.mismatch === 'key' ? randomUUID() : current?.keyId,
      beforeInference: async (id, _ref, digest) => {
        assert.ok(current);
        executionDigest = digest;
        await current.bindExecution(
          options.mismatch === 'request' ? 'other' : id,
          options.mismatch === 'execution' ? 'c'.repeat(64) : digest,
        );
      },
    },
  });
  t.after(f.close);
  const scope = {
    network: f.f.terms.network,
    mint: f.f.terms.mint,
    payer: f.f.terms.buyer,
  };
  const writes: string[] = [];
  const open = async () => {
    const keys = await createBuyerApiKeys({
      scope,
      files: {
        read: async () => writes.at(-1),
        write: async (value) => {
          writes.push(value);
        },
      },
    });
    t.after(() => keys.close());
    return keys;
  };
  const keys = await open();
  const key = await keys.create('synthetic', '1000');
  const quote = await f.offers.quote(
    1,
    options.cached === undefined
      ? {}
      : {
          prices: {
            ...f.offers.base.prices,
            cachedInputAtomicPerMtok: '1000000',
          },
          options: [CACHE_USAGE_OPTION],
        },
  );
  const { offer } = quote;
  const managed = {
    requestId: randomUUID(),
    seller: offer.nodeId,
    model: offer.selection.modelId,
    maximum: offer.maxAtomic,
    requestedMaximum: '250',
    prices: offer.prices,
  };
  const reserve = async (op: BuyerApiKeyOperation) => {
    current = op;
    if (
      options.mismatch === 'quote' ||
      options.mismatch === 'request' ||
      options.mismatch === 'maximum'
    ) {
      await op.reserve({
        requestId: options.mismatch === 'request' ? 'other' : offer.requestId,
        requestDigest:
          options.mismatch === 'quote' ? 'd'.repeat(64) : offer.requestDigest,
        sellerNodeId: offer.nodeId,
        maxAtomic: options.mismatch === 'maximum' ? '199' : offer.maxAtomic,
      });
    } else await reserveApiKey(op, quote);
  };
  return {
    f,
    keys,
    key,
    quote,
    managed,
    writes,
    open,
    reserve,
    digest: () => executionDigest,
  };
}

async function interrupted(t: TestContext, options: Options = {}) {
  const h = await fixture(t, options);
  const { f, keys, key, quote, managed, writes } = h;
  if (options.failure === 'unrevealed') {
    const seller = f.f.seller();
    const accept = seller.acceptBlock.bind(seller);
    t.mock.method(
      seller,
      'acceptBlock',
      async (...args: Parameters<typeof accept>) => {
        await accept(...args);
        if (args[0].terminal) throw Error('sealed without reveal');
      },
    );
  }
  if (options.failure === 'recount')
    f.offers.live.meter = recountedMeter({
      ...blockTestMeter,
      count: (text) => text.length + 1,
    });
  if (options.cached !== undefined) {
    f.offers.generate(async (input) => {
      for (const text of BLOCK_TEXT) await input.onText?.(text);
      return {
        text: BLOCK_TEXT,
        finishReason: ENGINE_DONE_REASONS.LENGTH,
        usage: {
          inputTokens: 2,
          outputTokens: BLOCK_TEXT.length,
          cachedInputTokens: options.cached,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
  }
  let final = false;
  if (options.failure === 'trailing') trailingBlockByte(t, f.wire, () => final);
  let original: unknown;
  const run = executeApiKey(
    keys,
    key.id,
    t.signal,
    async (_signal, op) => {
      assert.ok(op);
      await h.reserve(op);
      await executeApiKeySession(op, managed.seller, async () => {
        try {
          return await f.buyer.execute(
            quote,
            f.offers.input,
            undefined,
            async (text) => {
              if (options.failure === 'prefix') throw Error('prefix');
              if (!text.includes('c')) return;
              final = true;
              if (options.failure === 'trailing') return;
              if (options.failure === 'storage') Object.freeze(writes);
              if (options.cut) f.wire.reset();
              else throw Error('synthetic consumer canary');
            },
          );
        } catch (error) {
          original = error;
          throw error;
        }
      });
      throw Error('expected failed delivery');
    },
    managed,
  );
  await assert.rejects(run, (error) => !!original && error === original);
  await f.buyer.settled();
  await f.wire.settled();
  assert.equal(f.offers.generations(), 1);
  assert.equal(
    final,
    !['unrevealed', 'recount', 'prefix'].includes(options.failure ?? ''),
  );
  if (options.failure !== 'prefix') {
    assert.ok(original instanceof PaidUndeliveredError);
    assert.equal(original.revealed, final);
    if (options.failure === 'trailing')
      assert.equal(original.code, SESSION_CODES.INVALID);
  }
  return { ...h, original };
}

async function recover(
  t: TestContext,
  apiKeys: Awaited<ReturnType<typeof createBuyerApiKeys>>,
  secret: string,
  managed: Awaited<ReturnType<typeof fixture>>['managed'],
) {
  const { seller, model, requestId, prices, requestedMaximum } = managed;
  const server = await startFreeBuyerHttp(
    async () => assert.fail('receipt lookup attempted inference'),
    {
      selection: { modelId: model, variant: null, quantization: null },
      maxTokens: 10,
      paidAnswers: true,
      pinnedNodeId: seller,
    },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      apiKeys,
      desktopPolicy: {
        ...(await apiKeys.snapshot()).scope,
        maxAtomic: managed.maximum,
        depositAtomic: '1000',
        lifetimeMs: 600000,
      },
    },
  );
  t.after(() => server.close());
  const connector = managedBuyer({
    ...connectorOptions(),
    GATEWAY_ACCOUNT: 'managed-' + seller,
    GATEWAY_MANAGED_MODELS: JSON.stringify([model]),
    GATEWAY_MANAGED_BUYER_PORT: new URL(server.url).port,
    GATEWAY_MANAGED_BUYER_KEY: secret,
  });
  const reply = await connector.run(
    'receipt',
    { seller, model, requestId, prices, maxAtomic: requestedMaximum },
    t.signal,
  );
  assert.equal(reply.status, 200);
  return asMap(reply);
}

for (const [cached, cut, approved] of [
  [undefined, false, '80'],
  [1, true, '73'],
  [0, false, '80'],
] as const) {
  void test(`managed terminal reveal persists one exact approval on ${cut ? 'closing connection loss' : 'consumer failure'} with cache ${String(cached)}`, async (t) => {
    const { keys, key, managed, f, writes, open } = await interrupted(t, {
      cached,
      cut,
    });
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, approved);
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, approved);
    assert.equal((await keys.snapshot()).keys[0]?.approvedAtomic, approved);
    assert.equal(writes.length, 4);
    await keys.close();
    const reopened = await open();
    const receipt = reopened.managedReceipt(key.id, managed.requestId);
    assert.ok(receipt);
    assert.equal(receipt.maxAtomic, managed.maximum);
    assert.deepEqual(receipt.session, {
      approvedAtomic: approved,
      cumulativeAtomic: approved,
      depositAtomic: '1000',
    });
    assert.deepEqual(receipt.usage, {
      inputTokens: 2,
      outputTokens: 8,
      ...(cached !== undefined && { cachedInputTokens: cached }),
    });
    assert.equal(
      receipt.finishReason,
      cached === undefined ? 'stop' : 'length',
    );
    assert.equal(reopened.managedRelease(key.id, managed.requestId), undefined);
    const recovered = await recover(t, reopened, key.secret, managed);
    assert.equal(recovered.lineId, managed.requestId);
    assert.deepEqual(recovered.usage, {
      prompt_tokens: 2,
      completion_tokens: 8,
      total_tokens: 10,
      ...(cached !== undefined && {
        prompt_tokens_details: { cached_tokens: cached },
      }),
    });
    assert.deepEqual(recovered.choices, [
      { finish_reason: receipt.finishReason },
    ]);
    assert.equal(f.offers.generations(), 1);
    assert.doesNotMatch(
      writes.at(-1)!,
      /aa bb cc|synthetic input|consumer canary|toolCalls|gyb_/,
    );
    await assert.rejects(
      reopened.operation(key.id).reserve({
        requestId: 'retry',
        managedRequestId: managed.requestId,
        requestDigest: 'e'.repeat(64),
        sellerNodeId: managed.seller,
        maxAtomic: managed.maximum,
      }),
    );
  });
}

for (const mismatch of [
  'execution',
  'request',
  'quote',
  'key',
  'maximum',
] as const) {
  void test(`a revealed approval cannot complete a different ${mismatch} on the same managed seller`, async (t) => {
    const { open, key, managed } = await interrupted(t, { mismatch });
    const reopened = await open();
    assert.equal(reopened.managedReceipt(key.id, managed.requestId), undefined);
    assert.equal(
      (await reopened.snapshot()).keys[0]?.reservedAtomic,
      mismatch === 'maximum' ? '199' : managed.maximum,
    );
  });
}

for (const failure of [
  'storage',
  'unrevealed',
  'recount',
  'prefix',
  'trailing',
] as const) {
  void test(`managed ${failure} failure preserves the delivery failure and yields no terminal evidence`, async (t) => {
    const { open, key, managed } = await interrupted(t, { failure });
    const reopened = await open();
    assert.equal(reopened.managedReceipt(key.id, managed.requestId), undefined);
    assert.equal(reopened.managedRelease(key.id, managed.requestId), undefined);
    const summary = (await reopened.snapshot()).keys[0]!;
    if (failure === 'storage' || failure === 'prefix')
      assert.equal(summary.reservedAtomic, managed.maximum);
    else
      assert.equal(summary.approvedAtomic, failure === 'recount' ? '88' : '80');
  });
}

void test('a consumed terminal delivery failure cannot be applied to a second managed operation', async (t) => {
  const { key, keys, quote, managed, original, digest } = await interrupted(t);
  const requestId = randomUUID();
  const execution = digest();
  assert.ok(execution);
  await assert.rejects(
    executeApiKey(
      keys,
      key.id,
      t.signal,
      async (_signal, op) => {
        assert.ok(op);
        await reserveApiKey(op, quote);
        await op.bindExecution(quote.offer.requestId, execution);
        return executeApiKeySession(op, managed.seller, async () => {
          throw original;
        });
      },
      { ...managed, requestId },
    ),
    (error) => error === original,
  );
  const state = (await keys.snapshot()).keys[0]!;
  assert.equal(state.approvedAtomic, '80');
  assert.equal(state.reservedAtomic, '200');
  assert.equal(keys.managedReceipt(key.id, requestId), undefined);
});
