import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  answerFit,
  askingFor,
  openFunds,
  withinFunds,
} from '@gyblos/buyer/paid-answer';
import { chargeV2 } from '@gyblos/core/pricing-v2';
import {
  fittedSessionAnswer,
  recountSessionInput,
} from '@gyblos/core/session-input';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  BUYER_KEY_CODES,
  BuyerApiKeyError,
} from '@gyblos/protocol/buyer-api-keys';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  SESSION_CODES,
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { DECLARED_SELECTION } from './support/batch-declared-seller';
import { batchStreamFixture } from './support/batch-stream-fixture';

const LONGEST = BATCH_CHANNEL.maxOutputTokens;
const STANDARD = BATCH_CHANNEL.standardOutputTokens;
const CONTEXT = 131_072;
const PRICES = {
  inputAtomicPerMtok: '290000',
  outputAtomicPerMtok: '1450000',
};
const conversation = (bytes: number, maxTokens: number = LONGEST) => ({
  messages: [{ role: 'user' as const, content: 'x'.repeat(bytes) }],
  maxTokens,
});

async function offerOf(
  patch: {
    contextTokens?: number;
    maxAtomic?: string;
    maxTokens?: number;
  } = {},
): Promise<SignedOfferV2> {
  const { quote } = (await batchStreamFixture()).request.params;
  return {
    ...quote,
    offer: {
      ...quote.offer,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
      selection: DECLARED_SELECTION,
      prices: PRICES,
      maxTokens: patch.maxTokens ?? LONGEST,
      maxAtomic: patch.maxAtomic ?? '1000000',
      model: {
        ...quote.offer.model,
        contextTokens: patch.contextTokens ?? CONTEXT,
      },
    },
  };
}
const meter = { chat: () => 0, output: () => 0 };

void test('a short conversation asks for the whole long answer', async () => {
  const quote = await offerOf();
  assert.equal(
    await fittedSessionAnswer(quote.offer, conversation(10)),
    LONGEST,
  );
});

void test('near a full context the answer is shortened, and input plus answer never pass it', async () => {
  const quote = await offerOf();
  for (const bytes of [0, 200_000, 256_000, 262_143, 262_144]) {
    for (const contextTokens of [65_792, 66_560, 80_000, CONTEXT]) {
      const near = {
        ...quote,
        offer: {
          ...quote.offer,
          model: { ...quote.offer.model, contextTokens },
        },
      };
      const input = conversation(Math.max(1, bytes));
      const maxTokens = await fittedSessionAnswer(near.offer, input);
      const counted = await recountSessionInput(
        near,
        { ...input, maxTokens },
        meter,
      );
      assert.ok(maxTokens >= 256);
      assert.ok(counted.inputTokens + maxTokens <= contextTokens);
    }
  }
});

void test('a conversation that leaves no room for an answer is still refused', async () => {
  const quote = await offerOf({ contextTokens: 65_700 });
  const input = conversation(262_144);
  const maxTokens = await fittedSessionAnswer(quote.offer, input);
  await assert.rejects(
    recountSessionInput(quote, { ...input, maxTokens }, meter),
  );
});

void test("the person's limit shortens the answer and is never passed", async () => {
  for (const maxAtomic of ['7000', '10000', '30000', '47514']) {
    const quote = await offerOf({ maxAtomic });
    const input = conversation(4_000);
    const maxTokens = await fittedSessionAnswer(quote.offer, input);
    assert.ok(maxTokens >= STANDARD && maxTokens < LONGEST);
    await recountSessionInput(quote, { ...input, maxTokens }, meter);
    assert.ok(
      chargeV2({ input: 1_000, output: maxTokens }, PRICES) <=
        BigInt(maxAtomic),
    );
  }
});

void test('a limit too low for the standard answer is refused as before, not shortened below it', async () => {
  const quote = await offerOf({ maxAtomic: '5000' });
  const input = conversation(4_000);
  assert.equal(await fittedSessionAnswer(quote.offer, input), STANDARD);
  await assert.rejects(
    recountSessionInput(quote, { ...input, maxTokens: STANDARD }, meter),
  );
});

void test('an older seller quoted for 4,096 tokens is never sent more', async () => {
  const quote = await offerOf({ maxTokens: STANDARD });
  const fitted = await answerFit(conversation(10))(quote.offer);
  assert.equal(fitted.maxTokens, STANDARD);
});

void test('a recounted offer is fitted with the exact input count', async () => {
  const quote = await offerOf({ contextTokens: 40_000 });
  const fit = answerFit(conversation(20_000), {
    maxTokens: LONGEST,
    inputTokens: () => Promise.resolve(30_000),
  });
  const { maxTokens } = await fit({
    ...quote.offer,
    meteringMode: CONTROL_METERING_MODES.RECOUNTED,
  });
  assert.equal(maxTokens, 10_000);
});

void test('the open funds are what the seller channel has not spent, or the deposit of a new one', async () => {
  let spent = '600';
  let reads = 0;
  const row = (sellerNodeId: string, expiresAt: number, full = false) => ({
    terms: { sellerNodeId, expiresAt, depositAtomic: '1000' },
    stored: {
      snapshot: { cumulativeAtomic: spent, reservedAtomic: '400' },
      ...(full && { requestLimitReached: true }),
    },
  });
  const funds = openFunds(
    '5000',
    (async () => {
      reads++;
      return [row('open', 2), row('ended', 1), row('full', 2, true)];
    }) as never,
    () => 1,
  );
  const sellers = ['open', 'ended', 'full', 'unknown'];
  assert.deepEqual(await Promise.all(sellers.map(funds)), [
    '400',
    '5000',
    '5000',
    '5000',
  ]);
  assert.equal(reads, 1);
  spent = '700';
  assert.equal(await funds('open'), '300');
});

