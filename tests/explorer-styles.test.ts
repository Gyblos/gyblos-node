import assert from 'node:assert/strict';
import test from 'node:test';

import { withStyles } from '@gyblos/explorer/styles';

const OWN = '/_next/static/chunks/own.css';
const ORIGIN = 'https://explorer.example';

function worker(files: Record<string, string>) {
  const fetch = withStyles(
    () => Promise.resolve(new Response('Not found', { status: 404 })),
    OWN,
  );
  const ASSETS = {
    fetch: ({ pathname }: URL) => {
      const file = files[pathname];
      return Promise.resolve(
        file === undefined
          ? new Response('Missing', { status: 404 })
          : new Response(file, {
              headers: {
                'content-type': 'text/css',
                'cache-control': 'public, max-age=0, must-revalidate',
              },
            }),
      );
    },
  };
  return (path: string) =>
    fetch(new Request(new URL(path, ORIGIN)), { ASSETS }, null);
}

void test("a page of another version gets this version's styles, which nobody stores under that name", async () => {
  const answer = await worker({ [OWN]: 'body{color:red}' })(
    '/_next/static/chunks/other.css',
  );
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('content-type'), 'text/css');
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  assert.equal(await answer.text(), 'body{color:red}');
});

void test('every other request goes to the app', async () => {
  const get = worker({ [OWN]: 'body{color:red}' });
  for (const path of [
    '/_next/static/chunks/other.js',
    '/sellers?file=/_next/static/chunks/other.css',
    '/r/other.css',
  ])
    assert.equal(await (await get(path)).text(), 'Not found', path);
});

void test("the app answers when this version's styles cannot be read", async () => {
  const answer = await worker({})('/_next/static/chunks/other.css');
  assert.equal(answer.status, 404);
  assert.equal(await answer.text(), 'Not found');
});
