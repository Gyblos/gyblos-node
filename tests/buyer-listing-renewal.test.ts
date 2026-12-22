import assert from 'node:assert/strict';
import test from 'node:test';

import { guardConfirmedListing } from '@gyblos/buyer/confirmed-listing';
import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import {
  executeBuyerFree,
  FreeSelectionFailure,
  type FreeBuyerDependencies,
} from '@gyblos/buyer/free-execution';
import { freeAdmission } from '@gyblos/buyer/free-parallel';
import { UnpricedSellerError } from '@gyblos/buyer/listing-record';
import {
  listingRenewal,
  type ListingRenewal,
} from '@gyblos/buyer/listing-renewal';
import { pinnedSelection } from '@gyblos/buyer/pinned-selection';
import { selectForSettledPartial } from '@gyblos/buyer/quote-selection';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import { TELEMETRY_EVENTS } from '@gyblos/protocol/telemetry';

import { discoveryResponse, discoveryRun } from './support/buyer-discovery';
import { freeSellerFixture } from './support/free-seller';
import { localTelemetry } from './support/local-telemetry';
import {
  empty,
  FIRST,
  listing,
  refusal,
  renewalRig as rig,
  SECOND,
  WAIT_MS,
  type Page,
} from './support/renewal-rig';

const answer = {
  text: 'ok',
  usage: { inputTokens: 1, outputTokens: 1 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};
const FREE_REQUEST = (await freeSellerFixture()).request();

async function freeBuyer(
  select: (renewal: ListingRenewal | undefined) => Promise<{ nodeId: string }>,
) {
  const { input, quote } = await FREE_REQUEST;
  const local = localTelemetry();
  const dependencies: FreeBuyerDependencies = {
    telemetry: {
      ...local,
      buyerNodeId: quote.offer.buyerNodeId,
      selection: input.selection,
    },
    renewal: () => listingRenewal(WAIT_MS),
    select: async (_excluded, _signal, needs) => ({
      nodeId: (await select(needs?.renewal)).nodeId,
      quote,
    }),
    execute: async () => answer,
  };
  return {
    ask: () =>
      executeBuyerFree(
        { messages: input.messages, maxTokens: input.maxTokens },
        dependencies,
      ),
    unserved: () =>
      local.events.filter(({ type }) => type === TELEMETRY_EVENTS.UNSERVED)
        .length,
  };
}

function listingGuard(options: { accept?: boolean; pinned?: boolean } = {}) {
  const recorded: ConfirmedListing[] = [];
  return {
    recorded,
    guard: {
      accept: false,
      pinned: true,
      ...options,
      read: async () => recorded,
      record: async (row: ConfirmedListing) => {
        recorded.push(row);
      },
      held: new Map(),
    },
  };
}

void test('a refused request waits once for the full time, then reads another page size with a short deadline', async () => {
  const signal = new AbortController().signal;
  const renewal = listingRenewal(50);
  assert.equal(await renewal.relist(refusal, signal), false);
  renewal.reading().unlisted();
  assert.equal(await renewal.relist(new Error('busy'), signal), false);
  assert.equal(renewal.defers(refusal), true);
  const started = performance.now();
  assert.equal(await renewal.relist(refusal, signal), true);
  assert.ok(performance.now() - started >= 45);
  const { pageSize, timeoutMs } = renewal.reading() as {
    pageSize?: number;
    timeoutMs?: number;
  };
  assert.equal(pageSize, BUYER_DISCOVERY.rereadPageSize);
  assert.equal(timeoutMs, BUYER_DISCOVERY.rereadTimeoutMs);
  renewal.reading().unlisted();
  assert.equal(await renewal.relist(refusal, signal), false);
});

void test('the wait covers the measured gap many times over and stays short', () => {
  assert.notEqual(BUYER_DISCOVERY.rereadPageSize, BUYER_DISCOVERY.pageSize);
  assert.ok(BUYER_DISCOVERY.renewalWaitMs >= 1000);
  assert.ok(
    BUYER_DISCOVERY.renewalWaitMs + BUYER_DISCOVERY.rereadTimeoutMs <= 5000,
  );
});

void test('a cancelled wait stops the request without another read', async (t) => {
  const host = await rig(t, () => [empty]);
  const caller = new AbortController();
  const renewal = listingRenewal(60_000);
  const { signal } = caller;
  const running = renewal.run(signal, () => host.select(renewal, { signal }));
  setTimeout(() => caller.abort(), 100);
  await assert.rejects(running, { name: 'AbortError' });
  assert.equal(host.reads.length, 1);
  const cancelled = listingRenewal(60_000);
  cancelled.reading().unlisted();
  await assert.rejects(cancelled.relist(refusal, signal), {
    name: 'AbortError',
  });
});

void test('a free question whose only seller is in the gap is answered after one more read and is not counted as unserved', async (t) => {
  const host = await rig(t, (run) => [empty, listing(run)]);
  const buyer = await freeBuyer((renewal) => host.select(renewal));
  assert.equal((await buyer.ask()).text, answer.text);
  assert.deepEqual(host.reads, [FIRST, SECOND]);
  assert.equal(buyer.unserved(), 0);
});

void test('the default free buyer waits out the gap', async (t) => {
  const host = await rig(t, (run) => [empty, listing(run)], undefined, true);
  const { input } = await FREE_REQUEST;
  const { messages, maxTokens } = input;
  const reply = await executeBuyerFree(
    { messages, maxTokens },
    { ...host.freeBuyer(), execute: async () => answer },
  );
  assert.equal(reply.text, answer.text);
  assert.deepEqual(host.reads, [FIRST, SECOND]);
});

void test('a question served by a listed seller reads the index once, even with another configured seller missing', async (t) => {
  const offline = await discoveryRun();
  t.after(() => offline.wire.close());
  for (const sellers of [[], offline.config.sellers]) {
    const host = await rig(
      t,
      (run) => [listing(run)],
      (config) => ({ ...config, sellers: [...config.sellers, ...sellers] }),
    );
    const buyer = await freeBuyer((renewal) => host.select(renewal));
    await buyer.ask();
    assert.deepEqual(host.reads, [FIRST]);
  }
});

void test('a seller still unlisted after the wait is refused once, after exactly one more read', async (t) => {
  const host = await rig(t, () => [empty]);
  const buyer = await freeBuyer((renewal) => host.select(renewal));
  await assert.rejects(buyer.ask());
  assert.deepEqual(host.reads, [FIRST, SECOND]);
  assert.equal(buyer.unserved(), 1);
});

void test('a listed seller that does not fit the request does not hide the one in the gap', async (t) => {
  const paid = await discoveryRun();
  t.after(() => paid.wire.close());
  const host = await rig(
    t,
    (run) => [listing(paid), listing(paid, run)],
    (config) => ({
      ...config,
      sellers: [...paid.config.sellers, ...config.sellers],
    }),
  );
  const renewal = listingRenewal(WAIT_MS);
  const winner = await renewal.run(new AbortController().signal, () =>
    host.select(renewal),
  );
  assert.equal(winner.nodeId, host.run.catalog.nodeId);
  assert.deepEqual(host.reads, [FIRST, SECOND]);
});

void test('a second read that fails, loops or hangs keeps the first refusal', async (t) => {
  const failures: Page[] = [
    () => {
      throw new Error('synthetic index outage');
    },
    () => discoveryResponse([], 'loop'),
    (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason as Error));
      }),
  ];
  for (const failure of failures) {
    const host = await rig(t, () => [empty, failure]);
    const renewal = listingRenewal(WAIT_MS);
    const started = performance.now();
    await assert.rejects(
      renewal.run(new AbortController().signal, () => host.select(renewal)),
      (error) =>
        error instanceof FreeSelectionFailure &&
        error.decision.code === SELLER_SELECTION_CODES.NO_CANDIDATES,
    );
    assert.ok(
      performance.now() - started < BUYER_DISCOVERY.rereadTimeoutMs + 2000,
    );
  }
});

