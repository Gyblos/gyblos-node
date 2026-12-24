import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_METHODS,
  buildBatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';

import { parallelChannels } from '../support/seller-parallel-channels';
import { within } from '../support/test-deadline';

void test('a buyer cannot read, close or spend the channel of another buyer that is being answered', async (t) => {
  const f = await parallelChannels(t);
  await f.ask(0, 1, 'open');
  await f.ask(1, 1, 'open');
  const slow = f.hold('slow');
  const first = f.ask(0, 2, 'slow');
  first.catch(() => {});
  await within(slow.entered);
  const victim = await f.saved(0);
  const own = await f.saved(1);
  const generations = f.offers[0]!.generations();
  const { channelId } = victim;
  const quotes = [await f.offers[1]!.quote(7), await f.offers[0]!.quote(8)];
  const calls = [
    () =>
      f.exchange(1, { method: BATCH_METHODS.SNAPSHOT, params: { channelId } }),
    () => f.exchange(1, { method: BATCH_METHODS.CLOSE, params: { channelId } }),
    () =>
      f.exchange(1, {
        method: BATCH_METHODS.EXECUTE,
        params: buildBatchExecutionRequest(
          channelId,
          quotes[0]!,
          f.offers[1]!.input,
        ),
      }),
    () =>
      f.exchange(1, {
        method: BATCH_METHODS.EXECUTE,
        params: buildBatchExecutionRequest(
          own.channelId,
          quotes[1]!,
          f.offers[0]!.input,
        ),
      }),
  ];
  const outcomes: PromiseSettledResult<unknown>[] = [];
  for (const call of calls)
    outcomes.push(...(await within(Promise.allSettled([call()]))));
  t.diagnostic(
    JSON.stringify(
      outcomes.map((o) => (o.status === 'rejected' ? o.reason.code : 'DONE')),
    ),
  );
  assert.ok(outcomes.every(({ status }) => status === 'rejected'));
  assert.deepEqual(await f.saved(0), victim);
  assert.deepEqual(await f.saved(1), own);
  assert.equal(f.offers[0]!.generations(), generations);
  slow.release();
  assert.equal((await within(first)).value.text, 'slow');
});
