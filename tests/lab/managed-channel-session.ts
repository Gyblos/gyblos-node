import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { recordApiKeyPayment } from '@gyblos/buyer/api-key-execution';
import { TRANSPORT_LIMITS } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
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
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CACHE_USAGE_OPTION,
  RECEIPT_CHANNEL,
} from '@gyblos/protocol/constants';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { endpoint } from '../support/native-fixture';
import { contextTokens, modelId, tokenizer } from './channel-qwen-engine';
import { validatorChannel } from './channel-validator';
import { managedReceipts } from './managed-channel-receipts';

export async function managedChannelSession(
  t: TestContext,
  resources: AsyncDisposableStack,
  entering: (signal?: AbortSignal) => Promise<void>,
  cachedInputAtomicPerMtok?: string,
  width: 1 | 2 = 2,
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
  const protocols =
    width === 1
      ? [SESSION_BLOCKS.alpn, BATCH_CHANNEL.alpn]
      : [SESSION_BLOCKS.windowAlpn];
  const seller = await endpoint(undefined, [
    ...protocols,
    RECEIPT_CHANNEL.alpn,
  ]);
  let stop = () => seller.close();
  resources.defer(() => stop());
  const caller = await endpoint(undefined, protocols);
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
  const receipts = managedReceipts(
    resources,
    f.root,
    terms,
    seller,
    caller,
    width,
  );
  const lifetimeMs = 3600000;
  const now = () => terms.expiresAt - lifetimeMs;
  const offers = await batchOfferFixture(terms, f.owner, now);
  if (cachedInputAtomicPerMtok !== undefined)
    offers.base.prices.cachedInputAtomicPerMtok = cachedInputAtomicPerMtok;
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
    receipts: receipts.selling,
  });
  const server = serveSellerTransport(
    seller,
    {
      free: undefined,
      receipts: receipts.service,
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
  const portfolio = join(f.root, 'portfolio');
  const paths = batchPoolPathsIn({ GYBLOS_HOME: portfolio });
  const inspect = () => inspectBatchPool(paths);
  const permissions = new Map<
    string,
    NonNullable<Parameters<typeof recordApiKeyPayment>[0]>
  >();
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
    receipt: receipts.buying,
    beforeInference: async (id, _ref, digest) => {
      const operation = permissions.get(id);
      assert.ok(operation?.managed);
      await operation.bindExecution(id, digest);
      receipts.bind(operation.managed.requestId, id, digest);
    },
    unresolved: async () => false,
    verify: async (signed) => {
      const offer = await verifyOfferV2(signed, {
        owner: terms.owner,
        nodeId: terms.sellerNodeId,
        now: now(),
      });
      assert.equal(offer.owner, terms.owner);
      assert.equal(offer.nodeId, terms.sellerNodeId);
      assert.deepEqual(offer.selection, offers.base.selection);
      assert.deepEqual(offer.prices, prices);
      assert.equal(offer.blockWindow, width === 1 ? undefined : width);
      assert.equal(
        offer.options?.includes(SESSION_BLOCKS.windowOption) ?? false,
        width > 1,
      );
    },
  });
  resources.defer(() => pool.close());
  return {
    root: f.root,
    portfolio,
    terms,
    lifetimeMs,
    pool,
    permissions,
    reconcileReceipts: receipts.reconcile,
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
        ...(width > 1 && { blockWindow: width }),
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
      await pool.close();
      return closed;
    },
  };
}