void test('a second read cut short after listing the seller is still refused', async (t) => {
  const host = await rig(t, (run) => [
    empty,
    () => discoveryResponse([run.entry], 'more'),
    () => {
      throw new Error('synthetic index outage');
    },
  ]);
  const renewal = listingRenewal(WAIT_MS);
  await assert.rejects(
    renewal.run(new AbortController().signal, () => host.select(renewal)),
    FreeSelectionFailure,
  );
});

void test('a free request waits for the seller busy with its sibling, not for a missing one', async (t) => {
  const offline = await discoveryRun();
  t.after(() => offline.wire.close());
  const host = await rig(
    t,
    (run) => [listing(run)],
    (config) => ({
      ...config,
      sellers: [...config.sellers, ...offline.config.sellers],
    }),
  );
  const admission = freeAdmission(2, 5000);
  const signal = new AbortController().signal;
  const pick = () => {
    const renewal = listingRenewal(60_000);
    return renewal.run(signal, () =>
      admission.select(new Set(), signal, (excluded) =>
        host.select(renewal, { excluded }),
      ),
    );
  };
  const first = await pick();
  const second = pick();
  setTimeout(() => admission.done(first.nodeId), 50);
  assert.equal((await second).nodeId, first.nodeId);
  assert.ok(host.reads.every((limit) => limit === FIRST));
});

