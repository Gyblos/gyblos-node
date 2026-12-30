import assert from 'node:assert/strict';
import test from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  buyerChannelRows,
  unclosedChannels,
  type BuyerChannelRow,
} from '@gyblos/node/buyer-channels';
import { endedChannel } from '@gyblos/node/buyer-pool-return';
import {
  BUYER_CHANNEL_LISTING,
  BUYER_CHANNEL_STATES,
} from '@gyblos/node/constants';
import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionState,
} from '@gyblos/protocol/payment-session';

const EXPIRES_AT = 10_000_000;
const CHANNEL = 'C'.repeat(44);

function terms(seller: string): PaymentSessionTerms {
  return {
    buyer: 'B'.repeat(44),
    buyerNodeId: '11'.repeat(32),
    owner: 'O'.repeat(44),
    sellerNodeId: seller.repeat(64),
    network: 'solana:devnet',
    mint: 'M'.repeat(44),
    payTo: 'P'.repeat(44),
    feePayer: 'F'.repeat(44),
    authorizer: 'A'.repeat(44),
    treasury: 'T'.repeat(44),
    protocolFeeBps: 0,
    depositAtomic: '1000000',
    expiresAt: EXPIRES_AT,
    withdrawDelaySeconds: 900,
  };
}

function entry(
  state: SessionState,
  overrides: Partial<BatchPoolEntry> = {},
): BatchPoolEntry {
  const base = terms('a');
  return {
    terms: base,
    legacy: false,
    ready: true,
    requestId: null,
    uncertain: false,
    refundedAtomic: '0',
    stored: {
      terms: base,
      snapshot: {
        channelId: CHANNEL,
        state,
        expiresAt: EXPIRES_AT,
        cumulativeAtomic: '250000',
        reservedAtomic: '0',
      },
      pending: false,
      recoverable: false,
      lastActivity: 0,
    },
    ...overrides,
  };
}

function only(rows: BuyerChannelRow[]) {
  assert.equal(rows.length, 1);
  return rows[0]!;
}

void test('an open channel well before its end is open and returns its unused deposit', () => {
  const row = only(
    buyerChannelRows(
      [entry(SESSION_STATES.OPEN)],
      EXPIRES_AT - BUYER_CHANNEL_LISTING.expiringMs - 1,
    ),
  );
  assert.deepEqual(row, {
    sellerNodeId: 'a'.repeat(64),
    seller: 'O'.repeat(44),
    channelId: CHANNEL,
    state: BUYER_CHANNEL_STATES.OPEN,
    usedAtomic: '250000',
    depositAtomic: '1000000',
    depositPending: false,
    refundSettled: false,
    expiresAt: EXPIRES_AT,
    returnsAtomic: '750000',
    withdrawDelaySeconds: 900,
    legacy: false,
  });
});

void test('the network is asked for every channel the journal has not closed, and for no closed one', () => {
  const named = (channelId: string, row: BatchPoolEntry) => ({
    ...row,
    stored: {
      ...row.stored!,
      openSlot: 7,
      snapshot: { ...row.stored!.snapshot, channelId },
    },
  });
  const settling = entry(SESSION_STATES.OPEN);
  const asked = [
    named('open', entry(SESSION_STATES.OPEN)),
    named('closing', entry(SESSION_STATES.CLOSING)),
    named('settling', {
      ...settling,
      stored: { ...settling.stored!, settling: true },
    }),
    named('uncertain', entry(SESSION_STATES.CLOSED, { uncertain: true })),
  ];
  const closed = Array.from(
    { length: BATCH_SESSION_DEFAULTS.maxWalletChannels },
    (_, index) => named('closed ' + index, entry(SESSION_STATES.CLOSED)),
  );
  assert.deepEqual(
    unclosedChannels([...asked, ...closed], 0),
    ['open', 'closing', 'settling', 'uncertain'].map((channelId) => ({
      channelId,
      openSlot: 7,
    })),
  );
});

