import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startSellerSessions } from '@gyblos/node/seller-sessions';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

const SLOW = {
  capacity: 'while the seller checks that it can take the channel',
  binding: 'while the seller binds the session of the channel',
} as const;

type SlowStep = keyof typeof SLOW;

async function openingFixture(replacing: boolean) {
  const rig = await sessionRig({ depositAtomic: '10000' });
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const quote = await offers.quote(1);
  let slow: { step: SlowStep; until: number } | undefined;
  const pass = (step: SlowStep) => {
    if (slow?.step === step) rig.time(slow.until);
  };
  let creates = 0;
  const previous = { ...rig.terms, expiresAt: rig.terms.expiresAt - 1 };
  const closed = {
    ...rig.seller().snapshot(),
    state: SESSION_STATES.CLOSED,
    channelId: 'synthetic-closed-channel',
  };
  const host = await startSellerSessions({
    buyerNodeId: rig.terms.buyerNodeId,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    description: rig.terms,
    now: rig.now,
    offers: () => [offers.live],
    admit: async () => pass('capacity'),
    backend: {
      inspect: async () =>
        replacing
          ? {
              terms: previous,
              snapshot: closed,
              pending: false,
              recoverable: false,
              lastActivity: 0,
            }
          : undefined,
      create: async (terms) => {
        if (terms.expiresAt === previous.expiresAt)
          return {
            ...rig.seller(),
            snapshot: () => closed,
            dispose: async () => undefined,
          };
        creates++;
        pass('binding');
        return rig.seller();
      },
      renew: async () => undefined,
    },
  });
  const payload = await rig.buyer.open();
  return {
    rig,
    offers,
    quote,
    creates: () => creates,
    slow: (step: SlowStep, until: number) => {
      slow = { step, until };
    },
    open: () =>
      host.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: '34'.repeat(16),
          method: BATCH_METHODS.OPEN,
          params: { quote, terms: rig.terms, payload },
        }),
        rig.terms.buyerNodeId,
        new AbortController().signal,
      ),
    close: async () => {
      await host.close();
      await rig.dispose();
    },
  };
}

for (const replacing of [false, true])
  for (const step of Object.keys(SLOW) as SlowStep[])
    void test(`a deposit that arrives with a valid quote opens ${
      replacing ? 'the next' : 'a first'
    } channel even when the quote ends ${SLOW[step]}`, async (t) => {
      const f = await openingFixture(replacing);
      t.after(f.close);
      f.slow(step, f.quote.offer.expiresAt + 1);
      const opened = await f.open();
      assert.ok('snapshot' in opened);
      assert.equal(opened.snapshot.state, SESSION_STATES.OPEN);
      assert.deepEqual(f.rig.calls, ['deposit']);
      assert.equal(f.offers.generations(), 0);
    });

void test('a deposit that arrives after its quote ended is refused before the seller binds or sends anything', async (t) => {
  const f = await openingFixture(false);
  t.after(f.close);
  f.rig.time(f.quote.offer.expiresAt);
  await assert.rejects(f.open(), { code: PAID_EXECUTION_CODES.EXPIRED });
  assert.equal(f.creates(), 0);
  assert.deepEqual(f.rig.calls, []);
});

void test('a deposit whose channel would already be over is refused when its checks end after that date', async (t) => {
  const f = await openingFixture(false);
  t.after(f.close);
  f.slow('binding', f.rig.terms.expiresAt);
  await assert.rejects(f.open(), { code: SESSION_CODES.CLOSED });
  assert.deepEqual(f.rig.calls, []);
});