void test('a pinned seller remembered from the index but never paid gets its listed price from one more read', async (t) => {
  const host = await rig(t, (run) => [listing(run), empty, listing(run)]);
  await host.select();
  const { guard, recorded } = listingGuard();
  const renewal = listingRenewal(WAIT_MS);
  await renewal.run(new AbortController().signal, async () =>
    guardConfirmedListing(guard, await host.select(renewal)),
  );
  assert.deepEqual(host.reads, [FIRST, FIRST, SECOND]);
  assert.equal(recorded.length, 1);
});

void test('a pinned seller still unlisted after the second read is refused as unverified', async (t) => {
  const partial: Page = () => discoveryResponse([], 'loop');
  for (const second of [empty, partial]) {
    const host = await rig(t, (run) => [listing(run), empty, second]);
    await host.select();
    const { guard, recorded } = listingGuard();
    const renewal = listingRenewal(WAIT_MS);
    await assert.rejects(
      renewal.run(new AbortController().signal, async () =>
        guardConfirmedListing(guard, await host.select(renewal)),
      ),
      UnpricedSellerError,
    );
    assert.deepEqual(recorded, []);
  }
});

void test('a question on a settled partial channel finds its paid seller after the gap', async (t) => {
  const host = await rig(t, (run) => [empty, empty, listing(run)]);
  const { nodeId } = host.run.catalog;
  const signal = new AbortController().signal;
  const renewal = listingRenewal(WAIT_MS);
  const winner = await renewal.run(signal, () =>
    selectForSettledPartial(
      host.config.request,
      {},
      nodeId,
      new Set(),
      signal,
      (request, route) => host.select(renewal, { request, route }),
    ),
  );
  assert.equal(winner.nodeId, nodeId);
  assert.deepEqual(host.reads, [FIRST, FIRST, SECOND]);
});

void test('a second read that failed is not repeated by the fallback selection', async (t) => {
  const outage: Page = () => {
    throw new Error('synthetic index outage');
  };
  const host = await rig(t, () => [empty, empty, outage]);
  const signal = new AbortController().signal;
  const renewal = listingRenewal(WAIT_MS);
  await assert.rejects(
    renewal.run(signal, () =>
      selectForSettledPartial(
        host.config.request,
        {},
        host.run.catalog.nodeId,
        new Set(),
        signal,
        (request, route) => host.select(renewal, { request, route }),
      ),
    ),
    FreeSelectionFailure,
  );
  assert.deepEqual(host.reads, [FIRST, FIRST, SECOND]);
});

void test('a refusal that will be retried is neither counted nor checked against the channel', async () => {
  const signal = new AbortController().signal;
  let confirmed = 0;
  let refused = 0;
  const renewal = listingRenewal(WAIT_MS);
  renewal.reading().unlisted();
  const select = pinnedSelection(
    async () => {
      confirmed++;
      return { blocker: null, channelRemainingAtomic: null };
    },
    'a'.repeat(64),
    '1000',
    async () => {
      throw new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.PINNED_REJECTED,
      });
    },
    () => (error) => {
      refused++;
      throw error;
    },
    undefined,
    renewal.defers,
  );
  const ask = () => select(new Set(), signal, {} as never);
  await assert.rejects(ask(), FreeSelectionFailure);
  assert.deepEqual({ confirmed, refused }, { confirmed: 0, refused: 0 });
  await renewal.relist(refusal, signal);
  await assert.rejects(ask(), FreeSelectionFailure);
  assert.deepEqual({ confirmed, refused }, { confirmed: 1, refused: 1 });
});
