import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { proxiedRpcFetch } from '@gyblos/buyer/rpc-route';
import { BUYER_RPC_ROUTE_DIAGNOSTICS as DIAG } from '@gyblos/buyer/rpc-route-constants';
import { MAINNET_RPC_URL } from '@gyblos/config';
import { RPC_PROXY_LIMITS, RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';

import { body } from './support/rpc-route';

const ATTEMPT_MS = 1_000;
const COOL_DOWN_MS = 300_000;
const SEND_ATTEMPT_MS = 5_000;
const READS = 10;
const sendBody =
  '{"jsonrpc":"2.0","id":1,"method":"sendTransaction","params":["AQ=="]}';
const settled = () => new Promise((resolve) => setImmediate(resolve));

type Proxy = (init?: RequestInit) => Promise<Response>;
const answers = (status: number) => async () =>
  new Response(status === 200 ? '{"result":"proxied"}' : '{}', { status });
const hangs: Proxy = (init) =>
  new Promise((_resolve, reject) =>
    init?.signal?.addEventListener('abort', () =>
      reject(new DOMException('aborted', 'AbortError')),
    ),
  );
const stallsInBody: Proxy = async (init) =>
  new Response(
    new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () =>
          controller.error(new DOMException('aborted', 'AbortError')),
        );
      },
    }),
  );

function rig(t: TestContext, proxy: Proxy) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = {
    now: 0,
    proxy,
    sent: [] as string[],
    reports: [] as string[],
  };
  const routed = proxiedRpcFetch(
    { token: () => 'tkn', drop: () => {} },
    async (url, init) => {
      state.sent.push(url === RPC_PROXY_URL ? 'proxy' : 'public');
      return url === RPC_PROXY_URL
        ? state.proxy(init)
        : new Response('{"result":"public"}');
    },
    (failure) => state.reports.push(failure.code),
    () => state.now,
  );
  const pass = async (ms: number) => {
    state.now += ms;
    t.mock.timers.tick(ms);
    await settled();
  };
  const read = async (init: RequestInit = {}) => {
    const response = await routed(MAINNET_RPC_URL, {
      method: 'POST',
      body,
      ...init,
    });
    return /public|proxied/u.exec(await response.text())?.[0];
  };
  const take = () => state.sent.splice(0);
  return { state, pass, read, take };
}

async function waited(
  buyer: ReturnType<typeof rig>,
  answer: Promise<unknown>,
  limitMs: number,
) {
  let done = false;
  void answer.then(
    () => (done = true),
    () => (done = true),
  );
  await settled();
  let ms = 0;
  while (!done && ms < limitMs) {
    await buyer.pass(100);
    ms += 100;
  }
  assert.ok(done, `no answer after ${ms} ms`);
  return ms;
}

void test('with a hanging proxy, sequential reads cost one bounded delay in total', async (t) => {
  for (const [name, proxy] of [
    ['no answer', hangs],
    ['headers without a body', stallsInBody],
  ] as const) {
    await t.test(name, async (each) => {
      const buyer = rig(each, proxy);
      let total = 0;
      for (let index = 0; index < READS; index += 1) {
        const answer = buyer.read();
        total += await waited(buyer, answer, SEND_ATTEMPT_MS * 2);
        assert.equal(await answer, 'public');
      }
      assert.equal(total, ATTEMPT_MS);
      assert.equal(buyer.take().filter((to) => to === 'proxy').length, 1);
      assert.deepEqual(buyer.state.reports, [DIAG.codes.PROXY_UNREACHABLE]);
    });
  }
});

void test('with a hanging proxy, parallel reads cost one bounded delay, and the reads after them none', async (t) => {
  const buyer = rig(t, hangs);
  const all = Promise.all(Array.from({ length: READS }, () => buyer.read()));
  assert.equal(await waited(buyer, all, SEND_ATTEMPT_MS * 2), ATTEMPT_MS);
  buyer.take();
  assert.equal(await buyer.read(), 'public');
  assert.deepEqual(buyer.take(), ['public']);
});

void test('a proxy that cannot serve is skipped at once until the cool-down ends', async (t) => {
  for (const [name, proxy] of [
    ['429', answers(429)],
    ['502', answers(502)],
    ['503', answers(503)],
    ['404', answers(404)],
    ['network', () => Promise.reject(new TypeError('fetch failed'))],
  ] as const) {
    await t.test(name, async (each) => {
      const buyer = rig(each, proxy);
      assert.equal(await buyer.read(), 'public');
      assert.deepEqual(buyer.take(), ['proxy', 'public']);
      await buyer.pass(COOL_DOWN_MS - 1);
      assert.equal(await buyer.read(), 'public');
      assert.deepEqual(buyer.take(), ['public']);
      assert.equal(buyer.state.reports.length, 1);
    });
  }
});

