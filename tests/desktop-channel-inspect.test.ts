import assert from 'node:assert/strict';
import test from 'node:test';

import { inspectDesktopChannel } from '@gyblos/desktop/funding-client';
import { CHANNEL_INSPECT_DIAGNOSTICS } from '@gyblos/desktop/funding-constants';
import { DESKTOP_X402 } from '@gyblos/desktop/x402-model';
import {
  BUYER_API,
  parseBuyerSellerChoice,
  type BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import { MODEL_IDS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { policy, token } from './support/desktop-paid-chat';

const { phases: PHASES, codes: CODES } = CHANNEL_INSPECT_DIAGNOSTICS;
const CHANNEL_ID = '11111111111111111111111111111111';
const UNVERIFIED = {
  blocker: SESSION_CODES.STATUS_UNKNOWN,
  channelRemainingAtomic: null,
};

function seller(): BuyerSellerChoice {
  return parseBuyerSellerChoice(
    {
      owner: CHANNEL_ID,
      nodeId: 'b'.repeat(64),
      modelId: MODEL_IDS.QWEN3_0_6B,
      variant: null,
      quantization: null,
      contextTokens: 128,
      expiresAt: Date.now() + 60_000,
      inputAtomicPerMtok: '1',
      outputAtomicPerMtok: '1',
    },
    Date.now(),
  );
}
function connection() {
  return {
    url: new URL('http://127.0.0.1:8090/v1/chat/completions'),
    token,
    policy,
  };
}
function recorder() {
  const events: [string, string][] = [];
  const records: DiagnosticRecord[] = [];
  return {
    events,
    records,
    sink: (record: DiagnosticRecord) => {
      records.push(record);
      events.push([record.phase, record.code]);
    },
  };
}
function answering(response: () => Response): typeof fetch {
  return async (url, init) => {
    assert.equal(
      new Headers(init?.headers).get(BUYER_API.CHANNEL_PICKER_HEADER),
      '1',
    );
    assert.equal(
      new URL(String(url)).pathname,
      BUYER_API.CHANNEL_ELIGIBILITY_PATH,
    );
    return response();
  };
}
const unused: typeof fetch = async () => {
  throw new Error('The request must not be sent.');
};

void test('a healthy buyer answer is returned without a failure report', async () => {
  const log = recorder();
  const result = await inspectDesktopChannel(
    connection(),
    seller(),
    answering(() =>
      Response.json({
        blocker: null,
        channelRemainingAtomic: '500000',
        channelId: CHANNEL_ID,
      }),
    ),
    () => true,
    log.sink,
  );
  assert.deepEqual(result, {
    blocker: null,
    channelRemainingAtomic: '500000',
    channelId: CHANNEL_ID,
  });
  assert.deepEqual(log.events, []);
});

void test('a missing connection reports no connection and keeps the unverified status', async () => {
  const log = recorder();
  assert.deepEqual(
    await inspectDesktopChannel(null, seller(), unused, () => true, log.sink),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.CONNECTION, CODES.NO_CONNECTION]]);
});

void test('a connection replaced before the request reports a stale connection', async () => {
  const log = recorder();
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      unused,
      () => false,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.CONNECTION, CODES.STALE_CONNECTION]]);
});

void test('a request past its deadline reports a timeout', async () => {
  const log = recorder();
  const timedOut: typeof fetch = async () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  };
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      timedOut,
      () => true,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.REQUEST, CODES.TIMEOUT]]);
});

void test('a failed request reports only its static code, never the error text', async () => {
  const log = recorder();
  const broken: typeof fetch = async () => {
    throw new Error('canary-socket-detail');
  };
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      broken,
      () => true,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.REQUEST, CODES.REQUEST_FAILED]]);
  assert.equal(JSON.stringify(log.records).includes('canary'), false);
});

