import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { UnsentOpeningError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { UnsentChannelRequestError } from '@gyblos/node/buyer-session';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import { askWithFree, REFUSALS, UNREAD } from './support/free-fallback';
import { market, none, POOL, prices, run } from './support/session-retirement';

function refusing(
  ports: Awaited<ReturnType<typeof market>>['ports'],
  refusal: () => Error,
) {
  return {
    ...ports,
    paid: async (...args: Parameters<typeof ports.paid>) => {
      const result = await ports.paid(...args);
      if (result === 'A') throw refusal();
      return result;
    },
  };
}

for (const [reason, refusal] of REFUSALS) {
  void test(`an unpinned request refused for ${reason} moves to a seller with a usable open channel`, async () => {
    const { ports, paid } = await market(['A', 'B', 'C'], { refused: [] });
    const routed = retiring
      .refusals({}, POOL, async () => ['C'], none)
      .route(refusing(ports, refusal));
    assert.equal((await run(routed))?.result, 'C');
    assert.deepEqual(paid, ['A', 'C']);
  });

  void test(`a refusal for ${reason} stands when no other seller holds a usable channel`, async () => {
    const { ports, paid } = await market(['A', 'B'], { refused: [] });
    const routed = retiring
      .refusals({}, POOL, async () => [], none)
      .route(refusing(ports, refusal));
    await assert.rejects(run(routed), (error) => error instanceof Error);
    assert.deepEqual(paid, ['A']);
  });

  void test(`a pinned request refused for ${reason} keeps refusing`, async () => {
    const { ports, paid } = await market(['A', 'C'], { refused: [] });
    const routed = retiring
      .refusals({}, { session: {} }, async () => ['C'], none)
      .route(refusing(ports, refusal));
    await assert.rejects(run(routed, 'A'), (error) => error instanceof Error);
    assert.deepEqual(paid, ['A']);
  });
}

void test('an unpinned request refused for the shared budget while its first seller is busy ends with that refusal', async (t) => {
  const { quote } = await batchQuote();
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: prices,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  const paid: string[] = [];
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    async select(excluded, _signal, policy) {
      const nodeId =
        policy.pinnedNodeId ?? ['B', 'A'].find((id) => !excluded.has(id));
      if (!nodeId || excluded.has(nodeId))
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      return { nodeId, quote };
    },
    async paid(winner) {
      paid.push(winner.nodeId);
      if (winner.nodeId === 'A') throw new UnsentChannelLimitError('A');
      throw new UnsentSellerBusyError('B', true);
    },
  };
  const routed = retiring.refusals({}, POOL, async () => [], none).route(ports);
  await assert.rejects(
    router.execute(routed, AbortSignal.timeout(1000)),
    (error) => error instanceof UnsentChannelLimitError,
  );
  assert.deepEqual(paid, ['B', 'A']);
});

for (const [reason, refusal] of REFUSALS)
  void test(`a question with a reasoning level refused for ${reason} is answered by a free seller`, async () => {
    const { HIGH, OFF } = REASONING_LEVELS;
    const code = { message: refusal().message };
    assert.equal(await askWithFree(refusal, HIGH), 'F');
    await assert.rejects(askWithFree(refusal, OFF), code);
    await assert.rejects(
      askWithFree(refusal, HIGH, { pinnedNodeId: 'A' }),
      code,
    );
  });

void test('a free seller that is busy, at its limit or still closing a connection is waited for, and no other busy seller is', async () => {
  const [, [, short]] = REFUSALS;
  const { HIGH } = REASONING_LEVELS;
  assert.equal(await askWithFree(short, HIGH, { busyFor: 2 }), 'F');
  assert.equal(await askWithFree(short, HIGH, { limitedFor: 1 }), 'F');
  assert.equal(await askWithFree(short, HIGH, { closing: true }), 'F');
  const quiet = { busyFor: 2, missedAs: SELLER_FAILURES.UNKNOWN };
  assert.equal(await askWithFree(short, HIGH, quiet), 'F');
  const seen = { paid: 0, pauses: 0, quotes: 0, held: 0 };
  await assert.rejects(
    askWithFree(short, HIGH, { busy: 'B', free: false }, seen),
    InsufficientWalletBalanceError,
  );
  assert.deepEqual(seen, { paid: 1, pauses: 0, quotes: 1, held: 0 });
});

void test('a preferred seller that cannot be paid gives way to a free seller', async () => {
  const [, [, short]] = REFUSALS;
  const options = { pinnedNodeId: 'A', softPin: true };
  assert.equal(await askWithFree(short, REASONING_LEVELS.HIGH, options), 'F');
});

for (const [reason, refusal] of UNREAD)
  void test(`a question with a reasoning level is answered by a free seller when ${reason}`, async () => {
    const { HIGH, OFF } = REASONING_LEVELS;
    const code = { message: refusal().message };
    assert.equal(await askWithFree(refusal, HIGH), 'F');
    for (const [level, options] of [
      [OFF, {}],
      [HIGH, { pinnedNodeId: 'A' }],
      [HIGH, { free: false }],
    ] as const) {
      const seen = { paid: 0, pauses: 0, quotes: 0, held: 0 };
      await assert.rejects(askWithFree(refusal, level, options, seen), code);
      assert.equal(seen.paid, 1);
    }
  });

void test('a question that waited for a channel opening that failed keeps that error', async () => {
  const failed = new UnsentOpeningError(SESSION_CODES.OPENING_RETURNED);
  const refusal = new UnsentChannelRequestError('A', failed);
  await assert.rejects(
    askWithFree(() => refusal, REASONING_LEVELS.HIGH),
    (error) => error === refusal,
  );
});
