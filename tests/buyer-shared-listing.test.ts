import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { answeredSellers } from '@gyblos/buyer/known-sellers';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { createSharedListings } from '@gyblos/buyer/shared-listing';
import { DISCOVERY_ERROR_CODES } from '@gyblos/discovery-http/constants';

import { batchDeferred } from './support/batch-deferred';
import { discoveryRun } from './support/buyer-discovery';
import {
  empty,
  FIRST,
  listing,
  passingClock,
  renewalRig,
  SHARED_MS,
  WAIT_MS,
  type Page,
  type Run,
} from './support/renewal-rig';

const PRESENCE_MS = 90_000;
const limited: Page = () => new Response(null, { status: 429 });
const rateLimited = { code: DISCOVERY_ERROR_CODES.RATE_LIMITED };

async function buyer(t: TestContext, ...pages: ((run: Run) => Page)[]) {
  const pass = passingClock(t);
  const rig = await renewalRig(t, (run) => pages.map((page) => page(run)));
  return {
    ...rig,
    nodeId: rig.run.catalog.nodeId,
    pass,
  };
}
const listed = (run: Run) => listing(run);
const nobody = () => empty;
const refused = () => limited;

void test('questions asked together share one reading, and one that waits reads again after ten seconds', async (t) => {
  const { select, reads, nodeId, pass } = await buyer(t, listed);
  const together = [listingRenewal(), listingRenewal(), listingRenewal()];
  for (const question of [...together, ...together])
    assert.equal((await select(question)).nodeId, nodeId);
  assert.deepEqual(reads, [FIRST]);
  pass(SHARED_MS);
  await select(together[0]);
  assert.deepEqual(reads, [FIRST, FIRST]);
});

void test('a limit on reading the list does not stop a buyer that read it moments ago', async (t) => {
  const { select, reads, nodeId, pass } = await buyer(t, listed, refused);
  await select();
  pass(SHARED_MS);
  for (let question = 0; question < 5; question++)
    assert.equal((await select()).nodeId, nodeId);
  assert.deepEqual(reads, [FIRST, FIRST]);
  pass(PRESENCE_MS);
  await assert.rejects(select(), rateLimited);
});

void test('ten seconds after a refusal the list is asked for again, and the new one wins', async (t) => {
  const { find, both, left, page, pass } = await openBuyer(
    t,
    (run, staying) => [listing(run, staying), limited, listing(staying)],
  );
  const ask = () => find(performance.now());
  assert.deepEqual(await ask(), both);
  assert.deepEqual(await ask(), both);
  assert.deepEqual(await ask(), both);
  assert.equal(page(), 2);
  pass(SHARED_MS);
  assert.deepEqual(await ask(), left);
  assert.deepEqual(await ask(), left);
  assert.equal(page(), 4);
});

void test('a selection that is not part of a question always reads the list', async (t) => {
  const { select, reads } = await buyer(t, listed);
  await select();
  await select();
  assert.deepEqual(reads, [FIRST, FIRST]);
});

void test('a limit on reading the list is still an error for a buyer that never read it', async (t) => {
  const { select } = await buyer(t, refused);
  await assert.rejects(select(), rateLimited);
});

void test('a seller chosen by hand that the shared list lacks is looked for in a new reading', async (t) => {
  const chosen = await discoveryRun();
  t.after(() => chosen.wire.close());
  const { select, reads } = await buyer(
    t,
    listed,
    (run) => listing(run, chosen),
    refused,
  );
  const asked = listingRenewal(WAIT_MS);
  await select();
  const pinned = { route: { pinnedNodeId: chosen.catalog.nodeId } };
  await assert.rejects(select(asked, pinned));
  assert.deepEqual(reads, [FIRST, FIRST]);
});

void test('a limit on reading the list never says that a seller chosen by hand is not on it', async (t) => {
  const { select } = await buyer(t, listed, refused);
  await select();
  await assert.rejects(
    select(undefined, { route: { pinnedNodeId: 'ab'.repeat(32) } }),
    rateLimited,
  );
});

void test('a list without sellers is never shared', async (t) => {
  const { select, reads, nodeId } = await buyer(t, nobody, listed);
  const asked = listingRenewal();
  await assert.rejects(select());
  assert.equal((await select(asked)).nodeId, nodeId);
  assert.deepEqual(reads, [FIRST, FIRST]);
});

async function openBuyer(
  t: TestContext,
  pages: (run: Run, staying: Run) => Page[],
) {
  const staying = await discoveryRun();
  t.after(() => staying.wire.close());
  const { config, home, run, pass } = await buyer(t);
  let page = 0;
  const queue = pages(run, staying);
  const listings = createSharedListings();
  const find = async (askedAt: number, pageSize?: number) => {
    const found = await discoverBuyerSellers(
      {
        ...config,
        sellers: [],
        identity: { rpcUrl: 'https://rpc.test' },
        discovery: { ...config.discovery, open: true },
      },
      home.state,
      {
        fetch: async () => queue[Math.min(page++, queue.length - 1)]!(),
        now: run.context.now,
        openRelay: 'https://relay.test',
        verifyIdentity: async () => true,
        listings,
        askedAt,
        pageSize,
      },
    );
    return found.sellers.map(({ nodeId }) => nodeId).sort();
  };
  const left = [staying.catalog.nodeId];
  const both = [run.catalog.nodeId, ...left].sort();
  return { find, both, left, pass, page: () => page };
}

