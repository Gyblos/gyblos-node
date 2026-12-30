import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { ROLE_DIRECTORIES } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  historicalSettlement,
} from '@gyblos/payments-upto/batch-session';
import { writePrivateFile } from '@gyblos/runtime/private-file';

import { sessionRig } from './support/batch-session';
import { settlementHistory } from './support/settlement-observation';

void test('a new channel generation under the same journal and terms cannot reuse a listed older signature', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const close = await rig.seller().close();
  const {
    terms,
    buyerOptions: { paths },
  } = rig;
  const first = await settlementHistory(paths, close);
  assert.ok(first);
  const nextPaths = batchSessionPathsIn(
    { GYBLOS_HOME: join(rig.root, 'next') },
    ROLE_DIRECTORIES.buyer,
  );
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    paths: nextPaths,
  });
  t.after(buyer.dispose);
  await buyer.open();
  const channelId = buyer.snapshot().channelId;
  assert.notEqual(channelId, close.channelId);
  const next = await settlementHistory(nextPaths, { ...close, channelId });
  assert.ok(next);
  let reads = 0;
  let rotated = false;
  let prior: string | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    if (method === 'getTransaction' && params[1].encoding === 'base64') {
      if (!rotated) prior = params[0];
      else assert.notEqual(params[0], prior);
      reads++;
    }
    const result = await (rotated ? next : first).fetcher(url, init);
    if (rotated && method === 'getSignaturesForAddress') {
      const response = await result.json();
      response.result.unshift({ signature: prior, err: null });
      return Response.json(response);
    }
    return result;
  });
  const options = { paths, terms, rpcUrl: 'http://127.0.0.1:9' };
  assert.equal(
    (await historicalSettlement(options, close.channelId, t.signal))
      ?.transaction,
    first.closed,
  );
  assert.ok(prior);
  await rig.buyer.dispose();
  await writePrivateFile(
    paths.state,
    await readFile(nextPaths.state, 'utf8'),
    BATCH_SESSION_DEFAULTS.stateBytes,
  );
  rotated = true;
  assert.equal(
    (await historicalSettlement(options, channelId, t.signal))?.transaction,
    next.closed,
  );
  assert.equal(reads, 2);
});

void test('a reader snapshots inherited journal paths and endpoint before the first await', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const close = await rig.seller().close();
  const {
    terms,
    buyerOptions: { paths },
  } = rig;
  const history = await settlementHistory(paths, close);
  assert.ok(history);
  t.mock.method(globalThis, 'fetch', history.fetcher);
  let reads = 0;
  class Location {
    get directory() {
      return paths.directory;
    }
    get lock() {
      return paths.lock;
    }
    get state() {
      reads++;
      return paths.state;
    }
    get scan() {
      return paths.scan;
    }
  }
  let urls = 0;
  const options = {
    terms,
    paths: new Location(),
    get rpcUrl() {
      urls++;
      return 'http://127.0.0.1:9';
    },
  };
  assert.equal(
    (await historicalSettlement(options, close.channelId, t.signal))
      ?.transaction,
    history.closed,
  );
  assert.equal(reads, 1);
  assert.equal(urls, 1);
});
