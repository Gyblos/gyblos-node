import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { answeredSellers } from '@gyblos/buyer/known-sellers';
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

void test('questions close in time share one reading of the list', async (t) => {
  const { select, reads, nodeId, pass } = await buyer(t, listed);
  for (let question = 0; question < 5; question++)
    assert.equal((await select()).nodeId, nodeId);
  assert.deepEqual(reads, [FIRST]);
  pass(SHARED_MS);
  await select();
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
  await select();
  const pinned = { route: { pinnedNodeId: chosen.catalog.nodeId } };
  await assert.rejects(select(undefined, pinned));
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
  await assert.rejects(select());
  assert.equal((await select()).nodeId, nodeId);
  assert.deepEqual(reads, [FIRST, FIRST]);
});

void test('a seller gone from a newer reading does not come back from the shared list', async (t) => {
  const staying = await discoveryRun();
  t.after(() => staying.wire.close());
  const { config, home, run } = await buyer(t);
  let page = 0;
  const pages = [listing(run, staying), listing(staying), limited];
  const listings = createSharedListings();
  const find = async (pageSize?: number) => {
    const found = await discoverBuyerSellers(
      {
        ...config,
        sellers: [],
        identity: { rpcUrl: 'https://rpc.test' },
        discovery: { ...config.discovery, open: true },
      },
      home.state,
      {
        fetch: async () => pages[page++]!(),
        now: run.context.now,
        openRelay: 'https://relay.test',
        verifyIdentity: async () => true,
        listings,
        pageSize,
      },
    );
    return found.sellers.map(({ nodeId }) => nodeId).sort();
  };
  const both = [run.catalog.nodeId, staying.catalog.nodeId].sort();
  assert.deepEqual(await find(), both);
  assert.deepEqual(await find(), both);
  assert.equal(page, 1);
  const left = [staying.catalog.nodeId];
  assert.deepEqual(await find(BUYER_DISCOVERY.rereadPageSize), left);
  assert.deepEqual(await find(), left);
  assert.equal(page, 2);
  await assert.rejects(find(BUYER_DISCOVERY.rereadPageSize), rateLimited);
});

void test('a shared list does not count as seeing a seller again', async (t) => {
  const { select, run, nodeId, pass } = await buyer(t, listed);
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
  await select(undefined, known);
  at = 299_000;
  pass(SHARED_MS - 1000);
  await select(undefined, known);
  at = 301_000;
  await manager.execute({ offer });
  assert.equal((await answers.known())[0]?.unseen, true);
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
  const ask = async (
    reread: boolean,
    sellers: Run[],
    ready: Promise<void> = Promise.resolve(),
  ) => {
    const shown: string[] = [];
    await listings.read(
      config,
      reread,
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
