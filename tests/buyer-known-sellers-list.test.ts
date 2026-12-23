import assert from 'node:assert/strict';
import test from 'node:test';

import { connectFreeControl } from '@gyblos/buyer/control';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { answeredSellers } from '@gyblos/buyer/known-sellers';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import type { LocalSellerStats } from '@gyblos/buyer/selection-stats';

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
    discovery: { ...host.config.discovery, open: true },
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
  assert.deepEqual((await ask(open, empty)).reads, [FIRST]);
});