void test('a question never sees a seller that left the list before it was asked', async (t) => {
  const { find, both, left, page } = await openBuyer(t, (run, staying) => [
    listing(run, staying),
    listing(staying),
  ]);
  assert.deepEqual(await find(performance.now()), both);
  assert.deepEqual(await find(performance.now()), left);
  assert.equal(page(), 2);
});

void test('a seller gone from a newer reading does not come back from the shared list', async (t) => {
  const { find, both, left, page } = await openBuyer(t, (run, staying) => [
    listing(run, staying),
    listing(staying),
    limited,
  ]);
  const asked = performance.now();
  assert.deepEqual(await find(asked), both);
  assert.deepEqual(await find(asked), both);
  assert.equal(page(), 1);
  assert.deepEqual(await find(asked, BUYER_DISCOVERY.rereadPageSize), left);
  assert.deepEqual(await find(asked), left);
  assert.equal(page(), 2);
  await assert.rejects(
    find(asked, BUYER_DISCOVERY.rereadPageSize),
    rateLimited,
  );
});

void test('a shared list does not count as seeing a seller again', async (t) => {
  const { select, reads, run, nodeId, pass } = await buyer(t, listed);
  const { owner } = run.catalog;
  const selection = run.config.request.selection;
  let at = 0;
  const answers = answeredSellers(
    async () => [nodeId],
    () => at,
  );
  const known = { known: answers.known };
  const offer = { owner, nodeId, selection };
  const manager = answers.recording({
    execute: async (_quote: { offer: typeof offer }) => {},
  });
  const asked = listingRenewal();
  await select(undefined, known);
  at = 299_000;
  pass(SHARED_MS - 1000);
  await select(asked, known);
  assert.deepEqual(reads, [FIRST]);
  at = 301_000;
  await manager.execute({ offer });
  assert.equal((await answers.known())[0]?.unseen, true);
});

async function paidSeller(t: TestContext, ...pages: Page[]) {
  const { config, home, run } = await buyer(t);
  const { owner, nodeId } = run.catalog;
  const { selection } = config.request;
  const listings = createSharedListings();
  const askedAt = performance.now();
  const answers = answeredSellers(async () => [nodeId]);
  await answers.known(new Set([nodeId]));
  const offer = { owner, nodeId, selection };
  const manager = answers.recording({
    execute: async (_quote: { offer: typeof offer }) => {},
  });
  await manager.execute({ offer });
  let page = 0;
  assert.ok(run.known.presence);
  const { expiresAt } = run.known.presence;
  return (leftMs: number, pinnedNodeId?: string) =>
    discoverBuyerSellers(
      {
        ...config,
        sellers: [],
        pinnedNodeId,
        identity: { rpcUrl: 'https://rpc.test' },
        discovery: { ...config.discovery, open: true },
      },
      home.state,
      {
        fetch: async () => (pages[page++] ?? listing(run))(),
        now: () => expiresAt - leftMs,
        openRelay: 'https://relay.test',
        verifyIdentity: async () => true,
        listings,
        askedAt,
        known: answers.known,
      },
    );
}

void test('a paid seller whose entry expires in the shared list stays a candidate', async (t) => {
  const find = await paidSeller(t);
  assert.equal((await find(5000)).sellers.length, 1);
  const found = await find(-1000);
  assert.equal(found.sellers.length, 1);
  assert.equal(found.unlisted?.size, 1);
});

void test('a limit on reading the list is an error when the entry of the seller chosen by hand has expired', async (t) => {
  const host = await discoveryRun();
  t.after(() => host.wire.close());
  const find = await paidSeller(t, listing(host), limited);
  const { nodeId } = host.catalog;
  assert.equal((await find(5000, nodeId)).sellers.length, 1);
  await assert.rejects(find(-1000, nodeId), rateLimited);
});

void test('any other failure of the list is still an error', async (t) => {
  const { select, pass } = await buyer(
    t,
    listed,
    () => () => new Response(null, { status: 503 }),
  );
  await select();
  pass(SHARED_MS);
  await assert.rejects(select(), {
    code: DISCOVERY_ERROR_CODES.UNAVAILABLE,
  });
});

void test('a reading that ends late does not replace a newer one', async (t) => {
  const staying = await discoveryRun();
  t.after(() => staying.wire.close());
  const { config, run } = await buyer(t);
  const known = ({ known: { catalog, presence } }: Run) => {
    assert.ok(presence);
    return { catalog, presence, withdrawal: null };
  };
  const listings = createSharedListings();
  const askedAt = performance.now();
  const ask = async (
    reread: boolean,
    sellers: Run[],
    ready: Promise<void> = Promise.resolve(),
  ) => {
    const shown: string[] = [];
    await listings.read(
      config,
      { reread, at: run.context.now, askedAt },
      async (visit) => {
        await ready;
        await visit(sellers.map(known));
        return { complete: true, fetched: true };
      },
      async (entries) => {
        shown.push(...entries.map(({ catalog }) => catalog.nodeId));
      },
    );
    return shown;
  };
  for (const newer of [[staying], []]) {
    const late = batchDeferred<void>();
    const slow = ask(true, [run], late.promise);
    await delay(WAIT_MS);
    await ask(true, newer);
    late.resolve();
    await slow;
    assert.deepEqual(
      await ask(false, [staying]),
      [staying].map(({ catalog }) => catalog.nodeId),
    );
  }
});
