import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { creditAmount } from '@gyblos/gateway/view';
import worker from '@gyblos/gateway/worker';

import { setupConsole } from './support/gateway';

void test('the console keeps its own HTML scripts and allows compression for bundled assets', async (t) => {
  const { db, env } = await setupConsole();
  t.after(() => db.raw.close());
  const load = (path: string, contentType: string) =>
    worker.fetch(new Request(env.ORIGIN + path), {
      ...env,
      ASSETS: {
        fetch: async () =>
          new Response('asset', { headers: { 'content-type': contentType } }),
      },
      HOSTS: { getByName: () => assert.fail('unexpected buyer call') },
      LOGIN_LIMITER: { limit: () => assert.fail('unexpected sign-in') },
    });
  const page = await load('/', 'text/html; charset=utf-8');
  assert.equal(page.status, 200);
  assert.match(
    page.headers.get('content-security-policy') ?? '',
    /script-src 'self';/,
  );
  assert.equal(page.headers.get('cache-control'), 'no-cache, no-transform');
  const script = await load('/app.js', 'application/javascript');
  assert.equal(script.headers.get('cache-control'), 'no-cache');
});

void test('moving the console redirects only its old landing page and preserves the API boundary', async (t) => {
  const { db, env } = await setupConsole();
  t.after(() => db.raw.close());
  const old = 'https://former.example.com';
  const bindings = {
    ...env,
    PREVIOUS_CONSOLE_ORIGIN: old,
    ASSETS: { fetch: () => assert.fail('unexpected asset request') },
    HOSTS: { getByName: () => assert.fail('unexpected buyer call') },
    LOGIN_LIMITER: { limit: () => assert.fail('unexpected sign-in') },
  };
  for (const method of ['GET', 'HEAD']) {
    const response = await worker.fetch(new Request(old, { method }), bindings);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), env.ORIGIN + '/');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.has('set-cookie'), false);
  }
  for (const request of [
    new Request(old + '/?code=synthetic'),
    new Request(old + '/api/auth/github/callback?code=synthetic'),
    new Request(old + '/api/console/summary'),
    new Request(old + '/internal/host', { headers: { upgrade: 'websocket' } }),
    new Request(old + '/v1/models'),
    new Request(old, { method: 'POST' }),
    new Request(old, { headers: { authorization: 'Bearer example' } }),
    new Request(old, { headers: { 'x-api-key': 'test-header' } }),
    new Request(old, {
      method: 'HEAD',
      headers: { 'x-api-key': 'test-header' },
    }),
    new Request('https://other.example.com'),
  ]) {
    const response = await worker.fetch(request, bindings);
    assert.equal(response.status, 404);
    assert.equal(response.headers.has('location'), false);
  }
  const health = await worker.fetch(
    new Request(env.API_ORIGIN + '/v1/health'),
    bindings,
  );
  assert.equal(health.status, 200);
  const api = await worker.fetch(new Request(env.API_ORIGIN), {
    ...bindings,
    PREVIOUS_CONSOLE_ORIGIN: env.API_ORIGIN,
  });
  assert.equal(api.status, 404);
});

void test('gateway builds scoped styles and loads the dashboard separately from sign-in', (t) => {
  const app = fileURLToPath(new URL('../apps/gateway/', import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), 'gyblos-gateway-assets-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'public'));
  symlinkSync(join(app, 'src'), join(cwd, 'src'), 'junction');
  writeFileSync(join(cwd, 'outside.tsx'), '<div className="z-[91827]" />');
  execFileSync(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), join(app, 'scripts/build.ts')],
    { cwd },
  );
  const site = join(cwd, 'dist/site');
  const js = readFileSync(join(site, 'app.js'), 'utf8');
  const chunk = /import\("\.\/chunks\/(Workspace-[A-Z0-9]+\.js)"\)/.exec(
    js,
  )?.[1];
  assert.ok(chunk, 'sign-in should defer loading the dashboard');
  const dashboard = readFileSync(join(site, 'chunks', chunk), 'utf8');
  assert.ok(dashboard.includes('recharts-surface'));
  assert.ok(!js.includes('recharts-surface'));
  const css = readFileSync(join(site, 'app.css'), 'utf8');
  const desktop = '(min-width: 48rem)';
  assert.ok(
    css.includes(desktop.replace(' ', '')),
    'missing the Tailwind md breakpoint',
  );
  assert.ok(
    dashboard.includes(desktop),
    'the sidebar must use the CSS breakpoint at every browser font size',
  );
  assert.ok(css.includes('.bg-primary{'), 'missing the primary button utility');
  assert.ok(css.includes('var(--primary)'), 'missing the Gyblos theme');
  assert.ok(!/@(import|source|theme|tailwind)\b/.test(css));
  assert.ok(!css.includes('91827'));
  assert.ok(
    css.includes('.base-ui-disable-scrollbar'),
    'Select styles must be in the external stylesheet',
  );
  const entry = readFileSync(join(cwd, 'src/web/main.tsx'), 'utf8');
  assert.match(entry, /<CSPProvider\s+disableStyleElements\s*>/);
});

void test('dashboard pages compose shadcn controls and Hugeicons', () => {
  const web = new URL('../apps/gateway/src/web/', import.meta.url);
  const violations = new Set<string>();
  const native =
    /^(button|input|textarea|select|option|dialog|progress|label|fieldset|table|tr|th|td|hr)$/;
  for (const file of readdirSync(web).filter((entry) =>
    entry.endsWith('.tsx'),
  )) {
    const source = readFileSync(new URL(file, web), 'utf8');
    const page = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    function inspect(node: ts.Node) {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(page);
        if (native.test(tag)) violations.add(file + ' <' + tag + '>');
      }
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        /^(lucide-react|@tabler\/icons-react|react-icons|@heroicons\/)/.test(
          node.moduleSpecifier.text,
        )
      )
        violations.add(file + ' ' + node.moduleSpecifier.text);
      ts.forEachChild(node, inspect);
    }
    inspect(page);
  }
  assert.deepEqual([...violations], []);
});

void test('the welcome balance uses the shared formatter so sub-cent spend stays visible', () => {
  const source = readFileSync(
    new URL('../apps/gateway/src/web/Welcome.tsx', import.meta.url),
    'utf8',
  );
  assert.match(source, /creditAmount\(credit\.remaining\b/);
  assert.doesNotMatch(source, /current offer is \$10/);
  assert.match(source, /creditAmount\(WELCOME_OFFER\.valueUsdMicros\)/);
  assert.match(source, /WELCOME_OFFER\.grantTtlDays/);
  assert.equal(creditAmount(5_000_000), '$5.00');
  assert.equal(creditAmount(9_999_744), '$9.999744');
  assert.equal(creditAmount(10_000_000), '$10.00');
});

void test('the Playground log can shrink above the composer without a second scrolling pane', () => {
  const source = readFileSync(
    new URL('../apps/gateway/src/web/Playground.tsx', import.meta.url),
    'utf8',
  );
  const log = source.match(/<CardContent\b[^>]*\brole="log"[^>]*>/)?.[0];
  assert.ok(log, 'the transcript must scroll on the content pane itself');
  assert.match(log, /\bmin-h-0\b/);
  assert.match(log, /\boverflow-y-auto\b/);
});
