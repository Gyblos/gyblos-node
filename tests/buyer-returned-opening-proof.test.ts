import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  batchSessionObserver,
  inspectBatchSession,
  proveUnsentBatchOpening,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';

void test('an opening that landed and whose seller closed it with the whole deposit refunded is proven returned and released', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  await rig.financial.restart();
  await rig.financial.seller().close();
  const journal = await inspectBatchSession(rig.options.paths.legacy);
  assert.ok(journal);
  const observed = await batchSessionObserver({
    terms: rig.financial.terms,
    paths: rig.options.paths.legacy,
    rpcUrl: 'http://127.0.0.1:9',
    rpc: rig.options.rpc,
  }).settlement(journal.snapshot.channelId, new AbortController().signal);
  assert.equal(observed?.chargedAtomic, '0');
  assert.equal(observed?.refundedAtomic, rig.financial.terms.depositAtomic);
  const released: string[] = [];
  const proven = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: {
        terms: rig.financial.terms,
        legacy: true,
        ready: true,
        requestId: null,
        uncertain: false,
        refundedAtomic: '0',
        stored: undefined,
      },
      now: () => 1_800_000_000_000,
      rpcUrl: 'http://127.0.0.1:9',
      rpc: rig.options.rpc,
      flights: new Map(),
      release: async (channelId) => {
        released.push(channelId);
        return true;
      },
    },
    new AbortController().signal,
  );

  assert.equal(proven, true);
  assert.equal(released.length, 1);
  const stored = await inspectBatchSession(rig.options.paths.legacy);
  assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored?.openingReturned, true);
});
