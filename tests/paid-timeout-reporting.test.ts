import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import {
  paidDispatchSent,
  paidRouteStarted,
  type ChatRequestDispatch,
} from '@gyblos/buyer/model-routes';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { executeBuyerQuote } from '@gyblos/node/buyer-quote-execution';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchConversation } from './support/batch-conversation';

const JSON_HEADERS = { 'content-type': 'application/json' };
const SETTINGS = {
  selection: { modelId: 'synthetic', variant: null, quantization: null },
  maxTokens: 10,
};
const CHAT = JSON.stringify({
  model: 'synthetic',
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
});
const MESSAGES = JSON.stringify({
  model: 'synthetic',
  max_tokens: 4,
  messages: [{ role: 'user', content: 'hello' }],
});
const RESPONSES = JSON.stringify({
  model: 'synthetic',
  input: 'hello',
  max_output_tokens: 4,
});
const ROUTES: Record<string, { path: string; body: string }> = {
  completions: { path: '/v1/chat/completions', body: CHAT },
  messages: { path: '/v1/messages', body: MESSAGES },
  responses: { path: '/v1/responses', body: RESPONSES },
};

const stalled = (signal: AbortSignal) =>
  new Promise<void>((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  );

void test('an unmarked paid timeout fails closed: neverSent false', () => {
  const view = classifyPaidError(
    new DOMException('Request timed out', 'TimeoutError'),
  );
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.status, HTTP_STATUS.gatewayTimeout);
  assert.equal(view?.neverSent, false);
});

void test('the shared handler deadline error on a paid route is a paid timeout that fails closed', () => {
  const view = classifyPaidError(new FreeBuyerError(FREE_BUYER_CODES.TIMEOUT));
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.status, HTTP_STATUS.gatewayTimeout);
  assert.equal(view?.neverSent, false);
});

void test('only proven-undispatched paid state may say never sent; dispatched may not', () => {
  const dispatched = classifyPaidError(
    new DOMException('Request timed out', 'TimeoutError'),
    { paid: true, dispatched: true } satisfies ChatRequestDispatch,
  );
  assert.equal(dispatched?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(dispatched?.neverSent, false);
  const undispatched = classifyPaidError(
    new DOMException('Request timed out', 'TimeoutError'),
    { paid: true, dispatched: false } satisfies ChatRequestDispatch,
  );
  assert.equal(undispatched?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(undispatched?.neverSent, true);
});

void test('a request that did not take the paid route keeps the free timeout code and neverSent false', () => {
  for (const dispatched of [true, false]) {
    for (const error of [
      new FreeBuyerError(FREE_BUYER_CODES.TIMEOUT),
      new DOMException('Request timed out', 'TimeoutError'),
    ]) {
      const view = classifyPaidError(error, {
        paid: false,
        dispatched,
      } satisfies ChatRequestDispatch);
      assert.equal(view?.code, FREE_BUYER_CODES.TIMEOUT);
      assert.equal(view?.status, HTTP_STATUS.gatewayTimeout);
      assert.equal(view?.neverSent, false);
    }
  }
});

void test('errors that already say maybe-sent are never raised to unsent', () => {
  const view = classifyPaidError(
    new BatchChannelError(PAID_EXECUTION_CODES.PEER, true),
    { paid: true, dispatched: false } satisfies ChatRequestDispatch,
  );
  assert.equal(view?.neverSent, false);
});

void test('a post-success abort in quote routing still answers maybe-sent', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const controller = new AbortController();
  await assert.rejects(
    executeBuyerQuote(
      {
        enter: () => () => {},
        unresolved: async () => false,
        select: async () => ({ nodeId: '34'.repeat(32), quote }),
        free: async () => undefined,
        paid: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          controller.abort(
            new DOMException('Request timed out', 'TimeoutError'),
          );
          return { text: 'done' } as never;
        },
      },
      controller.signal,
    ),
    (error: unknown) => {
      assert.ok(error instanceof DOMException && error.name === 'TimeoutError');
      const view = classifyPaidError(error, {
        paid: true,
        dispatched: true,
      } satisfies ChatRequestDispatch);
      assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
      assert.equal(view?.neverSent, false);
      return true;
    },
  );
});

async function stalledPaidHost(
  t: test.TestContext,
  mark: (dispatch: ChatRequestDispatch) => void,
) {
  const host = await startFreeBuyerHttp(
    async (_input, signal, _delta, model) => {
      mark(model!.dispatch!);
      await stalled(signal);
      throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
    },
    SETTINGS,
    { port: 0, requestMs: 100, classify: classifyPaidError },
  );
  t.after(host.close);
  return host;
}

for (const [name, route] of Object.entries(ROUTES)) {
  void test(`a dispatched paid request that hits the endpoint deadline on ${name} answers never_sent false and no-retry`, async (t) => {
    const host = await stalledPaidHost(t, (dispatch) => {
      paidRouteStarted(dispatch);
      paidDispatchSent(dispatch);
    });
    const response = await fetch(new URL(route.path, host.url), {
      method: 'POST',
      headers: JSON_HEADERS,
      body: route.body,
    });
    assert.equal(response.headers.get('x-should-retry'), 'false');
    const body = await response.json();
    assert.equal(body.error[BUYER_API.NEVER_SENT_FIELD], false);
    const code =
      name === 'responses' ? body.error.gyblos_code : body.error.code;
    assert.equal(code, PAID_EXECUTION_CODES.TIMEOUT);
  });

  void test(`a paid request proven never dispatched at the deadline on ${name} answers never_sent true`, async (t) => {
    const host = await stalledPaidHost(t, (dispatch) => {
      paidRouteStarted(dispatch);
    });
    const response = await fetch(new URL(route.path, host.url), {
      method: 'POST',
      headers: JSON_HEADERS,
      body: route.body,
    });
    assert.equal(response.headers.get('x-should-retry'), null);
    const body = await response.json();
    assert.equal(body.error[BUYER_API.NEVER_SENT_FIELD], true);
    assert.equal(body.error.code, PAID_EXECUTION_CODES.TIMEOUT);
  });
}