void test('an answer that no longer fits is priced again before anything else', async () => {
  const long = await offerOf();
  const standard = await offerOf({ maxTokens: STANDARD });
  const { nodeId, network, mint, buyer } = long.offer;
  const wallet = (balance: string) =>
    new InsufficientWalletBalanceError({
      required_atomic: '50000',
      balance_atomic: balance,
      network,
      mint,
      deposit_address: buyer,
    });
  const limit = new UnsentChannelLimitError(nodeId);
  const replacement = new UnsentSellerChoiceError(
    SESSION_CODES.REPLACEMENT_REQUIRED,
    nodeId,
  );
  const key = new BuyerApiKeyError(BUYER_KEY_CODES.LIMIT);
  const ask = async (error: Error, answeredAt: number, first = long) => {
    const ran: number[] = [];
    const outcome = await withinFunds(
      async ({ quote }: { nodeId: string; quote: SignedOfferV2 }) => {
        ran.push(quote.offer.maxTokens);
        if (ran.length < answeredAt) throw error;
        return 'answered';
      },
      (maxTokens) => async (winner) => ({
        ...winner,
        quote: maxTokens === STANDARD ? standard : long,
      }),
    )({ nodeId, quote: first }, false).catch((failure: unknown) => failure);
    return { ran, outcome };
  };
  for (const error of [limit, replacement, key]) {
    assert.deepEqual(await ask(error, 2), {
      ran: [LONGEST, LONGEST],
      outcome: 'answered',
    });
    assert.deepEqual(await ask(error, 9), {
      ran: [LONGEST, LONGEST, STANDARD],
      outcome: error,
    });
    assert.deepEqual((await ask(error, 9, standard)).ran, [STANDARD]);
  }
  for (const error of [wallet('40000'), wallet('0')])
    assert.deepEqual((await ask(error, 9)).ran, [LONGEST, STANDARD]);
  for (const error of [
    new UnsentChannelLimitError('another seller'),
    new UnsentChannelCountError(nodeId),
    new UnsentSellerChoiceError(SESSION_CODES.STATUS_UNKNOWN, nodeId),
  ])
    assert.deepEqual(await ask(error, 9), { ran: [LONGEST], outcome: error });
});

void test('a seller that never quotes a shorter answer is asked at most twice more', async () => {
  const quote = await offerOf();
  const nodeId = 'seller';
  for (const error of [
    new UnsentChannelLimitError(nodeId),
    new BuyerApiKeyError(BUYER_KEY_CODES.LIMIT),
    new InsufficientWalletBalanceError({
      required_atomic: '50000',
      balance_atomic: '0',
      network: quote.offer.network,
      mint: quote.offer.mint,
      deposit_address: quote.offer.buyer,
    }),
  ]) {
    const asked: number[] = [];
    let runs = 0;
    await assert.rejects(
      withinFunds(
        () => {
          runs += 1;
          assert.ok(runs < 9, 'the same offer runs again and again');
          return Promise.reject(error);
        },
        (maxTokens) => (winner: { nodeId: string; quote: SignedOfferV2 }) => {
          asked.push(maxTokens);
          return Promise.resolve(winner);
        },
      )({ nodeId, quote }, false),
      error,
    );
    assert.equal(asked.at(-1), STANDARD);
    assert.ok(asked.length <= 2 && runs === asked.length, String(asked));
  }
});

void test('a second quote for the same answer asks for the length of the first', async () => {
  const asked: unknown[] = [];
  const select = askingFor(
    async (_excluded, _signal, route) => {
      asked.push(route.question?.maxTokens);
      throw new Error('stop');
    },
    { maxTokens: LONGEST, inputTokens: () => Promise.resolve(1) },
    12_000,
  );
  await assert.rejects(
    select(new Set(), new AbortController().signal, { priceCeilings: PRICES }),
  );
  assert.deepEqual(asked, [12_000]);
});

void test('a recounted offer is not counted when its bytes already leave room for the whole answer', async () => {
  const quote = await offerOf();
  let counts = 0;
  const fit = answerFit(conversation(10), {
    maxTokens: LONGEST,
    inputTokens: async () => {
      counts++;
      return 5;
    },
  });
  const recounted = (contextTokens: number) => ({
    ...quote.offer,
    meteringMode: CONTROL_METERING_MODES.RECOUNTED,
    model: { ...quote.offer.model, contextTokens },
  });
  assert.equal((await fit(recounted(CONTEXT))).maxTokens, LONGEST);
  assert.equal(counts, 0);
  assert.equal((await fit(recounted(LONGEST))).maxTokens, LONGEST - 5);
  assert.equal(counts, 1);
});

void test('a recounted offer is shortened to what fits even when a standard answer was asked', async () => {
  const quote = await offerOf({ contextTokens: 40_960 });
  const fit = answerFit(conversation(60_000, STANDARD), {
    maxTokens: STANDARD,
    inputTokens: async () => 38_000,
  });
  const { maxTokens } = await fit({
    ...quote.offer,
    meteringMode: CONTROL_METERING_MODES.RECOUNTED,
  });
  assert.equal(maxTokens, 2_960);
});
