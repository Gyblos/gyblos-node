import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { MERCHANT_PATHS } from '@gyblos/gateway/merchant-transport';
import { performanceReport } from '@gyblos/gateway/performance';
import worker from '@gyblos/gateway/worker';

import { batchDeferred } from '../support/batch-deferred';
import { asMap } from '../support/gateway';
import { chatPath, paidInput } from '../support/gateway-managed';
import { connections } from '../support/gateway-merchant-checkout';
import { freshSecret, openGateway } from '../support/gateway-open';
import { sweep } from '../support/gateway-recheck';
import { within } from '../support/test-deadline';
import { benchmarkMessages, modelId } from './channel-qwen-engine';
import { ScaleDelivery, scaleEngine } from './gateway-scale-engine';
import { analyticsFor } from './gateway-scale-metrics';
import {
  controlledStream,
  pricedUsage,
  reportUsage,
  sampleUsage,
  scaleTotals,
  type Priced,
} from './gateway-scale-usage';
import { scaleMerchant } from './gateway-scale-validator';

const profile = process.env.GYBLOS_LAB_SCALE_ENGINE;
const real = profile === 'llama.cpp';
const maxTokens = real ? 8 : 1024;
const width = 100;
const waves = 10;
const interrupt = 4;
const cancellations = 20;
const timeout = 60_000;

type Gateway = Awaited<ReturnType<typeof openGateway>>;
type Send = (request: Request) => Promise<Response>;

async function register(f: Gateway, index: number, send: Send) {
  const account = await f.join(index + 1, waves, true);
  const order = crypto.randomUUID();
  const cents = 100 + index;
  const initial = cents * 10_000;
  const db = f.db.raw;
  db.prepare(
    "INSERT INTO credit_orders (id,owner,method,cents,created) SELECT ?,reference_id,'card',?,? FROM apikey WHERE id=?",
  ).run(order, cents, Date.now(), account.keyId);
  const credited = db
    .prepare(
      "INSERT INTO credit_ledger (operation,owner,kind,ref,proof,amount,available,held,created) SELECT 'topup/'||id,owner,'topup',id,'fixture/'||id,cents*10000,cents*10000,0,? FROM credit_orders WHERE id=?",
    )
    .run(Date.now(), order);
  assert.equal(credited.changes, 1);
  const consent = async () => {
    const response = await account.consoleCall('analytics/consent', {
      enabled: true,
      account: true,
    });
    assert.equal(response.status, 200);
    assert.equal((await asMap(response)).account, true);
  };
  const ask = (wave: number) =>
    send(
      new Request(f.env.API_ORIGIN + chatPath, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + account.secret,
          'Idempotency-Key': 'shared-across-accounts-' + wave,
        },
        body: JSON.stringify({
          ...paidInput,
          stream: true,
          max_tokens: maxTokens,
          messages: real
            ? benchmarkMessages
            : [{ role: 'user', content: String(index) }],
        }),
      }),
    );
  const balance = async () => asMap(await account.consoleCall('credits'));
  const summary = async () => asMap(await account.consoleCall('summary'));
  return {
    ask,
    consent,
    balance,
    summary,
    index,
    initial,
    key: account.keyId,
    ids: new Map<string, boolean>(),
  };
}

type Account = Awaited<ReturnType<typeof register>>;

async function begin(
  account: Account,
  wave: number,
  firstChunks?: Map<string, string>,
) {
  const response = await account.ask(wave);
  assert.equal(response.status, 200);
  const id = response.headers.get('x-request-id');
  const reader = response.body?.getReader();
  assert.ok(reader && id);
  const delivery = new ScaleDelivery();
  while (!delivery.prefix) {
    const { value, done } = await reader.read();
    assert.equal(done, false);
    delivery.add(value);
  }
  const first = firstChunks ? firstChunks.get(id) : 'token-' + id;
  assert.ok(delivery.prefix === first, 'Unexpected initial delta');
  const stop = wave === interrupt && account.index < cancellations;
  account.ids.set(id, stop);
  if (stop) await reader.cancel();
  return { reader, id, stop, index: account.index, delivery };
}

type Stream = Awaited<ReturnType<typeof begin>>;

async function finish(
  { reader, stop, id, delivery }: Stream,
  observations?: ReadonlyMap<string, { text: string }>,
) {
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    assert.equal(stop, false);
    delivery.add(value);
  }
  if (!stop)
    delivery.verify(observations ? observations.get(id)?.text : 'token-' + id);
}

