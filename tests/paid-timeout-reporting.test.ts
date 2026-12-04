import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import {
  classifyPaidError,
  markPaidDispatch,
} from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';

const JSON_HEADERS = { 'content-type': 'application/json' };
const SETTINGS = {
  selection: { modelId: 'synthetic', variant: null, quantization: null },
  maxTokens: 10,
};
const CHAT = JSON.stringify({
  model: 'synthetic',
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
});

void test('a paid request deadline is the paid timeout code, never the free one', () => {
  const deadline = new DOMException('Request timed out', 'TimeoutError');
  const view = classifyPaidError(deadline);
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.status, HTTP_STATUS.gatewayTimeout);
  assert.equal(view?.neverSent, true);
});

void test('the shared handler deadline error on a paid route is classified as a paid timeout', () => {
  const view = classifyPaidError(new FreeBuyerError(FREE_BUYER_CODES.TIMEOUT));
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.status, HTTP_STATUS.gatewayTimeout);
  assert.equal(view?.neverSent, true);
});

void test('neverSent is false only when the payment journal recorded a dispatch', () => {
  const dispatched = new DOMException('Request timed out', 'TimeoutError');
  assert.equal(
    classifyPaidError(markPaidDispatch(dispatched, true))?.neverSent,
    false,
  );
  const undispatched = new DOMException('Request timed out', 'TimeoutError');
  assert.equal(
    classifyPaidError(markPaidDispatch(undispatched, false))?.neverSent,
    true,
  );
  const other = new BatchChannelError(PAID_EXECUTION_CODES.PEER, true);
  assert.equal(classifyPaidError(other)?.neverSent, false);
  assert.equal(
    classifyPaidError(markPaidDispatch(other, false))?.neverSent,
    true,
  );
});

void test('the paid buyer endpoint answers a stalled request with 504 PAID_EXECUTION_TIMEOUT and gyblos_never_sent true', async (t) => {
  let cancelled = 0;
  const host = await startFreeBuyerHttp(
    async (_input, signal) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      cancelled++;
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
  const body = await response.json();
  assert.equal(body.error.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(body.error[BUYER_API.NEVER_SENT_FIELD], true);
  assert.equal(cancelled, 1);
});

void test('the journal lists the dispatched request and nothing else', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  await f
    .buyer()
    .execute(quote, CONVERSATION_INPUT, new AbortController().signal);
  const stored = await f.inspect();
  assert.deepEqual(stored?.recordedRequests, [quote.offer.requestId]);
});

void test('a paid attempt refused before dispatch leaves no journal request', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const original = f.service.exchange.bind(f.service);
  t.mock.method(
    f.service,
    'exchange',
    (...args: Parameters<typeof original>) => {
      if ('quote' in args[0].params && 'agentLimits' in args[0].params)
        throw new Error('synthetic prepare refusal');
      return original(...args);
    },
  );
  const quote = await f.quote(1, { maxTokens: 256, maxAtomic: '1000' });
  await assert.rejects(
    f
      .buyer()
      .execute(
        quote,
        { ...CONVERSATION_INPUT, maxTokens: 256 },
        new AbortController().signal,
      ),
  );
  const stored = await f.inspect();
  assert.equal(stored?.recordedRequests, undefined);
});
