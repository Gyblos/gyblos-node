import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  BUYER_DISCOVERY,
  ERROR_DIAGNOSTICS,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { connectFreeControl } from '@gyblos/buyer/control';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { answeredSellers } from '@gyblos/buyer/known-sellers';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import type { LocalSellerStats } from '@gyblos/buyer/selection-stats';
import type { SellerFailureReporter } from '@gyblos/buyer/seller-failures';
import { BUYER_TRANSPORT } from '@gyblos/config/network';

import { memoryEndpoint } from './support/memory-endpoint';
import {
  empty,
  FIRST,
  listing,
  renewalRig,
  SECOND,
  type Config,
} from './support/renewal-rig';

const MINUTE_MS = 60_000;
const HANGING_MS = 30_000;
const RELAY = 'https://relay.test';

void test('a configured seller whose remembered records are current is used as before while the public list does not show it', async (t) => {
  const host = await renewalRig(t, () => []);
  const { owner, nodeId } = host.run.catalog;
  const find = (page: typeof empty) =>
    discoverBuyerSellers(host.config, host.home.state, {
      fetch: async () => page(),
      now: host.run.context.now,
      known: async () => [
        {
          owner,
          nodeId,
          selection: host.config.request.selection,
          answeredAt: 0,
        },
      ],
    });
  await find(listing(host.run));
  const found = await find(empty);
  assert.deepEqual(
    found.sellers.map((seller) => seller.nodeId),
    [nodeId],
  );
  assert.equal(found.unlisted, undefined);
});

void test('a configured seller used only because it just answered keeps its channel until the public list shows it', async (t) => {
  let shown = empty;
  const host = await renewalRig(t, () => [() => shown()]);
  const { owner, nodeId } = host.run.catalog;
  const { selection } = host.config.request;
  let at = 0;
  let usable = [nodeId];
  const answers = answeredSellers(
    async () => usable,
    () => at,
  );
  const offer = { owner, nodeId, selection };
  const answered = answers.recording({
    execute: async (_quote: { offer: typeof offer }) => {},
  });
  await answers.known(new Set([nodeId]));
  await answered.execute({ offer });
  const winner = () => host.select(undefined, { known: answers.known });
  for (let minute = 0; minute < 12; minute++) {
    assert.equal((await winner()).unlisted, true);
    at += MINUTE_MS;
    await answered.execute({ offer });
  }
  usable = [];
  assert.equal((await winner()).unlisted, true);
  usable = [nodeId];
  await answers
    .watching<{ onSellerFailure?: SellerFailureReporter }>({})
    .onSellerFailure?.({
      nodeId,
      phase: SELLER_FAILURE_PHASES.CONNECT,
      code: ERROR_DIAGNOSTICS.TIMEOUT,
    });
  assert.equal((await winner()).unlisted, true);
  at += 2 * MINUTE_MS;
  assert.equal((await winner()).unlisted, true);
  shown = listing(host.run);
  assert.equal((await winner()).unlisted, undefined);
  shown = empty;
  assert.equal((await winner()).unlisted, undefined);
});

void test('an unlisted seller that cannot be reached is not set aside for when it is listed again', async (t) => {
  const host = await renewalRig(t, () => []);
  const { nodeId } = host.run.catalog;
  const { buyer } = host.run.request.params;
  const endpoint = memoryEndpoint(host.run);
  const stats = new Map<string, LocalSellerStats>();
  const ask = (unlisted: boolean, reachable: boolean) =>
    selectVerifiedBuyerQuote(
      { ...host.config, ...(unlisted && { unlisted: new Set([nodeId]) }) },
      {
        buyer,
        stats,
        now: host.run.context.now,
        connect: async (seller) => {
          if (!reachable) throw new Error('Synthetic unreachable seller');
          return connectFreeControl(
            seller,
            { endpoint, relayOnly: false, buyer },
            host.run.context.now,
          );
        },
      },
    );
  assert.equal((await ask(true, false)).ok, false);
  assert.equal(stats.get(nodeId)?.cooldownUntil ?? null, null);
  assert.equal((await ask(false, true)).ok, true);
  assert.equal((await ask(false, false)).ok, false);
  assert.ok(stats.get(nodeId)?.cooldownUntil);
});

