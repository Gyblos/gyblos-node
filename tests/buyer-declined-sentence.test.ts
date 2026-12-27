import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import {
  DeclinedChannelRequest,
  UnchargedCutError,
} from '@gyblos/node/batch-buyer';
import { UnsentPausedSellerError } from '@gyblos/node/buyer-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import { policy } from './support/desktop-stream';

const PROVEN =
  'The seller declined this question and charged nothing. Ask again.';
const CAUTIOUS = 'The seller declined this request on the payment channel.';
const MAY_HAVE_BEEN_SENT =
  'The request may have been sent. No retry was made. Check the buyer and reconcile any uncertain payment before continuing.';
const UNSERVED = "The seller can't serve this request. You were not charged.";
const CODE = SESSION_CODES.REQUEST_DECLINED;
const NODE_ID = 'synthetic-seller';
const selection = { modelId: 'synthetic', variant: null, quantization: null };

const proven = () => new DeclinedChannelRequest(NODE_ID);
const onlyTheSellerSaysSo = () => new BatchClientError(CODE, true, true);

async function failingBuyer(
  t: test.TestContext,
  error: () => unknown,
  mark: (dispatch: ChatRequestDispatch) => void = () => {},
  shown = '',
) {
  const fail = (dispatch: ChatRequestDispatch | undefined) => {
    if (dispatch) mark(dispatch);
    throw error();
  };
  const server = await startFreeBuyerHttp(
    async (_input, _signal, _delta, model) => fail(model?.dispatch),
    { selection, maxTokens: 10 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      classify: classifyPaidError,
      stream: async (_input, _signal, onDelta, model) => {
        if (shown) await onDelta(shown);
        return fail(model?.dispatch);
      },
    },
  );
  t.after(() => server.close());
  const ask = (path: string, body: object) =>
    operatorFetch(new URL(path, server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: selection.modelId, ...body }),
    });
  const chat = async () => {
    const response = await ask('/v1/chat/completions', {
      messages: [{ role: 'user', content: 'question' }],
    });
    const { error: said } = await response.json();
    return { status: response.status, headers: response.headers, ...said };
  };
  const terminal = async () => {
    const output: string[] = [];
    await chatSession({
      model: selection.modelId,
      maxTokens: 8,
      maxAtomic: '10',
      request: (_url, init) =>
        operatorFetch(new URL('/v1/chat/completions', server.url), init),
      read: async () => 'question',
      write: (text) => void output.push(text),
    });
    return output.join('').split('History stays in memory only.\n').at(-1)!;
  };
  return { ask, chat, terminal };
}

void test('a question declined with proof that nothing was charged says so in the API, with the same code, status and marks', async (t) => {
  const buyer = await failingBuyer(t, proven);
  const said = await buyer.chat();
  assert.equal(said.message, PROVEN);
  assert.deepEqual(
    [said.status, said.code, said[BUYER_API.NEVER_SENT_FIELD]],
    [HTTP_STATUS.serviceUnavailable, CODE, false],
  );
  assert.equal(said[BUYER_API.UNCHARGED_FIELD], true);
  assert.equal(said.headers.get('x-should-retry'), 'false');
  for (const [path, body] of [
    [
      '/v1/messages',
      { max_tokens: 8, messages: [{ role: 'user', content: 'question' }] },
    ],
    ['/v1/responses', { input: 'question' }],
  ] as const) {
    const response = await buyer.ask(path, body);
    assert.equal((await response.json()).error.message, PROVEN, path);
  }
});

void test('a question that only the seller calls declined keeps the cautious sentence in the API', async (t) => {
  const { chat } = await failingBuyer(t, onlyTheSellerSaysSo);
  const said = await chat();
  assert.deepEqual([said.code, said.message], [CODE, CAUTIOUS]);
  assert.equal(said[BUYER_API.NEVER_SENT_FIELD], false);
  assert.equal(said[BUYER_API.UNCHARGED_FIELD], undefined);
});

