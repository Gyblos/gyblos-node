import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { record } from '@gyblos/gateway/contract';

import type { DevToolsSocket } from '../../lab/tools/desktop-preview/devtools-socket';
import { withPreviewPage } from '../../lab/tools/desktop-preview/preview-render';
import { evaluate } from '../support/desktop-transcript-scroll-browser';
import { removeTree } from '../support/remove-tree';
import { consoleOrigin, type startWorker } from './gateway-workerd-runtime';

type Site = Pick<Awaited<ReturnType<typeof startWorker>>, 'edge' | 'github'>;
type Header = { name: string; value: string };
interface Captured {
  key?: { keyId: string; secret: string };
  playground?: string;
  summary?: Record<string, unknown>;
  error?: string;
  revoked: boolean;
  authorizations: number;
}

async function respond(
  site: Site,
  identity: number,
  seen: Captured,
  request: unknown,
) {
  assert.ok(record(request) && typeof request.url === 'string');
  const url = new URL(request.url);
  if (url.origin === 'https://github.com') {
    assert.equal(url.pathname, '/login/oauth/authorize');
    assert.equal(request.method, 'GET');
    assert.equal(url.searchParams.get('client_id'), 'fixture');
    const state = url.searchParams.get('state');
    const destination = url.searchParams.get('redirect_uri');
    assert.ok(
      state && destination === consoleOrigin + '/api/auth/github/callback',
    );
    const params = new URLSearchParams({
      state,
      iss: 'https://github.com/login/oauth',
      code: site.github.code(identity),
    });
    seen.authorizations++;
    return {
      responseCode: 302,
      responseHeaders: [
        { name: 'location', value: destination + '?' + params },
      ],
    };
  }
  assert.ok(url.origin === consoleOrigin && !url.username && !url.password);
  assert.ok(record(request.headers));
  assert.ok(request.method === 'GET' || request.method === 'POST');
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (
      typeof value === 'string' &&
      /^(cookie|origin|content-type|x-gyblos-[a-z-]+)$/i.test(name)
    )
      headers[name] = value;
  }
  const response = await site.edge.dispatchFetch(url.href, {
    redirect: 'manual',
    method: request.method,
    headers,
    ...(typeof request.postData === 'string' && { body: request.postData }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const responseHeaders: Header[] = [];
  for (const [name, value] of response.headers) {
    if (
      ![
        'set-cookie',
        'content-length',
        'content-encoding',
        'transfer-encoding',
      ].includes(name)
    )
      responseHeaders.push({ name, value });
  }
  for (const value of response.headers.getSetCookie())
    responseHeaders.push({ name: 'set-cookie', value });
  if (url.pathname === '/api/console/keys' && response.status === 201) {
    const result: unknown = JSON.parse(bytes.toString());
    assert.ok(
      record(result) &&
        typeof result.id === 'string' &&
        typeof result.secret === 'string',
    );
    seen.key = { keyId: result.id, secret: result.secret };
  }
  if (url.pathname === '/api/console/chat' && response.ok) {
    const id = response.headers.get('x-request-id');
    assert.ok(id && bytes.toString().includes('[DONE]'));
    seen.playground = id;
  }
  if (url.pathname === '/api/console/summary' && response.ok) {
    const summary: unknown = JSON.parse(bytes.toString());
    assert.ok(record(summary));
    seen.summary = summary;
  }
  if (url.pathname === '/api/console/keys/revoke' && response.ok)
    seen.revoked = true;
  return {
    responseCode: response.status,
    responseHeaders,
    body: bytes.toString('base64'),
  };
}

async function intercept(
  devtools: DevToolsSocket,
  session: string,
  site: Site,
  identity: number,
  seen: Captured,
) {
  const jobs = new Set<Promise<void>>();
  devtools.onEvent = (event) => {
    if (
      !record(event) ||
      event.sessionId !== session ||
      event.method !== 'Fetch.requestPaused'
    )
      return;
    const params = event.params;
    assert.ok(record(params) && typeof params.requestId === 'string');
    const { requestId, request } = params;
    const job = respond(site, identity, seen, request)
      .then(async (response) => {
        await devtools.command(
          'Fetch.fulfillRequest',
          { requestId, ...response },
          session,
        );
      })
      .catch(async () => {
        seen.error = 'Local browser request failed';
        await devtools
          .command(
            'Fetch.failRequest',
            { requestId, errorReason: 'Failed' },
            session,
          )
          .catch(() => {});
      })
      .finally(() => jobs.delete(job));
    jobs.add(job);
  };
  await devtools.command(
    'Fetch.enable',
    { patterns: [{ urlPattern: '*' }] },
    session,
  );
  return async () => {
    await Promise.allSettled(jobs);
    devtools.onEvent = undefined;
  };
}

function controls(devtools: DevToolsSocket, session: string, seen: Captured) {
  const run = (expression: string) =>
    evaluate<unknown>(devtools, session, expression);
  async function target(description: string, expression: string) {
    const until = Date.now() + 20_000;
    while (Date.now() < until) {
      if (seen.error) throw Error(seen.error);
      if ((await run(expression).catch(() => false)) === true) return;
      await delay(40);
    }
    throw Error('Browser did not reach ' + description);
  }
  const click = (name: string) =>
    target(
      name,
      `(()=>{
    const button=[...document.querySelectorAll("button,a")].find(e=>
      (e.getAttribute('aria-label')===${JSON.stringify(name)} || e.textContent.trim()===${JSON.stringify(name)})&&e.getClientRects().length&&!e.disabled);
    if(!button)return false;
    button.click();
    return true;
  })()`,
    );
  const input = (field: string, value: string) =>
    target(
      'editable ' + field,
      `(()=>{
    const node=document.querySelector(${JSON.stringify(field)});
    if(!node||node.disabled)return false;
    const proto=node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(node,${JSON.stringify(value)});
    node.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  })()`,
    );
  const view = (hash: string) =>
    target(
      hash,
      `(()=>{
    const link=document.querySelector('a[href="#${hash}"]');
    if (!link)return false;
    link.click();
    return true;
  })()`,
    );
  const workspace = async () => {
    await target('workspace', '!!document.querySelector(\'a[href="#keys"]\')');
    const result = seen.summary;
    assert.ok(result);
    return result;
  };
  const refresh = async () => {
    const previous = await workspace();
    await click('Refresh data');
    const until = Date.now() + 15_000;
    while (seen.summary === previous && Date.now() < until) await delay(40);
    assert.ok(seen.summary !== previous, 'console did not refresh');
    const result = seen.summary;
    assert.ok(result);
    return result;
  };
  return { run, click, input, target, view, workspace, refresh };
}

export type BrowserActor = ReturnType<typeof controls> & {
  seen: Captured;
  name: string;
};
export async function browser<T>(
  root: string,
  site: Site,
  id: number,
  run: (actor: BrowserActor) => Promise<T>,
) {
  await using cleanup = new AsyncDisposableStack();
  const profile = cleanup.adopt(
    await mkdtemp(join(root, 'browser-')),
    removeTree,
  );
  return await withPreviewPage(
    profile,
    new URL('about:blank'),
    1280,
    true,
    async (devtools, session) => {
      const seen: Captured = { revoked: false, authorizations: 0 };
      const finish = await intercept(devtools, session, site, id, seen);
      const name = 'test-' + id;
      const ui = controls(devtools, session, seen);
      try {
        await devtools.command(
          'Page.navigate',
          { url: consoleOrigin + '/' },
          session,
        );
        const output = await run({ ...ui, seen, name });
        assert.equal(seen.error, undefined);
        return output;
      } finally {
        try {
          if (seen.key && !seen.revoked) {
            const workspace = seen.summary?.workspace;
            assert.ok(workspace === String(id) || workspace === 'public-' + id);
            await ui.run(
              `fetch('/api/console/keys/revoke',{method:'POST',headers:{'content-type':'application/json','x-gyblos-console':'1','x-gyblos-workspace':${JSON.stringify(workspace)}},body:JSON.stringify({id:${JSON.stringify(seen.key.keyId)}})}).then(r=>r.ok)`,
            );
            assert.ok(seen.revoked, 'browser key cleanup failed');
          }
        } finally {
          await finish();
        }
      }
    },
  );
}

export async function reviewWelcome(
  site: Site & { root: string; model: string; grants: () => number },
  id: number,
  workspace: string,
) {
  const { root, model, grants } = site;
  await browser(root, site, id, async (page) => {
    await page.click('Continue with GitHub');
    const state = await page.refresh();
    assert.equal(state.workspace, workspace);
    assert.equal(state.promotions, true);
    assert.equal(state.creditsEnabled, false);
    await page.view('providers');
    const before = grants();
    const review = async () => {
      await page.click('Review credit');
      await page.target(
        'specific campaign model in confirmation',
        `!!document.querySelector('[role="alertdialog"]')?.textContent.includes(${JSON.stringify(model)})`,
      );
      assert.equal(grants(), before);
    };
    await review();
    await page.click('Cancel');
    await page.target(
      'no implicit claim on cancel',
      `!document.querySelector('[role="alertdialog"]')`,
    );
    assert.equal(grants(), before);
    await review();
    await page.click('Claim welcome credit');
    await page.target(
      'confirmed welcome grant',
      `!document.querySelector('[role="alertdialog"]') && document.body.innerText.includes('remaining · Expires')`,
    );
    assert.equal(grants(), before + 1);
    assert.equal(page.seen.authorizations, 1);
  });
}
