import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import worker from '@gyblos/gateway/worker';

import { withPreviewPage } from '../../lab/tools/desktop-preview/preview-render';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { evaluate } from '../support/desktop-transcript-scroll-browser';
import { asMap } from '../support/gateway';
import {
  listing,
  managedGateway,
  paidInput,
  paidReply,
  summaryPath,
} from '../support/gateway-managed';

const cases = [
  { model: 'missing', cached: undefined, share: '— 0 of 1 requests' },
  { model: 'zero', cached: 0, share: '0% 1 of 1 requests' },
  { model: 'hit', cached: 6, share: '60% 1 of 1 requests' },
];

async function activity(t: TestContext) {
  let cached: number | undefined;
  const fixture = await managedGateway(t, async () => {
    const frame = paidReply();
    const usage = {
      ...frame.usage,
      ...(cached !== undefined && {
        prompt_tokens_details: { cached_tokens: cached },
      }),
    };
    return Response.json({ ...frame, usage });
  });
  fixture.configure(
    cases.map(({ model }, index) =>
      listing(model, String(index + 1).repeat(64)),
    ),
  );
  await fixture.fund();
  const key = await fixture.spend();
  for (const sample of cases) {
    cached = sample.cached;
    const response = await fixture.post(key, {
      ...paidInput,
      model: 'managed/' + sample.model,
    });
    assert.equal(response.status, 200);
    await response.text();
  }
  const routes = new Map<
    string,
    { headers: Record<string, string>; body: Buffer }
  >();
  for (const path of [
    summaryPath,
    '/api/console/models',
    '/api/console/trial',
  ]) {
    const response = await fixture.request(path, undefined, fixture.cookie);
    assert.equal(response.status, 200);
    routes.set(path, {
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(await response.arrayBuffer()),
    });
  }
  return { routes, env: fixture.env };
}

async function build(root: string) {
  const app = resolve('apps/gateway');
  await cp(join(app, 'public'), join(root, 'public'), { recursive: true });
  await symlink(join(app, 'src'), join(root, 'src'), 'junction');
  execFileSync(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), join(app, 'scripts/build.ts')],
    { cwd: root, timeout: 60_000 },
  );
  return join(root, 'dist/site');
}