async function verifyAccount(
  f: Gateway,
  account: Account,
  charges: Map<string, Priced>,
) {
  const rows = [...account.ids.keys()].map((id) => charges.get(id)!);
  const totals = scaleTotals(rows);
  const delivered = scaleTotals(rows, false);
  const { recent, byKey, performance } = await account.summary();
  const { overall } = performanceReport.parse(performance);
  const { availableMicros, heldMicros, frozen, entries } =
    await account.balance();
  assert.equal(frozen, false);
  assert.equal(heldMicros, 0);
  assert.equal(availableMicros, account.initial - totals.spending);
  assert.ok(
    Array.isArray(recent) && Array.isArray(byKey) && Array.isArray(entries),
  );
  assert.equal(account.ids.size, waves);
  assert.equal(entries.length, 1 + waves * 2);
  assert.deepEqual(
    new Set(recent.filter(record).map((row) => row.id)),
    new Set(account.ids.keys()),
  );
  for (const row of recent.filter(record)) {
    assert.ok(typeof row.id === 'string');
    const stop = account.ids.get(row.id);
    const { input, output, cached, cost } = charges.get(row.id)!;
    assert.equal(row.keyId, account.key);
    assert.equal(row.status, stop ? 'cancelled' : 'ok');
    assert.equal(row.costMicros, cost);
    assert.equal(row.heldMicros, 0);
    assert.equal(row.input, input);
    assert.equal(row.output, output);
    assert.equal(row.cachedInputTokens, cached);
    assert.deepEqual(
      entries
        .filter(record)
        .filter((entry) => entry.ref === row.id)
        .map((entry) => [entry.kind, entry.amountMicros]),
      [
        ['capture', cost],
        ['hold', Math.ceil((4096 * 60_000 + maxTokens * 600_000) / 945_000)],
      ],
    );
  }
  const [metric] = byKey.filter(record);
  assert.ok(metric && byKey.length === 1);
  const successes = account.index < cancellations ? waves - 1 : waves;
  const signed = f.db.raw
    .prepare('SELECT SUM(approved) AS atomic FROM managed_calls WHERE key_id=?')
    .get(account.key);
  assert.equal(signed?.atomic, totals.approved);
  assert.equal(overall.total, waves);
  assert.equal(overall.success, successes);
  assert.equal(overall.cancelled, waves - successes);
  assert.equal(overall.cancelledFirst.samples, waves - successes);
  assert.equal(overall.first.samples, successes);
  assert.equal(overall.beforeOutput, 0);
  assert.equal(overall.review + overall.missing + overall.incomplete, 0);
  assert.equal(overall.cached, delivered.cached);
  assert.equal(metric.keyId, account.key);
  assert.equal(metric.total, waves);
  assert.equal(metric.success, successes);
  assert.equal(metric.metered, waves);
  assert.equal(metric.input, totals.input);
  assert.equal(metric.output, totals.output);
  assert.equal(metric.cacheReportedRequests, totals.measured);
  assert.equal(metric.cachedInputTokens, totals.cached);
}

