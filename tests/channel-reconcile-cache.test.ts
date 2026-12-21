import assert from 'node:assert/strict';
import { readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { ROLE_DIRECTORIES } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import {
  batchSessionObserver,
  createBatchBuyer,
  finalizedRequestCharge,
  historicalSettlementReader,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  ensurePrivatePaymentPaths,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { settlementHistory } from './support/settlement-observation';

async function checkpointHistory(t: TestContext) {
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
  let receipts = 0;
  const control = {
    hideOriginal: false,
    showClose: false,
    suspend: false,
    start: batchDeferred<void>(),
    resume: batchDeferred<void>(),
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    if (method === 'getTransaction') {
      if (params[1].encoding === 'base64') {
        if (control.suspend) {
          control.suspend = false;
          control.start.resolve();
          await control.resume.promise;
          return Response.json({ id, jsonrpc: '2.0', result: null });
        }
        if (control.hideOriginal)
          return Response.json({ id, jsonrpc: '2.0', result: null });
      } else receipts++;
    }
    const response = await history.fetcher(url, init);
    if (method !== 'getSignaturesForAddress' || control.showClose)
      return response;
    const data = await response.json();
    data.result.shift();
    return Response.json(data);
  });
  const historical = historicalSettlementReader();
  const options = { terms, paths, rpcUrl: 'http://127.0.0.1:9' };
  return {
    control,
    scan: paths.scan,
    receipts: () => receipts,
    read: () => historical(options, close.channelId, t.signal),
    fresh: () =>
      batchSessionObserver(options).settlement(close.channelId, t.signal),
  };
}

void test('historical cache alone cannot persist a scan checkpoint', async (t) => {
  const { control, read, receipts, scan, fresh } = await checkpointHistory(t);
  control.showClose = true;
  assert.ok(await read());
  control.showClose = false;
  control.hideOriginal = true;
  const before = receipts();
  assert.equal(await read(), undefined);
  assert.ok(receipts() > before);
  await assert.rejects(readFile(scan), { code: 'ENOENT' });
  control.hideOriginal = false;
  assert.equal(await fresh(), undefined);
  assert.ok((await readFile(scan)).length > 0);
});

void test('a rejected checkpoint invalidates the prior proof even when its signature is still listed', async (t) => {
  const { control, read, receipts, scan } = await checkpointHistory(t);
  await read();
  const before = await readFile(scan);
  const count = receipts();
  control.hideOriginal = true;
  await read();
  assert.equal(receipts(), count);
  assert.deepEqual(await readFile(scan), before);
  await rename(scan, scan + '.held');
  await read();
  assert.equal(receipts(), count);
  await assert.rejects(readFile(scan), { code: 'ENOENT' });
});

void test('a concurrent opening check cannot lend evidence to a rejected checkpoint', async (t) => {
  const { control, read, receipts, scan } = await checkpointHistory(t);
  await read();
  const before = await readFile(scan);
  control.suspend = true;
  const pending = read();
  await control.start.promise;
  try {
    await read();
    control.hideOriginal = true;
  } finally {
    control.resume.resolve();
  }
  const count = receipts();
  await pending;
  assert.equal(receipts(), count);
  assert.deepEqual(await readFile(scan), before);
});

void test('request charge reviews reuse an opening only within the same bounded RPC and journal scope', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  const close = await rig.seller().close();
  const {
    terms,
    buyerOptions: { paths },
  } = rig;
  const history = await settlementHistory(paths, close);
  assert.ok(history);
  let reads = 0;
  let listings = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    if (method === 'getTransaction' && params[1].encoding === 'base64') reads++;
    if (method === 'getSignaturesForAddress') listings++;
    return history.fetcher(url, init);
  });
  const review = async (
    index: number,
    journal = paths,
    sellerNodeId = terms.sellerNodeId,
  ) => {
    const result = await finalizedRequestCharge(
      journal,
      'http://127.0.0.1:9/' + index,
      {
        channelId: close.channelId,
        sellerNodeId,
        requestId: rig.request(1).requestId,
        baseAtomic: '0',
      },
      {
        version: BUYER_API.VERSION,
        policyId: 'test',
        model: 'test',
        maxTokens: 1,
        maxAtomic: '100',
        network: terms.network,
        mint: terms.mint,
        payer: terms.buyer,
      },
      t.signal,
    );
    assert.equal(result?.chargeAtomic, '40');
  };
  await review(0);
  await review(0);
  assert.equal(listings, 2);
  assert.equal(reads, 1);
  const count = BATCH_SESSION_DEFAULTS.maxSessions;
  for (let i = 1; i <= count; i++) await review(i);
  assert.equal(reads, count + 1);
  await review(0);
  assert.equal(reads, count + 2);
  const copy = batchSessionPathsIn(
    { GYBLOS_HOME: join(rig.root, 'copy') },
    ROLE_DIRECTORIES.buyer,
  );
  await ensurePrivatePaymentPaths(copy);
  const data = await readFile(paths.state, 'utf8');
  const write = (text: string) =>
    writePrivateFile(copy.state, text, BATCH_SESSION_DEFAULTS.stateBytes);
  await write(data);
  await review(0, copy);
  await review(0, copy);
  assert.equal(reads, count + 3);
  const other = '78'.repeat(32);
  await write(data.replace(terms.sellerNodeId, other));
  await review(0, copy, other);
  assert.equal(reads, count + 4);
  await write(
    data.replace(String(terms.expiresAt), String(terms.expiresAt + 1)),
  );
  await review(0, copy);
  assert.equal(reads, count + 5);
  await review(0);
  assert.equal(reads, count + 5);
});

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
  const review = historicalSettlementReader();
  const options = { paths, terms, rpcUrl: 'http://127.0.0.1:9' };
  assert.equal(
    (await review(options, close.channelId, t.signal))?.transaction,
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
    (await review(options, channelId, t.signal))?.transaction,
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
    (await historicalSettlementReader()(options, close.channelId, t.signal))
      ?.transaction,
    history.closed,
  );
  assert.equal(reads, 1);
  assert.equal(urls, 1);
});
