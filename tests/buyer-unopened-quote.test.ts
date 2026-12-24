import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { prepareSellerChannel } from '@gyblos/buyer/session-prepare';
import { refusals } from '@gyblos/buyer/session-retirement';
import {
  ClosedChannelQuoteError,
  ExpiredFundedQuoteError,
  UnopenedQuoteError,
} from '@gyblos/node/batch-buyer';
import {
  InsufficientWalletBalanceError,
  PaidBuyerError,
} from '@gyblos/node/buyer-paid-error';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { priced } from './support/requote-fixtures';
import { none, POOL } from './support/session-retirement';

void test('a question that has to close two channels is quoted again after each one, and the new quotes have a limit', async () => {
  for (const closes of [2, 4]) {
    const attempts: boolean[] = [];
    let requotes = 0;
    const asked = requotedPaidAttempt(
      async (_winner, requoted) => {
        attempts.push(requoted);
        if (attempts.length <= closes)
          throw new ClosedChannelQuoteError('seller-a');
        return 'answer';
      },
      priced('first', '10', '20'),
      async () => priced(`new-${++requotes}`, '10', '20'),
    );
    if (closes === 2) assert.equal(await asked, 'answer');
    else await assert.rejects(asked, ClosedChannelQuoteError);
    assert.deepEqual(
      attempts,
      Array.from({ length: closes === 2 ? 3 : 4 }, () => false),
    );
    assert.equal(requotes, attempts.length - 1);
  }
});

void test('a refusal after a closed channel reaches the person as the first attempt would report it', async () => {
  const refusal = new InsufficientWalletBalanceError({
    required_atomic: '2',
    balance_atomic: '1',
    network: 'test-network',
    mint: 'test-mint',
    deposit_address: 'test-deposit-address',
  });
  let runs = 0;
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        if (++runs === 1) throw new ClosedChannelQuoteError('seller-a');
        throw refusal;
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
    ),
    (error: unknown) => error === refusal,
  );
  assert.equal(runs, 2);
});

void test('each new quote is compared with the first one', async () => {
  const compared: string[] = [];
  let runs = 0;
  await requotedPaidAttempt(
    async () => {
      if (++runs <= 2) throw new ClosedChannelQuoteError('seller-a');
      return 'answer';
    },
    priced('first', '10', '20'),
    async (previous) => {
      compared.push(previous.label);
      return priced(`new-${runs}`, '10', '20');
    },
  );
  assert.deepEqual(compared, ['first', 'first']);
});

void test('a quote that expires after the deposit is quoted again even when a closed channel already took one new quote, and only once', async () => {
  for (const expiries of [1, 2]) {
    const attempts: boolean[] = [];
    let requotes = 0;
    const asked = requotedPaidAttempt(
      async (_winner, requoted) => {
        attempts.push(requoted);
        if (attempts.length === 1)
          throw new ClosedChannelQuoteError('seller-a');
        if (attempts.length <= 1 + expiries)
          throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
        return 'answer';
      },
      priced('first', '10', '20'),
      async () => priced(`new-${++requotes}`, '10', '20'),
    );
    if (expiries === 1) assert.equal(await asked, 'answer');
    else await assert.rejects(asked, { code: PAID_EXECUTION_CODES.EXPIRED });
    assert.deepEqual(attempts, [false, false, true]);
    assert.equal(requotes, 2);
  }
});

void test('an unopened quote after a deposit stays with the seller that was paid', async () => {
  const failures = [
    new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED),
    new UnopenedQuoteError('seller-a'),
  ];
  const long = refusals({}, POOL, async () => [], none);
  await assert.rejects(
    long.paid('seller-a', () =>
      requotedPaidAttempt(
        async () => {
          throw failures.shift()!;
        },
        { ...priced('first', '10', '20'), nodeId: 'seller-a' },
        async () => ({ ...priced('second', '10', '20'), nodeId: 'seller-a' }),
      ),
    ),
    { code: PAID_EXECUTION_CODES.EXPIRED },
  );
  assert.equal(long.takeRefusal(), false);
});

void test('a seller that gives no new quote before any deposit is passed over, and a price rise still reaches the person', async () => {
  const long = refusals({}, POOL, async () => [], none);
  const asked = (failure: Error) =>
    long.paid('seller-a', () =>
      requotedPaidAttempt(
        async () => {
          throw new UnopenedQuoteError('seller-a');
        },
        { ...priced('first', '10', '20'), nodeId: 'seller-a' },
        async () => {
          throw failure;
        },
      ),
    );
  assert.equal(
    await asked(new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED)),
    undefined,
  );
  assert.equal(long.takeRefusal(), true);
  const rise = new UnsentSellerChoiceError(
    SESSION_CODES.PRICE_CHANGED,
    'seller-a',
  );
  await assert.rejects(asked(rise), (error) => error === rise);
});

void test('a seller that gives no new quote after its channel closed ends as an expired quote when no other seller is left', async () => {
  const long = refusals({}, POOL, async () => [], none);
  const answer = await long.paid('seller-a', () =>
    requotedPaidAttempt(
      async () => {
        throw new ClosedChannelQuoteError('seller-a');
      },
      { ...priced('first', '10', '20'), nodeId: 'seller-a' },
      async () => {
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      },
    ),
  );
  assert.equal(answer, undefined);
  const closed = (nodeId?: string) =>
    new UnsentSellerChoiceError(SESSION_CODES.CLOSED, nodeId);
  const ended = long.fail((error) => error);
  for (const last of [
    new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE),
    closed('seller-a'),
    closed(),
  ])
    assert.throws(() => ended(last), { code: PAID_EXECUTION_CODES.EXPIRED });
  const other = closed('seller-b');
  assert.throws(
    () => ended(other),
    (error) => error === other,
  );
});

void test('picking a seller asks for a new quote after each channel it closes, and the new quotes have a limit', async () => {
  for (const closes of [2, 4]) {
    let quotes = 0;
    const prepared = prepareSellerChannel(
      {
        sessionAccess: {
          check: async () => {
            if (++quotes <= closes) throw new UnopenedQuoteError('seller-a');
            return false;
          },
        },
      } as unknown as Parameters<typeof prepareSellerChannel>[0],
      {},
      {} as Parameters<typeof prepareSellerChannel>[2],
      { selections: new Map(), sending: new Map() },
      { nodeId: 'seller-a' },
      new AbortController().signal,
    );
    if (closes === 2)
      await assert.rejects(prepared, { code: FREE_BUYER_CODES.CANCELLED });
    else await assert.rejects(prepared, UnopenedQuoteError);
    assert.equal(quotes, closes === 2 ? 3 : 4);
  }
});
