import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { MERCHANT_PATHS } from '@gyblos/gateway/merchant-transport';
import { performanceReport } from '@gyblos/gateway/performance';

import { batchDeferred } from '../support/batch-deferred';
import { asMap } from '../support/gateway';
import { chatPath, paidInput } from '../support/gateway-managed';
import { merchantFlow } from '../support/gateway-merchant-flow';
import { freshSecret, openGateway } from '../support/gateway-open';
import { connect } from '../support/gateway-recheck';
import { within } from '../support/test-deadline';

const width = 100;
const waves = 10;
const interrupt = 4;
const cancellations = 20;
const timeout = 60_000;

type Gateway = Awaited<ReturnType<typeof openGateway>>;
type Merchant = Awaited<ReturnType<typeof merchantFlow>>;

function usage(index: number) {
  const input = 25;
  const output = 100 + index;
  const cached = index % input;
  const cost = Math.ceil((input * 60_000 + output * 600_000) / 945_000);
  const approved = Math.ceil((input * 62_400 + output * 624_000) / 1_000_000);
  return { input, output, cached, cost, approved };
}

async function engine(req: Request, release: Promise<void>) {
  const id = req.headers.get('x-request-id');
  const body: unknown = await req.json();
  assert.ok(id && record(body) && body.stream && Array.isArray(body.messages));
  const row: unknown = body.messages[0];
  assert.ok(record(row));
  const { input, output, cached } = usage(Number(row.content));
  const encoder = new TextEncoder();
  const event = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  const delta = { content: 'token-' + id };
  const tail = {
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: input + output,
      prompt_tokens_details: { cached_tokens: cached },
    },
  };
  const stream = new ReadableStream<Uint8Array>({
    start(out) {
      out.enqueue(encoder.encode(event({ choices: [{ delta }] })));
    },
    async pull(out) {
      await within(release, timeout);
      out.enqueue(encoder.encode(event(tail) + 'data: [DONE]\n\n'));
      out.close();
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function register(f: Gateway, index: number) {
  const account = await f.join(index + 1, waves, true);
  const initial = 1_000_000 + 10_000 * index;
  const credited = f.db.raw
    .prepare(
      "INSERT INTO credit_ledger (operation,owner,kind,ref,amount,available,held,created) SELECT ?,reference_id,'topup',?,?,?,0,? FROM apikey WHERE id=?",
    )
    .run(
      'topup/' + index,
      String(index),
      initial,
      initial,
      Date.now(),
      account.keyId,
    );
  assert.equal(credited.changes, 1);
  const ask = (wave: number) =>
    f.app.request(
      f.env.API_ORIGIN + chatPath,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + account.secret,
          'Idempotency-Key': 'shared-across-accounts-' + wave,
        },
        body: JSON.stringify({
          ...paidInput,
          stream: true,
          max_tokens: 1024,
          messages: [{ role: 'user', content: String(index) }],
        }),
      },
      f.env,
    );
  const balance = async () => asMap(await account.consoleCall('credits'));
  const summary = async () => asMap(await account.consoleCall('summary'));
  return {
    ask,
    balance,
    summary,
    index,
    initial,
    key: account.keyId,
    ids: new Map<string, boolean>(),
  };
}

type Account = Awaited<ReturnType<typeof register>>;

async function begin(account: Account, wave: number) {
  const response = await account.ask(wave);
  assert.equal(response.status, 200);
  const id = response.headers.get('x-request-id');
  const reader = response.body?.getReader();
  assert.ok(reader && id);
  const { value, done } = await reader.read();
  assert.equal(done, false);
  const first = new TextDecoder().decode(value);
  assert.ok(first.includes('token-' + id));
  assert.doesNotMatch(first, /gyblos_payment|\[DONE\]/);
  const stop = wave === interrupt && account.index < cancellations;
  account.ids.set(id, stop);
  if (stop) await reader.cancel();
  return { reader, id, stop };
}

async function finish({ reader, stop }: Awaited<ReturnType<typeof begin>>) {
  let body = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    body += new TextDecoder().decode(value);
  }
  if (stop) assert.equal(body, '');
  else {
    assert.ok(body.endsWith('data: [DONE]\n\n'));
    assert.doesNotMatch(body, /gyblos_payment|batchId|cumulativeAtomic/);
  }
}

