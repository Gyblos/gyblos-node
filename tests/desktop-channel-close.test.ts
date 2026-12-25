import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  closeThroughBuyer,
  desktopChannelClose,
} from '@gyblos/desktop/channels-close';
import {
  CHANNEL_CLOSE_LIMITS,
  CHANNEL_CLOSE_PHASES,
} from '@gyblos/desktop/channels-constants';
import { channelCloseHandlers } from '@gyblos/desktop/channels-handlers';
import {
  CHANNEL_CLOSE_OUTCOME,
  parseDesktopChannelClose,
} from '@gyblos/desktop/channels-model';
import type { BuyerChannelRow } from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const NODE = 'ab'.repeat(32);
const CHANNEL = '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf';
const ROW: BuyerChannelRow = {
  sellerNodeId: NODE,
  seller: 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb',
  channelId: CHANNEL,
  state: BUYER_CHANNEL_STATES.OPEN,
  usedAtomic: '250000',
  depositAtomic: '1000000',
  depositPending: false,
  refundSettled: false,
  expiresAt: 10_000_000,
  returnsAtomic: '750000',
  withdrawDelaySeconds: 900,
  legacy: false,
};

function sidecar(reply: (message: { id: string; nodeId: string }) => unknown) {
  const posted: unknown[] = [];
  let listener: ((message: unknown) => void) | null = null;
  return {
    posted,
    post(message: unknown) {
      posted.push(message);
      const request = message as { id: string; nodeId: string };
      queueMicrotask(() => {
        listener?.({ kind: BUYER_SIDECAR.READY });
        listener?.(reply(request));
      });
      return true;
    },
    listen(callback: (message: unknown) => void) {
      listener = callback;
      return () => {
        listener = null;
      };
    },
  };
}

