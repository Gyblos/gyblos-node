import assert from 'node:assert/strict';
import test from 'node:test';

import { withOpeningActivity } from '@gyblos/buyer/opening-activity';
import {
  paidRequote,
  requotedPaidAttempt,
  requotedPrice,
  terminalRequoteError,
} from '@gyblos/buyer/paid-attempt';
import { RetiredSellerChannel } from '@gyblos/buyer/session-retirement';
import {
  ClosedChannelQuoteError,
  ExpiredFundedQuoteError,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { OPENING_PROGRESS_PHASES } from '@gyblos/node/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchConversation } from './support/batch-conversation';
import { noUnresolved, priced } from './support/requote-fixtures';

const shortfall = {
  required_atomic: '2',
  balance_atomic: '1',
  network: 'test-network',
  mint: 'test-mint',
  deposit_address: 'test-deposit-address',
};

void test('an expired quote after the deposit is re-quoted once and the question is sent on the new quote', async () => {
  const first = priced('first', '10', '20');
  const second = priced('second', '10', '20');
  const calls: string[] = [];
  const answer = await requotedPaidAttempt(
    async (winner) => {
      calls.push(winner.label);
      if (winner === first)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      return 'answer';
    },
    first,
    async (previous) => {
      calls.push(`requote:${previous.label}`);
      return requotedPrice(previous.quote.offer.prices, second);
    },
  );
  assert.equal(answer, 'answer');
  assert.deepEqual(calls, ['first', 'requote:first', 'second']);
});

void test('an expired quote before any deposit is not re-quoted', async () => {
  const first = priced('first', '10', '20');
  let requotes = 0;
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        throw new UnsentSessionPreflightError(PAID_EXECUTION_CODES.EXPIRED);
      },
      first,
      async () => {
        requotes++;
        return first;
      },
    ),
    { code: PAID_EXECUTION_CODES.EXPIRED },
  );
  assert.equal(requotes, 0);
});

void test('a second expired quote ends the request after one re-quote', async () => {
  const first = priced('first', '10', '20');
  const second = priced('second', '10', '20');
  let runs = 0;
  let requotes = 0;
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        runs++;
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      },
      first,
      async (previous) => {
        requotes++;
        return requotedPrice(previous.quote.offer.prices, second);
      },
    ),
    { code: PAID_EXECUTION_CODES.EXPIRED },
  );
  assert.equal(runs, 2);
  assert.equal(requotes, 1);
});

void test('a re-quote whose price rose is refused as a price change, and an equal or lower one is accepted', () => {
  const first = priced('first', '10', '20');
  const higher = priced('higher', '11', '20');
  const equal = priced('equal', '10', '20');
  const lower = priced('lower', '9', '19');
  assert.throws(() => requotedPrice(first.quote.offer.prices, higher), {
    code: SESSION_CODES.PRICE_CHANGED,
  });
  assert.equal(requotedPrice(first.quote.offer.prices, equal), equal);
  assert.equal(requotedPrice(first.quote.offer.prices, lower), lower);
});

void test('opening progress refreshes only the idle timer of the request it belongs to and still reaches the sink', () => {
  const refreshed: string[] = [];
  const seen: string[] = [];
  const wrapped = withOpeningActivity(
    {
      selections: new Map([
        [
          'req-1',
          {
            progress: () => {
              refreshed.push('req-1');
            },
          },
        ],
        [
          'req-2',
          {
            progress: () => {
              refreshed.push('req-2');
            },
          },
        ],
      ]),
    },
    {
      onOpeningProgress: (event) => {
        seen.push(event.requestId);
      },
    },
  );
  wrapped.onOpeningProgress?.({
    requestId: 'req-1',
    phase: OPENING_PROGRESS_PHASES.OPENING,
    elapsedMs: 5000,
  });
  assert.deepEqual(refreshed, ['req-1']);
  assert.deepEqual(seen, ['req-1']);
});

void test('the same-seller re-quote is routed pinned and waiting for that seller', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const second = await f.quote(2);
  const nodeId = first.offer.nodeId;
  const routes: { pinnedNodeId?: string; waitingFor?: string }[] = [];
  const requote = paidRequote(
    async (_excluded, _signal, route) => {
      routes.push(route);
      return { nodeId, quote: second };
    },
    new AbortController().signal,
    false,
    noUnresolved,
  );
  await requote({ nodeId, quote: first });
  assert.equal(routes.length, 1);
  assert.equal(routes[0]?.pinnedNodeId, nodeId);
  assert.equal(routes[0]?.waitingFor, nodeId);
});

void test('a retired seller on the re-quoted attempt ends the request as UNAVAILABLE', async () => {
  let runs = 0;
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        runs++;
        if (runs === 1)
          throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
        throw new RetiredSellerChannel('seller-a');
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
    ),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.UNAVAILABLE,
  );
  assert.equal(runs, 2);
});