void test('each buyer refusal status reports its own static code', async () => {
  for (const [status, code] of [
    [412, CODES.POLICY_CHANGED],
    [400, CODES.REJECTED],
    [401, CODES.UNAUTHORIZED],
    [403, CODES.FORBIDDEN],
    [503, CODES.UNAVAILABLE],
    [421, CODES.UNEXPECTED_STATUS],
  ] as const) {
    const log = recorder();
    assert.deepEqual(
      await inspectDesktopChannel(
        connection(),
        seller(),
        answering(() =>
          Response.json({ error: { code: 'SYNTHETIC' } }, { status }),
        ),
        () => true,
        log.sink,
      ),
      UNVERIFIED,
    );
    assert.deepEqual(log.events, [[PHASES.RESPONSE, code]]);
  }
});

void test('an answer that does not match the channel schema reports an invalid response', async () => {
  for (const body of [
    () =>
      Response.json({ blocker: 'not-a-code', channelRemainingAtomic: null }),
    () => new Response('not json', { status: 200 }),
  ]) {
    const log = recorder();
    assert.deepEqual(
      await inspectDesktopChannel(
        connection(),
        seller(),
        answering(body),
        () => true,
        log.sink,
      ),
      UNVERIFIED,
    );
    assert.deepEqual(log.events, [[PHASES.RESPONSE, CODES.INVALID_RESPONSE]]);
  }
});

void test('a body that breaks while it is read reports a failed request, not an invalid answer', async () => {
  const log = recorder();
  const broken = answering(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new TypeError('canary-stream-detail'));
          },
        }),
        { status: 200 },
      ),
  );
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      broken,
      () => true,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.REQUEST, CODES.REQUEST_FAILED]]);
  assert.equal(JSON.stringify(log.records).includes('canary'), false);
});

void test('a connection replaced while its answer is read reports a stale connection, not an invalid answer', async () => {
  const log = recorder();
  let checks = 0;
  const replacedAfterFirstCheck = () => {
    checks += 1;
    return checks === 1;
  };
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      answering(() =>
        Response.json({ blocker: 'not-a-code', channelRemainingAtomic: null }),
      ),
      replacedAfterFirstCheck,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.CONNECTION, CODES.STALE_CONNECTION]]);
});

void test('a fetch that resolves to something other than an answer keeps the unverified status', async () => {
  const log = recorder();
  const notAnswer = (async () => undefined) as unknown as typeof fetch;
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      notAnswer,
      () => true,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.REQUEST, CODES.REQUEST_FAILED]]);
});

void test('a connection replaced after a valid answer is read reports a stale connection', async () => {
  const log = recorder();
  let checks = 0;
  const replacedAfterFirstCheck = () => {
    checks += 1;
    return checks === 1;
  };
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      answering(() =>
        Response.json({
          blocker: null,
          channelRemainingAtomic: '500000',
          channelId: CHANNEL_ID,
        }),
      ),
      replacedAfterFirstCheck,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.CONNECTION, CODES.STALE_CONNECTION]]);
});

void test('a body that runs past its deadline while it is read reports a timeout', async () => {
  const log = recorder();
  const stalled = answering(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(
              new DOMException('The operation timed out.', 'TimeoutError'),
            );
          },
        }),
        { status: 200 },
      ),
  );
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      stalled,
      () => true,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.REQUEST, CODES.TIMEOUT]]);
});

void test('a body over the response cap reports an invalid answer, never its text', async () => {
  const log = recorder();
  const oversized = new TextEncoder().encode(
    'canary-body-detail' + 'x'.repeat(DESKTOP_X402.MAX_RESPONSE),
  );
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      answering(() => new Response(oversized, { status: 200 })),
      () => true,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.RESPONSE, CODES.INVALID_RESPONSE]]);
  assert.equal(JSON.stringify(log.records).includes('canary'), false);
});

void test('an answer without a body reports an invalid answer', async () => {
  const log = recorder();
  assert.deepEqual(
    await inspectDesktopChannel(
      connection(),
      seller(),
      answering(() => new Response(null, { status: 200 })),
      () => true,
      log.sink,
    ),
    UNVERIFIED,
  );
  assert.deepEqual(log.events, [[PHASES.RESPONSE, CODES.INVALID_RESPONSE]]);
});