async function recover(
  t: TestContext,
  f: Gateway,
  flow: Merchant,
  stopped: string[],
) {
  assert.equal(stopped.length, cancellations);
  await flow.restart();
  const seller = flow.settings.sellerNodeId;
  const receipts = new Map<string, unknown>();
  for (const requestId of stopped) {
    const reply = await flow
      .service()
      .operator.run('receipt', { seller, requestId }, t.signal);
    assert.equal(reply.status, 200);
    const value = await asMap(reply);
    assert.equal(value.lineId, requestId);
    receipts.set(requestId, value);
  }
  const worker = connect(f, (id, node) => {
    assert.equal(node, seller);
    assert.ok(receipts.has(id));
    return { status: 200, data: receipts.get(id) };
  });
  const now = Date.now() + 120_000;
  const clock = t.mock.method(Date, 'now', () => now);
  try {
    await Promise.all([worker.run(), worker.run()]);
    await worker.run();
    assert.equal(worker.calls.length, cancellations);
  } finally {
    clock.mock.restore();
  }
}

function verifyLedger(f: Gateway) {
  const row = f.db.raw
    .prepare(
      "SELECT COUNT(DISTINCT m.seller) AS sellers, COUNT(DISTINCT m.batch_id) AS batches, COUNT(*) AS lines, SUM(m.approved) AS approved, SUM(m.cost) AS spending, SUM(m.input) AS input, SUM(m.output) AS output, SUM(m.cached_input) AS cached, COUNT(m.cached_input) AS measured FROM managed_calls m JOIN credit_ledger l ON l.ref=m.id AND l.owner=m.owner AND l.kind='capture' AND l.amount=m.cost WHERE m.resolved IS NOT NULL",
    )
    .get();
  assert.deepEqual(
    { ...row },
    {
      sellers: 1,
      batches: 10,
      lines: 1000,
      approved: 95_350,
      spending: 97_000,
      input: 25_000,
      output: 149_500,
      cached: 11_810,
      measured: 980,
    },
  );
}

async function verifyAccount(f: Gateway, account: Account) {
  const { input, output, cached, cost, approved } = usage(account.index);
  const { recent, byKey, performance } = await account.summary();
  const { overall } = performanceReport.parse(performance);
  const { availableMicros, heldMicros, frozen, entries } =
    await account.balance();
  assert.equal(frozen, false);
  assert.equal(heldMicros, 0);
  assert.equal(availableMicros, account.initial - waves * cost);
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
    assert.equal(row.keyId, account.key);
    assert.equal(row.status, stop ? 'cancelled' : 'ok');
    assert.equal(row.costMicros, cost);
    assert.equal(row.heldMicros, 0);
    assert.equal(row.input, input);
    assert.equal(row.output, output);
    assert.equal(row.cachedInputTokens, stop ? null : cached);
    assert.deepEqual(
      entries
        .filter(record)
        .filter((entry) => entry.ref === row.id)
        .map((entry) => [entry.kind, entry.amountMicros]),
      [
        ['capture', cost],
        ['hold', 911],
      ],
    );
  }
  const [metric] = byKey.filter(record);
  assert.ok(metric && byKey.length === 1);
  const successes = account.index < cancellations ? waves - 1 : waves;
  const signed = f.db.raw
    .prepare('SELECT SUM(approved) AS atomic FROM managed_calls WHERE key_id=?')
    .get(account.key);
  assert.equal(signed?.atomic, approved * waves);
  assert.equal(overall.total, waves);
  assert.equal(overall.success, successes);
  assert.equal(overall.cancelled, waves - successes);
  assert.equal(overall.cancelledFirst.samples, waves - successes);
  assert.equal(overall.first.samples, successes);
  assert.equal(overall.beforeOutput, 0);
  assert.equal(overall.review + overall.missing + overall.incomplete, 0);
  assert.equal(overall.cached, cached * successes);
  assert.equal(metric.keyId, account.key);
  assert.equal(metric.total, waves);
  assert.equal(metric.success, successes);
  assert.equal(metric.metered, waves);
  assert.equal(metric.input, input * waves);
  assert.equal(metric.output, output * waves);
  assert.equal(metric.cacheReportedRequests, successes);
  assert.equal(metric.cachedInputTokens, cached * successes);
}

