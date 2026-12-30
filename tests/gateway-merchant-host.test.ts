import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { runMerchantHost } from '@gyblos/gateway/merchant-host';
import { openMerchantJournal } from '@gyblos/gateway/merchant-journal';

import { offer } from './support/gateway-merchant-flow';
import { managedRig, pair } from './support/gateway-merchant-runtime';

const merchantToken = 'merchant-canary-'.repeat(3);
const bridgeToken = 'bridge-canary-'.repeat(3);
const engine = {
  endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  upstreamModel: 'qwen3:0.6b',
  apiKey: 'engine-canary',
};
async function fixture(t: TestContext) {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('unexpected network operation'),
  );
  const rig = await managedRig();
  await rig.dispose();
  rig.time(Date.now());
  rig.terms.expiresAt = rig.now() + 3_600_000;
  const base = {
    GATEWAY_MERCHANT_HOME: rig.root,
    GATEWAY_MERCHANT_TOKEN: merchantToken,
    GATEWAY_MERCHANT_TERMS: JSON.stringify(rig.terms),
    GATEWAY_MERCHANT_OFFER: JSON.stringify(offer),
  };
  const buyer = {
    ...base,
    GATEWAY_MERCHANT_ROLE: 'buyer',
    GATEWAY_MERCHANT_ORIGIN: 'https://seller.example.test',
    GATEWAY_TOKEN: bridgeToken,
    GATEWAY_ORIGIN: 'https://worker.example.test',
  };
  const seller = {
    ...base,
    GATEWAY_MERCHANT_ROLE: 'seller',
    GATEWAY_MERCHANT_ENGINE: JSON.stringify(engine),
    GATEWAY_MERCHANT_PORT: '3232',
  };
  return { buyer, seller, rig };
}
type Ports = NonNullable<Parameters<typeof runMerchantHost>[3]>;
async function resources(t: TestContext, role: 'buyer' | 'seller') {
  const settings = await fixture(t);
  const peers = await pair(settings.rig);
  t.after(() => peers[role === 'seller' ? 'buyer' : 'seller'].dispose());
  const runtime = peers[role];
  const journalPath = join(settings.rig.root, 'batches.sqlite');
  const events: string[] = [];
  const ports: Ports = {
    runtime: async (env) => {
      events.push('runtime');
      assert.equal(env.GATEWAY_MERCHANT_ROLE, role);
      assert.equal(env.GATEWAY_MERCHANT_HOME, settings.rig.root);
      assert.ok(!JSON.stringify(env).includes('canary'));
      return {
        ...runtime,
        journalPath,
        async dispose() {
          events.push('dispose');
          await runtime.dispose();
        },
      };
    },
    journal(options) {
      events.push('journal');
      assert.deepEqual(options, {
        path: journalPath,
        role,
        buyerNodeId: runtime.terms.buyerNodeId,
        sellerNodeId: runtime.terms.sellerNodeId,
      });
      const journal = openMerchantJournal(options);
      return {
        ...journal,
        close() {
          events.push('journal-close');
          journal.close();
        },
      };
    },
    bridge: async () => assert.fail('unexpected bridge'),
    listen: async () => assert.fail('unexpected listener'),
    handler: () => assert.fail('unexpected handler'),
    operator: () => assert.fail('unexpected operator'),
  };
  return { ...settings, events, ports };
}
const configError = { message: 'configuration_error' };
void test('merchant preflight rejects mixed roles, secrets, invalid terms and transport before any runtime access', async (t) => {
  const { buyer, seller, rig } = await fixture(t);
  const signal = new AbortController().signal;
  let touched = false;
  const ports: Ports = {
    runtime: async () => {
      touched = true;
      throw Error('runtime touched');
    },
  };
  for (const bad of [
    { ...buyer, GATEWAY_MANAGED_CAPACITY: '2' },
    { ...buyer, GATEWAY_MERCHANT_ROLE: 'other' },
    { ...buyer, GATEWAY_ACCOUNT: 'managed-override' },
    { ...buyer, GATEWAY_MERCHANT_HOME: 'relative' },
    { ...buyer, GYBLOS_HOME: rig.root },
    { ...buyer, GATEWAY_MERCHANT_TERMS: 'terms-canary' },
    {
      ...buyer,
      GATEWAY_MERCHANT_OFFER: JSON.stringify({ ...offer, capacity: 0 }),
    },
    {
      ...buyer,
      GATEWAY_MERCHANT_OFFER: JSON.stringify({
        ...offer,
        maxBatchAtomic: '1000001',
      }),
    },
    { ...buyer, GATEWAY_MERCHANT_ENGINE: seller.GATEWAY_MERCHANT_ENGINE },
    { ...buyer, GATEWAY_MERCHANT_PORT: '3131' },
    { ...buyer, GATEWAY_TOKEN: merchantToken },
    { ...buyer, GATEWAY_TOKEN: 'short' },
    { ...buyer, GATEWAY_ORIGIN: 'https://worker.example.test/path' },
    { ...buyer, GATEWAY_ORIGIN: buyer.GATEWAY_MERCHANT_ORIGIN },
    { ...buyer, GATEWAY_MERCHANT_ORIGIN: 'http://merchant.example.test' },
    { ...seller, GATEWAY_MERCHANT_TOKEN: 'secret-canary' },
    { ...seller, GATEWAY_TOKEN: bridgeToken },
    { ...seller, GATEWAY_MERCHANT_ORIGIN: buyer.GATEWAY_MERCHANT_ORIGIN },
    { ...seller, GATEWAY_MERCHANT_PORT: '0' },
    { ...seller, GATEWAY_MERCHANT_PORT: '1e2' },
    { ...seller, GATEWAY_MERCHANT_PORT: '65536' },
    {
      ...seller,
      GATEWAY_MERCHANT_ENGINE: JSON.stringify({
        ...engine,
        apiKey: merchantToken,
      }),
    },
    {
      ...seller,
      GATEWAY_MERCHANT_ENGINE: JSON.stringify({ ...engine, model: 'other' }),
    },
    {
      ...seller,
      GATEWAY_MERCHANT_ENGINE: JSON.stringify({
        ...engine,
        maxConcurrentRequests: 1,
      }),
    },
    {
      ...seller,
      GATEWAY_MERCHANT_ENGINE: JSON.stringify({
        ...engine,
        endpoint: 'http://seller.example.test/v1/chat/completions',
      }),
    },
  ])
    await assert.rejects(runMerchantHost(bad, [], signal, ports), configError);
  await assert.rejects(
    runMerchantHost(seller, ['close', 'other'], signal, ports),
    configError,
  );
  await assert.rejects(
    runMerchantHost(buyer, ['open'], signal, ports),
    configError,
  );
  await assert.rejects(
    runMerchantHost(buyer, ['close', 'other'], signal, ports),
    configError,
  );
  assert.equal(touched, false);
});
void test('the buyer recovers before the bridge, advertises the seller capacity and drains without closing the channel', async (t) => {
  const { buyer, events, ports, rig } = await resources(t, 'buyer');
  const signal = new AbortController().signal;
  await runMerchantHost(buyer, [], signal, {
    ...ports,
    operator(input) {
      assert.deepEqual(input.offer, offer);
      return {
        async run() {
          await setImmediate();
          events.push('reply');
          return Response.json({});
        },
        async recover() {
          events.push('recover');
        },
        async drain() {
          events.push('drain');
        },
        async closeChannel() {
          return assert.fail('unexpected settlement');
        },
      };
    },
    async bridge(settings, run, active) {
      events.push('bridge');
      void run('chat', {}, active);
      assert.equal(active, signal);
      assert.deepEqual(settings, {
        origin: buyer.GATEWAY_ORIGIN,
        token: buyer.GATEWAY_TOKEN,
        account: 'managed-' + rig.terms.sellerNodeId,
        capacity: offer.capacity,
      });
    },
  });
  assert.deepEqual(events, [
    'runtime',
    'journal',
    'recover',
    'bridge',
    'reply',
    'drain',
    'journal-close',
    'dispose',
  ]);
  assert.deepEqual(rig.calls, []);
});
void test('buyer close runs only the explicit settlement path without attaching to the worker', async (t) => {
  const { buyer, events, ports, rig } = await resources(t, 'buyer');
  await runMerchantHost(
    { ...buyer, GATEWAY_TOKEN: undefined, GATEWAY_ORIGIN: undefined },
    ['close'],
    new AbortController().signal,
    {
      ...ports,
      operator: () => ({
        async run() {
          return assert.fail('unexpected request');
        },
        async recover() {
          events.push('recover');
        },
        async drain() {
          events.push('drain');
        },
        async closeChannel() {
          events.push('close');
          return {
            channelId: 'fixture',
            transaction: 'fixture',
            chargedAtomic: '0',
            refundedAtomic: '0',
          };
        },
      }),
    },
  );
  assert.deepEqual(events, [
    'runtime',
    'journal',
    'close',
    'drain',
    'journal-close',
    'dispose',
  ]);
  assert.deepEqual(rig.calls, []);
});
void test('seller shutdown stops admission and drains outstanding writes before journal and runtime', async (t) => {
  const { seller, events, ports, rig } = await resources(t, 'seller');
  const stop = new AbortController();
  const handler = Object.assign(
    async () => {
      await setImmediate();
      events.push('reply');
      return Response.json({});
    },
    {
      async drain() {
        events.push('drain');
      },
    },
  );
  await runMerchantHost(seller, [], stop.signal, {
    ...ports,
    handler(settings) {
      assert.deepEqual(settings.offer, offer);
      assert.ok(settings.engine.execute);
      return handler;
    },
    async listen(settings, receive) {
      assert.equal(settings.port, 3232);
      assert.equal(settings.token, merchantToken);
      void receive(new Request('https://merchant.example.test'));
      events.push('listen');
      stop.abort();
      return {
        port: settings.port,
        async close() {
          events.push('stop');
        },
      };
    },
  });
  assert.deepEqual(events, [
    'runtime',
    'journal',
    'listen',
    'stop',
    'reply',
    'drain',
    'journal-close',
    'dispose',
  ]);
  assert.deepEqual(rig.calls, []);
});
void test('startup refusal releases acquired resources without masking the original error', async (t) => {
  const { buyer, events, ports } = await resources(t, 'buyer');
  const issue = Error('synthetic refusal');
  await assert.rejects(
    runMerchantHost(buyer, [], new AbortController().signal, {
      ...ports,
      operator() {
        throw issue;
      },
    }),
    (error) => error === issue,
  );
  assert.deepEqual(events, ['runtime', 'journal', 'journal-close', 'dispose']);
});
void test('merchant CLI emits only catalog diagnostics when startup values are malformed', async (t) => {
  const { seller, rig } = await fixture(t);
  const output = spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      fileURLToPath(
        new URL('../apps/gateway/src/host/merchant.ts', import.meta.url),
      ),
    ],
    {
      cwd: rig.root,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        PATH: process.env.PATH,
        GYBLOS_HOME: join(rig.root, 'personal'),
        GYBLOS_LAB_HOME: join(rig.root, 'lab'),
        ...seller,
        GATEWAY_MERCHANT_PORT: 'invalid-canary',
      },
    },
  );
  assert.equal(output.status, 1);
  assert.equal(output.stdout, '');
  assert.match(output.stderr, /GATEWAY_FAILURE/);
  assert.doesNotMatch(output.stderr, /canary/);
  assert.ok(!output.stderr.includes(rig.root));
});
void test('a failed merchant drain is reported separately while preserving the listener failure', async (t) => {
  const { seller, events, ports } = await resources(t, 'seller');
  const reports: string[] = [];
  t.mock.method(process.stderr, 'write', (value: unknown) => {
    reports.push(String(value));
    return true;
  });
  const primary = Error('primary-canary');
  const handler = Object.assign(async () => Response.json({}), {
    async drain() {
      events.push('drain');
      throw Error('drain-canary');
    },
  });
  await assert.rejects(
    runMerchantHost(seller, [], new AbortController().signal, {
      ...ports,
      handler: () => handler,
      async listen() {
        throw primary;
      },
    }),
    (error) => error === primary,
  );
  assert.deepEqual(events, [
    'runtime',
    'journal',
    'drain',
    'journal-close',
    'dispose',
  ]);
  assert.match(reports.join(''), /GATEWAY_FAILURE/);
  assert.doesNotMatch(reports.join(''), /canary/);
});
