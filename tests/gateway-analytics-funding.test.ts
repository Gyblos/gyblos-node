import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { createGateway } from '@gyblos/gateway/edge';
import { performanceReport } from '@gyblos/gateway/performance';
import worker from '@gyblos/gateway/worker';
import { EVENT } from '@gyblos/sdk-analytics';

import { asMap, sampleChat, setupConsole } from './support/gateway';
import { webMeasurement } from './support/gateway-journey';
import {
  managedGateway,
  paidInput,
  paidReply,
} from './support/gateway-managed';
import { openGateway } from './support/gateway-open';
import { promotionIssuer } from './support/gateway-promotion-issuer';

void test('shared buyers record funding at admission and distinguish a new welcome grant from a repeat', async (t) => {
  const service = promotionIssuer(t);
  const { buyerNode } = service;
  const model = WELCOME_NODES[0].id;
  const f = await openGateway(t, undefined, '2017-07-10T12:00:00Z');
  const tasks: Promise<unknown>[] = [];
  const app = createGateway({
    waitUntil: (task) => tasks.push(task),
    metrics: { now: Date.now, waitUntil: (task) => tasks.push(task) },
    bridge: async (_, command) =>
      command === 'models'
        ? Response.json({ buyerNode, models: [{ id: model, trial: true }] })
        : Response.json({
            choices: paidReply().choices,
            usage: paidReply().usage,
          }),
    upstream: async () => assert.fail(),
  });
  Object.assign(f.env, {
    ...webMeasurement(),
    SHARED_BUYERS: JSON.stringify([
      { ...f.slot, buyerNode, promotions: [model] },
    ]),
    PROMOTION_SIGNING_KEY: service.signingKey,
    PROMOTION_CREDITS: { fetch: service.fetch },
    INFERENCE_METRICS: '1',
  });
  const alice = await f.join(472);
  const consent = await alice.consoleCall('analytics/consent', {
    enabled: true,
    account: true,
  });
  assert.equal(consent.status, 200);
  const { workspace } = await asMap(await alice.consoleCall('summary'));
  const post = (path: string, body: unknown) =>
    app.request(
      f.env.ORIGIN + '/api/console/' + path,
      {
        method: 'POST',
        headers: {
          origin: f.env.ORIGIN,
          cookie: alice.cookie,
          'x-gyblos-console': '1',
          'x-gyblos-workspace': String(workspace),
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      f.env,
    );
  for (let i = 0; i < 2; i++) {
    const claim = await post('trial', { confirm: true, models: [model] });
    assert.equal(claim.status, 200);
    assert.equal((await asMap(claim)).state, 'granted');
  }
  for (const body of [sampleChat, { ...sampleChat, model }])
    assert.equal((await post('chat', body)).status, 200);
  await Promise.all(tasks);
  f.env.SHARED_BUYERS = JSON.stringify([f.slot]);
  const { recent, performance } = await asMap(
    await alice.consoleCall('summary'),
  );
  assert.ok(Array.isArray(recent));
  assert.deepEqual(recent.map((row) => row.funding).sort(), [
    'free',
    'welcome',
  ]);
  const report = performanceReport.parse(performance);
  assert.equal(report.overall.success, 2);
  for (const label of ['Network · free', 'Network · welcome'])
    assert.equal(
      report.groups.find((row) => row.label === label)?.metrics.success,
      1,
    );
  assert.deepEqual(
    f.db.raw
      .prepare('SELECT kind,total FROM product_activities ORDER BY kind')
      .all()
      .map((row) => [row.kind, row.total]),
    [
      ['claim_existing', 1],
      ['claim_granted', 1],
    ],
  );
  assert.equal(service.credit.dump('credit_grants').length, 1);
});
void test('the open workspace allowlist requires exact GitHub identity and active consent when staging events', async (t) => {
  const f = await openGateway(t);
  const env = Object.assign(f.env, webMeasurement(), {
    ASSETS: { fetch: () => assert.fail() },
    HOSTS: { getByName: () => assert.fail() },
    LOGIN_LIMITER: { limit: async () => ({ success: true }) },
  });
  const a = await f.join(472);
  const b = await f.join(1472);
  const optIn = { enabled: true, account: true };
  assert.equal((await b.consoleCall('analytics/consent', optIn)).status, 403);
  assert.equal((await a.consoleCall('analytics/consent', optIn)).status, 200);
  assert.equal((await a.chat()).status, 200);
  assert.equal((await b.chat()).status, 200);
  const scheduled = () => worker.scheduled({ cron: '*/5 * * * *' }, env);
  const count = () =>
    f.db.raw
      .prepare(
        'SELECT count(*) n FROM product_deliveries WHERE name=? AND sent IS NOT NULL',
      )
      .get(EVENT.EXTERNAL)?.n;
  env.ANALYTICS_ACCOUNTS = '["1472"]';
  await scheduled();
  assert.equal(count(), 0);
  env.ANALYTICS_ACCOUNTS = '["472"]';
  await scheduled();
  await scheduled();
  assert.equal(count(), 1);
  assert.equal(
    f.db.raw
      .prepare('SELECT count(*) n FROM product_paths WHERE network IS NOT NULL')
      .get()?.n,
    1,
  );
});
void test('managed and BYOK operations keep distinct funding across idempotent replays', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.spend();
  const header = { 'idempotency-key': 'funding-test' };
  assert.equal((await f.post(key, paidInput, header)).status, 200);
  assert.equal((await f.post(key, paidInput, header)).status, 409);
  assert.equal(f.calls.length, 1);
  const { recent } = await f.summary();
  assert.ok(Array.isArray(recent));
  assert.deepEqual(
    recent.map((row) => row.funding),
    ['credits'],
  );
  let sent = 0;
  const byok = await setupConsole({
    upstream: async () => {
      sent++;
      return Response.json({
        choices: paidReply().choices,
        usage: paidReply().usage,
      });
    },
  });
  t.after(() => byok.db.raw.close());
  const cookie = await byok.session();
  assert.equal(
    (
      await byok.request(
        '/api/console/connections',
        {
          provider: 'openai',
          model: 'test',
          secret: 'synthetic-provider-secret',
        },
        cookie,
      )
    ).status,
    200,
  );
  const { secret } = await asMap(
    await byok.request(
      '/api/console/keys',
      { name: 'Agent', external: true, limit: 4 },
      cookie,
    ),
  );
  assert.ok(typeof secret === 'string');
  const send = () =>
    byok.app.request(
      byok.env.API_ORIGIN + '/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          ...header,
          authorization: 'Bearer ' + secret,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ...sampleChat, model: 'openai/test' }),
      },
      byok.env,
    );
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 409);
  assert.equal(sent, 1);
  assert.equal(
    (await byok.request('/api/console/chat', sampleChat, cookie)).status,
    200,
  );
  const rows = (
    await asMap(await byok.request('/api/console/summary', undefined, cookie))
  ).recent;
  assert.ok(Array.isArray(rows));
  assert.equal(rows.find((row) => row.provider === 'openai')?.funding, 'byok');
  assert.equal(rows.find((row) => row.provider === 'gyblos')?.funding, null);
});
void test('managed performance uses captured cache reads once even when timing samples disagree', async (t) => {
  const tasks: Promise<unknown>[] = [];
  const f = await managedGateway(
    t,
    async () => {
      const reply = paidReply();
      return Response.json({
        ...reply,
        usage: { ...reply.usage, prompt_tokens_details: { cached_tokens: 5 } },
      });
    },
    { now: Date.now, waitUntil: (task) => tasks.push(task) },
  );
  Object.assign(f.env, { INFERENCE_METRICS: '1' });
  await f.fund();
  const reply = await f.post(await f.spend());
  assert.equal(reply.status, 200);
  const id = reply.headers.get('x-request-id');
  assert.ok(id);
  await Promise.all(tasks);
  f.db.raw.prepare('UPDATE inference_timings SET cached=2 WHERE id=?').run(id);
  f.db.raw.prepare('UPDATE requests SET cached_input=3 WHERE id=?').run(id);
  const { recent, performance } = await f.summary();
  assert.ok(Array.isArray(recent));
  assert.equal(recent[0]?.cachedInputTokens, 5);
  assert.equal(performanceReport.parse(performance).overall.cached, 5);
});
