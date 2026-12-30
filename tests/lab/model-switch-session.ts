import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { address, createSolanaRpc } from '@solana/kit';
import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { DECLARED_METER, recountedMeter } from '@gyblos/node/free-meter';
import { listedPrices } from '@gyblos/node/seller-offer';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  batchSessionObserver,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { Engine } from '@gyblos/protocol/engine';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { endpoint } from '../support/native-fixture';
import {
  contextTokens,
  launch,
  modelId,
  tokenizer,
} from './channel-qwen-engine';
import { validatorChannel } from './channel-validator';
import { localEngineEndpoint } from './offer-engines-local';

type Validator = Awaited<ReturnType<typeof validatorChannel>>;
type Buyer = Awaited<ReturnType<typeof createBatchBuyer>>;
const timeoutMs = 300000;
const lifetimeMs = 3600000;

async function transport(resources: AsyncDisposableStack) {
  const node = await endpoint(undefined, [
    SESSION_BLOCKS.alpn,
    BATCH_CHANNEL.alpn,
  ]);
  const peer = { node, close: () => node.close() };
  resources.defer(() => peer.close());
  return peer;
}

async function sellerSession(f: Validator, name: string, sellerNodeId: string) {
  const rpcUrl = 'http://127.0.0.1:18859';
  const rpc = createSolanaRpc(rpcUrl);
  const genesis = await rpc.getGenesisHash().send();
  const terms = { ...f.terms, sellerNodeId };
  const paths = batchSessionPathsIn(
    { GYBLOS_HOME: join(f.root, name) },
    'seller',
  );
  const proof = batchSessionObserver({
    terms,
    paths,
    rpcUrl,
    rpc: new Proxy(rpc, {
      get(target, key) {
        if (key !== 'getGenesisHash') return Reflect.get(target, key);
        return () => ({
          send: async () => {
            assert.equal(await rpc.getGenesisHash().send(), genesis);
            return terms.network.slice('solana:'.length) + '111111111111';
          },
        });
      },
    }),
  });
  const seller = await createBatchSeller({
    ...f.sellerOptions,
    terms,
    paths,
    observeOpening: proof.openingProven,
    observe: async (id) => {
      if (
        (await f.state(id))?.status !==
        UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED
      )
        return undefined;
      const until = performance.now() + 70000;
      const latest = (
        await rpc
          .getSignaturesForAddress(address(id), { commitment: 'confirmed' })
          .send()
      ).find((row) => row.err === null);
      assert.ok(latest);
      while (
        !(
          await rpc
            .getSignaturesForAddress(address(id), { commitment: 'finalized' })
            .send()
        ).some((row) => row.err === null && row.signature === latest.signature)
      ) {
        assert.ok(performance.now() < until);
        await delay(250);
      }
      return proof.settlement(id);
    },
  });
  return { seller, terms, observe: proof.settlement };
}

async function serve(
  resources: AsyncDisposableStack,
  f: Validator,
  peer: Awaited<ReturnType<typeof transport>>,
  name: string,
  engine: Engine,
) {
  const { node } = peer;
  const channel = await sellerSession(f, name, node.id().toString());
  resources.defer(() => channel.seller.dispose());
  const now = () => f.terms.expiresAt - lifetimeMs;
  const offers = await batchOfferFixture(channel.terms, f.owner, now);
  const { live } = offers;
  assert.equal(live.offer.kind, OFFER_PRICING_KINDS.PAID);
  live.selection = { modelId: name, variant: null, quantization: null };
  live.offer.modelId = name;
  live.offer.prices = {
    inputAtomicPerMtok: '1000000',
    outputAtomicPerMtok: '2000000',
  };
  live.model = await engine.describe();
  live.capabilities = engine.capabilities();
  live.meter =
    name === modelId ? recountedMeter(await tokenizer()) : DECLARED_METER;
  live.meteringMode = live.meter.mode;
  live.engine.supportsTools = engine.supportsTools;
  offers.generate((input) => engine.generate(input));
  const service = createSellerBatchSession({
    session: channel.seller,
    terms: channel.terms,
    offers: () => [live],
    now,
  });
  const server = serveSellerTransport(
    node,
    { free: undefined, batchSessions: service },
    {
      relayOnly: false,
      limits: {
        transport: TRANSPORT_LIMITS,
        maxConcurrentRequests: 1,
        maxFreeBuyers: 1,
      },
    },
  );
  peer.close = () => server.close();
  const prices = listedPrices(live.offer);
  return {
    ...channel,
    name,
    prices,
    destination: node.addr(),
    selection: live.selection,
    generations: offers.generations,
    quote: (index: number, maxTokens: number) =>
      offers.quote(index, {
        selection: live.selection,
        model: live.model,
        capabilities: live.capabilities,
        meteringMode: live.meteringMode,
        prices,
        maxTokens,
        maxAtomic: '20000',
      }),
  };
}

