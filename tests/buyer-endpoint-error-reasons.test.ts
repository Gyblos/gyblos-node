import assert from 'node:assert/strict';
import test from 'node:test';

import { chatErrorReason } from '@gyblos/buyer/chat-error-reason';
import { chatErrorView } from '@gyblos/buyer/chat-errors';
import { FREE_BUYER_CODES, PAID_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { dispatchSent } from '@gyblos/buyer/model-routes';
import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { DISCOVERY_ERROR_CODES, DiscoveryError } from '@gyblos/discovery-http';
import {
  FREE_EXECUTION_CODES,
  FREE_EXECUTION_STOP_REASONS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const CHAT = JSON.stringify({
  model: 'synthetic',
  messages: [{ role: 'user', content: 'hi' }],
});

void test('the endpoint answers a sellerless selection with a reason and keeps the code', async () => {
  const server = await startFreeBuyerHttp(
    async () => {
      throw new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.NO_CANDIDATES,
      });
    },
    { selection: SELECTION, maxTokens: 10 },
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    const response = await operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: CHAT,
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error.code, SELLER_SELECTION_CODES.NO_CANDIDATES);
    assert.notEqual(body.error.message, SELLER_SELECTION_CODES.NO_CANDIDATES);
    assert.equal(
      body.error.message,
      chatErrorReason(SELLER_SELECTION_CODES.NO_CANDIDATES),
    );
  } finally {
    await server.close();
  }
});

void test('a stream that fails mid-answer carries the reason instead of the bare code', async () => {
  const server = await startFreeBuyerHttp(
    async () => assert.fail('no result'),
    { selection: SELECTION, maxTokens: 10 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      stream: async (_input, _signal, onDelta) => {
        await onDelta('first');
        throw new FreeClientError(
          FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE,
          true,
          true,
          { reason: FREE_EXECUTION_STOP_REASONS.ENGINE_INTERRUPTED },
        );
      },
    },
  );
  try {
    const response = await operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'synthetic',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }),
    });
    const text = await response.text();
    const last = text.trim().split('\n\n').at(-1) ?? '';
    const error = JSON.parse(last.replace(/^data: /, '')).error;
    assert.equal(error.code, FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE);
    assert.notEqual(error.message, FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE);
    assert.equal(
      error.message,
      chatErrorReason(FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE),
    );
  } finally {
    await server.close();
  }
});

void test('every known buyer error code has a one-line reason', () => {
  const catalogs = [
    SELLER_SELECTION_CODES,
    FREE_BUYER_CODES,
    FREE_EXECUTION_CODES,
    PAID_EXECUTION_CODES,
    PAID_BUYER_CODES,
    BUYER_ROUTING_CODES,
  ];
  for (const catalog of catalogs)
    for (const code of Object.values(catalog)) {
      const reason = chatErrorReason(code);
      assert.ok(reason, `missing reason for ${code}`);
      assert.ok(!reason.includes(code), `reason for ${code} repeats the code`);
    }
});

void test('each reason names who produced the code', () => {
  const expected: [Parameters<typeof chatErrorReason>[0], string][] = [
    [FREE_BUYER_CODES.TIMEOUT, 'The request timed out.'],
    [
      FREE_BUYER_CODES.TOO_LARGE,
      "The request or the answer exceeded this endpoint's size limit.",
    ],
    [
      FREE_EXECUTION_CODES.PEER,
      'The seller could not be reached at its verified identity or allowed route.',
    ],
    [PAID_EXECUTION_CODES.TIMEOUT, 'The request timed out.'],
    [
      PAID_EXECUTION_CODES.PEER,
      'The seller could not be reached at its verified identity or allowed route.',
    ],
    [PAID_EXECUTION_CODES.NOT_PAID, "The seller's quote is not a paid offer."],
    [
      PAID_EXECUTION_CODES.PAYMENT_REJECTED,
      'The seller reported that the payment was rejected.',
    ],
    [
      PAID_EXECUTION_CODES.PAYMENT_UNAVAILABLE,
      'The seller reported that the payment was unavailable.',
    ],
    [
      PAID_EXECUTION_CODES.PAYMENT_MISMATCH,
      'The seller reported that the payment did not match the quote.',
    ],
    [
      PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
      'The request exceeded the allowed budget.',
    ],
    [
      PAID_BUYER_CODES.UNSUPPORTED,
      'This buyer is not configured to pay sellers.',
    ],
    [
      PAID_BUYER_CODES.UNAUTHORIZED,
      'This API key was not issued by this Gyblos buyer or is for the other network. If you use the Gyblos app, press Connect again there.',
    ],
  ];
  for (const [code, reason] of expected)
    assert.equal(chatErrorReason(code), reason, code);
});

void test('a code that is an inherited object member has no reason', () => {
  const code = 'toString' as Parameters<typeof chatErrorReason>[0];
  assert.equal(chatErrorReason(code), undefined);
});

void test('a request without the bearer token gets the unauthorized reason', async () => {
  const server = await startFreeBuyerHttp(
    async () => assert.fail('no request reaches the executor'),
    { selection: SELECTION, maxTokens: 10 },
    { port: 0, token: 'synthetic-owner-key' },
  );
  try {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: CHAT,
    });
    assert.equal(response.status, 401);
    const body = await response.json();
    assert.equal(body.error.code, PAID_BUYER_CODES.UNAUTHORIZED);
    assert.equal(
      body.error.message,
      chatErrorReason(PAID_BUYER_CODES.UNAUTHORIZED),
    );
    assert.notEqual(body.error.message, PAID_BUYER_CODES.UNAUTHORIZED);
  } finally {
    await server.close();
  }
});

void test('an unreadable index is a request never sent, unless the question already left', async () => {
  for (const sent of [false, true]) {
    const server = await startFreeBuyerHttp(
      async (_input, _signal, _onDelta, model) => {
        if (sent) dispatchSent(model?.dispatch);
        throw new DiscoveryError(DISCOVERY_ERROR_CODES.UNAVAILABLE);
      },
      { selection: SELECTION, maxTokens: 10 },
      { port: 0, token: OPERATOR_TOKEN },
    );
    try {
      const response = await operatorFetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: CHAT,
      });
      const { error } = await response.json();
      assert.deepEqual(
        [response.status, error.code, error.gyblos_never_sent, error.message],
        [
          503,
          FREE_BUYER_CODES.UNAVAILABLE,
          !sent,
          chatErrorReason(FREE_BUYER_CODES.UNAVAILABLE),
        ],
      );
    } finally {
      await server.close();
    }
  }
});

void test('the unverified seller sentence is used only while nothing was sent', () => {
  const refusal = new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.UNVERIFIED,
  });
  const unsent = chatErrorView(refusal, undefined, {
    paid: true,
    dispatched: false,
  });
  assert.equal(unsent.code, SELLER_SELECTION_CODES.UNVERIFIED);
  assert.equal(unsent.neverSent, true);
  assert.equal(unsent.uncharged, true);
  const sent = chatErrorView(refusal, undefined, {
    paid: true,
    dispatched: true,
    asked: true,
  });
  assert.equal(sent.code, SELLER_SELECTION_CODES.NO_CANDIDATES);
  assert.equal(sent.neverSent, false);
  assert.equal(sent.uncharged, undefined);
});
