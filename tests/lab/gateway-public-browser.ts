import assert from 'node:assert/strict';
import { mkdtempDisposable, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { record } from '@gyblos/gateway/contract';
import { usage, type Counts } from '@gyblos/gateway/usage';

import { listing } from '../support/gateway-managed';
import { modelId } from './channel-qwen-engine';
import { browser, type BrowserActor } from './gateway-browser-fixture';
import { ollamaPool } from './gateway-ollama-host';
import { beginText, object } from './gateway-workerd-client';
import { api, migrate, startWorker } from './gateway-workerd-runtime';
import { stageKey } from './managed-channel-console';

async function profiles(root: string) {
  return (await readdir(root)).filter((name) => name.startsWith('browser-'))
    .length;
}

for (const fail of [false, true])
  void test(
    'an interrupted managed console rehearsal revokes its key and removes its profile on ' +
      (fail ? 'error' : 'return'),
    async () => {
      await using dir = await mkdtempDisposable(
        pathJoin(tmpdir(), 'key-cleanup-'),
      );
      const id = 857;
      const site = await startWorker(dir.path, {
        invitees: [id],
        buyers: [listing()],
      });
      try {
        await migrate(site.edge, 'gateway', 'DB');
        const interrupted = new Error('interrupted rehearsal');
        let key: Awaited<ReturnType<typeof stageKey>> | undefined;
        const visit = browser(dir.path, site, id, async (page) => {
          key = await stageKey(page, site.edge, id);
          assert.equal(await profiles(dir.path), 1);
          if (fail) throw interrupted;
        });
        if (fail) await assert.rejects(visit, (error) => error === interrupted);
        else await visit;
        assert.ok(key);
        const denied = await key.models();
        assert.equal(denied.status, 401);
        await denied.body?.cancel();
        assert.equal(
          await profiles(dir.path),
          0,
          'browser profile survived browser shutdown',
        );
        site.github.check();
      } finally {
        await site.edge.dispose();
      }
    },
  );

type Pool = Awaited<ReturnType<typeof ollamaPool>>;
type Expected = { id: string; counts?: Counts; playground?: boolean };

async function both<T>(a: Promise<T>, b: Promise<T>) {
  const settled = await Promise.allSettled([a, b]);
  return settled.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

async function join(page: BrowserActor, id: number) {
  const started = performance.now();
  await page.click('Continue with GitHub');
  const before = await page.workspace();
  assert.equal(before.workspace, 'public-' + id);
  assert.equal(before.shared, true);
  assert.equal(before.creditsEnabled, false);
  assert.equal(before.promotions, undefined);
  assert.ok(Array.isArray(before.recent) && !before.recent.length);
  assert.ok(Array.isArray(before.keys) && !before.keys.length);
  assert.equal(page.seen.authorizations, 1);
  const expected: Expected[] = [];
  return { page, started, expected };
}
type Member = Awaited<ReturnType<typeof join>>;

async function createKey(pool: Pool, { page, expected }: Member) {
  await page.view('keys');
  await page.click('Create API key');
  await page.input('#key-name', page.name);
  await page.input('#key-limit', '10');
  await page.click('Create key');
  await page.target(
    'one-time key display',
    "!!document.querySelector('.secret code')",
  );
  const key = page.seen.key;
  assert.ok(key);
  await page.click('Done');
  const { keys } = await page.refresh();
  assert.ok(Array.isArray(keys) && keys.length === 1);
  const [policy] = keys.filter(record);
  assert.equal(policy?.id, key.keyId);
  assert.equal(policy?.daily, 10);
  assert.ok(!policy?.managed && !policy?.external && !policy?.revoked);
  const headers = {
    authorization: 'Bearer ' + key.secret,
    'content-type': 'application/json',
  };
  const models = () => pool.edge.dispatchFetch(api + 'models', { headers });
  const listed = await object(await models());
  assert.equal(listed.connected, true);
  assert.ok(Array.isArray(listed.data));
  assert.deepEqual(
    listed.data.filter(record).map(({ id, funding }) => [id, funding]),
    [[modelId, 'free']],
  );
  const ask = async () => {
    const response = await pool.edge.dispatchFetch(api + 'chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: 'user', content: 'Say yes.' }],
        max_tokens: 8,
      }),
    });
    const request = response.headers.get('x-request-id');
    const result = await object(response);
    const counts = usage(result);
    assert.ok(request && counts && counts.input > 0 && counts.output > 0);
    assert.ok(Array.isArray(result.choices) && result.choices.length === 1);
    assert.deepEqual(counts, pool.measured.at(-1));
    expected.push({ id: request, counts });
  };
  const revoke = async () => {
    await page.view('keys');
    await page.click('Revoke ' + page.name);
    await page.click('Revoke key');
    await page.target(
      'revoked key',
      '!document.querySelector(\'[aria-label="Revoke ' +
        page.name +
        '"]\') && !document.querySelector(\'[role="alertdialog"]\')',
    );
    assert.equal(page.seen.revoked, true);
    const denied = await models();
    assert.equal(denied.status, 401);
    await denied.body?.cancel();
  };
  return { key, page, models, expected, ask, revoke };
}
type Owner = Awaited<ReturnType<typeof createKey>>;

