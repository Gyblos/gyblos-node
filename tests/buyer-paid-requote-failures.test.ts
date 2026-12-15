import assert from 'node:assert/strict';
import test from 'node:test';

import {
  paidRequote,
  requotedPaidAttempt,
  terminalRequoteError,
} from '@gyblos/buyer/paid-attempt';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { batchConversation } from './support/batch-conversation';
import { ceilings, priced } from './support/requote-fixtures';

void test('a failed re-quote records one diagnostic and never the error text', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const canary = 'requote-canary-7f3a';
  const records: DiagnosticRecord[] = [];
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw new Error(canary);
    },
    new AbortController().signal,
    ceilings,
    false,
    (record) => records.push(record),
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) => error instanceof ExpiredFundedQuoteError,
  );
  assert.equal(records.length, 1);
  assert.ok(!JSON.stringify(records).includes(canary));
});

void test('a diagnostic sink that throws leaves the re-quote failure unchanged', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw new UnsentSellerBusyError(nodeId);
    },
    new AbortController().signal,
    ceilings,
    false,
    () => {
      throw new Error('sink failure');
    },
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) =>
      error instanceof ExpiredFundedQuoteError &&
      error.code === PAID_EXECUTION_CODES.EXPIRED,
  );
});

void test('a re-quoted attempt that fails records one diagnostic and never the error text', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const canary = 'attempt-canary-9d1c';
  const records: DiagnosticRecord[] = [];
  let runs = 0;
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        runs++;
        if (runs === 1)
          throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
        throw new Error(canary);
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
      (record) => records.push(record),
    ),
    (error: unknown) => error instanceof Error && error.message === canary,
  );
  assert.equal(records.length, 1);
  assert.ok(!JSON.stringify(records).includes(canary));
  assert.ok(first);
});

void test('a re-quote is not requested while a payment is unresolved', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  let selects = 0;
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      selects++;
      throw new Error('select must not run');
    },
    new AbortController().signal,
    ceilings,
    false,
    undefined,
    async () => true,
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) =>
      error instanceof PaidBuyerError &&
      error.code === PAID_BUYER_CODES.UNRESOLVED,
  );
  assert.equal(selects, 0);
});

void test('a long request refused on the re-quoted attempt ends as UNAVAILABLE, so the long-request reroute cannot move it after the deposit', () => {
  const mapped = terminalRequoteError(
    new UnsentLongRequestError('seller-a', new Error('refused')),
    'seller-a',
  );
  assert.ok(mapped instanceof UnsentSellerChoiceError);
  assert.equal(mapped.code, SESSION_CODES.UNAVAILABLE);
});
