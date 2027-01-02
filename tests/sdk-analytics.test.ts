import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { build } from 'esbuild';

import {
  createBrowser,
  deliverFacts,
  deliverySummary,
  EVENT,
  parseBatch,
  parseFact,
  parseFacts,
  RESULT,
  VERSION,
} from '@gyblos/sdk-analytics';

const id = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const now = () => 1000;
const login = { provider: 'github' } as const;
void test('delivery summaries require separate participants, valid window evidence and stable operation bounds without leaking identities', async () => {
  const through = 86_400_000;
  const rows = Array.from({ length: 10 }, (_, i) => ({
    owner: id(i),
    name: EVENT.KEY,
    total: 1,
    first: 10,
    last: 10,
    offset: 10,
    low: id(2 * i + 30),
    high: id(2 * i + 30),
    countA: 1,
    countB: 1,
  }));
  const digest = await deliverySummary(rows, through, 10);
  assert.ok(digest);
  assert.equal(digest.people, 10);
  assert.equal(digest.total, 10);
  assert.equal(JSON.stringify(digest).includes(id(1)), false);
  assert.equal(JSON.stringify(digest).includes(id(30)), false);
  const first = rows[0]!;
  const invalid = async (change: object) =>
    assert.equal(
      await deliverySummary(
        [{ ...first, ...change }, ...rows.slice(1)],
        through,
        10,
      ),
      null,
    );
  await invalid({ owner: id(1) });
  await invalid({ first: 0 });
  await invalid({ last: through });
  await invalid({ offset: 11 });
  await invalid({ low: null });
  await invalid({ low: id(91) });
  await invalid({ name: EVENT.VISIT });
  await invalid({ arbitrary: 'secret-canary' });
  assert.equal(await deliverySummary(rows.slice(1), through, 10), null);
  assert.equal(await deliverySummary([...rows, first], through, 10), null);
  assert.equal(await deliverySummary(rows, through - 1, 10), null);
});
void test('disabled and withdrawn consent generate no more ids or sends', async () => {
  let consent = false;
  let calls = 0;
  const ui = createBrowser({
    consent: () => consent,
    id: () => id(++calls),
    now,
    send: async () => {
      calls++;
      return true;
    },
  });
  assert.equal(ui.track(EVENT.LOGIN, login), RESULT.DISABLED);
  assert.equal(calls, 0);
  consent = true;
  assert.equal(ui.track(EVENT.LOGIN, login), RESULT.QUEUED);
  consent = false;
  await ui.flush();
  consent = true;
  await ui.flush();
  assert.equal(calls, 1);
  assert.equal(ui.losses().withdrawn, 1);
});
void test('bounded single flight batches retry identical bytes and reject forged properties', async () => {
  let n = 0;
  const sent: string[] = [];
  const ui = createBrowser({
    consent: () => true,
    id: () => id(++n),
    now,
    send: async (body) => {
      sent.push(body);
      return sent.length > 1;
    },
  });
  const unsafe = { ...login, nested: { secret: 'canary' } };
  assert.equal(ui.track(EVENT.LOGIN, unsafe), RESULT.INVALID);
  for (let i = 0; i < 100; i++)
    assert.equal(ui.track(EVENT.LOGIN, login), RESULT.QUEUED);
  assert.equal(ui.track(EVENT.LOGIN, login), RESULT.FULL);
  await Promise.all([ui.flush(), ui.flush()]);
  assert.equal(sent.length, 6);
  assert.equal(sent[0], sent[1]);
  for (const body of sent) {
    assert.ok(Buffer.byteLength(body) <= 16384);
    assert.ok(!body.includes('canary'));
    const items = parseBatch(body, now());
    assert.equal(items?.length, 20);
    const first = items?.[0];
    for (const change of [
      { version: 2 },
      { owner: id(1) },
      { name: EVENT.SESSION },
      { time: 99999999 },
      { properties: { provider: 'github', headers: 'canary' } },
    ]) {
      assert.equal(
        parseBatch(JSON.stringify([{ ...first, ...change }]), now()),
        null,
      );
    }
    assert.equal(parseBatch(JSON.stringify([first, first]), now()), null);
  }
  assert.equal(parseBatch(' '.repeat(16385), 0), null);
  assert.equal(parseBatch('{', 0), null);
});
void test('delivery failures are bounded, counted and never expose exceptions', async () => {
  let attempts = 0;
  const ui = createBrowser({
    consent: () => true,
    id: () => id(1),
    now,
    send: async () => {
      attempts++;
      throw Error('canary');
    },
  });
  ui.track(EVENT.LOGIN, login);
  await ui.flush();
  assert.equal(attempts, 2);
  assert.equal(ui.losses().failed, 1);
  assert.ok(!JSON.stringify(ui.losses()).includes('canary'));
});
void test('request-local scope and trusted operations survive interleaved delivery', async () => {
  const pairs: string[] = [];
  const batch = (owner: string, operation: string) => [
    { version: VERSION, owner, operation, time: now(), name: EVENT.KEY },
  ];
  const sink = async (body: string) => {
    await Promise.resolve();
    const event = parseFacts(JSON.parse(body))?.[0];
    if (!event) return false;
    pairs.push(event.owner + event.operation);
    return true;
  };
  await Promise.all([
    deliverFacts(batch(id(1), id(3)), sink),
    deliverFacts(batch(id(2), id(4)), sink),
  ]);
  assert.deepEqual(pairs, [id(1) + id(3), id(2) + id(4)]);
  assert.equal(await deliverFacts(batch(id(1), 'canary'), sink), false);
  assert.equal(
    await deliverFacts(batch(id(2), id(1)), () => {
      throw Error('canary');
    }),
    false,
  );
});

