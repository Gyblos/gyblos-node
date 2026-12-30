import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import { market, none, POOL, prices, run } from './support/session-retirement';

function shortWallet() {
  return new InsufficientWalletBalanceError({
    required_atomic: '1000000',
    balance_atomic: '1',
    network: 'network',
    mint: 'mint',
    deposit_address: 'buyer',
  });
}

function freeingSeller(
  state: retiring.RetirementState,
  ports: Awaited<ReturnType<typeof market>>['ports'],
  freed: string[],
) {
  const pool = retiring.channels(state, async () => undefined);
  return {
    ...ports,
    paid: async (...args: Parameters<typeof ports.paid>) => {
      const result = await ports.paid(...args);
      if (result !== 'A') return result;
      if (pool.sparesIdle(args[0].quote.offer.requestId)) throw shortWallet();
      freed.push('A');
      return result;
    },
  };
}

void test('an unpinned request that would need an idle channel closed moves to a seller with a usable open channel', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'B', 'C'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => ['C'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'C');
  assert.deepEqual(paid, ['A', 'C']);
  assert.deepEqual(freed, []);
});

void test('an unpinned request frees an idle deposit only when no seller holds a usable open channel', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'B'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A']);
  assert.deepEqual(freed, ['A']);
});

void test('a pinned request frees an idle deposit for its seller on the first attempt', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'C'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, { session: {} }, async () => ['C'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed, 'A'))?.result, 'A');
  assert.deepEqual(paid, ['A']);
  assert.deepEqual(freed, ['A']);
});

void test('an unpinned request that no open channel can answer frees an idle deposit once for the seller chosen first, with a new quote', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid, selections } = await market(['A', 'B'], {
    refused: [],
    failures: new Set(['C']),
  });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => ['C'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(selections, [undefined, 'C', 'A']);
  assert.deepEqual(paid, ['A', 'A']);
  assert.deepEqual(freed, ['A']);
});

void test('an unpinned request is refused after one new quote when the idle deposits cannot fund its channel', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'B'], {
    refused: [],
    failures: new Set(['C']),
  });
  const routed = retiring
    .refusals(state, POOL, async () => ['C'], none)
    .route({
      ...ports,
      async paid(winner) {
        paid.push(winner.nodeId);
        throw shortWallet();
      },
    });
  await assert.rejects(run(routed), InsufficientWalletBalanceError);
  assert.deepEqual(paid, ['A', 'A']);
});

void test('a request for a seller the user chose frees an idle deposit on the first attempt', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'C'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, { ...POOL, chosen: true }, async () => ['C'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A']);
  assert.deepEqual(freed, ['A']);
});

function stoppedHolder(...stopped: string[]) {
  const state: retiring.RetirementState = {};
  for (const nodeId of stopped)
    retiring
      .overbilledPort(state)
      .onOverbilled(nodeId, OVERBILLED_KINDS.IMPOSSIBLE);
  return state;
}