const REQUEST = 'ab'.repeat(16);

function firstOpening(written: boolean) {
  const waiting = entry(SESSION_STATES.OPEN, {
    uncertain: true,
    requestId: REQUEST,
  });
  return {
    ...waiting,
    stored: {
      ...waiting.stored!,
      openingPending: true as const,
      pending: written,
      snapshot: { ...waiting.stored!.snapshot, cumulativeAtomic: '0' },
    },
  };
}

void test('a question that waits for its channel to open shows the channel opening and the whole deposit', () => {
  const row = only(buyerChannelRows([firstOpening(false)], 0));
  assert.equal(row.state, BUYER_CHANNEL_STATES.OPENING);
  assert.equal(row.depositPending, true);
  assert.equal(row.returnsAtomic, '1000000');
});

void test('a question written for the seller before its opening is recorded stays uncertain', () => {
  const row = only(buyerChannelRows([firstOpening(true)], 0));
  assert.equal(row.state, BUYER_CHANNEL_STATES.UNCERTAIN);
  assert.equal(row.depositPending, true);
  assert.equal(row.returnsAtomic, null);
});

void test('an uncertain request on a channel whose first payment is recorded keeps its deposit counted', () => {
  const accepted = entry(SESSION_STATES.OPEN, {
    uncertain: true,
    requestId: REQUEST,
  });
  const row = only(buyerChannelRows([accepted], 0));
  assert.equal(row.state, BUYER_CHANNEL_STATES.UNCERTAIN);
  assert.equal(row.depositPending, false);
});

void test('a re-sent opening on a channel that already recorded a payment keeps its deposit counted', () => {
  const resent = entry(SESSION_STATES.OPEN, {
    uncertain: true,
    requestId: REQUEST,
  });
  const row = only(
    buyerChannelRows(
      [
        {
          ...resent,
          stored: { ...resent.stored!, openingPending: true },
        },
      ],
      0,
    ),
  );
  assert.equal(row.state, BUYER_CHANNEL_STATES.UNCERTAIN);
  assert.equal(row.depositPending, false);
});

void test('a channel its seller already settled is returning and says its refund is out of the channel', () => {
  const settled = entry(SESSION_STATES.CLOSING);
  const waiting = only(buyerChannelRows([settled], 0));
  assert.equal(waiting.refundSettled, false);
  const row = only(
    buyerChannelRows(
      [{ ...settled, stored: { ...settled.stored!, settling: true } }],
      0,
    ),
  );
  assert.equal(row.state, BUYER_CHANNEL_STATES.RETURNING);
  assert.equal(row.returnsAtomic, '750000');
  assert.equal(row.refundSettled, true);
});

void test('a channel proven absent on chain is not a channel that is closing, so its seller can have a new one', () => {
  const settled = entry(SESSION_STATES.CLOSING);
  const closing = {
    ...settled,
    stored: { ...settled.stored!, settling: true as const },
  };
  assert.equal(endedChannel(closing, 0), true);
  const absent = {
    ...closing,
    stored: { ...closing.stored, notCreated: true as const },
  };
  assert.equal(endedChannel(absent, 0), false);
});

void test('an open channel inside the expiring window is expiring', () => {
  const row = only(
    buyerChannelRows(
      [entry(SESSION_STATES.OPEN)],
      EXPIRES_AT - BUYER_CHANNEL_LISTING.expiringMs,
    ),
  );
  assert.equal(row.state, BUYER_CHANNEL_STATES.EXPIRING);
});

void test('an open channel past its end waits for the seller close as expired', () => {
  const rows = buyerChannelRows([entry(SESSION_STATES.OPEN)], EXPIRES_AT);
  assert.equal(only(rows).state, BUYER_CHANNEL_STATES.EXPIRED);
  assert.equal(only(rows).returnsAtomic, '750000');
});

