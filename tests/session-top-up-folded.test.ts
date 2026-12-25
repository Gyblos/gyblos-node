import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_CODES,
  SESSION_TOP_UP_STATUS,
} from '@gyblos/protocol/payment-session';

import { ask, openRig } from './support/recharged-channel';
import type { Rig } from './support/unsent-opening';

const DEPOSIT = '30000';
const { maxRequests, maxChannelRequests } = BATCH_SESSION_DEFAULTS;
const { SETTLED, UNKNOWN } = SESSION_TOP_UP_STATUS;
const signal = () => AbortSignal.timeout(10_000);

function port(rig: Rig) {
  const { topUp } = rig.buyer;
  assert.ok(topUp);
  return topUp;
}
const journal = async (rig: Rig) =>
  JSON.parse(await readFile(rig.buyerOptions.paths.state, 'utf8'));

void test('a channel is recharged at any question, also while its journal folds them', async (t) => {
  const { rig } = await openRig(t, DEPOSIT);
  const { terms } = rig;
  for (let index = 1; index <= maxRequests; index++)
    await ask(rig, '200', '200', index.toString(16));
  const full = await journal(rig);
  assert.equal(Object.keys(full.requests).length, maxRequests);
  assert.equal(full.folded, undefined);
  const request = await (await port(rig).prepare(signal()))('20000');
  await rig.restartBuyer();
  await ask(rig, '200', '200', 'ff');
  const folded = await journal(rig);
  assert.ok(folded.folded.count > 0);
  assert.equal(folded.topUps.inFlight.transaction, request.transaction);
  assert.equal(await port(rig).settle(true, signal()), UNKNOWN);
  await rig.seller().topUp?.(request, terms.buyerNodeId);
  assert.equal(await port(rig).settle(true, signal()), SETTLED);
  await rig.restartBuyer();
  assert.equal(rig.buyer.depositAtomic?.(), '50000');
  await ask(rig, '20000', '20000', '100');
  const spent = String(200 * (maxRequests + 1) + 20_000);
  assert.ok(BigInt(spent) > BigInt(DEPOSIT));
  const closed = await rig.seller().close();
  assert.equal(closed.chargedAtomic, spent);
  assert.equal(closed.refundedAtomic, String(50_000 - Number(spent)));
  await rig.buyer.reconcile(rig.observe);
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, spent);
});

void test('a channel with no questions left is not recharged, however few its journal still holds', async (t) => {
  const { rig } = await openRig(t, DEPOSIT);
  await ask(rig, '25000', DEPOSIT);
  const { state } = rig.buyerOptions.paths;
  const stored = await journal(rig);
  const holds = async (count: number) => {
    await rig.buyer.dispose();
    const folded = { count, atomic: '0', rows: '' };
    await writeFile(state, JSON.stringify({ ...stored, folded }));
    await rig.restartBuyer();
    return port(rig).prepare(signal());
  };
  await assert.rejects(holds(maxChannelRequests - 1), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal((await journal(rig)).topUps, undefined);
  const signRecharge = await holds(maxChannelRequests - 2);
  assert.equal((await signRecharge('20000')).amountAtomic, '20000');
});
