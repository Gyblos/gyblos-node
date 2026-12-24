import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const ENDS = {
  'the seller prepares the channel': 'connect',
  'the seller prepares the channel apart from the question': 'apart',
  'the deposit is about to be signed': 'unsigned',
  'the signed deposit is about to be sent': 'signed',
} as const;

async function endingQuotes(
  t: TestContext,
  ends: (typeof ENDS)[keyof typeof ENDS],
) {
  const f = await multisellerLoopback();
  t.after(f.close);
  const offer = f.offers[0]!;
  const policy = { ...f.options.policy };
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    for (const rig of f.rigs)
      rig.time(rig.now() + CONTROL_LIMITS.quoteLifetimeMs);
    policy.lifetimeMs -= CONTROL_LIMITS.quoteLifetimeMs;
  };
  const { hints, payer } = f.a.buyerOptions;
  if (ends === 'unsigned')
    f.a.buyerOptions.hints = async () => {
      end();
      return hints();
    };
  Object.assign(f.a.buyerOptions, {
    openingStatus: async () =>
      f.a.calls.includes('deposit')
        ? OPENING_STATUS.PRESENT
        : OPENING_STATUS.UNKNOWN,
  });
  let signed = 0;
  f.a.buyerOptions.payer = {
    ...payer,
    signTransactions: (...deposit) => {
      signed++;
      return payer.signTransactions(...deposit);
    },
    signMessages: async (...voucher) => {
      const signatures = await payer.signMessages(...voucher);
      if (ends === 'signed') end();
      return signatures;
    },
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy,
    ...(ends === 'apart' && { openingSupportsBlocks: false }),
    endpoint: {
      ...f.options.endpoint,
      connect: async (...to) => {
        if (ends === 'connect' || ends === 'apart') end();
        return f.options.endpoint.connect(...to);
      },
    },
  });
  t.after(buyer.close);
  let quotes = 0;
  const winner = async () => {
    const quote = await offer.quote(++quotes);
    return { nodeId: quote.offer.nodeId, quote };
  };
  return {
    f,
    offer,
    buyer,
    winner,
    quotes: () => quotes,
    signed: () => signed,
  };
}

for (const [moment, ends] of Object.entries(ENDS))
  void test(`a question whose quote ends while ${moment} is quoted again and answered with one deposit`, async (t) => {
    const { f, offer, buyer, winner, quotes, signed } = await endingQuotes(
      t,
      ends,
    );
    const answer = await requotedPaidAttempt(
      ({ quote }) => buyer.execute(quote, offer.input, t.signal),
      await winner(),
      winner,
    );
    assert.equal(answer.value.text, 'ok!');
    assert.equal(quotes(), 2);
    assert.equal(signed(), 1);
    assert.deepEqual(f.a.calls, ['deposit']);
    assert.equal(offer.generations(), 1);
  });
