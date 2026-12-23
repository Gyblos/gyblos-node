import { DiscoveryError, publishRecord } from '@gyblos/discovery-http';
import { createDiscoveryIndex } from '@gyblos/discovery-index/app';
import { PUBLISH_MODES } from '@gyblos/discovery-index/constants';
import { createMemoryStorage } from '@gyblos/discovery-index/storage';
import { SELLER_PUBLIC_RECORDS } from '@gyblos/node/constants';
import { createSellerPublisher } from '@gyblos/node/publisher';

import { allLimiters } from './discovery-index-fixture';
import { sellerPublicationFixture } from './seller-publication';

const ORIGIN = 'https://index.example';
const TICK_SECONDS = 10;
const ANSWER_SECONDS = 3;
const OBSERVATION_SECONDS = 130;

export async function publicationMinutes(
  busyTurns: readonly boolean[],
  minutes: number,
) {
  const run = await sellerPublicationFixture(undefined, {
    ...SELLER_PUBLIC_RECORDS,
    readiness: true,
  });
  const { nodeId } = run.catalog;
  const storage = createMemoryStorage();
  const app = createDiscoveryIndex({
    storage,
    now: run.context.now,
    limiters: allLimiters(),
    publishers: { mode: PUBLISH_MODES.ALLOWLIST, nodeIds: new Set([nodeId]) },
  });
  const refused: string[] = [];
  const publisher = createSellerPublisher({
    records: run.records,
    now: run.context.now,
    tickMs: 60_000,
    canPublish: () => !run.context.readiness().busy,
    publish: async (record, signal) => {
      await publishRecord({
        baseUrl: `${ORIGIN}/v1`,
        record,
        signal,
        fetch: async (input, init) => app.request(new Request(input, init)),
      }).catch((error: unknown) => {
        if (error instanceof DiscoveryError) refused.push(error.code);
        throw error;
      });
    },
  });
  const start = run.context.now();
  const at = (second: number, busy: boolean) => {
    const now = start + second * 1000;
    run.setNow(now);
    run.setReadiness({
      busy,
      generation: 1 + Math.floor(second / OBSERVATION_SECONDS),
      observedAt: now,
      validUntil: now + 240_000,
    });
  };
  const listed = async () => {
    const sellers = await storage.list({
      model: run.catalog.models[0]!.modelId,
      now: run.context.now(),
      limit: 1,
      after: null,
    });
    return sellers.length > 0;
  };
  let free = 0;
  let visible = 0;
  let listedWhileBusy = 0;
  try {
    at(0, false);
    publisher.start();
    await publisher.tick();
    refused.length = 0;
    for (let second = 1; second <= minutes * 60; second++) {
      const phase = second % TICK_SECONDS;
      const turn = Math.floor((second + 1) / TICK_SECONDS);
      const busyTurn = busyTurns[turn % busyTurns.length]!;
      const busy =
        busyTurn && (phase === TICK_SECONDS - 1 || phase < ANSWER_SECONDS);
      at(second, busy);
      if (!busy && phase === 0) await run.records.refresh();
      if (phase === 0) await publisher.tick();
      if (busy && phase === 0 && (await listed())) listedWhileBusy++;
      if (busyTurn && phase === ANSWER_SECONDS) {
        await run.records.refresh();
        await publisher.resume();
      }
      if (busy) continue;
      free++;
      if (await listed()) visible++;
    }
    return { refused, free, visible, listedWhileBusy };
  } finally {
    await publisher.stop();
    await run.close();
  }
}