export async function switchSession(t: TestContext) {
  const resources = new AsyncDisposableStack();
  t.after(() => resources.disposeAsync());
  const { node: caller } = await transport(resources);
  const first = await transport(resources);
  const second = await transport(resources);
  const engine = await launch(t, false, { slots: 1, timeoutMs });
  const alternative = createOpenAiEngine({
    ...(await localEngineEndpoint(t, true)),
    contextTokens,
    recountable: false,
  });
  const f = await validatorChannel(
    t,
    caller.id().toString(),
    first.node.id().toString(),
    false,
    1,
    { cold: true, timeoutMs },
  );
  const a = await serve(resources, f, first, modelId, engine);
  const b = await serve(resources, f, second, 'qwen2.5-0.5b', alternative);
  const peers = [a, b];
  const find = (id: string) => {
    const peer = peers.find((peer) => peer.terms.sellerNodeId === id);
    assert.ok(peer);
    return peer;
  };
  const buyers = new Map<string, Buyer>();
  const buyer = (id: string) => {
    const session = buyers.get(id);
    assert.ok(session);
    return session;
  };
  const { terms } = f;
  const now = () => terms.expiresAt - lifetimeMs;
  const meter = await tokenizer();
  const paths = batchPoolPathsIn({ GYBLOS_HOME: join(f.root, 'portfolio') });
  const inspect = () => inspectBatchPool(paths);
  const available = () => f.balance(terms.buyer);
  const deposit = BigInt(terms.depositAtomic);
  const pool = createBuyerSessionPool({
    endpoint: caller,
    destination: ({ sellerNodeId }) => find(sellerNodeId).destination,
    now,
    policy: {
      depositAtomic: terms.depositAtomic,
      lifetimeMs,
      withdrawDelaySeconds: terms.withdrawDelaySeconds,
      maxChannels: 2,
    },
    meter,
    inspect,
    openingSupportsBlocks: true,
    pool: () =>
      openBatchBuyerPool({
        paths,
        now,
        maxInFlight: 1,
        totalDepositAtomic: String(2n * deposit),
        backend: async (child) => ({
          inspect: () => inspectBatchSession(child),
          availableBalance: async () => String(await available()),
          observe: async (id) => {
            const peer = peers.find(
              (entry) => entry.seller.snapshot().channelId === id,
            );
            assert.ok(peer);
            return peer.observe(id);
          },
          create: async (binding) => {
            assert.deepEqual(binding, find(binding.sellerNodeId).terms);
            assert.ok(!buyers.has(binding.sellerNodeId));
            const financial = await createBatchBuyer({
              ...f.buyerOptions,
              terms: binding,
              paths: child,
            });
            buyers.set(binding.sellerNodeId, financial);
            return financial;
          },
        }),
      }),
    unresolved: async () => false,
    verify: async (quote) => {
      const peer = find(quote.offer.nodeId);
      const offer = await verifyOfferV2(quote, {
        owner: terms.owner,
        nodeId: peer.terms.sellerNodeId,
        now: now(),
      });
      assert.deepEqual(offer.selection, peer.selection);
      assert.deepEqual(offer.prices, peer.prices);
    },
  });
  resources.defer(() => pool.close());
  return {
    a,
    b,
    pool,
    buyer,
    available,
    deposit,
    meter,
    async settle(total: bigint) {
      assert.equal((await inspect()).length, 2);
      assert.equal(buyers.size, 2);
      assert.equal(a.generations(), 2);
      assert.equal(b.generations(), 1);
      let fees = 0n;
      let paid = 0n;
      for (const peer of peers) {
        const financial = buyer(peer.terms.sellerNodeId);
        const { channelId, cumulativeAtomic } = financial.snapshot();
        const closed = await peer.seller.close();
        assert.equal(closed.channelId, channelId);
        assert.equal(closed.chargedAtomic, cumulativeAtomic);
        assert.equal(
          closed.refundedAtomic,
          String(deposit - BigInt(cumulativeAtomic)),
        );
        assert.equal(
          (await financial.reconcile(peer.observe))?.chargedAtomic,
          cumulativeAtomic,
        );
        const shares = settlementShares(cumulativeAtomic, terms.protocolFeeBps);
        fees += BigInt(shares.feeAtomic);
        paid += BigInt(shares.sellerAtomic);
      }
      const residual = await f.balance(UPTO_PROGRAM.treasuryOwners.mainnet);
      assert.ok(residual <= BigInt(peers.length));
      assert.equal(fees + paid + residual, total);
      assert.equal(await available(), 2n * deposit - total);
      assert.equal(await f.balance(terms.treasury), fees);
      assert.equal(await f.balance(terms.payTo), paid);
      return { paid, fees, residual, balance: await available() };
    },
  };
}