void test('the terminal says that a declined question charged nothing, and not that it may have been sent', async (t) => {
  const { terminal } = await failingBuyer(t, proven);
  assert.equal(await terminal(), `\nError: ${CODE}\n${PROVEN}\n`);
});

void test('the terminal keeps both cautious lines when only the seller says that it declined', async (t) => {
  const { terminal } = await failingBuyer(t, onlyTheSellerSaysSo);
  assert.equal(
    await terminal(),
    `\nError: ${CODE}\n${CAUTIOUS}\n${MAY_HAVE_BEEN_SENT}\n`,
  );
});

void test('a seller that declines after part of the answer was shown keeps the cautious lines', async (t) => {
  const { terminal } = await failingBuyer(t, proven, undefined, 'part');
  const text = await terminal();
  assert.doesNotMatch(text, /charged nothing/);
  assert.ok(text.endsWith(`${CAUTIOUS}\n${MAY_HAVE_BEEN_SENT}\n`), text);
});

const refused = (dispatch: ChatRequestDispatch) =>
  void Object.assign(dispatch, {
    paid: true,
    dispatched: true,
    asked: true,
    refused: true,
  });

void test('a proven refusal followed by a failure whose own text is not proven uses the same sentence', async (t) => {
  const { chat, terminal } = await failingBuyer(
    t,
    () => new UnsentPausedSellerError(NODE_ID, undefined),
    refused,
  );
  assert.deepEqual(
    [(await chat()).code, (await chat()).message],
    [CODE, PROVEN],
  );
  assert.equal(await terminal(), `\nError: ${CODE}\n${PROVEN}\n`);
});

for (const code of [
  PAID_EXECUTION_CODES.ENGINE,
  PAID_EXECUTION_CODES.UNSUPPORTED,
] as const)
  void test(`a question that ends as ${code} with proof that nothing was charged says so in the API and in the terminal`, async (t) => {
    const { chat, terminal } = await failingBuyer(
      t,
      () => new DeclinedChannelRequest(NODE_ID, code),
    );
    const said = await chat();
    assert.deepEqual(
      [said.status, said.code, said.message],
      [HTTP_STATUS.serviceUnavailable, code, UNSERVED],
    );
    assert.equal(said[BUYER_API.UNCHARGED_FIELD], true);
    assert.equal(await terminal(), `\nError: ${code}\n${UNSERVED}\n`);
  });

void test('an engine failure without that proof keeps both cautious lines', async (t) => {
  const code = PAID_EXECUTION_CODES.ENGINE;
  const { terminal } = await failingBuyer(
    t,
    () => new BatchClientError(code, true, true),
  );
  assert.equal(
    await terminal(),
    `\nError: ${code}\nThe seller's engine is unavailable.\n${MAY_HAVE_BEEN_SENT}\n`,
  );
});

void test('a cut question that is proven uncharged never tells the person to reconcile a payment', async (t) => {
  const { terminal } = await failingBuyer(
    t,
    () => new UnchargedCutError(PAID_EXECUTION_CODES.INTERNAL, true, false),
  );
  assert.doesNotMatch(await terminal(), /may have been sent|reconcile/);
});

void test('a question that was cut or that the seller could not serve, proven uncharged, says that, not that the seller declined it', () => {
  const view = (code: string) => ({
    code,
    [BUYER_API.NEVER_SENT_FIELD]: false,
    [BUYER_API.UNCHARGED_FIELD]: true,
  });
  assert.equal(
    desktopBuyerFailure(view(PAID_EXECUTION_CODES.INTERNAL), policy).message,
    'The connection was cut before the seller answered. You were not charged. Send your message again.',
  );
  for (const code of [
    PAID_EXECUTION_CODES.ENGINE,
    PAID_EXECUTION_CODES.UNSUPPORTED,
  ])
    assert.equal(desktopBuyerFailure(view(code), policy).message, UNSERVED);
  assert.equal(
    desktopBuyerFailure(view(SESSION_CODES.REQUEST_DECLINED), policy).message,
    'The seller declined this request before charging you. You can send another message using this channel.',
  );
});
