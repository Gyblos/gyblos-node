import assert from 'node:assert/strict';
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { EARNINGS } from '@gyblos/node/constants';
import { openEarnings, readEarnings } from '@gyblos/node/offer-earnings';

import { blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';

void test(
  'private earnings attribute each increment in the seller share to its own interleaved request',
  { timeout: 20000 },
  async (t) => {
    const f = await blockProduct({ maxInFlight: 2 });
    t.after(f.close);
    const net: (bigint | undefined)[] = [];
    f.offers.live.upstream = {
      cacheKey: undefined,
      record: (_usage, revenue) => net.push(revenue),
    };
    f.offers.base.prices.inputAtomicPerMtok = '9000000';
    f.offers.base.prices.outputAtomicPerMtok = '9000000';
    await f.buyer.execute(await f.offers.quote(1), f.offers.input);
    const paused = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const first = f.buyer.execute(
      await f.offers.quote(2),
      f.offers.input,
      t.signal,
      async () => {
        paused.resolve();
        await resume.promise;
      },
    );
    try {
      await Promise.race([paused.promise, first]);
      assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '126');
      await f.buyer.execute(await f.offers.quote(3), f.offers.input, t.signal);
      assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '216');
    } finally {
      resume.resolve();
      await first;
    }
    await f.wire.settled();
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, '270');
    assert.deepEqual(net, [86n, 86n, 87n]);
  },
);

void test('a rejected terminal authorization leaves private earnings unknown', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  const net: (bigint | undefined)[] = [];
  f.offers.live.upstream = {
    cacheKey: undefined,
    record: (_usage, revenue) => net.push(revenue),
  };
  const seller = f.f.seller();
  const accept = seller.acceptBlock.bind(seller);
  t.mock.method(
    seller,
    'acceptBlock',
    async (...args: Parameters<typeof accept>) => {
      if (args[0].terminal) throw new Error('synthetic refusal');
      await accept(...args);
    },
  );
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
  );
  await f.wire.settled();
  assert.deepEqual(net, [undefined]);
});

