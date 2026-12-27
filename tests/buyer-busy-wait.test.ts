import assert from 'node:assert/strict';
import test from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-routing';

import {
  listing,
  passingClock,
  renewalRig,
  type Page,
} from './support/renewal-rig';

const {
  queueFirstPollMs,
  queueIndexMs,
  queuePollMs,
  queuePollSpread,
  queueQuietMs,
  queueSilentPolls,
} = BUYER_ROUTING_DEFAULTS;

async function waitingBuyer(
  t: test.TestContext,
  options: {
    busyPolls?: number;
    clockStep?: number;
    routing?: Parameters<typeof parseBuyerRoutingPolicy>[0];
    onPoll?: (poll: number) => void;
    pages?: (run: Parameters<Parameters<typeof renewalRig>[1]>[0]) => Page[];
    pause?: (ms: number, signal: AbortSignal) => Promise<unknown>;
    leftMs?: number;
  } = {},
) {
  const pages = options.pages ?? ((run) => [listing(run)]);
  const rig = await renewalRig(t, pages);
  const policy = parseBuyerRoutingPolicy(options.routing);
  let clock = 0;
  const pass = passingClock(t);
  const pauses: number[] = [];
  const resting: string[][] = [];
  const freeAt = options.busyPolls ?? 3;
  rig.run.setReadiness({ busy: freeAt > 0 });
  const renewal = listingRenewal(
    1,
    busyWait(policy, {
      now: () => clock,
      random: () => 1,
      allowance: { left: () => options.leftMs ?? Infinity, spend: () => {} },
      pause: async (ms, signal) => {
        pauses.push(ms);
        if (options.pause) return options.pause(ms, signal);
        const step = ms * (options.clockStep ?? 1);
        clock += step;
        pass(step);
        options.onPoll?.(pauses.length);
        if (pauses.length >= freeAt) rig.run.setReadiness({ busy: false });
      },
    }),
  );
  const router = createBuyerRouter({
    policy,
    priceCeilings: rig.config.request.priceCeilings,
    unresolved: async () => false,
    noCandidates: noCandidateLeft,
    reference: async () => undefined,
    now: rig.run.context.now,
  });
  t.after(() => router.close());
  let paid = 0;
  let told = 0;
  const ask = (signal = new AbortController().signal) =>
    router.execute(
      {
        select: (excluded, current, route) =>
          rig.select(renewal, { excluded, signal: current, route }),
        relist: (error, current) =>
          renewal.turn(error, current, {
            sellerBusy: (busy) => void (told += Number(busy)),
            rest: (nodeIds) => void resting.push([...nodeIds]),
          }),
        free: async () => assert.fail('priced quote'),
        paid: async () => {
          paid++;
          return 'answered';
        },
      },
      signal,
    );
  return {
    rig,
    ask,
    pauses,
    resting,
    paid: () => paid,
    told: () => told,
  };
}

void test('a question whose only seller is busy waits its turn and is answered once', async (t) => {
  const buyer = await waitingBuyer(t, { busyPolls: 6 });
  assert.equal((await buyer.ask()).result, 'answered');
  assert.equal(buyer.paid(), 1);
  assert.equal(buyer.pauses.length, 6);
  const [seller] = buyer.rig.stats().keys();
  assert.deepEqual(buyer.resting, Array(6).fill([seller]));
  assert.ok(buyer.told() > 0);
});

void test('the pauses between asks grow to two seconds and never pass it', async (t) => {
  const buyer = await waitingBuyer(t, { busyPolls: 6 });
  await buyer.ask();
  const least = 1 - queuePollSpread;
  assert.deepEqual(
    buyer.pauses,
    [1, 2, 4, 8, 8, 8].map((step) => queueFirstPollMs * step * least),
  );
  assert.equal(queueFirstPollMs * 8, queuePollMs);
});