void test('a known seller not seen on the public list for five minutes makes the buyer read it once more, a second later', async (t) => {
  let pages = [empty];
  const host = await renewalRig(t, () => []);
  const { owner, nodeId } = host.run.catalog;
  const { selection } = host.config.request;
  let at = 0;
  const answers = answeredSellers(
    async () => [nodeId],
    () => at,
  );
  const answered = { owner, nodeId, selection };
  const manager = answers.recording({
    execute: async (_quote: { offer: typeof answered }) => {},
  });
  const talk = async (minutes: number) => {
    for (let minute = 0; minute < minutes; minute++) {
      at += MINUTE_MS;
      await manager.execute({ offer: answered });
    }
  };
  const open: Config = {
    ...host.config,
    sellers: [],
    identity: { rpcUrl: 'https://rpc.test' },
    discovery: {
      ...host.config.discovery,
      open: true,
      transport: BUYER_TRANSPORT.AUTO,
    },
  };
  const ask = async (
    config: Config & { excluded?: ReadonlySet<string> } = open,
    ...shown: typeof pages
  ) => {
    pages = shown;
    const reads: (string | null)[] = [];
    const found = await discoverBuyerSellers(config, host.home.state, {
      fetch: async (url) => {
        reads.push(new URL(String(url)).searchParams.get('limit'));
        return pages[Math.min(reads.length, pages.length) - 1]!();
      },
      now: host.run.context.now,
      openRelay: RELAY,
      verifyIdentity: async () => true,
      known: answers.known,
      excluded: config.excluded,
    });
    return {
      reads,
      candidates: found.sellers.length,
      unlisted: found.unlisted?.size ?? 0,
    };
  };
  await ask(open, listing(host.run));
  await talk(4);
  const kept = { candidates: 1, unlisted: 1 };
  assert.deepEqual(await ask(open, empty), { reads: [FIRST], ...kept });
  await talk(1);
  const free = { ...open, request: { ...open.request, maxAtomic: '0' } };
  assert.deepEqual((await ask(free, empty)).reads, [FIRST]);
  const tried = { ...open, excluded: new Set([nodeId]) };
  assert.deepEqual((await ask(tried, empty)).reads, [FIRST]);
  const failing = () => new Response(null, { status: 503 });
  assert.deepEqual(await ask(open, empty, failing), {
    reads: [FIRST, SECOND],
    ...kept,
  });
  assert.deepEqual(await ask(open, empty, listing(host.run)), {
    reads: [FIRST, SECOND],
    candidates: 1,
    unlisted: 0,
  });
  await talk(4);
  assert.deepEqual(await ask(open, empty), { reads: [FIRST], ...kept });
  await talk(5);
  assert.deepEqual(await ask(open, empty), {
    reads: [FIRST, SECOND],
    ...kept,
  });
  await talk(1);
  const gone = { reads: [FIRST, SECOND], candidates: 0, unlisted: 0 };
  assert.deepEqual(await ask(open, empty), gone);
  assert.deepEqual(await ask(open, empty, listing(host.run)), {
    ...gone,
    candidates: 1,
  });
});

void test('the second read never costs the question the candidates it has', async (t) => {
  const host = await renewalRig(t, () => []);
  const { catalog } = host.run;
  const open: Config = {
    ...host.config,
    sellers: [],
    identity: { rpcUrl: 'https://rpc.test' },
    discovery: { ...host.config.discovery, open: true },
  };
  const reads = async (firstMs: number) => {
    let count = 0;
    const renewal = listingRenewal();
    const found = await discoverBuyerSellers(open, host.home.state, {
      fetch: async (_url, init) => {
        count++;
        if (count % 2 === 0)
          return delay(HANGING_MS, empty(), {
            signal: init?.signal ?? undefined,
          });
        await delay(firstMs);
        return listing(host.run)();
      },
      now: host.run.context.now,
      openRelay: RELAY,
      verifyIdentity: async () => true,
      known: async () => [
        {
          owner: catalog.owner,
          nodeId: 'ab'.repeat(32),
          selection: open.request.selection,
          answeredAt: 0,
          unseen: true,
        },
      ],
      ...renewal.reading(),
    });
    assert.ok(found.sellers.some(({ nodeId }) => nodeId === catalog.nodeId));
    return count;
  };
  const [hanging, slow] = await Promise.all([
    reads(0),
    reads(BUYER_DISCOVERY.rereadTimeoutMs + 100),
  ]);
  assert.equal(hanging, 2);
  assert.equal(slow, 1);
});

void test('one question waits for the second read once', () => {
  const renewal = listingRenewal();
  assert.equal(renewal.reading().lookAgain(), true);
  assert.equal(renewal.reading().lookAgain(), false);
});