const DAY = 86_400_000;
const NOW = 20_000 * DAY + 1;
const sample = {
  costPicoUsd: '9007199254740993',
  revenuePicoUsd: '9007199254740992',
  savingsPicoUsd: '-7',
};
async function withFile(run: (path: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-earnings-'));
  try {
    await run(join(root, 'offer-earnings.json'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void test('model earnings keep exact prices across a restart, distinguish missing samples from zero revenue, and roll over at UTC midnight', () =>
  withFile(async (path) => {
    let now = NOW - 7 * DAY;
    const open = () => openEarnings({ path, now: () => now });
    const first = await open();
    first.record('expired-model', sample);
    now += DAY;
    first.record('a', sample);
    await first.close();
    const next = await open();
    now = NOW;
    next.record('a', {
      costPicoUsd: '0',
      revenuePicoUsd: '0',
      savingsPicoUsd: '0',
    });
    next.record('b', undefined);
    next.record('c', sample);
    next.record('c', undefined);
    await next.close();
    const rows = await readEarnings(path, NOW);
    assert.ok(rows);
    assert.deepEqual(
      rows.map((row) => row.modelId),
      ['a', 'b', 'c'],
    );
    assert.deepEqual(rows[0]?.totals, {
      ...sample,
      profitPicoUsd: '-1',
      marginBps: '0',
      loss: true,
    });
    assert.equal(rows[0]?.reported, 2);
    assert.equal(rows[0]?.latest?.revenuePicoUsd, '0');
    assert.equal(rows[0]?.latest?.marginBps, null);
    assert.equal(rows[1]?.totals, null);
    assert.equal(rows[1]?.missing, 1);
    assert.equal(rows[2]?.latest, null);
    assert.equal(rows[2]?.missing, 1);
    assert.equal(rows[2]?.totals?.profitPicoUsd, '-1');
    assert.equal((await readEarnings(path, NOW - DAY))?.length, 1);
    assert.deepEqual(await readEarnings(path, NOW + 7 * DAY), []);
    assert.doesNotMatch(await readFile(path, 'utf8'), /expired-model/);
  }));

void test('concurrent observations stay bounded and content-free, and negative margin keeps its sign', () =>
  withFile(async (path) => {
    const store = await openEarnings({ path, now: () => NOW });
    for (let i = 0; i < 200; i++) {
      store.record('a', {
        costPicoUsd: '7',
        revenuePicoUsd: '3',
        savingsPicoUsd: '-2',
      });
      if (i % 50 === 0) await new Promise((next) => setImmediate(next));
    }
    await store.close();
    assert.deepEqual((await readEarnings(path, NOW))?.[0]?.totals, {
      costPicoUsd: '1400',
      revenuePicoUsd: '600',
      savingsPicoUsd: '-400',
      profitPicoUsd: '-800',
      marginBps: '-13333',
      loss: true,
    });
    const extra = { ...sample, prompt: 'private-canary' };
    const more = await openEarnings({ path, now: () => NOW });
    more.record('a', extra);
    more.record('bad\nmodel', sample);
    more.record('a', { ...sample, savingsPicoUsd: '0'.repeat(1000) });
    for (let i = 0; i < 300; i++) more.record('model-' + i, sample);
    await more.close();
    assert.equal((await readEarnings(path, NOW))?.length, EARNINGS.maxRows);
    assert.ok((await stat(path)).size <= EARNINGS.maxBytes);
    if (process.platform !== 'win32')
      assert.equal((await stat(path)).mode & 0o077, 0);
    assert.doesNotMatch(await readFile(path, 'utf8'), /private-canary|bad/);
    assert.deepEqual(await readdir(dirname(path)), ['offer-earnings.json']);
  }));

void test('unsafe or inconsistent earnings snapshots are never presented as reliable estimates', () =>
  withFile(async (path) => {
    assert.deepEqual(await readEarnings(path, NOW), []);
    const row = {
      day: 20_000,
      modelId: 'a',
      reported: 1,
      missing: 0,
      totals: sample,
      latest: sample,
    };
    const doc = (...days: unknown[]) => JSON.stringify({ version: 1, days });
    for (const content of [
      '{',
      doc(row, row),
      doc({ ...row, modelId: 'bad\u001b[31m' }),
      doc({ ...row, reported: 0 }),
      doc({ ...row, missing: -1 }),
      doc({ ...row, latest: null }),
      doc({ ...row, totals: { ...sample, costPicoUsd: '1' } }),
      doc({ ...row, latest: { ...sample, savingsPicoUsd: '-0' } }),
      doc({ ...row, totals: { ...sample, revenuePicoUsd: '1e5' } }),
      doc({ ...row, totals: { ...sample, revenuePicoUsd: '1'.repeat(200) } }),
      doc({ ...row, secret: 'private-canary' }),
      doc(row) + ' '.repeat(EARNINGS.maxBytes),
    ]) {
      await writeFile(path, content, { mode: 0o600 });
      assert.equal(await readEarnings(path, NOW), undefined);
    }
    if (process.platform === 'win32') return;
    const target = path + '.target';
    await writeFile(target, doc(row), { mode: 0o600 });
    await rm(path);
    await symlink(target, path);
    assert.equal(await readEarnings(path, NOW), undefined);
    const store = await openEarnings({ path, now: () => NOW });
    store.record('b', sample);
    await store.close();
    assert.equal(await readFile(target, 'utf8'), doc(row));
    assert.equal((await readEarnings(path, NOW))?.[0]?.modelId, 'b');
  }));

void test('failed writes, corrupt files and throwing diagnostic sinks cannot fail an answer or leak content', () =>
  withFile(async (path) => {
    const events: unknown[] = [];
    await writeFile(path, 'private-file-canary');
    const recorder = await openEarnings({
      path: join(path, 'private-path-canary'),
      diagnostics: (event) => {
        events.push(event);
        throw Error('private-error-canary');
      },
    });
    for (let i = 0; i < 2; i++) {
      recorder.record('private-model-canary', sample);
      await recorder.close();
    }
    assert.equal(events.length, 2);
    const text = JSON.stringify(events);
    assert.match(text, /SELLER_EARNINGS_READ_FAILED/);
    assert.match(text, /SELLER_EARNINGS_WRITE_FAILED/);
    assert.doesNotMatch(text, /canary|900719925/);
    await writeFile(path, 'private-file-canary', { mode: 0o600 });
    const sampled: unknown[] = [];
    const badClock = await openEarnings({
      path,
      diagnostics: (event) => {
        sampled.push(event);
        throw Error('private-error-canary');
      },
      now: () => {
        throw Error('private-clock-canary');
      },
    });
    badClock.record('private-model-canary', sample);
    badClock.record('private-model-canary', sample);
    await badClock.close();
    assert.equal(sampled.length, 2);
    assert.match(JSON.stringify(sampled), /SELLER_EARNINGS_SAMPLE_FAILED/);
    assert.doesNotMatch(JSON.stringify(sampled), /canary|900719925/);
  }));
