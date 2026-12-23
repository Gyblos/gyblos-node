import assert from 'node:assert/strict';
import test from 'node:test';

import { FreeSellerLedger } from '@gyblos/core/free-admission';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { createSellerFreeExecution } from '@gyblos/node/free-execution';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import type { Engine, EngineResult } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { freeSellerFixture } from './support/free-seller';

const LIMIT = 2;
const PEERS = ['a', 'b', 'c', 'd'].map((digit) => digit.repeat(64));
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function until(reached: () => boolean) {
  const deadline = performance.now() + 5000;
  while (!reached()) {
    assert.ok(performance.now() < deadline, 'the engine was never called');
    await settle();
  }
}

function stubbornEngine(source: Engine, now: () => number) {
  const running = new Set<() => void>();
  let most = 0;
  let calls = 0;
  const engine: Engine = {
    describe: () => source.describe(),
    capabilities: () => source.capabilities(),
    generate: async (input) => {
      calls++;
      const result = source.generate({ ...input, signal: undefined });
      await new Promise<void>((resolve) => {
        const stop = () => {
          running.delete(stop);
          resolve();
        };
        running.add(stop);
        most = Math.max(most, running.size);
      });
      const answer: EngineResult = await result;
      return answer;
    },
  };
  const slots = new GenerationSlots(LIMIT);
  const observed = observeControlReadiness(
    engine,
    now() + 60_000,
    now,
    undefined,
    { perOffer: LIMIT, slots },
  );
  return {
    observed,
    slots,
    running: () => running.size,
    most: () => most,
    calls: () => calls,
    stopOne: () => [...running][0]?.(),
    stopAll: () => {
      for (const stop of [...running]) stop();
    },
  };
}

void test('cancelled free requests keep the engine within the limit until it stops', async (t) => {
  const f = await freeSellerFixture({
    dailyTokenCap: 10_000,
    perBuyerCap: 10_000,
  });
  const engine = stubbornEngine(f.options.engine, f.options.now);
  t.after(engine.stopAll);
  const service = createSellerFreeExecution({
    ...f.options,
    engine: engine.observed.engine,
    readiness: engine.observed.readiness,
    reserve: engine.observed.reserve,
    ledger: new FreeSellerLedger(f.options.now() - 1, 100, LIMIT),
  });
  let sequence = 0;
  const ask = async (peer: string, signal: AbortSignal) =>
    service.respond(await f.request(++sequence, peer), peer, signal);
  const pending: ReturnType<typeof ask>[] = [];
  for (const peer of PEERS.slice(0, LIMIT)) {
    const cut = new AbortController();
    pending.push(ask(peer, cut.signal));
    await until(() => engine.calls() >= pending.length);
    cut.abort();
  }
  const refused = await ask(PEERS[2]!, new AbortController().signal);
  assert.equal(refused.error?.code, FREE_EXECUTION_CODES.BUSY);
  assert.equal(engine.calls(), LIMIT);
  engine.stopOne();
  await settle();
  const next = ask(PEERS[3]!, new AbortController().signal);
  await until(() => engine.calls() > LIMIT);
  assert.equal(engine.most(), LIMIT);
  engine.stopAll();
  assert.ok((await next).result);
  await Promise.all(pending);
  assert.equal(engine.slots.full, false);
});

void test('cancelled paid requests keep the engine within the limit until it stops', async (t) => {
  const first = await sessionRig({ depositAtomic: '10000' });
  t.after(first.dispose);
  const offers = await batchOfferFixture(first.terms, first.owner, first.now);
  const engine = stubbornEngine(offers.live.engine, first.now);
  t.after(engine.stopAll);
  const open = async (peer: string) => {
    const rig = await sessionRig({ depositAtomic: '10000', buyerNodeId: peer });
    t.after(rig.dispose);
    await rig.open();
    const quotes = await batchOfferFixture(rig.terms, rig.owner, rig.now);
    const service = createSellerBatchSession({
      session: rig.seller(),
      terms: rig.terms,
      now: rig.now,
      offers: () => [
        {
          ...offers.live,
          engine: engine.observed.engine,
          readiness: engine.observed.readiness,
          reserve: engine.observed.reserve,
        },
      ],
    });
    return { rig, quotes, service };
  };
  const sellers: Awaited<ReturnType<typeof open>>[] = [];
  for (const peer of PEERS.slice(0, LIMIT + 1)) sellers.push(await open(peer));
  const ask = async (index: number, sequence: number, signal: AbortSignal) => {
    const { rig, quotes, service } = sellers[index]!;
    return service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: 'fe'.repeat(16),
        method: BATCH_METHODS.EXECUTE,
        params: buildBatchExecutionRequest(
          rig.seller().snapshot().channelId,
          await quotes.quote(sequence),
          quotes.input,
        ),
      }),
      rig.terms.buyerNodeId,
      signal,
    );
  };
  for (let index = 0; index < LIMIT; index++) {
    const cut = new AbortController();
    const work = ask(index, 1, cut.signal);
    await until(() => engine.calls() > index);
    cut.abort();
    await assert.rejects(work);
  }
  assert.equal(engine.running(), LIMIT);
  await assert.rejects(ask(LIMIT, 1, new AbortController().signal), {
    code: PAID_EXECUTION_CODES.BUSY,
  });
  const untouched = sellers[LIMIT]!.rig.seller();
  assert.equal(untouched.snapshot().reservedAtomic, '0');
  assert.equal(engine.calls(), LIMIT);
  engine.stopOne();
  await settle();
  const next = ask(LIMIT, 2, new AbortController().signal);
  await until(() => engine.calls() > LIMIT);
  assert.equal(engine.most(), LIMIT);
  engine.stopAll();
  assert.ok('bill' in (await next));
  assert.equal(engine.slots.full, false);
});

void test('a question that loses the last slot after the offer looked free is refused as busy with nothing reserved', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  const quotes = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const service = createSellerBatchSession({
    session: rig.seller(),
    terms: rig.terms,
    now: rig.now,
    offers: () => [{ ...quotes.live, reserve: () => undefined }],
  });
  const before = rig.seller().snapshot();
  await assert.rejects(
    service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: 'fe'.repeat(16),
        method: BATCH_METHODS.EXECUTE,
        params: buildBatchExecutionRequest(
          before.channelId,
          await quotes.quote(1),
          quotes.input,
        ),
      }),
      rig.terms.buyerNodeId,
      new AbortController().signal,
    ),
    { code: PAID_EXECUTION_CODES.BUSY },
  );
  assert.equal(quotes.generations(), 0);
  assert.deepEqual(rig.seller().snapshot(), before);
});
