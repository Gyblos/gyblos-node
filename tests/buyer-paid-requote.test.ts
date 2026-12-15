import assert from 'node:assert/strict';
import test from 'node:test';

import {
  paidRequote,
  requotedPaidAttempt,
  requotedPrice,
  terminalRequoteError,
  withOpeningActivity,
} from '@gyblos/buyer/paid-attempt';
import { RetiredSellerChannel } from '@gyblos/buyer/session-retirement';
import {
  ExpiredFundedQuoteError,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { OPENING_PROGRESS_PHASES } from '@gyblos/node/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

interface Priced {
  label: string;
  nodeId: string;
  quote: {
    offer: {
      prices: { inputAtomicPerMtok: string; outputAtomicPerMtok: string };
    };
  };
}

const priced = (label: string, input: string, output: string): Priced => ({
  label,
  nodeId: 'seller-a',
  quote: {
    offer: {
      prices: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
    },
  },
});

void test('an expired quote after the deposit is re-quoted once from the same seller and the question is sent', async () => {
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

void test('opening progress refreshes every in-flight request idle timer and still reaches the sink', () => {
  let refreshed = 0;
  const seen: string[] = [];
  const wrapped = withOpeningActivity(
    {
      selections: new Map([
        [
          'req-1',
          {
            progress: () => {
              refreshed++;
            },
          },
        ],
      ]),
    },
    {
      onOpeningProgress: (event) => {
        seen.push(event.phase);
      },
    },
  );
  wrapped.onOpeningProgress?.({
    phase: OPENING_PROGRESS_PHASES.OPENING,
    elapsedMs: 5000,
  });
  assert.equal(refreshed, 1);
  assert.deepEqual(seen, [OPENING_PROGRESS_PHASES.OPENING]);
});

void test('the same-seller re-quote is routed pinned and waiting for that seller, so the automatic pool can reach index sellers', async () => {
  const routes: { pinnedNodeId?: string; waitingFor?: string }[] = [];
  const requote = paidRequote(
    async (_excluded, _signal, route) => {
      routes.push(route);
      return priced('second', '10', '20');
    },
    new AbortController().signal,
    { inputAtomicPerMtok: '10', outputAtomicPerMtok: '20' },
    false,
  );
  await requote(priced('first', '10', '20'));
  assert.equal(routes.length, 1);
  assert.equal(routes[0]?.pinnedNodeId, 'seller-a');
  assert.equal(routes[0]?.waitingFor, 'seller-a');
});

void test('a seller retired during the re-quoted attempt ends the request instead of moving it to another seller', async () => {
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

void test('terminalRequoteError makes only a retired seller terminal and leaves every other error unchanged', () => {
  const retired = terminalRequoteError(
    new RetiredSellerChannel('seller-a'),
    'seller-a',
  );
  assert.ok(retired instanceof UnsentSellerChoiceError);
  assert.equal(retired.code, SESSION_CODES.UNAVAILABLE);
  const other = new Error('boom');
  assert.equal(terminalRequoteError(other, 'seller-a'), other);
  const expired = new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
  assert.equal(terminalRequoteError(expired, 'seller-a'), expired);
});
