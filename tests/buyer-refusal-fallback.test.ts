import assert from 'node:assert/strict';
import { test } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { busyRefusals, listingRenewal } from '@gyblos/buyer/listing-renewal';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { UnsentOpeningError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import {
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import {
  CONTROL_CODES,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import { market, none, POOL, prices, run } from './support/session-retirement';

const FREE = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
const REFUSALS = [
  [
    'an exhausted channel under ask or stop',
    () => new UnsentSellerChoiceError(SESSION_CODES.REPLACEMENT_REQUIRED, 'A'),
  ],
  [
    'a wallet balance short of a deposit',
    () =>
      new InsufficientWalletBalanceError({
        required_atomic: '1000000',
        balance_atomic: '1',
        network: 'network',
        mint: 'mint',
        deposit_address: 'buyer',
      }),
  ],
  ['the continue limit', () => new UnsentChannelLimitError('A')],
  ['the open-channel cap', () => new UnsentChannelCountError('A')],
] as const;

function refusing(
  ports: Awaited<ReturnType<typeof market>>['ports'],
  refusal: () => Error,
) {
  return {
    ...ports,
    paid: async (...args: Parameters<typeof ports.paid>) => {
      const result = await ports.paid(...args);
      if (result === 'A') throw refusal();
      return result;
    },
  };
}

for (const [reason, refusal] of REFUSALS) {
  void test(`an unpinned request refused for ${reason} moves to a seller with a usable open channel`, async () => {
    const { ports, paid } = await market(['A', 'B', 'C'], { refused: [] });
    const routed = retiring
      .refusals({}, POOL, async () => ['C'], none)
      .route(refusing(ports, refusal));
    assert.equal((await run(routed))?.result, 'C');
    assert.deepEqual(paid, ['A', 'C']);
  });

  void test(`a refusal for ${reason} stands when no other seller holds a usable channel`, async () => {
    const { ports, paid } = await market(['A', 'B'], { refused: [] });
    const routed = retiring
      .refusals({}, POOL, async () => [], none)
      .route(refusing(ports, refusal));
    await assert.rejects(run(routed), (error) => error instanceof Error);
    assert.deepEqual(paid, ['A']);
  });

  void test(`a pinned request refused for ${reason} keeps refusing`, async () => {
    const { ports, paid } = await market(['A', 'C'], { refused: [] });
    const routed = retiring
      .refusals({}, { session: {} }, async () => ['C'], none)
      .route(refusing(ports, refusal));
    await assert.rejects(run(routed, 'A'), (error) => error instanceof Error);
    assert.deepEqual(paid, ['A']);
  });
}

void test('an unpinned request refused for the shared budget while its first seller is busy ends with that refusal', async (t) => {
  const { quote } = await batchQuote();
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: prices,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  const paid: string[] = [];
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    async select(excluded, _signal, policy) {
      const nodeId =
        policy.pinnedNodeId ?? ['B', 'A'].find((id) => !excluded.has(id));
      if (!nodeId || excluded.has(nodeId))
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      return { nodeId, quote };
    },
    async paid(winner) {
      paid.push(winner.nodeId);
      if (winner.nodeId === 'A') throw new UnsentChannelLimitError('A');
      throw new UnsentSellerBusyError('B', true);
    },
  };
  const routed = retiring.refusals({}, POOL, async () => [], none).route(ports);
  await assert.rejects(
    router.execute(routed, AbortSignal.timeout(1000)),
    (error) => error instanceof UnsentChannelLimitError,
  );
  assert.deepEqual(paid, ['B', 'A']);
});

async function askWithFree(
  refusal: () => Error,
  level: ReasoningLevel,
  {
    pinnedNodeId,
    ...waiting
  }: {
    pinnedNodeId?: string;
    busy?: string;
    busyFor?: number;
    limitedFor?: number;
    free?: boolean;
    passes?: boolean;
    softPin?: boolean;
  } = {},
  seen = { paid: 0, pauses: 0 },
) {
  const { quote } = await batchQuote();
  const sellers = [
    { nodeId: 'A', reasoning: level, prices: quote.offer.prices },
    {
      nodeId: 'F',
      reasoning: REASONING_LEVELS.OFF,
      prices: FREE,
      maxAtomic: '0',
    },
  ];
  const routing = {
    ...parseBuyerRoutingPolicy(undefined),
    allowPinnedFallback: waiting.softPin === true,
  };
  const router = createBuyerRouter({
    policy: routing,
    priceCeilings: prices,
    pinnedNodeId,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  let { busyFor = 0, limitedFor = 0 } = waiting;
  const wait = busyWait(parseBuyerRoutingPolicy(undefined), {
    pause: async () => void seen.pauses++,
  });
  const { busyTurn } = busyRefusals(listingRenewal(undefined, wait));
  if (waiting.busy) wait.mark(waiting.busy);
  const refusals = retiring.refusals(
    {},
    { ...POOL, routing, pinnedNodeId, busyTurn },
    async () => [],
    none,
  );
  const ports: BuyerRoutePorts<string> = {
    free: async ({ nodeId }) => (waiting.passes ? undefined : nodeId),
    async select(excluded, _signal, policy) {
      const heard = wait.watching(undefined);
      const pin = 'pinnedNodeId' in policy ? policy.pinnedNodeId : pinnedNodeId;
      const seller = sellers.find(
        ({ nodeId, prices: { outputAtomicPerMtok } }) =>
          !excluded.has(nodeId) &&
          (nodeId !== 'F' || waiting.free !== false) &&
          (pin ?? nodeId) === nodeId &&
          BigInt(outputAtomicPerMtok) <=
            BigInt(policy.priceCeilings.outputAtomicPerMtok),
      );
      if (!seller)
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      const { nodeId, ...terms } = seller;
      if (nodeId === 'F' && limitedFor-- > 0) {
        wait.limited(1);
        throw new FreeSelectionFailure({
          ok: false,
          code: SELLER_SELECTION_CODES.RATE_LIMITED,
          cooldownUntil: 1,
        });
      }
      if (nodeId === 'F' && busyFor-- > 0) {
        heard.onSellerFailure({
          nodeId,
          phase: SELLER_FAILURE_PHASES.QUOTE,
          code: CONTROL_CODES.BUSY,
        });
        heard.unserved(new Map(), new Map());
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      }
      return {
        nodeId,
        quote: { ...quote, offer: { ...quote.offer, ...terms } },
      };
    },
    paid: ({ nodeId }) =>
      refusals.paid(nodeId, async () => {
        seen.paid++;
        throw refusal();
      }),
  };
  try {
    const answer = await router
      .execute(refusals.route(ports), AbortSignal.timeout(1000))
      .catch(refusals.fail((error) => error));
    return answer.result;
  } finally {
    await router.close();
  }
}

for (const [reason, refusal] of REFUSALS)
  void test(`a question with a reasoning level refused for ${reason} is answered by a free seller`, async () => {
    const { HIGH, OFF } = REASONING_LEVELS;
    const code = { message: refusal().message };
    assert.equal(await askWithFree(refusal, HIGH), 'F');
    await assert.rejects(askWithFree(refusal, OFF), code);
    await assert.rejects(
      askWithFree(refusal, HIGH, { pinnedNodeId: 'A' }),
      code,
    );
  });

void test('a free seller that is busy or at its limit is waited for, and no other busy seller is', async () => {
  const [, [, short]] = REFUSALS;
  const { HIGH } = REASONING_LEVELS;
  assert.equal(await askWithFree(short, HIGH, { busyFor: 2 }), 'F');
  assert.equal(await askWithFree(short, HIGH, { limitedFor: 1 }), 'F');
  const seen = { paid: 0, pauses: 0 };
  await assert.rejects(
    askWithFree(short, HIGH, { busy: 'B', free: false }, seen),
    InsufficientWalletBalanceError,
  );
  assert.deepEqual(seen, { paid: 1, pauses: 0 });
});

void test('a preferred seller that cannot be paid gives way to a free seller', async () => {
  const [, [, short]] = REFUSALS;
  const options = { pinnedNodeId: 'A', softPin: true };
  assert.equal(await askWithFree(short, REASONING_LEVELS.HIGH, options), 'F');
});

const unread = [
  [
    'the network that reads the wallet is down',
    () =>
      new UnsentChannelRequestError(
        'A',
        new PaymentSessionError(SESSION_CODES.UNAVAILABLE),
      ),
  ],
  [
    'the state of its channel cannot be read',
    () => new UnsentSellerChoiceError(SESSION_CODES.STATUS_UNKNOWN, 'A'),
  ],
] as const;
for (const [reason, refusal] of unread)
  void test(`a question with a reasoning level is answered by a free seller when ${reason}`, async () => {
    const { HIGH, OFF } = REASONING_LEVELS;
    const code = { message: refusal().message };
    assert.equal(await askWithFree(refusal, HIGH), 'F');
    for (const [level, options] of [
      [OFF, {}],
      [HIGH, { pinnedNodeId: 'A' }],
      [HIGH, { free: false }],
    ] as const) {
      const seen = { paid: 0, pauses: 0 };
      await assert.rejects(askWithFree(refusal, level, options, seen), code);
      assert.equal(seen.paid, 1);
    }
  });

for (const [reason, refusal] of [...REFUSALS, ...unread])
  void test(`a free seller that does not take the question leaves the refusal in place: ${reason}`, async () => {
    const code = { message: refusal().message };
    await assert.rejects(
      askWithFree(refusal, REASONING_LEVELS.HIGH, { passes: true }),
      code,
    );
  });

void test('a question that waited for a channel opening that failed keeps that error', async () => {
  const failed = new UnsentOpeningError(SESSION_CODES.OPENING_RETURNED);
  const refusal = new UnsentChannelRequestError('A', failed);
  await assert.rejects(
    askWithFree(() => refusal, REASONING_LEVELS.HIGH),
    (error) => error === refusal,
  );
});