void test('an expired channel past the courtesy delay, or one closing, is returning', () => {
  const late = buyerChannelRows(
    [entry(SESSION_STATES.OPEN)],
    EXPIRES_AT + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs,
  );
  assert.equal(only(late).state, BUYER_CHANNEL_STATES.RETURNING);
  const closing = buyerChannelRows([entry(SESSION_STATES.CLOSING)], 0);
  assert.equal(only(closing).state, BUYER_CHANNEL_STATES.RETURNING);
  assert.equal(only(closing).returnsAtomic, '750000');
});

void test('a closed channel reports the refund it credited', () => {
  const credited = buyerChannelRows(
    [entry(SESSION_STATES.CLOSED, { refundedAtomic: '700000' })],
    EXPIRES_AT * 2,
  );
  assert.equal(only(credited).state, BUYER_CHANNEL_STATES.CLOSED);
  assert.equal(only(credited).returnsAtomic, '700000');
  const uncredited = buyerChannelRows([entry(SESSION_STATES.CLOSED)], 0);
  assert.equal(only(uncredited).returnsAtomic, '750000');
});

void test('an opening whose deposit came back is closed, not opening', () => {
  const returned = entry(SESSION_STATES.CLOSED, { refundedAtomic: '1000000' });
  const row = only(
    buyerChannelRows(
      [
        {
          ...returned,
          stored: {
            ...returned.stored!,
            openingPending: true,
            openingReturned: true,
          },
        },
      ],
      0,
    ),
  );
  assert.equal(row.state, BUYER_CHANNEL_STATES.CLOSED);
  assert.equal(row.returnsAtomic, '1000000');
});

void test('an uncertain channel is listed as uncertain with an unknown return', () => {
  const rows = buyerChannelRows(
    [
      entry(SESSION_STATES.OPEN, {
        uncertain: true,
        requestId: 'ab'.repeat(16),
      }),
      entry(SESSION_STATES.CLOSED, { uncertain: true }),
    ],
    0,
  );
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.state, BUYER_CHANNEL_STATES.UNCERTAIN);
    assert.equal(row.returnsAtomic, null);
  }
});

void test('an uncertain row that holds nothing is still listed', () => {
  const held = entry(SESSION_STATES.OPENING, { uncertain: true });
  const rows = buyerChannelRows(
    [{ ...held, stored: { ...held.stored!, notCreated: true } }],
    0,
  );
  assert.equal(only(rows).state, BUYER_CHANNEL_STATES.UNCERTAIN);
});

void test('a channel being opened is opening, with or without its journal', () => {
  const sent = entry(SESSION_STATES.OPENING);
  const rows = buyerChannelRows(
    [
      { ...sent, stored: { ...sent.stored!, openingPending: true } },
      {
        ...entry(SESSION_STATES.OPENING),
        terms: terms('b'),
        stored: undefined,
      },
    ],
    0,
  );
  assert.deepEqual(
    rows.map((row) => [row.state, row.channelId, row.usedAtomic]),
    [
      [BUYER_CHANNEL_STATES.OPENING, CHANNEL, '250000'],
      [BUYER_CHANNEL_STATES.OPENING, '', '0'],
    ],
  );
});

void test('rows that hold no channel are left out', () => {
  const base = entry(SESSION_STATES.OPENING);
  const stored = base.stored!;
  const rows = buyerChannelRows(
    [
      { ...base, stored: { ...stored, notCreated: true } },
      { ...base, stored: { ...stored, released: true, empty: true } },
      { ...base, stored: { ...stored, empty: true } },
    ],
    0,
  );
  assert.deepEqual(rows, []);
});

void test('a legacy single-seller channel is listed and marked legacy', () => {
  const row = only(
    buyerChannelRows([entry(SESSION_STATES.OPEN, { legacy: true })], 0),
  );
  assert.equal(row.legacy, true);
  assert.equal(row.state, BUYER_CHANNEL_STATES.OPEN);
});
