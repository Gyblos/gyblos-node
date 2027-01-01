import assert from 'node:assert/strict';
import test from 'node:test';

import { createTestHarness } from 'wrangler';

void test('Cloudflare permanently redirects locale entry points to their exported pages', async (t) => {
  const server = createTestHarness({
    workers: [{ configPath: new URL('../wrangler.jsonc', import.meta.url) }],
  });
  t.after(() => server.close());
  const { url } = await server.listen();
  const origin = 'https://docs.gyblos.com';
  for (const [path, locale] of [
    ['/', 'en'],
    ['/es/', 'es'],
  ] as const) {
    const response = await fetch(new URL(path, url), { redirect: 'manual' });
    assert.equal(response.status, 301, path);
    const location = response.headers.get('location');
    assert.ok(location);
    const destination = new URL(location, new URL(path, url));
    assert.equal(
      destination.href,
      new URL('/' + locale, path === '/' ? origin : url).href,
    );
    const page = await fetch(new URL(destination.pathname, url), {
      redirect: 'manual',
    });
    assert.equal(page.status, 200);
    assert.match(
      await page.text(),
      new RegExp('<html[^>]*lang="' + locale + '"'),
    );
  }
});

void test('both Gateway guides serve the Playground and API setup at their public paths', async (t) => {
  const server = createTestHarness({
    workers: [{ configPath: new URL('../wrangler.jsonc', import.meta.url) }],
  });
  t.after(() => server.close());
  const { url } = await server.listen();
  for (const locale of ['en', 'es']) {
    const path = '/' + locale + '/buyers/gateway';
    const response = await fetch(new URL(path, url), { redirect: 'manual' });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.ok(html.includes('lang="' + locale + '"'), path);
    assert.ok(html.includes('href="https://app.gyblos.tech"'), path);
    for (const anchor of ['sign-in', 'first-request', 'connect'])
      assert.ok(html.includes('id="' + anchor + '"'), path + '#' + anchor);
  }
});
