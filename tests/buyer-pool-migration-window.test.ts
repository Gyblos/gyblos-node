import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  poolSellerDeposit,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const CONTINUE = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '50000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
};

async function legacyRig(expired: boolean, uncertain = false) {
  const rig = await sessionRig({ depositAtomic: '10000' });
  await rig.open();
  await rig.serve(1, '40');
  if (uncertain) await rig.buyer.begin(rig.request(2));
  if (expired) rig.time(rig.terms.expiresAt);
  return rig;
}
async function decide(
  rig: Awaited<ReturnType<typeof legacyRig>>,
  nodeId: string,
) {
  const journal = await readFile(rig.buyerOptions.paths.state, 'utf8');
  const result = await paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId,
      owner: rig.terms.owner,
      renewalPolicy: CONTINUE,
    },
    rig.now,
    async () => SESSION_STATES.OPEN,
    new AbortController().signal,
  );
  assert.equal(await readFile(rig.buyerOptions.paths.state, 'utf8'), journal);
  return result.blocker;
}
const OTHER = 'ab'.repeat(32);

void test('an expired single-slot channel never blocks another seller before the pool catalog exists', async (t) => {
  const rig = await legacyRig(true);
  t.after(rig.dispose);
  assert.equal(await decide(rig, OTHER), null);
});

void test('an open single-slot channel never blocks another seller before the pool catalog exists', async (t) => {
  const rig = await legacyRig(false);
  t.after(rig.dispose);
  assert.equal(await decide(rig, OTHER), null);
  assert.equal(await decide(rig, rig.terms.sellerNodeId), null);
});

void test('an uncertain single-slot payment blocks only its own seller before the pool catalog exists', async (t) => {
  const rig = await legacyRig(false, true);
  t.after(rig.dispose);
  assert.equal(await decide(rig, OTHER), null);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  for (const [total, allowed] of [
    ['19999', false],
    ['20000', true],
  ] as const)
    assert.equal(
      (await poolSellerDeposit(paths, OTHER, total, '10000')).allowed,
      allowed,
    );
  assert.equal(
    await decide(rig, rig.terms.sellerNodeId),
    SESSION_CODES.STATUS_UNKNOWN,
  );
});

void test('a staged single-slot replacement that was never signed blocks no seller before the pool catalog exists', async (t) => {
  const rig = await legacyRig(false);
  t.after(rig.dispose);
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.buyer.dispose();
  await renewBatchSession({
    paths: rig.buyerOptions.paths,
    expectedChannelId: channelId,
    terms: { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 },
    now: rig.now,
    observe: async () => assert.fail('a retired channel is not observed'),
    retire: true,
  });
  assert.equal(await decide(rig, OTHER), null);
});
