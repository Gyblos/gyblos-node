import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { recountedMeter } from '@gyblos/node/free-meter';
import { listedPrices } from '@gyblos/node/seller-offer';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  retiredLegacyTotal,
} from '@gyblos/payments-upto/batch-session';
import { CACHE_USAGE_OPTION } from '@gyblos/protocol/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { endpoint } from '../support/native-fixture';
import { contextTokens, modelId, tokenizer } from './channel-qwen-engine';
import { validatorChannel } from './channel-validator';

const width = 2;
export async function managedChannelSession(
  t: TestContext,
  resources: AsyncDisposableStack,
  entering: (signal?: AbortSignal) => Promise<void>,
) {
  const port = Number(process.env.GYBLOS_LAB_VLLM_PORT);
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const engine = createOpenAiEngine({
    base: 'http://127.0.0.1:' + port + '/v1',
    model: 'Qwen3-0.6B',
    contextTokens,
    recountable: true,
    thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
  });
  const model = await engine.describe();
  const capabilities = engine.capabilities();
  const meter = await tokenizer();
  const seller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
  let stop = () => seller.close();
  resources.defer(() => stop());
  const caller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
  resources.defer(() => caller.close());
  const f = await validatorChannel(
    t,
    caller.id().toString(),
    seller.id().toString(),
    true,
    width,
    { cold: true },
  );
  const { terms } = f;
  const lifetimeMs = 3600000;
  const now = () => terms.expiresAt - lifetimeMs;
  const offers = await batchOfferFixture(terms, f.owner, now);
  assert.equal(offers.base.selection.modelId, modelId);
  offers.live.model = model;
  offers.live.capabilities = capabilities;
  offers.live.meter = recountedMeter(await tokenizer());
  offers.live.engine.supportsTools = engine.supportsTools;
  let active = 0;
  let peak = 0;
  let lastEngineReads: number | undefined;
  offers.generate(async (input) => {
    active++;
    peak = Math.max(peak, active);
    let first = true;
    try {
      const result = await engine.generate({
        ...input,
        onText: async (text) => {
          if (first && text) {
            first = false;
            await entering(input.signal);
          }
          await input.onText?.(text);
        },
      });
      lastEngineReads = result.usage.cachedInputTokens;
      return result;
    } finally {
      active--;
    }
  });
  const service = createSellerBatchSession({
    session: f.seller(),
    terms,
    offers: () => [offers.live],
    now,
    blockTargetTokens: 4,
  });
  const server = serveSellerTransport(
    seller,
    {
      free: undefined,
      batchSessions: { ...service, blockWindow: f.seller().blockWindow },
    },
    {
      relayOnly: false,
      limits: {
        transport: TRANSPORT_LIMITS,
        maxConcurrentRequests: width,
        maxFreeBuyers: 1,
      },
    },
  );
  stop = () => server.close();
  const prices = listedPrices(offers.live.offer);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: join(f.root, 'portfolio') });
  const inspect = () => inspectBatchPool(paths);
  const permissions = new Map<string, BuyerApiKeyOperation>();
  let financial: Awaited<ReturnType<typeof createBatchBuyer>> | undefined;
  const pool = createBuyerSessionPool({
    endpoint: caller,
    destination: () => seller.addr(),
    now,
    policy: {
      depositAtomic: terms.depositAtomic,
      lifetimeMs,
      withdrawDelaySeconds: terms.withdrawDelaySeconds,
    },
    meter,
    inspect,
    openingSupportsBlocks: true,
    queueWhenFull: true,
    retiredTotals: () => retiredLegacyTotal(paths),
    pool: () =>
      openBatchBuyerPool({
        paths,
        now,
        maxInFlight: width,
        backend: async (child) => ({
          inspect: () => inspectBatchSession(child),
          observe: f.observe,
          create: async (binding) => {
            assert.equal(financial, undefined, 'expected one shared buyer');
            assert.deepEqual(binding, terms);
            financial = await createBatchBuyer({
              ...f.buyerOptions,
              terms: binding,
              paths: child,
            });
            return financial;
          },
        }),
      }),
    credentialId: (id) => permissions.get(id)?.keyId,
    beforeInference: async (id, _ref, digest) => {
      const operation = permissions.get(id);
      assert.ok(operation);
      await operation.bindExecution(id, digest);
    },
    unresolved: async () => false,
    verify: async ({ offer }) => {
      assert.equal(offer.owner, terms.owner);
      assert.equal(offer.nodeId, terms.sellerNodeId);
      assert.deepEqual(offer.selection, offers.base.selection);
      assert.deepEqual(offer.prices, prices);
      assert.equal(offer.blockWindow, width);
      assert.ok(offer.options?.includes(SESSION_BLOCKS.windowOption));
    },
  });
  resources.defer(() => pool.close());
  return {
    root: f.root,
    terms,
    lifetimeMs,
    pool,
    permissions,
    selection: offers.base.selection,
    prices: offers.base.prices,
    quote: (
      id: number,
      maxTokens: number,
      maxAtomic: string,
      cacheUsage: boolean,
    ) =>
      offers.quote(id, {
        prices,
        model,
        capabilities,
        maxTokens,
        maxAtomic,
        blockWindow: width,
        ...(cacheUsage && { options: [CACHE_USAGE_OPTION] }),
      }),
    snapshot: () => ({
      ...(financial ?? f.seller()).snapshot(),
      generations: offers.generations(),
      peak,
      lastEngineReads,
    }),
    async settle(approved: string) {
      assert.ok(financial);
      const { channelId, cumulativeAtomic, reservedAtomic } =
        financial.snapshot();
      assert.ok(channelId);
      assert.equal(reservedAtomic, '0');
      assert.equal(cumulativeAtomic, approved);
      assert.equal(f.seller().snapshot().channelId, channelId);
      assert.equal(f.seller().snapshot().cumulativeAtomic, approved);
      assert.equal(f.seller().snapshot().reservedAtomic, '0');
      assert.equal((await inspect()).length, 1);
      assert.equal(await f.balance(terms.buyer), 1000000n);
      const closed = await f.seller().close();
      assert.equal(closed.channelId, channelId);
      assert.equal(closed.chargedAtomic, approved);
      assert.equal(
        closed.refundedAtomic,
        String(BigInt(terms.depositAtomic) - BigInt(approved)),
      );
      assert.equal(
        (await financial.reconcile(f.observe))?.chargedAtomic,
        approved,
      );
      assert.equal(await f.balance(terms.buyer), 2000000n - BigInt(approved));
      return closed;
    },
  };
}
