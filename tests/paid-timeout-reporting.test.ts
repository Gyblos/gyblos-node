import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

const JSON_HEADERS = { 'content-type': 'application/json' };
const SETTINGS = {
  selection: { modelId: 'synthetic', variant: null, quantization: null },
  maxTokens: 10,
};
const CHAT = JSON.stringify({
  model: 'synthetic',
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
});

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

void test('a free request on the paid endpoint keeps the free timeout code and neverSent false', () => {
  for (const error of [
    new FreeBuyerError(FREE_BUYER_CODES.TIMEOUT),
    new DOMException('Request timed out', 'TimeoutError'),
  ]) {
    const view = classifyPaidError(error, {
      paid: false,
      dispatched: true,
    } satisfies ChatRequestDispatch);
    assert.equal(view?.code, FREE_BUYER_CODES.TIMEOUT);
    assert.equal(view?.status, HTTP_STATUS.gatewayTimeout);
    assert.equal(view?.neverSent, false);
  }
});

void test('errors that already say maybe-sent are never raised to unsent', () => {
  const view = classifyPaidError(
    new BatchChannelError(PAID_EXECUTION_CODES.PEER, true),
    { paid: true, dispatched: false } satisfies ChatRequestDispatch,
  );
  assert.equal(view?.neverSent, false);
});

void test('a dispatched paid request that hits the endpoint deadline answers never_sent false and no-retry', async (t) => {
  let dispatched = false;
  const host = await startFreeBuyerHttp(
    async (_input, signal, _delta, model) => {
      model!.dispatch!.paid = true;
      model!.dispatch!.dispatched = true;
      dispatched = true;
      await stalled(signal);
      throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
    },
    SETTINGS,
    { port: 0, requestMs: 100, classify: classifyPaidError },
  );
  t.after(host.close);
  const response = await fetch(host.url, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: CHAT,
  });
  assert.equal(response.status, HTTP_STATUS.gatewayTimeout);
  assert.equal(response.headers.get('x-should-retry'), 'false');
  const body = await response.json();
  assert.equal(body.error.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(body.error[BUYER_API.NEVER_SENT_FIELD], false);
  assert.equal(dispatched, true);
});

void test('a paid request proven never dispatched at the endpoint deadline answers never_sent true', async (t) => {
  const host = await startFreeBuyerHttp(
    async (_input, signal, _delta, model) => {
      model!.dispatch!.paid = true;
      await stalled(signal);
      throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
    },
    SETTINGS,
    { port: 0, requestMs: 100, classify: classifyPaidError },
  );
  t.after(host.close);
  const response = await fetch(host.url, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: CHAT,
  });
  assert.equal(response.status, HTTP_STATUS.gatewayTimeout);
  assert.equal(response.headers.get('x-should-retry'), null);
  const body = await response.json();
  assert.equal(body.error.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(body.error[BUYER_API.NEVER_SENT_FIELD], true);
});