void test('browser types exclude trusted facts, unknown names and mismatched properties', () => {
  type Track = Parameters<ReturnType<typeof createBrowser>['track']>;
  type Reject<T> = T extends Track ? false : true;
  const exclusions: [
    Reject<[typeof EVENT.KEY, typeof login]>,
    Reject<['unknown', typeof login]>,
    Reject<[typeof EVENT.COPY, typeof login]>,
  ] = [true, true, true];
  assert.ok(exclusions.every(Boolean));
});
void test('withdrawal aborts an in-flight attempt and cancels retries', async () => {
  const signals: AbortSignal[] = [];
  let attempts = 0;
  const ui = createBrowser({
    consent: () => true,
    now,
    id: () => id(1),
    send: (_, signal) => {
      attempts++;
      signals.push(signal);
      return new Promise<boolean>(() => {});
    },
  });
  ui.track(EVENT.LOGIN, login);
  const done = ui.flush();
  await Promise.resolve();
  const signal = signals[0];
  assert.ok(signal);
  ui.withdraw();
  await done;
  assert.equal(signal.aborted, true);
  assert.equal(attempts, 1);
  assert.equal(ui.losses().withdrawn, 1);
});
void test('a stalled server sink releases the caller and receives cancellation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals: AbortSignal[] = [];
  const done = deliverFacts(
    [
      {
        version: VERSION,
        owner: id(1),
        operation: id(2),
        time: now(),
        name: EVENT.KEY,
      },
    ],
    (_, signal) => {
      signals.push(signal);
      return new Promise<boolean>(() => {});
    },
  );
  await Promise.resolve();
  const signal = signals[0];
  assert.ok(signal);
  t.mock.timers.tick(4000);
  assert.equal(await done, false);
  assert.ok(signal.aborted);
});

void test('a flush requested during delivery drains the next interaction without waiting for a third action', async () => {
  let calls = 0;
  let next = 0;
  const ui = createBrowser({
    consent: () => true,
    id: () => id(++next),
    now,
    send: async () => {
      calls++;
      return true;
    },
  });
  ui.track(EVENT.LOGIN, login);
  const first = ui.flush();
  await Promise.resolve();
  ui.track(EVENT.LOGIN, login);
  await Promise.all([first, ui.flush()]);
  assert.equal(calls, 2);
});
void test('consented console actions accept only catalog dimensions and never expose raw fields', async () => {
  let payload = '';
  const ui = createBrowser({
    consent: () => true,
    id: () => id(44),
    now,
    send: async (body) => {
      payload = body;
      return true;
    },
  });
  assert.equal(ui.track(EVENT.ACTION, { surface: 'visit' }), RESULT.QUEUED);
  const bad = { surface: 'visit', url: 'query-canary' } as const;
  assert.equal(ui.track(EVENT.ACTION, bad), RESULT.INVALID);
  await ui.flush();
  assert.equal(parseBatch(payload, now())?.length, 1);
  assert.ok(!payload.includes('canary'));
});

void test('SDK imports are inert and the browser bundle excludes server delivery', async () => {
  for (const entry of [
    '@gyblos/sdk-analytics/client',
    '@gyblos/sdk-analytics/browser',
    '@gyblos/sdk-analytics',
  ]) {
    const bundle = await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'browser',
      format: 'iife',
      globalName: 'sdk',
      write: false,
      metafile: true,
    });
    const browser = entry.endsWith('/browser');
    const client = entry.endsWith('/client');
    const inputs = Object.keys(bundle.metafile.inputs);
    assert.equal(
      inputs.some((file) => file.endsWith('sdk-analytics/src/index.ts')),
      !browser && !client,
    );
    if (client)
      assert.deepEqual(inputs.map((path) => path.split('/').pop()).sort(), [
        'client.ts',
        'constants.ts',
      ]);
    const code = bundle.outputFiles[0]?.text;
    assert.ok(code);
    const touched: string[] = [];
    const globals = {};
    for (const name of [
      'process',
      'fetch',
      'addEventListener',
      'setTimeout',
      'setInterval',
      'crypto',
      'navigator',
      'localStorage',
      'document',
    ]) {
      Object.defineProperty(globals, name, {
        get() {
          touched.push(name);
        },
      });
    }
    const result: unknown = runInNewContext(
      code +
        '\n[typeof sdk.createBrowser,typeof sdk.deliverFacts,typeof sdk.createLocalMeter].join(",")',
      globals,
    );
    assert.equal(
      result,
      client
        ? 'undefined,undefined,function'
        : browser
          ? 'function,undefined,undefined'
          : 'function,function,undefined',
    );
    assert.deepEqual(touched, []);
  }
});

void test('browser and server accept only canonical references before delivery', async () => {
  const upper = 'ABCDEFAB-1234-4567-8901-ABCDEFABCDEF';
  const base = {
    owner: id(1),
    operation: id(2),
    time: now(),
    name: EVENT.KEY,
    version: VERSION,
  };
  for (const item of [
    { ...base, owner: upper },
    { ...base, operation: upper },
  ]) {
    assert.equal(parseFact(item), null);
    let called = false;
    assert.equal(
      await deliverFacts([base, item], async () => {
        called = true;
        return true;
      }),
      false,
    );
    assert.equal(called, false);
  }
  assert.ok(parseFact({ ...base, operation: upper.toLowerCase() }));
  const ui = createBrowser({
    id: () => upper,
    now,
    consent: () => true,
    send: async () => true,
  });
  assert.equal(ui.track(EVENT.LOGIN, login), RESULT.INVALID);
  assert.equal(
    parseBatch(
      JSON.stringify([
        {
          name: EVENT.LOGIN,
          version: VERSION,
          id: upper,
          time: now(),
          properties: login,
        },
      ]),
      now(),
    ),
    null,
  );
});