void test('waiting neither cools the busy seller nor counts a failure against it', async (t) => {
  const buyer = await waitingBuyer(t);
  await buyer.ask();
  const [row] = [...buyer.rig.stats().values()];
  assert.equal(row?.failures, 0);
  assert.equal(row?.cooldownUntil, null);
});

for (const [kind, options] of [
  ['with no time left to wait', { leftMs: 100 }],
  ['set not to wait', { routing: { onBusy: BUYER_BUSY_POLICIES.REJECT } }],
] as const)
  void test(`a question ${kind} does not set a busy seller aside for the next one`, async (t) => {
    const buyer = await waitingBuyer(t, options);
    await assert.rejects(buyer.ask(), FreeSelectionFailure);
    assert.deepEqual(buyer.pauses, []);
    const [row] = [...buyer.rig.stats().values()];
    assert.equal(row?.cooldownUntil ?? null, null);
    buyer.rig.run.setReadiness({ busy: false });
    assert.equal((await buyer.ask()).result, 'answered');
  });

void test('a question ends as not sent before its own time runs out', async (t) => {
  const clockStep = 12;
  const buyer = await waitingBuyer(t, {
    busyPolls: Number.POSITIVE_INFINITY,
    clockStep,
  });
  await assert.rejects(buyer.ask(), FreeSelectionFailure);
  assert.equal(buyer.paid(), 0);
  const waited = buyer.pauses.reduce((sum, ms) => sum + ms * clockStep, 0);
  assert.ok(waited > 140_000 && waited < 180_000, `waited ${waited} ms`);
});

void test('cancelling ends the wait at once and asks nobody again', async (t) => {
  const caller = new AbortController();
  let waitingFor: AbortSignal | undefined;
  const buyer = await waitingBuyer(t, {
    pause: (_ms, signal) =>
      new Promise((_resolve, reject) => {
        waitingFor = signal;
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
        setImmediate(() => caller.abort(new Error('left')));
      }),
  });
  await assert.rejects(buyer.ask(caller.signal), /left/);
  assert.equal(waitingFor?.aborted, true);
  assert.equal(buyer.pauses.length, 1);
  assert.equal(buyer.paid(), 0);
});

void test('a buyer set to refuse busy sellers does not wait', async (t) => {
  const buyer = await waitingBuyer(t, {
    routing: { onBusy: BUYER_BUSY_POLICIES.REJECT },
  });
  await assert.rejects(buyer.ask(), FreeSelectionFailure);
  assert.deepEqual(buyer.pauses, []);
});

void test('a buyer set to wait in the queue waits its configured time at most', async (t) => {
  const buyer = await waitingBuyer(t, {
    busyPolls: Number.POSITIVE_INFINITY,
    routing: { onBusy: BUYER_BUSY_POLICIES.WAIT, queueWaitMs: 5_000 },
  });
  await assert.rejects(buyer.ask(), FreeSelectionFailure);
  const waited = buyer.pauses.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited > 1_000 && waited <= 5_000, `waited ${waited} ms`);
});

void test('a seller that fails for another reason is not waited for', async (t) => {
  const buyer = await waitingBuyer(t, { busyPolls: 0 });
  buyer.rig.run.setReadiness({ validUntil: 0 });
  await assert.rejects(buyer.ask(), FreeSelectionFailure);
  assert.deepEqual(buyer.pauses, []);
});

async function lostSeller(
  t: test.TestContext,
  { from, until = Number.POSITIVE_INFINITY }: { from: number; until?: number },
) {
  const buyer = await waitingBuyer(t, {
    busyPolls: from > 0 ? Number.POSITIVE_INFINITY : 0,
    onPoll: (poll) => {
      if (poll === from) lose();
      if (poll !== until) return;
      buyer.rig.endpoint.connect = connect;
      buyer.rig.run.setReadiness({ busy: false });
    },
  });
  const { connect } = buyer.rig.endpoint;
  const lose = () => {
    buyer.rig.endpoint.connect = async () => {
      throw new Error('synthetic lost seller');
    };
  };
  if (from === 0) lose();
  return buyer;
}