const completedReply = `(()=>{
  const pane=document.querySelector('[aria-label="Conversation"]');
  const content=pane?.querySelector('article:nth-of-type(2) > div:last-child');
  const usage=pane?.querySelector('[role="status"]');
  const visible=node=>node?.checkVisibility({visibilityProperty:true,opacityProperty:true});
  return !!(visible(content) && content.innerText.trim() &&
    visible(usage) && usage.innerText.endsWith('output tokens') &&
    !document.querySelector('form [role="alert"],[aria-label="Stop response"]'));
})()`;

async function rejectIncomplete(page: BrowserActor) {
  const results = await page.run(`(()=>{
    const complete=()=>${completedReply};
    const pane=document.querySelector('[aria-label="Conversation"]');
    const content=pane.querySelector('article:nth-of-type(2) > div:last-child');
    const status=pane.querySelector('[role="status"]');
    const alert=document.createElement('span');
    alert.setAttribute('role','alert');
    content.style.visibility='hidden';
    const hidden=complete();
    content.style.removeProperty('visibility');
    status.removeAttribute('role');
    const partial=complete();
    status.setAttribute('role','status');
    document.querySelector('textarea').form.append(alert);
    const failed=complete();
    alert.remove();
    return {hidden,partial,failed,restored:complete()};
  })()`);
  assert.deepEqual(results, {
    hidden: false,
    partial: false,
    failed: false,
    restored: true,
  });
}

async function play(pool: Pool, user: Member) {
  const { page, expected } = user;
  assert.ok(!page.seen.key, 'Playground must work before creating a key');
  await page.click('Open Playground');
  await page.input('textarea', 'Reply with just the number 1.');
  await page.click('Send message');
  await page.target('completed Playground message', completedReply);
  const id = page.seen.playground;
  const counts = pool.measured.at(-1);
  assert.ok(id && counts && counts.output > 0);
  expected.push({ id, counts, playground: true });
}

async function checkActivity(user: Owner) {
  const { page, expected, key } = user;
  const { recent, byKey } = await page.refresh();
  assert.ok(Array.isArray(recent) && Array.isArray(byKey));
  const rows = recent.filter(record);
  assert.equal(rows.length, expected.length);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  for (const { id, counts, playground } of expected) {
    const row = rows.find((r) => r.id === id);
    assert.ok(row);
    assert.equal(row.keyId, playground ? 'playground' : key.keyId);
    assert.equal(row.status, counts ? 'ok' : 'cancelled');
    assert.equal(row.code, 200);
    assert.equal(row.model, modelId);
    assert.equal(row.funding, 'free');
    assert.equal(row.provider, 'gyblos');
    assert.equal(row.input, counts?.input ?? null);
    assert.equal(row.output, counts?.output ?? null);
    assert.equal(row.cachedInputTokens, counts?.cachedInputTokens ?? null);
    assert.equal(row.costMicros, null);
    assert.equal(row.heldMicros, 0);
  }
  const stats = byKey.filter(record).find((r) => r.keyId === key.keyId);
  const calls = expected.filter((r) => !r.playground);
  assert.equal(stats?.total, calls.length);
  assert.equal(stats?.success, calls.filter((row) => row.counts).length);
  assert.equal(
    stats?.input,
    calls.reduce((n, row) => n + (row.counts?.input ?? 0), 0),
  );
  assert.equal(
    stats?.output,
    calls.reduce((n, row) => n + (row.counts?.output ?? 0), 0),
  );
  await viewRequests(user);
}

