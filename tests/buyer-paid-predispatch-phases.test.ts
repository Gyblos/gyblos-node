import assert from 'node:assert/strict';
import test from 'node:test';

import { paidRequote } from '@gyblos/buyer/paid-attempt';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { CONTROL_METHODS } from '@gyblos/protocol/constants';

import { choiceOf, paidRig } from './support/paid-predispatch-rig';

void test('a warm paid request reuses its still-valid verified snapshot and only asks for a fresh quote', async (t) => {
  const rig = await paidRig(t);
  const first = await rig.measure();
  const second = await rig.measure();
  assert.equal(first.winner, rig.nodeId);
  assert.equal(second.winner, rig.nodeId);
  assert.equal(first.channelEligibility.blocker, null);
  assert.equal(second.channelEligibility.blocker, null);
  assert.equal(first.sellerSnapshots.catalog, 1);
  assert.equal(first.sellerSnapshots.presence, 1);
  assert.equal(first.quoteRace.offers, 1);
  assert.equal(second.sellerSnapshots.catalog, 0);
  assert.equal(second.sellerSnapshots.presence, 0);
  assert.equal(second.quoteRace.offers, 1);
  assert.equal(second.sellerSnapshots.dials, 1);
  assert.ok(
    second.identityResolution.verify + second.identityResolution.verifyBatch >
      0,
  );
  assert.ok(
    second.discoveryRefresh.fetches +
      second.discoveryRefresh.observeMany +
      second.channelEligibility.observes >
      0,
  );
});

void test('a second chosen-seller paid request does not re-fetch catalog and presence', async (t) => {
  const rig = await paidRig(t);
  const winner = await rig.select();
  const select = rig.chosenSelect(choiceOf(winner, rig.now()));
  await select();
  const mid = rig.queriesLength();
  await select();
  const sample = rig.queriesSince(mid);
  assert.equal(
    sample.filter((item) => item.method === CONTROL_METHODS.CATALOG).length,
    0,
  );
  assert.equal(
    sample.filter((item) => item.method === CONTROL_METHODS.PRESENCE).length,
    0,
  );
  assert.equal(
    sample.filter((item) => item.method === CONTROL_METHODS.OFFER).length,
    1,
  );
});

void test('a chosen seller re-quote is held to the request price ceilings, and a narrower route ceiling still applies', async (t) => {
  const rig = await paidRig(t);
  const winner = await rig.select();
  const choice = choiceOf(winner, rig.now());
  const lowered = { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' };
  const signal = AbortSignal.timeout(10_000);
  const select = rig.chosenRoute(choice, lowered);
  await assert.rejects(select(new Set(), signal, { priceCeilings: lowered }));
  await assert.rejects(
    paidRequote(select, signal, true, async () => false)(winner),
    ExpiredFundedQuoteError,
  );
  const wide = rig.chosenRoute(choice, winner.quote.offer.prices);
  await assert.rejects(wide(new Set(), signal, { priceCeilings: lowered }));
});