void test('a busy seller that stops answering is asked for a while, not until the end', async (t) => {
  const buyer = await lostSeller(t, { from: 2 });
  await assert.rejects(buyer.ask(), FreeSelectionFailure);
  const lost = buyer.pauses.slice(2).reduce((sum, ms) => sum + ms, 0);
  assert.ok(lost >= queueQuietMs);
  assert.ok(lost <= queueQuietMs + (queueSilentPolls + 1) * queuePollMs);
  assert.equal(buyer.paid(), 0);
});

void test('a busy seller that misses some asks is still waited for', async (t) => {
  const buyer = await lostSeller(t, { from: 2, until: 12 });
  assert.equal((await buyer.ask()).result, 'answered');
  assert.equal(buyer.pauses.length, 12);
  assert.equal(buyer.paid(), 1);
});

void test('a seller that drops the first ask is asked a few more times, without calling it busy', async (t) => {
  const buyer = await lostSeller(t, { from: 0, until: 2 });
  assert.equal((await buyer.ask()).result, 'answered');
  assert.equal(buyer.pauses.length, 2);
  assert.equal(buyer.told(), 0);
  const gone = await lostSeller(t, { from: 0 });
  await assert.rejects(gone.ask(), FreeSelectionFailure);
  assert.equal(gone.pauses.length, queueSilentPolls);
});

void test('a seller whose list expires after it was busy is waited for like a busy one', async (t) => {
  const polls = BUYER_ROUTING_DEFAULTS.queueSilentPolls + 4;
  const buyer = await waitingBuyer(t, {
    busyPolls: Number.POSITIVE_INFINITY,
    onPoll: (poll) => {
      const { now } = buyer.rig.run.context;
      if (poll === 1)
        buyer.rig.run.setReadiness({ busy: false, validUntil: 0 });
      if (poll === polls)
        buyer.rig.run.setReadiness({ validUntil: now() + 60_000 });
    },
  });
  assert.equal((await buyer.ask()).result, 'answered');
  assert.equal(buyer.pauses.length, polls);
  assert.equal(buyer.paid(), 1);
});

void test('a waiting question reads the index again only every ten seconds', async (t) => {
  const buyer = await waitingBuyer(t, { busyPolls: 12 });
  await buyer.ask();
  const waited = buyer.pauses.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited > queueIndexMs);
  assert.equal(buyer.rig.reads.length, 1 + Math.floor(waited / queueIndexMs));
});

void test('an index that fails during the wait does not end the question', async (t) => {
  const buyer = await waitingBuyer(t, {
    busyPolls: 4,
    pages: (run) => [
      listing(run),
      () => new Response('{}', { status: 429 }),
      listing(run),
    ],
  });
  assert.equal((await buyer.ask()).result, 'answered');
  assert.equal(buyer.paid(), 1);
});

void test('only a seller that said busy is called busy, not one that could not be reached and then gives no price', async (t) => {
  const pause = async () => undefined;
  const renewal = listingRenewal(
    undefined,
    busyWait(parseBuyerRoutingPolicy(undefined), { pause }),
  );
  let told = 0;
  const turn = (error: Error) =>
    renewal.turn(error, t.signal, {
      sellerBusy: (busy) => void (told += Number(busy)),
    });
  const noPrice = new FreeSelectionFailure({
    ok: false,
    code: BUYER_SELECTION_CODES.NO_OFFER,
  });
  assert.equal(
    await turn(new UnsentSellerBusyError('seller-a', true, true)),
    true,
  );
  assert.equal(await turn(noPrice), true);
  assert.equal(told, 0);
  assert.equal(await turn(new UnsentSellerBusyError('seller-a', true)), true);
  assert.equal(told, 1);
});
