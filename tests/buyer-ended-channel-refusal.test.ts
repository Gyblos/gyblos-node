import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  DeclinedEndedChannel,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import {
  SESSION_CODES,
  SESSION_STATES,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';
import { sessionBlockRequestDigest } from '@gyblos/protocol/session-blocks';

import { blockProduct } from './support/batch-block-product';
import { batchPrepareFixture } from './support/batch-prepare';
import { failure } from './support/ending-price';
import { blockIntent } from './support/session-block-intent';

type EndedCode = typeof SESSION_CODES.LIMIT | typeof SESSION_CODES.CLOSED;

async function refusedAsEnded(
  t: { after(run: () => Promise<void>): void },
  code: EndedCode,
  {
    paid = true,
    text = '',
    settlement,
  }: {
    paid?: boolean;
    text?: string;
    settlement?: (
      final: SessionSettlement | undefined,
    ) => SessionSettlement | undefined;
  } = {},
) {
  const f = await batchPrepareFixture();
  t.after(f.close);
  if (settlement) {
    const { observe } = f.rig.sellerOptions;
    f.observe(async (...asked) => settlement(await observe(...asked)));
    const { maxOpeningConfirmMs } = BATCH_SESSION_DEFAULTS;
    t.after(async () => {
      Object.assign(BATCH_SESSION_DEFAULTS, { maxOpeningConfirmMs });
    });
    Object.assign(BATCH_SESSION_DEFAULTS, { maxOpeningConfirmMs: 500 });
  }
  if (paid) await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  const asked = f.offers.generations();
  f.intercept(async (...args) => {
    if (args[0].method !== BATCH_METHODS.EXECUTE)
      return f.service.exchange(...args);
    if (text) await args[3]?.(text, BATCH_STREAM.events.DELTA);
    if (code === SESSION_CODES.CLOSED) await f.rig.seller().close();
    throw new BatchChannelError(code);
  });
  const error = await failure(
    f.buyer.execute(
      await f.offers.quote(2),
      f.offers.input,
      undefined,
      async () => {},
    ),
  );
  assert.equal(f.offers.generations(), asked);
  return { f, error };
}

for (const code of [SESSION_CODES.LIMIT, SESSION_CODES.CLOSED])
  void test(`a seller that refuses a question because its channel takes no more (${code}) lets the buyer ask again once that channel is closed`, async (t) => {
    const { f, error } = await refusedAsEnded(t, code);
    assert.ok(error instanceof DeclinedEndedChannel);
    assert.equal(classifyPaidError(error)?.neverSent, false);
    const { state, reservedAtomic, cumulativeAtomic } = f.rig.buyer.snapshot();
    assert.equal(state, SESSION_STATES.CLOSED);
    assert.equal(reservedAtomic, '0');
    assert.equal(cumulativeAtomic, f.rig.seller().snapshot().cumulativeAtomic);
  });

for (const [title, options] of Object.entries({
  'after showing text': { text: 'ok' },
  'before any paid question': { paid: false },
}))
  void test(`a seller that says that its channel takes no more ${title} does not get the question again`, async (t) => {
    const { f, error } = await refusedAsEnded(t, SESSION_CODES.LIMIT, options);
    assert.equal(error instanceof DeclinedEndedChannel, false);
    assert.equal(classifyPaidError(error)?.neverSent, false);
  });

for (const settled of [false, true])
  void test(`a refused question is not asked again when the closed channel ${settled ? 'charged another total' : 'has no settlement'}, and a later one may replace that channel`, async (t) => {
    const { f, error } = await refusedAsEnded(t, SESSION_CODES.LIMIT, {
      settlement: (final) =>
        settled && final
          ? {
              ...final,
              chargedAtomic: '1',
              refundedAtomic: String(
                BigInt(final.refundedAtomic) + BigInt(final.chargedAtomic) - 1n,
              ),
            }
          : undefined,
    });
    assert.equal(error instanceof DeclinedEndedChannel, false);
    assert.equal(classifyPaidError(error)?.neverSent, false);
  });

void test('a question that already paid for a part is not asked again when its channel ends', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  const paidBefore = f.f.buyer.snapshot().cumulativeAtomic;
  const { exchange } = f.service;
  t.mock.method(
    f.service,
    'exchange',
    async (...args: Parameters<typeof exchange>) => {
      const [request, peer] = args;
      if (request.method !== BATCH_METHODS.EXECUTE) return exchange(...args);
      const { params } = request;
      const pending = {
        requestId: params.requestId,
        requestDigest: await sessionBlockRequestDigest(params),
        maxAtomic: params.quote.offer.maxAtomic,
      };
      const part = blockIntent(pending, 0, '10', false, paidBefore);
      await f.f.seller().reserveBlocks(pending, peer);
      await f.f.seller().checkpoint(part);
      const voucher = await f.f.buyer.approveBlock(part, '10');
      await f.f.seller().acceptBlock(part, voucher, peer);
      await f.f.seller().releaseBlocks(pending.requestId);
      throw new BatchChannelError(SESSION_CODES.LIMIT);
    },
  );
  const error = await failure(
    f.buyer.execute(await f.offers.quote(2), f.offers.input),
  );
  assert.equal(error instanceof DeclinedEndedChannel, false);
  assert.equal(classifyPaidError(error)?.neverSent, false);
});

void test('a question refused by an ended channel is quoted again and may open a new channel', async () => {
  const refusal = new DeclinedEndedChannel('seller');
  const winner = { nodeId: 'seller' };
  const reopens: boolean[] = [];
  const answer = await requotedPaidAttempt(
    async (_winner, requoted) => {
      reopens.push(!requoted);
      if (reopens.length === 1) throw refusal;
      return 'answered';
    },
    winner,
    async () => winner,
  );
  assert.equal(answer, 'answered');
  assert.deepEqual(reopens, [true, true]);
  const unsent = new UnsentSessionPreflightError(SESSION_CODES.LIMIT);
  assert.equal(classifyPaidError(unsent)?.neverSent, true);
  let attempts = 0;
  const reported = await failure(
    requotedPaidAttempt(
      async () => {
        throw attempts++ ? unsent : refusal;
      },
      winner,
      async () => winner,
    ),
  );
  assert.equal(reported, refusal);
  let refused = 0;
  const last = await failure(
    requotedPaidAttempt(
      async () => {
        refused++;
        throw refusal;
      },
      winner,
      async () => winner,
    ),
  );
  assert.equal(last, refusal);
  assert.equal(refused, 4);
});

void test('a question refused by an ended channel waits when the seller is busy with someone else', async () => {
  const winner = { nodeId: 'seller' };
  const busy = new UnsentSellerBusyError(winner.nodeId, true);
  const outcomes = [new DeclinedEndedChannel(winner.nodeId), busy, busy];
  const reopens: boolean[] = [];
  let turns = 0;
  const ask = (waits: boolean) =>
    requotedPaidAttempt(
      async (_winner, requoted) => {
        reopens.push(!requoted);
        const refused = outcomes[reopens.length - 1];
        if (refused) throw refused;
        return 'answered';
      },
      winner,
      async () => winner,
      undefined,
      async (error) => {
        assert.equal(error, busy);
        turns++;
        return waits;
      },
    );
  assert.equal(await ask(true), 'answered');
  assert.deepEqual(reopens, [true, true, true, true]);
  assert.equal(turns, 2);
  reopens.length = 0;
  assert.equal(await failure(ask(false)), outcomes[0]);
});
