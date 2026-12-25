import assert from 'node:assert/strict';
import { test } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
  SELLER_FAILURES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { busyRefusals, listingRenewal } from '@gyblos/buyer/listing-renewal';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { HTTP_STATUS } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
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
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_CODES,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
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
    silent?: boolean;
    cooling?: number | undefined;
    reject?: boolean;
    softPin?: boolean;
  } = {},
  seen = { paid: 0, pauses: 0 },
  state: Parameters<typeof retiring.refusals>[0] = {},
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
    ...(waiting.reject && { onBusy: BUYER_BUSY_POLICIES.REJECT }),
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
  const wait = busyWait(routing, {
    pause: async () => void seen.pauses++,
  });
  if (waiting.busy) wait.mark(waiting.busy);
  const refusals = retiring.refusals(
    state,
    {
      ...POOL,
      routing,
      pinnedNodeId,
      ...busyRefusals(listingRenewal(undefined, wait)),
    },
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
        throw new FreeSelectionFailure(
          { ok: false, code: SELLER_SELECTION_CODES.NO_CANDIDATES },
          waiting.cooling,
        );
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
          code:
            waiting.silent && busyFor === 0
              ? SELLER_FAILURES.UNKNOWN
              : CONTROL_CODES.BUSY,
        });
        heard.unserved(new Map(), new Map());
        throw new FreeSelectionFailure(
          { ok: false, code: BUYER_SELECTION_CODES.NO_OFFER },
          waiting.cooling,
        );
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
  const quiet = { busyFor: 2, silent: true };
  assert.equal(await askWithFree(short, HIGH, quiet), 'F');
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

const COOLING_MS = 30_000;
const refusedView = async (
  refusal: () => Error,
  options: Parameters<typeof askWithFree>[2],
  state = {},
) =>
  classifyPaidError(
    await askWithFree(
      refusal,
      REASONING_LEVELS.HIGH,
      options,
      undefined,
      state,
    ).catch((error: unknown) => error),
  );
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
    'the seller takes too long to close a channel',
    () =>
      new UnsentChannelRequestError(
        'A',
        new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT),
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

void test('a wallet refusal can be retried only while a free seller is away', async () => {
  const [, [, short]] = REFUSALS;
  const cooling = Date.now() + COOLING_MS;
  const state = {};
  const none = await refusedView(short, { free: false, cooling }, state);
  assert.equal(none?.status, HTTP_STATUS.paymentRequired);
  const busy = { reject: true, busyFor: 1, cooling };
  for (const options of [busy, { free: false }]) {
    const away = await refusedView(short, options, state);
    assert.equal(away?.status, HTTP_STATUS.serviceUnavailable);
    assert.equal(away?.cooldownUntil, cooling);
    assert.equal(away?.wallet?.deposit_address, 'buyer');
  }
  const limited = await refusedView(short, { reject: true, limitedFor: 1 });
  assert.equal(limited?.status, HTTP_STATUS.serviceUnavailable);
});

void test('a question that waited for a channel opening that failed keeps that error', async () => {
  const failed = new UnsentOpeningError(SESSION_CODES.OPENING_RETURNED);
  const refusal = new UnsentChannelRequestError('A', failed);
  await assert.rejects(
    askWithFree(() => refusal, REASONING_LEVELS.HIGH),
    (error) => error === refusal,
  );
});