async function serve(t: TestContext, root: string) {
  const directory = await build(root);
  const { routes, env } = await activity(t);
  const types = new Map([
    ['.js', 'text/javascript'],
    ['.css', 'text/css'],
    ['.html', 'text/html'],
    ['.png', 'image/png'],
    ['.svg', 'image/svg+xml'],
    ['.woff2', 'font/woff2'],
  ]);
  for (const file of await readdir(directory, { recursive: true })) {
    const type = types.get(extname(file));
    if (!type) continue;
    const path = file === 'index.html' ? '/' : '/' + file.replaceAll('\\', '/');
    const body = await readFile(join(directory, file));
    const response = await worker.fetch(new Request(env.ORIGIN + path), {
      ...env,
      ASSETS: {
        fetch: async () =>
          new Response(body, { headers: { 'content-type': type } }),
      },
      HOSTS: { getByName: () => assert.fail('unexpected buyer call') },
      LOGIN_LIMITER: { limit: () => assert.fail('unexpected sign-in') },
    });
    assert.equal(response.status, 200);
    routes.set(path, {
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  }
  const server = createServer((request, response) => {
    const route = routes.get(request.url ?? '');
    if (request.method !== 'GET' || !route) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, route.headers).end(route.body);
  });
  t.after(async () => {
    await server[Symbol.asyncDispose]();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = new URL('http://127.0.0.1:' + address.port + '/#activity');
  return { url, routes };
}

void test('Gateway Activity renders unknown, zero and positive managed cache usage and counts only reported inputs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cache-view-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const { url } = await serve(t, root);
  await withPreviewPage(root, url, 1440, true, async (devtools, session) => {
    const read = (expression: string) =>
      evaluate<unknown>(devtools, session, expression);
    const wait = (expression: string, label: string) =>
      cliE2eUntil(
        async () => (await read(expression)) || undefined,
        () => undefined,
        label,
        10_000,
      );
    const table = (label: string) =>
      `document.querySelector('table[aria-label="${label}"]')`;
    const models = table('Usage by model');
    const recent = table('Recent requests');
    await wait(
      `${models} && ${recent}?.tBodies[0].rows.length === 3`,
      'activity tables',
    );
    for (const { model, cached, share } of cases) {
      const row = (source: string) =>
        `${source}.querySelector('strong[title="${model}"]').closest('tr')`;
      const tokens = `${row(recent)}.cells[3]`;
      assert.equal(
        await read(`${row(models)}.cells[3].innerText.replace(/\\s+/g, ' ')`),
        share,
      );
      assert.equal(
        await read(`${tokens}.innerText.replace(/\\s+/g, ' ')`),
        cached === undefined ? '15' : '15 ' + cached + ' cached',
      );
      await read(
        `${row(recent)}.querySelector('button[aria-label^="View request"]').click()`,
      );
      const sheet = 'document.querySelector("[role=dialog]")';
      await wait(`${sheet}?.querySelector('dt') != null`, 'request details');
      assert.equal(
        await read(
          `[...${sheet}.querySelectorAll('dt')].find(el => el.innerText === 'Cached input tokens').nextElementSibling.innerText`,
        ),
        String(cached ?? '—'),
      );
      await read(`${sheet}.querySelector('[data-slot=sheet-close]').click()`);
      await wait(`!${sheet}`, 'closed request details');
    }
    await read(
      `[...document.querySelectorAll('[role=tab]')].find(el => el.innerText === 'API keys').click()`,
    );
    const byKey = table('Usage by API key');
    await wait(`${byKey}?.tBodies[0].rows.length === 1`, 'usage by API key');
    assert.equal(
      await read(
        `${byKey}.tBodies[0].rows[0].cells[3].innerText.replace(/\\s+/g, ' ')`,
      ),
      '30% 2 of 3 requests',
    );
  });
});

void test('Activity refreshes the open charge after a request leaves the Running filter and drops expired details', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-activity-view-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const { url, routes } = await serve(t, root);
  const summary = routes.get(summaryPath);
  assert.ok(summary);
  const account = await asMap(new Response(summary.body.toString()));
  assert.ok(Array.isArray(account.recent));
  const hit: unknown = account.recent[0];
  assert.ok(record(hit));
  function update(recent: unknown[]) {
    routes.set(summaryPath, {
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ ...account, recent })),
    });
  }
  update([{ ...hit, status: 'running', heldMicros: 500000, costMicros: null }]);
  await withPreviewPage(root, url, 1440, true, async (devtools, session) => {
    const read = (expression: string) =>
      evaluate<unknown>(devtools, session, expression);
    const wait = (expression: string, label: string) =>
      cliE2eUntil(
        async () => (await read(expression)) || undefined,
        () => undefined,
        label,
        10_000,
      );
    const trigger = `document.querySelector('[aria-label="Filter by status"]')`;
    const option = `[...document.querySelectorAll('[role=option]')].find(el => el.textContent.trim() === 'Running')`;
    const details = `document.querySelector('[role=dialog]')`;
    const refresh = `document.dispatchEvent(new Event('visibilitychange'))`;
    await wait(`!!${trigger}`, 'activity filter');
    await read(`${trigger}.click()`);
    await wait(`!!${option}`, 'Running option');
    await read(`${option}.click()`);
    await wait(`${trigger}.textContent.includes('Running')`, 'running filter');
    await read(
      `document.querySelector('[aria-label^="View request"]').click()`,
    );
    await wait(`${details}?.textContent.includes('On hold')`, 'pending hold');
    update([hit]);
    await read(refresh);
    await wait(
      `document.body.textContent.includes('No matching requests')`,
      'terminal result',
    );
    const text = await read(`${details}?.textContent`);
    assert.ok(typeof text === 'string');
    assert.doesNotMatch(text, /On hold|Running/);
    assert.match(text, /Credit charge/);
    assert.match(text, /Success/);
    update([]);
    await read(refresh);
    await wait(`!${details}`, 'expired request details');
  });
});

void test('the shared console offers welcome credit without promising a free model before or after the claim', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-campaign-view-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const { url, routes } = await serve(t, root);
  const summary = routes.get(summaryPath);
  assert.ok(summary);
  const account = await asMap(new Response(summary.body.toString()));
  function send(path: string, body: unknown) {
    routes.set(path, {
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(body)),
    });
  }
  send(summaryPath, {
    ...account,
    shared: true,
    promotions: true,
    creditsEnabled: false,
  });
  const model = { id: 'promo-demo', owned_by: 'gyblos', funding: 'welcome' };
  function offer(remaining?: number) {
    send('/api/console/models', {
      data: remaining ? [model] : [],
      shared: true,
      connected: true,
      loginRequired: false,
    });
    send(
      '/api/console/trial',
      remaining === undefined
        ? { state: 'eligible', models: [model.id] }
        : { state: 'granted', remaining },
    );
  }
  offer();
  url.hash = 'keys';
  await withPreviewPage(root, url, 1440, true, async (devtools, session) => {
    const read = (expression: string) =>
      evaluate<unknown>(devtools, session, expression);
    const table = `document.querySelector('table[aria-label="API keys"]')`;
    await cliE2eUntil(
      async () => (await read(`!!${table}`)) || undefined,
      () => undefined,
      'API keys',
      10_000,
    );
    assert.equal(
      await read(`document.body.innerText.split('\\n').includes('Free')`),
      false,
    );
    async function status(text: string, key: string) {
      await cliE2eUntil(
        async () =>
          (await read(
            `${table} && document.body.innerText.includes('${text}')`,
          )) || undefined,
        () => undefined,
        text,
        10_000,
      );
      assert.equal(
        await read(`${table}.tBodies[0].rows[0].cells[1].innerText`),
        key,
      );
    }
    await status('Welcome credit available', 'No Gyblos models');
    offer(5000000);
    await read(`document.dispatchEvent(new Event('visibilitychange'))`);
    await status('Welcome models online', 'Welcome credit');
    offer(0);
    await read(`document.dispatchEvent(new Event('visibilitychange'))`);
    await status('No Gyblos models available', 'No Gyblos models');
  });
});