void test('after the cool-down one call tries the proxy while the others use the public RPC, and its answer resumes routing', async (t) => {
  const buyer = rig(t, answers(502));
  await buyer.read();
  await buyer.pass(COOL_DOWN_MS);
  buyer.take();
  let answer = (_response: Response) => {};
  buyer.state.proxy = () => new Promise((resolve) => (answer = resolve));
  const trying = buyer.read();
  assert.equal(await buyer.read(), 'public');
  assert.equal(await buyer.read(), 'public');
  assert.deepEqual(buyer.take(), ['proxy', 'public', 'public']);
  answer(new Response('{"result":"proxied"}'));
  assert.equal(await trying, 'proxied');
  buyer.state.proxy = answers(200);
  assert.deepEqual(await Promise.all([buyer.read(), buyer.read()]), [
    'proxied',
    'proxied',
  ]);
});

void test('a try that fails starts the cool-down again', async (t) => {
  const buyer = rig(t, answers(502));
  await buyer.read();
  await buyer.pass(COOL_DOWN_MS);
  await buyer.read();
  buyer.take();
  await buyer.pass(COOL_DOWN_MS - 1);
  await buyer.read();
  assert.deepEqual(buyer.take(), ['public']);
  await buyer.pass(1);
  await buyer.read();
  assert.deepEqual(buyer.take(), ['proxy', 'public']);
});

void test('a call the caller cancels decides nothing about the proxy, and a cancelled try lets the next call try', async (t) => {
  const buyer = rig(t, hangs);
  const cancel = async () => {
    const caller = new AbortController();
    const read = buyer.read({ signal: caller.signal });
    caller.abort();
    await assert.rejects(read);
  };
  await cancel();
  buyer.state.proxy = answers(200);
  assert.equal(await buyer.read(), 'proxied');
  buyer.state.proxy = answers(502);
  await buyer.read();
  await buyer.pass(COOL_DOWN_MS);
  buyer.state.proxy = hangs;
  await cancel();
  buyer.state.proxy = answers(200);
  assert.equal(await buyer.read(), 'proxied');
});

void test('an oversized proxy answer is cancelled at the size limit and counts as a proxy failure', async (t) => {
  const chunk = new Uint8Array(64 * 1024);
  const limit = RPC_PROXY_LIMITS.maxResponseBytes;
  const seen = { bytes: 0, cancelled: false };
  const buyer = rig(
    t,
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (seen.bytes > limit * 8) {
              controller.close();
              return;
            }
            seen.bytes += chunk.byteLength;
            controller.enqueue(chunk);
          },
          cancel() {
            seen.cancelled = true;
          },
        }),
      ),
  );
  assert.equal(await buyer.read(), 'public');
  assert.equal(seen.cancelled, true);
  assert.ok(seen.bytes <= limit + 2 * chunk.byteLength, `${seen.bytes}`);
  assert.deepEqual(buyer.take(), ['proxy', 'public']);
  assert.equal(await buyer.read(), 'public');
  assert.deepEqual(buyer.take(), ['public']);
});

void test('a call that cannot be built does not block later tries', async (t) => {
  const buyer = rig(t, answers(502));
  await buyer.read();
  await buyer.pass(COOL_DOWN_MS);
  buyer.state.proxy = answers(200);
  await buyer.read({ headers: [['bad header', 'x']] }).catch(() => undefined);
  await buyer.pass(COOL_DOWN_MS);
  assert.equal(await buyer.read(), 'proxied');
});

void test('a refusal about the request or the token falls back for that call only', async (t) => {
  for (const status of [400, 401, 403, 413])
    await t.test(`${status}`, async (each) => {
      const buyer = rig(each, answers(status));
      assert.equal(await buyer.read(), 'public');
      buyer.state.proxy = answers(200);
      assert.equal(await buyer.read(), 'proxied');
    });
});

void test('sendTransaction keeps its attempt time and its single resend, and neither opens nor follows the cool-down', async (t) => {
  const buyer = rig(t, hangs);
  const send = async () => {
    const answer = buyer.read({ body: sendBody });
    const ms = await waited(buyer, answer, SEND_ATTEMPT_MS * 2);
    assert.equal(await answer, 'public');
    assert.deepEqual(buyer.take(), ['proxy', 'public']);
    return ms;
  };
  assert.equal(await send(), SEND_ATTEMPT_MS);
  buyer.state.proxy = answers(502);
  await buyer.read();
  assert.deepEqual(buyer.take(), ['proxy', 'public']);
  buyer.state.proxy = hangs;
  assert.equal(await send(), SEND_ATTEMPT_MS);
});