void test(
  'one signed merchant channel reconciles 1,000 requests, 100 GitHub accounts and 20 mid-stream cancellations',
  { timeout: 360_000 },
  async (t) => {
    let ready = batchDeferred<void>();
    let terminal = batchDeferred<void>();
    let admitted = 0;
    const flow = await merchantFlow(t, {
      actualHttp: true,
      capacity: width,
      send: (request) => engine(request, terminal.promise),
    });
    t.after(() => rm(flow.rig.root, { recursive: true, force: true }));
    const seller = flow.settings.sellerNodeId;
    const f = await openGateway(t, async (account, cmd, body, signal) => {
      assert.equal(account.id, 'managed-' + seller);
      assert.equal(cmd, 'chat');
      if (++admitted === width) ready.resolve();
      await within(ready.promise, timeout);
      return flow.service().operator.run(cmd, body, signal);
    });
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
    const accounts = [];
    for (let i = 0; i < width; i++) accounts.push(await register(f, i));
    const charge = accounts.reduce(
      (sum, a) => sum + usage(a.index).approved,
      0,
    );
    const channels = new Set<string>();
    for (let wave = 0; wave < waves; wave++) {
      ready = batchDeferred<void>();
      terminal = batchDeferred<void>();
      admitted = 0;
      const streams = await within(
        Promise.all(accounts.map((a) => begin(a, wave))),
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
      await within(Promise.all(streams.map(finish)), timeout);
      const { buyer, seller: remote } = flow.service().runtime;
      for (const state of [
        buyer.buyer.snapshot(),
        remote.active().snapshot(),
      ]) {
        assert.ok(state.channelId);
        channels.add(state.channelId);
        assert.equal(state.cumulativeAtomic, String((wave + 1) * charge));
        assert.equal(state.reservedAtomic, '0');
      }
      if (wave === interrupt) {
        const pending = streams.filter((s) => s.stop).map((s) => s.id);
        assert.equal(
          f.db.raw
            .prepare(
              'SELECT count(*) AS n FROM managed_calls WHERE resolved IS NULL',
            )
            .get()?.n,
          cancellations,
        );
        await recover(t, f, flow, pending);
        for (const [i, a] of accounts.entries()) {
          const replay = await a.ask(wave);
          assert.equal(replay.status, 409);
          assert.equal(replay.headers.get('x-request-id'), streams[i]?.id);
        }
      }
    }
    for (const account of accounts) await verifyAccount(f, account);
    verifyLedger(f);
    assert.equal(channels.size, 1);
    assert.equal(flow.calls.length, 1000);
    assert.equal(new Set(flow.calls).size, 1000);
    assert.deepEqual(
      new Set(flow.calls),
      new Set(accounts.flatMap((a) => [...a.ids.keys()])),
    );
    assert.deepEqual(flow.rig.calls, ['deposit']);
    assert.equal(
      flow.paths.filter((path) => path === MERCHANT_PATHS.APPROVE).length,
      waves,
    );
    const row = f.db.raw
      .prepare(
        "SELECT count(DISTINCT owner) AS owners, count(DISTINCT key_id) AS keys, count(*) AS total, sum(status='ok') AS ok, sum(status='cancelled') AS stopped FROM requests",
      )
      .get();
    assert.deepEqual(
      { ...row },
      { owners: 100, keys: 100, total: 1000, ok: 980, stopped: 20 },
    );
    const final = await flow.service().operator.closeChannel();
    assert.equal(final.chargedAtomic, String(charge * waves));
    assert.equal(
      final.refundedAtomic,
      String(Number(maxBatchAtomic) - charge * waves),
    );
  },
);
