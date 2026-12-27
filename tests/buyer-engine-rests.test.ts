import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { SELLER_FAILURE_PHASES } from '@gyblos/buyer/constants';
import { engineRests } from '@gyblos/buyer/engine-rests';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { paidRequote } from '@gyblos/buyer/paid-attempt';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import { bounded } from '@gyblos/node/operation';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { batchConversation } from './support/batch-conversation';
import { noUnresolved } from './support/requote-fixtures';

const NODE_ID = 'seller-a';
const PRICE_MS = 5;
const DEADLINE_MS = 5_000;

function rests(priceMs?: number) {
  const pauses: number[] = [];
  let clock = 0;
  const wait = busyWait(undefined, {
    now: () => clock,
    pause: async (ms) => {
      pauses.push(ms);
      clock += ms;
    },
  });
  return { wait, pauses, rest: engineRests(wait, undefined, priceMs) };
}

void test('a try has a limited time to get a price, which ends without ending the question', async () => {
  const caller = new AbortController();
  const { rest } = rests(PRICE_MS);
  const limit = await rest(NODE_ID, caller.signal, false);
  assert.ok(limit);
  if (!limit.aborted)
    await once(limit, 'abort', { signal: AbortSignal.timeout(DEADLINE_MS) });
  assert.equal(caller.signal.aborted, false);
});

void test('a try waits at most 10 seconds for a price', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  await rests().rest(NODE_ID, new AbortController().signal, false);
  assert.deepEqual(
    timeout.mock.calls.map((call) => call.arguments),
    [[10_000]],
  );
});

void test('cancelling the question ends the wait for a price', async () => {
  const caller = new AbortController();
  const limit = await rests().rest(NODE_ID, caller.signal, false);
  assert.equal(limit?.aborted, false);
  caller.abort();
  assert.equal(limit.aborted, true);
});

void test('a seller that is busy with other questions is waited for as any busy seller, without another pause', async () => {
  const { signal } = new AbortController();
  const { wait, pauses, rest } = rests();
  await rest(NODE_ID, signal, false);
  wait.watching(undefined).onSellerFailure({
    nodeId: NODE_ID,
    phase: SELLER_FAILURE_PHASES.QUOTE,
    code: CONTROL_CODES.BUSY,
  });
  assert.equal(await rest(NODE_ID, signal, true), signal);
  assert.deepEqual(pauses, [2_000]);
  assert.notEqual(await rest(NODE_ID, signal, false), signal);
  assert.deepEqual(pauses, [2_000, 5_000]);
  assert.notEqual(await rest(NODE_ID, signal, true), signal);
});

for (const phase of ['price', 'price after a refusal'] as const)
  void test(`a wait for a ${phase} that runs out of time ends as an expired quote`, async (t) => {
    const f = await batchConversation();
    t.after(f.close);
    const first = await f.quote(1);
    const limit = new AbortController();
    let rereads = 0;
    const until = async (signal: AbortSignal): Promise<never> => {
      setImmediate(() => limit.abort(new Error('synthetic limit')));
      await once(signal, 'abort');
      throw signal.reason;
    };
    const requote = paidRequote(
      async (_excluded, signal): Promise<BuyerQuoteWinner> => {
        if (phase === 'price') return until(signal);
        throw new FreeSelectionFailure({
          ok: false,
          code: SELLER_SELECTION_CODES.PINNED_REJECTED,
        });
      },
      new AbortController().signal,
      false,
      noUnresolved,
      undefined,
      async (_excluded, signal) => {
        rereads++;
        return until(signal);
      },
    );
    await assert.rejects(
      requote({ nodeId: first.offer.nodeId, quote: first }, limit.signal),
      ExpiredFundedQuoteError,
    );
    assert.equal(rereads, phase === 'price' ? 0 : 1);
  });

void test('a seller out of reach does not hold a try longer than its limit', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const requote = paidRequote(
    () => new Promise<BuyerQuoteWinner>(() => {}),
    new AbortController().signal,
    false,
    noUnresolved,
  );
  const outcome = requote(
    { nodeId: first.offer.nodeId, quote: first },
    AbortSignal.timeout(PRICE_MS),
  );
  await assert.rejects(
    bounded(outcome, AbortSignal.timeout(DEADLINE_MS)),
    ExpiredFundedQuoteError,
  );
});