void test(
  'one signed merchant channel reconciles 1,000 requests, 100 GitHub accounts and 20 mid-stream cancellations',
  { timeout: 360_000 },
  async (t) => {
    assert.ok(
      profile === undefined || real,
      'GYBLOS_LAB_SCALE_ENGINE must be llama.cpp when configured',
    );
    const live = real ? await scaleEngine(t, 360_000) : undefined;
    let ready = batchDeferred<void>();
    let terminal = batchDeferred<void>();
    let admitted = 0;
    const channel = await scaleMerchant(t, {
      actualHttp: true,
      capacity: width,
      ...(live && { upstreamModel: modelId }),
      send: (request) =>
        live
          ? live.send(request, terminal.promise)
          : controlledStream(request, terminal.promise, timeout),
    });
    const { flow } = channel;
    const seller = flow.settings.sellerNodeId;
    const f = await openGateway(t);
    const { HOSTS, commands, cancelled, receipts } = connections(
      flow,
      async () => {
        if (++admitted === width) ready.resolve();
        await within(ready.promise, timeout);
      },
    );
    const { capacity, maxBatchAtomic, ...price } = flow.terms;
    assert.equal(maxBatchAtomic, '1000000');
    const members = Array.from({ length: width }, (_, i) => ({
      login: 'member-' + i,
      id: String(i + 1),
      managedOnly: true,
    }));
    Object.assign(f.env, {
      OPEN_SIGNUP: '0',
      ACCOUNTS: JSON.stringify(members),
      SHARED_BUYERS: '[]',
      CREDITS_ENABLED: '1',
      TOPUPS_ENABLED: '1',
      MANAGED_BUYERS: JSON.stringify([
        {
          seller,
          secret: freshSecret(),
          transport: 'https',
          capacity,
          models: [{ ...price, alias: 'first' }],
        },
      ]),
    });
    assert.equal(f.env.STRIPE_ENABLED, '0');
    const analytics = await analyticsFor(
      t,
      f,
      seller,
      members.map((m) => m.id),
    );
    const bindings = {
      ...f.env,
      HOSTS,
      ASSETS: { fetch: async () => assert.fail('asset') },
      LOGIN_LIMITER: { limit: async () => assert.fail('login') },
    };
    const recheck = () => worker.scheduled({ cron: sweep }, bindings);
    const jobs: Promise<unknown>[] = [];
    const send = (request: Request) =>
      worker.fetch(request, bindings, {
        props: {},
        passThroughOnException: () => assert.fail('passthrough'),
        waitUntil: (job) => jobs.push(job),
      });
    const accounts = [];
    for (let i = 0; i < width; i++) accounts.push(await register(f, i, send));
    await channel.next();
    for (const account of accounts) await account.consent();
    await analytics.prime();
    await channel.next();
    const charges = new Map<string, Priced>();
    let charge = 0;
    const channels = new Set<string>();
    for (let wave = 0; wave < waves; wave++) {
      ready = batchDeferred<void>();
      terminal = batchDeferred<void>();
      admitted = 0;
      const streams: Stream[] = await within(
        Promise.all(accounts.map((a) => begin(a, wave, live?.first))),
        timeout,
      )
        .then((pending) => {
          const held = f.db.raw
            .prepare(
              "SELECT COUNT(*) AS calls, COUNT(DISTINCT m.owner) AS owners, SUM(r.status='cancelled') AS stopped FROM managed_calls m JOIN requests r ON r.id=m.id JOIN credit_ledger l ON l.ref=m.id AND l.owner=m.owner AND l.kind='hold' AND l.amount=m.ceiling WHERE m.resolved IS NULL AND m.approved IS NULL",
            )
            .get();
          assert.deepEqual(
            { ...held },
            {
              calls: width,
              owners: width,
              stopped: wave === interrupt ? cancellations : 0,
            },
          );
          return pending;
        })
        .finally(() => {
          ready.resolve();
          terminal.resolve();
        });
      const finished = streams.map((s) => finish(s, live?.observations));
      await within(Promise.all(finished), timeout);
      while (jobs.length) await Promise.all(jobs.splice(0));
      await channel.next();
      for (const { id, index, stop } of streams) {
        const observed = live ? live.observations.get(id) : sampleUsage(index);
        assert.ok(observed && observed.output <= maxTokens && !charges.has(id));
        const row = pricedUsage(observed, stop);
        charges.set(id, row);
        charge += row.approved;
      }
      const { buyer, seller: remote } = flow.service().runtime;
      for (const state of [
        buyer.buyer.snapshot(),
        remote.active().snapshot(),
      ]) {
        assert.ok(state.channelId);
        channels.add(state.channelId);
        assert.equal(state.cumulativeAtomic, String(charge));
        assert.equal(state.reservedAtomic, '0');
      }
      if (wave === interrupt) {
        const stopped = new Set(streams.filter((s) => s.stop).map((s) => s.id));
        assert.equal(stopped.size, cancellations);
        assert.deepEqual(cancelled, stopped);
        assert.equal(
          f.db.raw
            .prepare(
              'SELECT count(*) AS n FROM managed_calls WHERE resolved IS NULL',
            )
            .get()?.n,
          cancellations,
        );
        await flow.restart();
        await channel.awaitReview();
        await Promise.all([recheck(), recheck()]);
        await recheck();
        assert.equal(receipts.length, cancellations);
        assert.deepEqual(new Set(receipts), stopped);
        for (const [i, a] of accounts.entries()) {
          const replay = await a.ask(wave);
          assert.equal(replay.status, 409);
          assert.equal(replay.headers.get('x-request-id'), streams[i]?.id);
        }
      }
    }
    assert.equal(charges.size, width * waves);
    if (live) assert.equal(live.observations.size, charges.size);
    for (const account of accounts) await verifyAccount(f, account, charges);
    assert.equal(commands.filter((command) => command === 'chat').length, 1000);
    assert.equal(channels.size, 1);
    assert.equal(flow.calls.length, 1000);
    assert.equal(new Set(flow.calls).size, 1000);
    assert.deepEqual(
      new Set(flow.calls),
      new Set(accounts.flatMap((a) => [...a.ids.keys()])),
    );
    const [channelId] = channels;
    assert.ok(channelId);
    await channel.verifyOpen(channelId);
    assert.equal(
      flow.paths.filter((path) => path === MERCHANT_PATHS.APPROVE).length,
      waves,
    );
    const final = await flow.service().operator.closeChannel();
    assert.equal(final.channelId, channelId);
    assert.ok(final.transaction && !final.unproven && !final.refundLost);
    assert.equal(final.chargedAtomic, String(charge));
    assert.equal(final.refundedAtomic, String(Number(maxBatchAtomic) - charge));
    await channel.verifyClose(
      channelId,
      BigInt(final.chargedAtomic),
      BigInt(final.refundedAtomic),
    );
    const totals = reportUsage(t, profile, charges);
    await channel.report(() => analytics.verify(totals));
  },
);
