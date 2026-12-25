import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SELLER_FAILURES } from '@gyblos/buyer/constants';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { refusals } from '@gyblos/buyer/session-retirement';
import { HTTP_STATUS } from '@gyblos/config';
import {
  UnsentLongRequestError,
  UnsentPausedSellerError,
} from '@gyblos/node/buyer-session';
import {
  CONTROL_CODES,
  FREE_EXECUTION_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { askWithFree, REFUSALS, UNREAD } from './support/free-fallback';
import { POOL } from './support/session-retirement';

const COOLING_MS = 30_000;
const refusedView = async (
  refusal: () => Error,
  options: Parameters<typeof askWithFree>[2],
) =>
  classifyPaidError(
    await askWithFree(refusal, REASONING_LEVELS.HIGH, options).catch(
      (error: unknown) => error,
    ),
  );
for (const [reason, refusal] of [...REFUSALS, ...UNREAD])
  void test(`a free seller that does not take the question leaves the refusal in place, open to a retry: ${reason}`, async () => {
    const direct = classifyPaidError(refusal());
    for (const cooling of [undefined, Date.now() + COOLING_MS]) {
      const view = await refusedView(refusal, { passes: true, cooling });
      assert.equal(view?.code, direct?.code);
      assert.deepEqual(view?.wallet, direct?.wallet);
      assert.equal(view?.status, HTTP_STATUS.serviceUnavailable);
      assert.equal(view?.neverSent, true);
      assert.equal(view?.cooldownUntil, cooling);
    }
  });

const [, [, SHORT]] = REFUSALS;
void test('a wallet refusal can be retried only while a seller that may be free is away', async () => {
  const cooling = Date.now() + COOLING_MS;
  const busy = { reject: true, busyFor: 1 };
  const { UNKNOWN } = SELLER_FAILURES;
  for (const [options, until] of [
    [{ free: false, cooling }, cooling],
    [{ ...busy, cooling }, cooling],
    [busy, undefined],
    [{ ...busy, missedAs: UNKNOWN }, undefined],
    [{ ...busy, missedAs: SELLER_FAILURES.IDENTITY }, undefined],
    [{ reject: true, limitedFor: 1 }, 1],
  ] as const) {
    const away = await refusedView(SHORT, options);
    assert.equal(away?.status, HTTP_STATUS.serviceUnavailable);
    assert.equal(away?.cooldownUntil, until);
    assert.equal(away?.wallet?.deposit_address, 'buyer');
    assert.match(away?.detail ?? '', /ask again in a moment/u);
  }
  for (const options of [
    { free: false },
    { ...busy, missedAs: CONTROL_CODES.TOOLS },
    { ...busy, missedAs: CONTROL_CODES.TOO_SLOW },
  ]) {
    const view = await refusedView(SHORT, options);
    assert.equal(view?.status, HTTP_STATUS.paymentRequired);
  }
});

void test('a question too long for the free seller says so, so that an agent can compact it', async () => {
  const view = await refusedView(SHORT, { tooLong: true });
  assert.equal(view, undefined);
  await assert.rejects(
    askWithFree(SHORT, REASONING_LEVELS.HIGH, { tooLong: true }),
    { code: FREE_EXECUTION_CODES.LIMIT },
  );
});

for (const other of [
  new UnsentLongRequestError('B', undefined),
  new UnsentPausedSellerError('B', undefined),
])
  void test(`another paid seller that passes the question over keeps its own error: ${other.name}`, async () => {
    for (const level of [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH]) {
      const options = { free: false, other: () => other };
      await assert.rejects(
        askWithFree(SHORT, level, options),
        (error) => error === other,
      );
    }
  });

void test('a question that a seller already received is never reported as open to a retry', async () => {
  const [refusal, received] = [SHORT(), new Error('received')];
  const missedFree = () => ({ error: new Error('away'), away: true });
  const long = refusals({}, { ...POOL, missedFree });
  await assert.rejects(
    long.paid('A', async () => {
      throw refusal;
    }),
  );
  const fail = long.fail((error) => (error === refusal ? received : error));
  assert.throws(
    () => fail(refusal),
    (error) => error === received,
  );
});

void test('a free seller that received the question keeps its own error', async () => {
  const received = new FreeClientError(FREE_EXECUTION_CODES.ENGINE, true);
  await assert.rejects(
    askWithFree(SHORT, REASONING_LEVELS.HIGH, { received }),
    (error) => error === received,
  );
});
