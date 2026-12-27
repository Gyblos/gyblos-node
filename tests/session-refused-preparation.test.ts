import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { NEVER_SENT_REASON, neverSentText } from '@gyblos/desktop/never-sent';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { policy } from './support/desktop-paid-chat';
import { multisellerLoopback } from './support/multiseller-session';

const LONG_TOKENS = 400;
const BUSY: readonly string[] = [SESSION_CODES.BUSY, PAID_EXECUTION_CODES.BUSY];

void test('a seller that refuses to prepare a long question does not choose what the buyer says', async (t) => {
  const f = await multisellerLoopback();
  const pool = createBuyerSessionPool(f.options);
  t.after(async () => {
    await pool.close();
    await f.close();
  });
  const offer = f.offers[0]!;
  await pool.execute(await offer.quote(1), offer.input, t.signal);
  let refused: BatchChannelError | undefined;
  const { live } = offer;
  Object.defineProperty(offer, 'live', {
    get() {
      if (refused) throw refused;
      return live;
    },
  });
  const said = new Map<string, unknown>();
  const codes = [
    ...Object.values(SESSION_CODES),
    ...Object.values(PAID_EXECUTION_CODES),
  ];
  for (const [index, code] of codes.entries()) {
    refused = undefined;
    const quote = await offer.quote(index + 2, {
      maxAtomic: '4000',
      maxTokens: LONG_TOKENS,
    });
    refused = new BatchChannelError(code);
    const error = await pool
      .execute(quote, { ...offer.input, maxTokens: LONG_TOKENS }, t.signal)
      .then(
        () => assert.fail('the question was answered'),
        (failure: unknown) => failure,
      );
    if (BUSY.includes(code)) {
      assert.ok(error instanceof UnsentSellerBusyError);
      continue;
    }
    const view = classifyPaidError(error);
    assert.equal(view?.neverSent, true, code);
    said.set(code, [
      view?.code,
      desktopBuyerFailure(
        { code: view?.code, [BUYER_API.NEVER_SENT_FIELD]: true },
        policy,
      ).message,
    ]);
  }
  assert.deepEqual(f.a.calls, ['deposit']);
  assert.equal(offer.generations(), 1);
  const expected = new Map<string, unknown>(
    [...said.keys()].map((code) => [
      code,
      [
        SESSION_CODES.UNAVAILABLE,
        neverSentText(NEVER_SENT_REASON.NOT_PREPARED),
      ],
    ]),
  );
  expected.set(PAID_EXECUTION_CODES.BUDGET_EXHAUSTED, [
    PAID_BUYER_CODES.SELLER_PAUSED,
    neverSentText(NEVER_SENT_REASON.SELLER_PAUSED),
  ]);
  expected.set(PAID_EXECUTION_CODES.EXPIRED, [
    PAID_EXECUTION_CODES.EXPIRED,
    'The seller quote expired before payment. Refresh the listing and send your message again.',
  ]);
  assert.deepEqual(said, expected);
});