async function viewRequests({
  page,
  expected,
}: Pick<Member, 'page' | 'expected'>) {
  await page.view('activity');
  await page.target(
    'isolated Activity request IDs',
    `(()=>{
    const rows=[...document.querySelectorAll('[aria-label^="View request "]')];
    const missing=new Set(${JSON.stringify(expected.map((row) => row.id))});
    return rows.length===${expected.length} &&
      rows.every(e=>missing.delete(e.getAttribute('aria-label').slice(13))) && !missing.size;
  })()`,
  );
}

async function overlap(
  pool: Pool,
  a: Owner,
  b: Owner,
  resources: AsyncDisposableStack,
) {
  const url = await pool.edge.unsafeGetDirectURL();
  const stream = (user: Owner) =>
    beginText(url, user.key, resources, {
      model: modelId,
      messages: [
        {
          role: 'user',
          content:
            'List integers 1 through 500 in ascending order. Put a comma and a space between each pair. Include no explanation.',
        },
      ],
      max_tokens: 256,
    });
  const [first, second] = await Promise.all([stream(a), stream(b)]);
  assert.notEqual(first.id, second.id);
  assert.equal(pool.progress().active, 2);
  const remaining = second.finish();
  first.cancel();
  a.expected.push({ id: first.id });
  const counts = await remaining;
  assert.ok(counts.output > 100);
  assert.deepEqual(counts, pool.measured.at(-1));
  b.expected.push({ id: second.id, counts });
  const until = Date.now() + 10_000;
  while (pool.progress().active && Date.now() < until) await delay(30);
  assert.deepEqual(pool.progress(), { peak: 2, active: 0, cancelled: 1 });
  await a.ask();
}
void test(
  'two uninvited accounts use the built console, Playground and scoped API keys on two public Iroh buyers',
  { timeout: 240_000 },
  async (t) => {
    await using resources = new AsyncDisposableStack();
    const pool = await ollamaPool(t, resources, 2);
    await browser(pool.root, pool, 437, async (first) => {
      await browser(pool.root, pool, 641, async (second) => {
        const [one, two] = await both(join(first, 437), join(second, 641));
        assert.ok(one && two);
        await play(pool, one);
        const elapsed = Math.round(performance.now() - one.started);
        t.diagnostic(
          'Local sign-in start to first Playground reply: ' + elapsed + ' ms',
        );
        await play(pool, two);
        assert.equal(pool.measured.length, 2);
        await rejectIncomplete(two.page);
        await both(viewRequests(one), viewRequests(two));
        const [a, b] = await both(createKey(pool, one), createKey(pool, two));
        assert.ok(a && b);
        assert.ok(a.key.keyId !== b.key.keyId);
        await a.ask();
        await b.ask();
        await overlap(pool, a, b, resources);
        assert.equal(
          new Set([...a.expected, ...b.expected].map((r) => r.id)).size,
          7,
        );
        assert.equal(pool.calls.length, 7);
        assert.equal(new Set(pool.calls.map((r) => r.slot)).size, 2);
        assert.equal(pool.measured.length, 6);
        await both(checkActivity(a), checkActivity(b));
        await a.revoke();
        await object(await b.models());
        await b.revoke();
      });
    });
    assert.equal(await profiles(pool.root), 0);
    pool.github.check();
    const db = await pool.edge.getD1Database('DB');
    for (const table of [
      'managed_calls',
      'credit_orders',
      'credit_ledger',
      'connections',
      'promotion_members',
    ])
      assert.equal(
        await db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'),
        0,
      );
    t.diagnostic(
      JSON.stringify({
        ...pool.progress(),
        complete: pool.measured.length,
        requests: pool.calls.length,
      }),
    );
  },
);