void test('after a closed channel the question is quoted again as a first attempt, and a seller still finishing that close is waited for as busy', async () => {
  const attempts: boolean[] = [];
  const busy = new UnsentSellerBusyError('seller-a');
  await assert.rejects(
    requotedPaidAttempt(
      async (_winner, requoted) => {
        attempts.push(requoted);
        if (attempts.length === 1)
          throw new ClosedChannelQuoteError('seller-a');
        throw busy;
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
    ),
    (error: unknown) => error === busy,
  );
  assert.deepEqual(attempts, [false, false]);
});

void test('a channel that cannot cover the question after the wait for a busy seller still says so', async () => {
  let runs = 0;
  let waits = 0;
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        runs++;
        if (runs === 1)
          throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
        if (runs === 2) throw new UnsentSellerBusyError('seller-a', true);
        throw new InsufficientWalletBalanceError(shortfall);
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
      undefined,
      async () => {
        waits++;
        return true;
      },
    ),
    (error: unknown) =>
      error instanceof InsufficientWalletBalanceError &&
      error.shortfall === shortfall,
  );
  assert.deepEqual([runs, waits], [3, 1]);
});

void test('terminalRequoteError maps a retired or busy seller to UNAVAILABLE and a wallet shortfall to the shortfall, and leaves other errors unchanged', () => {
  const retired = terminalRequoteError(
    new RetiredSellerChannel('seller-a'),
    'seller-a',
  );
  assert.ok(retired instanceof UnsentSellerChoiceError);
  assert.equal(retired.code, SESSION_CODES.UNAVAILABLE);
  const busy = terminalRequoteError(
    new UnsentSellerBusyError('seller-a'),
    'seller-a',
  );
  assert.ok(busy instanceof UnsentSellerChoiceError);
  assert.equal(busy.code, SESSION_CODES.UNAVAILABLE);
  const wallet = terminalRequoteError(
    new InsufficientWalletBalanceError(shortfall),
    'seller-a',
  );
  assert.ok(wallet instanceof InsufficientWalletBalanceError);
  assert.equal(wallet.shortfall, shortfall);
  const other = new Error('boom');
  assert.equal(terminalRequoteError(other, 'seller-a'), other);
  const expired = new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
  assert.equal(terminalRequoteError(expired, 'seller-a'), expired);
});

void test('a re-quote whose maximum amount rises is refused as a price change, even when the rates are equal', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const raised = await f.quote(2, {
    maxAtomic: String(BigInt(first.offer.maxAtomic) + 1n),
  });
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => ({ nodeId, quote: raised }),
    new AbortController().signal,
    false,
    noUnresolved,
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.PRICE_CHANGED,
  );
});

void test('a re-quote with an equal or lower maximum amount is accepted', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const lower = await f.quote(2, {
    maxAtomic: String(BigInt(first.offer.maxAtomic) - 1n),
  });
  const equal = await f.quote(3, { maxAtomic: first.offer.maxAtomic });
  for (const quote of [lower, equal]) {
    const requote = paidRequote(
      async (): Promise<BuyerQuoteWinner> => ({ nodeId, quote }),
      new AbortController().signal,
      false,
      noUnresolved,
    );
    const winner = await requote({ nodeId, quote: first });
    assert.equal(winner.quote, quote);
  }
});

void test('a busy seller on the re-quote ends the request as expired after a deposit, and is waited for as busy before one', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const busy = new UnsentSellerBusyError(nodeId);
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw busy;
    },
    new AbortController().signal,
    false,
    noUnresolved,
  );
  const asked = (ended: Error) =>
    requotedPaidAttempt(
      async () => {
        throw ended;
      },
      { nodeId, quote: first },
      requote,
    );
  const expired = new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
  await assert.rejects(
    asked(expired),
    (error: unknown) =>
      error instanceof ExpiredFundedQuoteError &&
      error.code === PAID_EXECUTION_CODES.EXPIRED,
  );
  await assert.rejects(
    asked(new ClosedChannelQuoteError(nodeId)),
    (error: unknown) => error === busy,
  );
});

void test('a re-quote that yields no quote ends the request as expired', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw new Error('no quote');
    },
    new AbortController().signal,
    false,
    noUnresolved,
  );
  await assert.rejects(requote({ nodeId: first.offer.nodeId, quote: first }), {
    code: PAID_EXECUTION_CODES.EXPIRED,
  });
});

void test('a re-quote the wallet cannot cover ends with the shortfall', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw new InsufficientWalletBalanceError(shortfall);
    },
    new AbortController().signal,
    false,
    noUnresolved,
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) =>
      error instanceof InsufficientWalletBalanceError &&
      error.shortfall === shortfall,
  );
});

void test('a re-quote of another kind or from another seller is refused as a binding change, with or without a seller choice', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const second = await f.quote(2);
  const nodeId = first.offer.nodeId;
  const free = {
    ...second,
    offer: {
      ...second.offer,
      maxAtomic: '0',
      prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    },
  };
  const binding = (error: unknown) =>
    error instanceof UnsentSellerChoiceError &&
    error.code === SESSION_CODES.BINDING;
  for (const sellerChoice of [false, true]) {
    await assert.rejects(
      paidRequote(
        async () => ({ nodeId, quote: free }),
        new AbortController().signal,
        sellerChoice,
        noUnresolved,
      )({ nodeId, quote: first }),
      binding,
    );
    await assert.rejects(
      paidRequote(
        async () => ({ nodeId: 'seller-b', quote: second }),
        new AbortController().signal,
        sellerChoice,
        noUnresolved,
      )({ nodeId, quote: first }),
      binding,
    );
  }
});
