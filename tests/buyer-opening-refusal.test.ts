import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import {
  recoverBuyerOpening,
  UnsentOpeningError,
} from '@gyblos/node/buyer-opening-retry';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import {
  OPENING_STATUS,
  SESSION_CODES,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';

void test('a seller refused before any deposit reports its own code as never sent, with a reason to pick another seller', () => {
  const view = classifyPaidError(
    new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT),
  );
  assert.equal(view?.code, SESSION_CODES.FEE_PAYER_RENT);
  assert.equal(view?.neverSent, true);
  assert.match(view?.detail ?? '', /another seller/);
});

void test('a remote refusal for the fee payer is final: the opening is neither replayed nor polled on chain', async () => {
  let polled = 0;
  let sent = 0;
  const buyer = {
    snapshot: () => ({ cumulativeAtomic: '0', channelId: 'channel' }),
    openingRecovery: {
      pending: () => false,
      claim: async () => true,
      status: async () => {
        polled += 1;
        return OPENING_STATUS.ABSENT;
      },
    },
  } as unknown as SessionBuyer;
  const prepare = async () => async () => {
    sent += 1;
    throw new BatchChannelError(SESSION_CODES.FEE_PAYER_RENT, true);
  };
  await assert.rejects(
    recoverBuyerOpening(
      buyer,
      prepare,
      async () => {},
      new AbortController().signal,
    ),
    { code: SESSION_CODES.FEE_PAYER_RENT },
  );
  assert.equal(sent, 1);
  assert.equal(polled, 0);
});
