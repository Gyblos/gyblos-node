import assert from 'node:assert/strict';
import { readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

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
import { batchRecoveryRig } from './support/batch-recovery';
import { sessionRig } from './support/batch-session';
import { settlementHistory } from './support/settlement-observation';
import { withRpc } from './support/unsent-opening';

void test('historical cache alone cannot persist a scan checkpoint', async (t) => {
  const { options, financial, local, read } = await batchRecoveryRig(t);
  const observer = batchSessionObserver({ ...options, terms: financial.terms });
  const { channelId } = await read();
  await observer.bound(channelId, t.signal);
  local.hideOriginal(true);
  let receipts = 0;
  local.beforeReceiptRead(async () => {
    receipts++;
  });
  assert.equal(
    await observer.historicalSettlement(channelId, t.signal),
    undefined,
  );
  assert.ok(receipts > 0);
  await assert.rejects(readFile(options.paths.scan), { code: 'ENOENT' });
  local.hideOriginal(false);
  assert.equal(await observer.settlement(channelId, t.signal), undefined);
  assert.ok((await readFile(options.paths.scan)).length > 0);
});

void test('a rejected checkpoint invalidates the prior proof even when its signature is still listed', async (t) => {
  const { options, financial, local, read } = await batchRecoveryRig(t);
  const observer = batchSessionObserver({ ...options, terms: financial.terms });
  const { channelId } = await read();
  await observer.settlement(channelId, t.signal);
  const before = await readFile(options.paths.scan);
  local.hideOriginal(true);
  let receipts = 0;
  local.beforeReceiptRead(async () => {
    receipts++;
  });
  await observer.historicalSettlement(channelId, t.signal);
  assert.equal(receipts, 0);
  assert.deepEqual(await readFile(options.paths.scan), before);
  await rename(options.paths.scan, options.paths.scan + '.held');
  await observer.historicalSettlement(channelId, t.signal);
  assert.equal(receipts, 0);
  await assert.rejects(readFile(options.paths.scan), { code: 'ENOENT' });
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
    'buyer',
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

void test('a concurrent opening check cannot lend evidence to a rejected checkpoint', async (t) => {
  const { options, local, financial, read } = await batchRecoveryRig(t);
  const { channelId } = await read();
  const start = batchDeferred<void>();
  const resume = batchDeferred<void>();
  let suspend = false;
  const rpc = withRpc(local.rpc, {
    getTransaction: (...args: Parameters<typeof local.rpc.getTransaction>) => ({
      send: async () => {
        if (suspend && args[1].encoding === 'base64') {
          suspend = false;
          start.resolve();
          await resume.promise;
          return null;
        }
        return local.rpc.getTransaction(...args).send();
      },
    }),
  });
  const observer = batchSessionObserver({
    ...options,
    terms: financial.terms,
    rpc,
  });
  await observer.settlement(channelId, t.signal);
  const before = await readFile(options.paths.scan);
  let receipts = 0;
  local.beforeReceiptRead(async () => {
    receipts++;
  });
  suspend = true;
  const pending = observer.historicalSettlement(channelId, t.signal);
  await start.promise;
  try {
    await observer.bound(channelId, t.signal);
    local.hideOriginal(true);
  } finally {
    resume.resolve();
  }
  await pending;
  assert.equal(receipts, 0);
  assert.deepEqual(await readFile(options.paths.scan), before);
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
    'buyer',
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
  const observer = batchSessionObserver({
    terms,
    paths: new Location(),
    get rpcUrl() {
      urls++;
      return 'http://127.0.0.1:9';
    },
  });
  assert.equal(
    (await observer.historicalSettlement(close.channelId, t.signal))
      ?.transaction,
    history.closed,
  );
  assert.equal(reads, 1);
  assert.equal(urls, 1);
});
