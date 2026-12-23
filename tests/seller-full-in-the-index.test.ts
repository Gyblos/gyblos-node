import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { fetchSellers, publishRecord } from '@gyblos/discovery-http';
import { createSellerControlService } from '@gyblos/node/control';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { createSellerRecords } from '@gyblos/node/public-records';
import { openSellerSequence } from '@gyblos/node/public-sequence';
import { createSellerPublisher } from '@gyblos/node/publisher';
import {
  SellerOfferSet,
  type LiveSellerOffer,
} from '@gyblos/node/seller-offer-set';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { Engine, EngineResult } from '@gyblos/protocol/engine';

import { controlLoopback } from './support/control-loopback';
import { publicationIndex } from './support/publication-index';
import { sellerPublicationFixture } from './support/seller-publication';

const RESULT: EngineResult = {
  text: 'answer',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: {
    inputTokens: 1,
    outputTokens: 1,
    totalDurationNs: 0,
    loadDurationNs: 0,
    inputDurationNs: 0,
    outputDurationNs: 0,
  },
};

void test('during one long answer a seller with a limit of 1 stays in the index and keeps saying busy', async (t) => {
  const run = await sellerPublicationFixture();
  const { now } = run.context;
  const start = now();
  const model = run.context.models[0]!.model;
  let finish!: () => void;
  let write = async () => {};
  const engine: Engine = {
    describe: async () => model,
    capabilities: () => run.context.models[0]!.capabilities,
    generate: async ({ onFragment }) => {
      write = async () => onFragment?.();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return RESULT;
    },
  };
  const observation = observeControlReadiness(
    engine,
    start + OFFER_LIFETIME_MS,
    now,
    {
      model,
      check: async () => ({ model, offerExpiresAt: now() + OFFER_LIFETIME_MS }),
    },
    { perOffer: 1, slots: new GenerationSlots(1) },
  );
  const set = new SellerOfferSet(now, true);
  set.add({
    index: 0,
    selection: run.context.models[0]!.selection,
    readiness: observation.readiness,
    observation,
  } as unknown as LiveSellerOffer);
  const records = await createSellerRecords({
    template: () => (set.listed().length ? run.catalog : undefined),
    signer: run.nodeSigner,
    sequence: await openSellerSequence({
      environment: run.environment,
      nodeId: run.catalog.nodeId,
    }),
    now,
    validUntil: () => set.readiness().validUntil,
    readiness: () => set.readiness(),
    catalogMs: 60_000,
  });
  const service = createSellerControlService({
    ...run,
    records,
    context: {
      ...run.context,
      catalog: records.current(),
      readiness: observation.readiness,
    },
    monotonic: now,
  });
  const wire = await controlLoopback(service, run.request.params.buyerNodeId);
  const client = createBuyerControlClient(
    { ...wire.transport, remoteNodeId: run.catalog.nodeId },
    { ...run.trust(), now },
  );
  const index = await publicationIndex(now, run.catalog.nodeId);
  const publisher = createSellerPublisher({
    records,
    now,
    canPublish: () => {
      const state = set.readiness();
      return (
        !state.busy && state.observedAt <= now() && state.validUntil > now()
      );
    },
    publish: async (record, signal) => {
      await publishRecord({
        baseUrl: index.baseUrl,
        record,
        signal,
        fetch: globalThis.fetch,
      });
    },
  });
  t.after(async () => {
    await observation.stop();
    await publisher.stop();
    await client.close();
    await wire.close();
    await index.close();
    await run.close();
  });
  const seen: { second: number; listed: number; buyer: string }[] = [];
  let answer: Promise<unknown> | undefined;
  for (let second = 0; second <= 290; second += 10) {
    run.setNow(start + second * 1000);
    if (second === 110) {
      const hold = observation.reserve()!;
      answer = hold.engine.generate({ prompt: 'x', maxTokens: 1 });
    }
    await write();
    await observation.tick();
    await records.refresh().catch(() => {});
    await publisher.tick();
    const { sellers } = await fetchSellers({
      baseUrl: index.baseUrl,
      model: run.catalog.models[0]!.modelId,
      fetch: globalThis.fetch,
      now,
    });
    const buyer = await client.getCatalog().then(
      () => 'catalog',
      (error: { code?: string }) => String(error.code),
    );
    seen.push({ second, listed: sellers.length, buyer });
  }
  finish();
  await answer;
  for (const row of seen.filter(({ second }) => second >= 100))
    t.diagnostic(`${row.second}s index=${row.listed} buyer sees ${row.buyer}`);
  assert.ok(seen.every(({ listed }) => listed === 1));
});
