import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ERROR_DIAGNOSTICS,
  PAID_REQUOTE_DIAGNOSTICS,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import {
  paidRequote,
  requotedPaidAttempt,
  terminalRequoteError,
} from '@gyblos/buyer/paid-attempt';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { PROTOCOL_ERROR_CODES } from '@gyblos/protocol/constants';
import { ProtocolError } from '@gyblos/protocol/errors';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { batchConversation } from './support/batch-conversation';
import { noUnresolved, priced } from './support/requote-fixtures';
import { seller } from './support/seller-selection-fixture';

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
    false,
    noUnresolved,
    (record) => records.push(record),
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) => error instanceof ExpiredFundedQuoteError,
  );
  assert.equal(records.length, 1);
  assert.ok(!JSON.stringify(records).includes(canary));
});

void test('a re-read that fails after a refused re-quote records its own phase, not the error text', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const canary = 'reread-canary-2b8e';
  const records: DiagnosticRecord[] = [];
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.PINNED_REJECTED,
      });
    },
    new AbortController().signal,
    false,
    noUnresolved,
    (record) => records.push(record),
    async (): Promise<BuyerQuoteWinner> => {
      throw new Error(canary);
    },
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) =>
      error instanceof ExpiredFundedQuoteError &&
      error.code === PAID_EXECUTION_CODES.EXPIRED,
  );
  assert.deepEqual(
    records.map((record) => record.phase),
    [
      PAID_REQUOTE_DIAGNOSTICS.phases.SELECT,
      PAID_REQUOTE_DIAGNOSTICS.phases.REREAD,
    ],
  );
  assert.ok(!JSON.stringify(records).includes(canary));
});

for (const lists of [false, true])
  void test(`a seller that refused a re-quote is read again for its price only if it lists the model (lists it: ${lists})`, async (t) => {
    const f = await batchConversation();
    t.after(f.close);
    const first = await f.quote(1);
    const nodeId = first.offer.nodeId;
    let rereads = 0;
    const requote = paidRequote(
      async (): Promise<BuyerQuoteWinner> => {
        throw new FreeSelectionFailure({
          ok: false,
          code: SELLER_SELECTION_CODES.PINNED_REJECTED,
          pinned: seller(1, {
            modelId: lists ? first.offer.selection.modelId : 'another-model',
          }),
        });
      },
      new AbortController().signal,
      false,
      noUnresolved,
      undefined,
      async (): Promise<BuyerQuoteWinner> => {
        rereads++;
        throw new Error('no quote');
      },
    );
    await assert.rejects(
      requote({ nodeId, quote: first }),
      ExpiredFundedQuoteError,
    );
    assert.equal(rereads, lists ? 1 : 0);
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
    false,
    noUnresolved,
    () => {
      throw new Error('sink failure');
    },
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    UnsentSellerBusyError,
  );
});

void test('a re-quoted attempt that fails records one diagnostic and never the error text', async () => {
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
    false,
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

void test('terminalRequoteError maps a long request refused on the re-quoted attempt to UNAVAILABLE', () => {
  const mapped = terminalRequoteError(
    new UnsentLongRequestError('seller-a', new Error('refused')),
    'seller-a',
  );
  assert.ok(mapped instanceof UnsentSellerChoiceError);
  assert.equal(mapped.code, SESSION_CODES.UNAVAILABLE);
});

void test('a protocol error on the re-quoted attempt is recorded with its own code', async () => {
  let runs = 0;
  const records: DiagnosticRecord[] = [];
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        runs++;
        if (runs === 1)
          throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
        throw new ProtocolError(PROTOCOL_ERROR_CODES.BAD_USAGE, 'synthetic');
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
      (record) => records.push(record),
    ),
    (error: unknown) => error instanceof ProtocolError,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0]?.code, PROTOCOL_ERROR_CODES.BAD_USAGE);
});

void test(
  'a re-quote waiting on the unresolved check stops when the request aborts',
  { timeout: 2000 },
  async (t) => {
    const f = await batchConversation();
    t.after(f.close);
    const first = await f.quote(1);
    const controller = new AbortController();
    const requote = paidRequote(
      async (): Promise<BuyerQuoteWinner> => {
        throw new Error('select must not run');
      },
      controller.signal,
      false,
      () => new Promise<boolean>(() => {}),
    );
    const pending = requote({ nodeId: first.offer.nodeId, quote: first });
    controller.abort(new Error('request aborted'));
    await assert.rejects(
      pending,
      (error: unknown) =>
        error instanceof Error && error.message === 'request aborted',
    );
  },
);

void test('a diagnostic that cannot read the thrown code never replaces the failure that surfaces', async () => {
  const hostile: unknown = Object.defineProperty(
    Object.create(PaymentSessionError.prototype),
    'code',
    {
      get() {
        throw new Error('code getter');
      },
    },
  );
  const records: DiagnosticRecord[] = [];
  let runs = 0;
  let caught: unknown;
  try {
    await requotedPaidAttempt(
      async () => {
        runs++;
        if (runs === 1)
          throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
        throw hostile;
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
      (record) => records.push(record),
    );
  } catch (error) {
    caught = error;
  }
  assert.ok(caught === hostile);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.code, ERROR_DIAGNOSTICS.UNKNOWN);
});

void test('a second expired quote on the re-quoted attempt records its own code', async () => {
  const records: DiagnosticRecord[] = [];
  await assert.rejects(
    requotedPaidAttempt(
      async () => {
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      },
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
      (record) => records.push(record),
    ),
    (error: unknown) => error instanceof ExpiredFundedQuoteError,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0]?.code, PAID_EXECUTION_CODES.EXPIRED);
});

void test('a re-quote whose unresolved check fails ends with that failure and runs no select', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const gate = new Error('gate failed');
  let selects = 0;
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      selects++;
      throw new Error('select must not run');
    },
    new AbortController().signal,
    false,
    async () => {
      throw gate;
    },
  );
  await assert.rejects(
    requote({ nodeId: first.offer.nodeId, quote: first }),
    (error: unknown) => error === gate,
  );
  assert.equal(selects, 0);
});

void test('a re-read aborted after a refused re-quote ends as an abort and records no re-read diagnostic', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const controller = new AbortController();
  const records: DiagnosticRecord[] = [];
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.PINNED_REJECTED,
      });
    },
    controller.signal,
    false,
    noUnresolved,
    (record) => records.push(record),
    async (): Promise<BuyerQuoteWinner> => {
      controller.abort();
      throw new Error('re-read failed after the abort');
    },
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
  assert.deepEqual(
    records.map((record) => record.phase),
    [PAID_REQUOTE_DIAGNOSTICS.phases.SELECT],
  );
});

void test('a re-read aborted after a price rise is an abort, not a price change', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const nodeId = first.offer.nodeId;
  const controller = new AbortController();
  const requote = paidRequote(
    async (): Promise<BuyerQuoteWinner> => {
      throw new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.PINNED_REJECTED,
      });
    },
    controller.signal,
    false,
    noUnresolved,
    () => {},
    async (): Promise<BuyerQuoteWinner> => {
      controller.abort();
      throw new UnsentSellerChoiceError(SESSION_CODES.PRICE_CHANGED, nodeId);
    },
  );
  await assert.rejects(
    requote({ nodeId, quote: first }),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
});