void test('a close asks the running buyer once and waits only for its own reply', async () => {
  const buyer = sidecar(({ id }) => ({
    kind: BUYER_SIDECAR.CHANNEL_CLOSED,
    id,
    channelId: CHANNEL,
    settlement: { chargedAtomic: '250000', refundedAtomic: '750000' },
  }));
  assert.deepEqual(await closeThroughBuyer(buyer, NODE, 1000), {
    channelId: CHANNEL,
    settlement: { chargedAtomic: '250000', refundedAtomic: '750000' },
  });
  assert.equal(buyer.posted.length, 1);
  const [sent] = buyer.posted as { kind: string; nodeId: string }[];
  assert.equal(sent?.kind, BUYER_SIDECAR.CLOSE_CHANNEL);
  assert.equal(sent?.nodeId, NODE);
  const malformed = sidecar(({ id }) => ({
    kind: BUYER_SIDECAR.CHANNEL_CLOSED,
    id,
    code: 'private-canary',
  }));
  assert.deepEqual(await closeThroughBuyer(malformed, NODE, 1000), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  const silent = { post: () => true, listen: () => () => {} };
  assert.deepEqual(await closeThroughBuyer(silent, NODE, 5), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});

void test('closing settles, falls back to the wallet withdraw when the seller is silent, and refuses other states', async () => {
  const withdrawn: string[] = [];
  let reply: Awaited<ReturnType<typeof closeThroughBuyer>> = {
    channelId: CHANNEL,
    settlement: { chargedAtomic: '250000', refundedAtomic: '750000' },
  };
  let rows = [ROW];
  let asked = 0;
  const close = desktopChannelClose({
    rows: async () => rows,
    close: async () => {
      asked++;
      return reply;
    },
    withdraw: async (channelId) => {
      withdrawn.push(channelId);
    },
    lateFailed: () => {},
  });
  assert.deepEqual(await close(NODE), {
    outcome: CHANNEL_CLOSE_OUTCOME.CLOSED,
    refundedAtomic: '750000',
  });
  reply = { channelId: CHANNEL, settlement: null };
  assert.deepEqual(await close(NODE), {
    outcome: CHANNEL_CLOSE_OUTCOME.NO_ANSWER,
    withdrawDelaySeconds: 900,
  });
  assert.deepEqual(withdrawn, [CHANNEL]);
  reply = { code: SESSION_CODES.BUSY };
  assert.deepEqual(await close(NODE), {
    outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
    code: SESSION_CODES.BUSY,
  });
  assert.equal(asked, 3);
  for (const state of [
    BUYER_CHANNEL_STATES.OPENING,
    BUYER_CHANNEL_STATES.RETURNING,
    BUYER_CHANNEL_STATES.CLOSED,
    BUYER_CHANNEL_STATES.UNCERTAIN,
  ]) {
    rows = [{ ...ROW, state }];
    assert.deepEqual(await close(NODE), {
      outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
      code:
        state === BUYER_CHANNEL_STATES.UNCERTAIN
          ? SESSION_CODES.UNVERIFIED
          : SESSION_CODES.INVALID,
    });
  }
  rows = [{ ...ROW, state: BUYER_CHANNEL_STATES.EXPIRING }];
  reply = { channelId: CHANNEL, settlement: null };
  await close(NODE);
  assert.deepEqual(withdrawn, [CHANNEL, CHANNEL]);
  rows = [{ ...ROW, state: BUYER_CHANNEL_STATES.RECHARGING }];
  await close(NODE);
  assert.deepEqual(withdrawn, [CHANNEL, CHANNEL, CHANNEL]);
  assert.equal(asked, 5);
  rows = [];
  assert.deepEqual(await close(NODE), {
    outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
    code: SESSION_CODES.INVALID,
  });
});

void test('only the main frame closes or retries a channel by its seller node id, and failures stay static', async () => {
  let accepted = true;
  const failed: string[] = [];
  const closed: string[] = [];
  const retried: string[] = [];
  const handlers = channelCloseHandlers({
    accepts: () => accepted,
    async close(nodeId) {
      closed.push(nodeId);
      if (nodeId === 'cd'.repeat(32)) throw new Error('private-canary');
      return { outcome: CHANNEL_CLOSE_OUTCOME.CLOSED, refundedAtomic: '1' };
    },
    async retry(nodeId) {
      retried.push(nodeId);
      if (nodeId === 'cd'.repeat(32)) throw new Error('private-canary');
      return true;
    },
    failed: (phase) => failed.push(phase),
  });
  const event = { sender: {}, senderFrame: {} };
  assert.deepEqual(await handlers.close(event, [NODE]), {
    outcome: CHANNEL_CLOSE_OUTCOME.CLOSED,
    refundedAtomic: '1',
  });
  for (const args of [[], [NODE, 'x'], ['AB'.repeat(32)], ['https://x'], [7]])
    assert.equal(await handlers.close(event, args), null);
  const failure = await handlers.close(event, ['cd'.repeat(32)]);
  assert.deepEqual(failure, {
    outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.equal(await handlers.retry(event, [NODE]), true);
  assert.equal(await handlers.retry(event, ['cd'.repeat(32)]), false);
  assert.equal(await handlers.retry(event, ['nope']), false);
  accepted = false;
  assert.equal(await handlers.close(event, [NODE]), null);
  assert.equal(await handlers.retry(event, [NODE]), false);
  assert.deepEqual(closed, [NODE, 'cd'.repeat(32)]);
  assert.deepEqual(retried, [NODE, 'cd'.repeat(32)]);
  assert.deepEqual(failed, [
    CHANNEL_CLOSE_PHASES.CLOSE,
    CHANNEL_CLOSE_PHASES.RETRY,
  ]);
});

void test('the renderer accepts only a well-formed close outcome', () => {
  for (const good of [
    { outcome: CHANNEL_CLOSE_OUTCOME.CLOSED, refundedAtomic: '750000' },
    { outcome: CHANNEL_CLOSE_OUTCOME.NO_ANSWER, withdrawDelaySeconds: 900 },
    { outcome: CHANNEL_CLOSE_OUTCOME.FAILED, code: SESSION_CODES.BUSY },
  ])
    assert.deepEqual(parseDesktopChannelClose(good), good);
  for (const bad of [
    null,
    { outcome: 'closed' },
    { outcome: CHANNEL_CLOSE_OUTCOME.CLOSED, refundedAtomic: '-1' },
    { outcome: CHANNEL_CLOSE_OUTCOME.NO_ANSWER, withdrawDelaySeconds: -1 },
    { outcome: CHANNEL_CLOSE_OUTCOME.FAILED, code: 'anything' },
    { outcome: CHANNEL_CLOSE_OUTCOME.FAILED, code: SESSION_CODES.BUSY, x: 1 },
  ])
    assert.equal(parseDesktopChannelClose(bad), null);
});

void test('the desktop waits at least as long as the buyer may take to settle a close', () => {
  assert.ok(
    CHANNEL_CLOSE_LIMITS.replyMs >
      BATCH_SESSION_DEFAULTS.closeMs + BATCH_SESSION_DEFAULTS.operationMs,
  );
});

function lateSidecar(reply: (id: string) => unknown, afterMs: number) {
  let listener: ((message: unknown) => void) | null = null;
  return {
    listening: () => listener !== null,
    post(message: unknown) {
      const id =
        message && typeof message === 'object' && 'id' in message
          ? String(message.id)
          : '';
      setTimeout(() => listener?.(reply(id)), afterMs);
      return true;
    },
    listen(callback: (message: unknown) => void) {
      listener = callback;
      return () => {
        listener = null;
      };
    },
  };
}

void test('a seller that answers after the desktop stopped waiting still gets the wallet withdraw for the same channel only', async () => {
  const withdrawn: string[] = [];
  const run = async (channelId: string, settled: boolean) => {
    const buyer = lateSidecar(
      (id) => ({
        kind: BUYER_SIDECAR.CHANNEL_CLOSED,
        id,
        channelId,
        settlement: settled
          ? { chargedAtomic: '250000', refundedAtomic: '750000' }
          : null,
      }),
      20,
    );
    const close = desktopChannelClose({
      rows: async () => [ROW],
      close: (nodeId, late) => closeThroughBuyer(buyer, nodeId, 5, late),
      withdraw: async (id) => {
        withdrawn.push(id);
      },
      lateFailed: () => {},
    });
    assert.deepEqual(await close(NODE), {
      outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
      code: SESSION_CODES.UNAVAILABLE,
    });
    await delay(60);
    assert.equal(buyer.listening(), false);
  };
  await run(CHANNEL, false);
  assert.deepEqual(withdrawn, [CHANNEL]);
  await run(CHANNEL, true);
  await run('5b2MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf', false);
  assert.deepEqual(withdrawn, [CHANNEL]);
});

void test('a no-answer reply for another channel than the listed one withdraws nothing', async () => {
  const withdrawn: string[] = [];
  const close = desktopChannelClose({
    rows: async () => [ROW],
    close: async () => ({
      channelId: '5b2MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf',
      settlement: null,
    }),
    withdraw: async (id) => {
      withdrawn.push(id);
    },
    lateFailed: () => {},
  });
  assert.deepEqual(await close(NODE), {
    outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.deepEqual(withdrawn, []);
});

void test('a buyer that is not running is reported apart from a failed close', async () => {
  const stopped = {
    post: () => true,
    listen: () => null,
  };
  assert.equal(await closeThroughBuyer(stopped, NODE, 1000), null);
  const refused = {
    post: () => false,
    listen: () => () => {},
  };
  assert.equal(await closeThroughBuyer(refused, NODE, 1000), null);
  const close = desktopChannelClose({
    rows: async () => [ROW],
    close: async () => null,
    withdraw: async () => {},
    lateFailed: () => {},
  });
  const result = await close(NODE);
  assert.deepEqual(result, { outcome: CHANNEL_CLOSE_OUTCOME.NOT_RUNNING });
  assert.deepEqual(parseDesktopChannelClose(result), result);
  assert.deepEqual(
    parseDesktopChannelClose({
      outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
      code: SESSION_CODES.OPENING_PENDING,
    }),
    {
      outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
      code: SESSION_CODES.OPENING_PENDING,
    },
  );
});