void test('an unpinned request frees the idle deposit of a stopped seller when no other seller holds an open channel', async () => {
  const state = stoppedHolder('C');
  const { ports, paid } = await market(['A'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => ['C'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A']);
  assert.deepEqual(freed, ['A']);
});

void test('an unpinned request moves to a usable open channel before it frees the deposit of a stopped seller', async () => {
  const state = stoppedHolder('C');
  const { ports, paid } = await market(['A', 'D'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => ['C', 'D'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'D');
  assert.deepEqual(paid, ['A', 'D']);
  assert.deepEqual(freed, []);
});

void test('an unpinned request that no open channel can answer frees a deposit next to a stopped seller, with a new quote', async () => {
  const state = stoppedHolder('C');
  const { ports, paid, selections } = await market(['A'], {
    refused: [],
    failures: new Set(['D']),
  });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => ['C', 'D'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A', 'A']);
  assert.equal(selections.at(-1), 'A');
  assert.deepEqual(freed, ['A']);
});

void test('an unpinned request frees the deposit of a seller that is not stopped when no open channel can answer it', async () => {
  const state = stoppedHolder('D');
  const { ports, paid } = await market(['A'], {
    refused: [],
    failures: new Set(['C', 'D']),
  });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => ['C', 'D'], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A', 'A']);
  assert.deepEqual(freed, ['A']);
});

void test('the new quote that frees a deposit is refused when its prices rise, and keeps the first refusal when only its maximum does', async () => {
  const { quote } = await batchQuote();
  const { maxAtomic, prices } = quote.offer;
  const dearer = [
    {
      refusal: (error: unknown) =>
        error instanceof InsufficientWalletBalanceError,
      maxAtomic: String(BigInt(maxAtomic) + 1n),
    },
    {
      refusal: { code: SESSION_CODES.PRICE_CHANGED, nodeId: 'A' },
      maxAtomic: String(BigInt(maxAtomic) + 1n),
      prices: {
        ...prices,
        outputAtomicPerMtok: String(BigInt(prices.outputAtomicPerMtok) + 1n),
      },
    },
  ];
  for (const { refusal, ...rise } of dearer) {
    const state: retiring.RetirementState = {};
    const { ports, paid } = await market(['A'], {
      refused: [],
      failures: new Set(['D']),
    });
    const freed: string[] = [];
    const seller = freeingSeller(state, ports, freed);
    const routed = retiring
      .refusals(state, POOL, async () => ['D'], none)
      .route({
        ...seller,
        async select(...asked) {
          const winner = await seller.select(...asked);
          if (paid.length === 0) return winner;
          const offer = { ...winner.quote.offer, ...rise };
          return { ...winner, quote: { ...winner.quote, offer } };
        },
      });
    await assert.rejects(run(routed), refusal);
    assert.deepEqual(paid, ['A']);
    assert.deepEqual(freed, []);
  }
});

void test('an unpinned request frees the deposit of a stopped seller while another seller that cannot answer it is paid', async () => {
  for (const usable of [['C'], ['C', 'D']]) {
    const state = stoppedHolder('C');
    state.selections = new Map([['another question', { nodeId: 'D' }]]);
    const { ports, paid } = await market(['A'], {
      refused: [],
      failures: new Set(['D']),
    });
    const freed: string[] = [];
    const routed = retiring
      .refusals(state, POOL, async () => usable, none)
      .route(freeingSeller(state, ports, freed));
    assert.equal((await run(routed))?.result, 'A');
    assert.deepEqual(paid, ['A', 'A']);
    assert.deepEqual(freed, ['A']);
  }
});

void test('an unpinned request frees a deposit no question can use while another seller that cannot answer it opens a channel', async () => {
  const state: retiring.RetirementState = {
    selections: new Map([['another question', { nodeId: 'D' }]]),
  };
  const { ports, paid } = await market(['A'], {
    refused: [],
    failures: new Set(['D']),
  });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'A');
  assert.deepEqual(paid, ['A', 'A']);
  assert.deepEqual(freed, ['A']);
});

for (const answers of [true, false])
  void test(`an unpinned request asks a channel that another question opened meanwhile before it frees a deposit (${answers ? 'it answers' : 'it cannot answer'})`, async () => {
    const state: retiring.RetirementState = {
      selections: new Map([['another question', { nodeId: 'D' }]]),
    };
    const usable: string[] = [];
    const failures = new Set(['D']);
    const { ports, paid } = await market(['A'], { refused: [], failures });
    const freed: string[] = [];
    const seller = freeingSeller(state, ports, freed);
    const routed = retiring
      .refusals(state, POOL, async () => usable, none)
      .route({
        ...seller,
        async select(...asked) {
          const winner = await seller.select(...asked);
          if (paid.length === 1 && usable.length === 0) {
            state.selections = new Map();
            usable.push('D');
            if (answers) failures.clear();
          }
          return winner;
        },
      });
    assert.equal((await run(routed))?.result, answers ? 'D' : 'A');
    assert.deepEqual(paid, answers ? ['A', 'D'] : ['A', 'A']);
    assert.deepEqual(freed, answers ? [] : ['A']);
  });

const WAITED = { pinnedNodeId: 'A', waitingFor: 'A', priceCeilings: prices };

void test('a question that waited for its turn at a seller does not free the deposit of another as if it had been chosen', async () => {
  const state: retiring.RetirementState = {};
  const { ports, paid } = await market(['A', 'C'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => ['C'], none)
    .route(freeingSeller(state, ports, freed));
  const { signal } = new AbortController();
  const waited = await routed.select(new Set(), signal, WAITED);
  assert.equal(await routed.paid(waited, signal), undefined);
  assert.equal(routed.takeRefusal?.(), true);
  assert.equal((await run(routed))?.result, 'C');
  assert.deepEqual(paid, ['A', 'C']);
  assert.deepEqual(freed, []);
});

void test('a question that waited for the seller its buyer is set to use still frees an idle deposit', async () => {
  const state: retiring.RetirementState = {};
  const { ports } = await market(['A', 'C'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, { ...POOL, pinnedNodeId: 'A' }, async () => ['C'], none)
    .route(freeingSeller(state, ports, freed));
  const { signal } = new AbortController();
  const waited = await routed.select(new Set(), signal, WAITED);
  assert.equal(await routed.paid(waited, signal), 'A');
  assert.deepEqual(freed, ['A']);
});

void test('a question moves to the seller whose channel is still opening for a question that was cancelled', async () => {
  const state: retiring.RetirementState = { opening: async () => ['C'] };
  const { ports, paid } = await market(['A', 'C'], { refused: [] });
  const freed: string[] = [];
  const routed = retiring
    .refusals(state, POOL, async () => [], none)
    .route(freeingSeller(state, ports, freed));
  assert.equal((await run(routed))?.result, 'C');
  assert.deepEqual(paid, ['A', 'C']);
  assert.deepEqual(freed, []);
});
