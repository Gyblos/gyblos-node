import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { multisellerLoopback } from './support/multiseller-session';

const PRIVATE_TEXT = 'synthetic private canary';

void test('a question to a seller whose expired channel cannot be closed is refused, and the reason stays in the local diagnostics without its text', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const [offer] = f.offers;
  assert.ok(offer);
  const first = createBuyerSessionPool(f.options);
  await first.execute(await offer.quote(1), offer.input, t.signal);
  await first.close();
  for (const rig of f.rigs) rig.time(f.a.terms.expiresAt);
  const records: DiagnosticRecord[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    endpoint: {
      id: f.options.endpoint.id,
      connect: async () => {
        throw new Error(PRIVATE_TEXT);
      },
    },
    diagnostics: (record) => {
      records.push(record);
    },
  });
  t.after(buyer.close);
  await assert.rejects(
    buyer.execute(await offer.quote(2), offer.input, t.signal),
    { code: SESSION_CODES.CLOSED },
  );
  const unfinished = records.filter(
    (record) => record.operation === 'finish-previous-close',
  );
  assert.deepEqual(
    unfinished.map(({ phase, code }) => [phase, code]),
    [['close', 'PREVIOUS_CLOSE_UNFINISHED']],
  );
  assert.equal(JSON.stringify(records).includes(PRIVATE_TEXT), false);
});
